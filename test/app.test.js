import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp, config, maskName, platformOf } from '../src/server.js';
import { periodRange } from '../src/periods.js';

config.trustProxy = true; // testte IP'yi X-Forwarded-For ile veriyoruz
let now = Date.parse('2026-12-03T09:00:00Z'); // İstanbul 12:00
const clock = () => now;
let server, base, db;

before(async () => {
  // TEST_DATABASE_URL verilirse testler PostgreSQL üzerinde de çalışır (tablolar önce silinir)
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query('DROP TABLE IF EXISTS attempts, daily_questions, sessions, users, questions CASCADE');
    await c.end();
  }
  db = await openDb(url ? { databaseUrl: url } : { file: ':memory:' });
  server = http.createServer(createApp(db, clock));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.close(); });

const WIN_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

function client(ip, ua = WIN_CHROME) {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'X-Forwarded-For': ip, 'User-Agent': ua, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
}

const reg = (username = 'ali_42') => ({ username });

test('yardımcılar', () => {
  assert.equal(maskName('Süleyman', 'Kaş'), 'S****** K**');
  assert.equal(platformOf(WIN_CHROME), 'Windows · Chrome');
  assert.equal(platformOf(IPHONE_SAFARI), 'iOS · Safari');
  assert.equal(platformOf(WIN_CHROME.replace('131.0.0.0', '132.0.0.0')), 'Windows · Chrome', 'sürüm değişince aynı platform');
  assert.equal(platformOf(WIN_CHROME + ' Edg/131.0.0.0'), 'Windows · Edge');
  const w = periodRange('week', '2026-12-03');
  assert.deepEqual([w.from, w.to], ['2026-11-30', '2026-12-06']);
  const m = periodRange('month', '2026-03-15', 1);
  assert.deepEqual([m.from, m.to], ['2026-02-01', '2026-02-28']);
});

test('soru bankasının tamamı yüklenir', async () => {
  const { QUESTIONS } = await import('../src/questions.js');
  const { n } = await db.get('SELECT COUNT(*) AS n FROM questions');
  assert.equal(Number(n), QUESTIONS.length);
});

const clients = {};
test('kayıt kuralları', async () => {
  const ali = clients.ali = client('10.0.0.1');
  let r = await ali('POST', '/api/register', reg());
  assert.equal(r.status, 201);

  // Kalıcı oturum: kayıttan sonra /api/me kullanıcıyı tanır ve çerezi yeniler
  r = await ali('GET', '/api/me');
  assert.equal(r.body.user.username, 'ali_42');

  // Aynı IP + aynı platform, farklı kişi -> engellenir
  r = await client('10.0.0.1')('POST', '/api/register', reg('veli'));
  assert.equal(r.status, 409); assert.match(r.body.error, /cihaz/);

  // Çerezini silen Ali aynı cihazdan aynı kullanıcı adıyla gelirse kendi hesabına döner (büyük/küçük harf fark etmez)
  const aliAgain = client('10.0.0.1');
  r = await aliAgain('POST', '/api/register', reg(' ALI_42 '));
  assert.equal(r.status, 200); assert.equal(r.body.returning, true);
  assert.equal(r.body.user.username, 'ali_42');
  const { n } = await db.get('SELECT COUNT(*) AS n FROM users');
  assert.equal(Number(n), 1);

  // Aynı IP, farklı platform -> olur
  r = await client('10.0.0.1', IPHONE_SAFARI)('POST', '/api/register', reg('zeynep'));
  assert.equal(r.status, 201);

  // Farklı IP, aynı platform -> olur
  clients.ayse = client('10.0.0.4');
  r = await clients.ayse('POST', '/api/register', reg('Ayşe.Y'));
  assert.equal(r.status, 201);

  // Alınmış kullanıcı adı (başka cihazdan, farklı yazımla) -> engellenir
  r = await client('10.0.0.5')('POST', '/api/register', reg('ayşe.y'));
  assert.equal(r.status, 409); assert.equal(r.body.field, 'username');

  // Geçersiz kullanıcı adları
  for (const bad of ['', 'ab', 'boşluk var', 'x'.repeat(21), 'a<b>c']) {
    r = await client('10.0.0.9')('POST', '/api/register', reg(bad));
    assert.equal(r.status, 400, bad);
  }
});

test('günün sorusu, puanlama ve sıralama', async () => {
  const { ali, ayse } = clients;

  assert.equal((await ali('GET', '/api/today')).body.status, 'not_started');
  const s1 = await ali('POST', '/api/today/start', {});
  assert.equal(s1.status, 200);
  assert.equal(s1.body.question.correct_index, undefined, 'doğru cevap sızmamalı');
  const s2 = await ayse('POST', '/api/today/start', {});
  assert.equal(s2.body.question.id, s1.body.question.id, 'herkese aynı soru');

  const qid = s1.body.question.id;
  const correct = (await db.get('SELECT correct_index FROM questions WHERE id = ?', [qid])).correct_index;

  now += 30_000; // Ali 30 sn'de doğru
  const a1 = await ali('POST', '/api/today/answer', { choice: correct });
  assert.equal(a1.body.result.correct, true);
  assert.equal(a1.body.result.points, 100 + 90);
  assert.equal((await ali('POST', '/api/today/answer', { choice: correct })).status, 409, 'ikinci cevap yok');

  now += 30_000; // Ayşe 60 sn'de yanlış
  const a2 = await ayse('POST', '/api/today/answer', { choice: (correct + 1) % 4 });
  assert.equal(a2.body.result.correct, false);
  assert.equal(a2.body.result.points, 0);

  const b = (await ayse('GET', '/api/leaderboard?period=day')).body;
  assert.equal(b.rows[0].name, 'ali_42'); // kullanıcı adları maskesiz
  assert.equal(b.rows[1].name, 'Ayşe.Y');
  assert.equal(b.rows[1].isMe, true);
  assert.equal(b.me.rank, 2);

  // Ertesi gün farklı soru; haftalık toplam
  now += 24 * 3600_000;
  const n = await ali('POST', '/api/today/start', {});
  assert.notEqual(n.body.question.id, qid);
  const wk = (await ali('GET', '/api/leaderboard?period=week')).body;
  assert.equal(wk.me.points, 190);
  const prevDay = (await ali('GET', '/api/leaderboard?period=day&offset=1')).body;
  assert.equal(prevDay.total, 2);
  for (const p of ['month', 'year', 'all']) assert.equal((await ali('GET', `/api/leaderboard?period=${p}`)).body.me.rank, 1);
});

test('eski (ad-soyad) kullanıcı kullanıcı adı seçer', async () => {
  // Eski sürümden kalan kullanıcı: username boş
  const { id } = await db.get(`INSERT INTO users (first_name, last_name, name_key, reg_ip, reg_platform, created_at)
                               VALUES ('Can', 'Öztürk', 'can öztürk', '10.0.0.7', 'p', 0) RETURNING id`);
  const crypto = await import('node:crypto');
  const token = 'eski-oturum';
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    [crypto.createHash('sha256').update(token).digest('hex'), id, now + 86400_000]);
  const res = (path, body) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Cookie: 'sid=' + token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

  assert.equal((await res('/api/me')).body.user.username, null);
  // Seçene kadar sıralamada maskeli
  await db.run(`INSERT INTO attempts (user_id, day, question_id, started_at, answered_at, choice, is_correct, elapsed_ms, points)
                SELECT ?, '2026-12-01', id, 0, 1, 0, 0, 1, 0 FROM questions LIMIT 1`, [id]);
  const masked = (await clients.ali('GET', '/api/leaderboard?period=all')).body.rows.find((r) => r.name.startsWith('C'));
  assert.equal(masked.name, 'C** Ö*****');

  assert.equal((await res('/api/username', { username: 'ALI_42' })).status, 409, 'alınmış ad');
  assert.equal((await res('/api/username', { username: 'can.oz' })).status, 200);
  assert.equal((await res('/api/me')).body.user.username, 'can.oz');
  assert.equal((await res('/api/username', { username: 'baska' })).status, 409, 'bir kez seçilir');
  const names = (await clients.ali('GET', '/api/leaderboard?period=all')).body.rows.map((r) => r.name);
  assert.ok(names.includes('can.oz'));
});

test('bozuk çerez sunucu hatası vermez', async () => {
  // Aynı alan adındaki başka bir uygulamanın bıraktığı, yüzde-kodlaması bozuk çerez
  const r = await fetch(base + '/api/me', { headers: { Cookie: 'diger=%E0%A4%A; sid=x' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user, null);
});

test('cevap seçimi yalnızca tam sayı olabilir', async () => {
  const u = client('10.0.2.1');
  assert.equal((await u('POST', '/api/register', reg('secim_test'))).status, 201);
  assert.equal((await u('POST', '/api/today/start', {})).status, 200);
  // Number(null) === 0, Number('') === 0, Number([]) === 0: bunlar 0. seçenek sayılmamalı
  for (const bad of [null, '', [], false, '1', 1.5, -1, 99]) {
    const r = await u('POST', '/api/today/answer', { choice: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal((await u('GET', '/api/today')).body.status, 'in_progress', 'geçersiz denemeler cevap hakkını yemez');
});

test('yönetim API', async () => {
  const admin = async (method, path, body, token = 'test-admin-anahtari') => {
    const r = await fetch(base + path, { method, headers: { 'X-Admin-Token': token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const old = config.adminToken;
  try {
    config.adminToken = '';
    assert.equal((await admin('GET', '/api/admin/questions')).status, 403, 'anahtar tanımsızsa yönetim kapalı');
    config.adminToken = 'test-admin-anahtari';
    assert.equal((await admin('GET', '/api/admin/questions', null, 'yanlis')).status, 403);
    assert.equal((await admin('GET', '/api/admin/questions', null, 'test-admin-anahtarX')).status, 403, 'aynı uzunlukta yanlış anahtar');

    const list = await admin('GET', '/api/admin/questions');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body.questions[0].options));

    const q = { text: 'Test sorusu: SELECT 1 ne döndürür?', options: ['1', '0'], correct: 0, explanation: 'Sabit' };
    const add = await admin('POST', '/api/admin/questions', q);
    assert.equal(add.status, 201);
    assert.equal((await admin('POST', '/api/admin/questions', q)).status, 409, 'aynı soru iki kez eklenmez');
    assert.equal((await admin('POST', '/api/admin/questions', { ...q, text: 'kısa' })).status, 400);
    assert.equal((await admin('POST', '/api/admin/questions', { ...q, text: q.text + '?', options: ['tek'] })).status, 400);
    assert.equal((await admin('POST', '/api/admin/questions', { ...q, text: q.text + '?', correct: 5 })).status, 400);

    const sched = (day, questionId = add.body.id) => admin('POST', '/api/admin/schedule', { day, questionId });
    assert.equal((await sched('2099-01-15')).status, 200);
    assert.equal((await db.get('SELECT question_id FROM daily_questions WHERE day = ?', ['2099-01-15'])).question_id, add.body.id);
    assert.equal((await sched('2020-01-01')).status, 400, 'geçmiş gün');
    assert.equal((await sched('15.01.2099')).status, 400, 'biçim');
    assert.equal((await sched('2099-02-30')).status, 400, 'takvimde olmayan gün');
    assert.equal((await sched('2099-13-01')).status, 400, 'olmayan ay');
    assert.equal((await sched('2099-01-16', 999999)).status, 404);
  } finally {
    config.adminToken = old;
  }
});

test('istek hataları ve statik dosyalar', async () => {
  const post = (path, body, type = 'application/json') =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': type }, body });
  assert.equal((await post('/api/register', 'username=x', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await post('/api/register', '{bozuk')).status, 400);
  assert.equal((await post('/api/register', JSON.stringify({ username: 'x'.repeat(20_000) }))).status, 413);
  assert.equal((await fetch(base + '/api/yok')).status, 404);
  assert.equal((await fetch(base + '/api/leaderboard?period=decade')).status, 400);

  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.match(await (await fetch(base + '/style.css')).text(), /\S/);
  assert.equal((await fetch(base + '/admin')).status, 200);
  assert.equal((await fetch(base + '/bilinmeyen/sayfa')).status, 200, 'SPA: bilinmeyen yol ana sayfaya düşer');
  assert.equal((await fetch(base + '/style.css', { method: 'DELETE' })).status, 404);
  // Dizin dışına çıkma girişimi public/ dışından dosya vermemeli
  const trav = await fetch(base + '/..%2fpackage.json');
  assert.doesNotMatch(await trav.text(), /"dependencies"/);
});

test('soru bankası bitince en uzun süredir sorulmayan soru gelir', async () => {
  const d = await openDb({ file: ':memory:' });
  try {
    const qs = await d.all('SELECT id FROM questions ORDER BY id');
    // İlk soru hariç hepsi kullanılmış; ilk soru da en eski günde kullanılmış olsun
    await d.run('INSERT INTO daily_questions (day, question_id) VALUES (?, ?)', ['2000-01-01', qs[0].id]);
    for (const [i, q] of qs.slice(1).entries()) {
      const day = new Date(Date.UTC(2001, 0, 1 + i)).toISOString().slice(0, 10); // 2001-01-01, 2001-01-02, ...
      await d.run('INSERT INTO daily_questions (day, question_id) VALUES (?, ?)', [day, q.id]);
    }
    const t = Date.parse('2026-12-03T09:00:00Z');
    const s = http.createServer(createApp(d, () => t));
    await new Promise((r) => s.listen(0, r));
    try {
      const b = `http://127.0.0.1:${s.address().port}`;
      const reg1 = await fetch(b + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.9.9' }, body: JSON.stringify({ username: 'lru_test' }) });
      const cookie = reg1.headers.get('set-cookie').split(';')[0];
      const st = await (await fetch(b + '/api/today/start', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' })).json();
      assert.equal(st.question.id, qs[0].id);
    } finally { s.close(); }
  } finally { await d.close(); }
});

test('giriş yapmadan soru görülemez', async () => {
  assert.equal((await client('9.9.9.9')('GET', '/api/today')).status, 401);
});

test('tek seferlik sıfırlama yalnızca bir kez çalışır', async () => {
  const { DATA_RESETS } = await import('../src/db.js');
  // Mevcut veriler var (önceki testler); sıfırlama işareti zaten konmuş olmalı
  const mark = await db.get('SELECT key FROM app_meta WHERE key = ?', [`reset:${DATA_RESETS[0]}`]);
  assert.ok(mark);
  const before = Number((await db.get('SELECT COUNT(*) AS n FROM users')).n);
  assert.ok(before > 0);
  // Aynı veritabanını yeniden açmak verileri silmemeli
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    const again = await openDb({ databaseUrl: url });
    assert.equal(Number((await again.get('SELECT COUNT(*) AS n FROM users')).n), before);
    await again.close();
  }
});

test('işaretsiz veritabanında sıfırlama verileri siler, soruları korur', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sqld-')), 'x.db');
  let d = await openDb({ file });
  await d.run(`INSERT INTO users (first_name, last_name, name_key, reg_ip, reg_platform, created_at) VALUES ('A','B','a b','1','p',0)`);
  await d.run('DELETE FROM app_meta'); // eski sürümden gelen, işareti olmayan veritabanı
  await d.close();
  d = await openDb({ file });
  assert.equal(Number((await d.get('SELECT COUNT(*) AS n FROM users')).n), 0);
  assert.ok(Number((await d.get('SELECT COUNT(*) AS n FROM questions')).n) > 0);
  await d.run(`INSERT INTO users (first_name, last_name, name_key, reg_ip, reg_platform, created_at) VALUES ('C','D','c d','1','p',0)`);
  await d.close();
  d = await openDb({ file });
  assert.equal(Number((await d.get('SELECT COUNT(*) AS n FROM users')).n), 1, 'ikinci açılışta silinmez');
  await d.close();
});
