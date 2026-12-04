import type { D1Database, PagesFunction } from '../types';

interface Env {
  DB: D1Database;
}

const WIN_REWARDS: Record<string, number> = {
  beginner: 20,
  intermediate: 30,
  master: 50,
  grandmaster: 80
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { telegram_id, result, difficulty } = await context.request.json() as {
      telegram_id: string;
      result: 'win' | 'loss' | 'draw';
      difficulty?: string;
    };

    if (!telegram_id || !result) {
      return new Response(JSON.stringify({ error: "Missing parameters" }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      });
    }

    const user: any = await context.env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?").bind(telegram_id).first();
    if (!user) {
      return new Response(JSON.stringify({ error: "User not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    }

    let change = 0;
    let message = "";

    if (result === 'win') {
      change = WIN_REWARDS[difficulty || 'master'] ?? 50;
      message = `胜利！获得 ${change} 积分`;
    } else if (result === 'draw') {
      change = 5;
      message = "握手言和！获得 5 积分";
    } else {
      change = 0;
      message = "惜败一局，再接再厉";
    }

    const newPoints = Math.max(0, (user.points || 0) + change);
    const wins = result === 'win' ? (user.wins || 0) + 1 : (user.wins || 0);
    const losses = result === 'loss' ? (user.losses || 0) + 1 : (user.losses || 0);
    const draws = result === 'draw' ? (user.draws || 0) + 1 : (user.draws || 0);
    const streak = result === 'win' ? (user.streak || 0) + 1 : 0;
    const maxStreak = Math.max(user.max_streak || 0, streak);

    try {
      await context.env.DB.prepare(
        "UPDATE users SET points = ?, wins = ?, losses = ?, draws = ?, streak = ?, max_streak = ? WHERE telegram_id = ?"
      )
        .bind(newPoints, wins, losses, draws, streak, maxStreak, telegram_id)
        .run();
    } catch (_) {
      // Fallback for legacy schema without stats columns
      await context.env.DB.prepare("UPDATE users SET points = ? WHERE telegram_id = ?")
        .bind(newPoints, telegram_id)
        .run();
    }

    return new Response(JSON.stringify({
      success: true,
      points: newPoints,
      wins,
      losses,
      draws,
      streak,
      max_streak: maxStreak,
      message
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
