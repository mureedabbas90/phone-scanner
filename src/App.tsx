import { useCallback, useEffect, useState } from 'react';
import { LaptopDashboard } from './components/LaptopDashboard';
import { MobileCompanion } from './components/MobileCompanion';
import { isLikelyMobileViewport } from './utils/device';

const STORAGE_ROOM_KEY = 'relaydeck_workspace_code';
const STORAGE_THEME_KEY = 'relaydeck_theme';

function readInitialQuery(): { mode: 'laptop' | 'phone'; code: string | null } {
  const params = new URLSearchParams(window.location.search);
  const rawMode = params.get('mode');
  const mode: 'laptop' | 'phone' =
    rawMode === 'phone'
      ? 'phone'
      : rawMode === 'laptop'
        ? 'laptop'
        : isLikelyMobileViewport()
          ? 'phone'
          : 'laptop';
  const code = params.get('code')?.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
  return { mode, code };
}

export default function App() {
  const [query] = useState(readInitialQuery);
  const [mode, setMode] = useState<'laptop' | 'phone'>(query.mode);
  const [roomCode, setRoomCode] = useState<string | null>(() => {
    if (query.code) return query.code;
    try {
      const saved =
        query.mode === 'phone'
          ? localStorage.getItem('relaydeck_phone_room')
          : localStorage.getItem(STORAGE_ROOM_KEY);
      return saved ? saved.toUpperCase() : null;
    } catch {
      return null;
    }
  });
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage failures
    }
  }, [isDark]);

  const createFreshRoom = useCallback(async () => {
    setCreatingRoom(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceName: 'Personal Workspace' }),
      });
      if (!res.ok) throw new Error('Room creation failed');
      const data = (await res.json()) as { roomCode: string };
      setRoomCode(data.roomCode);
      try {
        localStorage.setItem(STORAGE_ROOM_KEY, data.roomCode);
      } catch {
        // Ignore
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('mode');
      url.searchParams.set('code', data.roomCode);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Fallback code generation if network fails momentarily
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      setRoomCode(code);
    } finally {
      setCreatingRoom(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'laptop' && !roomCode && !creatingRoom) {
      createFreshRoom();
    }
  }, [mode, roomCode, creatingRoom, createFreshRoom]);

  const handleSwitchRoom = useCallback((code: string) => {
    const cleaned = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleaned) return;
    setRoomCode(cleaned);
    try {
      localStorage.setItem(STORAGE_ROOM_KEY, cleaned);
    } catch {
      // Ignore
    }
    const url = new URL(window.location.href);
    url.searchParams.set('code', cleaned);
    window.history.replaceState({}, '', url.toString());
  }, []);

  const handleSwitchToPhoneMode = useCallback(() => {
    setMode('phone');
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'phone');
    if (roomCode) url.searchParams.set('code', roomCode);
    window.history.replaceState({}, '', url.toString());
  }, [roomCode]);

  const handleExitToLaptop = useCallback(() => {
    setMode('laptop');
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'laptop');
    window.history.replaceState({}, '', url.toString());
  }, []);

  if (mode === 'phone') {
    return (
      <MobileCompanion
        initialRoomCode={roomCode}
        onExitToLaptop={handleExitToLaptop}
      />
    );
  }

  if (!roomCode) {
    return (
      <div className="min-h-screen bg-[#F6F7F9] dark:bg-[#0B0F17] flex items-center justify-center p-6">
        <div className="text-sm text-slate-600 dark:text-slate-400">
          Setting up your RelayDeck workspace…
        </div>
      </div>
    );
  }

  return (
    <LaptopDashboard
      roomCode={roomCode}
      isDark={isDark}
      onToggleTheme={() => setIsDark((d) => !d)}
      onSwitchRoom={handleSwitchRoom}
      onCreateNewRoom={createFreshRoom}
      onSwitchToPhoneMode={handleSwitchToPhoneMode}
    />
  );
}
