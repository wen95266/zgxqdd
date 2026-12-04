import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

const INITIAL_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';

const ensureGamesSchema = async (db: D1Database) => {
  await db.exec(`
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
  const cols = [
    "ALTER TABLE games ADD COLUMN stake INTEGER DEFAULT 0",
    "ALTER TABLE games ADD COLUMN board_fen TEXT",
    "ALTER TABLE games ADD COLUMN turn TEXT DEFAULT 'red'",
    "ALTER TABLE games ADD COLUMN last_move TEXT",
    "ALTER TABLE games ADD COLUMN move_history TEXT",
    "ALTER TABLE games ADD COLUMN winner TEXT",
    "ALTER TABLE games ADD COLUMN result_reason TEXT",
    "ALTER TABLE games ADD COLUMN updated_at INTEGER"
  ];
  for (const sql of cols) {
    try { await db.prepare(sql).run(); } catch (_) {}
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { telegram_id, min_level, stake } = await context.request.json() as {
      telegram_id: string;
      min_level?: number;
      stake?: number;
    };

    if (!telegram_id) {
      return new Response(JSON.stringify({ error: "Missing parameters" }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      });
    }

    const game_id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const now = Date.now();

    try {
      await context.env.DB.prepare(
        "INSERT INTO games (id, creator_id, min_level, stake, status, board_fen, turn, move_history, created_at, updated_at) VALUES (?, ?, ?, ?, 'waiting', ?, 'red', '[]', ?, ?)"
      ).bind(game_id, telegram_id, min_level || 0, stake || 0, INITIAL_FEN, now, now).run();
    } catch (_) {
      await ensureGamesSchema(context.env.DB);
      await context.env.DB.prepare(
        "INSERT INTO games (id, creator_id, min_level, stake, status, board_fen, turn, move_history, created_at, updated_at) VALUES (?, ?, ?, ?, 'waiting', ?, 'red', '[]', ?, ?)"
      ).bind(game_id, telegram_id, min_level || 0, stake || 0, INITIAL_FEN, now, now).run();
    }

    return new Response(JSON.stringify({ success: true, game_id }), {
      headers: { "Content-Type": "application/json" }
    });

  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
}
