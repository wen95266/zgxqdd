import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

const parseGame = (game: any) => ({
  ...game,
  last_move: game.last_move ? (typeof game.last_move === 'string' ? JSON.parse(game.last_move) : game.last_move) : null,
  move_history: game.move_history ? (typeof game.move_history === 'string' ? JSON.parse(game.move_history) : game.move_history) : []
});

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { telegram_id, game_id, user_level } = await context.request.json() as {
      telegram_id: string;
      game_id: string;
      user_level: number;
    };

    if (!telegram_id || !game_id) {
      return new Response(JSON.stringify({ error: "Missing parameters" }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      });
    }

    const game: any = await context.env.DB.prepare("SELECT * FROM games WHERE id = ?").bind(game_id).first();

    if (!game) {
      return new Response(JSON.stringify({ error: "对局不存在或已失效" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (game.status !== 'waiting') {
      if (game.creator_id === telegram_id || game.opponent_id === telegram_id) {
        return new Response(JSON.stringify({ success: true, message: "重连成功", game: parseGame(game) }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ error: "对局已开始或已结束" }), {
        status: 403,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (game.creator_id === telegram_id) {
      return new Response(JSON.stringify({ success: true, message: "等待对手加入...", game: parseGame(game) }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (user_level < (game.min_level || 0)) {
      return new Response(JSON.stringify({ error: `您的等级不足 (Lv.${user_level})，对方限制为 Lv.${game.min_level}+` }), {
        status: 403,
        headers: { "Content-Type": "application/json" }
      });
    }

    const now = Date.now();
    await context.env.DB.prepare("UPDATE games SET opponent_id = ?, status = 'active', updated_at = ? WHERE id = ?")
      .bind(telegram_id, now, game_id)
      .run();

    const updated: any = await context.env.DB.prepare("SELECT * FROM games WHERE id = ?").bind(game_id).first();

    return new Response(JSON.stringify({ success: true, message: "加入对局成功！", game: parseGame(updated) }), {
      headers: { "Content-Type": "application/json" }
    });

  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
}
