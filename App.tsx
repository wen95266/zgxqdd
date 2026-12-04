import React, { useState, useEffect, useCallback } from 'react';
import { Game } from './components/Game';
import { Lobby } from './components/Lobby';
import { Color, User } from './types';
import { AIDifficulty } from './utils/engine';
import { loadLocalUser, saveLocalUser, timestampToDateString } from './utils/userStorage';

type ViewState = 'lobby' | 'pve' | 'pvp';

export interface PveStartConfig {
  difficulty: AIDifficulty;
  playerColor: Color;
}

const App: React.FC = () => {
  const [view, setView] = useState<ViewState>('lobby');
  const [initialGameId, setInitialGameId] = useState<string | null>(null);
  const [pveConfig, setPveConfig] = useState<PveStartConfig>({
    difficulty: 'grandmaster',
    playerColor: Color.RED
  });
  const [user, setUser] = useState<User>(() => loadLocalUser());

  // @ts-ignore
  const WebApp = window.Telegram?.WebApp;

  const fetchUser = useCallback(async () => {
    try {
      WebApp?.ready?.();
      WebApp?.expand?.();

      const tgUser = WebApp?.initDataUnsafe?.user;
      const telegram_id = tgUser?.id?.toString() || "dev_user_123";
      const username = tgUser?.username || tgUser?.first_name || "棋坛行者";

      const localCached = loadLocalUser(telegram_id, username);
      setUser(localCached);

      const res = await fetch(`/api/user?telegram_id=${encodeURIComponent(telegram_id)}&username=${encodeURIComponent(username)}`);
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.points === 'number') {
          const serverSigninDate = timestampToDateString(data.last_signin);
          const merged: User = {
            ...localCached,
            id: data.id || localCached.id,
            telegram_id: data.telegram_id || localCached.telegram_id,
            points: data.points,
            username: data.username || localCached.username,
            wins: typeof data.wins === 'number' ? data.wins : (localCached.wins ?? 0),
            losses: typeof data.losses === 'number' ? data.losses : (localCached.losses ?? 0),
            draws: typeof data.draws === 'number' ? data.draws : (localCached.draws ?? 0),
            streak: typeof data.streak === 'number' ? data.streak : (localCached.streak ?? 0),
            maxStreak: typeof data.max_streak === 'number' ? data.max_streak : (localCached.maxStreak ?? 0),
            lastSigninDate: serverSigninDate || localCached.lastSigninDate || ''
          };
          setUser(merged);
          saveLocalUser(merged);
        }
      }
    } catch {
      // Offline fallback: continue using local storage
    }
  }, [WebApp]);

  const handleUpdateUser = useCallback((updated: User) => {
    setUser(updated);
    saveLocalUser(updated);
  }, []);

  useEffect(() => {
    fetchUser();

    const startParam = WebApp?.initDataUnsafe?.start_param;
    const urlParams = new URLSearchParams(window.location.search);
    const queryParam = urlParams.get('startapp') || urlParams.get('tgWebAppStartParam');
    const targetParam = startParam || queryParam;

    if (targetParam && targetParam.startsWith('game_')) {
      const gameId = targetParam.replace('game_', '');
      setInitialGameId(gameId);
      setView('pvp');
    }
  }, [fetchUser, WebApp]);

  const handleStartGame = (mode: 'pve' | 'pvp', invitedId?: string, config?: PveStartConfig) => {
    if (config) {
      setPveConfig(config);
    }
    setInitialGameId(invitedId || null);
    setView(mode);
  };

  const handleBackToLobby = useCallback(() => {
    setView('lobby');
    setInitialGameId(null);
    fetchUser();
  }, [fetchUser]);

  // Support native Telegram WebApp BackButton
  useEffect(() => {
    if (view === 'pve' || view === 'pvp') {
      try {
        WebApp?.BackButton?.show?.();
        WebApp?.BackButton?.onClick?.(handleBackToLobby);
      } catch (_) {}

      return () => {
        try {
          WebApp?.BackButton?.offClick?.(handleBackToLobby);
          WebApp?.BackButton?.hide?.();
        } catch (_) {}
      };
    } else {
      try {
        WebApp?.BackButton?.hide?.();
      } catch (_) {}
    }
  }, [view, WebApp, handleBackToLobby]);

  return (
    <div className="w-full min-h-screen serene-bg text-[#2D2721] flex flex-col items-center">
      {view === 'lobby' && (
        <Lobby
          onStartGame={handleStartGame}
          user={user}
          onRefreshUser={fetchUser}
          onUpdateUser={handleUpdateUser}
        />
      )}
      {(view === 'pve' || view === 'pvp') && (
        <Game
          mode={view}
          onBack={handleBackToLobby}
          invitedGameId={initialGameId}
          initialDifficulty={pveConfig.difficulty}
          initialPlayerColor={pveConfig.playerColor}
          user={user}
          onUpdateUser={handleUpdateUser}
        />
      )}
    </div>
  );
};

export default App;
