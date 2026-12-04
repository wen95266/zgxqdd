import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

const ensureUserColumns = async (db: D1Database) => {
  const migrations = [
    "ALTER TABLE users ADD COLUMN wins INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN losses INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN draws INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN streak INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN max_streak INTEGER DEFAULT 0"
  ];
  for (const sql of migrations) {
    try {
      await db.prepare(sql).run();
    } catch (_) {
      // Column already exists
    }
  }
};

export const onRequest: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const telegram_id = url.searchParams.get("telegram_id");
  const username = url.searchParams.get("username") || "Unknown";

  if (!telegram_id) {
    return new Response(JSON.stringify({ error: "Missing telegram_id" }), {
      status: 400,
      headers: { "Content-Type": "application/json" }
    });
  }

  try {
    let user: any = await context.env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?").bind(telegram_id).first();

    if (!user) {
      await ensureUserColumns(context.env.DB);
      const now = Date.now();
      await context.env.DB.prepare(
        "INSERT INTO users (telegram_id, username, points, wins, losses, draws, streak, max_streak, last_signin, created_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, ?)"
      ).bind(telegram_id, username, 300, 0, now).run();

      user = await context.env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?").bind(telegram_id).first();
    } else if (username && username !== "Unknown" && user.username !== username) {
      await context.env.DB.prepare("UPDATE users SET username = ? WHERE telegram_id = ?").bind(username, telegram_id).run();
      user.username = username;
    }

    return new Response(JSON.stringify(user), {
      headers: { "Content-Type": "application/json" }
    });

  } catch (e: any) {
    const errStr = String(e.message || e);
    if (errStr.includes("no such table")) {
      try {
        await context.env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            telegram_id TEXT UNIQUE,
            username TEXT,
            points INTEGER DEFAULT 0,
            wins INTEGER DEFAULT 0,
            losses INTEGER DEFAULT 0,
            draws INTEGER DEFAULT 0,
            streak INTEGER DEFAULT 0,
            max_streak INTEGER DEFAULT 0,
            last_signin INTEGER DEFAULT 0,
            created_at INTEGER
          )
        `).run();

        const now = Date.now();
        await context.env.DB.prepare(
          "INSERT INTO users (telegram_id, username, points, wins, losses, draws, streak, max_streak, last_signin, created_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, ?)"
        ).bind(telegram_id, username, 300, 0, now).run();

        const user = await context.env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?").bind(telegram_id).first();
        return new Response(JSON.stringify(user), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (retryErr: any) {
        return new Response(JSON.stringify({ error: "Failed to auto-create table/user", details: retryErr.message }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
}
