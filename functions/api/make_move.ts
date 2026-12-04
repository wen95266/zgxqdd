import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { game_id, board_fen, turn, last_move, move_history, winner, result_reason } =
      await context.request.json() as {
        game_id: string;
        board_fen?: string;
        turn?: string;
        last_move?: any;
        move_history?: any[];
        winner?: string | null;
        result_reason?: string;
      };

    if (!game_id) {
      return new Response(JSON.stringify({ error: "Missing game_id" }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      });
    }

    const now = Date.now();
    const status = winner ? 'finished' : 'active';

    await context.env.DB.prepare(`
      UPDATE games
      SET board_fen = COALESCE(?, board_fen),
          turn = COALESCE(?, turn),
          last_move = ?,
          move_history = ?,
          winner = COALESCE(?, winner),
          result_reason = COALESCE(?, result_reason),
          status = ?,
          updated_at = ?
      WHERE id = ?
    `).bind(
      board_fen ?? null,
      turn ?? null,
      last_move ? JSON.stringify(last_move) : null,
      JSON.stringify(move_history || []),
      winner ?? null,
      result_reason ?? null,
      status,
      now,
      game_id
    ).run();

    const updated = await context.env.DB.prepare("SELECT * FROM games WHERE id = ?").bind(game_id).first();

    return new Response(JSON.stringify({ success: true, game: updated }), {
      headers: { "Content-Type": "application/json" }
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
};
