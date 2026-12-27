import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Camera,
  Check,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  Flashlight,
  FolderOpen,
  Home,
  Images,
  MonitorUp,
  Moon,
  RefreshCw,
  Send,
  Sun,
  Upload,
  Video,
  VideoOff,
  Volume2,
  X,
} from 'lucide-react';
import { useRelaySocket } from '../hooks/useRelaySocket';
import { GalleryFolderItem, RemoteCommandMessage, WebRTCSignalMessage } from '../types/relay';
import {
  collectDeviceMeta,
  detectDefaultDeviceName,
  fileToBase64,
  formatBytes,
  formatClockTime,
} from '../utils/device';
import { PWAInstallButton } from './PWAInstallButton';

type PhoneTab = 'home' | 'feed' | 'gallery' | 'clip';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface IncomingAlert {
  id: string;
  message: string;
  createdAt: number;
}

interface IncomingLink {
  id: string;
  url: string;
  createdAt: number;
}

interface DirectoryHandleLike {
  name: string;
  values: () => AsyncIterable<FileSystemHandleLike>;
  getFileHandle: (name: string) => Promise<{ getFile: () => Promise<File> }>;
}

interface FileSystemHandleLike {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
}

interface MobileCompanionProps {
  initialRoomCode: string | null;
  onExitToLaptop: () => void;
}

async function createImageThumbDataUrl(file: File): Promise<string | undefined> {
  if (!file.type.startsWith('image/') || file.size > 12 * 1024 * 1024) return undefined;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 160;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.65));
        } else {
          resolve(undefined);
        }
      } catch {
        resolve(undefined);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

export function MobileCompanion({ initialRoomCode, onExitToLaptop }: MobileCompanionProps) {
  const [pairedCode, setPairedCode] = useState<string | null>(initialRoomCode);
  const [codeDraft, setCodeDraft] = useState(initialRoomCode || '');
  const [deviceName, setDeviceName] = useState<string>(() => {
    try {
      return localStorage.getItem('relaydeck_phone_name') || detectDefaultDeviceName('phone');
    } catch {
      return detectDefaultDeviceName('phone');
    }
  });
  const [activeTab, setActiveTab] = useState<PhoneTab>('home');

  // Hardware & feature state
  const [alarmActive, setAlarmActive] = useState(false);
  const [torchActive, setTorchActive] = useState(false);
  const [screenTorchFallback, setScreenTorchFallback] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [alwaysOnStandby, setAlwaysOnStandby] = useState(false);
  const [standbyClock, setStandbyClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  );
  const [streamKind, setStreamKind] = useState<'none' | 'camera-rear' | 'camera-front' | 'screen'>('none');
  const [cameraZoom, setCameraZoom] = useState(1);
  const [recordingActive, setRecordingActive] = useState(false);
  const [incomingAlerts, setIncomingAlerts] = useState<IncomingAlert[]>([]);
  const [incomingLinks, setIncomingLinks] = useState<IncomingLink[]>([]);
  const [lastSpoken, setLastSpoken] = useState<string | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [clipInput, setClipInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState<string | null>(null);
  const [readyActivated, setReadyActivated] = useState(false);
  const [lastRemoteAction, setLastRemoteAction] = useState<string | null>(null);

  // Gallery Folder linking
  const [folderName, setFolderName] = useState<string | null>(null);
  const [folderItems, setFolderItems] = useState<GalleryFolderItem[]>([]);
  const [pickerHighlighted, setPickerHighlighted] = useState(false);
  const dirHandleRef = useRef<DirectoryHandleLike | null>(null);

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const torchStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const streamTargetRef = useRef<string | null>(null);
  const streamKindRef = useRef<'none' | 'camera-rear' | 'camera-front' | 'screen'>('none');
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pointerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const pairedCodeRef = useRef<string | null>(pairedCode);
  const deviceNameRef = useRef<string>(deviceName);
  pairedCodeRef.current = pairedCode;
  deviceNameRef.current = deviceName;
  streamKindRef.current = streamKind;

  const sendSignalRef = useRef<
    (targetDeviceId: string, signalType: WebRTCSignalMessage['signalType'], data: Record<string, unknown>) => void
  >(() => {});
  const sendAckRef = useRef<
    (id: string, status: 'acknowledged' | 'failed', message?: string, dataUrl?: string) => void
  >(() => {});
  const pushTelemetryRef = useRef<(meta: Record<string, unknown>, name?: string) => void>(() => {});
  const pushGalleryIndexRef = useRef<(items: GalleryFolderItem[]) => void>(() => {});

  const notifyLocal = useCallback((msg: string) => {
    setStatusNotice(msg);
    setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const uploadBlobToWorkspace = useCallback(
    async (blob: Blob, filename: string, mimeType: string) => {
      const code = pairedCodeRef.current;
      if (!code) return false;
      const file = new File([blob], filename, { type: mimeType });
      const dataBase64 = await fileToBase64(file);
      const res = await fetch('/api/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomCode: code,
          senderRole: 'phone',
          senderName: deviceNameRef.current,
          filename,
          mimeType,
          dataBase64,
        }),
      });
      return res.ok;
    },
    [],
  );

  const stopAlarm = useCallback(() => {
    setAlarmActive(false);
    if (alarmIntervalRef.current) {
      clearInterval(alarmIntervalRef.current);
      alarmIntervalRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(0);
    }
    pushTelemetryRef.current({ alarmActive: false });
  }, []);

  const startAlarm = useCallback(() => {
    stopAlarm();
    setAlarmActive(true);
    pushTelemetryRef.current({ alarmActive: true });

    const playBeep = () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.linearRampToValueAtTime(1320, ctx.currentTime + 0.28);
        gain.gain.setValueAtTime(0.25, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.56);
      } catch {
        // Audio autoplay may require prior gesture
      }
      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate([300, 150, 300]);
      }
    };

    playBeep();
    alarmIntervalRef.current = setInterval(playBeep, 900);
  }, [stopAlarm]);

  const stopTorch = useCallback(async () => {
    setTorchActive(false);
    setScreenTorchFallback(false);
    // Also disable torch on active rear camera stream if running
    if (localStreamRef.current) {
      const track = localStreamRef.current.getVideoTracks()[0];
      const capabilities = track?.getCapabilities?.() as { torch?: boolean } | undefined;
      if (capabilities?.torch) {
        await track
          .applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] })
          .catch(() => {});
      }
    }
    if (torchStreamRef.current) {
      torchStreamRef.current.getTracks().forEach((t) => t.stop());
      torchStreamRef.current = null;
    }
    pushTelemetryRef.current({ torchActive: false });
  }, []);

  const startTorch = useCallback(async (): Promise<boolean> => {
    // If rear camera is already streaming, apply torch directly on that track
    if (localStreamRef.current && streamKindRef.current === 'camera-rear') {
      const track = localStreamRef.current.getVideoTracks()[0];
      const capabilities = track?.getCapabilities?.() as { torch?: boolean } | undefined;
      if (capabilities?.torch) {
        try {
          await track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] });
          setTorchActive(true);
          setScreenTorchFallback(false);
          pushTelemetryRef.current({ torchActive: true });
          return true;
        } catch {
          // Fall through
        }
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
      });
      const track = stream.getVideoTracks()[0];
      const capabilities = track.getCapabilities?.() as { torch?: boolean } | undefined;
      if (capabilities?.torch) {
        await track.applyConstraints({
          advanced: [{ torch: true } as MediaTrackConstraintSet],
        });
        torchStreamRef.current = stream;
        setTorchActive(true);
        setScreenTorchFallback(false);
        pushTelemetryRef.current({ torchActive: true });
        return true;
      }
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      // Fall back to bright screen torch
    }
    setTorchActive(true);
    setScreenTorchFallback(true);
    pushTelemetryRef.current({ torchActive: true });
    return false;
  }, []);

  const stopRecording = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecordingActive(false);
    pushTelemetryRef.current({ recordingActive: false });
  }, []);

  const startRecording = useCallback(
    (cmdId?: string) => {
      const stream = localStreamRef.current;
      if (!stream || typeof MediaRecorder === 'undefined') {
        if (cmdId) sendAckRef.current(cmdId, 'failed', 'Start camera or screen feed first to record a clip.');
        return;
      }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        if (cmdId) sendAckRef.current(cmdId, 'acknowledged', 'Recording already active.');
        return;
      }

      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : 'video/mp4';

      try {
        recordedChunksRef.current = [];
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        recorderRef.current = recorder;

        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) {
            recordedChunksRef.current.push(e.data);
          }
        };

        recorder.onstop = async () => {
          setRecordingActive(false);
          pushTelemetryRef.current({ recordingActive: false });
          const blob = new Blob(recordedChunksRef.current, { type: mimeType || 'video/webm' });
          recordedChunksRef.current = [];
          if (blob.size > 0) {
            const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
            const filename = `clip-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
            const ok = await uploadBlobToWorkspace(blob, filename, blob.type || 'video/webm');
            notifyLocal(ok ? 'Video clip saved to Gallery.' : 'Clip too large or failed to save.');
          }
        };

        recorder.start(1000);
        setRecordingActive(true);
        pushTelemetryRef.current({ recordingActive: true });
        if (cmdId) sendAckRef.current(cmdId, 'acknowledged', 'Recording clip on phone…');
      } catch {
        if (cmdId) sendAckRef.current(cmdId, 'failed', 'Could not start video recording on this browser.');
      }
    },
    [notifyLocal, uploadBlobToWorkspace],
  );

  const stopStream = useCallback(
    (notifyRemote = true) => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = null;
      }
      if (notifyRemote && streamTargetRef.current) {
        sendSignalRef.current(streamTargetRef.current, 'stream_ended', {});
      }
      streamTargetRef.current = null;
      setStreamKind('none');
      setCameraZoom(1);
      setRecordingActive(false);
      pushTelemetryRef.current({ streamActive: 'none', cameraZoom: 1, recordingActive: false });
    },
    [],
  );

  const startStream = useCallback(
    async (
      kind: 'camera-rear' | 'camera-front' | 'screen',
      targetDeviceId: string | null,
      cmdId?: string,
    ) => {
      stopStream(false);
      let stream: MediaStream;
      try {
        if (kind === 'screen') {
          if (!navigator.mediaDevices?.getDisplayMedia) {
            throw new Error('Screen sharing is not supported in this mobile browser.');
          }
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
        } else {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: kind === 'camera-rear' ? { ideal: 'environment' } : { ideal: 'user' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: true,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Camera or screen permission denied.';
        if (cmdId) sendAckRef.current(cmdId, 'failed', message);
        notifyLocal(message);
        return;
      }

      localStreamRef.current = stream;
      setStreamKind(kind);
      setCameraZoom(1);
      if (!alwaysOnStandby) {
        setActiveTab('feed');
      }
      pushTelemetryRef.current({ streamActive: kind, cameraZoom: 1 });

      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        previewVideoRef.current.play().catch(() => {});
      }

      stream.getTracks().forEach((track) => {
        track.onended = () => {
          stopStream(true);
        };
      });

      const resolvedTarget = targetDeviceId || streamTargetRef.current;
      if (!resolvedTarget) {
        if (cmdId) sendAckRef.current(cmdId, 'acknowledged', 'Stream active locally.');
        return;
      }

      streamTargetRef.current = resolvedTarget;
      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;

      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendSignalRef.current(resolvedTarget, 'ice', { candidate: event.candidate.toJSON() });
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSignalRef.current(resolvedTarget, 'offer', {
          type: offer.type,
          sdp: offer.sdp,
        });
        if (cmdId) sendAckRef.current(cmdId, 'acknowledged', `Streaming ${kind.replace('-', ' ')}`);
      } catch {
        if (cmdId) sendAckRef.current(cmdId, 'failed', 'Failed to negotiate WebRTC stream.');
        stopStream(false);
      }
    },
    [alwaysOnStandby, notifyLocal, stopStream],
  );

  const applyCameraZoom = useCallback(async (zoomValue: number, cmdId?: string) => {
    const clamped = Math.max(1, Math.min(4, Number(zoomValue) || 1));
    setCameraZoom(clamped);
    pushTelemetryRef.current({ cameraZoom: clamped });
    const stream = localStreamRef.current;
    if (!stream) {
      if (cmdId) sendAckRef.current(cmdId, 'acknowledged', `Digital zoom set to ${clamped.toFixed(1)}x.`);
      return;
    }
    const track = stream.getVideoTracks()[0];
    const caps = track?.getCapabilities?.() as { zoom?: { min: number; max: number } } | undefined;
    if (caps?.zoom) {
      const target = Math.max(caps.zoom.min, Math.min(caps.zoom.max, clamped));
      try {
        await track.applyConstraints({ advanced: [{ zoom: target } as MediaTrackConstraintSet] });
        if (cmdId) sendAckRef.current(cmdId, 'acknowledged', `Camera zoom ${target.toFixed(1)}x.`);
        return;
      } catch {
        // Fallback to digital viewport zoom on laptop
      }
    }
    if (cmdId) sendAckRef.current(cmdId, 'acknowledged', `Viewport zoom ${clamped.toFixed(1)}x.`);
  }, []);

  const toggleWakeLock = useCallback(async (enable: boolean): Promise<boolean> => {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
    };
    if (!enable) {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      setWakeLockActive(false);
      pushTelemetryRef.current({ wakeLockActive: false });
      return true;
    }
    if (!nav.wakeLock) {
      return false;
    }
    try {
      const sentinel = await nav.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
      pushTelemetryRef.current({ wakeLockActive: true });
      sentinel.addEventListener('release', () => {
        setWakeLockActive(false);
        pushTelemetryRef.current({ wakeLockActive: false });
      });
      return true;
    } catch {
      return false;
    }
  }, []);

  const scanLinkedGalleryFolder = useCallback(async (): Promise<GalleryFolderItem[]> => {
    const dir = dirHandleRef.current;
    if (!dir) return [];
    const collected: { item: GalleryFolderItem; file: File }[] = [];
    try {
      for await (const entry of dir.values()) {
        if (entry.kind !== 'file' || !entry.getFile) continue;
        const lower = entry.name.toLowerCase();
        if (!/\.(jpg|jpeg|png|webp|gif|heic|mp4|webm|mov)$/i.test(lower)) continue;
        const file = await entry.getFile();
        collected.push({
          file,
          item: {
            name: entry.name,
            size: file.size,
            mimeType: file.type || (/\.(mp4|webm|mov)$/i.test(lower) ? 'video/mp4' : 'image/jpeg'),
            lastModified: file.lastModified,
          },
        });
        if (collected.length >= 80) break;
      }
    } catch {
      return [];
    }

    collected.sort((a, b) => b.item.lastModified - a.item.lastModified);

    // Create small thumbnails for the newest 24 images
    const items: GalleryFolderItem[] = [];
    for (let i = 0; i < collected.length; i++) {
      const entry = collected[i];
      if (i < 24 && entry.item.mimeType.startsWith('image/')) {
        entry.item.previewDataUrl = await createImageThumbDataUrl(entry.file);
      }
      items.push(entry.item);
    }

    setFolderItems(items);
    pushGalleryIndexRef.current(items);
    return items;
  }, []);

  const handleLinkGalleryFolder = async () => {
    const win = window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: string }) => Promise<DirectoryHandleLike>;
    };
    if (typeof win.showDirectoryPicker !== 'function') {
      notifyLocal('Folder linking is not supported on this browser—use Sync Photos & Videos below.');
      galleryInputRef.current?.click();
      return;
    }
    try {
      const dir = await win.showDirectoryPicker({ mode: 'read' });
      dirHandleRef.current = dir;
      setFolderName(dir.name);
      pushTelemetryRef.current({ galleryFolderLinked: true, galleryFolderName: dir.name });
      const items = await scanLinkedGalleryFolder();
      notifyLocal(`Linked folder "${dir.name}" (${items.length} media items).`);
    } catch {
      // Cancelled by user
    }
  };

  const captureOneOffOrStreamSnapshot = useCallback(
    async (cmdId: string) => {
      // Case 1: Active video stream running
      const video = previewVideoRef.current;
      if (video && video.videoWidth > 0 && localStreamRef.current) {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          canvas.toBlob(
            (blob) => {
              if (blob) {
                uploadBlobToWorkspace(blob, `photo-${Date.now()}.jpg`, 'image/jpeg').catch(() => {});
              }
            },
            'image/jpeg',
            0.85,
          );
          sendAckRef.current(cmdId, 'acknowledged', 'Photo captured & saved to Gallery.', dataUrl);
          return;
        }
      }

      // Case 2: No stream active — open rear camera briefly for 1 instant frame
      try {
        const tempStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        const tempVideo = document.createElement('video');
        tempVideo.srcObject = tempStream;
        tempVideo.playsInline = true;
        tempVideo.muted = true;
        await tempVideo.play();
        await new Promise((r) => setTimeout(r, 350));

        const canvas = document.createElement('canvas');
        canvas.width = tempVideo.videoWidth || 1280;
        canvas.height = tempVideo.videoHeight || 720;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(tempVideo, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          canvas.toBlob(
            (blob) => {
              if (blob) {
                uploadBlobToWorkspace(blob, `photo-${Date.now()}.jpg`, 'image/jpeg').catch(() => {});
              }
            },
            'image/jpeg',
            0.85,
          );
          tempStream.getTracks().forEach((t) => t.stop());
          sendAckRef.current(cmdId, 'acknowledged', 'Photo captured & saved to Gallery.', dataUrl);
          return;
        }
        tempStream.getTracks().forEach((t) => t.stop());
      } catch {
        sendAckRef.current(cmdId, 'failed', 'Camera permission needed on phone to capture photo.');
      }
    },
    [uploadBlobToWorkspace],
  );

  const handleSignal = useCallback(async (signal: WebRTCSignalMessage) => {
    if (!pcRef.current) return;
    if (signal.signalType === 'answer' && signal.data?.sdp) {
      try {
        await pcRef.current.setRemoteDescription(
          new RTCSessionDescription(signal.data as unknown as RTCSessionDescriptionInit),
        );
      } catch {
        // Ignore stale SDP answer
      }
      return;
    }
    if (signal.signalType === 'ice' && signal.data?.candidate) {
      try {
        await pcRef.current.addIceCandidate(
          new RTCIceCandidate(signal.data.candidate as RTCIceCandidateInit),
        );
      } catch {
        // Ignore stale candidate
      }
    }
  }, []);

  const handleCommand = useCallback(
    async (command: RemoteCommandMessage) => {
      if (command.type !== 'pointer') {
        setLastRemoteAction(command.type.replace(/_/g, ' '));
      }
      switch (command.type) {
        case 'ring': {
          startAlarm();
          sendAckRef.current(command.id, 'acknowledged', 'Alarm ringing on phone.');
          break;
        }
        case 'stop_ring': {
          stopAlarm();
          sendAckRef.current(command.id, 'acknowledged', 'Alarm stopped.');
          break;
        }
        case 'vibrate': {
          const pattern = Array.isArray(command.payload?.pattern)
            ? (command.payload.pattern as number[])
            : [200, 100, 200];
          const ok = typeof navigator.vibrate === 'function' ? navigator.vibrate(pattern) : false;
          sendAckRef.current(
            command.id,
            ok ? 'acknowledged' : 'failed',
            ok ? 'Phone vibrated.' : 'Vibration API not supported on this device.',
          );
          break;
        }
        case 'torch_on': {
          const hardware = await startTorch();
          sendAckRef.current(
            command.id,
            'acknowledged',
            hardware ? 'Rear flashlight turned on.' : 'Screen light turned on.',
          );
          break;
        }
        case 'torch_off': {
          await stopTorch();
          sendAckRef.current(command.id, 'acknowledged', 'Flashlight turned off.');
          break;
        }
        case 'wake_lock_on': {
          const ok = await toggleWakeLock(true);
          sendAckRef.current(
            command.id,
            ok ? 'acknowledged' : 'failed',
            ok ? 'Screen wake lock enabled.' : 'Wake lock not supported on this browser.',
          );
          break;
        }
        case 'wake_lock_off': {
          await toggleWakeLock(false);
          sendAckRef.current(command.id, 'acknowledged', 'Screen can sleep now.');
          break;
        }
        case 'standby_on': {
          setAlwaysOnStandby(true);
          await toggleWakeLock(true);
          pushTelemetryRef.current({ alwaysOnStandby: true });
          sendAckRef.current(command.id, 'acknowledged', 'Phone entered Always-On standby mode.');
          break;
        }
        case 'standby_off': {
          setAlwaysOnStandby(false);
          pushTelemetryRef.current({ alwaysOnStandby: false });
          sendAckRef.current(command.id, 'acknowledged', 'Phone exited standby mode.');
          break;
        }
        case 'speak': {
          const text = String(command.payload?.message || '').trim();
          if (!text) break;
          setLastSpoken(text);
          if ('speechSynthesis' in window) {
            try {
              window.speechSynthesis.cancel();
              const utterance = new SpeechSynthesisUtterance(text);
              window.speechSynthesis.speak(utterance);
              sendAckRef.current(command.id, 'acknowledged', 'Spoken on phone.');
            } catch {
              sendAckRef.current(command.id, 'failed', 'Speech playback blocked.');
            }
          } else {
            sendAckRef.current(command.id, 'failed', 'Text-to-speech unavailable.');
          }
          break;
        }
        case 'notify': {
          const message = String(command.payload?.message || '').trim();
          if (!message) break;
          setIncomingAlerts((prev) => [{ id: command.id, message, createdAt: Date.now() }, ...prev]);
          if (typeof navigator.vibrate === 'function') {
            navigator.vibrate([120, 60, 120]);
          }
          sendAckRef.current(command.id, 'acknowledged', 'Alert displayed on phone screen.');
          break;
        }
        case 'open_url': {
          const url = String(command.payload?.url || '').trim();
          if (!url) break;
          setIncomingLinks((prev) => [{ id: command.id, url, createdAt: Date.now() }, ...prev]);
          sendAckRef.current(command.id, 'acknowledged', 'Link delivered to phone.');
          break;
        }
        case 'camera_start_rear': {
          await startStream('camera-rear', command.senderDeviceId, command.id);
          break;
        }
        case 'camera_start_front': {
          await startStream('camera-front', command.senderDeviceId, command.id);
          break;
        }
        case 'camera_flip': {
          const nextKind = streamKindRef.current === 'camera-front' ? 'camera-rear' : 'camera-front';
          await startStream(nextKind, command.senderDeviceId, command.id);
          break;
        }
        case 'camera_zoom': {
          await applyCameraZoom(Number(command.payload?.zoom || 1), command.id);
          break;
        }
        case 'camera_record_start': {
          startRecording(command.id);
          break;
        }
        case 'camera_record_stop': {
          stopRecording();
          sendAckRef.current(command.id, 'acknowledged', 'Recording stopped — saving clip to Gallery.');
          break;
        }
        case 'screen_start': {
          await startStream('screen', command.senderDeviceId, command.id);
          break;
        }
        case 'camera_stop':
        case 'screen_stop': {
          stopStream(false);
          sendAckRef.current(command.id, 'acknowledged', 'Stream stopped.');
          break;
        }
        case 'snapshot': {
          await captureOneOffOrStreamSnapshot(command.id);
          break;
        }
        case 'gallery_list': {
          if (!dirHandleRef.current) {
            setActiveTab('gallery');
            setPickerHighlighted(true);
            sendAckRef.current(
              command.id,
              'failed',
              'No folder linked on phone yet. Tap Link Gallery Folder or Sync Photos on the phone.',
            );
            break;
          }
          const items = await scanLinkedGalleryFolder();
          sendAckRef.current(command.id, 'acknowledged', `Indexed ${items.length} gallery items.`);
          break;
        }
        case 'gallery_fetch': {
          const filename = String(command.payload?.filename || '');
          if (!dirHandleRef.current || !filename) {
            sendAckRef.current(command.id, 'failed', 'Gallery folder not linked on phone.');
            break;
          }
          try {
            const fh = await dirHandleRef.current.getFileHandle(filename);
            const file = await fh.getFile();
            if (file.size > 25 * 1024 * 1024) {
              sendAckRef.current(command.id, 'failed', 'File exceeds 25 MB transfer limit.');
              break;
            }
            const ok = await uploadBlobToWorkspace(file, file.name, file.type || 'image/jpeg');
            sendAckRef.current(
              command.id,
              ok ? 'acknowledged' : 'failed',
              ok ? `Imported ${file.name} to Gallery.` : 'Upload failed.',
            );
          } catch {
            sendAckRef.current(command.id, 'failed', `Could not read ${filename} from folder.`);
          }
          break;
        }
        case 'gallery_open_picker': {
          setAlwaysOnStandby(false);
          setActiveTab('gallery');
          setPickerHighlighted(true);
          notifyLocal('Laptop requested photos/videos from your phone gallery.');
          sendAckRef.current(command.id, 'acknowledged', 'Gallery picker opened on phone.');
          break;
        }
        case 'pointer': {
          if (command.payload?.active === false) {
            setPointer(null);
            break;
          }
          const x = Number(command.payload?.x);
          const y = Number(command.payload?.y);
          if (Number.isFinite(x) && Number.isFinite(y)) {
            setPointer({ x, y });
            if (pointerTimerRef.current) clearTimeout(pointerTimerRef.current);
            pointerTimerRef.current = setTimeout(() => setPointer(null), 4000);
          }
          break;
        }
        default:
          break;
      }
    },
    [
      startAlarm,
      stopAlarm,
      startTorch,
      stopTorch,
      toggleWakeLock,
      startStream,
      applyCameraZoom,
      startRecording,
      stopRecording,
      stopStream,
      captureOneOffOrStreamSnapshot,
      scanLinkedGalleryFolder,
      uploadBlobToWorkspace,
      notifyLocal,
    ],
  );

  const {
    connectionState,
    roomState,
    sendSignal,
    sendAck,
    pushTelemetry,
    pushClipboard,
    pushGalleryIndex,
  } = useRelaySocket({
    roomCode: pairedCode,
    role: 'phone',
    deviceName,
    onCommand: handleCommand,
    onSignal: handleSignal,
    onUnpaired: () => {
      stopStream(false);
      stopAlarm();
      stopTorch();
      setPairedCode(null);
      notifyLocal('This phone was removed from the workspace.');
    },
  });

  sendSignalRef.current = sendSignal;
  sendAckRef.current = sendAck;
  pushTelemetryRef.current = pushTelemetry;
  pushGalleryIndexRef.current = pushGalleryIndex;

  // Update standby clock every 15s when standby mode is active
  useEffect(() => {
    if (!alwaysOnStandby) return;
    const tick = () => {
      setStandbyClock(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    };
    tick();
    const timer = setInterval(tick, 15000);
    return () => clearInterval(timer);
  }, [alwaysOnStandby]);

  // Periodic real battery/network telemetry push
  useEffect(() => {
    if (!pairedCode || connectionState !== 'connected') return;
    const syncMeta = async () => {
      const meta = await collectDeviceMeta({
        wakeLockActive,
        torchActive,
        alarmActive,
        streamActive: streamKind,
        cameraZoom,
        recordingActive,
        alwaysOnStandby,
        galleryFolderLinked: Boolean(dirHandleRef.current),
        galleryFolderName: folderName || undefined,
      });
      pushTelemetry(meta, deviceName);
    };
    syncMeta();
    const timer = setInterval(syncMeta, 30000);
    return () => clearInterval(timer);
  }, [
    pairedCode,
    connectionState,
    wakeLockActive,
    torchActive,
    alarmActive,
    streamKind,
    cameraZoom,
    recordingActive,
    alwaysOnStandby,
    folderName,
    deviceName,
    pushTelemetry,
  ]);

  // Attach active local stream when user switches to Feed tab
  useEffect(() => {
    if (activeTab === 'feed' && previewVideoRef.current && localStreamRef.current) {
      previewVideoRef.current.srcObject = localStreamRef.current;
      previewVideoRef.current.play().catch(() => {});
    }
  }, [activeTab]);

  useEffect(() => {
    return () => {
      stopStream(false);
      stopAlarm();
      stopTorch();
      if (pointerTimerRef.current) clearTimeout(pointerTimerRef.current);
    };
  }, [stopStream, stopAlarm, stopTorch]);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = codeDraft.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) {
      notifyLocal('Enter a valid pairing code.');
      return;
    }
    setPairedCode(cleaned);
    try {
      localStorage.setItem('relaydeck_phone_room', cleaned);
      localStorage.setItem('relaydeck_phone_name', deviceName);
    } catch {
      // Ignore storage errors
    }
  };

  const handleSaveName = () => {
    const trimmed = deviceName.trim();
    if (!trimmed) return;
    try {
      localStorage.setItem('relaydeck_phone_name', trimmed);
    } catch {
      // Ignore
    }
    pushTelemetry({}, trimmed);
    notifyLocal('Device name updated.');
  };

  const handleBatchGalleryUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !pairedCode) return;
    setUploading(true);
    setPickerHighlighted(false);
    const list = Array.from(files);
    let sent = 0;

    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      setUploadProgressText(`Syncing ${i + 1} of ${list.length}…`);
      if (file.size > 25 * 1024 * 1024) {
        continue;
      }
      try {
        const ok = await uploadBlobToWorkspace(
          file,
          file.name,
          file.type || 'application/octet-stream',
        );
        if (ok) sent += 1;
      } catch {
        // Continue with remaining files
      }
    }

    setUploading(false);
    setUploadProgressText(null);
    if (galleryInputRef.current) galleryInputRef.current.value = '';
    notifyLocal(
      sent > 0
        ? `Synced ${sent} item${sent === 1 ? '' : 's'} to laptop Gallery.`
        : 'Files could not be uploaded (25 MB max per item).',
    );
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      notifyLocal('Copy blocked by browser.');
    }
  };

  const activateAllRemoteControls = async () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        await ctx.resume().catch(() => {});
        await ctx.close().catch(() => {});
      }
    } catch {
      // Ignore
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    await toggleWakeLock(true);
    setReadyActivated(true);
    notifyLocal('Phone is ready for remote commands from your laptop.');
  };

  const galleryMedia = useMemo(
    () =>
      (roomState?.files || []).filter(
        (f) => f.mimeType.startsWith('image/') || f.mimeType.startsWith('video/'),
      ),
    [roomState?.files],
  );

  // Pairing Entry Screen
  if (!pairedCode) {
    return (
      <div className="min-h-screen bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex flex-col justify-center p-6">
        <div className="w-full max-w-md mx-auto space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <img
                src="/icon.svg"
                alt="RelayDeck"
                className="w-8 h-8 rounded-xl shadow-sm"
              />
              <span className="font-display text-xl font-semibold tracking-tight">RelayDeck</span>
            </div>
            <button
              type="button"
              onClick={onExitToLaptop}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
            >
              <ArrowLeft className="w-4 h-4" />
              Laptop view
            </button>
          </div>

          <PWAInstallButton variant="mobile-banner" />

          <form
            onSubmit={handleJoinSubmit}
            className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5 shadow-sm"
          >
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold tracking-tight">Connect this phone</h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Enter the 6-character pairing code shown on your laptop dashboard.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="phone-name-input" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Phone name
                </label>
                <input
                  id="phone-name-input"
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  className="w-full h-12 px-4 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label htmlFor="phone-code-input" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Pairing code
                </label>
                <input
                  id="phone-code-input"
                  type="text"
                  value={codeDraft}
                  onChange={(e) => setCodeDraft(e.target.value.toUpperCase())}
                  placeholder="K7M4P2"
                  maxLength={10}
                  className="w-full h-12 px-4 font-mono text-lg tracking-[0.2em] uppercase bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full h-12 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm transition-colors"
            >
              Pair with laptop
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 pb-20">
      <header className="sticky top-0 z-30 h-13 px-4 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/icon.svg"
            alt="RelayDeck"
            className="w-6 h-6 rounded-md shrink-0"
          />
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              connectionState === 'connected' ? 'bg-emerald-600' : 'bg-amber-500'
            }`}
            aria-hidden="true"
          />
          <span className="font-semibold text-sm truncate">{deviceName}</span>
        </div>
        <button
          type="button"
          onClick={onExitToLaptop}
          className="text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap shrink-0"
        >
          Laptop view
        </button>
      </header>

      <main className="max-w-lg mx-auto p-4 space-y-4">
        {activeTab === 'home' && (
          <>
            <PWAInstallButton variant="mobile-banner" />

            {!readyActivated ? (
              <button
                type="button"
                onClick={activateAllRemoteControls}
                className="w-full p-4 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-left space-y-1 active:scale-[0.99] transition-transform shadow-sm"
              >
                <div className="text-sm font-semibold">Tap once to enable sound & stay awake</div>
                <div className="text-xs text-blue-100">
                  Allows your laptop to ring, speak aloud, and access camera/gallery anytime.
                </div>
              </button>
            ) : (
              <div className="px-4 py-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                  <Check className="w-4 h-4 shrink-0" />
                  <span>
                    Ready for laptop control{lastRemoteAction ? ` · Last: ${lastRemoteAction}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    setAlwaysOnStandby(true);
                    await toggleWakeLock(true);
                    pushTelemetry({ alwaysOnStandby: true });
                  }}
                  className="text-xs font-medium text-emerald-800 dark:text-emerald-300 underline shrink-0"
                >
                  Standby mode
                </button>
              </div>
            )}

            {/* Status summary */}
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {connectionState === 'connected' ? 'Connected to workspace' : 'Reconnecting…'}
                  </p>
                  <p className="font-mono text-lg font-semibold tracking-[0.18em] text-slate-900 dark:text-slate-100 tabular-nums">
                    {pairedCode}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    stopStream(false);
                    setPairedCode(null);
                  }}
                  className="px-3 min-h-[40px] text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-lg"
                >
                  Disconnect
                </button>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  aria-label="Phone name"
                  className="flex-1 min-w-0 h-11 px-3 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
                <button
                  type="button"
                  onClick={handleSaveName}
                  className="px-4 h-11 text-sm font-medium bg-slate-900 dark:bg-slate-800 text-white rounded-xl whitespace-nowrap shrink-0"
                >
                  Rename
                </button>
              </div>
            </div>

            {/* Incoming Alerts from Laptop */}
            {incomingAlerts.map((alert) => (
              <div
                key={alert.id}
                className="p-4 rounded-2xl bg-blue-600 text-white space-y-3 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-medium text-blue-100">
                    <Bell className="w-4 h-4" />
                    Message from laptop · {formatClockTime(alert.createdAt)}
                  </div>
                </div>
                <p className="text-base font-medium leading-snug">{alert.message}</p>
                <button
                  type="button"
                  onClick={() => {
                    setIncomingAlerts((prev) => prev.filter((a) => a.id !== alert.id));
                    sendAck(alert.id, 'acknowledged', 'Read & dismissed on phone.');
                  }}
                  className="w-full h-11 rounded-xl bg-white text-blue-700 font-medium text-sm"
                >
                  Acknowledge
                </button>
              </div>
            ))}

            {/* Incoming Links from Laptop */}
            {incomingLinks.map((item) => (
              <div
                key={item.id}
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 space-y-3"
              >
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Link sent from laptop
                </p>
                <p className="text-sm font-mono break-all text-slate-900 dark:text-slate-100">
                  {item.url}
                </p>
                <div className="flex gap-2">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 h-11 rounded-xl bg-blue-600 text-white font-medium text-sm inline-flex items-center justify-center gap-2"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Open link
                  </a>
                  <button
                    type="button"
                    onClick={() => setIncomingLinks((prev) => prev.filter((l) => l.id !== item.id))}
                    className="h-11 px-4 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-sm font-medium"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}

            {lastSpoken && (
              <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Volume2 className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <p className="text-sm text-slate-800 dark:text-slate-200">{lastSpoken}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setLastSpoken(null)}
                  className="text-slate-400 p-1"
                  aria-label="Clear spoken transcript"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const laptop = (roomState?.devices || []).find((d) => d.role === 'laptop' && d.online);
                  startStream('camera-rear', laptop?.deviceId || null);
                }}
                className="min-h-[88px] p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform"
              >
                <span className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center">
                  <Camera className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">Rear Cam</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const laptop = (roomState?.devices || []).find((d) => d.role === 'laptop' && d.online);
                  startStream('camera-front', laptop?.deviceId || null);
                }}
                className="min-h-[88px] p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform"
              >
                <span className="w-11 h-11 rounded-2xl bg-sky-600 text-white flex items-center justify-center">
                  <RefreshCw className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">Front Cam</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const laptop = (roomState?.devices || []).find((d) => d.role === 'laptop' && d.online);
                  startStream('screen', laptop?.deviceId || null);
                }}
                className="min-h-[88px] p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform"
              >
                <span className="w-11 h-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center">
                  <MonitorUp className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">Share Screen</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('gallery')}
                className="min-h-[88px] p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform"
              >
                <span className="w-11 h-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center">
                  <Images className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium truncate max-w-full">
                  {folderName ? folderName : 'Gallery'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => (torchActive ? stopTorch() : startTorch())}
                className={`min-h-[88px] p-3 rounded-2xl border flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform ${
                  torchActive
                    ? 'bg-amber-500 text-slate-950 border-amber-500'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                }`}
              >
                <span
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center ${
                    torchActive ? 'bg-slate-950 text-amber-400' : 'bg-slate-800 text-amber-400'
                  }`}
                >
                  <Flashlight className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">{torchActive ? 'Light On' : 'Flashlight'}</span>
              </button>

              <button
                type="button"
                onClick={async () => {
                  setAlwaysOnStandby(true);
                  await toggleWakeLock(true);
                  pushTelemetry({ alwaysOnStandby: true });
                }}
                className="min-h-[88px] p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform"
              >
                <span className="w-11 h-11 rounded-2xl bg-slate-900 dark:bg-slate-800 text-blue-400 flex items-center justify-center">
                  <Moon className="w-5 h-5" />
                </span>
                <span className="text-xs font-medium">Standby</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => toggleWakeLock(!wakeLockActive)}
              className={`w-full px-4 py-3 rounded-2xl border flex items-center justify-between gap-3 transition-colors ${
                wakeLockActive
                  ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <span className="inline-flex items-center gap-2.5 text-sm font-medium">
                <Sun className="w-4 h-4" />
                {wakeLockActive ? 'Screen kept awake for laptop control' : 'Keep screen awake while connected'}
              </span>
              <span className="text-xs opacity-75">{wakeLockActive ? 'Active' : 'Off'}</span>
            </button>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Phone readiness checklist
              </h2>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex items-center gap-2.5">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold ${
                        connectionState === 'connected'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {connectionState === 'connected' ? <Check className="w-3 h-3" /> : '1'}
                    </span>
                    <span className="text-slate-800 dark:text-slate-200">Paired with laptop</span>
                  </span>
                  <span className="text-xs text-slate-500">
                    {connectionState === 'connected' ? 'Live' : 'Connecting'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex items-center gap-2.5">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold ${
                        readyActivated
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {readyActivated ? <Check className="w-3 h-3" /> : '2'}
                    </span>
                    <span className="text-slate-800 dark:text-slate-200">Sound &amp; wake ready</span>
                  </span>
                  {!readyActivated ? (
                    <button
                      type="button"
                      onClick={activateAllRemoteControls}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400"
                    >
                      Enable
                    </button>
                  ) : (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400">Ready</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex items-center gap-2.5">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold ${
                        folderName || galleryMedia.length > 0
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {folderName || galleryMedia.length > 0 ? <Check className="w-3 h-3" /> : '3'}
                    </span>
                    <span className="text-slate-800 dark:text-slate-200">Gallery folder access</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('gallery')}
                    className="text-xs font-medium text-blue-600 dark:text-blue-400"
                  >
                    {folderName ? 'Linked' : 'Open Gallery'}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {activeTab === 'feed' && (
          <div className="space-y-4">
            <div className="relative aspect-[3/4] rounded-2xl bg-slate-950 overflow-hidden border border-slate-800 flex items-center justify-center">
              <video
                ref={previewVideoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${streamKind !== 'none' ? 'block' : 'hidden'}`}
              />
              {streamKind === 'none' && (
                <div className="text-center p-6 space-y-2">
                  <VideoOff className="w-10 h-10 mx-auto text-slate-500" />
                  <p className="text-sm text-slate-300">Camera & screen feed idle</p>
                  <p className="text-xs text-slate-500">
                    Start sharing below or trigger remotely from your laptop.
                  </p>
                </div>
              )}
              {recordingActive && (
                <div className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-red-600 text-white text-xs font-medium">
                  Recording clip
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const laptop = (roomState?.devices || []).find((d) => d.role === 'laptop' && d.online);
                  startStream('camera-rear', laptop?.deviceId || null);
                }}
                className="h-12 rounded-xl bg-blue-600 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Camera className="w-4 h-4" />
                Rear
              </button>
              <button
                type="button"
                onClick={() => {
                  const laptop = (roomState?.devices || []).find((d) => d.role === 'laptop' && d.online);
                  startStream('camera-front', laptop?.deviceId || null);
                }}
                className="h-12 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-4 h-4" />
                Front
              </button>
              <button
                type="button"
                onClick={() => {
                  const laptop = (roomState?.devices || []).find((d) => d.role === 'laptop' && d.online);
                  startStream('screen', laptop?.deviceId || null);
                }}
                className="h-12 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <MonitorUp className="w-4 h-4" />
                Screen
              </button>
            </div>

            {streamKind !== 'none' && (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => (recordingActive ? stopRecording() : startRecording())}
                  className={`h-12 rounded-xl text-sm font-medium ${
                    recordingActive
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-900 dark:bg-slate-800 text-white'
                  }`}
                >
                  {recordingActive ? 'Save clip' : 'Record clip'}
                </button>
                <button
                  type="button"
                  onClick={() => stopStream(true)}
                  className="h-12 rounded-xl bg-red-600 text-white text-sm font-medium"
                >
                  Stop feed
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'gallery' && (
          <div className="space-y-4">
            {/* Link Local Gallery Folder for live browsing from laptop */}
            <div
              className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border space-y-3 ${
                pickerHighlighted
                  ? 'border-blue-600 ring-2 ring-blue-500/20'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="space-y-1">
                <h2 className="text-sm font-semibold">Live Gallery Folder Access</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Link your phone&apos;s Camera / Pictures folder so your laptop can browse and pull any photo anytime, or batch-upload photos &amp; videos to the persistent Gallery.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                <button
                  type="button"
                  onClick={handleLinkGalleryFolder}
                  className="w-full h-12 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-sm font-medium inline-flex items-center justify-center gap-2"
                >
                  <FolderOpen className="w-4 h-4" />
                  {folderName ? `Linked: ${folderName} (${folderItems.length} items)` : 'Link Gallery Folder (DCIM / Pictures)'}
                </button>

                <input
                  ref={galleryInputRef}
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  onChange={(e) => handleBatchGalleryUpload(e.target.files)}
                  className="sr-only"
                  id="phone-gallery-upload"
                />
                <label
                  htmlFor="phone-gallery-upload"
                  className="w-full h-12 rounded-xl bg-blue-600 text-white font-medium text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  {uploading ? uploadProgressText || 'Syncing…' : 'Sync Photos & Videos to Laptop'}
                </label>
              </div>
            </div>

            {/* Synced Gallery Items */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  Synced Gallery ({galleryMedia.length})
                </h3>
              </div>

              {galleryMedia.length === 0 ? (
                <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-sm text-slate-500">
                  No photos or videos synced yet.
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {galleryMedia.map((item) => (
                    <a
                      key={item.id}
                      href={`${item.url}&download=1`}
                      className="relative aspect-square rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 block"
                    >
                      {item.mimeType.startsWith('image/') ? (
                        <img
                          src={item.url}
                          alt={item.filename}
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center text-slate-500 dark:text-slate-300">
                          <Video className="w-5 h-5 mb-1" />
                          <span className="text-[10px] truncate w-full">{item.filename}</span>
                        </div>
                      )}
                      <span className="sr-only">Download {item.filename}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Other non-media shared files */}
            {(roomState?.files || []).filter(
              (f) => !f.mimeType.startsWith('image/') && !f.mimeType.startsWith('video/'),
            ).length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-400 px-1">
                  Documents & Files
                </h3>
                {(roomState?.files || [])
                  .filter((f) => !f.mimeType.startsWith('image/') && !f.mimeType.startsWith('video/'))
                  .map((file) => (
                    <div
                      key={file.id}
                      className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{file.filename}</p>
                        <p className="text-xs text-slate-500 tabular-nums">
                          {formatBytes(file.size)} · {file.senderName}
                        </p>
                      </div>
                      <a
                        href={`${file.url}&download=1`}
                        className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0"
                        aria-label={`Download ${file.filename}`}
                      >
                        <Download className="w-4 h-4" />
                      </a>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'clip' && (
          <div className="space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!clipInput.trim()) return;
                pushClipboard(clipInput.trim());
                setClipInput('');
                notifyLocal('Sent to laptop clipboard.');
              }}
              className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
            >
              <textarea
                rows={3}
                value={clipInput}
                onChange={(e) => setClipInput(e.target.value)}
                placeholder="Send text or link to your laptop…"
                className="w-full p-3 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                className="w-full h-11 rounded-xl bg-blue-600 text-white text-sm font-medium inline-flex items-center justify-center gap-2"
              >
                <Send className="w-4 h-4" />
                Send to laptop
              </button>
            </form>

            <div className="space-y-2.5">
              {(roomState?.clipboard || []).map((item) => (
                <div
                  key={item.id}
                  className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm break-words">{item.text}</p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {item.senderName} · {formatClockTime(item.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(item.id, item.text)}
                    className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0"
                    aria-label="Copy text"
                  >
                    {copiedId === item.id ? (
                      <Check className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* Fixed Bottom Tab Bar (Thumb Zone, 60px) */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe">
        <div className="max-w-lg mx-auto grid grid-cols-4 h-15">
          {[
            { id: 'home' as PhoneTab, label: 'Home', icon: Home },
            { id: 'feed' as PhoneTab, label: 'Camera', icon: Video },
            { id: 'gallery' as PhoneTab, label: 'Gallery', icon: Images },
            { id: 'clip' as PhoneTab, label: 'Clip', icon: Clipboard },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-col items-center justify-center gap-1 min-h-[48px] transition-colors ${
                  active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Always-On Low-Brightness Standby Overlay */}
      {alwaysOnStandby && (
        <div className="fixed inset-0 z-40 bg-black text-slate-200 flex flex-col items-center justify-between p-8">
          <div className="text-xs text-slate-400 tabular-nums">
            {deviceName} · {connectionState === 'connected' ? 'Connected' : 'Reconnecting'}
            {streamKind !== 'none' ? ` · Streaming ${streamKind}` : ''}
          </div>
          <div className="text-center space-y-2">
            <div className="font-mono text-5xl font-semibold tracking-tight text-white tabular-nums">
              {standbyClock}
            </div>
            <p className="text-xs text-slate-400">
              Always-On Ready · Laptop can access camera, screen, and gallery anytime
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setAlwaysOnStandby(false);
              pushTelemetry({ alwaysOnStandby: false });
            }}
            className="h-12 px-6 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 text-sm font-medium"
          >
            Exit standby
          </button>
        </div>
      )}

      {/* Fullscreen Alarm Overlay */}
      {alarmActive && (
        <div className="fixed inset-0 z-50 bg-red-600 text-white flex flex-col items-center justify-center p-8 text-center gap-6">
          <Bell className="w-16 h-16" />
          <div className="space-y-2">
            <h2 className="text-3xl font-semibold">Phone finder alarm</h2>
            <p className="text-sm text-red-100">Triggered remotely from your laptop.</p>
          </div>
          <button
            type="button"
            onClick={stopAlarm}
            className="w-full max-w-xs h-14 rounded-2xl bg-white text-red-700 font-semibold text-base"
          >
            Stop alarm
          </button>
        </div>
      )}

      {/* Bright Screen Torch Fallback Overlay */}
      {screenTorchFallback && (
        <div className="fixed inset-0 z-40 bg-white flex flex-col items-center justify-end p-8 pb-16">
          <button
            type="button"
            onClick={stopTorch}
            className="h-14 px-8 rounded-2xl bg-slate-900 text-white font-semibold text-sm shadow-lg"
          >
            Turn off screen light
          </button>
        </div>
      )}

      {/* Live Remote Pointer Overlay */}
      {pointer && (
        <div
          className="fixed z-50 w-7 h-7 -ml-3.5 -mt-3.5 rounded-full bg-blue-600/80 ring-8 ring-blue-500/30 pointer-events-none transition-transform duration-75"
          style={{ left: `${pointer.x}vw`, top: `${pointer.y}vh` }}
        />
      )}

      {/* Ephemeral Notice Toast */}
      {statusNotice && (
        <div className="fixed top-16 left-4 right-4 z-50 max-w-md mx-auto px-4 py-3 rounded-xl bg-slate-900 text-white text-sm text-center shadow-lg">
          {statusNotice}
        </div>
      )}
    </div>
  );
}
