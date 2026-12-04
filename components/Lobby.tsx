import React, { useEffect, useState } from 'react';
import { Color, User } from '../types';
import { DEFAULT_TELEGRAM_GROUP_URL, DEFAULT_TELEGRAM_BOT_APP_URL } from '../constants';
import { calculatePlayerLevel } from '../utils/gameLogic';
import { AIDifficulty } from '../utils/engine';
import { getTodayDateString, performLocalSignIn, deductLocalPoints, timestampToDateString } from '../utils/userStorage';
import { soundManager } from '../utils/sound';
import { PaymentModal } from './PaymentModal';
import { PvPSetupModal } from './PvPSetupModal';
import { RulesModal } from './RulesModal';
import { ToastBanner, ToastState } from './FeedbackModal';
import { PveStartConfig } from '../App';
import {
  Bot, Swords, Coins, Sparkles, BookOpen,
  Users, Gift, CheckCircle2, ChevronRight
} from 'lucide-react';

interface Props {
  onStartGame: (mode: 'pve' | 'pvp', invitedId?: string, config?: PveStartConfig) => void;
  user: User | null;
  onRefreshUser: () => void;
  onUpdateUser?: (u: User) => void;
}

const DIFFICULTY_OPTIONS: { id: AIDifficulty; label: string; reward: number }[] = [
  { id: 'beginner', label: '新手', reward: 20 },
  { id: 'intermediate', label: '高手', reward: 30 },
  { id: 'master', label: '大师', reward: 50 },
  { id: 'grandmaster', label: '特大', reward: 80 }
];

export const Lobby: React.FC<Props> = ({ onStartGame, user, onRefreshUser, onUpdateUser }) => {
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [showPvPModal, setShowPvPModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [selectedDifficulty, setSelectedDifficulty] = useState<AIDifficulty>('grandmaster');
  const [selectedSide, setSelectedSide] = useState<Color>(Color.RED);
  const [toast, setToast] = useState<ToastState | null>(null);

  const [config, setConfig] = useState({
    groupUrl: DEFAULT_TELEGRAM_GROUP_URL,
    botAppUrl: DEFAULT_TELEGRAM_BOT_APP_URL
  });

  // @ts-ignore
  const WebApp = window.Telegram?.WebApp;

  const notify = (message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ message, tone });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 3200);
  };

  useEffect(() => {
    fetch('/api/config')
      .then(r => r.json())
      .then(d => {
        if (d) {
          setConfig({
            groupUrl: d.group_url || DEFAULT_TELEGRAM_GROUP_URL,
            botAppUrl: d.bot_app_url || DEFAULT_TELEGRAM_BOT_APP_URL
          });
        }
      })
      .catch(() => {});
  }, []);

  const todayStr = getTodayDateString();
  const isAlreadySignedInToday = user?.lastSigninDate === todayStr;

  const handleSignIn = async () => {
    if (!user || isSigningIn) return;
    if (isAlreadySignedInToday) {
      notify("今日已领取过俸禄，明日再来吧。", 'info');
      return;
    }

    setIsSigningIn(true);
    soundManager.playClick();

    try {
      const res = await fetch('/api/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telegram_id: user.telegram_id })
      });
      const data = await res.json();
      if (data && data.success) {
        soundManager.playCoin();
        if (onUpdateUser) {
          onUpdateUser({
            ...user,
            points: typeof data.points === 'number' ? data.points : user.points + 100,
            lastSigninDate: timestampToDateString(data.last_signin) || todayStr
          });
        }
        notify(data.message || '签到成功！获得 100 积分奖励', 'success');
        onRefreshUser();
        return;
      } else if (data && data.message && data.message.includes('已经签到')) {
        if (onUpdateUser) {
          onUpdateUser({ ...user, lastSigninDate: todayStr });
        }
        notify(data.message, 'info');
        return;
      }
    } catch {
      // Fallback to local sign-in below
    } finally {
      setIsSigningIn(false);
    }

    const result = performLocalSignIn(user);
    if (result.success) {
      soundManager.playCoin();
      notify(result.message, 'success');
      if (onUpdateUser) onUpdateUser(result.user);
      else onRefreshUser();
    } else {
      notify(result.message, 'info');
    }
  };

  const handleStartPve = async () => {
    soundManager.playClick();
    const launchConfig: PveStartConfig = {
      difficulty: selectedDifficulty,
      playerColor: selectedSide
    };

    if (!user) {
      onStartGame('pve', undefined, launchConfig);
      return;
    }

    if (user.points < 10) {
      notify("积分不足（人机对弈需 10 积分），请先领取每日俸禄或充值。", 'warning');
      return;
    }

    try {
      const res = await fetch('/api/deduct_points', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telegram_id: user.telegram_id, amount: 10 })
      });
      if (!res.ok && res.status === 403) {
        notify("账户积分不足，请先签到或充值。", 'warning');
        return;
      }
    } catch {
      // Continue with local deduction when offline
    }

    const updated = deductLocalPoints(user, 10);
    if (onUpdateUser) onUpdateUser(updated);

    onStartGame('pve', undefined, launchConfig);
  };

  const points = user?.points ?? 0;
  const level = calculatePlayerLevel(points);
  const wins = user?.wins ?? 0;
  const losses = user?.losses ?? 0;
  const draws = user?.draws ?? 0;
  const totalMatches = wins + losses + draws;
  const winRate = totalMatches > 0 ? Math.round((wins / totalMatches) * 100) : 0;
  const streak = user?.streak ?? 0;

  const getRankTitle = (lvl: number): string => {
    if (lvl >= 30) return '棋圣九段';
    if (lvl >= 20) return '特级国手';
    if (lvl >= 15) return '棋坛大师';
    if (lvl >= 10) return '六段豪杰';
    if (lvl >= 5) return '业余四段';
    if (lvl >= 2) return '入段棋士';
    return '棋坛新秀';
  };

  const selectedReward = DIFFICULTY_OPTIONS.find(d => d.id === selectedDifficulty)?.reward ?? 50;

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-8 flex flex-col select-none">
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

      {/* Top Bar: Clean 3-Zone Contract */}
      <header className="w-full flex items-center justify-between gap-4 pb-4 mb-6 border-b border-[#3D281C]/15">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#B93829] to-[#8E2417] border border-amber-300/70 flex items-center justify-center text-amber-100 font-serif font-black text-xl shadow-xs shrink-0">
            帥
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-black font-serif text-[#2B231C] tracking-wide truncate">
              楚河汉界
            </h1>
            <p className="text-xs text-[#6B5848] tracking-wide truncate">
              中国象棋 · 智弈乾坤 · 国风弈境
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => { soundManager.playClick(); setShowRulesModal(true); }}
            className="px-3.5 py-2 bg-white hover:bg-[#FDF9F2] text-[#503723] rounded-xl border border-[#D5C7B4] shadow-xs transition flex items-center gap-1.5 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <BookOpen className="w-4 h-4 text-[#B93829]" />
            <span>棋规指南</span>
          </button>
        </div>
      </header>

      {/* Main Content: Single Column on Mobile, Balanced 2-Column on Desktop */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
        {/* Left Column: Player Profile & Combat Stats */}
        <section className="md:col-span-5 bg-[#FCFAF6] border border-[#DCD1C0] rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h2 className="font-black text-lg text-[#2B231C] truncate">
                {user?.username || '执红棋士'}
              </h2>
              <div className="flex items-center gap-1.5 text-xs text-[#6B5848] font-medium">
                <span className="font-bold text-[#B93829]">Lv.{level}</span>
                <span aria-hidden="true">·</span>
                <span>{getRankTitle(level)}</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-[#5C493A] pt-1">
                <Coins className="w-4 h-4 text-amber-600 shrink-0" />
                <span>可用积分</span>
                <span className="text-[#B93829] font-black text-base font-mono tabular-nums">
                  {points.toLocaleString()}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-2 items-end shrink-0">
              <button
                type="button"
                onClick={() => { soundManager.playClick(); setShowPaymentModal(true); }}
                className="px-3.5 py-2 bg-[#B93829] hover:bg-[#9B2B1E] active:scale-[0.98] text-amber-50 font-bold rounded-xl text-xs shadow-xs transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                <span>充值 Stars</span>
              </button>

              <button
                type="button"
                onClick={handleSignIn}
                disabled={isSigningIn || isAlreadySignedInToday}
                className={`px-3 py-2 font-bold rounded-xl text-xs border transition flex items-center gap-1.5 whitespace-nowrap ${
                  isAlreadySignedInToday
                    ? 'bg-stone-100 text-stone-500 border-stone-200 cursor-default'
                    : 'bg-white hover:bg-[#FDF9F2] text-[#5C493A] border-[#D5C7B4] active:scale-[0.98] cursor-pointer'
                }`}
              >
                {isAlreadySignedInToday ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>今日已领俸禄</span>
                  </>
                ) : (
                  <>
                    <Gift className="w-3.5 h-3.5 text-amber-600" />
                    <span>{isSigningIn ? '领取中...' : '每日俸禄 +100'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Combat Stats Strip */}
          <div className="pt-4 border-t border-[#3D281C]/10 grid grid-cols-4 gap-2 text-center">
            <div className="py-2 px-1 bg-white rounded-xl border border-[#E5DDD0]">
              <span className="text-[11px] text-[#7A6755] block mb-0.5">总局数</span>
              <strong className="font-mono tabular-nums font-bold text-sm text-[#2B231C]">{totalMatches}</strong>
            </div>
            <div className="py-2 px-1 bg-white rounded-xl border border-[#E5DDD0]">
              <span className="text-[11px] text-[#7A6755] block mb-0.5">胜率</span>
              <strong className="font-mono tabular-nums font-bold text-sm text-[#B93829]">{winRate}%</strong>
            </div>
            <div className="py-2 px-1 bg-white rounded-xl border border-[#E5DDD0]">
              <span className="text-[11px] text-[#7A6755] block mb-0.5">胜/平/负</span>
              <span className="font-mono tabular-nums text-xs font-bold text-[#2B231C]">
                {wins}/{draws}/{losses}
              </span>
            </div>
            <div className="py-2 px-1 bg-white rounded-xl border border-[#E5DDD0]">
              <span className="text-[11px] text-[#7A6755] block mb-0.5">连胜</span>
              <strong className="font-mono tabular-nums font-bold text-sm text-amber-800">{streak}</strong>
            </div>
          </div>

          {/* Community Link inside left column on desktop */}
          <a
            href={config.groupUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => soundManager.playClick()}
            className="w-full p-3.5 bg-white hover:bg-[#FDF9F2] border border-[#DCD1C0] rounded-xl transition flex items-center justify-between group"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-amber-50 border border-amber-200/80 flex items-center justify-center text-[#B93829] shrink-0">
                <Users className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#2B231C] truncate">加入 Telegram 象棋研习社群</div>
                <div className="text-[11px] text-[#7A6755] truncate">残局探讨 · 棋友切磋 · 排行榜</div>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#B93829] group-hover:translate-x-0.5 transition shrink-0" />
          </a>
        </section>

        {/* Right Column: Primary Game Modes */}
        <section className="md:col-span-7 space-y-4">
          {/* PVE Mode Card (Primary Focal Anchor) */}
          <div className="bg-[#FCFAF6] border border-[#D5C7B4] rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#B93829] to-[#8E2417] border border-amber-300/70 flex items-center justify-center text-amber-100 shadow-xs shrink-0">
                  <Bot className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-black font-serif text-[#2B231C] tracking-wide">
                    人机弈算 · 极智对决
                  </h3>
                  <div className="text-xs text-[#6B5848] mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span>门票 10 积分</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#B93829] font-semibold">胜局奖 {selectedReward} 积分</span>
                    <span aria-hidden="true">·</span>
                    <span>军师锦囊辅助</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Difficulty & Side Selector */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <span className="text-[11px] font-bold text-[#5C493A] block mb-1.5">选择 AI 段位</span>
                <div className="grid grid-cols-4 gap-1 bg-white p-1 rounded-xl border border-[#DCD1C0]">
                  {DIFFICULTY_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => { soundManager.playClick(); setSelectedDifficulty(opt.id); }}
                      className={`py-1.5 px-1 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                        selectedDifficulty === opt.id
                          ? 'bg-[#B93829] text-white'
                          : 'text-[#5C493A] hover:bg-stone-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="text-[11px] font-bold text-[#5C493A] block mb-1.5">选择先后手</span>
                <div className="grid grid-cols-2 gap-1 bg-white p-1 rounded-xl border border-[#DCD1C0]">
                  <button
                    type="button"
                    onClick={() => { soundManager.playClick(); setSelectedSide(Color.RED); }}
                    className={`py-1.5 px-2 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                      selectedSide === Color.RED
                        ? 'bg-[#B93829] text-white'
                        : 'text-[#5C493A] hover:bg-stone-100'
                    }`}
                  >
                    执红先走
                  </button>
                  <button
                    type="button"
                    onClick={() => { soundManager.playClick(); setSelectedSide(Color.BLACK); }}
                    className={`py-1.5 px-2 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                      selectedSide === Color.BLACK
                        ? 'bg-[#1E2125] text-white'
                        : 'text-[#5C493A] hover:bg-stone-100'
                    }`}
                  >
                    执黑后走
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleStartPve}
              className="w-full py-3 px-4 bg-[#B93829] hover:bg-[#9B2B1E] active:scale-[0.99] text-white font-bold rounded-xl shadow-xs transition flex items-center justify-center gap-2 text-sm cursor-pointer"
            >
              <span>开始人机对弈</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* PVP Mode Card */}
          <button
            type="button"
            onClick={() => { soundManager.playClick(); setShowPvPModal(true); }}
            className="w-full p-5 bg-[#FCFAF6] hover:bg-[#F7F1E5] border border-[#D5C7B4] hover:border-[#2B231C]/50 rounded-2xl shadow-xs transition active:scale-[0.99] flex items-center justify-between text-left group cursor-pointer"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#2B231C] to-[#17130F] border border-amber-300/60 flex items-center justify-center text-amber-100 shadow-xs shrink-0">
                <Swords className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <h3 className="text-lg font-black font-serif text-[#2B231C] tracking-wide">
                  擂台论剑 · 好友对弈
                </h3>
                <p className="text-xs text-[#6B5848] mt-0.5 truncate">
                  实时联机同步 · 邀请 Telegram 好友或双人同屏博弈
                </p>
              </div>
            </div>
            <div className="w-9 h-9 rounded-full bg-white border border-[#D5C7B4] flex items-center justify-center text-[#2B231C] group-hover:bg-[#2B231C] group-hover:text-white transition shrink-0">
              <ChevronRight className="w-4 h-4" />
            </div>
          </button>
        </section>
      </div>

      {/* Rules Modal */}
      <RulesModal isOpen={showRulesModal} onClose={() => setShowRulesModal(false)} />

      {/* Payment Stars Modal */}
      <PaymentModal
        isOpen={showPaymentModal}
        onClose={() => setShowPaymentModal(false)}
        user={user}
        onSuccess={onRefreshUser}
        onNotify={(t) => notify(t.message, t.tone)}
      />

      {/* PvP Setup & Invite Modal */}
      <PvPSetupModal
        isOpen={showPvPModal}
        onClose={() => setShowPvPModal(false)}
        user={user}
        botAppUrl={config.botAppUrl}
        onEnterGameRoom={(gameId) => onStartGame('pvp', gameId)}
        onNotify={(t) => notify(t.message, t.tone)}
      />
    </div>
  );
};
