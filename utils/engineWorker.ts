import { searchBestMove, getTopMoves, AIDifficulty } from './engine';
import { BoardState, Color } from '../types';

type WorkerRequest =
  | {
      type: 'search';
      id: number;
      board: BoardState;
      turn: Color;
      difficulty: AIDifficulty;
      recentFens: string[];
    }
  | {
      type: 'topMoves';
      id: number;
      board: BoardState;
      turn: Color;
      limit: number;
    };

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  if (!msg) return;

  if (msg.type === 'search') {
    const move = searchBestMove(msg.board, msg.turn, msg.difficulty, msg.recentFens);
    self.postMessage({ id: msg.id, move });
  } else if (msg.type === 'topMoves') {
    const topMoves = getTopMoves(msg.board, msg.turn, msg.limit);
    self.postMessage({ id: msg.id, topMoves });
  }
};
