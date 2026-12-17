import { app } from "electron";
import Database from "better-sqlite3";
import * as path from "path";

let db: Database.Database | null = null;

export interface RewriteRecord {
  id: number;
  input_text: string;
  output_text: string;
  system_prompt: string;
  model: string;
  target: string;
  created_at: string;
}

export function getDb(): Database.Database {
  if (db) return db;

  const dbPath = path.join(app.getPath("userData"), "morph.db");
  db = new Database(dbPath);

  // Enable WAL mode for better concurrent read performance
  db.pragma("journal_mode = WAL");

  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS rewrites (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      input_text    TEXT NOT NULL,
      output_text   TEXT NOT NULL,
      system_prompt TEXT NOT NULL,
      model         TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_rewrites_created_at ON rewrites(created_at DESC);
    CREATE TABLE IF NOT EXISTS logins (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      label        TEXT NOT NULL,
      username     TEXT NOT NULL,
      password_enc BLOB NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // v1 rows predate the target column
  try {
    db.exec("ALTER TABLE rewrites ADD COLUMN target TEXT NOT NULL DEFAULT 'generic'");
  } catch {
    // already there
  }

  return db;
}

export function insertRewrite(
  input: string,
  output: string,
  systemPrompt: string,
  model: string,
  target: string
): RewriteRecord {
  const db = getDb();
  const stmt = db.prepare(
    "INSERT INTO rewrites (input_text, output_text, system_prompt, model, target) VALUES (?, ?, ?, ?, ?)"
  );
  const result = stmt.run(input, output, systemPrompt, model, target);
  return db.prepare("SELECT * FROM rewrites WHERE id = ?").get(result.lastInsertRowid) as RewriteRecord;
}

export function getHistory(limit: number = 50, offset: number = 0): RewriteRecord[] {
  const db = getDb();
  return db.prepare("SELECT * FROM rewrites ORDER BY created_at DESC LIMIT ? OFFSET ?").all(limit, offset) as RewriteRecord[];
}

export function deleteRewrite(id: number): void {
  const db = getDb();
  db.prepare("DELETE FROM rewrites WHERE id = ?").run(id);
}

export function clearHistory(): void {
  const db = getDb();
  db.prepare("DELETE FROM rewrites").run();
}

/** What the renderer may see. password_enc stays in main. */
export interface LoginRow {
  id: number;
  label: string;
  username: string;
}

export function listLogins(): LoginRow[] {
  return getDb().prepare("SELECT id, label, username FROM logins ORDER BY label COLLATE NOCASE").all() as LoginRow[];
}

export function getLoginSecret(id: number): (LoginRow & { password_enc: Buffer }) | undefined {
  return getDb().prepare("SELECT id, label, username, password_enc FROM logins WHERE id = ?").get(id) as any;
}

export function insertLogin(label: string, username: string, passwordEnc: Buffer): void {
  getDb().prepare("INSERT INTO logins (label, username, password_enc) VALUES (?, ?, ?)").run(label, username, passwordEnc);
}

/** passwordEnc null keeps the stored password. */
export function updateLogin(id: number, label: string, username: string, passwordEnc: Buffer | null): void {
  if (passwordEnc) {
    getDb().prepare("UPDATE logins SET label = ?, username = ?, password_enc = ? WHERE id = ?").run(label, username, passwordEnc, id);
  } else {
    getDb().prepare("UPDATE logins SET label = ?, username = ? WHERE id = ?").run(label, username, id);
  }
}

export function deleteLogin(id: number): void {
  getDb().prepare("DELETE FROM logins WHERE id = ?").run(id);
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
