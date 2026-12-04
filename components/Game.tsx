import React, { useState, useEffect, useCallback, useRef } from 'react';
import { BoardState, Color, Move, PieceType, Position, User } from '../types';
import { INITIAL_BOARD, TURN_TIME_LIMIT, PIECE_CHARS } from '../constants';
import { Board } from './Board';
import {
  getValidMoves,
  willBeChecked,
  isKingInDanger,
  hasLegalMoves,
  evaluateMaterial,
  boardToFen,
  fenToBoard
} from '../utils/gameLogic';
import { getAiMove } from '../services/geminiService';
import { getTopMovesAsync, getMoveName, AIDifficulty } from '../utils/engine';
import { getBookSuggestions } from '../utils/openingBook';
import { soundManager } from '../utils/sound';
import { recordMatchOutcome } from '../utils/userStorage';
import { RulesModal } from './RulesModal';
import { ConfirmDialog, ToastBanner, ToastState } from './FeedbackModal';
import confetti from 'canvas-confetti';
import {
  Volume2, VolumeX, RotateCw, Lightbulb, Undo2, Flag, Handshake,
  BookOpen, ChevronLeft, History, Trophy, Sparkles, Brain, Shield,
  X, Compass, Coins, Copy, Check, Users
} from 'lucide-react';

interface Props {
  mode: 'pve' | 'pvp';
  onBack: () => void;
  invitedGameId?: string | null;
  initialDifficulty?: AIDifficulty;
  initialPlayerColor?: Color;
  user: User | null;
  onUpdateUser?: (u: User) => void;
}

interface GameSnapshot {
  board: BoardState;
  lastMove: Move | null;
  redCaptured: PieceType[];
  blackCaptured: PieceType[];
  noCaptureSteps: number;
  currentOpening: string;
  fenHistory: string[];
}

const WIN_REWARDS: Record<AIDifficulty, number> = {
  beginner: 20,
  intermediate: 30,
  master: 50,
  grandmaster: 80
};

export const Game: React.FC<Props> = ({
  mode,
  onBack,
  invitedGameId,
  initialDifficulty = 'grandmaster',
  initialPlayerColor = Color.RED,
  user,
  onUpdateUser
}) => {
  const [board, setBoard] = useState<BoardState>(() => INITIAL_BOARD.map(r => r.map(p => (p ? { ...p } : null))));
  const [turn, setTurn] = useState<Color>(Color.RED);
  const [playerColor, setPlayerColor] = useState<Color>(initialPlayerColor);
  const [pvpAssignedColor, setPvpAssignedColor] = useState<Color | 'both'>('both');
  const [pvpRoomStatus, setPvpRoomStatus] = useState<'waiting' | 'active' | 'finished'>('active');

  const [selectedPos, setSelectedPos] = useState<Position | null>(null);
  const [validMoves, setValidMoves] = useState<Position[]>([]);
  const [winner, setWinner] = useState<Color | 'Draw' | null>(null);
  const [resultMessage, setResultMessage] = useState<string>('');
  const [pointsEarned, setPointsEarned] = useState<number>(0);
  const [isAiThinking, setIsAiThinking] = useState<boolean>(false);
  const [timeLeft, setTimeLeft] = useState<number>(TURN_TIME_LIMIT);
  const [isInitializing, setIsInitializing] = useState<boolean>(Boolean(mode === 'pvp' && invitedGameId));
  const [statusMessage, setStatusMessage] = useState<string>('');

  // Game enhancements
  const [aiDifficulty, setAiDifficulty] = useState<AIDifficulty>(initialDifficulty);
  const [useCloudAi, setUseCloudAi] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [isFlipped, setIsFlipped] = useState<boolean>(initialPlayerColor === Color.BLACK);
  const [lastMove, setLastMove] = useState<Move | null>(null);

  const [snapshots, setSnapshots] = useState<GameSnapshot[]>([]);
  const [moveHistory, setMoveHistory] = useState<{ notation: string; color: Color }[]>([]);
  const [noCaptureSteps, setNoCaptureSteps] = useState<number>(0);
  const [fenHistory, setFenHistory] = useState<string[]>(() => [boardToFen(INITIAL_BOARD, Color.RED)]);

  // Tactical Enhancements
  const [redCaptured, setRedCaptured] = useState<PieceType[]>([]);
  const [blackCaptured, setBlackCaptured] = useState<PieceType[]>([]);
  const [currentOpening, setCurrentOpening] = useState<string>('');

  // Modals, Dialogs & Toast
  const [isRulesOpen, setIsRulesOpen] = useState<boolean>(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [isAdvisorOpen, setIsAdvisorOpen] = useState<boolean>(false);
  const [advisorMoves, setAdvisorMoves] = useState<{ move: Move; score: number; desc: string; notation: string }[]>([]);
  const [isCalculatingAdvisor, setIsCalculatingAdvisor] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    danger?: boolean;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  const gameEndedRef = useRef(false);
  // @ts-ignore
  const WebApp = window.Telegram?.WebApp;

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ message, tone });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 3400);
  }, []);

  // 移动端音频自动解锁
  useEffect(() => {
    const unlockAudio = () => {
      soundManager.playClick();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('touchstart', unlockAudio, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
    };
  }, []);

  const triggerHaptic = useCallback((type: 'light' | 'medium' | 'heavy' | 'success' | 'error') => {
    try {
      if (WebApp?.HapticFeedback) {
        if (type === 'success' || type === 'error') {
          WebApp.HapticFeedback.notificationOccurred(type);
        } else {
          WebApp.HapticFeedback.impactOccurred(type);
        }
      }
    } catch (_) {}
  }, [WebApp]);

  const handleGameEnd = useCallback(async (winnerColor: Color | 'Draw', reason: string = "") => {
    if (gameEndedRef.current) return;
    gameEndedRef.current = true;

    setWinner(winnerColor);
    setResultMessage(reason);

    const isHumanWin = mode === 'pve' ? winnerColor === playerColor : winnerColor === Color.RED;
    const isHumanLoss = mode === 'pve' ? (winnerColor !== 'Draw' && winnerColor !== playerColor) : winnerColor === Color.BLACK;

    let earned = 0;
    if (mode === 'pve') {
      if (isHumanWin) {
        earned = WIN_REWARDS[aiDifficulty] ?? 50;
      } else if (winnerColor === 'Draw') {
        earned = 5;
      }
    }
    setPointsEarned(earned);

    if (isHumanWin || (mode === 'pvp' && winnerColor !== 'Draw')) {
      soundManager.playWin();
      setTimeout(() => soundManager.playCoin(), 500);
      triggerHaptic('success');
      confetti({ particleCount: 110, spread: 75, origin: { y: 0.6 } });
    } else if (winnerColor === 'Draw') {
      triggerHaptic('medium');
    } else if (isHumanLoss) {
      soundManager.playLoss();
      triggerHaptic('error');
    }

    const outcome: 'win' | 'loss' | 'draw' =
      winnerColor === 'Draw' ? 'draw' : isHumanWin ? 'win' : 'loss';

    if (mode === 'pve' && user && onUpdateUser) {
      const updated = recordMatchOutcome(user, outcome, earned);
      onUpdateUser(updated);
    }

    if (mode === 'pve') {
      const telegram_id = user?.telegram_id || "dev_user_123";
      try {
        const res = await fetch('/api/game_result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ telegram_id, result: outcome, difficulty: aiDifficulty })
        });
        const data = await res.json();
        if (data && data.success && data.message) {
          setResultMessage(`${reason} · ${data.message}`);
        }
      } catch {
        // Offline resilience
      }
    }
  }, [aiDifficulty, mode, onUpdateUser, playerColor, triggerHaptic, user]);

  // Turn timer countdown (clean effect without nested setState side-effects)
  useEffect(() => {
    if (winner || isInitializing || (mode === 'pvp' && invitedGameId && pvpRoomStatus === 'waiting')) {
      return;
    }

    const timer = setInterval(() => {
      setTimeLeft(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);

    return () => clearInterval(timer);
  }, [turn, winner, isInitializing, mode, invitedGameId, pvpRoomStatus]);

  // Trigger timeout cleanly when timeLeft hits 0
  useEffect(() => {
    if (timeLeft === 0 && !winner && !isInitializing) {
      const loser = turn;
      const winnerColor = loser === Color.RED ? Color.BLACK : Color.RED;
      const reason = `${loser === Color.RED ? '红方' : '黑方'} 超时判负`;
      if (mode === 'pvp' && invitedGameId) {
        fetch('/api/make_move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            game_id: invitedGameId,
            winner: winnerColor,
            result_reason: reason
          })
        }).catch(() => {});
      }
      handleGameEnd(winnerColor, reason);
    }
  }, [timeLeft, winner, isInitializing, turn, handleGameEnd, mode, invitedGameId]);

  useEffect(() => {
    if (timeLeft === 10 && soundEnabled && !winner) {
      triggerHaptic('medium');
    }
  }, [timeLeft, soundEnabled, winner, triggerHaptic]);

  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundManager.setMuted(!next);
  };

  const getKingPos = (b: BoardState, color: Color): Position | null => {
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const p = b[y][x];
        if (p && p.type === PieceType.GENERAL && p.color === color) {
          return { x, y };
        }
      }
    }
    return null;
  };

  const isRedInCheck = isKingInDanger(board, Color.RED);
  const isBlackInCheck = isKingInDanger(board, Color.BLACK);
  const checkedGeneralPos = isRedInCheck
    ? getKingPos(board, Color.RED)
    : (isBlackInCheck ? getKingPos(board, Color.BLACK) : null);

  // Initialize Online PvP Room
  useEffect(() => {
    if (mode === 'pvp' && invitedGameId) {
      setIsInitializing(true);
      setStatusMessage("正在连接对弈房间...");

      const joinGame = async () => {
        const telegram_id = user?.telegram_id || "dev_guest";
        const username = user?.username || "棋士";
        try {
          const userRes = await fetch(`/api/user?telegram_id=${encodeURIComponent(telegram_id)}&username=${encodeURIComponent(username)}`);
          const userData = await userRes.json();
          const userLevel = userData.points ? Math.floor(userData.points / 100) : 0;

          const joinRes = await fetch('/api/join_game', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telegram_id, game_id: invitedGameId, user_level: userLevel })
          });

          const joinData = await joinRes.json();
          if (joinData.success && joinData.game) {
            const g = joinData.game;
            const myColor = g.creator_id === telegram_id ? Color.RED : Color.BLACK;
            setPvpAssignedColor(myColor);
            setIsFlipped(myColor === Color.BLACK);
            setPvpRoomStatus(g.status === 'waiting' ? 'waiting' : g.status === 'finished' ? 'finished' : 'active');

            if (g.board_fen) {
              const parsed = fenToBoard(g.board_fen);
              setBoard(parsed.board);
              setTurn(parsed.turn);
            }
            if (Array.isArray(g.move_history)) {
              setMoveHistory(g.move_history);
            }
            if (g.last_move) {
              setLastMove(g.last_move);
            }
            setStatusMessage(g.status === 'waiting' ? "房间已开启，等待好友入局..." : "联机成功，对弈开始");
          } else {
            showToast(joinData.error || "已进入本地练习房间", 'warning');
            setPvpAssignedColor('both');
            setPvpRoomStatus('active');
          }
        } catch {
          setPvpAssignedColor('both');
          setPvpRoomStatus('active');
          setStatusMessage("网络未连接，已切换为本地双人同屏");
        } finally {
          setIsInitializing(false);
        }
      };
      joinGame();
    } else if (mode === 'pvp' && !invitedGameId) {
      setPvpAssignedColor('both');
      setPvpRoomStatus('active');
    }
  }, [mode, invitedGameId, user, showToast]);

  // Poll Online PvP State when waiting for opponent or opponent's move
  useEffect(() => {
    if (mode !== 'pvp' || !invitedGameId || winner || isInitializing) return;
    const needPoll =
      pvpRoomStatus === 'waiting' ||
      (pvpAssignedColor !== 'both' && turn !== pvpAssignedColor);

    if (!needPoll) return;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/game_state?game_id=${encodeURIComponent(invitedGameId)}`);
        if (!res.ok) return;
        const data = await res.json();
        const g = data?.game;
        if (!g) return;

        if (g.status === 'active' && pvpRoomStatus === 'waiting') {
          setPvpRoomStatus('active');
          setStatusMessage("对手已加入对局，红先黑后！");
          soundManager.playCoin();
        }

        if (g.board_fen) {
          const currentFen = boardToFen(board, turn);
          if (g.board_fen !== currentFen) {
            const parsed = fenToBoard(g.board_fen);
            setBoard(parsed.board);
            setTurn(parsed.turn);
            setLastMove(g.last_move || null);
            if (Array.isArray(g.move_history)) {
              setMoveHistory(g.move_history);
            }
            setTimeLeft(TURN_TIME_LIMIT);
            soundManager.playMove();
            triggerHaptic('light');
          }
        }

        if (g.winner && !gameEndedRef.current) {
          const w = g.winner === 'Draw' ? 'Draw' : g.winner === 'red' ? Color.RED : Color.BLACK;
          handleGameEnd(w, g.result_reason || "对局结束");
        }
      } catch {
        // Silent retry on next poll
      }
    }, 1500);

    return () => clearInterval(interval);
  }, [mode, invitedGameId, winner, isInitializing, pvpRoomStatus, pvpAssignedColor, turn, board, triggerHaptic, handleGameEnd]);

  const handleSelect = (pos: Position) => {
    if (winner || isAiThinking || isInitializing) return;
    if (mode === 'pve' && turn !== playerColor) return;
    if (mode === 'pvp' && invitedGameId && (pvpRoomStatus === 'waiting' || (pvpAssignedColor !== 'both' && turn !== pvpAssignedColor))) {
      return;
    }

    if (pos.x < 0 || pos.y < 0) {
      setSelectedPos(null);
      setValidMoves([]);
      return;
    }

    const piece = board[pos.y][pos.x];

    if (selectedPos && selectedPos.x === pos.x && selectedPos.y === pos.y) {
      setSelectedPos(null);
      setValidMoves([]);
      return;
    }

    if (piece && piece.color === turn) {
      setSelectedPos(pos);
      const rawMoves = getValidMoves(board, pos);
      const legalMoves = rawMoves.filter(to => !willBeChecked(board, { from: pos, to }, turn));
      setValidMoves(legalMoves);
      triggerHaptic('light');
    } else if (selectedPos) {
      setSelectedPos(null);
      setValidMoves([]);
    }
  };

  const executeMove = useCallback((move: Move) => {
    const newBoard = board.map(row => row.map(p => (p ? { ...p } : null)));
    const sourcePiece = newBoard[move.from.y][move.from.x];
    const targetPiece = newBoard[move.to.y][move.to.x];

    if (!sourcePiece) return;

    // 1. Save full snapshot for accurate Undo
    const snapshot: GameSnapshot = {
      board: board.map(row => row.map(p => (p ? { ...p } : null))),
      lastMove,
      redCaptured: [...redCaptured],
      blackCaptured: [...blackCaptured],
      noCaptureSteps,
      currentOpening,
      fenHistory: [...fenHistory]
    };
    setSnapshots(prev => {
      const next = [...prev, snapshot];
      if (next.length > 50) next.shift();
      return next;
    });

    const notation = getMoveName(board, move);
    newBoard[move.to.y][move.to.x] = { ...sourcePiece };
    newBoard[move.from.y][move.from.x] = null;

    const nextNoCaptureSteps = targetPiece ? 0 : noCaptureSteps + 1;
    const nextTurn = sourcePiece.color === Color.RED ? Color.BLACK : Color.RED;
    const nextFen = boardToFen(newBoard, nextTurn);
    const nextFenHistory = [...fenHistory, nextFen];
    const nextMoveHistory = [...moveHistory, { notation, color: sourcePiece.color }];

    setBoard(newBoard);
    setSelectedPos(null);
    setValidMoves([]);
    setLastMove(move);
    setTimeLeft(TURN_TIME_LIMIT);
    setNoCaptureSteps(nextNoCaptureSteps);
    setFenHistory(nextFenHistory);
    setMoveHistory(nextMoveHistory);

    if (targetPiece) {
      soundManager.playCapture();
      triggerHaptic('medium');
      if (targetPiece.color === Color.BLACK) {
        setRedCaptured(prev => [...prev, targetPiece.type]);
      } else {
        setBlackCaptured(prev => [...prev, targetPiece.type]);
      }
    } else {
      soundManager.playMove();
      triggerHaptic('light');
    }

    // Opening book recognition (first 12 half-moves)
    if (nextMoveHistory.length <= 12) {
      const suggestions = getBookSuggestions(newBoard, nextTurn);
      if (suggestions && suggestions.length > 0) {
        setCurrentOpening(suggestions[0].name);
      }
    }

    const enemyInCheck = isKingInDanger(newBoard, nextTurn);
    const enemyHasMoves = hasLegalMoves(newBoard, nextTurn);

    let outcomeWinner: Color | 'Draw' | null = null;
    let outcomeReason = '';

    if (targetPiece && targetPiece.type === PieceType.GENERAL) {
      outcomeWinner = sourcePiece.color;
      outcomeReason = "帅帐斩首！";
    } else if (!enemyHasMoves) {
      outcomeWinner = sourcePiece.color;
      if (enemyInCheck) {
        soundManager.playCheck();
        outcomeReason = "将死绝杀！";
      } else {
        outcomeReason = "困毙判负（无子可动）";
      }
    } else {
      // Threefold repetition check
      const repeatCount = nextFenHistory.filter(f => f === nextFen).length;
      if (repeatCount >= 3) {
        outcomeWinner = 'Draw';
        outcomeReason = "三次重复局面，按例判和";
      } else if (nextNoCaptureSteps >= 120) {
        outcomeWinner = 'Draw';
        outcomeReason = "60回合无吃子，自动判和";
      }
    }

    // Sync PvP move to backend if in an online room
    if (mode === 'pvp' && invitedGameId) {
      fetch('/api/make_move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_id: invitedGameId,
          board_fen: nextFen,
          turn: nextTurn,
          last_move: move,
          move_history: nextMoveHistory,
          winner: outcomeWinner,
          result_reason: outcomeReason
        })
      }).catch(() => {});
    }

    if (outcomeWinner) {
      handleGameEnd(outcomeWinner, outcomeReason);
      return;
    }

    if (enemyInCheck) {
      soundManager.playCheck();
      setStatusMessage("将军！");
      setTimeout(() => setStatusMessage(""), 2200);
    }

    setTurn(nextTurn);
  }, [board, lastMove, redCaptured, blackCaptured, noCaptureSteps, currentOpening, fenHistory, moveHistory, mode, invitedGameId, triggerHaptic, handleGameEnd]);

  // Undo (悔棋)
  const handleUndo = () => {
    if (mode !== 'pve' || turn !== playerColor || winner || isAiThinking) return;
    if (snapshots.length < 2) {
      showToast("步数不足，尚无法悔棋", 'info');
      return;
    }

    const targetSnapshot = snapshots[snapshots.length - 2];
    setBoard(targetSnapshot.board);
    setLastMove(targetSnapshot.lastMove);
    setRedCaptured(targetSnapshot.redCaptured);
    setBlackCaptured(targetSnapshot.blackCaptured);
    setNoCaptureSteps(targetSnapshot.noCaptureSteps);
    setCurrentOpening(targetSnapshot.currentOpening);
    setFenHistory(targetSnapshot.fenHistory);

    setSnapshots(prev => prev.slice(0, prev.length - 2));
    setMoveHistory(prev => prev.slice(0, prev.length - 2));
    setTurn(playerColor);
    setSelectedPos(null);
    setValidMoves([]);
    setTimeLeft(TURN_TIME_LIMIT);
    triggerHaptic('light');
    showToast("已回退至上一回合", 'info');
  };

  // Surrender
  const handleSurrender = () => {
    if (winner) return;
    setConfirmState({
      title: '确认投降认输？',
      message: '投降后本局将立即结算胜负并记录战绩。',
      danger: true,
      confirmLabel: '确认认输',
      onConfirm: () => {
        setConfirmState(null);
        const losingColor = mode === 'pve' ? playerColor : turn;
        const winningColor = losingColor === Color.RED ? Color.BLACK : Color.RED;
        const reason = `${losingColor === Color.RED ? '红方' : '黑方'}投降认输`;
        if (mode === 'pvp' && invitedGameId) {
          fetch('/api/make_move', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              game_id: invitedGameId,
              winner: winningColor,
              result_reason: reason
            })
          }).catch(() => {});
        }
        handleGameEnd(winningColor, reason);
      }
    });
  };

  // Offer Draw
  const handleDraw = () => {
    if (winner) return;
    if (mode === 'pve') {
      if (noCaptureSteps >= 30 || moveHistory.length >= 30) {
        setConfirmState({
          title: '确认提议和棋？',
          message: '当前双方战局胶着，AI 同意握手言和，本局判和。',
          confirmLabel: '握手言和',
          onConfirm: () => {
            setConfirmState(null);
            handleGameEnd('Draw', "双方棋逢对手，握手言和");
          }
        });
      } else {
        showToast("AI 战意正浓，对局需满 15 回合（30步）方可议和", 'info');
      }
    } else {
      setConfirmState({
        title: '双方握手言和？',
        message: '确认后本局将以和棋结束。',
        confirmLabel: '确认和棋',
        onConfirm: () => {
          setConfirmState(null);
          if (invitedGameId) {
            fetch('/api/make_move', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                game_id: invitedGameId,
                winner: 'Draw',
                result_reason: "双方达成共识，握手言和"
              })
            }).catch(() => {});
          }
          handleGameEnd('Draw', "双方达成共识，握手言和");
        }
      });
    }
  };

  // Trigger Advisor (军师锦囊)
  const handleRequestAdvisor = () => {
    const activeHumanColor = mode === 'pve' ? playerColor : turn;
    if ((mode === 'pve' && turn !== playerColor) || winner) return;
    setIsCalculatingAdvisor(true);
    setIsAdvisorOpen(true);
    setTimeout(async () => {
      try {
        const suggestions = await getTopMovesAsync(board, activeHumanColor, 3);
        setAdvisorMoves(suggestions);
      } finally {
        setIsCalculatingAdvisor(false);
      }
    }, 50);
  };

  const handleApplyAdvisorMove = (m: Move) => {
    setIsAdvisorOpen(false);
    executeMove(m);
  };

  // AI Turn Execution (works whether AI plays BLACK or RED)
  useEffect(() => {
    const aiColor = playerColor === Color.RED ? Color.BLACK : Color.RED;
    if (mode === 'pve' && turn === aiColor && !winner && !isInitializing) {
      let cancelled = false;
      const makeAiMove = async () => {
        setIsAiThinking(true);
        await new Promise(resolve => setTimeout(resolve, 220));
        if (cancelled) return;

        try {
          const aiResult = await getAiMove(board, aiColor, aiDifficulty, useCloudAi, fenHistory);
          if (cancelled) return;

          if (aiResult && aiResult.cloudError && useCloudAi) {
            showToast(`云端推理降级本地引擎：${aiResult.cloudError}`, 'warning');
          }

          if (aiResult && aiResult.move) {
            executeMove(aiResult.move);
            if (aiResult.reasoning && aiResult.reasoning !== "弈算引擎推演") {
              setStatusMessage(`Gemini: ${aiResult.reasoning}`);
              setTimeout(() => setStatusMessage(""), 4200);
            }
          } else {
            handleGameEnd(playerColor, "AI 困毙认输");
          }
        } catch (e) {
          console.error("AI turn error:", e);
        } finally {
          if (!cancelled) setIsAiThinking(false);
        }
      };
      makeAiMove();
      return () => { cancelled = true; };
    }
  }, [turn, winner, board, executeMove, mode, isInitializing, aiDifficulty, useCloudAi, playerColor, fenHistory, handleGameEnd, showToast]);

  // Restart match (optionally switching Red/Black side)
  const handleRestart = (nextPlayerColor: Color = playerColor) => {
    gameEndedRef.current = false;
    const freshBoard = INITIAL_BOARD.map(r => r.map(p => (p ? { ...p } : null)));
    setPlayerColor(nextPlayerColor);
    setIsFlipped(nextPlayerColor === Color.BLACK);
    setBoard(freshBoard);
    setTurn(Color.RED);
    setSelectedPos(null);
    setValidMoves([]);
    setWinner(null);
    setResultMessage('');
    setPointsEarned(0);
    setLastMove(null);
    setSnapshots([]);
    setMoveHistory([]);
    setRedCaptured([]);
    setBlackCaptured([]);
    setCurrentOpening('');
    setStatusMessage('');
    setNoCaptureSteps(0);
    setFenHistory([boardToFen(freshBoard, Color.RED)]);
    setTimeLeft(TURN_TIME_LIMIT);
  };

  const handleCopyTranscript = () => {
    if (moveHistory.length === 0) return;
    const lines: string[] = [];
    for (let i = 0; i < moveHistory.length; i += 2) {
      const round = Math.floor(i / 2) + 1;
      const redMove = moveHistory[i]?.notation || '';
      const blackMove = moveHistory[i + 1]?.notation || '';
      lines.push(`${round}. ${redMove}${blackMove ? '  ' + blackMove : ''}`);
    }
    navigator.clipboard.writeText(lines.join('\n')).then(() => {
      setCopiedTranscript(true);
      showToast("棋谱已复制到剪贴板", 'success');
      setTimeout(() => setCopiedTranscript(false), 2000);
    }).catch(() => {});
  };

  // Material evaluation
  const redMaterial = evaluateMaterial(board, Color.RED);
  const blackMaterial = evaluateMaterial(board, Color.BLACK);
  const redBarPct = Math.min(85, Math.max(15, Math.round((redMaterial / Math.max(1, redMaterial + blackMaterial)) * 100)));

  const aiColor = playerColor === Color.RED ? Color.BLACK : Color.RED;
  const isHumanWinner = mode === 'pve' ? winner === playerColor : winner === Color.RED;

  // Pair moves for tabular round display
  const movePairs: { round: number; red?: string; black?: string }[] = [];
  for (let i = 0; i < moveHistory.length; i += 2) {
    movePairs.push({
      round: Math.floor(i / 2) + 1,
      red: moveHistory[i]?.notation,
      black: moveHistory[i + 1]?.notation
    });
  }

  const interactiveColor: Color | 'both' | 'none' =
    winner || isInitializing
      ? 'none'
      : mode === 'pve'
        ? playerColor
        : invitedGameId
          ? (pvpRoomStatus === 'waiting' ? 'none' : pvpAssignedColor)
          : 'both';

  if (isInitializing) {
    return (
      <div className="min-h-screen w-full flex flex-col items-center justify-center serene-bg text-[#2B231C]">
        <div className="w-10 h-10 border-[3px] border-[#B93829] border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-sm font-bold font-serif tracking-wider">{statusMessage || "正在进入棋局..."}</p>
      </div>
    );
  }

  const difficultyLabel =
    aiDifficulty === 'beginner' ? '新手' :
    aiDifficulty === 'intermediate' ? '高手' :
    aiDifficulty === 'master' ? '大师' : '特级大师';

  // Player Info Card Renderer
  const renderPlayerCard = (cardColor: Color) => {
    const isRedCard = cardColor === Color.RED;
    const isTurn = turn === cardColor && !winner;
    const isAiSide = mode === 'pve' && cardColor === aiColor;
    const capturedList = isRedCard ? redCaptured : blackCaptured;
    const materialScore = isRedCard ? redMaterial : blackMaterial;

    const playerName = isAiSide
      ? `${difficultyLabel} AI`
      : mode === 'pve'
        ? (user?.username || '玩家')
        : invitedGameId
          ? (pvpAssignedColor === cardColor ? (user?.username || '我方') : '在线棋友')
          : (isRedCard ? '红方棋士' : '黑方棋士');

    return (
      <div className={`flex flex-col justify-between p-3 rounded-xl border transition-colors duration-150 ${
        isTurn
          ? (isRedCard
              ? 'bg-[#FFF9F2] text-[#2B231C] border-[#B93829] shadow-sm'
              : 'bg-[#1E2125] text-[#FAF6F0] border-stone-600 shadow-sm')
          : 'bg-white/90 text-[#2B231C] border-[#D8CEBF]'
      }`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-serif font-black text-xs shrink-0 border ${
              isRedCard
                ? 'bg-gradient-to-br from-[#B93829] to-[#8E2417] text-amber-100 border-amber-300/80'
                : 'bg-gradient-to-br from-stone-800 to-stone-950 text-white border-stone-600'
            }`}>
              {isRedCard ? '帅' : '将'}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-xs truncate">{playerName}</div>
              <div className={`text-[11px] font-mono tabular-nums ${isTurn && !isRedCard ? 'text-stone-300' : 'text-[#6B5848]'}`}>
                {isRedCard ? '红先' : '黑后'} · 战力 {materialScore}
              </div>
            </div>
          </div>

          {isTurn && (
            <div className="text-right shrink-0">
              {isAiSide && isAiThinking ? (
                <span className={`text-[11px] font-bold font-serif ${isRedCard ? 'text-[#B93829]' : 'text-amber-300'}`}>
                  推演中...
                </span>
              ) : (
                <span className={`text-xs font-mono tabular-nums font-bold px-2 py-0.5 rounded-md ${
                  timeLeft < 15
                    ? 'bg-red-600 text-white'
                    : (isRedCard ? 'bg-amber-100 text-amber-900' : 'bg-white/15 text-amber-200')
                }`}>
                  {timeLeft}s
                </span>
              )}
            </div>
          )}
        </div>

        {capturedList.length > 0 && (
          <div className={`flex flex-wrap gap-1 mt-2 pt-2 border-t ${isTurn && !isRedCard ? 'border-white/15' : 'border-black/10'}`}>
            {capturedList.map((t, idx) => (
              <span
                key={idx}
                className={`w-4 h-4 rounded-full text-[9px] font-serif font-black flex items-center justify-center ${
                  isRedCard
                    ? 'bg-stone-900 text-white border border-stone-600'
                    : 'bg-[#B93829] text-amber-100 border border-amber-300/40'
                }`}
              >
                {PIECE_CHARS[t][isRedCard ? 1 : 0]}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen w-full flex flex-col items-center serene-bg text-[#2D2721] font-sans pb-8 select-none">
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

      {/* Top Header */}
      <header className="w-full bg-[#1E2125] text-[#FAF6F0] border-b border-amber-400/20 sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-4 py-2.5 flex justify-between items-center gap-4">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 active:scale-95 transition text-xs font-bold text-amber-200 whitespace-nowrap cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>大厅</span>
          </button>

          <div className="flex flex-col items-center min-w-0">
            <div className="flex items-center gap-2 font-bold text-sm tracking-wide font-serif whitespace-nowrap">
              <span>{mode === 'pve' ? '人机弈算' : (invitedGameId ? `联网对弈 · ${invitedGameId.slice(-6)}` : '双人同屏切磋')}</span>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-stone-300 font-mono tabular-nums truncate">
              {currentOpening ? (
                <>
                  <Compass className="w-3 h-3 text-amber-300 shrink-0" />
                  <span className="text-amber-300 font-sans truncate">{currentOpening}</span>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span>{moveHistory.length > 0 ? `第 ${Math.ceil(moveHistory.length / 2)} 回合` : '序盘对决'}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleSound}
              className="p-2 bg-white/10 hover:bg-white/20 rounded-lg transition text-amber-200 cursor-pointer"
              aria-label={soundEnabled ? "静音" : "开启音效"}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4 opacity-50" />}
            </button>
            <button
              type="button"
              onClick={() => setIsRulesOpen(true)}
              className="p-2 bg-white/10 hover:bg-white/20 rounded-lg transition text-amber-200 cursor-pointer"
              aria-label="棋规指南"
            >
              <BookOpen className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Arena: Responsive 2-column on desktop, stacked on mobile */}
      <div className="w-full max-w-5xl mx-auto px-3 sm:px-6 pt-3 sm:pt-5 grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start">
        {/* Left/Center Column: Players + Board */}
        <div className="lg:col-span-7 flex flex-col items-center w-full max-w-[500px] mx-auto space-y-2.5">
          {/* Fixed-height Status / Tactical Insight Strip */}
          <div className="w-full min-h-[34px] flex items-center justify-center">
            {statusMessage ? (
              <div className="w-full bg-[#B93829] text-amber-50 text-center py-1.5 px-3 rounded-xl text-xs font-bold shadow-xs flex items-center justify-center gap-1.5">
                <span>{statusMessage}</span>
              </div>
            ) : mode === 'pvp' && invitedGameId && pvpRoomStatus === 'waiting' ? (
              <div className="w-full bg-amber-100 text-amber-900 border border-amber-300/70 text-center py-1.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5">
                <Users className="w-3.5 h-3.5" />
                <span>正在等待好友加入房间 ({invitedGameId})...</span>
              </div>
            ) : (
              <div className="w-full bg-white/75 border border-[#DCD1C0] text-[#5C493A] py-1.5 px-3 rounded-xl text-xs flex items-center justify-between">
                <span>{turn === Color.RED ? '当前红方行棋' : '当前黑方行棋'}</span>
                <span className="font-mono tabular-nums text-[11px]">
                  {(() => {
                    const diff = redMaterial - blackMaterial;
                    if (diff > 0) return `红方子力 +${diff}`;
                    if (diff < 0) return `黑方子力 +${Math.abs(diff)}`;
                    return '双方子力均势';
                  })()}
                </span>
              </div>
            )}
          </div>

          {/* Top Player Card (Flipped aware: top seat is Black normally, Red when flipped) */}
          <div className="w-full grid grid-cols-2 gap-2.5">
            {renderPlayerCard(isFlipped ? Color.RED : Color.BLACK)}
            {renderPlayerCard(isFlipped ? Color.BLACK : Color.RED)}
          </div>

          {/* Main Chessboard */}
          <main className="w-full flex justify-center">
            <Board
              board={board}
              selectedPos={selectedPos}
              validMoves={validMoves}
              onSelect={handleSelect}
              onMove={executeMove}
              turn={turn}
              lastMove={lastMove}
              checkedGeneralPos={checkedGeneralPos}
              isFlipped={isFlipped}
              interactiveColor={interactiveColor}
            />
          </main>
        </div>

        {/* Right Column: Controls, Material Gauge, AI Engine & Live Move History */}
        <aside className="lg:col-span-5 w-full max-w-[500px] mx-auto space-y-3">
          {/* Material Advantage Gauge */}
          <div className="bg-white/90 px-3.5 py-2.5 rounded-xl border border-[#DCD1C0] flex items-center justify-between gap-3 text-xs">
            <span className="font-bold text-[#B93829] whitespace-nowrap font-mono tabular-nums">
              红 {redMaterial}
            </span>
            <div className="flex-1">
              <div className="w-full bg-stone-200 h-2 rounded-full overflow-hidden flex">
                <div
                  className="bg-[#B93829] h-full transition-all duration-300 ease-out"
                  style={{ width: `${redBarPct}%` }}
                />
                <div
                  className="bg-stone-800 h-full transition-all duration-300 ease-out"
                  style={{ width: `${100 - redBarPct}%` }}
                />
              </div>
            </div>
            <span className="font-bold text-stone-900 whitespace-nowrap font-mono tabular-nums">
              黑 {blackMaterial}
            </span>
          </div>

          {/* Action Command Bar */}
          <div className="grid grid-cols-6 gap-1.5">
            <button
              type="button"
              onClick={() => { soundManager.playClick(); handleUndo(); }}
              disabled={mode !== 'pve' || turn !== playerColor || snapshots.length < 2 || !!winner || isAiThinking}
              className="flex flex-col items-center justify-center py-2.5 px-1 bg-white hover:bg-[#FDF9F2] active:scale-95 text-[#3D2E24] border border-[#D5C7B4] rounded-xl transition disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Undo2 className="w-4 h-4 mb-0.5 text-[#B93829]" />
              <span className="text-[11px] font-bold whitespace-nowrap">悔棋</span>
            </button>

            <button
              type="button"
              onClick={() => { soundManager.playClick(); handleRequestAdvisor(); }}
              disabled={(mode === 'pve' && turn !== playerColor) || !!winner || isAiThinking}
              className="flex flex-col items-center justify-center py-2.5 px-1 bg-white hover:bg-[#FDF9F2] active:scale-95 text-[#3D2E24] border border-[#D5C7B4] rounded-xl transition disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Lightbulb className="w-4 h-4 mb-0.5 text-amber-600" />
              <span className="text-[11px] font-bold whitespace-nowrap">军师</span>
            </button>

            <button
              type="button"
              onClick={() => { soundManager.playClick(); setIsFlipped(!isFlipped); }}
              className="flex flex-col items-center justify-center py-2.5 px-1 bg-white hover:bg-[#FDF9F2] active:scale-95 text-[#3D2E24] border border-[#D5C7B4] rounded-xl transition cursor-pointer"
            >
              <RotateCw className="w-4 h-4 mb-0.5 text-[#5C493A]" />
              <span className="text-[11px] font-bold whitespace-nowrap">翻转</span>
            </button>

            <button
              type="button"
              onClick={() => { soundManager.playClick(); setIsHistoryOpen(true); }}
              className="flex flex-col items-center justify-center py-2.5 px-1 bg-white hover:bg-[#FDF9F2] active:scale-95 text-[#3D2E24] border border-[#D5C7B4] rounded-xl transition cursor-pointer"
            >
              <History className="w-4 h-4 mb-0.5 text-[#5C493A]" />
              <span className="text-[11px] font-bold whitespace-nowrap">棋谱</span>
            </button>

            <button
              type="button"
              onClick={() => { soundManager.playClick(); handleDraw(); }}
              disabled={!!winner || isAiThinking}
              className="flex flex-col items-center justify-center py-2.5 px-1 bg-white hover:bg-[#FDF9F2] active:scale-95 text-[#3D2E24] border border-[#D5C7B4] rounded-xl transition disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Handshake className="w-4 h-4 mb-0.5 text-amber-700" />
              <span className="text-[11px] font-bold whitespace-nowrap">求和</span>
            </button>

            <button
              type="button"
              onClick={() => { soundManager.playClick(); handleSurrender(); }}
              disabled={!!winner || isAiThinking}
              className="flex flex-col items-center justify-center py-2.5 px-1 bg-white hover:bg-rose-50 active:scale-95 text-rose-800 border border-rose-200 rounded-xl transition disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Flag className="w-4 h-4 mb-0.5 text-rose-700" />
              <span className="text-[11px] font-bold whitespace-nowrap">认输</span>
            </button>
          </div>

          {/* AI Settings Panel (PVE mode) */}
          {mode === 'pve' && (
            <div className="bg-[#FCFAF6] border border-[#DCD1C0] rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#2B231C]">
                  <Brain className="w-4 h-4 text-[#B93829]" />
                  <span>AI 棋力与推理模式</span>
                </div>
                <button
                  type="button"
                  onClick={() => { soundManager.playClick(); setUseCloudAi(!useCloudAi); }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition border flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                    useCloudAi
                      ? 'bg-amber-700 text-white border-amber-700'
                      : 'bg-white text-[#5C493A] border-[#DCD1C0] hover:bg-stone-50'
                  }`}
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{useCloudAi ? 'Gemini 云端推理' : '本地弈算引擎'}</span>
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1 bg-white p-1 rounded-lg border border-[#DCD1C0]">
                {(['beginner', 'intermediate', 'master', 'grandmaster'] as AIDifficulty[]).map(diff => (
                  <button
                    key={diff}
                    type="button"
                    onClick={() => { soundManager.playClick(); setAiDifficulty(diff); }}
                    className={`py-1.5 rounded-md text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                      aiDifficulty === diff
                        ? 'bg-[#B93829] text-white'
                        : 'text-[#5C493A] hover:bg-stone-100'
                    }`}
                  >
                    {diff === 'beginner' ? '新手' : diff === 'intermediate' ? '高手' : diff === 'master' ? '大师' : '特大'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Paired Move Transcript (Visible inline on Desktop lg+) */}
          <div className="hidden lg:flex flex-col bg-[#FCFAF6] border border-[#DCD1C0] rounded-xl p-3.5 h-[270px]">
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#3D281C]/10">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#2B231C]">
                <History className="w-4 h-4 text-[#B93829]" />
                <span>实时棋谱记录</span>
              </div>
              {moveHistory.length > 0 && (
                <button
                  type="button"
                  onClick={handleCopyTranscript}
                  className="text-[11px] font-bold text-[#5C493A] hover:text-[#B93829] flex items-center gap-1 cursor-pointer"
                >
                  {copiedTranscript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedTranscript ? '已复制' : '复制棋谱'}</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto text-xs space-y-1 pr-1">
              {movePairs.length === 0 ? (
                <div className="h-full flex items-center justify-center text-[#7A6755]">
                  尚未走子，红方先行
                </div>
              ) : (
                movePairs.map(pair => (
                  <div key={pair.round} className="grid grid-cols-12 items-center py-1 px-2 rounded-lg odd:bg-white/80">
                    <span className="col-span-2 font-mono tabular-nums text-[11px] text-[#7A6755]">
                      {pair.round}.
                    </span>
                    <span className="col-span-5 font-serif font-bold text-[#B93829]">
                      {pair.red}
                    </span>
                    <span className="col-span-5 font-serif font-bold text-[#2B231C]">
                      {pair.black || '—'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* Confirm Dialog */}
      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        danger={confirmState?.danger}
        confirmLabel={confirmState?.confirmLabel}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />

      {/* Military Advisor Modal */}
      {isAdvisorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-[#FAF7F0] border border-[#D5C7B4] w-full max-w-md rounded-2xl p-5 relative shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setIsAdvisorOpen(false)}
              aria-label="关闭军师锦囊"
              className="absolute top-4 right-4 p-2 hover:bg-black/5 text-[#5C493A] rounded-full transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center justify-center space-x-2 border-b border-[#3D281C]/15 pb-3 mb-3">
              <Sparkles className="w-5 h-5 text-amber-600" />
              <h2 className="text-lg font-black font-serif text-[#2B231C] tracking-wide">军师锦囊 · 妙手推演</h2>
            </div>

            {isCalculatingAdvisor ? (
              <div className="py-8 text-center text-sm font-bold text-[#5C493A] flex flex-col items-center gap-2.5">
                <div className="w-8 h-8 border-[3px] border-[#B93829] border-t-transparent rounded-full animate-spin" />
                <span className="font-serif">军师正在精算棋局玄机...</span>
              </div>
            ) : advisorMoves.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#5C493A] font-bold">
                当前无可行妙手推荐，请稳健行棋。
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-1">
                {advisorMoves.map((rec, i) => (
                  <div
                    key={i}
                    className="p-3 bg-white border border-[#D5C7B4] hover:border-[#B93829] rounded-xl flex items-center justify-between gap-3 transition"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-serif text-sm font-black text-[#B93829]">{rec.notation}</span>
                        <span className="text-[#7A6755]">·</span>
                        <span className="text-[11px] text-amber-800 font-bold">
                          {i === 0 ? '首选妙招' : `备选招法 ${i + 1}`}
                        </span>
                      </div>
                      <p className="text-xs text-[#5C493A] mt-1 leading-relaxed">{rec.desc}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyAdvisorMove(rec.move)}
                      className="px-3 py-2 bg-[#B93829] hover:bg-[#A0281A] active:scale-95 text-white font-bold text-xs rounded-lg transition whitespace-nowrap cursor-pointer shrink-0"
                    >
                      采用此招
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Move History Modal */}
      {isHistoryOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-[#FAF7F0] border border-[#D5C7B4] w-full max-w-sm rounded-2xl p-5 relative shadow-2xl max-h-[80vh] flex flex-col"
          >
            <button
              type="button"
              onClick={() => setIsHistoryOpen(false)}
              aria-label="关闭棋谱"
              className="absolute top-4 right-4 p-2 hover:bg-black/5 text-[#5C493A] rounded-full transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center justify-center space-x-2 border-b border-[#3D281C]/15 pb-3 mb-3">
              <History className="w-5 h-5 text-[#B93829]" />
              <h2 className="text-lg font-black font-serif text-[#2B231C]">对局棋谱</h2>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1 text-xs">
              {movePairs.length === 0 ? (
                <div className="py-8 text-center text-[#7A6755] font-bold">尚未开始走子</div>
              ) : (
                <div className="bg-white p-2.5 rounded-xl border border-[#DCD1C0] space-y-1">
                  <div className="grid grid-cols-12 text-[11px] font-bold text-[#7A6755] pb-1 border-b border-[#DCD1C0]/60 px-2">
                    <span className="col-span-2">回合</span>
                    <span className="col-span-5 text-[#B93829]">红方</span>
                    <span className="col-span-5 text-[#2B231C]">黑方</span>
                  </div>
                  {movePairs.map(pair => (
                    <div key={pair.round} className="grid grid-cols-12 items-center py-1 px-2 rounded-md odd:bg-[#FAF8F4]">
                      <span className="col-span-2 font-mono tabular-nums text-[11px] text-[#7A6755]">
                        {pair.round}.
                      </span>
                      <span className="col-span-5 font-serif font-bold text-[#B93829]">
                        {pair.red}
                      </span>
                      <span className="col-span-5 font-serif font-bold text-[#2B231C]">
                        {pair.black || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-3 flex gap-2">
              {moveHistory.length > 0 && (
                <button
                  type="button"
                  onClick={handleCopyTranscript}
                  className="flex-1 py-2 bg-white hover:bg-stone-100 text-[#2B231C] border border-[#DCD1C0] font-bold rounded-xl text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedTranscript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedTranscript ? '已复制' : '复制棋谱'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsHistoryOpen(false)}
                className="flex-1 py-2 bg-[#2B231C] text-[#FAF6F0] font-bold rounded-xl text-xs transition cursor-pointer"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rules Modal */}
      <RulesModal isOpen={isRulesOpen} onClose={() => setIsRulesOpen(false)} />

      {/* Game Over Modal */}
      {winner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="bg-[#FAF7F0] border border-[#D5C7B4] w-full max-w-sm rounded-2xl p-6 text-center shadow-2xl relative"
          >
            <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center border border-[#D5C7B4] bg-white">
              {isHumanWinner ? (
                <Trophy className="w-8 h-8 text-amber-600" />
              ) : winner === 'Draw' ? (
                <Handshake className="w-8 h-8 text-[#5C493A]" />
              ) : (
                <Shield className="w-8 h-8 text-stone-700" />
              )}
            </div>

            <h2 className="text-2xl font-black font-serif text-[#2B231C] tracking-wide mb-1">
              {winner === 'Draw'
                ? "势均力敌 · 和棋"
                : mode === 'pve'
                  ? (isHumanWinner ? "旗开得胜！" : "败局已定")
                  : (winner === Color.RED ? "红方胜出！" : "黑方胜出！")}
            </h2>

            <p className="text-xs font-bold text-[#B93829] mb-3 font-serif">
              {resultMessage || "对局已圆满结束"}
            </p>

            {pointsEarned > 0 && (
              <div className="mb-4 text-xs font-bold text-amber-900 flex items-center justify-center gap-1.5">
                <Coins className="w-4 h-4 text-amber-600" />
                <span className="font-mono tabular-nums">本局结算奖励 +{pointsEarned} 积分已入账</span>
              </div>
            )}

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => { soundManager.playClick(); handleRestart(playerColor); }}
                className="w-full py-2.5 bg-[#B93829] hover:bg-[#A0281A] active:scale-[0.99] text-white font-bold rounded-xl shadow-xs transition cursor-pointer"
              >
                重整旗鼓，再战一局
              </button>

              {mode === 'pve' && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    handleRestart(playerColor === Color.RED ? Color.BLACK : Color.RED);
                  }}
                  className="w-full py-2.5 bg-white hover:bg-stone-100 text-[#2B231C] border border-[#D5C7B4] font-bold rounded-xl text-xs transition cursor-pointer"
                >
                  换边再战（改执{playerColor === Color.RED ? '黑后手' : '红先手'}）
                </button>
              )}

              <button
                type="button"
                onClick={() => { soundManager.playClick(); onBack(); }}
                className="w-full py-2.5 bg-white hover:bg-stone-100 text-[#5C493A] border border-[#D5C7B4] font-bold rounded-xl text-xs transition cursor-pointer"
              >
                返回游戏大厅
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
