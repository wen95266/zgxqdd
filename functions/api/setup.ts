import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  try {
    await context.env.DB.exec(`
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
      );
    `);

    const result = await context.env.DB.exec(`
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY,
        creator_id TEXT,
        opponent_id TEXT,
        min_level INTEGER DEFAULT 0,
        stake INTEGER DEFAULT 0,
        status TEXT DEFAULT 'waiting',
        board_fen TEXT,
        turn TEXT DEFAULT 'red',
        last_move TEXT,
        move_history TEXT,
        winner TEXT,
        result_reason TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );
    `);

    return new Response(JSON.stringify({
      message: "Database initialized successfully.",
      details: result
    }), {
      headers: { "Content-Type": "application/json" }
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
}
