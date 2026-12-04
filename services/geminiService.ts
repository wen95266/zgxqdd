import { BoardState, Color, Move, ROWS, COLS } from '../types';
import { searchBestMove, AIDifficulty, getMoveName, getAllLegalMoves } from '../utils/engine';
import { boardToFen } from '../utils/gameLogic';

const boardToString = (board: BoardState): string => {
  let str = "   0  1  2  3  4  5  6  7  8\n";
  for (let y = 0; y < ROWS; y++) {
    str += `${y} `;
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (!p) str += " . ";
      else {
        const c = p.color === Color.RED ? 'R' : 'B';
        const t = p.type === 'horse' ? 'N' : p.type === 'elephant' ? 'B' : p.type === 'general' ? 'K' : p.type.charAt(0).toUpperCase();
        str += `${c}${t} `;
      }
    }
    str += "\n";
  }
  return str;
};

interface CloudCallResult {
  move?: Move;
  reasoning?: string;
  error?: string;
}

const callCloudGemini = async (
  prompt: string,
  allMoves: { move: Move; notation: string }[]
): Promise<CloudCallResult> => {
  try {
    const res = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { error: data.error || `云端接口异常 (${res.status})` };
    }

    let parsed: any = null;
    if (typeof data.text === 'object' && data.text !== null) {
      parsed = data.text;
    } else if (typeof data.text === 'string') {
      let text = data.text.replace(/```json/g, '').replace(/```/g, '').trim();
      const jsonStart = text.indexOf('{');
      const jsonEnd = text.lastIndexOf('}');
      if (jsonStart !== -1 && jsonEnd !== -1) {
        text = text.substring(jsonStart, jsonEnd + 1);
      }
      parsed = JSON.parse(text);
    } else if (data.bestMoveIndex !== undefined) {
      parsed = data;
    }

    if (parsed) {
      const idx = parsed.bestMoveIndex;
      if (typeof idx === 'number' && idx >= 0 && idx < allMoves.length) {
        return {
          move: allMoves[idx].move,
          reasoning: parsed.reasoning || "Gemini 深度推演推荐招法"
        };
      }
    }
    return { error: "云端返回格式无法解析" };
  } catch (e: any) {
    return { error: e?.message || "云端服务连接超时" };
  }
};

export const getAiMove = async (
  board: BoardState,
  turn: Color = Color.BLACK,
  difficulty: AIDifficulty = 'master',
  useCloudAi: boolean = false,
  recentFens: string[] = []
): Promise<{ move: Move; reasoning?: string; source: 'cloud' | 'local'; cloudError?: string } | null> => {
  // 1. 获取所有严格合法且经过启发式排序的走法
  const scoredLegalMoves = getAllLegalMoves(board, turn);
  if (scoredLegalMoves.length === 0) {
    return null;
  }

  let cloudError: string | undefined;

  // 2. 如果开启了云端 Gemini 分析，传入完整盘面、FEN 和预排序合法走法
  if (useCloudAi) {
    const legalCandidates = scoredLegalMoves.slice(0, 18).map(sm => ({
      move: sm.move,
      notation: getMoveName(board, sm.move)
    }));

    const fen = boardToFen(board, turn);
    const visual = boardToString(board);
    const sideName = turn === Color.RED ? "红方" : "黑方";
    const candidatesStr = legalCandidates.map((m, i) => `[${i}]: ${m.notation}`).join(', ');

    const prompt = `你是一位中国象棋特级大师。当前轮到${sideName}走棋。\n` +
      `局面 FEN: ${fen}\n` +
      `棋盘格局 (R=红, B=黑, K=将帅, A=士, B=象, N=马, R=车, C=炮, P=兵卒):\n${visual}\n` +
      `候选合法走法(已按搜索优先级排序): ${candidatesStr}\n` +
      `决断原则：\n` +
      `1. 应将解杀：受将军或有失子危机时优先化解；\n` +
      `2. 杀势凌厉：把握双车错、卧槽马、重炮、马后炮等连续攻杀；\n` +
      `3. 抢占要道：车占肋道或下二道，马跃要津，炮镇中路；\n` +
      `4. 避免送吃：不孤军深入无援送子。\n` +
      `请输出严格 JSON 格式：\n{"bestMoveIndex": 数字, "reasoning": "简短战术理由（不超过22字）"}`;

    const cloudResult = await callCloudGemini(prompt, legalCandidates);
    if (cloudResult.move) {
      return {
        move: cloudResult.move,
        reasoning: cloudResult.reasoning,
        source: 'cloud'
      };
    }
    cloudError = cloudResult.error;
  }

  // 3. 本地特级大师 Alpha-Beta 引擎 (集成开局库、PST、增量哈希、抱负窗口与置换表)
  const engineMove = searchBestMove(board, turn, difficulty, recentFens);
  if (engineMove) {
    return {
      move: engineMove,
      reasoning: "弈算引擎推演",
      source: 'local',
      cloudError
    };
  }

  return {
    move: scoredLegalMoves[0].move,
    reasoning: "弈算引擎推演",
    source: 'local',
    cloudError
  };
};

// Backward-compatible export
export const getGeminiMove = async (board: BoardState): Promise<Move | null> => {
  const res = await getAiMove(board, Color.BLACK, 'master', false);
  return res ? res.move : null;
};
