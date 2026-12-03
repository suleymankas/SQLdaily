import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, fingerprint } from './db.js';
import { dayKey, periodRange, PERIODS } from './periods.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const env = (k, d) => process.env[k] ?? d;
export const config = {
  port: Number(env('PORT', 3000)),
  databaseUrl: env('DATABASE_URL', ''),
  dbFile: env('DB_FILE', path.join(__dirname, '..', 'data', 'sqldaily.db')),
  timeZone: env('QUIZ_TZ', 'Europe/Istanbul'),
  trustProxy: env('TRUST_PROXY', '0') === '1',
  blockDuplicateIp: env('BLOCK_DUPLICATE_IP', '1') === '1',
  secureCookies: env('SECURE_COOKIES', '0') === '1',
  adminToken: env('ADMIN_TOKEN', ''),
  basePoints: Number(env('BASE_POINTS', 100)),
  maxSpeedBonus: Number(env('MAX_SPEED_BONUS', 100)),
  bonusWindowSec: Number(env('BONUS_WINDOW_SEC', 300)),
  sessionDays: 30,
};

// ---------- yardımcılar ----------

class HttpError extends Error {
  constructor(status, message, field) { super(message); this.status = status; this.field = field; }
}

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
};

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (!(req.headers['content-type'] || '').includes('application/json')) {
    throw new HttpError(415, 'İstek JSON olmalı.');
  }
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 16 * 1024) throw new HttpError(413, 'İstek çok büyük.');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new HttpError(400, 'Geçersiz JSON.'); }
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function clientIp(req) {
  let ip = req.socket.remoteAddress || '';
  if (config.trustProxy && req.headers['x-forwarded-for']) {
    ip = String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return ip.replace(/^::ffff:/, '');
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [, saltHex, hashHex] = stored.split('$');
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

// Ad / soyad / telefon normalizasyonu (aynı kişiyi yakalamak için)
const normName = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
export function normPhone(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('0090')) d = d.slice(4);
  else if (d.startsWith('90') && d.length === 12) d = d.slice(2);
  else if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  return d;
}
const normEmail = (s) => String(s || '').trim().toLowerCase();

// "Süleyman Kaş" -> "S******* K**"
export function maskName(first, last) {
  const m = (w) => { const a = [...w]; return a[0].toLocaleUpperCase('tr-TR') + '*'.repeat(Math.min(Math.max(a.length - 1, 2), 6)); };
  return `${first} ${last}`.trim().split(/\s+/).map(m).join(' ');
}

// Basit hız sınırlayıcı (bellek içi)
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) { buckets.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++b.n > max) throw new HttpError(429, 'Çok fazla deneme yaptınız. Lütfen biraz sonra tekrar deneyin.');
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k); }, 60_000).unref();

// ---------- uygulama ----------

export function createApp(db, clock = () => Date.now()) {
  const today = () => dayKey(clock(), config.timeZone);

  const S = {
    userByEmail: 'SELECT * FROM users WHERE email = ?',
    userByIdentity: 'SELECT id FROM users WHERE identity_key = ?',
    userByIp: 'SELECT id FROM users WHERE reg_ip = ? LIMIT 1',
    insertUser: `INSERT INTO users (first_name, last_name, phone, email, password_hash, identity_key, reg_ip, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    insertSession: 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    sessionUser: `SELECT u.id, u.first_name, u.last_name, u.email FROM sessions s JOIN users u ON u.id = s.user_id
                  WHERE s.token_hash = ? AND s.expires_at > ?`,
    deleteSession: 'DELETE FROM sessions WHERE token_hash = ?',
    purgeSessions: 'DELETE FROM sessions WHERE expires_at < ?',
    dailyQ: 'SELECT question_id FROM daily_questions WHERE day = ?',
    unusedQ: `SELECT id FROM questions WHERE id NOT IN (SELECT question_id FROM daily_questions)
              ORDER BY random() LIMIT 1`,
    lruQ: `SELECT q.id FROM questions q JOIN daily_questions d ON d.question_id = q.id
           GROUP BY q.id ORDER BY MAX(d.day) ASC, random() LIMIT 1`,
    insertDaily: 'INSERT INTO daily_questions (day, question_id) VALUES (?, ?) ON CONFLICT (day) DO NOTHING',
    question: 'SELECT * FROM questions WHERE id = ?',
    attempt: 'SELECT * FROM attempts WHERE user_id = ? AND day = ?',
    startAttempt: `INSERT INTO attempts (user_id, day, question_id, started_at) VALUES (?, ?, ?, ?)
                   ON CONFLICT (user_id, day) DO NOTHING`,
    answerAttempt: `UPDATE attempts SET answered_at = ?, choice = ?, is_correct = ?, elapsed_ms = ?, points = ?
                    WHERE user_id = ? AND day = ? AND answered_at IS NULL`,
    board: `
      SELECT u.id, u.first_name, u.last_name,
             SUM(a.points) AS points,
             SUM(a.is_correct) AS correct,
             COUNT(*) AS answered,
             SUM(CASE WHEN a.is_correct = 1 THEN a.elapsed_ms ELSE 0 END) AS correct_ms,
             MIN(a.answered_at) AS first_at
      FROM attempts a JOIN users u ON u.id = a.user_id
      WHERE a.day BETWEEN ? AND ? AND a.answered_at IS NOT NULL
      GROUP BY u.id, u.first_name, u.last_name
      ORDER BY points DESC, correct DESC, correct_ms ASC, first_at ASC`,
  };
  // Postgres SUM/COUNT sonuçlarını sayıya çevir
  const num = (r) => ({ ...r, points: Number(r.points), correct: Number(r.correct), answered: Number(r.answered), correct_ms: Number(r.correct_ms) });
  const boardRows = async (from, to) => (await db.all(S.board, [from, to])).map(num);

  // Süresi dolmuş oturumları arada bir temizle
  setInterval(() => db.run(S.purgeSessions, [clock()]).catch(() => {}), 6 * 3600_000).unref();

  async function questionForDay(day) {
    const row = await db.get(S.dailyQ, [day]);
    if (row) return row.question_id;
    const pick = (await db.get(S.unusedQ)) || (await db.get(S.lruQ));
    if (!pick) throw new HttpError(503, 'Soru bankası boş.');
    // Aynı anda iki istek gelirse ilk yazan kazanır; sonra kaydı tekrar okuruz.
    await db.run(S.insertDaily, [day, pick.id]);
    return (await db.get(S.dailyQ, [day])).question_id;
  }

  async function publicQuestion(qid) {
    const row = await db.get(S.question, [qid]);
    return { id: row.id, text: row.text, code: row.code, options: JSON.parse(row.options) };
  }

  async function currentUser(req) {
    const token = parseCookies(req).sid;
    if (!token) return null;
    return db.get(S.sessionUser, [sha256(token), clock()]);
  }
  async function requireUser(req) {
    const u = await currentUser(req);
    if (!u) throw new HttpError(401, 'Lütfen giriş yapın.');
    return u;
  }

  async function sessionCookie(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const maxAge = config.sessionDays * 86400;
    await db.run(S.insertSession, [sha256(token), userId, clock() + maxAge * 1000]);
    return `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`;
  }

  function computePoints(correct, elapsedMs) {
    if (!correct) return 0;
    const ratio = Math.max(0, 1 - elapsedMs / (config.bonusWindowSec * 1000));
    return config.basePoints + Math.round(config.maxSpeedBonus * ratio);
  }

  async function leaderboard(period, offset, me) {
    const range = periodRange(period, today(), offset);
    const rows = await boardRows(range.from, range.to);
    let mine = null;
    const list = rows.map((r, i) => {
      const isMe = me && r.id === me.id;
      const item = {
        rank: i + 1,
        name: isMe ? `${r.first_name} ${r.last_name}` : maskName(r.first_name, r.last_name),
        points: r.points,
        correct: r.correct,
        answered: r.answered,
        avgMs: r.correct ? Math.round(r.correct_ms / r.correct) : null,
        isMe: !!isMe,
      };
      if (isMe) mine = item;
      return item;
    });
    return { period, offset, ...range, total: list.length, rows: list.slice(0, 100), me: mine };
  }

  // Benzersizlik ihlali (SQLite ve Postgres)
  const uniqueViolation = (e) => e && (e.code === '23505' || /UNIQUE constraint failed/.test(String(e.message)));
  const violatedField = (e) => {
    const s = `${e.constraint || ''} ${e.message || ''}`;
    if (/email/.test(s)) return 'email';
    if (/identity_key/.test(s)) return 'phone';
    return null;
  };

  // ---------- rotalar ----------
  const routes = {
    'POST /api/register': async (req) => {
      const ip = clientIp(req);
      rateLimit('reg:' + ip, 10, 15 * 60_000);
      const b = await readJson(req);
      const firstName = String(b.firstName || '').trim().replace(/\s+/g, ' ');
      const lastName = String(b.lastName || '').trim().replace(/\s+/g, ' ');
      const phone = normPhone(b.phone);
      const email = normEmail(b.email);
      const password = String(b.password || '');

      if (firstName.length < 2 || firstName.length > 50) throw new HttpError(400, 'Adınızı girin.', 'firstName');
      if (lastName.length < 2 || lastName.length > 50) throw new HttpError(400, 'Soyadınızı girin.', 'lastName');
      if (phone.length < 10 || phone.length > 15) throw new HttpError(400, 'Geçerli bir telefon numarası girin.', 'phone');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) throw new HttpError(400, 'Geçerli bir e-posta adresi girin.', 'email');
      if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Şifre en az 8 karakter olmalı.', 'password');

      const identityKey = `${normName(firstName)}|${normName(lastName)}|${phone}`;
      const DUP_EMAIL = new HttpError(409, 'Bu e-posta adresiyle zaten bir hesap var.', 'email');
      const DUP_ID = new HttpError(409, 'Bu ad, soyad ve telefon numarasıyla zaten bir hesap var.', 'phone');

      if (await db.get(S.userByEmail, [email])) throw DUP_EMAIL;
      if (await db.get(S.userByIdentity, [identityKey])) throw DUP_ID;
      if (config.blockDuplicateIp && await db.get(S.userByIp, [ip])) throw new HttpError(409, 'Bu IP adresinden zaten bir hesap oluşturulmuş.');

      let userId;
      try {
        const row = await db.get(S.insertUser, [firstName, lastName, phone, email, hashPassword(password), identityKey, ip, clock()]);
        userId = row.id;
      } catch (e) {
        // Aynı anda gelen iki kayıt: veritabanındaki UNIQUE kısıtı yakalar
        if (uniqueViolation(e)) throw violatedField(e) === 'phone' ? DUP_ID : DUP_EMAIL;
        throw e;
      }
      return [201, { ok: true, user: { firstName, lastName, email } }, { 'Set-Cookie': await sessionCookie(userId) }];
    },

    'POST /api/login': async (req) => {
      rateLimit('login:' + clientIp(req), 20, 15 * 60_000);
      const b = await readJson(req);
      const user = await db.get(S.userByEmail, [normEmail(b.email)]);
      if (!user || !verifyPassword(String(b.password || ''), user.password_hash)) {
        throw new HttpError(401, 'E-posta veya şifre hatalı.');
      }
      return [200, { ok: true, user: { firstName: user.first_name, lastName: user.last_name, email: user.email } },
        { 'Set-Cookie': await sessionCookie(user.id) }];
    },

    'POST /api/logout': async (req) => {
      const token = parseCookies(req).sid;
      if (token) await db.run(S.deleteSession, [sha256(token)]);
      return [200, { ok: true }, { 'Set-Cookie': `sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${config.secureCookies ? '; Secure' : ''}` }];
    },

    'GET /api/me': async (req) => {
      const u = await currentUser(req);
      return [200, { user: u ? { firstName: u.first_name, lastName: u.last_name, email: u.email } : null }];
    },

    'GET /api/today': async (req) => {
      const u = await requireUser(req);
      const day = today();
      const a = await db.get(S.attempt, [u.id, day]);
      const base = { day, serverNow: clock(), bonusWindowSec: config.bonusWindowSec, basePoints: config.basePoints, maxSpeedBonus: config.maxSpeedBonus };
      if (!a) return [200, { ...base, status: 'not_started' }];
      const question = await publicQuestion(a.question_id);
      if (a.answered_at == null) return [200, { ...base, status: 'in_progress', startedAt: a.started_at, question }];
      const full = await db.get(S.question, [a.question_id]);
      return [200, { ...base, status: 'answered', question, result: await resultOf(a, full, day, u) }];
    },

    'POST /api/today/start': async (req) => {
      const u = await requireUser(req);
      const day = today();
      const qid = await questionForDay(day);
      await db.run(S.startAttempt, [u.id, day, qid, clock()]);
      const a = await db.get(S.attempt, [u.id, day]);
      if (a.answered_at != null) throw new HttpError(409, 'Bugünün sorusunu zaten yanıtladınız.');
      return [200, { day, status: 'in_progress', startedAt: a.started_at, serverNow: clock(), question: await publicQuestion(a.question_id) }];
    },

    'POST /api/today/answer': async (req) => {
      const u = await requireUser(req);
      const b = await readJson(req);
      const day = today();
      const now = clock();
      const a = await db.get(S.attempt, [u.id, day]);
      if (!a) throw new HttpError(409, 'Önce günün sorusunu açın.');
      if (a.answered_at != null) throw new HttpError(409, 'Bugünün sorusunu zaten yanıtladınız.');
      const full = await db.get(S.question, [a.question_id]);
      const opts = JSON.parse(full.options);
      const choice = Number(b.choice);
      if (!Number.isInteger(choice) || choice < 0 || choice >= opts.length) throw new HttpError(400, 'Geçersiz seçim.');
      const correct = choice === full.correct_index ? 1 : 0;
      const elapsed = now - a.started_at;
      const points = computePoints(correct, elapsed);
      // "answered_at IS NULL" koşulu, aynı anda gönderilen iki cevaptan yalnızca birini kabul eder
      const { changes } = await db.run(S.answerAttempt, [now, choice, correct, elapsed, points, u.id, day]);
      if (!changes) throw new HttpError(409, 'Bugünün sorusunu zaten yanıtladınız.');
      const result = await resultOf(await db.get(S.attempt, [u.id, day]), full, day, u);
      return [200, { status: 'answered', result }];
    },

    'GET /api/leaderboard': async (req, url) => {
      const me = await currentUser(req);
      const period = url.searchParams.get('period') || 'day';
      if (!PERIODS.includes(period)) throw new HttpError(400, 'Geçersiz dönem.');
      const offset = Math.min(Number(url.searchParams.get('offset') || 0), 1000);
      return [200, await leaderboard(period, offset, me)];
    },

    // ---- yönetici (ADMIN_TOKEN gerekli) ----
    'GET /api/admin/questions': async (req) => {
      requireAdmin(req);
      const [questions, daily] = await Promise.all([
        db.all('SELECT * FROM questions ORDER BY id'),
        db.all('SELECT day, question_id FROM daily_questions ORDER BY day'),
      ]);
      const days = new Map();
      for (const d of daily) days.set(d.question_id, [...(days.get(d.question_id) || []), d.day]);
      return [200, { today: today(), questions: questions.map((r) => ({ ...r, options: JSON.parse(r.options), days: (days.get(r.id) || []).join(', ') })) }];
    },
    'POST /api/admin/questions': async (req) => {
      requireAdmin(req);
      const b = await readJson(req);
      const text = String(b.text || '').trim();
      const options = Array.isArray(b.options) ? b.options.map((o) => String(o).trim()).filter(Boolean) : [];
      const correct = Number(b.correct);
      if (text.length < 5) throw new HttpError(400, 'Soru metni gerekli.');
      if (options.length < 2 || options.length > 6) throw new HttpError(400, '2-6 seçenek girin.');
      if (!Number.isInteger(correct) || correct < 0 || correct >= options.length) throw new HttpError(400, 'Doğru seçenek geçersiz.');
      try {
        const code = b.code ? String(b.code) : null;
        const r = await db.get(`INSERT INTO questions (text, code, fingerprint, options, correct_index, explanation, created_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          [text, code, fingerprint(text, code), JSON.stringify(options), correct, b.explanation ? String(b.explanation) : null, clock()]);
        return [201, { ok: true, id: r.id }];
      } catch (e) {
        if (uniqueViolation(e)) throw new HttpError(409, 'Bu soru zaten var.');
        throw e;
      }
    },
    'POST /api/admin/schedule': async (req) => {
      requireAdmin(req);
      const b = await readJson(req);
      const day = String(b.day || '');
      const qid = Number(b.questionId);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'Gün YYYY-AA-GG biçiminde olmalı.');
      if (day <= today()) throw new HttpError(400, 'Yalnızca gelecek günler planlanabilir.');
      if (!(await db.get(S.question, [qid]))) throw new HttpError(404, 'Soru bulunamadı.');
      await db.run('INSERT INTO daily_questions (day, question_id) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET question_id = excluded.question_id', [day, qid]);
      return [200, { ok: true }];
    },
  };

  function requireAdmin(req) {
    const t = String(req.headers['x-admin-token'] || '');
    if (!config.adminToken || t.length !== config.adminToken.length ||
        !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(config.adminToken))) {
      throw new HttpError(403, 'Yetkisiz.');
    }
  }

  async function resultOf(a, full, day, u) {
    const board = await boardRows(day, day);
    const rank = board.findIndex((r) => r.id === u.id) + 1;
    return {
      choice: a.choice,
      correct: !!a.is_correct,
      correctIndex: full.correct_index,
      explanation: full.explanation,
      elapsedMs: a.elapsed_ms,
      points: a.points,
      dailyRank: rank || null,
      dailyTotal: board.length,
    };
  }

  // ---------- statik dosyalar ----------
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
  function serveStatic(res, pathname) {
    if (pathname === '/') pathname = '/index.html';
    if (pathname === '/admin') pathname = '/admin.html';
    const file = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return false;
    let data;
    try { data = fs.readFileSync(file); } catch { return false; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC_HEADERS });
    res.end(data);
    return true;
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) {
        const [status, body, headers] = await route(req, url);
        return sendJson(res, status, body, headers);
      }
      if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Bulunamadı.');
      if (req.method === 'GET' && serveStatic(res, url.pathname)) return;
      if (req.method === 'GET' && serveStatic(res, '/index.html')) return;
      throw new HttpError(404, 'Bulunamadı.');
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message, field: e.field });
      console.error(e);
      return sendJson(res, 500, { error: 'Sunucu hatası.' });
    }
  };
}

// Doğrudan çalıştırıldığında sunucuyu başlat
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const db = await openDb({ databaseUrl: config.databaseUrl, file: config.dbFile });
  http.createServer(createApp(db)).listen(config.port, () => {
    console.log(`SQLdaily http://localhost:${config.port} adresinde çalışıyor ` +
      `(veritabanı: ${db.dialect === 'pg' ? 'PostgreSQL' : 'SQLite ' + config.dbFile}, saat dilimi: ${config.timeZone})`);
  });
}
