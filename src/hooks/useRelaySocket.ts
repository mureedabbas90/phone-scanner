import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityEntry,
  ClientRole,
  ClipboardItem,
  DeviceMeta,
  GalleryFolderItem,
  PairedDevice,
  RemoteCommandMessage,
  RemoteCommandType,
  RoomStatePayload,
  SharedFileItem,
  WebRTCSignalMessage,
} from '../types/relay';
import { collectDeviceMeta, detectDefaultDeviceName, getOrCreateDeviceId, getWebSocketUrl } from '../utils/device';

export interface CommandAckEvent {
  id: string;
  fromDeviceId?: string;
  status: 'acknowledged' | 'failed';
  message?: string;
  dataUrl?: string;
}

interface UseRelaySocketOptions {
  roomCode: string | null;
  role: ClientRole;
  deviceName?: string;
  onCommand?: (command: RemoteCommandMessage) => void;
  onSignal?: (signal: WebRTCSignalMessage) => void;
  onAck?: (ack: CommandAckEvent) => void;
  onUnpaired?: () => void;
}

export function useRelaySocket({
  roomCode,
  role,
  deviceName,
  onCommand,
  onSignal,
  onAck,
  onUnpaired,
}: UseRelaySocketOptions) {
  const [connectionState, setConnectionState] = useState<'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomStatePayload | null>(null);
  const [galleryIndexByDevice, setGalleryIndexByDevice] = useState<Record<string, GalleryFolderItem[]>>({});
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const selfDeviceIdRef = useRef<string>(getOrCreateDeviceId(role));
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptsRef = useRef<number>(0);
  const activeRef = useRef<boolean>(true);

  const onCommandRef = useRef(onCommand);
  const onSignalRef = useRef(onSignal);
  const onAckRef = useRef(onAck);
  const onUnpairedRef = useRef(onUnpaired);
  onCommandRef.current = onCommand;
  onSignalRef.current = onSignal;
  onAckRef.current = onAck;
  onUnpairedRef.current = onUnpaired;

  const sendRaw = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  useEffect(() => {
    if (!roomCode) {
      setConnectionState('idle');
      setRoomState(null);
      setLatencyMs(null);
      return;
    }

    activeRef.current = true;
    attemptsRef.current = 0;

    const connect = async () => {
      if (!activeRef.current) return;
      setConnectionState(attemptsRef.current > 0 ? 'reconnecting' : 'connecting');
      setErrorMessage(null);

      const ws = new WebSocket(getWebSocketUrl());
      wsRef.current = ws;

      ws.onopen = async () => {
        if (!activeRef.current) {
          ws.close();
          return;
        }
        attemptsRef.current = 0;
        const meta = await collectDeviceMeta();
        ws.send(
          JSON.stringify({
            type: 'join',
            roomCode,
            role,
            deviceId: selfDeviceIdRef.current,
            deviceName: deviceName || detectDefaultDeviceName(role),
            keepExistingName: true,
            meta,
          }),
        );
        setConnectionState('connected');

        if (pingTimerRef.current) clearInterval(pingTimerRef.current);
        const sendPing = () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          }
        };
        sendPing();
        pingTimerRef.current = setInterval(sendPing, 15000);
      };

      ws.onmessage = (event) => {
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }

        switch (msg.type) {
          case 'pong': {
            if (typeof msg.ts === 'number') {
              setLatencyMs(Math.max(1, Date.now() - msg.ts));
            }
            break;
          }
          case 'error': {
            setErrorMessage(String(msg.message || 'Connection error.'));
            break;
          }
          case 'room:state': {
            if (msg.state) {
              setRoomState(msg.state as RoomStatePayload);
            }
            break;
          }
          case 'workspace:updated': {
            setRoomState((prev) =>
              prev ? { ...prev, workspaceName: String(msg.workspaceName || prev.workspaceName) } : prev,
            );
            break;
          }
          case 'device:updated': {
            const dev = msg.device as PairedDevice;
            if (!dev?.deviceId) break;
            setRoomState((prev) => {
              if (!prev) return prev;
              const exists = prev.devices.some((d) => d.deviceId === dev.deviceId);
              const devices = exists
                ? prev.devices.map((d) => (d.deviceId === dev.deviceId ? dev : d))
                : [dev, ...prev.devices];
              devices.sort((a, b) => {
                if (a.online !== b.online) return a.online ? -1 : 1;
                return b.lastSeen - a.lastSeen;
              });
              return { ...prev, devices };
            });
            break;
          }
          case 'device:removed': {
            const removedId = String(msg.deviceId || '');
            setRoomState((prev) =>
              prev ? { ...prev, devices: prev.devices.filter((d) => d.deviceId !== removedId) } : prev,
            );
            break;
          }
          case 'device:unpaired': {
            onUnpairedRef.current?.();
            break;
          }
          case 'clipboard:added': {
            const item = msg.item as ClipboardItem;
            if (!item?.id) break;
            setRoomState((prev) => {
              if (!prev || prev.clipboard.some((c) => c.id === item.id)) return prev;
              return { ...prev, clipboard: [item, ...prev.clipboard].slice(0, 50) };
            });
            break;
          }
          case 'clipboard:deleted': {
            const id = String(msg.id || '');
            setRoomState((prev) =>
              prev ? { ...prev, clipboard: prev.clipboard.filter((c) => c.id !== id) } : prev,
            );
            break;
          }
          case 'file:shared': {
            const file = msg.file as SharedFileItem;
            if (!file?.id) break;
            setRoomState((prev) => {
              if (!prev || prev.files.some((f) => f.id === file.id)) return prev;
              return { ...prev, files: [file, ...prev.files].slice(0, 100) };
            });
            break;
          }
          case 'file:deleted': {
            const fileId = String(msg.fileId || '');
            setRoomState((prev) =>
              prev ? { ...prev, files: prev.files.filter((f) => f.id !== fileId) } : prev,
            );
            break;
          }
          case 'activity:added': {
            const entry = msg.entry as ActivityEntry;
            if (!entry?.id) break;
            setRoomState((prev) => {
              if (!prev || prev.activity.some((a) => a.id === entry.id)) return prev;
              return { ...prev, activity: [entry, ...prev.activity].slice(0, 120) };
            });
            break;
          }
          case 'activity:updated': {
            const entry = msg.entry as ActivityEntry;
            if (!entry?.id) break;
            setRoomState((prev) =>
              prev
                ? {
                    ...prev,
                    activity: prev.activity.map((a) => (a.id === entry.id ? entry : a)),
                  }
                : prev,
            );
            break;
          }
          case 'activity:cleared': {
            setRoomState((prev) => (prev ? { ...prev, activity: [] } : prev));
            break;
          }
          case 'command:receive': {
            if (msg.command) {
              onCommandRef.current?.(msg.command as RemoteCommandMessage);
            }
            break;
          }
          case 'command:ack': {
            onAckRef.current?.({
              id: String(msg.id || ''),
              fromDeviceId: msg.fromDeviceId ? String(msg.fromDeviceId) : undefined,
              status: msg.status === 'failed' ? 'failed' : 'acknowledged',
              message: msg.message ? String(msg.message) : undefined,
              dataUrl: msg.dataUrl ? String(msg.dataUrl) : undefined,
            });
            break;
          }
          case 'webrtc:signal': {
            if (msg.signal) {
              onSignalRef.current?.(msg.signal as WebRTCSignalMessage);
            }
            break;
          }
          case 'gallery:index': {
            const deviceId = String(msg.deviceId || '');
            const items = Array.isArray(msg.items) ? (msg.items as GalleryFolderItem[]) : [];
            if (deviceId) {
              setGalleryIndexByDevice((prev) => ({ ...prev, [deviceId]: items }));
            }
            break;
          }
          default:
            break;
        }
      };

      ws.onerror = () => {
        if (activeRef.current) {
          setErrorMessage('WebSocket connection interrupted.');
        }
      };

      ws.onclose = () => {
        if (pingTimerRef.current) {
          clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }
        if (!activeRef.current) return;
        attemptsRef.current += 1;
        setConnectionState('reconnecting');
        const delay = Math.min(8000, 800 * Math.pow(1.4, attemptsRef.current));
        reconnectTimerRef.current = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      activeRef.current = false;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) clearInterval(pingTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [roomCode, role, deviceName]);

  const sendCommand = useCallback(
    (
      commandType: RemoteCommandType,
      targetDeviceId: string | null,
      payload?: Record<string, unknown>,
    ): string | null => {
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `cmd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const ok = sendRaw({
        type: 'command:send',
        id,
        commandType,
        targetDeviceId,
        payload: payload || {},
      });
      return ok ? id : null;
    },
    [sendRaw],
  );

  const sendAck = useCallback(
    (id: string, status: 'acknowledged' | 'failed', message?: string, dataUrl?: string) => {
      sendRaw({ type: 'command:ack', id, status, message, dataUrl });
    },
    [sendRaw],
  );

  const sendSignal = useCallback(
    (targetDeviceId: string, signalType: WebRTCSignalMessage['signalType'], data: Record<string, unknown>) => {
      sendRaw({ type: 'webrtc:signal', targetDeviceId, signalType, data });
    },
    [sendRaw],
  );

  const pushTelemetry = useCallback(
    (meta: Partial<DeviceMeta>, name?: string) => {
      sendRaw({ type: 'device:telemetry', meta, name });
    },
    [sendRaw],
  );

  const pushClipboard = useCallback(
    (text: string) => {
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `clip-${Date.now()}`;
      return sendRaw({ type: 'clipboard:push', id, text });
    },
    [sendRaw],
  );

  const deleteClipboard = useCallback(
    (id: string) => {
      sendRaw({ type: 'clipboard:delete', id });
    },
    [sendRaw],
  );

  const renameDevice = useCallback(
    (deviceId: string, name: string) => {
      sendRaw({ type: 'device:rename', deviceId, name });
    },
    [sendRaw],
  );

  const removeDevice = useCallback(
    (deviceId: string) => {
      sendRaw({ type: 'device:remove', deviceId });
    },
    [sendRaw],
  );

  const clearActivity = useCallback(() => {
    sendRaw({ type: 'activity:clear' });
  }, [sendRaw]);

  const renameWorkspace = useCallback(
    (name: string) => {
      sendRaw({ type: 'workspace:rename', name });
    },
    [sendRaw],
  );

  const pushGalleryIndex = useCallback(
    (items: GalleryFolderItem[]) => {
      sendRaw({ type: 'gallery:index', items });
    },
    [sendRaw],
  );

  return {
    selfDeviceId: selfDeviceIdRef.current,
    connectionState,
    errorMessage,
    roomState,
    galleryIndexByDevice,
    latencyMs,
    sendCommand,
    sendAck,
    sendSignal,
    pushTelemetry,
    pushClipboard,
    deleteClipboard,
    renameDevice,
    removeDevice,
    clearActivity,
    renameWorkspace,
    pushGalleryIndex,
  };
}
