import { BoardState, Color, Move, Piece, PieceType, ROWS, COLS } from '../types';
import { getValidMoves, willBeChecked, boardToFen } from './gameLogic';
import { PIECE_CHARS } from '../constants';
import { getBookMove, getBookSuggestions } from './openingBook';

export type AIDifficulty = 'beginner' | 'intermediate' | 'master' | 'grandmaster';

// ================= 引擎深度与搜索配置 =================
export const DEPTH_MAP: Record<AIDifficulty, number> = {
  beginner: 3,
  intermediate: 6,
  master: 9,
  grandmaster: 12,
};

const SUGGESTION_DEPTH = 6;
const INFINITY_SCORE = 999999;
const MATE_SCORE = 50000;
const MATE_THRESHOLD = 48000;
const MAX_PLY = 64;
const BOARD_LEN = 90;

// 内部紧凑棋子编码：0 = 空；1..7 = 红方；9..15 = 黑方 (bit 3 表示黑方)
const PT_EMPTY = 0;
const PT_GENERAL = 1;
const PT_ADVISOR = 2;
const PT_ELEPHANT = 3;
const PT_HORSE = 4;
const PT_CHARIOT = 5;
const PT_CANNON = 6;
const PT_SOLDIER = 7;

const SIDE_RED = 0;
const SIDE_BLACK = 1;

const makeCode = (side: number, pt: number): number => (side << 3) | pt;
const codeSide = (code: number): number => code >> 3;
const codeType = (code: number): number => code & 7;

// 走法紧凑编码：from (0..89) | (to (0..89) << 7)
const encodeMove = (from: number, to: number): number => from | (to << 7);
const moveFrom = (m: number): number => m & 0x7f;
const moveTo = (m: number): number => (m >> 7) & 0x7f;

const toObjMove = (m: number): Move => {
  const f = moveFrom(m);
  const t = moveTo(m);
  return {
    from: { x: f % 9, y: (f / 9) | 0 },
    to: { x: t % 9, y: (t / 9) | 0 },
  };
};

// ================= 确定性伪随机生成双 32 位 Zobrist 表 =================
const ZOBRIST_HI = new Uint32Array(BOARD_LEN * 16);
const ZOBRIST_LO = new Uint32Array(BOARD_LEN * 16);
let ZOBRIST_SIDE_HI = 0;
let ZOBRIST_SIDE_LO = 0;

(() => {
  let seed = 0x9e3779b9;
  const nextRand32 = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  for (let i = 0; i < ZOBRIST_HI.length; i++) {
    ZOBRIST_HI[i] = nextRand32();
    ZOBRIST_LO[i] = nextRand32();
  }
  ZOBRIST_SIDE_HI = nextRand32();
  ZOBRIST_SIDE_LO = nextRand32();
})();

// ================= 置换表 (双 32-bit 校验 + 分代替换 TypedArray TT) =================
const TT_BITS = 19; // 524,288 entries (~9MB)
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;

const ttKeyHi = new Uint32Array(TT_SIZE);
const ttKeyLo = new Uint32Array(TT_SIZE);
const ttMove = new Int32Array(TT_SIZE);
const ttScore = new Int32Array(TT_SIZE);
const ttDepth = new Int8Array(TT_SIZE);
const ttFlag = new Uint8Array(TT_SIZE); // 0=NONE, 1=EXACT, 2=LOWER, 3=UPPER
const ttGen = new Uint8Array(TT_SIZE);
let currentTTGen = 1;

const TT_NONE = 0;
const TT_EXACT = 1;
const TT_LOWER = 2;
const TT_UPPER = 3;

const scoreToTT = (score: number, ply: number): number => {
  if (score > MATE_THRESHOLD) return score + ply;
  if (score < -MATE_THRESHOLD) return score - ply;
  return score;
};

const scoreFromTT = (score: number, ply: number): number => {
  if (score > MATE_THRESHOLD) return score - ply;
  if (score < -MATE_THRESHOLD) return score + ply;
  return score;
};

// ================= 启发式表与预分配栈 =================
const killer1 = new Int32Array(MAX_PLY);
const killer2 = new Int32Array(MAX_PLY);
const counterMovesFlat = new Int32Array(BOARD_LEN * BOARD_LEN);
const historyFlat = new Int32Array(BOARD_LEN * BOARD_LEN);

const moveStack: Int32Array[] = Array.from({ length: MAX_PLY + 4 }, () => new Int32Array(140));
const scoreStack: Int32Array[] = Array.from({ length: MAX_PLY + 4 }, () => new Int32Array(140));

// LMR 对数削减查找表
const LMR_TABLE: number[][] = Array.from({ length: MAX_PLY + 1 }, (_, d) =>
  Array.from({ length: 140 }, (__, m) => {
    if (d < 3 || m < 3) return 0;
    return Math.max(1, Math.floor(0.55 + (Math.log(d) * Math.log(m)) / 2.05));
  })
);

const resetSearchHeuristics = () => {
  killer1.fill(0);
  killer2.fill(0);
  counterMovesFlat.fill(0);
  // 历史分衰减保留，加速相邻回合启发
  for (let i = 0; i < historyFlat.length; i++) {
    historyFlat[i] = historyFlat[i] >> 2;
  }
  currentTTGen = (currentTTGen + 1) & 0xff;
  if (currentTTGen === 0) {
    ttFlag.fill(0);
    currentTTGen = 1;
  }
};

// ================= 中/残局双阶段子力价值与 PST =================
// 中局与残局分值 (index = pt 1..7)
const MG_VAL = [0, 10000, 225, 215, 415, 1000, 485, 75];
const EG_VAL = [0, 10000, 240, 230, 465, 1060, 425, 120];
// SEE 静态交换基准值
const SEE_VAL = [0, 20000, 220, 210, 430, 1000, 460, 100];

// 坐标约定：row 0 为敌方底线，row 9 为我方底线 (90 格展开)
const PAWN_MG_PST = [
  0,  5, 10, 20, 25, 20, 10,  5,  0,
 35, 50, 80,100,115,100, 80, 50, 35,
 30, 45, 70, 90, 95, 90, 70, 45, 30,
 20, 35, 50, 65, 70, 65, 50, 35, 20,
 15, 25, 40, 55, 60, 55, 40, 25, 15,
  0,  0,  8,  0, 18,  0,  8,  0,  0,
  0,  0,  8,  0, 14,  0,  8,  0,  0,
  0,  0,  0,  0,  0,  0,  0,  0,  0,
  0,  0,  0,  0,  0,  0,  0,  0,  0,
  0,  0,  0,  0,  0,  0,  0,  0,  0,
];

const PAWN_EG_PST = [
  0,  5, 12, 22, 26, 22, 12,  5,  0,
 45, 65,105,140,160,140,105, 65, 45,
 40, 60, 95,125,135,125, 95, 60, 40,
 30, 45, 70, 95,100, 95, 70, 45, 30,
 20, 30, 50, 70, 75, 70, 50, 30, 20,
  2,  2, 10,  2, 15,  2, 10,  2,  2,
  0,  0,  6,  0, 10,  0,  6,  0,  0,
  0,  0,  0,  0,  0,  0,  0,  0,  0,
  0,  0,  0,  0,  0,  0,  0,  0,  0,
  0,  0,  0,  0,  0,  0,  0,  0,  0,
];

const ROOK_MG_PST = [
 24, 34, 30, 44, 38, 44, 30, 34, 24,
 36, 52, 48, 64, 58, 64, 48, 52, 36,
 22, 32, 28, 46, 40, 46, 28, 32, 22,
 26, 36, 34, 46, 42, 46, 34, 36, 26,
 20, 28, 28, 38, 36, 38, 28, 28, 20,
 14, 22, 22, 32, 30, 32, 22, 22, 14,
  4, 16, 16, 26, 24, 26, 16, 16,  4,
 -2, 10, 10, 18, 16, 18, 10, 10, -2,
 -6, 12,  6, 18, 14, 18,  6, 12, -6,
-22,  6,  0, 12,  4, 12,  0,  6,-22,
];

const ROOK_EG_PST = [
 28, 36, 34, 46, 42, 46, 34, 36, 28,
 38, 50, 48, 62, 58, 62, 48, 50, 38,
 26, 34, 32, 46, 42, 46, 32, 34, 26,
 24, 32, 30, 42, 38, 42, 30, 32, 24,
 20, 26, 26, 34, 32, 34, 26, 26, 20,
 14, 20, 20, 28, 26, 28, 20, 20, 14,
  8, 14, 14, 20, 18, 20, 14, 14,  8,
  4, 10, 10, 14, 12, 14, 10, 10,  4,
  0,  8,  6, 12, 10, 12,  6,  8,  0,
 -8,  4,  0,  8,  4,  8,  0,  4, -8,
];

const HORSE_MG_PST = [
-14, -2,  4, 14, 12, 14,  4, -2,-14,
  4, 38, 52, 60, 42, 60, 52, 38,  4,
 10, 34, 50, 65, 52, 65, 50, 34, 10,
 14, 28, 40, 50, 48, 50, 40, 28, 14,
 10, 22, 34, 40, 38, 40, 34, 22, 10,
  4, 16, 28, 32, 32, 32, 28, 16,  4,
 -2, 12, 22, 26, 22, 26, 22, 12, -2,
 -6,  6, 18, 12,  0, 12, 18,  6, -6,
-18,  0,  6,  0,-135, 0,  6,  0,-18,
-28,-12, -6, -6,-32, -6, -6,-12,-28,
];

const HORSE_EG_PST = [
-10,  0,  8, 18, 16, 18,  8,  0,-10,
  8, 42, 56, 65, 48, 65, 56, 42,  8,
 14, 38, 54, 68, 56, 68, 54, 38, 14,
 16, 30, 44, 54, 52, 54, 44, 30, 16,
 12, 24, 36, 44, 42, 44, 36, 24, 12,
  6, 18, 28, 34, 34, 34, 28, 18,  6,
  0, 12, 22, 26, 22, 26, 22, 12,  0,
 -4,  6, 16, 12,  2, 12, 16,  6, -4,
-14,  2,  6,  2,-115, 2,  6,  2,-14,
-22, -8, -4, -4,-26, -4, -4, -8,-22,
];

const CANNON_MG_PST = [
 18, 20, 20, 26, 38, 26, 20, 20, 18,
 14, 18, 20, 26, 42, 26, 20, 18, 14,
 22, 28, 30, 44, 56, 44, 30, 28, 22,
 14, 20, 22, 30, 44, 30, 22, 20, 14,
  8, 14, 16, 26, 36, 26, 16, 14,  8,
  4, 10, 12, 20, 30, 20, 12, 10,  4,
  0,  6,  8, 16, 26, 16,  8,  6,  0,
  4,  0, 16, 12, 48, 12, 16,  0,  4,
  0,  0,  2,  6, 18,  6,  2,  0,  0,
 -6,  0,  0,  0,  6,  0,  0,  0, -6,
];

const CANNON_EG_PST = [
 14, 16, 16, 20, 26, 20, 16, 16, 14,
 10, 14, 16, 20, 28, 20, 16, 14, 10,
 12, 16, 18, 24, 32, 24, 18, 16, 12,
  8, 12, 14, 20, 26, 20, 14, 12,  8,
  4,  8, 10, 16, 22, 16, 10,  8,  4,
  2,  6,  8, 12, 16, 12,  8,  6,  2,
  0,  4,  6,  8, 12,  8,  6,  4,  0,
  0,  0,  8,  6, 16,  6,  8,  0,  0,
 -2,  0,  0,  4, 10,  4,  0,  0, -2,
 -6, -2,  0,  0,  4,  0,  0, -2, -6,
];

const ADVISOR_PST = [
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 0, 0, 0,0,0,0,
  0,0,0, 6, 0, 6,0,0,0,
  0,0,0, 0,24, 0,0,0,0,
  0,0,0, 8, 0, 8,0,0,0,
];

const ELEPHANT_PST = [
  0,0, 0,0, 0,0, 0,0,0,
  0,0, 0,0, 0,0, 0,0,0,
  0,0, 0,0, 0,0, 0,0,0,
  0,0, 0,0, 0,0, 0,0,0,
  0,0, 0,0, 0,0, 0,0,0,
  0,0,10,0, 0,0,10,0,0,
  0,0, 0,0, 0,0, 0,0,0,
  0,0, 0,0,28,0, 0,0,0,
  0,0, 0,0, 0,0, 0,0,0,
  0,0, 8,0, 0,0, 8,0,0,
];

// ================= 预计算坐标偏移与棋子跳转表 =================
const ORTHO_DIRS = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
];

const HORSE_STEPS = [
  { dx: 1, dy: -2, lx: 0, ly: -1 },
  { dx: -1, dy: -2, lx: 0, ly: -1 },
  { dx: 1, dy: 2, lx: 0, ly: 1 },
  { dx: -1, dy: 2, lx: 0, ly: 1 },
  { dx: 2, dy: -1, lx: 1, ly: 0 },
  { dx: 2, dy: 1, lx: 1, ly: 0 },
  { dx: -2, dy: -1, lx: -1, ly: 0 },
  { dx: -2, dy: 1, lx: -1, ly: 0 },
];

// 从目标格反查敌马位置时的马腿偏移
const HORSE_ATTACK_CHECKS = [
  { hx: -1, hy: -2, lx: -1, ly: -1 },
  { hx: 1, hy: -2, lx: 1, ly: -1 },
  { hx: -1, hy: 2, lx: -1, ly: 1 },
  { hx: 1, hy: 2, lx: 1, ly: 1 },
  { hx: -2, hy: -1, lx: -1, ly: -1 },
  { hx: -2, hy: 1, lx: -1, ly: 1 },
  { hx: 2, hy: -1, lx: 1, ly: -1 },
  { hx: 2, hy: 1, lx: 1, ly: 1 },
];

const ELEPHANT_STEPS = [
  { dx: 2, dy: 2, ex: 1, ey: 1 },
  { dx: 2, dy: -2, ex: 1, ey: -1 },
  { dx: -2, dy: 2, ex: -1, ey: 1 },
  { dx: -2, dy: -2, ex: -1, ey: -1 },
];

const ADVISOR_STEPS = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

// ================= 棋盘状态封装（零分配快速搜索核心） =================
interface FastPosition {
  sq: Int8Array; // 90 格
  kingSq: Int32Array; // [redKingSq, blackKingSq]
  hashHi: number;
  hashLo: number;
  repHi: Uint32Array;
  repLo: Uint32Array;
  repLen: number;
}

const pieceToCode = (p: Piece): number => {
  const side = p.color === Color.RED ? SIDE_RED : SIDE_BLACK;
  let pt = PT_EMPTY;
  switch (p.type) {
    case PieceType.GENERAL: pt = PT_GENERAL; break;
    case PieceType.ADVISOR: pt = PT_ADVISOR; break;
    case PieceType.ELEPHANT: pt = PT_ELEPHANT; break;
    case PieceType.HORSE: pt = PT_HORSE; break;
    case PieceType.CHARIOT: pt = PT_CHARIOT; break;
    case PieceType.CANNON: pt = PT_CANNON; break;
    case PieceType.SOLDIER: pt = PT_SOLDIER; break;
  }
  return makeCode(side, pt);
};

const boardToFastPos = (board: BoardState, turn: Color): FastPosition => {
  const sq = new Int8Array(BOARD_LEN);
  const kingSq = new Int32Array([-1, -1]);
  let hashHi = 0;
  let hashLo = 0;

  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (!p) continue;
      const idx = y * 9 + x;
      const code = pieceToCode(p);
      sq[idx] = code;
      if (codeType(code) === PT_GENERAL) {
        kingSq[codeSide(code)] = idx;
      }
      const zIdx = (idx << 4) | code;
      hashHi = (hashHi ^ ZOBRIST_HI[zIdx]) >>> 0;
      hashLo = (hashLo ^ ZOBRIST_LO[zIdx]) >>> 0;
    }
  }

  if (turn === Color.BLACK) {
    hashHi = (hashHi ^ ZOBRIST_SIDE_HI) >>> 0;
    hashLo = (hashLo ^ ZOBRIST_SIDE_LO) >>> 0;
  }

  return {
    sq,
    kingSq,
    hashHi,
    hashLo,
    repHi: new Uint32Array(256),
    repLo: new Uint32Array(256),
    repLen: 0,
  };
};

// 从简化 FEN 字符串或标准 FEN 算双 32 位哈希（供重复局面识别）
const computeFenHash = (fen: string): [number, number] => {
  const [boardPart, turnPart] = fen.trim().split(/\s+/);
  const rows = boardPart.split('/');
  let hi = 0;
  let lo = 0;
  for (let y = 0; y < Math.min(ROWS, rows.length); y++) {
    let x = 0;
    for (const ch of rows[y]) {
      if (ch >= '1' && ch <= '9') {
        x += parseInt(ch, 10);
      } else {
        const lower = ch.toLowerCase();
        const side = ch === ch.toUpperCase() ? SIDE_RED : SIDE_BLACK;
        let pt = PT_EMPTY;
        if (lower === 'k') pt = PT_GENERAL;
        else if (lower === 'a') pt = PT_ADVISOR;
        else if (lower === 'b') pt = PT_ELEPHANT;
        else if (lower === 'n') pt = PT_HORSE;
        else if (lower === 'r') pt = PT_CHARIOT;
        else if (lower === 'c') pt = PT_CANNON;
        else if (lower === 'p') pt = PT_SOLDIER;
        if (pt !== PT_EMPTY && x < COLS) {
          const zIdx = ((y * 9 + x) << 4) | makeCode(side, pt);
          hi = (hi ^ ZOBRIST_HI[zIdx]) >>> 0;
          lo = (lo ^ ZOBRIST_LO[zIdx]) >>> 0;
        }
        x++;
      }
    }
  }
  if (turnPart === 'b') {
    hi = (hi ^ ZOBRIST_SIDE_HI) >>> 0;
    lo = (lo ^ ZOBRIST_SIDE_LO) >>> 0;
  }
  return [hi, lo];
};

// ================= 极速受攻击与将军检测 =================
const isSquareAttackedFast = (sq: Int8Array, targetIdx: number, attackerSide: number): boolean => {
  const tx = targetIdx % 9;
  const ty = (targetIdx / 9) | 0;

  // 1. 直线射线：车、将(照面)、炮
  for (let d = 0; d < 4; d++) {
    const dx = ORTHO_DIRS[d][0];
    const dy = ORTHO_DIRS[d][1];
    const isVert = d < 2;
    let cx = tx + dx;
    let cy = ty + dy;
    let screenFound = false;

    while (cx >= 0 && cx < 9 && cy >= 0 && cy < 10) {
      const p = sq[cy * 9 + cx];
      if (p !== 0) {
        if (!screenFound) {
          screenFound = true;
          if (codeSide(p) === attackerSide) {
            const pt = codeType(p);
            if (pt === PT_CHARIOT) return true;
            if (isVert && pt === PT_GENERAL) return true;
          }
        } else {
          if (codeSide(p) === attackerSide && codeType(p) === PT_CANNON) {
            return true;
          }
          break;
        }
      }
      cx += dx;
      cy += dy;
    }
  }

  // 2. 敌马
  for (let i = 0; i < 8; i++) {
    const s = HORSE_ATTACK_CHECKS[i];
    const hx = tx + s.hx;
    const hy = ty + s.hy;
    if (hx >= 0 && hx < 9 && hy >= 0 && hy < 10) {
      const hp = sq[hy * 9 + hx];
      if (hp !== 0 && codeSide(hp) === attackerSide && codeType(hp) === PT_HORSE) {
        if (sq[(ty + s.ly) * 9 + (tx + s.lx)] === 0) {
          return true;
        }
      }
    }
  }

  // 3. 敌兵/卒
  if (attackerSide === SIDE_RED) {
    if (ty + 1 < 10) {
      const p = sq[(ty + 1) * 9 + tx];
      if (p === makeCode(SIDE_RED, PT_SOLDIER)) return true;
    }
    if (ty <= 4) {
      if (tx > 0 && sq[ty * 9 + tx - 1] === makeCode(SIDE_RED, PT_SOLDIER)) return true;
      if (tx < 8 && sq[ty * 9 + tx + 1] === makeCode(SIDE_RED, PT_SOLDIER)) return true;
    }
  } else {
    if (ty - 1 >= 0) {
      const p = sq[(ty - 1) * 9 + tx];
      if (p === makeCode(SIDE_BLACK, PT_SOLDIER)) return true;
    }
    if (ty >= 5) {
      if (tx > 0 && sq[ty * 9 + tx - 1] === makeCode(SIDE_BLACK, PT_SOLDIER)) return true;
      if (tx < 8 && sq[ty * 9 + tx + 1] === makeCode(SIDE_BLACK, PT_SOLDIER)) return true;
    }
  }

  return false;
};

const isKingInCheckFast = (pos: FastPosition, side: number): boolean => {
  const kSq = pos.kingSq[side];
  if (kSq < 0) return true;
  return isSquareAttackedFast(pos.sq, kSq, side ^ 1);
};

// ================= 完整静态交换评估 (SEE - Static Exchange Evaluation) =================
// 计算在 targetIdx 发起吃子后的最终净得子收益 (支持多步连环互吃、炮隔山翻打与 X 光透视)
const seeRemovedSq = new Int32Array(24);
const seeRemovedPiece = new Int8Array(24);

const findLeastValuableAttacker = (
  sq: Int8Array,
  tx: number,
  ty: number,
  side: number
): { fromSq: number; pt: number } | null => {
  const targetIdx = ty * 9 + tx;

  // 1. 兵/卒 (价值最低 100)
  const soldierCode = makeCode(side, PT_SOLDIER);
  if (side === SIDE_RED) {
    if (ty + 1 < 10 && sq[(ty + 1) * 9 + tx] === soldierCode) return { fromSq: (ty + 1) * 9 + tx, pt: PT_SOLDIER };
    if (ty <= 4) {
      if (tx > 0 && sq[targetIdx - 1] === soldierCode) return { fromSq: targetIdx - 1, pt: PT_SOLDIER };
      if (tx < 8 && sq[targetIdx + 1] === soldierCode) return { fromSq: targetIdx + 1, pt: PT_SOLDIER };
    }
  } else {
    if (ty - 1 >= 0 && sq[(ty - 1) * 9 + tx] === soldierCode) return { fromSq: (ty - 1) * 9 + tx, pt: PT_SOLDIER };
    if (ty >= 5) {
      if (tx > 0 && sq[targetIdx - 1] === soldierCode) return { fromSq: targetIdx - 1, pt: PT_SOLDIER };
      if (tx < 8 && sq[targetIdx + 1] === soldierCode) return { fromSq: targetIdx + 1, pt: PT_SOLDIER };
    }
  }

  // 2. 士/仕 / 相/象 (仅当目标格在本方半场或九宫内时可能回防吃子)
  const palYMin = side === SIDE_RED ? 7 : 0;
  const palYMax = side === SIDE_RED ? 9 : 2;
  if (tx >= 3 && tx <= 5 && ty >= palYMin && ty <= palYMax) {
    const advCode = makeCode(side, PT_ADVISOR);
    for (let i = 0; i < 4; i++) {
      const ax = tx + ADVISOR_STEPS[i][0];
      const ay = ty + ADVISOR_STEPS[i][1];
      if (ax >= 3 && ax <= 5 && ay >= palYMin && ay <= palYMax) {
        const aSq = ay * 9 + ax;
        if (sq[aSq] === advCode) return { fromSq: aSq, pt: PT_ADVISOR };
      }
    }
  }

  const ownYMin = side === SIDE_RED ? 5 : 0;
  const ownYMax = side === SIDE_RED ? 9 : 4;
  if (ty >= ownYMin && ty <= ownYMax) {
    const eleCode = makeCode(side, PT_ELEPHANT);
    for (let i = 0; i < 4; i++) {
      const s = ELEPHANT_STEPS[i];
      const bx = tx + s.dx;
      const by = ty + s.dy;
      if (bx >= 0 && bx < 9 && by >= ownYMin && by <= ownYMax) {
        const bSq = by * 9 + bx;
        if (sq[bSq] === eleCode && sq[(ty + s.ey) * 9 + (tx + s.ex)] === 0) {
          return { fromSq: bSq, pt: PT_ELEPHANT };
        }
      }
    }
  }

  // 3. 马 (价值 430)
  const horseCode = makeCode(side, PT_HORSE);
  for (let i = 0; i < 8; i++) {
    const s = HORSE_ATTACK_CHECKS[i];
    const hx = tx + s.hx;
    const hy = ty + s.hy;
    if (hx >= 0 && hx < 9 && hy >= 0 && hy < 10) {
      const hSq = hy * 9 + hx;
      if (sq[hSq] === horseCode && sq[(ty + s.ly) * 9 + (tx + s.lx)] === 0) {
        return { fromSq: hSq, pt: PT_HORSE };
      }
    }
  }

  // 4. 炮 (价值 460) 与 5. 车 (价值 1000) 及 6. 将/帅 (照面/贴身)
  let rookSq = -1;
  let kingSqHit = -1;
  for (let d = 0; d < 4; d++) {
    const dx = ORTHO_DIRS[d][0];
    const dy = ORTHO_DIRS[d][1];
    let cx = tx + dx;
    let cy = ty + dy;
    let screenFound = false;
    let step = 1;

    while (cx >= 0 && cx < 9 && cy >= 0 && cy < 10) {
      const idx = cy * 9 + cx;
      const p = sq[idx];
      if (p !== 0) {
        if (!screenFound) {
          screenFound = true;
          if (codeSide(p) === side) {
            const pt = codeType(p);
            if (pt === PT_CHARIOT && rookSq === -1) {
              rookSq = idx;
            } else if (pt === PT_GENERAL) {
              // 贴身吃子或纵向飞将
              if (step === 1 && tx >= 3 && tx <= 5 && ty >= palYMin && ty <= palYMax) {
                kingSqHit = idx;
              } else if (d < 2) {
                kingSqHit = idx;
              }
            }
          }
        } else {
          if (codeSide(p) === side && codeType(p) === PT_CANNON) {
            return { fromSq: idx, pt: PT_CANNON };
          }
          break;
        }
      }
      cx += dx;
      cy += dy;
      step++;
    }
  }

  if (rookSq !== -1) return { fromSq: rookSq, pt: PT_CHARIOT };
  if (kingSqHit !== -1) return { fromSq: kingSqHit, pt: PT_GENERAL };

  return null;
};

const see = (sq: Int8Array, from: number, to: number): number => {
  const victim = sq[to];
  if (victim === 0) return 0;
  const attacker = sq[from];
  if (attacker === 0) return 0;

  const gain = new Int32Array(24);
  let d = 0;
  let side = codeSide(attacker);
  let currentPiecePt = codeType(attacker);

  gain[0] = SEE_VAL[codeType(victim)];

  // 临时移除起手子（落点仍保持占格作为炮架/阻挡），记录以便恢复
  let removedCount = 0;
  seeRemovedSq[removedCount] = from;
  seeRemovedPiece[removedCount] = attacker;
  removedCount++;
  sq[from] = 0;

  const tx = to % 9;
  const ty = (to / 9) | 0;

  while (d < 20) {
    d++;
    side ^= 1;
    gain[d] = SEE_VAL[currentPiecePt] - gain[d - 1];
    if (Math.max(-gain[d - 1], gain[d]) < 0) break;

    const nextAtt = findLeastValuableAttacker(sq, tx, ty, side);
    if (!nextAtt) break;

    seeRemovedSq[removedCount] = nextAtt.fromSq;
    seeRemovedPiece[removedCount] = sq[nextAtt.fromSq];
    removedCount++;
    sq[nextAtt.fromSq] = 0;
    currentPiecePt = nextAtt.pt;
  }

  // 恢复所有被临时移除的子力
  for (let i = removedCount - 1; i >= 0; i--) {
    sq[seeRemovedSq[i]] = seeRemovedPiece[i];
  }

  while (--d > 0) {
    gain[d - 1] = -Math.max(-gain[d - 1], gain[d]);
  }
  return gain[0];
};

// ================= 高速伪合法走法生成 (零分配) =================
const generatePseudoMoves = (pos: FastPosition, side: number, ply: number, capturesOnly: boolean): number => {
  const sq = pos.sq;
  const list = moveStack[ply];
  let count = 0;

  const palYMin = side === SIDE_RED ? 7 : 0;
  const palYMax = side === SIDE_RED ? 9 : 2;
  const ownYMin = side === SIDE_RED ? 5 : 0;
  const ownYMax = side === SIDE_RED ? 9 : 4;

  for (let from = 0; from < BOARD_LEN; from++) {
    const p = sq[from];
    if (p === 0 || codeSide(p) !== side) continue;

    const fx = from % 9;
    const fy = (from / 9) | 0;
    const pt = codeType(p);

    switch (pt) {
      case PT_CHARIOT: {
        for (let d = 0; d < 4; d++) {
          const dx = ORTHO_DIRS[d][0];
          const dy = ORTHO_DIRS[d][1];
          let nx = fx + dx;
          let ny = fy + dy;
          while (nx >= 0 && nx < 9 && ny >= 0 && ny < 10) {
            const to = ny * 9 + nx;
            const target = sq[to];
            if (target === 0) {
              if (!capturesOnly) list[count++] = encodeMove(from, to);
            } else {
              if (codeSide(target) !== side) {
                list[count++] = encodeMove(from, to);
              }
              break;
            }
            nx += dx;
            ny += dy;
          }
        }
        break;
      }

      case PT_CANNON: {
        for (let d = 0; d < 4; d++) {
          const dx = ORTHO_DIRS[d][0];
          const dy = ORTHO_DIRS[d][1];
          let nx = fx + dx;
          let ny = fy + dy;
          let screen = false;
          while (nx >= 0 && nx < 9 && ny >= 0 && ny < 10) {
            const to = ny * 9 + nx;
            const target = sq[to];
            if (!screen) {
              if (target === 0) {
                if (!capturesOnly) list[count++] = encodeMove(from, to);
              } else {
                screen = true;
              }
            } else {
              if (target !== 0) {
                if (codeSide(target) !== side) {
                  list[count++] = encodeMove(from, to);
                }
                break;
              }
            }
            nx += dx;
            ny += dy;
          }
        }
        break;
      }

      case PT_HORSE: {
        for (let i = 0; i < 8; i++) {
          const s = HORSE_STEPS[i];
          const nx = fx + s.dx;
          const ny = fy + s.dy;
          if (nx >= 0 && nx < 9 && ny >= 0 && ny < 10) {
            if (sq[(fy + s.ly) * 9 + (fx + s.lx)] === 0) {
              const to = ny * 9 + nx;
              const target = sq[to];
              if (target === 0) {
                if (!capturesOnly) list[count++] = encodeMove(from, to);
              } else if (codeSide(target) !== side) {
                list[count++] = encodeMove(from, to);
              }
            }
          }
        }
        break;
      }

      case PT_SOLDIER: {
        const fwdY = side === SIDE_RED ? fy - 1 : fy + 1;
        if (fwdY >= 0 && fwdY < 10) {
          const to = fwdY * 9 + fx;
          const target = sq[to];
          if (target === 0) {
            if (!capturesOnly) list[count++] = encodeMove(from, to);
          } else if (codeSide(target) !== side) {
            list[count++] = encodeMove(from, to);
          }
        }
        const crossed = side === SIDE_RED ? fy <= 4 : fy >= 5;
        if (crossed) {
          if (fx > 0) {
            const to = from - 1;
            const target = sq[to];
            if (target === 0) {
              if (!capturesOnly) list[count++] = encodeMove(from, to);
            } else if (codeSide(target) !== side) {
              list[count++] = encodeMove(from, to);
            }
          }
          if (fx < 8) {
            const to = from + 1;
            const target = sq[to];
            if (target === 0) {
              if (!capturesOnly) list[count++] = encodeMove(from, to);
            } else if (codeSide(target) !== side) {
              list[count++] = encodeMove(from, to);
            }
          }
        }
        break;
      }

      case PT_ELEPHANT: {
        for (let i = 0; i < 4; i++) {
          const s = ELEPHANT_STEPS[i];
          const nx = fx + s.dx;
          const ny = fy + s.dy;
          if (nx >= 0 && nx < 9 && ny >= ownYMin && ny <= ownYMax) {
            if (sq[(fy + s.ey) * 9 + (fx + s.ex)] === 0) {
              const to = ny * 9 + nx;
              const target = sq[to];
              if (target === 0) {
                if (!capturesOnly) list[count++] = encodeMove(from, to);
              } else if (codeSide(target) !== side) {
                list[count++] = encodeMove(from, to);
              }
            }
          }
        }
        break;
      }

      case PT_ADVISOR: {
        for (let i = 0; i < 4; i++) {
          const nx = fx + ADVISOR_STEPS[i][0];
          const ny = fy + ADVISOR_STEPS[i][1];
          if (nx >= 3 && nx <= 5 && ny >= palYMin && ny <= palYMax) {
            const to = ny * 9 + nx;
            const target = sq[to];
            if (target === 0) {
              if (!capturesOnly) list[count++] = encodeMove(from, to);
            } else if (codeSide(target) !== side) {
              list[count++] = encodeMove(from, to);
            }
          }
        }
        break;
      }

      case PT_GENERAL: {
        for (let d = 0; d < 4; d++) {
          const nx = fx + ORTHO_DIRS[d][0];
          const ny = fy + ORTHO_DIRS[d][1];
          if (nx >= 3 && nx <= 5 && ny >= palYMin && ny <= palYMax) {
            const to = ny * 9 + nx;
            const target = sq[to];
            if (target === 0) {
              if (!capturesOnly) list[count++] = encodeMove(from, to);
            } else if (codeSide(target) !== side) {
              list[count++] = encodeMove(from, to);
            }
          }
        }
        break;
      }
    }
  }

  return count;
};

// 对走法列表打分以做增量挑选排序（MVV-LVA + SEE + TT + Killer + Counter + History）
const scoreMoves = (
  pos: FastPosition,
  ply: number,
  count: number,
  ttBestMove: number,
  prevMove: number
) => {
  const sq = pos.sq;
  const list = moveStack[ply];
  const scores = scoreStack[ply];
  const k1 = ply < MAX_PLY ? killer1[ply] : 0;
  const k2 = ply < MAX_PLY ? killer2[ply] : 0;
  const counter = prevMove > 0 ? counterMovesFlat[moveFrom(prevMove) * BOARD_LEN + moveTo(prevMove)] : 0;

  for (let i = 0; i < count; i++) {
    const m = list[i];
    if (m === ttBestMove) {
      scores[i] = 10000000;
      continue;
    }

    const from = moveFrom(m);
    const to = moveTo(m);
    const captured = sq[to];

    if (captured !== 0) {
      const att = sq[from];
      const seeScore = see(sq, from, to);
      if (seeScore >= 0) {
        scores[i] = 2000000 + SEE_VAL[codeType(captured)] * 16 - SEE_VAL[codeType(att)] + seeScore;
      } else {
        // 亏损吃子放到安静棋之后
        scores[i] = -500000 + seeScore;
      }
    } else if (m === k1) {
      scores[i] = 900000;
    } else if (m === k2) {
      scores[i] = 800000;
    } else if (m === counter) {
      scores[i] = 700000;
    } else {
      scores[i] = historyFlat[from * BOARD_LEN + to];
    }
  }
};

const pickBestMove = (ply: number, startIdx: number, count: number): number => {
  const list = moveStack[ply];
  const scores = scoreStack[ply];
  let bestIdx = startIdx;
  let bestScore = scores[startIdx];
  for (let i = startIdx + 1; i < count; i++) {
    if (scores[i] > bestScore) {
      bestScore = scores[i];
      bestIdx = i;
    }
  }
  if (bestIdx !== startIdx) {
    const tmpM = list[startIdx];
    list[startIdx] = list[bestIdx];
    list[bestIdx] = tmpM;

    const tmpS = scores[startIdx];
    scores[startIdx] = scores[bestIdx];
    scores[bestIdx] = tmpS;
  }
  return list[startIdx];
};

// ================= 移动执行与回退 =================
const makeMoveFast = (pos: FastPosition, move: number): number => {
  const from = moveFrom(move);
  const to = moveTo(move);
  const moving = pos.sq[from];
  const captured = pos.sq[to];

  pos.repHi[pos.repLen] = pos.hashHi;
  pos.repLo[pos.repLen] = pos.hashLo;
  pos.repLen++;

  const zFrom = (from << 4) | moving;
  const zTo = (to << 4) | moving;
  pos.hashHi = (pos.hashHi ^ ZOBRIST_HI[zFrom] ^ ZOBRIST_HI[zTo]) >>> 0;
  pos.hashLo = (pos.hashLo ^ ZOBRIST_LO[zFrom] ^ ZOBRIST_LO[zTo]) >>> 0;

  if (captured !== 0) {
    const zCap = (to << 4) | captured;
    pos.hashHi = (pos.hashHi ^ ZOBRIST_HI[zCap]) >>> 0;
    pos.hashLo = (pos.hashLo ^ ZOBRIST_LO[zCap]) >>> 0;
    if (codeType(captured) === PT_GENERAL) {
      pos.kingSq[codeSide(captured)] = -1;
    }
  }

  pos.hashHi = (pos.hashHi ^ ZOBRIST_SIDE_HI) >>> 0;
  pos.hashLo = (pos.hashLo ^ ZOBRIST_SIDE_LO) >>> 0;

  pos.sq[to] = moving;
  pos.sq[from] = 0;

  if (codeType(moving) === PT_GENERAL) {
    pos.kingSq[codeSide(moving)] = to;
  }

  return captured;
};

const unmakeMoveFast = (pos: FastPosition, move: number, captured: number, prevKingSqBackup?: number) => {
  const from = moveFrom(move);
  const to = moveTo(move);
  const moving = pos.sq[to];

  pos.sq[from] = moving;
  pos.sq[to] = captured;

  if (codeType(moving) === PT_GENERAL) {
    pos.kingSq[codeSide(moving)] = from;
  }
  if (captured !== 0 && codeType(captured) === PT_GENERAL) {
    pos.kingSq[codeSide(captured)] = prevKingSqBackup !== undefined ? prevKingSqBackup : to;
  }

  pos.repLen--;
  pos.hashHi = pos.repHi[pos.repLen];
  pos.hashLo = pos.repLo[pos.repLen];
};

// 预分配 eval 缓冲区（单线程无竞争，实现完全零堆分配）
const evalRooksBuf = [new Int32Array(4), new Int32Array(4)];
const evalRooksLen = new Int32Array(2);
const evalHorsesBuf = [new Int32Array(4), new Int32Array(4)];
const evalHorsesLen = new Int32Array(2);
const evalCannonsBuf = [new Int32Array(4), new Int32Array(4)];
const evalCannonsLen = new Int32Array(2);
const evalMajorsBuf = [new Int32Array(12), new Int32Array(12)];
const evalMajorsLen = new Int32Array(2);

// ================= 宗师级分阶段静态评估 (Tapered Eval + 机动度 + 牵制/悬子 + 九宫危险区) =================
const evaluateFast = (pos: FastPosition, sideToMove: number): number => {
  const sq = pos.sq;

  let mgRed = 0, egRed = 0;
  let mgBlack = 0, egBlack = 0;
  let redMajorsWeight = 0; // 车=4, 马/炮=2 -> max 16
  let blackMajorsWeight = 0;

  let redAdvisors = 0, blackAdvisors = 0;
  let redElephants = 0, blackElephants = 0;

  evalRooksLen[0] = 0; evalRooksLen[1] = 0;
  evalHorsesLen[0] = 0; evalHorsesLen[1] = 0;
  evalCannonsLen[0] = 0; evalCannonsLen[1] = 0;
  evalMajorsLen[0] = 0; evalMajorsLen[1] = 0;

  // 记录某列兵/卒分布（位掩码用于车通头路检测）
  let redPawnFiles = 0;
  let blackPawnFiles = 0;

  for (let i = 0; i < BOARD_LEN; i++) {
    const p = sq[i];
    if (p === 0) continue;

    const s = codeSide(p);
    const pt = codeType(p);
    const x = i % 9;
    const y = (i / 9) | 0;
    const pstIdx = s === SIDE_RED ? i : (9 - y) * 9 + x;

    let mg = MG_VAL[pt];
    let eg = EG_VAL[pt];

    switch (pt) {
      case PT_SOLDIER: {
        mg += PAWN_MG_PST[pstIdx];
        eg += PAWN_EG_PST[pstIdx];
        if (s === SIDE_RED) {
          redPawnFiles |= 1 << x;
          if (y <= 4) {
            mg += 105;
            eg += 145;
            if (x >= 3 && x <= 5) { mg += 35; eg += 50; }
            if (y <= 2) { mg += 55; eg += 80; }
            if (y <= 1 && x >= 3 && x <= 5) { mg += 75; eg += 110; }
            if (y === 0) { mg -= 45; eg -= 55; }
          }
        } else {
          blackPawnFiles |= 1 << x;
          if (y >= 5) {
            mg += 105;
            eg += 145;
            if (x >= 3 && x <= 5) { mg += 35; eg += 50; }
            if (y >= 7) { mg += 55; eg += 80; }
            if (y >= 8 && x >= 3 && x <= 5) { mg += 75; eg += 110; }
            if (y === 9) { mg -= 45; eg -= 55; }
          }
        }
        break;
      }
      case PT_CHARIOT: {
        mg += ROOK_MG_PST[pstIdx];
        eg += ROOK_EG_PST[pstIdx];
        evalRooksBuf[s][evalRooksLen[s]++] = i;
        evalMajorsBuf[s][evalMajorsLen[s]++] = i;
        if (s === SIDE_RED) redMajorsWeight += 4;
        else blackMajorsWeight += 4;
        break;
      }
      case PT_HORSE: {
        mg += HORSE_MG_PST[pstIdx];
        eg += HORSE_EG_PST[pstIdx];
        evalHorsesBuf[s][evalHorsesLen[s]++] = i;
        evalMajorsBuf[s][evalMajorsLen[s]++] = i;
        if (s === SIDE_RED) redMajorsWeight += 2;
        else blackMajorsWeight += 2;
        break;
      }
      case PT_CANNON: {
        mg += CANNON_MG_PST[pstIdx];
        eg += CANNON_EG_PST[pstIdx];
        evalCannonsBuf[s][evalCannonsLen[s]++] = i;
        evalMajorsBuf[s][evalMajorsLen[s]++] = i;
        if (s === SIDE_RED) redMajorsWeight += 2;
        else blackMajorsWeight += 2;
        break;
      }
      case PT_ADVISOR: {
        mg += ADVISOR_PST[pstIdx];
        eg += ADVISOR_PST[pstIdx];
        if (s === SIDE_RED) redAdvisors++; else blackAdvisors++;
        break;
      }
      case PT_ELEPHANT: {
        mg += ELEPHANT_PST[pstIdx];
        eg += ELEPHANT_PST[pstIdx];
        if (s === SIDE_RED) redElephants++; else blackElephants++;
        break;
      }
      case PT_GENERAL: {
        if (x === 4) { mg += 14; eg += 8; }
        break;
      }
    }

    if (s === SIDE_RED) {
      mgRed += mg;
      egRed += eg;
    } else {
      mgBlack += mg;
      egBlack += eg;
    }
  }

  // 红黑老将坐标
  const rKSq = pos.kingSq[SIDE_RED];
  const bKSq = pos.kingSq[SIDE_BLACK];
  const rKX = rKSq >= 0 ? rKSq % 9 : 4;
  const rKY = rKSq >= 0 ? (rKSq / 9) | 0 : 9;
  const bKX = bKSq >= 0 ? bKSq % 9 : 4;
  const bKY = bKSq >= 0 ? (bKSq / 9) | 0 : 0;

  // 九宫防御完整度 & 将安全基础评估
  if (redAdvisors === 2 && redElephants === 2) { mgRed += 65; egRed += 50; }
  if (blackAdvisors === 2 && blackElephants === 2) { mgBlack += 65; egBlack += 50; }

  let redKingAttackUnits = 0;
  let blackKingAttackUnits = 0;

  // 评估车：机动性、死车惩罚、占肋/巡河/下二道、通头路、九宫压迫
  const evalRooks = (rooks: Int32Array, rooksCount: number, s: number) => {
    const enemySide = s ^ 1;
    const eKX = s === SIDE_RED ? bKX : rKX;
    const eKY = s === SIDE_RED ? bKY : rKY;
    const myPawnMask = s === SIDE_RED ? redPawnFiles : blackPawnFiles;
    const enPawnMask = s === SIDE_RED ? blackPawnFiles : redPawnFiles;
    let mgBonus = 0;
    let egBonus = 0;
    let attackUnits = 0;
    let deepCount = 0;

    for (let idx = 0; idx < rooksCount; idx++) {
      const sqIdx = rooks[idx];
      const x = sqIdx % 9;
      const y = (sqIdx / 9) | 0;

      // 机动度扫描
      let mobility = 0;
      let attacksPalace = false;
      for (let d = 0; d < 4; d++) {
        const dx = ORTHO_DIRS[d][0];
        const dy = ORTHO_DIRS[d][1];
        let nx = x + dx;
        let ny = y + dy;
        while (nx >= 0 && nx < 9 && ny >= 0 && ny < 10) {
          const t = sq[ny * 9 + nx];
          if (t === 0) {
            mobility++;
            if (nx >= 3 && nx <= 5 && (s === SIDE_RED ? ny <= 2 : ny >= 7)) {
              attacksPalace = true;
            }
          } else {
            if (codeSide(t) === enemySide) {
              mobility++;
              if (nx >= 3 && nx <= 5 && (s === SIDE_RED ? ny <= 2 : ny >= 7)) {
                attacksPalace = true;
              }
            }
            break;
          }
          nx += dx;
          ny += dy;
        }
      }

      mgBonus += mobility * 5;
      egBonus += mobility * 6;
      if (mobility <= 3) { mgBonus -= 55; egBonus -= 65; } // 受困暗车惩罚

      // 肋道与要道
      if (x === 3 || x === 5) { mgBonus += 42; egBonus += 38; }
      if ((s === SIDE_RED && y <= 2) || (s === SIDE_BLACK && y >= 7)) {
        deepCount++;
        mgBonus += 40;
        egBonus += 45;
      }
      if ((s === SIDE_RED && y === 4) || (s === SIDE_BLACK && y === 5)) { mgBonus += 28; egBonus += 24; }

      // 通头/半通头车
      const hasMyPawn = (myPawnMask & (1 << x)) !== 0;
      const hasEnPawn = (enPawnMask & (1 << x)) !== 0;
      if (!hasMyPawn && !hasEnPawn) { mgBonus += 35; egBonus += 32; }
      else if (!hasMyPawn) { mgBonus += 20; egBonus += 18; }

      if (attacksPalace || x === eKX || y === eKY) {
        attackUnits += 3;
      }
    }

    // 双车错攻杀阵型
    if (deepCount >= 2) { mgBonus += 170; egBonus += 180; }

    if (s === SIDE_RED) {
      mgRed += mgBonus;
      egRed += egBonus;
      blackKingAttackUnits += attackUnits;
    } else {
      mgBlack += mgBonus;
      egBlack += egBonus;
      redKingAttackUnits += attackUnits;
    }
  };

  // 评估马：活马步数、别马腿惩罚、卧槽/挂角/钓鱼、连环马、过河强点
  const evalHorses = (horses: Int32Array, horsesCount: number, s: number) => {
    let mgBonus = 0;
    let egBonus = 0;
    let attackUnits = 0;

    for (let idx = 0; idx < horsesCount; idx++) {
      const sqIdx = horses[idx];
      const x = sqIdx % 9;
      const y = (sqIdx / 9) | 0;

      let legalSteps = 0;
      let forwardSteps = 0;
      let attacksPalace = false;

      for (let k = 0; k < 8; k++) {
        const st = HORSE_STEPS[k];
        const nx = x + st.dx;
        const ny = y + st.dy;
        if (nx >= 0 && nx < 9 && ny >= 0 && ny < 10) {
          if (sq[(y + st.ly) * 9 + (x + st.lx)] === 0) {
            const t = sq[ny * 9 + nx];
            if (t === 0 || codeSide(t) !== s) {
              legalSteps++;
              if ((s === SIDE_RED && st.dy < 0) || (s === SIDE_BLACK && st.dy > 0)) {
                forwardSteps++;
              }
              if (nx >= 3 && nx <= 5 && (s === SIDE_RED ? ny <= 2 : ny >= 7)) {
                attacksPalace = true;
              }
            }
          }
        }
      }

      mgBonus += legalSteps * 8 + forwardSteps * 6;
      egBonus += legalSteps * 10 + forwardSteps * 7;
      if (legalSteps <= 1) { mgBonus -= 55; egBonus -= 65; } // 濒死马

      // 卧槽马 / 挂角马 / 钓鱼马
      if (s === SIDE_RED) {
        if (y === 1 && (x === 2 || x === 6)) { mgBonus += 85; egBonus += 90; }
        if (y === 2 && (x === 3 || x === 5)) { mgBonus += 70; egBonus += 75; }
        if (y === 2 && (x === 2 || x === 6)) { mgBonus += 62; egBonus += 65; }
      } else {
        if (y === 8 && (x === 2 || x === 6)) { mgBonus += 85; egBonus += 90; }
        if (y === 7 && (x === 3 || x === 5)) { mgBonus += 70; egBonus += 75; }
        if (y === 7 && (x === 2 || x === 6)) { mgBonus += 62; egBonus += 65; }
      }

      if (attacksPalace) attackUnits += 2;
    }

    // 连环马检测
    if (horsesCount === 2) {
      const x1 = horses[0] % 9, y1 = (horses[0] / 9) | 0;
      const x2 = horses[1] % 9, y2 = (horses[1] / 9) | 0;
      const dx = Math.abs(x1 - x2);
      const dy = Math.abs(y1 - y2);
      if ((dx === 1 && dy === 2) || (dx === 2 && dy === 1)) {
        mgBonus += 50;
        egBonus += 55;
      }
    }

    if (s === SIDE_RED) {
      mgRed += mgBonus;
      egRed += egBonus;
      blackKingAttackUnits += attackUnits;
    } else {
      mgBlack += mgBonus;
      egBlack += egBonus;
      redKingAttackUnits += attackUnits;
    }
  };

  // 评估炮：当头炮、空头炮、沉底炮、重炮、马后炮、隔山打牛瞄将/车
  const evalCannons = (cannons: Int32Array, cannonsCount: number, horses: Int32Array, horsesCount: number, s: number) => {
    const enemySide = s ^ 1;
    const eKX = s === SIDE_RED ? bKX : rKX;
    const eKY = s === SIDE_RED ? bKY : rKY;
    let mgBonus = 0;
    let egBonus = 0;
    let attackUnits = 0;

    for (let idx = 0; idx < cannonsCount; idx++) {
      const sqIdx = cannons[idx];
      const x = sqIdx % 9;
      const y = (sqIdx / 9) | 0;

      if (x === 4) { mgBonus += 42; egBonus += 25; }
      if ((s === SIDE_RED && y === 0) || (s === SIDE_BLACK && y === 9)) { mgBonus += 45; egBonus += 35; }

      // 空头炮/中炮瞄将检测
      if (x === eKX) {
        let screens = 0;
        const startY = Math.min(y, eKY) + 1;
        const endY = Math.max(y, eKY);
        for (let cy = startY; cy < endY; cy++) {
          if (sq[cy * 9 + x] !== 0) screens++;
        }
        if (screens === 0) {
          mgBonus += 320; // 空头炮致命
          egBonus += 220;
          attackUnits += 3;
        } else if (screens === 1) {
          mgBonus += 65;
          egBonus += 45;
          attackUnits += 2;
        }
      }

      // 横向瞄准敌将（沉底闷杀）
      if (y === eKY) {
        let screens = 0;
        const startX = Math.min(x, eKX) + 1;
        const endX = Math.max(x, eKX);
        for (let cx = startX; cx < endX; cx++) {
          if (sq[y * 9 + cx] !== 0) screens++;
        }
        if (screens <= 1) attackUnits += 2;
      }

      // 马后炮配合
      for (let hi = 0; hi < horsesCount; hi++) {
        const hx = horses[hi] % 9;
        const hy = (horses[hi] / 9) | 0;
        if (s === SIDE_RED && hy <= 3 && x === hx && y > hy && y <= 5) {
          mgBonus += 135;
          egBonus += 120;
        } else if (s === SIDE_BLACK && hy >= 6 && x === hx && y < hy && y >= 4) {
          mgBonus += 135;
          egBonus += 120;
        }
      }

      // 炮打大子牵制扫描 (隔一子瞄敌方车马)
      for (let d = 0; d < 4; d++) {
        const dx = ORTHO_DIRS[d][0];
        const dy = ORTHO_DIRS[d][1];
        let nx = x + dx;
        let ny = y + dy;
        let scr = false;
        while (nx >= 0 && nx < 9 && ny >= 0 && ny < 10) {
          const t = sq[ny * 9 + nx];
          if (t !== 0) {
            if (!scr) {
              scr = true;
            } else {
              if (codeSide(t) === enemySide) {
                const tPt = codeType(t);
                if (tPt === PT_CHARIOT) { mgBonus += 30; egBonus += 24; }
                else if (tPt === PT_HORSE || tPt === PT_CANNON) { mgBonus += 14; egBonus += 10; }
              }
              break;
            }
          }
          nx += dx;
          ny += dy;
        }
      }
    }

    // 重炮检测
    if (cannonsCount === 2) {
      const c1x = cannons[0] % 9;
      const c2x = cannons[1] % 9;
      if (c1x === c2x && c1x === eKX) {
        mgBonus += 170;
        egBonus += 130;
      }
    }

    if (s === SIDE_RED) {
      mgRed += mgBonus;
      egRed += egBonus;
      blackKingAttackUnits += attackUnits;
    } else {
      mgBlack += mgBonus;
      egBlack += egBonus;
      redKingAttackUnits += attackUnits;
    }
  };

  evalRooks(evalRooksBuf[SIDE_RED], evalRooksLen[SIDE_RED], SIDE_RED);
  evalRooks(evalRooksBuf[SIDE_BLACK], evalRooksLen[SIDE_BLACK], SIDE_BLACK);
  evalHorses(evalHorsesBuf[SIDE_RED], evalHorsesLen[SIDE_RED], SIDE_RED);
  evalHorses(evalHorsesBuf[SIDE_BLACK], evalHorsesLen[SIDE_BLACK], SIDE_BLACK);
  evalCannons(evalCannonsBuf[SIDE_RED], evalCannonsLen[SIDE_RED], evalHorsesBuf[SIDE_RED], evalHorsesLen[SIDE_RED], SIDE_RED);
  evalCannons(evalCannonsBuf[SIDE_BLACK], evalCannonsLen[SIDE_BLACK], evalHorsesBuf[SIDE_BLACK], evalHorsesLen[SIDE_BLACK], SIDE_BLACK);

  // 大子受袭/双捉/无根悬子威胁检测 (极速捕捉叶子节点漏判的捉双与抽子)
  const evalHangingThreats = (list: Int32Array, len: number, ownerSide: number) => {
    const enemySide = ownerSide ^ 1;
    let penalty = 0;
    for (let i = 0; i < len; i++) {
      const sqIdx = list[i];
      if (isSquareAttackedFast(sq, sqIdx, enemySide)) {
        const tx = sqIdx % 9;
        const ty = (sqIdx / 9) | 0;
        const defended = isSquareAttackedFast(sq, sqIdx, ownerSide);
        const pt = codeType(sq[sqIdx]);
        const baseThreat = pt === PT_CHARIOT ? 110 : 55;
        if (!defended) {
          penalty += sideToMove === enemySide ? baseThreat * 2 : (baseThreat >> 1);
        } else if (pt === PT_CHARIOT) {
          penalty += sideToMove === enemySide ? 75 : 22;
        }
        if (tx >= 3 && tx <= 5 && (ty <= 2 || ty >= 7)) penalty += 12;
      }
    }
    return penalty;
  };

  const redThreatPen = evalHangingThreats(evalMajorsBuf[SIDE_RED], evalMajorsLen[SIDE_RED], SIDE_RED);
  const blackThreatPen = evalHangingThreats(evalMajorsBuf[SIDE_BLACK], evalMajorsLen[SIDE_BLACK], SIDE_BLACK);
  mgRed -= redThreatPen; egRed -= redThreatPen;
  mgBlack -= blackThreatPen; egBlack -= blackThreatPen;

  // 九宫安全与缺士象惩罚（随进攻兵力非线性放大）
  if (redAdvisors === 0) {
    const p = 135 + blackKingAttackUnits * 28;
    mgRed -= p; egRed -= p;
  } else if (redAdvisors === 1 && blackKingAttackUnits >= 4) {
    mgRed -= 45 + blackKingAttackUnits * 12;
  }
  if (redElephants === 0) {
    const p = 95 + evalCannonsLen[SIDE_BLACK] * 42;
    mgRed -= p; egRed -= p;
  }
  if (rKX !== 4 && redAdvisors <= 1) { mgRed -= 65; egRed -= 55; }

  if (blackAdvisors === 0) {
    const p = 135 + redKingAttackUnits * 28;
    mgBlack -= p; egBlack -= p;
  } else if (blackAdvisors === 1 && redKingAttackUnits >= 4) {
    mgBlack -= 45 + redKingAttackUnits * 12;
  }
  if (blackElephants === 0) {
    const p = 95 + evalCannonsLen[SIDE_RED] * 42;
    mgBlack -= p; egBlack -= p;
  }
  if (bKX !== 4 && blackAdvisors <= 1) { mgBlack -= 65; egBlack -= 55; }

  // 攻将协同加权
  if (redKingAttackUnits >= 5) { mgBlack -= (redKingAttackUnits - 3) * 26; }
  if (blackKingAttackUnits >= 5) { mgRed -= (blackKingAttackUnits - 3) * 26; }

  // 平滑插值计算总分 (phase: 256=开中局, 0=残局)
  const totalPhaseWeight = Math.min(16, redMajorsWeight + blackMajorsWeight);
  const mgPhase = (totalPhaseWeight * 256) >> 4;
  const egPhase = 256 - mgPhase;

  const mgDiff = mgRed - mgBlack;
  const egDiff = egRed - egBlack;
  const evalRed = ((mgDiff * mgPhase + egDiff * egPhase) >> 8);
  const tempo = 16;

  return sideToMove === SIDE_RED ? (evalRed + tempo) : (-evalRed + tempo);
};

// ================= 搜索控制上下文 =================
interface SearchContext {
  startTime: number;
  timeLimitMs: number;
  nodes: number;
  aborted: boolean;
  maxSearchPly: number;
}

const checkTime = (ctx: SearchContext) => {
  if ((ctx.nodes & 1023) === 0) {
    if (Date.now() - ctx.startTime >= ctx.timeLimitMs) {
      ctx.aborted = true;
    }
  }
};

// 判断该方是否仍有大子（用于 Null-Move 迫移防护）
const hasMajorPiece = (pos: FastPosition, side: number): boolean => {
  const sq = pos.sq;
  for (let i = 0; i < BOARD_LEN; i++) {
    const p = sq[i];
    if (p !== 0 && codeSide(p) === side) {
      const pt = codeType(p);
      if (pt === PT_CHARIOT || pt === PT_HORSE || pt === PT_CANNON) return true;
    }
  }
  return false;
};

// 检测当前局面是否在搜索路径中形成重复（返回重复次数）
const countPathRepetitions = (pos: FastPosition): number => {
  const hi = pos.hashHi;
  const lo = pos.hashLo;
  let hits = 0;
  for (let i = pos.repLen - 2; i >= 0; i -= 2) {
    if (pos.repHi[i] === hi && pos.repLo[i] === lo) {
      hits++;
    }
  }
  return hits;
};

// ================= 静态搜索 (Quiescence Search + SEE + 检查首层将军) =================
const quiescenceFast = (
  pos: FastPosition,
  alpha: number,
  beta: number,
  side: number,
  ply: number,
  inCheck: boolean,
  ctx: SearchContext
): number => {
  ctx.nodes++;
  checkTime(ctx);
  if (ctx.aborted) return 0;

  if (ply >= MAX_PLY - 1) {
    return evaluateFast(pos, side);
  }

  let standPat = -INFINITY_SCORE;
  if (!inCheck) {
    standPat = evaluateFast(pos, side);
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
    // Delta 剪枝：即便白吃一只大车仍远不如 alpha
    if (standPat + 1200 < alpha) return alpha;
  }

  // 被将军时生成全部着法以求应将解杀；未被将军时仅生成吃子着法
  const count = generatePseudoMoves(pos, side, ply, !inCheck);
  scoreMoves(pos, ply, count, 0, 0);

  let legalCount = 0;
  const enemy = side ^ 1;
  const enemyKingBackup = pos.kingSq[enemy];

  for (let i = 0; i < count; i++) {
    const move = pickBestMove(ply, i, count);
    const from = moveFrom(move);
    const to = moveTo(move);

    // 未被将军时跳过明显亏本送吃 (SEE < 0)
    if (!inCheck) {
      if (pos.sq[to] !== 0 && see(pos.sq, from, to) < 0) {
        continue;
      }
      // Delta 细粒度剪枝：吃到的子加上裕度依然无法追平 alpha
      const capPt = codeType(pos.sq[to]);
      if (standPat + SEE_VAL[capPt] + 220 < alpha) {
        continue;
      }
    }

    const captured = makeMoveFast(pos, move);
    if (isKingInCheckFast(pos, side)) {
      unmakeMoveFast(pos, move, captured, enemyKingBackup);
      continue;
    }

    legalCount++;
    const nextInCheck = isKingInCheckFast(pos, enemy);
    const score = -quiescenceFast(pos, -beta, -alpha, enemy, ply + 1, nextInCheck, ctx);
    unmakeMoveFast(pos, move, captured, enemyKingBackup);

    if (ctx.aborted) return 0;
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }

  if (inCheck && legalCount === 0) {
    return -MATE_SCORE + ply;
  }

  return alpha;
};

// ================= 主 Alpha-Beta (PVS + NMP + Razoring + RFP + Futility + LMP + Safe LMR) =================
const alphaBetaFast = (
  pos: FastPosition,
  depth: number,
  alpha: number,
  beta: number,
  side: number,
  ply: number,
  inCheck: boolean,
  allowNull: boolean,
  prevMove: number,
  ctx: SearchContext
): number => {
  ctx.nodes++;
  checkTime(ctx);
  if (ctx.aborted) return 0;

  if (ply >= MAX_PLY - 1) {
    return evaluateFast(pos, side);
  }

  const pvNode = beta - alpha > 1;

  // 路径重复局面判和/轻微藐视（防止无休止兜圈或漏判逼和）
  if (ply > 0 && countPathRepetitions(pos) >= 1) {
    return 0;
  }

  // Mate Distance Pruning
  const mateAlpha = Math.max(alpha, -MATE_SCORE + ply);
  const mateBeta = Math.min(beta, MATE_SCORE - ply - 1);
  if (mateAlpha >= mateBeta) return mateAlpha;

  // 置换表查询 (TT Lookup)
  const ttIdx = pos.hashLo & TT_MASK;
  let ttBestMove = 0;
  if (ttFlag[ttIdx] !== TT_NONE && ttKeyHi[ttIdx] === pos.hashHi && ttKeyLo[ttIdx] === pos.hashLo) {
    ttBestMove = ttMove[ttIdx];
    if (!pvNode && ttDepth[ttIdx] >= depth) {
      const stored = scoreFromTT(ttScore[ttIdx], ply);
      const flag = ttFlag[ttIdx];
      if (flag === TT_EXACT) return stored;
      if (flag === TT_LOWER && stored >= beta) return stored;
      if (flag === TT_UPPER && stored <= alpha) return stored;
    }
  }

  // 将军延伸
  if (inCheck && ply < ctx.maxSearchPly) {
    depth++;
  }

  if (depth <= 0) {
    return quiescenceFast(pos, alpha, beta, side, ply, inCheck, ctx);
  }

  // 静态局面估值（供裁剪启发用）
  const staticEval = inCheck ? -INFINITY_SCORE : evaluateFast(pos, side);

  // Reverse Futility Pruning (Static Null Move Pruning)
  if (!pvNode && !inCheck && depth <= 3 && staticEval - 160 * depth >= beta) {
    return staticEval - 160 * depth;
  }

  // Razoring (浅层极差局面提前进入静态搜索)
  if (!pvNode && !inCheck && depth <= 2 && staticEval + 240 * depth <= alpha) {
    const qVal = quiescenceFast(pos, alpha, beta, side, ply, false, ctx);
    if (qVal <= alpha) return qVal;
  }

  // Null-Move Pruning (带逼和检测与静态分守卫)
  if (
    allowNull &&
    !pvNode &&
    !inCheck &&
    depth >= 3 &&
    staticEval >= beta &&
    hasMajorPiece(pos, side)
  ) {
    const R = depth >= 6 ? 3 : 2;
    pos.repHi[pos.repLen] = pos.hashHi;
    pos.repLo[pos.repLen] = pos.hashLo;
    pos.repLen++;
    pos.hashHi = (pos.hashHi ^ ZOBRIST_SIDE_HI) >>> 0;
    pos.hashLo = (pos.hashLo ^ ZOBRIST_SIDE_LO) >>> 0;

    const nullVal = -alphaBetaFast(pos, depth - 1 - R, -beta, -beta + 1, side ^ 1, ply + 1, false, false, 0, ctx);

    pos.repLen--;
    pos.hashHi = pos.repHi[pos.repLen];
    pos.hashLo = pos.repLo[pos.repLen];

    if (ctx.aborted) return 0;
    if (nullVal >= beta) {
      return nullVal > MATE_THRESHOLD ? beta : nullVal;
    }
  }

  // IIR: 深层无 TT 着法时降 1 层，先找准主变
  if (depth >= 4 && ttBestMove === 0 && !inCheck) {
    depth--;
  }

  const count = generatePseudoMoves(pos, side, ply, false);
  scoreMoves(pos, ply, count, ttBestMove, prevMove);

  const enemy = side ^ 1;
  const enemyKingBackup = pos.kingSq[enemy];
  const origAlpha = alpha;
  let bestScore = -INFINITY_SCORE;
  let bestMove = 0;
  let legalMoves = 0;
  const canFutilityPrune = !pvNode && !inCheck && depth <= 3 && staticEval + 135 * depth <= alpha;
  const lmpLimit = 6 + depth * depth;

  for (let i = 0; i < count; i++) {
    const move = pickBestMove(ply, i, count);
    const from = moveFrom(move);
    const to = moveTo(move);
    const isCapture = pos.sq[to] !== 0;

    // 走前过滤：LMP 与浅层 Futility 裁剪准备
    const captured = makeMoveFast(pos, move);
    if (isKingInCheckFast(pos, side)) {
      unmakeMoveFast(pos, move, captured, enemyKingBackup);
      continue;
    }

    legalMoves++;
    const givesCheck = isKingInCheckFast(pos, enemy);
    const isKiller = ply < MAX_PLY && (move === killer1[ply] || move === killer2[ply]);

    // Futility Pruning & Late Move Pruning (绝不裁剪将军、吃子、杀手着法)
    if (legalMoves > 1 && !isCapture && !givesCheck && !isKiller && bestScore > -MATE_THRESHOLD) {
      if (canFutilityPrune) {
        unmakeMoveFast(pos, move, captured, enemyKingBackup);
        continue;
      }
      if (!pvNode && !inCheck && depth <= 3 && legalMoves > lmpLimit) {
        unmakeMoveFast(pos, move, captured, enemyKingBackup);
        continue;
      }
    }

    let val: number;
    const ext = givesCheck && ply < ctx.maxSearchPly ? 1 : 0;
    const nextDepth = depth - 1 + ext;

    if (legalMoves === 1) {
      val = -alphaBetaFast(pos, nextDepth, -beta, -alpha, enemy, ply + 1, givesCheck, true, move, ctx);
    } else {
      // 安全 LMR：仅对后排非吃子、非将军、非杀手走法削减深度
      let reduction = 0;
      if (depth >= 3 && legalMoves >= 4 && !isCapture && !givesCheck && !inCheck && !isKiller) {
        reduction = LMR_TABLE[Math.min(depth, MAX_PLY)][Math.min(legalMoves, 139)];
        if (pvNode && reduction > 0) reduction--;
        if (reduction >= nextDepth) reduction = Math.max(0, nextDepth - 1);
      }

      val = -alphaBetaFast(pos, nextDepth - reduction, -alpha - 1, -alpha, enemy, ply + 1, givesCheck, true, move, ctx);

      if (!ctx.aborted && val > alpha && reduction > 0) {
        val = -alphaBetaFast(pos, nextDepth, -alpha - 1, -alpha, enemy, ply + 1, givesCheck, true, move, ctx);
      }
      if (!ctx.aborted && val > alpha && val < beta) {
        val = -alphaBetaFast(pos, nextDepth, -beta, -alpha, enemy, ply + 1, givesCheck, true, move, ctx);
      }
    }

    unmakeMoveFast(pos, move, captured, enemyKingBackup);
    if (ctx.aborted) return 0;

    if (val > bestScore) {
      bestScore = val;
      bestMove = move;
    }

    if (val > alpha) {
      alpha = val;
      if (alpha >= beta) {
        // Beta 截断：更新杀手、对策、历史启发表
        if (!isCapture && ply < MAX_PLY) {
          if (killer1[ply] !== move) {
            killer2[ply] = killer1[ply];
            killer1[ply] = move;
          }
          if (prevMove > 0) {
            counterMovesFlat[moveFrom(prevMove) * BOARD_LEN + moveTo(prevMove)] = move;
          }
          const hIdx = from * BOARD_LEN + to;
          const bonus = depth * depth;
          historyFlat[hIdx] = Math.min(16384, historyFlat[hIdx] + bonus - ((historyFlat[hIdx] * bonus) >> 14));
        }

        // 写入 TT (仅在更深或同代时覆盖)
        if (ttGen[ttIdx] !== currentTTGen || depth >= ttDepth[ttIdx]) {
          ttKeyHi[ttIdx] = pos.hashHi;
          ttKeyLo[ttIdx] = pos.hashLo;
          ttMove[ttIdx] = move;
          ttScore[ttIdx] = scoreToTT(beta, ply);
          ttDepth[ttIdx] = depth;
          ttFlag[ttIdx] = TT_LOWER;
          ttGen[ttIdx] = currentTTGen;
        }
        return beta;
      }
    }
  }

  if (legalMoves === 0) {
    return -MATE_SCORE + ply;
  }

  if (ttGen[ttIdx] !== currentTTGen || depth >= ttDepth[ttIdx]) {
    ttKeyHi[ttIdx] = pos.hashHi;
    ttKeyLo[ttIdx] = pos.hashLo;
    ttMove[ttIdx] = bestMove;
    ttScore[ttIdx] = scoreToTT(bestScore, ply);
    ttDepth[ttIdx] = depth;
    ttFlag[ttIdx] = bestScore > origAlpha ? TT_EXACT : TT_UPPER;
    ttGen[ttIdx] = currentTTGen;
  }

  return bestScore;
};

// ================= 公开辅助：哈希 / 估值 / 合法走法 (兼容既有调用) =================
export const computeHash = (board: BoardState, turn: Color): number => {
  const pos = boardToFastPos(board, turn);
  return pos.hashLo;
};

export const evaluateBoard = (board: BoardState, turn: Color): number => {
  const pos = boardToFastPos(board, turn);
  return evaluateFast(pos, turn === Color.RED ? SIDE_RED : SIDE_BLACK);
};

export interface ScoredMove {
  move: Move;
  score: number;
}

export const getAllLegalMoves = (
  board: BoardState,
  color: Color,
  ttMoveObj?: Move,
  _prevMove?: Move,
  _ply: number = 0
): ScoredMove[] => {
  const pos = boardToFastPos(board, color);
  const side = color === Color.RED ? SIDE_RED : SIDE_BLACK;
  const count = generatePseudoMoves(pos, side, 0, false);

  const ttCode = ttMoveObj
    ? encodeMove(ttMoveObj.from.y * 9 + ttMoveObj.from.x, ttMoveObj.to.y * 9 + ttMoveObj.to.x)
    : 0;
  scoreMoves(pos, 0, count, ttCode, 0);

  const legal: ScoredMove[] = [];
  const enemyKingBackup = pos.kingSq[side ^ 1];
  for (let i = 0; i < count; i++) {
    const m = moveStack[0][i];
    const s = scoreStack[0][i];
    const captured = makeMoveFast(pos, m);
    const illegal = isKingInCheckFast(pos, side);
    const givesCheck = !illegal && isKingInCheckFast(pos, side ^ 1);
    unmakeMoveFast(pos, m, captured, enemyKingBackup);
    if (!illegal) {
      legal.push({
        move: toObjMove(m),
        score: s + (givesCheck ? 25000 : 0),
      });
    }
  }

  return legal.sort((a, b) => b.score - a.score);
};

// ================= 根搜索核心：迭代加深 + Aspiration Windows + 重复回避 =================
interface RootEvaluatedMove {
  move: Move;
  moveCode: number;
  score: number;
}

const runRootSearch = (
  board: BoardState,
  turn: Color,
  maxDepth: number,
  timeLimitMs: number,
  recentFens: string[] = []
): { bestMove: Move | null; bestScore: number; sortedMoves: RootEvaluatedMove[]; depthReached: number; nodes: number } => {
  resetSearchHeuristics();
  const pos = boardToFastPos(board, turn);
  const side = turn === Color.RED ? SIDE_RED : SIDE_BLACK;
  const enemy = side ^ 1;
  const enemyKingBackup = pos.kingSq[enemy];

  // 注入对局历史哈希以便在 search 里感知历史重复局面
  const fenCounts = new Map<string, number>();
  for (const f of recentFens) {
    fenCounts.set(f, (fenCounts.get(f) || 0) + 1);
  }

  // 生成并过滤合法着法
  const pseudoCount = generatePseudoMoves(pos, side, 0, false);
  scoreMoves(pos, 0, pseudoCount, 0, 0);

  const rootMoves: RootEvaluatedMove[] = [];
  for (let i = 0; i < pseudoCount; i++) {
    const m = pickBestMove(0, i, pseudoCount);
    const captured = makeMoveFast(pos, m);
    const illegal = isKingInCheckFast(pos, side);
    unmakeMoveFast(pos, m, captured, enemyKingBackup);
    if (!illegal) {
      rootMoves.push({
        move: toObjMove(m),
        moveCode: m,
        score: -INFINITY_SCORE,
      });
    }
  }

  if (rootMoves.length === 0) {
    return { bestMove: null, bestScore: -MATE_SCORE, sortedMoves: [], depthReached: 0, nodes: 0 };
  }

  if (rootMoves.length === 1) {
    return {
      bestMove: rootMoves[0].move,
      bestScore: evaluateFast(pos, side),
      sortedMoves: rootMoves,
      depthReached: 1,
      nodes: 1,
    };
  }

  const ctx: SearchContext = {
    startTime: Date.now(),
    timeLimitMs,
    nodes: 0,
    aborted: false,
    maxSearchPly: Math.min(MAX_PLY - 4, maxDepth + 8),
  };

  let overallBestMove = rootMoves[0].move;
  let overallBestCode = rootMoves[0].moveCode;
  let overallBestScore = -INFINITY_SCORE;
  let depthReached = 0;

  // 临时棋盘副本用于检查是否直接触发历史重复 FEN
  const fenCheckBoard = fenCounts.size > 0
    ? board.map(r => r.map(p => (p ? { ...p } : null)))
    : null;
  const nextTurnColor = turn === Color.RED ? Color.BLACK : Color.RED;

  for (let depth = 1; depth <= maxDepth; depth++) {
    // 排序：上一轮最佳走法置顶
    rootMoves.sort((a, b) => {
      if (a.moveCode === overallBestCode) return -1;
      if (b.moveCode === overallBestCode) return 1;
      return b.score - a.score;
    });

    let alpha = -INFINITY_SCORE;
    let beta = INFINITY_SCORE;
    let delta = 45;
    if (depth >= 4 && overallBestScore > -MATE_THRESHOLD && overallBestScore < MATE_THRESHOLD) {
      alpha = overallBestScore - delta;
      beta = overallBestScore + delta;
    }

    let iterCompleted = false;
    let iterBestMove = rootMoves[0].move;
    let iterBestCode = rootMoves[0].moveCode;
    let iterBestScore = -INFINITY_SCORE;

    while (!ctx.aborted) {
      const initialAlpha = alpha;
      const initialBeta = beta;
      iterBestScore = -INFINITY_SCORE;

      for (let i = 0; i < rootMoves.length; i++) {
        const rm = rootMoves[i];
        const m = rm.moveCode;

        const captured = makeMoveFast(pos, m);
        const givesCheck = isKingInCheckFast(pos, enemy);
        let val: number;

        if (i === 0) {
          val = -alphaBetaFast(pos, depth - 1, -beta, -alpha, enemy, 1, givesCheck, true, m, ctx);
        } else {
          val = -alphaBetaFast(pos, depth - 1, -alpha - 1, -alpha, enemy, 1, givesCheck, true, m, ctx);
          if (!ctx.aborted && val > alpha && val < beta) {
            val = -alphaBetaFast(pos, depth - 1, -beta, -alpha, enemy, 1, givesCheck, true, m, ctx);
          }
        }
        unmakeMoveFast(pos, m, captured, enemyKingBackup);

        if (ctx.aborted) break;

        // 避免高优/均势时落入三次重复和棋循环
        if (fenCheckBoard && val > -75 && val < MATE_THRESHOLD) {
          const fromObj = rm.move.from;
          const toObj = rm.move.to;
          const fp = fenCheckBoard[fromObj.y][fromObj.x];
          const tp = fenCheckBoard[toObj.y][toObj.x];
          fenCheckBoard[toObj.y][toObj.x] = fp;
          fenCheckBoard[fromObj.y][fromObj.x] = null;
          const nextFen = boardToFen(fenCheckBoard, nextTurnColor);
          fenCheckBoard[fromObj.y][fromObj.x] = fp;
          fenCheckBoard[toObj.y][toObj.x] = tp;

          const hits = fenCounts.get(nextFen) || 0;
          if (hits >= 1) {
            val -= hits * 140;
          }
        }

        rm.score = val;
        if (val > iterBestScore) {
          iterBestScore = val;
          iterBestMove = rm.move;
          iterBestCode = m;
        }
        if (val > alpha) alpha = val;
      }

      if (ctx.aborted) break;

      if (iterBestScore <= initialAlpha && initialAlpha > -INFINITY_SCORE) {
        alpha = Math.max(-INFINITY_SCORE, iterBestScore - delta);
        delta *= 2;
      } else if (iterBestScore >= initialBeta && initialBeta < INFINITY_SCORE) {
        beta = Math.min(INFINITY_SCORE, iterBestScore + delta);
        delta *= 2;
      } else {
        iterCompleted = true;
        break;
      }
      if (delta > 1200) {
        alpha = -INFINITY_SCORE;
        beta = INFINITY_SCORE;
      }
    }

    if (iterCompleted) {
      overallBestMove = iterBestMove;
      overallBestCode = iterBestCode;
      overallBestScore = iterBestScore;
      depthReached = depth;
    } else {
      break;
    }

    if (overallBestScore >= MATE_SCORE - 40 || Date.now() - ctx.startTime >= timeLimitMs) {
      break;
    }
  }

  rootMoves.sort((a, b) => {
    if (a.moveCode === overallBestCode) return -1;
    if (b.moveCode === overallBestCode) return 1;
    return b.score - a.score;
  });

  return {
    bestMove: overallBestMove,
    bestScore: overallBestScore,
    sortedMoves: rootMoves,
    depthReached,
    nodes: ctx.nodes,
  };
};

// ================= 战术与中文记谱法 =================
const analyzeTactic = (board: BoardState, move: Move, score: number): string => {
  const fromP = board[move.from.y][move.from.x];
  const toP = board[move.to.y][move.to.x];
  if (!fromP) return '战略调度';

  if (score >= MATE_THRESHOLD) {
    return '连环绝杀算路成势，胜局已定';
  }
  if (toP) {
    return `吃${PIECE_CHARS[toP.type][toP.color === Color.RED ? 0 : 1]}夺子，掌握攻杀主动`;
  }
  if (fromP.type === PieceType.CHARIOT) {
    if (move.to.y === 1 || move.to.y === 8) return '车占下二道锁喉，直逼敌宫将门';
    if (move.to.x === 3 || move.to.x === 5) return '车占肋道要津，牵制敌方士象';
    if (move.to.y === 4 || move.to.y === 5) return '巡河车压制河界，封锁敌军出路';
    return '出车抢占通津大路，扩大活动幅度';
  }
  if (fromP.type === PieceType.HORSE) {
    if (move.to.y === 1 || move.to.y === 8) return '跃入卧槽要津，暗伏连环杀着';
    if (move.to.y === 2 || move.to.y === 7) return '跃马挂角控肋，威胁敌宫要害';
    return '盘马跃进抢占先手要点';
  }
  if (fromP.type === PieceType.CANNON) {
    if (move.to.x === 4) return '镇中架炮瞄将，威慑敌方中路';
    if (move.to.y === 0 || move.to.y === 9) return '沉底炮配合大子，暗蓄杀机';
    return '灵动调炮，借势牵制反击';
  }
  if (fromP.type === PieceType.SOLDIER) {
    return '挺兵渡河压迫，开通己方大子通路';
  }
  return score > 150 ? '借势推进扩先，步步紧逼' : '稳健调阵护盘，静待战机';
};

export const getMoveName = (board: BoardState, move: Move): string => {
  const p = board[move.from.y][move.from.x];
  if (!p) return '';
  const isRed = p.color === Color.RED;
  const colName = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const numName = ['', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

  const getCol = (x: number, c: Color) => (c === Color.RED ? 9 - x : x + 1);

  const fromColIdx = getCol(move.from.x, p.color);
  const toColIdx = getCol(move.to.x, p.color);
  const pieceChar = isRed ? PIECE_CHARS[p.type][0] : PIECE_CHARS[p.type][1];

  let hasSamePieceInCol = false;
  let isFrontPiece = false;
  for (let checkY = 0; checkY < ROWS; checkY++) {
    if (checkY !== move.from.y) {
      const otherP = board[checkY][move.from.x];
      if (otherP && otherP.type === p.type && otherP.color === p.color) {
        hasSamePieceInCol = true;
        isFrontPiece = isRed ? move.from.y < checkY : move.from.y > checkY;
        break;
      }
    }
  }

  let fromStr = '';
  if (hasSamePieceInCol) {
    fromStr = isFrontPiece ? '前' : '后';
  } else {
    fromStr = isRed ? colName[fromColIdx] : numName[fromColIdx];
  }

  let dirStr = '';
  let destStr = '';
  const dy = isRed ? move.from.y - move.to.y : move.to.y - move.from.y;
  const absDy = Math.abs(move.from.y - move.to.y);
  if (dy > 0) dirStr = '进';
  else if (dy < 0) dirStr = '退';
  else dirStr = '平';

  if ([PieceType.HORSE, PieceType.ELEPHANT, PieceType.ADVISOR].includes(p.type) || dirStr === '平') {
    destStr = isRed ? colName[toColIdx] : numName[toColIdx];
  } else {
    destStr = isRed ? colName[absDy] : numName[absDy];
  }

  if (hasSamePieceInCol) {
    return `${fromStr}${pieceChar}${dirStr}${destStr}`;
  }
  return `${pieceChar}${fromStr}${dirStr}${destStr}`;
};

// ================= API: 评估 Top N 走法 (供云端 Gemini 精筛与军师锦囊使用) =================
export const getEvaluatedTopMoves = (
  board: BoardState,
  turn: Color,
  limit: number = 5,
  timeLimitMs: number = 420
): { move: Move; score: number; desc: string; notation: string }[] => {
  const candidates: { move: Move; score: number; desc: string; notation: string }[] = [];

  // 1. 优先查大师开局库
  const bookSuggestions = getBookSuggestions(board, turn);
  for (const bookEntry of bookSuggestions) {
    const move: Move = {
      from: { x: bookEntry.move.from[0], y: bookEntry.move.from[1] },
      to: { x: bookEntry.move.to[0], y: bookEntry.move.to[1] },
    };
    const fp = board[move.from.y]?.[move.from.x];
    if (fp && fp.color === turn) {
      candidates.push({
        move,
        score: 90000 + bookEntry.score,
        desc: `【大师开局】${bookEntry.desc} (${bookEntry.name})`,
        notation: getMoveName(board, move),
      });
    }
  }

  // 2. 深度引擎评估补充
  const res = runRootSearch(board, turn, SUGGESTION_DEPTH, timeLimitMs);
  for (const rm of res.sortedMoves) {
    if (rm.score <= -INFINITY_SCORE / 2) continue;
    const dup = candidates.some(
      c =>
        c.move.from.x === rm.move.from.x &&
        c.move.from.y === rm.move.from.y &&
        c.move.to.x === rm.move.to.x &&
        c.move.to.y === rm.move.to.y
    );
    if (!dup) {
      candidates.push({
        move: rm.move,
        score: rm.score,
        desc: analyzeTactic(board, rm.move, rm.score),
        notation: getMoveName(board, rm.move),
      });
    }
    if (candidates.length >= Math.max(limit, 8)) break;
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, limit);
};

export const getTopMoves = (
  board: BoardState,
  turn: Color,
  limit: number = 3
): { move: Move; score: number; desc: string; notation: string }[] => {
  return getEvaluatedTopMoves(board, turn, limit, 450);
};

// ================= API: PVE 同步最佳着法 (含详尽统计与开局库验证) =================
export const searchBestMoveWithStats = (
  board: BoardState,
  turn: Color,
  difficulty: AIDifficulty = 'master',
  recentFens: string[] = []
): { move: Move | null; score: number; depth: number; nodes: number; fromBook: boolean } => {
  // 1. 查阅大师开局库（并做合法性双重兜底检验）
  if (difficulty !== 'beginner' || Math.random() < 0.45) {
    const bookMove = getBookMove(board, turn);
    if (bookMove) {
      const m: Move = {
        from: { x: bookMove.move.from[0], y: bookMove.move.from[1] },
        to: { x: bookMove.move.to[0], y: bookMove.move.to[1] },
      };
      const fp = board[m.from.y]?.[m.from.x];
      if (fp && fp.color === turn) {
        const dests = getValidMoves(board, m.from);
        const isLegal =
          dests.some(d => d.x === m.to.x && d.y === m.to.y) && !willBeChecked(board, m, turn);
        if (isLegal) {
          return { move: m, score: bookMove.score, depth: 0, nodes: 1, fromBook: true };
        }
      }
    }
  }

  const maxDepth = DEPTH_MAP[difficulty] || 8;
  const timeLimitMs =
    difficulty === 'grandmaster'
      ? 2600
      : difficulty === 'master'
        ? 1500
        : difficulty === 'intermediate'
          ? 650
          : 220;

  const result = runRootSearch(board, turn, maxDepth, timeLimitMs, recentFens);

  // 菜鸟模式：允许偶尔从前三名着法中选择（但仍排除明显送将死着法）
  if (difficulty === 'beginner' && result.sortedMoves.length > 2 && Math.random() < 0.28) {
    const nonBlunderCount = Math.min(3, result.sortedMoves.length);
    const chosen = result.sortedMoves[Math.floor(Math.random() * nonBlunderCount)];
    if (chosen.score > -MATE_THRESHOLD) {
      return {
        move: chosen.move,
        score: chosen.score,
        depth: result.depthReached,
        nodes: result.nodes,
        fromBook: false,
      };
    }
  }

  return {
    move: result.bestMove,
    score: result.bestScore,
    depth: result.depthReached,
    nodes: result.nodes,
    fromBook: false,
  };
};

export const searchBestMove = (
  board: BoardState,
  turn: Color,
  difficulty: AIDifficulty = 'master',
  recentFens: string[] = []
): Move | null => {
  return searchBestMoveWithStats(board, turn, difficulty, recentFens).move;
};

// ================= API: 异步不卡顿后台搜索 (Web Worker 优先，无 Worker 环境安全回退) =================
let engineWorker: Worker | null = null;
let workerJobId = 0;

const getOrCreateWorker = (): Worker | null => {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (!engineWorker) {
    try {
      engineWorker = new Worker(new URL('./engineWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      engineWorker = null;
    }
  }
  return engineWorker;
};

export const searchBestMoveAsync = (
  board: BoardState,
  turn: Color,
  difficulty: AIDifficulty = 'master',
  recentFens: string[] = []
): Promise<Move | null> => {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(searchBestMove(board, turn, difficulty, recentFens));
  }

  const id = ++workerJobId;
  return new Promise((resolve) => {
    const onMessage = (e: MessageEvent) => {
      if (e.data && e.data.id === id) {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        resolve(e.data.move ?? null);
      }
    };
    const onError = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      resolve(searchBestMove(board, turn, difficulty, recentFens));
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({
      type: 'search',
      id,
      board,
      turn,
      difficulty,
      recentFens,
    });
  });
};

export const getTopMovesAsync = (
  board: BoardState,
  turn: Color,
  limit: number = 3
): Promise<{ move: Move; score: number; desc: string; notation: string }[]> => {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(getTopMoves(board, turn, limit));
  }

  const id = ++workerJobId;
  return new Promise((resolve) => {
    const onMessage = (e: MessageEvent) => {
      if (e.data && e.data.id === id) {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        resolve(e.data.topMoves ?? []);
      }
    };
    const onError = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      resolve(getTopMoves(board, turn, limit));
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({
      type: 'topMoves',
      id,
      board,
      turn,
      limit,
    });
  });
};

// ================= API: 后台预热 TT =================
export const ponder = async (board: BoardState, turn: Color) => {
  const pos = boardToFastPos(board, turn);
  const side = turn === Color.RED ? SIDE_RED : SIDE_BLACK;
  const ctx: SearchContext = {
    startTime: Date.now(),
    timeLimitMs: 180,
    nodes: 0,
    aborted: false,
    maxSearchPly: 8,
  };
  alphaBetaFast(pos, 4, -INFINITY_SCORE, INFINITY_SCORE, side, 0, isKingInCheckFast(pos, side), true, 0, ctx);
};

// Keep unused computeFenHash available for optional external repetition diagnostics
export { computeFenHash };
