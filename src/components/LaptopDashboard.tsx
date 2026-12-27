import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Camera,
  Check,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  Flashlight,
  FolderOpen,
  Globe,
  HardDrive,
  HelpCircle,
  Images,
  Menu,
  Moon,
  Pencil,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Siren,
  Smartphone,
  Sun,
  Trash2,
  Upload,
  Vibrate,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import { useRelaySocket, CommandAckEvent } from '../hooks/useRelaySocket';
import { PairedDevice, RemoteCommandType, SharedFileItem, WebRTCSignalMessage } from '../types/relay';
import {
  fileToBase64,
  formatBytes,
  formatClockTime,
  formatRelativeTime,
  isSafeLaunchUrl,
} from '../utils/device';
import { OsBridgeView } from './OsBridgeView';
import { PairModal } from './PairModal';
import { PhoneDeviceStage } from './PhoneDeviceStage';
import { PWAInstallButton } from './PWAInstallButton';
import { QrCodeCard } from './QrCodeCard';

type NavTab = 'control' | 'gallery' | 'devices' | 'files' | 'clipboard' | 'activity' | 'bridge';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface LaptopDashboardProps {
  roomCode: string;
  isDark: boolean;
  onToggleTheme: () => void;
  onSwitchRoom: (code: string) => void;
  onCreateNewRoom: () => void;
  onSwitchToPhoneMode: () => void;
}

export function LaptopDashboard({
  roomCode,
  isDark,
  onToggleTheme,
  onSwitchRoom,
  onCreateNewRoom,
  onSwitchToPhoneMode,
}: LaptopDashboardProps) {
  const [activeTab, setActiveTab] = useState<NavTab>('control');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'neutral' | 'success' | 'error' } | null>(null);
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');

  // Unified quick composer & remote inputs
  const [quickText, setQuickText] = useState('');
  const [launchUrl, setLaunchUrl] = useState('');
  const [clipboardInput, setClipboardInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pointerDot, setPointerDot] = useState<{ x: number; y: number } | null>(null);

  // Gallery state
  const [galleryFilter, setGalleryFilter] = useState<'all' | 'photos' | 'videos'>('all');
  const [lightboxItem, setLightboxItem] = useState<SharedFileItem | null>(null);

  // File upload state
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);

  // Activity filter
  const [activitySearch, setActivitySearch] = useState('');
  const [activityStatusFilter, setActivityStatusFilter] = useState<'all' | 'acknowledged' | 'delivered' | 'failed'>('all');

  // WebRTC live video & camera controls state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const [streamStatus, setStreamStatus] = useState<'idle' | 'waiting' | 'connected' | 'error'>('idle');
  const [streamKind, setStreamKind] = useState<'none' | 'camera-rear' | 'camera-front' | 'screen'>('none');
  const [videoMuted, setVideoMuted] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [lastSnapshot, setLastSnapshot] = useState<string | null>(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((text: string, tone: 'neutral' | 'success' | 'error' = 'neutral') => {
    setToast({ text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const cleanupPeerConnection = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.ontrack = null;
      pcRef.current.onicecandidate = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStreamStatus('idle');
    setStreamKind('none');
    setZoomLevel(1);
  }, []);

  const signalSenderRef = useRef<
    (targetDeviceId: string, signalType: WebRTCSignalMessage['signalType'], data: Record<string, unknown>) => void
  >(() => {});

  const handleSignal = useCallback(
    async (signal: WebRTCSignalMessage) => {
      if (signal.signalType === 'stream_ended') {
        cleanupPeerConnection();
        showToast('Phone ended the live stream.');
        return;
      }

      if (signal.signalType === 'offer' && signal.data?.sdp) {
        cleanupPeerConnection();
        const pc = new RTCPeerConnection(RTC_CONFIG);
        pcRef.current = pc;
        setStreamStatus('waiting');

        pc.ontrack = (event) => {
          if (videoRef.current && event.streams[0]) {
            videoRef.current.srcObject = event.streams[0];
            videoRef.current.play().catch(() => {});
            setStreamStatus('connected');
          }
        };

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            signalSenderRef.current(signal.fromDeviceId, 'ice', {
              candidate: event.candidate.toJSON(),
            });
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            setStreamStatus('connected');
          } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
            setStreamStatus('error');
          }
        };

        try {
          await pc.setRemoteDescription(
            new RTCSessionDescription(signal.data as unknown as RTCSessionDescriptionInit),
          );
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          signalSenderRef.current(signal.fromDeviceId, 'answer', {
            type: answer.type,
            sdp: answer.sdp,
          });
        } catch {
          setStreamStatus('error');
          showToast('Could not establish video connection.', 'error');
        }
        return;
      }

      if (signal.signalType === 'ice' && signal.data?.candidate && pcRef.current) {
        try {
          await pcRef.current.addIceCandidate(
            new RTCIceCandidate(signal.data.candidate as RTCIceCandidateInit),
          );
        } catch {
          // Ignore stale ICE candidates
        }
      }
    },
    [cleanupPeerConnection, showToast],
  );

  const handleAck = useCallback(
    (ack: CommandAckEvent) => {
      if (ack.dataUrl) {
        setLastSnapshot(ack.dataUrl);
        showToast(ack.message || 'Photo captured and saved to Gallery.', 'success');
        return;
      }
      if (ack.status === 'failed') {
        showToast(ack.message || 'Command failed on phone.', 'error');
      } else if (ack.message) {
        showToast(ack.message, 'success');
      }
    },
    [showToast],
  );

  const {
    connectionState,
    roomState,
    galleryIndexByDevice,
    latencyMs,
    sendCommand,
    sendSignal,
    pushClipboard,
    deleteClipboard,
    renameDevice,
    removeDevice,
    clearActivity,
  } = useRelaySocket({
    roomCode,
    role: 'laptop',
    onSignal: handleSignal,
    onAck: handleAck,
  });

  signalSenderRef.current = sendSignal;

  useEffect(() => {
    return () => {
      cleanupPeerConnection();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [cleanupPeerConnection]);

  const phones = useMemo(
    () => (roomState?.devices || []).filter((d) => d.role === 'phone'),
    [roomState?.devices],
  );

  const onlinePhones = useMemo(() => phones.filter((p) => p.online), [phones]);

  useEffect(() => {
    if (selectedDeviceId && phones.some((p) => p.deviceId === selectedDeviceId)) {
      return;
    }
    const firstOnline = phones.find((p) => p.online);
    setSelectedDeviceId(firstOnline?.deviceId || phones[0]?.deviceId || null);
  }, [phones, selectedDeviceId]);

  const selectedPhone: PairedDevice | null =
    phones.find((p) => p.deviceId === selectedDeviceId) || null;

  const dispatchToPhone = useCallback(
    (type: RemoteCommandType, payload?: Record<string, unknown>, label?: string) => {
      if (!selectedPhone) {
        setPairModalOpen(true);
        showToast('Pair a phone first to send remote commands.', 'error');
        return;
      }
      if (!selectedPhone.online) {
        showToast(`${selectedPhone.name} is offline. Open RelayDeck on the phone to reconnect.`, 'error');
        return;
      }
      const id = sendCommand(type, selectedPhone.deviceId, payload);
      if (id && label) {
        showToast(label, 'neutral');
      }
    },
    [selectedPhone, sendCommand, showToast],
  );

  const handleFindPhone = useCallback(() => {
    if (!selectedPhone?.online) {
      showToast('Select an online phone first.', 'error');
      return;
    }
    sendCommand('ring', selectedPhone.deviceId, {});
    sendCommand('torch_on', selectedPhone.deviceId, {});
    sendCommand('vibrate', selectedPhone.deviceId, { pattern: [350, 120, 350, 120, 500] });
    showToast(`Finding ${selectedPhone.name}: alarm, light, and vibration active.`, 'success');
  }, [selectedPhone, sendCommand, showToast]);

  const handleStartStream = useCallback(
    (kind: 'camera-rear' | 'camera-front' | 'screen') => {
      if (!selectedPhone?.online) {
        showToast('Connect a phone first to start a live feed.', 'error');
        return;
      }
      setStreamKind(kind);
      setStreamStatus('waiting');
      const cmd: RemoteCommandType =
        kind === 'camera-rear'
          ? 'camera_start_rear'
          : kind === 'camera-front'
            ? 'camera_start_front'
            : 'screen_start';
      dispatchToPhone(cmd, {}, 'Requesting live stream on phone…');
    },
    [selectedPhone, dispatchToPhone, showToast],
  );

  const handleStopStream = useCallback(() => {
    if (selectedPhone?.online) {
      sendCommand(streamKind === 'screen' ? 'screen_stop' : 'camera_stop', selectedPhone.deviceId);
    }
    cleanupPeerConnection();
  }, [selectedPhone, streamKind, sendCommand, cleanupPeerConnection]);

  const handleFlipCamera = useCallback(() => {
    if (!selectedPhone?.online) return;
    const nextKind = streamKind === 'camera-front' ? 'camera-rear' : 'camera-front';
    setStreamKind(nextKind);
    setStreamStatus('waiting');
    dispatchToPhone('camera_flip', {}, 'Flipping camera…');
  }, [selectedPhone, streamKind, dispatchToPhone]);

  const handleZoomChange = useCallback(
    (nextZoom: number) => {
      setZoomLevel(nextZoom);
      if (selectedPhone?.online) {
        sendCommand('camera_zoom', selectedPhone.deviceId, { zoom: nextZoom });
      }
    },
    [selectedPhone, sendCommand],
  );

  const handleCapturePhoto = useCallback(() => {
    if (!selectedPhone?.online) {
      showToast('Select an online phone first.', 'error');
      return;
    }
    dispatchToPhone('snapshot', {}, 'Taking photo & saving to Gallery…');
  }, [selectedPhone, dispatchToPhone, showToast]);

  // Quick keyboard shortcuts when not typing in fields
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== 'control' || !selectedPhone?.online) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'r') {
        e.preventDefault();
        dispatchToPhone(selectedPhone.meta.alarmActive ? 'stop_ring' : 'ring');
      } else if (key === 'f') {
        e.preventDefault();
        dispatchToPhone(selectedPhone.meta.torchActive ? 'torch_off' : 'torch_on');
      } else if (key === 'v') {
        e.preventDefault();
        dispatchToPhone('vibrate', { pattern: [220, 100, 220] }, 'Vibration sent.');
      } else if (key === 's') {
        e.preventDefault();
        handleCapturePhoto();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, selectedPhone, dispatchToPhone, handleCapturePhoto]);

  const handleToggleFullscreen = () => {
    const el = videoContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  };

  const handleQuickAction = (action: 'alert' | 'speak' | 'clipboard', textOverride?: string) => {
    const text = (textOverride ?? quickText).trim();
    if (!text) return;
    if (action === 'clipboard') {
      const ok = pushClipboard(text);
      if (ok) {
        if (!textOverride) setQuickText('');
        showToast('Copied text synced to your phone.', 'success');
      } else {
        showToast('Waiting for connection to sync clipboard.', 'error');
      }
      return;
    }
    if (action === 'speak') {
      dispatchToPhone('speak', { message: text }, 'Speaking on phone…');
      if (!textOverride) setQuickText('');
      return;
    }
    dispatchToPhone('notify', { message: text }, 'Screen alert sent to phone.');
    if (!textOverride) setQuickText('');
  };

  const handleOpenUrl = (rawUrl?: string) => {
    const safe = isSafeLaunchUrl(rawUrl ?? launchUrl);
    if (!safe) {
      showToast('Enter a valid URL, tel:, or sms: link.', 'error');
      return;
    }
    dispatchToPhone('open_url', { url: safe }, 'Link sent to phone.');
    if (rawUrl === undefined) setLaunchUrl('');
  };

  const handlePushClipboard = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = clipboardInput.trim();
    if (!trimmed) return;
    const ok = pushClipboard(trimmed);
    if (ok) {
      setClipboardInput('');
      showToast('Clipboard synced to all connected phones.', 'success');
    } else {
      showToast('Waiting for connection to sync clipboard.', 'error');
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const file = fileList[0];
    if (file.size > 25 * 1024 * 1024) {
      showToast('File size must be 25 MB or smaller.', 'error');
      return;
    }
    setUploading(true);
    try {
      const dataBase64 = await fileToBase64(file);
      const res = await fetch('/api/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomCode,
          senderRole: 'laptop',
          senderName: 'Laptop Console',
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Upload failed.', 'error');
      } else {
        showToast(`Sent ${file.name} to phone.`, 'success');
      }
    } catch {
      showToast('Could not upload file. Check connection.', 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (quickFileInputRef.current) quickFileInputRef.current.value = '';
    }
  };

  const handleDeleteFile = async (fileId: string) => {
    try {
      await fetch(`/api/files/${encodeURIComponent(fileId)}?room=${encodeURIComponent(roomCode)}`, {
        method: 'DELETE',
      });
      if (lightboxItem?.id === fileId) {
        setLightboxItem(null);
      }
    } catch {
      showToast('Failed to delete file.', 'error');
    }
  };

  const handleCopyValue = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      showToast('Copy permission denied by browser.', 'error');
    }
  };

  const handlePointerPadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!selectedPhone?.online) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    setPointerDot({ x, y });
    sendCommand('pointer', selectedPhone.deviceId, { x: Math.round(x), y: Math.round(y), active: true });
  };

  const galleryMedia = useMemo(() => {
    const all = (roomState?.files || []).filter(
      (f) => f.mimeType.startsWith('image/') || f.mimeType.startsWith('video/'),
    );
    if (galleryFilter === 'photos') return all.filter((f) => f.mimeType.startsWith('image/'));
    if (galleryFilter === 'videos') return all.filter((f) => f.mimeType.startsWith('video/'));
    return all;
  }, [roomState?.files, galleryFilter]);

  const selectedFolderItems = useMemo(
    () => (selectedPhone ? galleryIndexByDevice[selectedPhone.deviceId] || [] : []),
    [selectedPhone, galleryIndexByDevice],
  );

  const filteredActivity = useMemo(() => {
    const items = roomState?.activity || [];
    const q = activitySearch.trim().toLowerCase();
    return items.filter((entry) => {
      if (activityStatusFilter !== 'all' && entry.status !== activityStatusFilter) return false;
      if (!q) return true;
      return (
        entry.label.toLowerCase().includes(q) ||
        entry.detail.toLowerCase().includes(q) ||
        (entry.targetDeviceName || '').toLowerCase().includes(q)
      );
    });
  }, [roomState?.activity, activitySearch, activityStatusFilter]);

  const navItems: { id: NavTab; label: string; icon: typeof Smartphone }[] = [
    { id: 'control', label: 'Control center', icon: Bell },
    { id: 'gallery', label: 'Phone gallery', icon: Images },
    { id: 'devices', label: 'Paired phones', icon: Smartphone },
    { id: 'files', label: 'File drop', icon: Upload },
    { id: 'clipboard', label: 'Clipboard', icon: Clipboard },
    { id: 'activity', label: 'Activity log', icon: Activity },
    { id: 'bridge', label: 'Full OS bridge', icon: HardDrive },
  ];

  const tabTitles: Record<NavTab, string> = {
    control: 'Control center',
    gallery: 'Phone gallery',
    devices: 'Paired phones',
    files: 'File drop',
    clipboard: 'Clipboard sync',
    activity: 'Activity log',
    bridge: 'Full OS bridge',
  };

  const saveRename = (deviceId: string) => {
    const trimmed = editingName.trim();
    if (trimmed) renameDevice(deviceId, trimmed);
    setEditingDeviceId(null);
  };

  const SidebarContent = (
    <div className="flex flex-col h-full">
      <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/icon.svg"
            alt="RelayDeck"
            className="w-7 h-7 rounded-lg shrink-0 shadow-xs"
          />
          <span className="font-display text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            RelayDeck
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          aria-label="Close navigation"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveTab(item.id);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-slate-900 text-white dark:bg-blue-600 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
              {item.id === 'devices' && phones.length > 0 && (
                <span
                  className={`ml-auto font-mono text-xs tabular-nums ${
                    active ? 'text-slate-300 dark:text-blue-100' : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {onlinePhones.length}/{phones.length}
                </span>
              )}
              {item.id === 'gallery' && galleryMedia.length > 0 && (
                <span
                  className={`ml-auto font-mono text-xs tabular-nums ${
                    active ? 'text-slate-300 dark:text-blue-100' : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {galleryMedia.length}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
        <button
          type="button"
          onClick={() => setPairModalOpen(true)}
          className="w-full text-left p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700/80 transition-colors"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Workspace code</p>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="font-mono text-sm font-semibold tracking-[0.14em] text-slate-900 dark:text-slate-100 tabular-nums">
              {roomCode}
            </span>
            <QrCode className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
          </div>
        </button>

        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                connectionState === 'connected'
                  ? 'bg-emerald-600'
                  : connectionState === 'reconnecting' || connectionState === 'connecting'
                    ? 'bg-amber-500'
                    : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            <span className="truncate">
              {connectionState === 'connected'
                ? latencyMs
                  ? `Connected · ${latencyMs} ms`
                  : 'Connected'
                : connectionState === 'reconnecting'
                  ? 'Reconnecting'
                  : 'Connecting'}
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            className="w-8 h-8 flex items-center justify-center rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors shrink-0"
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        <PWAInstallButton variant="sidebar" />

        <button
          type="button"
          onClick={onSwitchToPhoneMode}
          className="w-full py-2 px-3 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 text-left transition-colors rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/50"
        >
          Open this screen as a phone companion
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-62 shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 sticky top-0 h-screen">
        {SidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[82vw] bg-white dark:bg-slate-900 h-full border-r border-slate-200 dark:border-slate-800 shadow-xl">
            {SidebarContent}
          </aside>
        </div>
      )}

      {/* Main viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean single-row Top Bar Contract */}
        <header className="h-16 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden w-9 h-9 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0 truncate">
              <span className="text-slate-500 dark:text-slate-400 hidden sm:inline whitespace-nowrap shrink-0">
                RelayDeck
              </span>
              <span className="text-slate-300 dark:text-slate-600 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {tabTitles[activeTab]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {phones.length > 0 && activeTab !== 'bridge' && (
              <select
                value={selectedPhone?.deviceId || ''}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                aria-label="Active target phone"
                className="hidden sm:block max-w-[210px] truncate px-3 py-1.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {phones.map((p) => (
                  <option key={p.deviceId} value={p.deviceId}>
                    {p.name} ({p.online ? 'Online' : 'Offline'})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              aria-label="How to connect and control phone"
              title="How to connect & control"
              className="w-9 h-9 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors shrink-0"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setPairModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              Pair phone
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className="flex-1 p-4 sm:p-8 max-w-[1280px] w-full mx-auto">
          {/* UNIFIED CONTROL CENTER TAB */}
          {activeTab === 'control' && (
            <div className="space-y-6">
              {phones.length === 0 ? (
                <div className="grid xl:grid-cols-12 gap-6 items-start">
                  <div className="xl:col-span-7 space-y-5">
                    <section className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                            Pair your phone to start remote control
                          </h2>
                          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                            Scan the QR code with your phone camera or enter code{' '}
                            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {roomCode}
                            </span>
                            .
                          </p>
                        </div>
                      </div>
                      <QrCodeCard roomCode={roomCode} />
                    </section>

                    <section className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Quick start inside the app
                      </h3>
                      <ol className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
                        <li className="flex items-start gap-3">
                          <span className="w-6 h-6 rounded-md bg-blue-600 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                            1
                          </span>
                          <div>
                            <p className="font-medium text-slate-900 dark:text-slate-100">
                              Open on your phone &amp; tap Install
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              RelayDeck switches automatically to the mobile app view and lets you pin it to your Home Screen.
                            </p>
                          </div>
                        </li>
                        <li className="flex items-start gap-3">
                          <span className="w-6 h-6 rounded-md bg-slate-900 dark:bg-slate-700 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                            2
                          </span>
                          <div>
                            <p className="font-medium text-slate-900 dark:text-slate-100">
                              Tap &ldquo;Enable sound &amp; stay awake&rdquo; once
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Unlocks remote ringing, spoken voice alerts, and keeps the phone connected when idle.
                            </p>
                          </div>
                        </li>
                        <li className="flex items-start gap-3">
                          <span className="w-6 h-6 rounded-md bg-slate-900 dark:bg-slate-700 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                            3
                          </span>
                          <div>
                            <p className="font-medium text-slate-900 dark:text-slate-100">
                              Link Gallery &amp; Standby mode
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Link your phone&apos;s Camera/Pictures folder from the Gallery tab to browse photos anytime from your laptop.
                            </p>
                          </div>
                        </li>
                        <li className="flex items-start gap-3">
                          <span className="w-6 h-6 rounded-md bg-slate-900 dark:bg-slate-700 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                            4
                          </span>
                          <div>
                            <p className="font-medium text-slate-900 dark:text-slate-100">
                              Control live camera, screen &amp; apps on the right
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Once paired, every app icon on the virtual phone screen controls your real phone live.
                            </p>
                          </div>
                        </li>
                      </ol>

                      <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setActiveTab('bridge')}
                          className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors"
                        >
                          Full Android OS control (scrcpy)
                        </button>
                        <button
                          type="button"
                          onClick={onSwitchToPhoneMode}
                          className="px-3.5 py-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded-lg transition-colors"
                        >
                          Preview phone app on this screen
                        </button>
                      </div>
                    </section>
                  </div>

                  <div className="xl:col-span-5">
                    <PhoneDeviceStage
                      selectedPhone={null}
                      videoRef={videoRef}
                      videoContainerRef={videoContainerRef}
                      streamStatus={streamStatus}
                      streamKind={streamKind}
                      videoMuted={videoMuted}
                      zoomLevel={zoomLevel}
                      pointerDot={pointerDot}
                      lastSnapshot={lastSnapshot}
                      onStartStream={handleStartStream}
                      onStopStream={handleStopStream}
                      onFlipCamera={handleFlipCamera}
                      onZoomChange={handleZoomChange}
                      onCapturePhoto={handleCapturePhoto}
                      onToggleMuted={() => setVideoMuted((m) => !m)}
                      onToggleFullscreen={handleToggleFullscreen}
                      onPointerMove={handlePointerPadMove}
                      onClearPointer={() => setPointerDot(null)}
                      onDispatchCommand={dispatchToPhone}
                      onOpenUrl={handleOpenUrl}
                      onSwitchTab={(tab) => setActiveTab(tab)}
                    />
                  </div>
                </div>
              ) : (
                <>
                  {/* Phone Switcher Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {phones.map((phone) => {
                        const active = selectedPhone?.deviceId === phone.deviceId;
                        return (
                          <button
                            key={phone.deviceId}
                            type="button"
                            onClick={() => setSelectedDeviceId(phone.deviceId)}
                            className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-lg text-sm font-medium border transition-colors whitespace-nowrap shrink-0 ${
                              active
                                ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                            }`}
                          >
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                phone.online ? 'bg-emerald-500' : 'bg-slate-400'
                              }`}
                              aria-hidden="true"
                            />
                            <span>{phone.name}</span>
                            {phone.meta.batteryLevel !== null && (
                              <span
                                className={`font-mono text-xs tabular-nums ${
                                  active ? 'text-slate-300 dark:text-blue-100' : 'text-slate-400'
                                }`}
                              >
                                {phone.meta.batteryLevel}%
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {selectedPhone && (
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {selectedPhone.online
                          ? 'Connected'
                          : `Offline · Last seen ${formatRelativeTime(selectedPhone.lastSeen)}`}
                        {' · '}
                        {selectedPhone.meta.os} · {selectedPhone.meta.browser}
                        {selectedPhone.meta.networkType ? ` · ${selectedPhone.meta.networkType}` : ''}
                      </div>
                    )}
                  </div>

                  {/* Unified 2-Column Cockpit */}
                  <div className="grid xl:grid-cols-12 gap-6 items-start">
                    {/* Left Control Deck */}
                    <div className="xl:col-span-7 space-y-5">
                      {/* 1-Click Hardware & Standby Grid */}
                      <section className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            One-click remote actions
                          </h2>
                          <span className="text-xs text-slate-400 dark:text-slate-500 hidden sm:inline">
                            R Ring · F Flash · V Vibrate · S Photo
                          </span>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                          <button
                            type="button"
                            disabled={!selectedPhone?.online}
                            onClick={handleFindPhone}
                            className="p-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white text-left transition-colors space-y-1.5"
                          >
                            <Siren className="w-5 h-5" />
                            <div className="text-sm font-medium">Find phone</div>
                            <div className="text-[11px] opacity-85">Ring + Flash + Buzz</div>
                          </button>

                          <button
                            type="button"
                            disabled={!selectedPhone?.online}
                            onClick={() =>
                              dispatchToPhone(
                                selectedPhone?.meta.alarmActive ? 'stop_ring' : 'ring',
                                {},
                                selectedPhone?.meta.alarmActive ? 'Alarm stopped.' : 'Ringing phone…',
                              )
                            }
                            className={`p-3.5 rounded-xl border text-left transition-colors disabled:opacity-50 space-y-1.5 ${
                              selectedPhone?.meta.alarmActive
                                ? 'bg-red-600 border-red-600 text-white'
                                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-blue-500'
                            }`}
                          >
                            <Bell className="w-5 h-5" />
                            <div className="text-sm font-medium">
                              {selectedPhone?.meta.alarmActive ? 'Stop alarm' : 'Ring alarm'}
                            </div>
                            <div className="text-[11px] opacity-75">Sound + vibrate</div>
                          </button>

                          <button
                            type="button"
                            disabled={!selectedPhone?.online}
                            onClick={() =>
                              dispatchToPhone(
                                selectedPhone?.meta.torchActive ? 'torch_off' : 'torch_on',
                                {},
                                selectedPhone?.meta.torchActive ? 'Flashlight off.' : 'Flashlight on.',
                              )
                            }
                            className={`p-3.5 rounded-xl border text-left transition-colors disabled:opacity-50 space-y-1.5 ${
                              selectedPhone?.meta.torchActive
                                ? 'bg-amber-500 border-amber-500 text-slate-950'
                                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-blue-500'
                            }`}
                          >
                            <Flashlight className="w-5 h-5" />
                            <div className="text-sm font-medium">
                              {selectedPhone?.meta.torchActive ? 'Flashlight on' : 'Flashlight'}
                            </div>
                            <div className="text-[11px] opacity-75">Rear LED or screen</div>
                          </button>

                          <button
                            type="button"
                            disabled={!selectedPhone?.online}
                            onClick={() =>
                              dispatchToPhone('vibrate', { pattern: [240, 90, 240] }, 'Vibration sent.')
                            }
                            className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-blue-500 text-left transition-colors disabled:opacity-50 space-y-1.5"
                          >
                            <Vibrate className="w-5 h-5 text-slate-700 dark:text-slate-300" />
                            <div className="text-sm font-medium">Vibrate</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Haptic pulse</div>
                          </button>

                          <button
                            type="button"
                            disabled={!selectedPhone?.online}
                            onClick={() =>
                              dispatchToPhone(
                                selectedPhone?.meta.alwaysOnStandby ? 'standby_off' : 'standby_on',
                                {},
                                selectedPhone?.meta.alwaysOnStandby
                                  ? 'Waking phone display.'
                                  : 'Phone set to Always-On standby.',
                              )
                            }
                            className={`p-3.5 rounded-xl border text-left transition-colors disabled:opacity-50 space-y-1.5 ${
                              selectedPhone?.meta.alwaysOnStandby
                                ? 'bg-slate-900 dark:bg-blue-600 border-slate-900 dark:border-blue-600 text-white'
                                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-blue-500'
                            }`}
                          >
                            <Moon className="w-5 h-5" />
                            <div className="text-sm font-medium">
                              {selectedPhone?.meta.alwaysOnStandby ? 'Standby active' : 'Always-on mode'}
                            </div>
                            <div className="text-[11px] opacity-75">Keep ready 24/7</div>
                          </button>

                          <button
                            type="button"
                            onClick={() => setActiveTab('gallery')}
                            className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-blue-500 text-left transition-colors space-y-1.5"
                          >
                            <Images className="w-5 h-5 text-slate-700 dark:text-slate-300" />
                            <div className="text-sm font-medium">Open gallery</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {galleryMedia.length} saved · {selectedFolderItems.length} in folder
                            </div>
                          </button>
                        </div>
                      </section>

                      {/* Unified Message / Voice / Clipboard Composer */}
                      <section className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3.5">
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          Send message, voice, or clipboard text
                        </h2>

                        <div className="space-y-2.5">
                          <input
                            type="text"
                            value={quickText}
                            onChange={(e) => setQuickText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && quickText.trim()) {
                                e.preventDefault();
                                handleQuickAction('alert');
                              }
                            }}
                            placeholder="Type anything to alert, speak aloud, or copy to phone…"
                            className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={!selectedPhone?.online || !quickText.trim()}
                              onClick={() => handleQuickAction('alert')}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                            >
                              <Send className="w-3.5 h-3.5" />
                              Show alert
                            </button>
                            <button
                              type="button"
                              disabled={!selectedPhone?.online || !quickText.trim()}
                              onClick={() => handleQuickAction('speak')}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                              Speak aloud
                            </button>
                            <button
                              type="button"
                              disabled={!quickText.trim()}
                              onClick={() => handleQuickAction('clipboard')}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                            >
                              <Clipboard className="w-3.5 h-3.5" />
                              Copy to phone
                            </button>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                          <span className="text-xs text-slate-400 dark:text-slate-500">Quick speak:</span>
                          {['Call me now', 'Check your messages', 'Coming downstairs'].map((phrase) => (
                            <button
                              key={phrase}
                              type="button"
                              disabled={!selectedPhone?.online}
                              onClick={() => handleQuickAction('speak', phrase)}
                              className="px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                            >
                              {phrase}
                            </button>
                          ))}
                        </div>
                      </section>

                      {/* Open Link / App & Quick File Drop */}
                      <section className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            Open link or send file to phone
                          </h2>
                          <div>
                            <input
                              ref={quickFileInputRef}
                              type="file"
                              onChange={(e) => handleUploadFiles(e.target.files)}
                              className="sr-only"
                              id="quick-file-upload"
                            />
                            <label
                              htmlFor="quick-file-upload"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md cursor-pointer transition-colors whitespace-nowrap"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              {uploading ? 'Sending…' : 'Send file'}
                            </label>
                          </div>
                        </div>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleOpenUrl();
                          }}
                          className="flex gap-2"
                        >
                          <input
                            type="text"
                            value={launchUrl}
                            onChange={(e) => setLaunchUrl(e.target.value)}
                            placeholder="https://maps.google.com or tel:+15551234"
                            className="flex-1 min-w-0 px-3.5 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <button
                            type="submit"
                            disabled={!selectedPhone?.online || !launchUrl.trim()}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            <ExternalLink className="w-4 h-4" />
                            Open
                          </button>
                        </form>
                        <div className="flex flex-wrap gap-2">
                          {[
                            { label: 'Google Maps', url: 'https://maps.google.com', icon: Globe },
                            { label: 'YouTube', url: 'https://youtube.com', icon: Video },
                            { label: 'Phone Dialer', url: 'tel:', icon: Phone },
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              disabled={!selectedPhone?.online}
                              onClick={() => handleOpenUrl(preset.url)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                            >
                              <preset.icon className="w-3.5 h-3.5" />
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </section>
                    </div>

                    <div className="xl:col-span-5">
                      <PhoneDeviceStage
                        selectedPhone={selectedPhone}
                        videoRef={videoRef}
                        videoContainerRef={videoContainerRef}
                        streamStatus={streamStatus}
                        streamKind={streamKind}
                        videoMuted={videoMuted}
                        zoomLevel={zoomLevel}
                        pointerDot={pointerDot}
                        lastSnapshot={lastSnapshot}
                        onStartStream={handleStartStream}
                        onStopStream={handleStopStream}
                        onFlipCamera={handleFlipCamera}
                        onZoomChange={handleZoomChange}
                        onCapturePhoto={handleCapturePhoto}
                        onToggleMuted={() => setVideoMuted((m) => !m)}
                        onToggleFullscreen={handleToggleFullscreen}
                        onPointerMove={handlePointerPadMove}
                        onClearPointer={() => {
                          setPointerDot(null);
                          dispatchToPhone('pointer', { active: false });
                        }}
                        onDispatchCommand={dispatchToPhone}
                        onOpenUrl={handleOpenUrl}
                        onSwitchTab={(tab) => setActiveTab(tab)}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* PHONE GALLERY TAB */}
          {activeTab === 'gallery' && (
            <div className="space-y-8">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                    Phone gallery &amp; captures
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Browse synced photos and videos anytime, or pull items live from your phone&apos;s linked gallery folder.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!selectedPhone?.online}
                    onClick={() =>
                      dispatchToPhone('gallery_open_picker', {}, 'Asked phone to pick photos/videos.')
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Request photos from phone
                  </button>
                  <button
                    type="button"
                    disabled={!selectedPhone?.online}
                    onClick={handleCapturePhoto}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Snap remote photo
                  </button>
                </div>
              </div>

              {/* Filter segmented bar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg">
                  {(['all', 'photos', 'videos'] as const).map((filter) => (
                    <button
                      key={filter}
                      type="button"
                      onClick={() => setGalleryFilter(filter)}
                      className={`px-3.5 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 ${
                        galleryFilter === filter
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {filter}
                    </button>
                  ))}
                </div>

                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {galleryMedia.length} saved item{galleryMedia.length === 1 ? '' : 's'}
                </span>
              </div>

              {/* Synced Cloud Gallery Grid */}
              {galleryMedia.length === 0 ? (
                <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-3">
                  <Images className="w-10 h-10 mx-auto text-slate-400" />
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    No photos or videos in Gallery yet
                  </h3>
                  <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    Tap <strong>Snap remote photo</strong> above, record a live camera clip, or open the <strong>Gallery</strong> tab on your phone to sync photos and videos here.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {galleryMedia.map((item) => {
                    const isVideo = item.mimeType.startsWith('video/');
                    return (
                      <div
                        key={item.id}
                        className="group relative rounded-xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                      >
                        <button
                          type="button"
                          onClick={() => setLightboxItem(item)}
                          className="w-full aspect-square bg-slate-100 dark:bg-slate-950 block overflow-hidden text-left"
                        >
                          {isVideo ? (
                            <video
                              src={item.url}
                              muted
                              playsInline
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <img
                              src={item.url}
                              alt={item.filename}
                              className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-150"
                              referrerPolicy="no-referrer"
                            />
                          )}
                        </button>
                        <div className="p-2.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                              {item.filename}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {isVideo ? 'Video' : 'Photo'} · {formatBytes(item.size)}
                            </p>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <a
                              href={`${item.url}&download=1`}
                              className="w-7 h-7 flex items-center justify-center rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                              aria-label={`Download ${item.filename}`}
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => handleDeleteFile(item.id)}
                              className="w-7 h-7 flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                              aria-label={`Delete ${item.filename}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Live Linked Phone Folder Section */}
              <section className="pt-6 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <FolderOpen className="w-5 h-5 text-slate-500 dark:text-slate-400" />
                    <div>
                      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        Live phone folder {selectedPhone?.meta.galleryFolderName ? `(${selectedPhone.meta.galleryFolderName})` : ''}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        When your phone has a Gallery folder linked, browse and import original photos from it anytime.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!selectedPhone?.online}
                    onClick={() =>
                      dispatchToPhone('gallery_list', {}, 'Scanning phone gallery folder…')
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Refresh folder
                  </button>
                </div>

                {selectedFolderItems.length === 0 ? (
                  <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm text-slate-500 dark:text-slate-400">
                    No live folder linked yet. Open the <strong>Gallery</strong> tab on your phone and tap <strong>Link Gallery Folder</strong> to expose your phone&apos;s Camera/Pictures folder directly.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                    {selectedFolderItems.map((item) => (
                      <div
                        key={item.name}
                        className="rounded-xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col"
                      >
                        <div className="aspect-square bg-slate-100 dark:bg-slate-950 flex items-center justify-center overflow-hidden">
                          {item.previewDataUrl ? (
                            <img
                              src={item.previewDataUrl}
                              alt={item.name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Video className="w-6 h-6 text-slate-400" />
                          )}
                        </div>
                        <div className="p-2 space-y-1.5">
                          <p className="text-[11px] font-medium truncate text-slate-800 dark:text-slate-200">
                            {item.name}
                          </p>
                          <button
                            type="button"
                            disabled={!selectedPhone?.online}
                            onClick={() =>
                              dispatchToPhone(
                                'gallery_fetch',
                                { filename: item.name },
                                `Importing ${item.name} from phone…`,
                              )
                            }
                            className="w-full py-1 text-[11px] font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded transition-colors"
                          >
                            Import
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* PAIRED PHONES MANAGEMENT TAB */}
          {activeTab === 'devices' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                    Paired phones
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 tabular-nums">
                    {onlinePhones.length} online · {phones.length} total paired · Code {roomCode}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPairModalOpen(true)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <QrCode className="w-4 h-4" />
                  Show QR code
                </button>
              </div>

              {phones.length === 0 ? (
                <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <QrCodeCard roomCode={roomCode} />
                </div>
              ) : (
                <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {phones.map((phone) => {
                    const isSelected = selectedPhone?.deviceId === phone.deviceId;
                    return (
                      <article
                        key={phone.deviceId}
                        onClick={() => setSelectedDeviceId(phone.deviceId)}
                        className={`p-5 rounded-xl bg-white dark:bg-slate-900 border transition-colors cursor-pointer space-y-4 ${
                          isSelected
                            ? 'border-blue-600 dark:border-blue-500'
                            : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0">
                              <Smartphone className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                              {editingDeviceId === phone.deviceId ? (
                                <div
                                  className="flex items-center gap-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <input
                                    type="text"
                                    value={editingName}
                                    onChange={(e) => setEditingName(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') saveRename(phone.deviceId);
                                      if (e.key === 'Escape') setEditingDeviceId(null);
                                    }}
                                    autoFocus
                                    className="w-36 px-2 py-1 text-sm bg-white dark:bg-slate-950 border border-blue-600 rounded-md focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => saveRename(phone.deviceId)}
                                    className="p-1 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950 rounded"
                                    aria-label="Save name"
                                  >
                                    <Check className="w-4 h-4" />
                                  </button>
                                </div>
                              ) : (
                                <h3 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {phone.name}
                                </h3>
                              )}
                              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                                {phone.meta.os} · {phone.meta.browser}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDeviceId(phone.deviceId);
                                setEditingName(phone.name);
                              }}
                              className="w-8 h-8 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                              aria-label={`Rename ${phone.name}`}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeDevice(phone.deviceId)}
                              className="w-8 h-8 flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                              aria-label={`Remove ${phone.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          <span className="inline-flex items-center gap-1.5 font-medium text-slate-900 dark:text-slate-100">
                            <span
                              className={`w-2 h-2 rounded-full ${phone.online ? 'bg-emerald-600' : 'bg-slate-400'}`}
                              aria-hidden="true"
                            />
                            {phone.online ? 'Online' : 'Offline'}
                          </span>
                          {phone.meta.batteryLevel !== null && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                Battery {phone.meta.batteryLevel}%{phone.meta.batteryCharging ? ' (charging)' : ''}
                              </span>
                            </>
                          )}
                          {phone.meta.networkType && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{phone.meta.networkType}</span>
                            </>
                          )}
                          {!phone.online && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Last seen {formatRelativeTime(phone.lastSeen)}</span>
                            </>
                          )}
                        </div>

                        <div
                          className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={!phone.online}
                            onClick={() => {
                              setSelectedDeviceId(phone.deviceId);
                              setActiveTab('control');
                            }}
                            className="flex-1 py-2 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap"
                          >
                            Open control
                          </button>
                          <button
                            type="button"
                            disabled={!phone.online}
                            onClick={() => sendCommand('ring', phone.deviceId, {})}
                            className="py-2 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                          >
                            Ring
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* FILE DROP TAB */}
          {activeTab === 'files' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                  Instant file drop
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Transfer photos, videos, PDFs, and documents up to 25 MB between this laptop and your paired phones.
                </p>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  handleUploadFiles(e.dataTransfer.files);
                }}
                className={`p-10 rounded-2xl border-2 border-dashed transition-colors text-center space-y-3 ${
                  dragActive
                    ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/20'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              >
                <Upload className="w-8 h-8 mx-auto text-slate-400" />
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {uploading ? 'Uploading file…' : 'Drop a file here to send to your phone'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Images, videos, PDFs, documents · Max 25 MB per file
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  onChange={(e) => handleUploadFiles(e.target.files)}
                  className="sr-only"
                  id="laptop-file-upload"
                />
                <label
                  htmlFor="laptop-file-upload"
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer transition-colors"
                >
                  Choose file
                </label>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {(roomState?.files || []).length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    No files shared in this workspace yet.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {(roomState?.files || []).map((file) => (
                      <div key={file.id} className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                        <div className="flex items-center gap-3 min-w-0">
                          {file.mimeType.startsWith('image/') ? (
                            <img
                              src={file.url}
                              alt={file.filename}
                              className="w-10 h-10 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-xs font-mono text-slate-600 dark:text-slate-300 shrink-0">
                              FILE
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {file.filename}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                              {formatBytes(file.size)} · From {file.senderName} · {formatRelativeTime(file.createdAt)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <a
                            href={`${file.url}&download=1`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </a>
                          <button
                            type="button"
                            onClick={() => handleDeleteFile(file.id)}
                            className="w-8 h-8 flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                            aria-label={`Delete ${file.filename}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* CLIPBOARD TAB */}
          {activeTab === 'clipboard' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                  Shared clipboard
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Send text, codes, notes, or links instantly between your laptop and phone.
                </p>
              </div>

              <form
                onSubmit={handlePushClipboard}
                className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <textarea
                  rows={3}
                  value={clipboardInput}
                  onChange={(e) => setClipboardInput(e.target.value)}
                  placeholder="Paste text to push to your phone…"
                  className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 resize-y"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!clipboardInput.trim()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Send className="w-4 h-4" />
                    Sync to devices
                  </button>
                </div>
              </form>

              <div className="space-y-3">
                {(roomState?.clipboard || []).length === 0 ? (
                  <div className="p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-sm text-slate-500 dark:text-slate-400">
                    No clipboard snippets synced yet.
                  </div>
                ) : (
                  (roomState?.clipboard || []).map((item) => (
                    <div
                      key={item.id}
                      className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="text-sm text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words">
                          {item.text}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {item.senderName} · {formatClockTime(item.createdAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyValue(item.id, item.text)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap"
                        >
                          {copiedId === item.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedId === item.id ? 'Copied' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteClipboard(item.id)}
                          className="w-8 h-8 flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                          aria-label="Delete snippet"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* ACTIVITY LOG TAB */}
          {activeTab === 'activity' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                    Activity log
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Every command, acknowledgment, file share, and clipboard event in this workspace.
                  </p>
                </div>
                {(roomState?.activity || []).length > 0 && (
                  <button
                    type="button"
                    onClick={clearActivity}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Clear history
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="search"
                  value={activitySearch}
                  onChange={(e) => setActivitySearch(e.target.value)}
                  placeholder="Search commands or devices…"
                  className="w-full sm:w-72 px-3.5 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg">
                  {(['all', 'acknowledged', 'delivered', 'failed'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setActivityStatusFilter(status)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 ${
                        activityStatusFilter === status
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {status}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                      <th className="px-4 py-3 whitespace-nowrap">Time</th>
                      <th className="px-4 py-3 whitespace-nowrap">Action</th>
                      <th className="px-4 py-3 whitespace-nowrap">Target</th>
                      <th className="px-4 py-3">Detail</th>
                      <th className="px-4 py-3 whitespace-nowrap text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    {filteredActivity.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                          No matching activity entries.
                        </td>
                      </tr>
                    ) : (
                      filteredActivity.map((entry) => (
                        <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                            {formatClockTime(entry.createdAt)}
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {entry.label}
                          </td>
                          <td className="px-4 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {entry.targetDeviceName || 'Workspace'}
                          </td>
                          <td className="px-4 py-3 text-slate-600 dark:text-slate-400 max-w-xs truncate">
                            {entry.ackMessage || entry.detail || '—'}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap text-xs font-medium capitalize">
                            <span
                              className={
                                entry.status === 'acknowledged'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : entry.status === 'failed'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-slate-600 dark:text-slate-400'
                              }
                            >
                              {entry.status}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* FULL OS BRIDGE TAB */}
          {activeTab === 'bridge' && <OsBridgeView />}
        </main>
      </div>

      {/* Lightbox Media Preview Modal */}
      {lightboxItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxItem(null)}
        >
          <div
            className="w-full max-w-4xl bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium text-white truncate">{lightboxItem.filename}</p>
                <p className="text-xs text-slate-400 tabular-nums">
                  {formatBytes(lightboxItem.size)} · {lightboxItem.senderName} · {formatClockTime(lightboxItem.createdAt)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={`${lightboxItem.url}&download=1`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxItem(null)}
                  className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                  aria-label="Close media preview"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="bg-black flex items-center justify-center max-h-[75vh] p-4">
              {lightboxItem.mimeType.startsWith('video/') ? (
                <video
                  src={lightboxItem.url}
                  controls
                  autoPlay
                  className="max-h-[70vh] w-auto rounded-lg"
                />
              ) : (
                <img
                  src={lightboxItem.url}
                  alt={lightboxItem.filename}
                  className="max-h-[70vh] w-auto object-contain rounded-lg"
                  referrerPolicy="no-referrer"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Pair / Switch Modal */}
      <PairModal
        isOpen={pairModalOpen}
        roomCode={roomCode}
        onClose={() => setPairModalOpen(false)}
        onSwitchRoom={onSwitchRoom}
        onCreateNewRoom={onCreateNewRoom}
      />

      {/* In-App Quick Guide Modal */}
      {guideOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setGuideOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  How to connect &amp; control your phone
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Follow these 4 steps to use RelayDeck from anywhere.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Close guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ol className="space-y-3.5 text-sm text-slate-700 dark:text-slate-300">
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-blue-600 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Scan the QR code or enter <span className="font-mono">{roomCode}</span> on your phone
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Tap Install on your phone browser to pin RelayDeck to your Home Screen like a native app.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-900 dark:bg-slate-700 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Tap &ldquo;Enable sound &amp; stay awake&rdquo; once on the phone
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Grants browser permission so your laptop can ring alarms, speak aloud, and keep the connection alive.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-900 dark:bg-slate-700 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Link your phone Gallery &amp; enable Standby
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    In the phone&apos;s Gallery tab, link your DCIM/Pictures folder or sync photos. Use Standby to dim the screen while keeping it reachable 24/7.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-900 dark:bg-slate-700 text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  4
                </span>
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Control camera, screen, files &amp; links anytime
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    For full system-wide touch control inside other Android apps, open the Full OS bridge tab.
                  </p>
                </div>
              </li>
            </ol>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setGuideOpen(false);
                  setActiveTab('bridge');
                }}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg"
              >
                Open OS bridge
              </button>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl text-sm font-medium shadow-lg border transition-opacity ${
            toast.tone === 'error'
              ? 'bg-red-600 border-red-700 text-white'
              : toast.tone === 'success'
                ? 'bg-slate-900 border-slate-800 text-white dark:bg-blue-600 dark:border-blue-500'
                : 'bg-white border-slate-200 text-slate-900 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-100'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
