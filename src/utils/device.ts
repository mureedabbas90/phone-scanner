import { ClientRole, DeviceMeta } from '../types/relay';

export function getOrCreateDeviceId(role: ClientRole): string {
  const key = `relaydeck_device_id_${role}`;
  try {
    const existing = localStorage.getItem(key);
    if (existing && existing.length >= 8) return existing;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `${role}-${crypto.randomUUID()}`
        : `${role}-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    localStorage.setItem(key, created);
    return created;
  } catch {
    return `${role}-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  }
}

export function detectOsName(): string {
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Mac OS X/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Unknown OS';
}

export function detectBrowserName(): string {
  const ua = navigator.userAgent || '';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/CriOS|Chrome\//i.test(ua) && !/Edg\//i.test(ua)) return 'Chrome';
  if (/Firefox|FxiOS/i.test(ua)) return 'Firefox';
  if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) return 'Safari';
  return 'Browser';
}

export function detectDefaultDeviceName(role: ClientRole): string {
  const os = detectOsName();
  if (role === 'phone') {
    if (os === 'Android') return 'Android Phone';
    if (os === 'iOS') return 'iPhone';
    return 'Companion Phone';
  }
  if (os === 'macOS') return 'MacBook Console';
  if (os === 'Windows') return 'Windows Laptop';
  if (os === 'Linux') return 'Linux Laptop';
  return 'Laptop Console';
}

interface BatteryManagerLike {
  level: number;
  charging: boolean;
}

interface NavigatorWithExtras extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
  connection?: {
    effectiveType?: string;
    type?: string;
  };
}

export async function collectDeviceMeta(
  overrides: Partial<DeviceMeta> = {},
): Promise<DeviceMeta> {
  const nav = navigator as NavigatorWithExtras;
  let batteryLevel: number | null = null;
  let batteryCharging: boolean | null = null;

  if (typeof nav.getBattery === 'function') {
    try {
      const battery = await nav.getBattery();
      batteryLevel = Math.round(battery.level * 100);
      batteryCharging = Boolean(battery.charging);
    } catch {
      // Browser may block battery API
    }
  }

  const networkType = nav.connection?.effectiveType
    ? nav.connection.effectiveType.toUpperCase()
    : nav.connection?.type || (navigator.onLine ? 'Online' : 'Offline');

  const width = window.screen?.width || window.innerWidth;
  const height = window.screen?.height || window.innerHeight;

  return {
    os: detectOsName(),
    browser: detectBrowserName(),
    batteryLevel,
    batteryCharging,
    networkType,
    screenWidth: width,
    screenHeight: height,
    orientation: window.innerWidth > window.innerHeight ? 'landscape' : 'portrait',
    wakeLockActive: false,
    torchActive: false,
    alarmActive: false,
    streamActive: 'none',
    userAgent: (navigator.userAgent || '').slice(0, 180),
    ...overrides,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function formatClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function isSafeLaunchUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(https?:|tel:|sms:|mailto:|geo:)/i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export function getWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function isLikelyMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}
