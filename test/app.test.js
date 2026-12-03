import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp, config, maskName, normPhone } from '../src/server.js';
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

function client(ip) {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'X-Forwarded-For': ip, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
}

const reg = (o = {}) => ({ firstName: 'Ali', lastName: 'Yılmaz', phone: '0532 111 22 33', email: 'ali@example.com', password: 'sifre1234', ...o });

test('yardımcılar', () => {
  assert.equal(maskName('Süleyman', 'Kaş'), 'S****** K**');
  assert.equal(normPhone('+90 (532) 111 22 33'), '5321112233');
  assert.equal(normPhone('0532 111 22 33'), '5321112233');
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

test('kayıt kuralları', async () => {
  const a = client('10.0.0.1');
  assert.equal((await a('POST', '/api/register', reg())).status, 201);

  // aynı e-posta (büyük harf farkıyla)
  let r = await client('10.0.0.2')('POST', '/api/register', reg({ email: 'ALI@example.com', phone: '5550000000' }));
  assert.equal(r.status, 409); assert.equal(r.body.field, 'email');

  // aynı ad + soyad + telefon (farklı yazımla)
  r = await client('10.0.0.3')('POST', '/api/register', reg({ firstName: ' ali ', lastName: 'YILMAZ', phone: '+90 532 111 2233', email: 'x@example.com' }));
  assert.equal(r.status, 409); assert.equal(r.body.field, 'phone');

  // aynı IP
  r = await client('10.0.0.1')('POST', '/api/register', reg({ firstName: 'Veli', email: 'veli@example.com', phone: '5551112233' }));
  assert.equal(r.status, 409); assert.match(r.body.error, /IP/);

  // farklı kişi, farklı IP -> olur
  r = await client('10.0.0.4')('POST', '/api/register', reg({ firstName: 'Ayşe', email: 'ayse@example.com', phone: '5321112233' }));
  assert.equal(r.status, 201);
});

test('günün sorusu, puanlama ve sıralama', async () => {
  const ali = client('10.0.0.1');
  await ali('POST', '/api/login', { email: 'ali@example.com', password: 'sifre1234' });
  const ayse = client('10.0.0.4');
  await ayse('POST', '/api/login', { email: 'ayse@example.com', password: 'sifre1234' });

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
