import { BoardState, Color, Move, ROWS, COLS } from '../types';
import {
  AIDifficulty,
  getEvaluatedTopMoves,
  getMoveName,
  searchBestMoveAsync,
} from '../utils/engine';
import { boardToFen } from '../utils/gameLogic';

const boardToString = (board: BoardState): string => {
  let str = '   0  1  2  3  4  5  6  7  8\n';
  for (let y = 0; y < ROWS; y++) {
    str += `${y} `;
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (!p) str += ' . ';
      else {
        const c = p.color === Color.RED ? 'R' : 'B';
        const t =
          p.type === 'horse'
            ? 'N'
            : p.type === 'elephant'
              ? 'B'
              : p.type === 'general'
                ? 'K'
                : p.type.charAt(0).toUpperCase();
        str += `${c}${t} `;
      }
    }
    str += '\n';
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
      body: JSON.stringify({ prompt }),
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
          reasoning: parsed.reasoning || 'Gemini 深度推演推荐招法',
        };
      }
    }
    return { error: '云端返回格式无法解析' };
  } catch (e: any) {
    return { error: e?.message || '云端服务连接超时' };
  }
};

export const getAiMove = async (
  board: BoardState,
  turn: Color = Color.BLACK,
  difficulty: AIDifficulty = 'master',
  useCloudAi: boolean = false,
  recentFens: string[] = []
): Promise<{ move: Move; reasoning?: string; source: 'cloud' | 'local'; cloudError?: string } | null> => {
  let cloudError: string | undefined;

  // 1. 若开启云端大模型协同：先用本地 Alpha-Beta 引擎深度精筛出 Top 候选着法，杜绝大模型走出漏算昏招
  if (useCloudAi) {
    const evaluatedTop = getEvaluatedTopMoves(board, turn, 8, 650);
    if (evaluatedTop.length === 0) {
      return null;
    }

    const bestScore = evaluatedTop[0].score;
    // 严格筛选分差在 45 分以内的顶级着法（绝不给模型提供亏损败招）
    const soundCandidates = evaluatedTop.filter((c, i) => i === 0 || bestScore - c.score <= 45);
    const legalCandidates = soundCandidates.slice(0, 6);

    const fen = boardToFen(board, turn);
    const visual = boardToString(board);
    const sideName = turn === Color.RED ? '红方' : '黑方';
    const candidatesStr = legalCandidates
      .map((m, i) => `[${i}]: ${m.notation} (引擎分:${m.score >= 48000 ? '杀棋/定式' : m.score}, ${m.desc})`)
      .join('\n');

    const prompt =
      `你是一位中国象棋特级大师。当前轮到${sideName}走棋。\n` +
      `局面 FEN: ${fen}\n` +
      `棋盘格局 (R=红, B=黑, K=将帅, A=士, B=象, N=马, R=车, C=炮, P=兵卒):\n${visual}\n` +
      `经过 Alpha-Beta 引擎深度推演验证的顶级候选着法:\n${candidatesStr}\n` +
      `请从上述已通过战术校验的招法中择优拍板：\n` +
      `1. 有必杀或显著优势（如[0]分差领先明显）时果断出手；\n` +
      `2. 局面均势时结合子力位置、阵型呼应与攻守节奏选取最具大师风范的一手。\n` +
      `请输出严格 JSON 格式：\n{"bestMoveIndex": 数字, "reasoning": "简短精炼战术点评（不超过22字）"}`;

    const cloudResult = await callCloudGemini(prompt, legalCandidates);
    if (cloudResult.move) {
      return {
        move: cloudResult.move,
        reasoning: cloudResult.reasoning,
        source: 'cloud',
      };
    }
    cloudError = cloudResult.error;
  }

  // 2. 本地特级大师 Alpha-Beta 引擎（Web Worker 异步非阻塞深搜）
  const engineMove = await searchBestMoveAsync(board, turn, difficulty, recentFens);
  if (engineMove) {
    return {
      move: engineMove,
      reasoning: '弈算引擎推演',
      source: 'local',
      cloudError,
    };
  }

  return null;
};

// Backward-compatible export
export const getGeminiMove = async (board: BoardState): Promise<Move | null> => {
  const res = await getAiMove(board, Color.BLACK, 'master', false);
  return res ? res.move : null;
};

export { getMoveName };
