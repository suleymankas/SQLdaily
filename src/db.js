import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { QUESTIONS } from './questions.js';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name    TEXT NOT NULL,
      last_name     TEXT NOT NULL,
      phone         TEXT NOT NULL,
      email         TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      identity_key  TEXT NOT NULL UNIQUE,   -- normalize(ad|soyad|telefon)
      reg_ip        TEXT NOT NULL,
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_users_reg_ip ON users(reg_ip);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS questions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      text          TEXT NOT NULL UNIQUE,
      code          TEXT,
      options       TEXT NOT NULL,          -- JSON dizi
      correct_index INTEGER NOT NULL,
      explanation   TEXT,
      created_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_questions (
      day         TEXT PRIMARY KEY,         -- YYYY-MM-DD (yarışma saat dilimi)
      question_id INTEGER NOT NULL REFERENCES questions(id)
    );

    CREATE TABLE IF NOT EXISTS attempts (
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day          TEXT NOT NULL,
      question_id  INTEGER NOT NULL REFERENCES questions(id),
      started_at   INTEGER NOT NULL,
      answered_at  INTEGER,
      choice       INTEGER,
      is_correct   INTEGER,
      elapsed_ms   INTEGER,
      points       INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    );
    CREATE INDEX IF NOT EXISTS ix_attempts_day ON attempts(day);
  `);

  // Soru bankasını yükle (metni aynı olan soru tekrar eklenmez)
  const ins = db.prepare(`INSERT OR IGNORE INTO questions (text, code, options, correct_index, explanation, created_at)
                          VALUES (?, ?, ?, ?, ?, ?)`);
  const now = Date.now();
  for (const q of QUESTIONS) {
    ins.run(q.text, q.code ?? null, JSON.stringify(q.options), q.correct, q.explanation ?? null, now);
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
