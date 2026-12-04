import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

const parseGame = (game: any) => ({
  ...game,
  last_move: game.last_move ? (typeof game.last_move === 'string' ? JSON.parse(game.last_move) : game.last_move) : null,
  move_history: game.move_history ? (typeof game.move_history === 'string' ? JSON.parse(game.move_history) : game.move_history) : []
});

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const url = new URL(context.request.url);
    const game_id = url.searchParams.get("game_id");

    if (!game_id) {
      return new Response(JSON.stringify({ error: "Missing game_id" }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      });
    }

    const game: any = await context.env.DB.prepare("SELECT * FROM games WHERE id = ?").bind(game_id).first();
    if (!game) {
      return new Response(JSON.stringify({ error: "对局不存在" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    }

    return new Response(JSON.stringify({ success: true, game: parseGame(game) }), {
      headers: { "Content-Type": "application/json" }
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
};
