import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const INITIAL_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';

// Dev middleware plugin to handle /api requests during local development without needing Wrangler
function devApiPlugin(env: Record<string, string>) {
  const users = new Map<string, any>();
  const games = new Map<string, any>();

  const getOrCreateUser = (telegram_id: string, username = '棋坛行者') => {
    let user = users.get(telegram_id);
    if (!user) {
      user = {
        id: users.size + 1,
        telegram_id,
        username,
        points: 300,
        wins: 0,
        losses: 0,
        draws: 0,
        streak: 0,
        max_streak: 0,
        last_signin: 0,
        created_at: Date.now()
      };
      users.set(telegram_id, user);
    }
    return user;
  };

  return {
    name: 'dev-api-middleware',
    configureServer(server: any) {
      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (!req.url?.startsWith('/api/')) {
          return next();
        }

        const url = new URL(req.url, 'http://localhost');
        const pathname = url.pathname;

        res.setHeader('Content-Type', 'application/json');

        const getBody = async (): Promise<any> => {
          return new Promise((resolve) => {
            let body = '';
            req.on('data', (chunk: any) => { body += chunk; });
            req.on('end', () => {
              try {
                resolve(body ? JSON.parse(body) : {});
              } catch {
                resolve({});
              }
            });
          });
        };

        if (pathname === '/api/config') {
          return res.end(JSON.stringify({
            group_url: env.TELEGRAM_GROUP_URL || process.env.TELEGRAM_GROUP_URL || "https://t.me/qiyebott_bot",
            bot_app_url: env.TELEGRAM_BOT_APP_URL || process.env.TELEGRAM_BOT_APP_URL || "https://t.me/qiyebott_bot/game"
          }));
        }

        if (pathname === '/api/user') {
          const telegram_id = url.searchParams.get("telegram_id") || "dev_user_123";
          const username = url.searchParams.get("username") || "棋坛行者";
          const user = getOrCreateUser(telegram_id, username);
          if (username && username !== 'Unknown' && user.username !== username) {
            user.username = username;
          }
          return res.end(JSON.stringify(user));
        }

        if (pathname === '/api/signin') {
          const body = await getBody();
          const tid = body.telegram_id || "dev_user_123";
          const user = getOrCreateUser(tid);

          const lastSignin = new Date(user.last_signin);
          const now = new Date();
          const isSameDay = lastSignin.toDateString() === now.toDateString();

          if (isSameDay && user.last_signin !== 0) {
            return res.end(JSON.stringify({ success: false, message: "今天已经签到过了", points: user.points, last_signin: user.last_signin }));
          }

          user.points = (user.points || 0) + 100;
          user.last_signin = now.getTime();
          users.set(tid, user);
          return res.end(JSON.stringify({ success: true, message: "签到成功！获得 100 积分", points: user.points, last_signin: user.last_signin }));
        }

        if (pathname === '/api/deduct_points') {
          const body = await getBody();
          const tid = body.telegram_id || "dev_user_123";
          const amount = Number(body.amount || 0);
          const user = getOrCreateUser(tid);

          if (user.points < amount) {
            res.statusCode = 403;
            return res.end(JSON.stringify({ error: "积分不足" }));
          }
          user.points -= amount;
          users.set(tid, user);
          return res.end(JSON.stringify({ success: true, points: user.points }));
        }

        if (pathname === '/api/create_game') {
          const body = await getBody();
          const game_id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
          games.set(game_id, {
            id: game_id,
            creator_id: body.telegram_id || "dev_user_123",
            opponent_id: null,
            min_level: body.min_level || 0,
            stake: body.stake || 0,
            status: 'waiting',
            board_fen: INITIAL_FEN,
            turn: 'red',
            last_move: null,
            move_history: [],
            winner: null,
            result_reason: null,
            created_at: Date.now(),
            updated_at: Date.now()
          });
          return res.end(JSON.stringify({ success: true, game_id }));
        }

        if (pathname === '/api/join_game') {
          const body = await getBody();
          let game = games.get(body.game_id);
          if (!game) {
            game = {
              id: body.game_id,
              creator_id: "host_user",
              opponent_id: body.telegram_id,
              min_level: 0,
              stake: 0,
              status: 'active',
              board_fen: INITIAL_FEN,
              turn: 'red',
              last_move: null,
              move_history: [],
              winner: null,
              result_reason: null,
              created_at: Date.now(),
              updated_at: Date.now()
            };
          } else if (game.creator_id !== body.telegram_id && !game.opponent_id) {
            if (Number(body.user_level || 0) < Number(game.min_level || 0)) {
              res.statusCode = 403;
              return res.end(JSON.stringify({ error: `您的等级不足 (Lv.${body.user_level})，对方限制为 Lv.${game.min_level}+` }));
            }
            game.opponent_id = body.telegram_id;
            game.status = 'active';
            game.updated_at = Date.now();
          }
          games.set(body.game_id, game);
          return res.end(JSON.stringify({
            success: true,
            message: game.creator_id === body.telegram_id ? (game.opponent_id ? "对手已入局" : "等待对手加入...") : "加入对局成功！",
            game
          }));
        }

        if (pathname === '/api/game_state') {
          const game_id = url.searchParams.get("game_id");
          const game = game_id ? games.get(game_id) : null;
          if (!game) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ error: "对局不存在" }));
          }
          return res.end(JSON.stringify({ success: true, game }));
        }

        if (pathname === '/api/make_move') {
          const body = await getBody();
          const game = games.get(body.game_id);
          if (!game) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ error: "对局不存在" }));
          }
          game.board_fen = body.board_fen ?? game.board_fen;
          game.turn = body.turn ?? game.turn;
          game.last_move = body.last_move ?? game.last_move;
          game.move_history = body.move_history ?? game.move_history;
          if (body.winner) {
            game.winner = body.winner;
            game.result_reason = body.result_reason || '';
            game.status = 'finished';
          }
          game.updated_at = Date.now();
          games.set(body.game_id, game);
          return res.end(JSON.stringify({ success: true, game }));
        }

        if (pathname === '/api/game_result') {
          const body = await getBody();
          const tid = body.telegram_id || "dev_user_123";
          const result = body.result as 'win' | 'loss' | 'draw';
          const difficulty = body.difficulty as string | undefined;
          const user = getOrCreateUser(tid);

          const winRewards: Record<string, number> = {
            beginner: 20,
            intermediate: 30,
            master: 50,
            grandmaster: 80
          };
          const change = result === 'win'
            ? (winRewards[difficulty || 'master'] ?? 50)
            : (result === 'draw' ? 5 : 0);

          user.points = Math.max(0, (user.points || 0) + change);
          if (result === 'win') {
            user.wins = (user.wins || 0) + 1;
            user.streak = (user.streak || 0) + 1;
            user.max_streak = Math.max(user.max_streak || 0, user.streak);
          } else if (result === 'draw') {
            user.draws = (user.draws || 0) + 1;
            user.streak = 0;
          } else {
            user.losses = (user.losses || 0) + 1;
            user.streak = 0;
          }
          users.set(tid, user);

          const message = result === 'win'
            ? `胜利！获得 ${change} 积分`
            : result === 'draw'
              ? `握手言和！获得 ${change} 积分`
              : `惜败一局，再接再厉`;

          return res.end(JSON.stringify({ success: true, points: user.points, user, message }));
        }

        if (pathname === '/api/create_invoice') {
          return res.end(JSON.stringify({ success: false, error: "本地预览未配置 BOT_TOKEN，将切换测试模式充值" }));
        }

        if (pathname === '/api/buy_points') {
          const body = await getBody();
          const tid = body.telegram_id || "dev_user_123";
          const stars = Number(body.stars || 1);
          const pointsToAdd = body.points ? Number(body.points) : stars * 500;
          const user = getOrCreateUser(tid);
          user.points = (user.points || 0) + pointsToAdd;
          users.set(tid, user);
          return res.end(JSON.stringify({ success: true, points: user.points }));
        }

        if (pathname === '/api/gemini') {
          const body = await getBody();
          const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY || env.GEMINI_API_KEY || env.API_KEY || '';
          if (!apiKey) {
            res.statusCode = 500;
            return res.end(JSON.stringify({ error: "GEMINI_API_KEY 未配置，请在 Settings > Secrets 中添加密钥。" }));
          }

          try {
            const { GoogleGenAI, Type } = await import('@google/genai');
            const ai = new GoogleGenAI({
              apiKey,
              httpOptions: {
                headers: {
                  'User-Agent': 'aistudio-build'
                }
              }
            });
            const response = await ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: body.prompt,
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    bestMoveIndex: { type: Type.INTEGER },
                    reasoning: { type: Type.STRING }
                  },
                  required: ['bestMoveIndex']
                }
              }
            });
            return res.end(JSON.stringify({ text: response.text }));
          } catch (err: any) {
            res.statusCode = 500;
            return res.end(JSON.stringify({ error: err.message || "AI Error" }));
          }
        }

        next();
      });
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, (process as any).cwd(), '');
  return {
    plugins: [
      react(),
      tailwindcss(),
      devApiPlugin(env)
    ],
    build: {
      outDir: 'dist',
    }
  };
});
