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

const reg = (o = {}) => ({ firstName: 'Ali', lastName: 'Yılmaz', ...o });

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
  assert.equal(r.body.user.firstName, 'Ali');

  // Aynı IP + aynı platform, farklı kişi -> engellenir
  r = await client('10.0.0.1')('POST', '/api/register', reg({ firstName: 'Veli' }));
  assert.equal(r.status, 409); assert.match(r.body.error, /cihaz/);

  // Çerezini silen Ali aynı cihazdan aynı adla gelirse kendi hesabına döner
  const aliAgain = client('10.0.0.1');
  r = await aliAgain('POST', '/api/register', reg({ firstName: ' ali ', lastName: 'YILMAZ' }));
  assert.equal(r.status, 200); assert.equal(r.body.returning, true);
  const { n } = await db.get('SELECT COUNT(*) AS n FROM users');
  assert.equal(Number(n), 1);

  // Aynı IP, farklı platform -> olur
  r = await client('10.0.0.1', IPHONE_SAFARI)('POST', '/api/register', reg({ firstName: 'Zeynep' }));
  assert.equal(r.status, 201);

  // Farklı IP, aynı platform -> olur
  clients.ayse = client('10.0.0.4');
  r = await clients.ayse('POST', '/api/register', reg({ firstName: 'Ayşe' }));
  assert.equal(r.status, 201);

  // Eksik ad
  r = await client('10.0.0.9')('POST', '/api/register', { firstName: 'A', lastName: '' });
  assert.equal(r.status, 400);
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
  assert.equal(b.rows[0].name, 'A** Y*****'); // Ali maskeli
  assert.equal(b.rows[1].name, 'Ayşe Yılmaz'); // kendisi açık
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
