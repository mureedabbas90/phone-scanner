import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');
const STORE_PATH = path.resolve(DATA_DIR, 'relay-store.json');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_CLIPBOARD_ITEMS = 50;
const MAX_ACTIVITY_ITEMS = 120;
const MAX_FILE_ITEMS = 100;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB decoded

type ClientRole = 'laptop' | 'phone';

interface DeviceMeta {
  os: string;
  browser: string;
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  networkType: string | null;
  screenWidth: number;
  screenHeight: number;
  orientation: 'portrait' | 'landscape';
  wakeLockActive: boolean;
  torchActive: boolean;
  alarmActive: boolean;
  streamActive: 'none' | 'camera-rear' | 'camera-front' | 'screen';
  userAgent: string;
}

interface PairedDevice {
  deviceId: string;
  name: string;
  role: ClientRole;
  online: boolean;
  lastSeen: number;
  connectedAt: number;
  meta: DeviceMeta;
}

interface ClipboardItem {
  id: string;
  text: string;
  senderRole: ClientRole;
  senderName: string;
  createdAt: number;
}

interface SharedFileItem {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  senderRole: ClientRole;
  senderName: string;
  createdAt: number;
  storedName: string;
}

interface ActivityEntry {
  id: string;
  commandType: string;
  label: string;
  detail: string;
  targetDeviceId: string | null;
  targetDeviceName: string | null;
  senderName: string;
  status: 'sent' | 'delivered' | 'acknowledged' | 'failed';
  createdAt: number;
  ackAt?: number;
  ackMessage?: string;
}

interface RoomRecord {
  roomCode: string;
  workspaceName: string;
  createdAt: number;
  devices: Record<string, PairedDevice>;
  clipboard: ClipboardItem[];
  files: SharedFileItem[];
  activity: ActivityEntry[];
}

interface ConnectedSocket {
  ws: WebSocket;
  roomCode: string;
  deviceId: string;
  role: ClientRole;
  isAlive: boolean;
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const rooms = new Map<string, RoomRecord>();
const sockets = new Set<ConnectedSocket>();

function loadStore(): void {
  try {
    if (!fs.existsSync(STORE_PATH)) return;
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { rooms?: RoomRecord[] };
    if (!Array.isArray(parsed.rooms)) return;
    for (const room of parsed.rooms) {
      if (!room || typeof room.roomCode !== 'string') continue;
      // On cold start, mark devices offline until their sockets reconnect
      const devices: Record<string, PairedDevice> = {};
      for (const [id, dev] of Object.entries(room.devices || {})) {
        devices[id] = {
          ...dev,
          online: false,
          meta: {
            ...dev.meta,
            streamActive: 'none',
            alarmActive: false,
          },
        };
      }
      rooms.set(room.roomCode.toUpperCase(), {
        roomCode: room.roomCode.toUpperCase(),
        workspaceName: String(room.workspaceName || 'Personal Workspace').slice(0, 60),
        createdAt: Number(room.createdAt) || Date.now(),
        devices,
        clipboard: Array.isArray(room.clipboard) ? room.clipboard.slice(0, MAX_CLIPBOARD_ITEMS) : [],
        files: Array.isArray(room.files)
          ? room.files.filter((f) => f && f.storedName && fs.existsSync(path.join(UPLOAD_DIR, f.storedName))).slice(0, MAX_FILE_ITEMS)
          : [],
        activity: Array.isArray(room.activity) ? room.activity.slice(0, MAX_ACTIVITY_ITEMS) : [],
      });
    }
  } catch (err) {
    console.error('Failed to load relay store:', err);
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const payload = JSON.stringify({ rooms: Array.from(rooms.values()) }, null, 2);
      const tmp = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, STORE_PATH);
    } catch (err) {
      console.error('Failed to persist relay store:', err);
    }
  }, 400);
}

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) {
      code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
}

function sanitizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 4 || cleaned.length > 10) return null;
  return cleaned;
}

function sanitizeFilename(raw: unknown): string {
  const base = path.basename(String(raw || 'file'));
  const cleaned = base.replace(/[^\w.\- ()]/g, '_').trim().slice(0, 120);
  return cleaned || 'file';
}

function isBlockedMime(mime: string, filename: string): boolean {
  const lowerMime = mime.toLowerCase();
  const lowerName = filename.toLowerCase();
  if (
    lowerMime.includes('javascript') ||
    lowerMime.includes('html') ||
    lowerMime.includes('x-msdownload') ||
    lowerMime.includes('x-sh') ||
    lowerMime.includes('x-executable')
  ) {
    return true;
  }
  return /\.(exe|bat|cmd|msi|sh|ps1|scr|com|js|mjs|vbs)$/i.test(lowerName);
}

function defaultMeta(): DeviceMeta {
  return {
    os: 'Unknown',
    browser: 'Browser',
    batteryLevel: null,
    batteryCharging: null,
    networkType: null,
    screenWidth: 0,
    screenHeight: 0,
    orientation: 'portrait',
    wakeLockActive: false,
    torchActive: false,
    alarmActive: false,
    streamActive: 'none',
    userAgent: '',
  };
}

function getOrCreateRoom(roomCode: string, workspaceName?: string): RoomRecord {
  const existing = rooms.get(roomCode);
  if (existing) return existing;
  const created: RoomRecord = {
    roomCode,
    workspaceName: (workspaceName || 'Personal Workspace').slice(0, 60),
    createdAt: Date.now(),
    devices: {},
    clipboard: [],
    files: [],
    activity: [],
  };
  rooms.set(roomCode, created);
  schedulePersist();
  return created;
}

function toClientFile(item: SharedFileItem, roomCode: string) {
  return {
    id: item.id,
    filename: item.filename,
    mimeType: item.mimeType,
    size: item.size,
    senderRole: item.senderRole,
    senderName: item.senderName,
    createdAt: item.createdAt,
    url: `/api/files/${encodeURIComponent(item.id)}?room=${encodeURIComponent(roomCode)}`,
  };
}

function serializeRoomState(room: RoomRecord) {
  return {
    roomCode: room.roomCode,
    workspaceName: room.workspaceName,
    createdAt: room.createdAt,
    devices: Object.values(room.devices).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return b.lastSeen - a.lastSeen;
    }),
    clipboard: room.clipboard,
    files: room.files.map((f) => toClientFile(f, room.roomCode)),
    activity: room.activity,
  };
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(roomCode: string, payload: unknown, exclude?: WebSocket): void {
  const data = JSON.stringify(payload);
  for (const client of sockets) {
    if (client.roomCode === roomCode && client.ws !== exclude && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

function getSocketsForDevice(roomCode: string, deviceId: string): ConnectedSocket[] {
  const matches: ConnectedSocket[] = [];
  for (const client of sockets) {
    if (client.roomCode === roomCode && client.deviceId === deviceId && client.ws.readyState === WebSocket.OPEN) {
      matches.push(client);
    }
  }
  return matches;
}

function getCommandLabel(type: string): string {
  const map: Record<string, string> = {
    ring: 'Ring Phone Alarm',
    stop_ring: 'Stop Alarm',
    vibrate: 'Send Vibration',
    torch_on: 'Turn Flashlight On',
    torch_off: 'Turn Flashlight Off',
    speak: 'Speak Message',
    notify: 'Send Screen Alert',
    open_url: 'Open Link / App',
    wake_lock_on: 'Keep Screen Awake',
    wake_lock_off: 'Allow Screen Sleep',
    camera_start_rear: 'Start Rear Camera',
    camera_start_front: 'Start Front Camera',
    camera_stop: 'Stop Camera Feed',
    camera_flip: 'Flip Camera',
    camera_zoom: 'Adjust Camera Zoom',
    camera_record_start: 'Start Recording Clip',
    camera_record_stop: 'Stop & Save Clip',
    screen_start: 'Start Screen Share',
    screen_stop: 'Stop Screen Share',
    snapshot: 'Capture Snapshot',
    pointer: 'Remote Pointer',
    gallery_list: 'Refresh Phone Gallery',
    gallery_fetch: 'Import Gallery Item',
    gallery_open_picker: 'Open Gallery Picker',
    standby_on: 'Enable Always-On Mode',
    standby_off: 'Wake Phone Display',
  };
  return map[type] || type;
}

function pushActivity(room: RoomRecord, entry: ActivityEntry): void {
  const existingIdx = room.activity.findIndex((a) => a.id === entry.id);
  if (existingIdx !== -1) return;
  room.activity.unshift(entry);
  if (room.activity.length > MAX_ACTIVITY_ITEMS) {
    room.activity.length = MAX_ACTIVITY_ITEMS;
  }
  schedulePersist();
  broadcastToRoom(room.roomCode, { type: 'activity:added', entry });
}

loadStore();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '36mb' }));

// Security headers for downloads & API responses
app.use('/api', (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    activeRooms: rooms.size,
    connectedClients: sockets.size,
  });
});

app.post('/api/rooms', (req, res) => {
  const workspaceName = typeof req.body?.workspaceName === 'string'
    ? req.body.workspaceName.trim().slice(0, 60)
    : 'Personal Workspace';
  const roomCode = generateRoomCode();
  const room = getOrCreateRoom(roomCode, workspaceName);
  res.status(201).json(serializeRoomState(room));
});

app.get('/api/rooms/:code', (req, res) => {
  const code = sanitizeRoomCode(req.params.code);
  if (!code) {
    res.status(400).json({ error: 'Invalid room code format.' });
    return;
  }
  const room = rooms.get(code);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  res.json(serializeRoomState(room));
});

app.post('/api/files', (req, res) => {
  const roomCode = sanitizeRoomCode(req.body?.roomCode);
  if (!roomCode) {
    res.status(400).json({ error: 'Valid room code is required.' });
    return;
  }
  const room = getOrCreateRoom(roomCode);

  const filename = sanitizeFilename(req.body?.filename);
  const mimeType = String(req.body?.mimeType || 'application/octet-stream').slice(0, 100);
  if (isBlockedMime(mimeType, filename)) {
    res.status(400).json({ error: 'Executable and script files are blocked for safety.' });
    return;
  }

  const dataBase64 = typeof req.body?.dataBase64 === 'string' ? req.body.dataBase64 : '';
  if (!dataBase64) {
    res.status(400).json({ error: 'File payload is empty.' });
    return;
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(dataBase64, 'base64');
  } catch {
    res.status(400).json({ error: 'Invalid file encoding.' });
    return;
  }

  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
    res.status(413).json({ error: 'File must be between 1 byte and 25 MB.' });
    return;
  }

  const id = crypto.randomUUID();
  const safeExt = path.extname(filename).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const storedName = `${id}${safeExt}`;
  const filePath = path.join(UPLOAD_DIR, storedName);
  fs.writeFileSync(filePath, buffer);

  const senderRole: ClientRole = req.body?.senderRole === 'phone' ? 'phone' : 'laptop';
  const senderName = String(req.body?.senderName || (senderRole === 'phone' ? 'Phone' : 'Laptop')).slice(0, 60);

  const item: SharedFileItem = {
    id,
    filename,
    mimeType,
    size: buffer.length,
    senderRole,
    senderName,
    createdAt: Date.now(),
    storedName,
  };

  room.files.unshift(item);
  while (room.files.length > MAX_FILE_ITEMS) {
    const removed = room.files.pop();
    if (removed) {
      const oldPath = path.join(UPLOAD_DIR, path.basename(removed.storedName));
      if (fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
      }
    }
  }
  schedulePersist();

  const clientFile = toClientFile(item, roomCode);
  broadcastToRoom(roomCode, { type: 'file:shared', file: clientFile });
  pushActivity(room, {
    id: crypto.randomUUID(),
    commandType: 'file',
    label: 'Shared File',
    detail: `${filename} (${(buffer.length / 1024).toFixed(1)} KB)`,
    targetDeviceId: null,
    targetDeviceName: senderRole === 'laptop' ? 'Paired Phones' : 'Laptop',
    senderName,
    status: 'delivered',
    createdAt: Date.now(),
  });

  res.status(201).json({ file: clientFile });
});

app.get('/api/files/:id', (req, res) => {
  const roomCode = sanitizeRoomCode(req.query.room);
  if (!roomCode) {
    res.status(400).json({ error: 'Missing room code.' });
    return;
  }
  const room = rooms.get(roomCode);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const file = room.files.find((f) => f.id === req.params.id);
  if (!file) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const filePath = path.join(UPLOAD_DIR, path.basename(file.storedName));
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'File unavailable on disk.' });
    return;
  }

  const isSafePreview =
    (file.mimeType.startsWith('image/') && !file.mimeType.includes('svg')) ||
    file.mimeType.startsWith('video/');
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `${isSafePreview && req.query.download !== '1' ? 'inline' : 'attachment'}; filename="${file.filename.replace(/"/g, '')}"`,
  );
  res.sendFile(filePath);
});

app.delete('/api/files/:id', (req, res) => {
  const roomCode = sanitizeRoomCode(req.query.room);
  if (!roomCode) {
    res.status(400).json({ error: 'Missing room code.' });
    return;
  }
  const room = rooms.get(roomCode);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const idx = room.files.findIndex((f) => f.id === req.params.id);
  if (idx === -1) {
    res.status(200).json({ ok: true });
    return;
  }
  const [removed] = room.files.splice(idx, 1);
  const filePath = path.join(UPLOAD_DIR, path.basename(removed.storedName));
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  schedulePersist();
  broadcastToRoom(roomCode, { type: 'file:deleted', fileId: removed.id });
  res.json({ ok: true });
});

async function start(): Promise<void> {
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    try {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws') {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  wss.on('connection', (ws) => {
    let session: ConnectedSocket | null = null;

    ws.on('pong', () => {
      if (session) session.isAlive = true;
    });

    ws.on('message', (raw) => {
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', ts: msg.ts });
        return;
      }

      if (msg.type === 'join') {
        const roomCode = sanitizeRoomCode(msg.roomCode);
        if (!roomCode) {
          sendJson(ws, { type: 'error', message: 'Invalid pairing code.' });
          return;
        }
        const role: ClientRole = msg.role === 'phone' ? 'phone' : 'laptop';
        const deviceId = typeof msg.deviceId === 'string' && msg.deviceId.length >= 4
          ? msg.deviceId.slice(0, 64)
          : crypto.randomUUID();
        const deviceName = typeof msg.deviceName === 'string' && msg.deviceName.trim()
          ? msg.deviceName.trim().slice(0, 60)
          : role === 'phone'
            ? 'Mobile Phone'
            : 'Laptop Console';

        // Remove previous session if socket re-joined
        if (session) {
          sockets.delete(session);
        }

        const room = getOrCreateRoom(roomCode);
        const now = Date.now();
        const existingDev = room.devices[deviceId];
        const incomingMeta = (msg.meta && typeof msg.meta === 'object') ? msg.meta : {};

        const device: PairedDevice = {
          deviceId,
          name: existingDev?.name && msg.keepExistingName ? existingDev.name : (existingDev?.name || deviceName),
          role,
          online: true,
          lastSeen: now,
          connectedAt: now,
          meta: {
            ...defaultMeta(),
            ...(existingDev?.meta || {}),
            ...incomingMeta,
          },
        };
        room.devices[deviceId] = device;
        schedulePersist();

        session = { ws, roomCode, deviceId, role, isAlive: true };
        sockets.add(session);

        sendJson(ws, {
          type: 'room:state',
          selfDeviceId: deviceId,
          state: serializeRoomState(room),
        });

        broadcastToRoom(roomCode, { type: 'device:updated', device }, ws);

        if (role === 'phone') {
          pushActivity(room, {
            id: crypto.randomUUID(),
            commandType: 'system',
            label: existingDev ? 'Phone Reconnected' : 'Phone Paired',
            detail: `${device.meta.os} · ${device.meta.browser}`,
            targetDeviceId: deviceId,
            targetDeviceName: device.name,
            senderName: device.name,
            status: 'acknowledged',
            createdAt: now,
            ackAt: now,
          });
        }
        return;
      }

      if (!session) {
        sendJson(ws, { type: 'error', message: 'Not joined to a room yet.' });
        return;
      }

      const room = rooms.get(session.roomCode);
      if (!room) return;
      const selfDev = room.devices[session.deviceId];
      if (selfDev) {
        selfDev.lastSeen = Date.now();
        selfDev.online = true;
      }

      switch (msg.type) {
        case 'room:sync': {
          sendJson(ws, {
            type: 'room:state',
            selfDeviceId: session.deviceId,
            state: serializeRoomState(room),
          });
          break;
        }

        case 'workspace:rename': {
          const nextName = String(msg.name || '').trim().slice(0, 60);
          if (nextName) {
            room.workspaceName = nextName;
            schedulePersist();
            broadcastToRoom(room.roomCode, { type: 'workspace:updated', workspaceName: nextName });
          }
          break;
        }

        case 'device:telemetry': {
          if (!selfDev) break;
          if (msg.meta && typeof msg.meta === 'object') {
            selfDev.meta = { ...selfDev.meta, ...msg.meta };
          }
          if (typeof msg.name === 'string' && msg.name.trim()) {
            selfDev.name = msg.name.trim().slice(0, 60);
          }
          schedulePersist();
          broadcastToRoom(room.roomCode, { type: 'device:updated', device: selfDev }, ws);
          break;
        }

        case 'device:rename': {
          const targetId = String(msg.deviceId || '');
          const nextName = String(msg.name || '').trim().slice(0, 60);
          const target = room.devices[targetId];
          if (target && nextName) {
            target.name = nextName;
            schedulePersist();
            broadcastToRoom(room.roomCode, { type: 'device:updated', device: target });
          }
          break;
        }

        case 'device:remove': {
          const targetId = String(msg.deviceId || '');
          if (!room.devices[targetId]) break;
          delete room.devices[targetId];
          schedulePersist();
          for (const targetSock of getSocketsForDevice(room.roomCode, targetId)) {
            sendJson(targetSock.ws, { type: 'device:unpaired' });
          }
          broadcastToRoom(room.roomCode, { type: 'device:removed', deviceId: targetId });
          break;
        }

        case 'command:send': {
          const commandType = String(msg.commandType || '');
          if (!commandType) break;
          const cmdId = typeof msg.id === 'string' && msg.id ? msg.id : crypto.randomUUID();
          const targetDeviceId = typeof msg.targetDeviceId === 'string' ? msg.targetDeviceId : null;
          const payload = (msg.payload && typeof msg.payload === 'object') ? msg.payload : {};

          const targets: ConnectedSocket[] = [];
          if (targetDeviceId) {
            targets.push(...getSocketsForDevice(room.roomCode, targetDeviceId));
          } else {
            for (const c of sockets) {
              if (c.roomCode === room.roomCode && c.role === 'phone' && c.ws.readyState === WebSocket.OPEN) {
                targets.push(c);
              }
            }
          }

          const targetDevice = targetDeviceId ? room.devices[targetDeviceId] : null;
          const cmdMessage = {
            id: cmdId,
            type: commandType,
            payload,
            senderDeviceId: session.deviceId,
            senderName: selfDev?.name || 'Laptop',
            targetDeviceId,
            createdAt: Date.now(),
          };

          const shouldLog = commandType !== 'pointer';
          if (targets.length === 0) {
            if (shouldLog) {
              pushActivity(room, {
                id: cmdId,
                commandType,
                label: getCommandLabel(commandType),
                detail: String(payload.message || payload.url || payload.text || '').slice(0, 120),
                targetDeviceId,
                targetDeviceName: targetDevice?.name || 'Phone',
                senderName: selfDev?.name || 'Laptop',
                status: 'failed',
                createdAt: Date.now(),
                ackMessage: 'Target phone is currently offline.',
              });
            }
            sendJson(ws, {
              type: 'command:ack',
              id: cmdId,
              status: 'failed',
              message: 'Target phone is currently offline.',
            });
            break;
          }

          for (const t of targets) {
            sendJson(t.ws, { type: 'command:receive', command: cmdMessage });
          }

          if (shouldLog) {
            pushActivity(room, {
              id: cmdId,
              commandType,
              label: getCommandLabel(commandType),
              detail: String(payload.message || payload.url || payload.text || '').slice(0, 120),
              targetDeviceId,
              targetDeviceName: targetDevice?.name || `${targets.length} phone(s)`,
              senderName: selfDev?.name || 'Laptop',
              status: 'delivered',
              createdAt: Date.now(),
            });
          }
          break;
        }

        case 'command:ack': {
          const cmdId = String(msg.id || '');
          const status = msg.status === 'failed' ? 'failed' : 'acknowledged';
          const ackMessage = typeof msg.message === 'string' ? msg.message.slice(0, 200) : undefined;
          const now = Date.now();
          const entry = room.activity.find((a) => a.id === cmdId);
          if (entry) {
            entry.status = status;
            entry.ackAt = now;
            if (ackMessage) entry.ackMessage = ackMessage;
            schedulePersist();
            broadcastToRoom(room.roomCode, { type: 'activity:updated', entry });
          }
          broadcastToRoom(room.roomCode, {
            type: 'command:ack',
            id: cmdId,
            fromDeviceId: session.deviceId,
            status,
            message: ackMessage,
            dataUrl: typeof msg.dataUrl === 'string' ? msg.dataUrl : undefined,
          }, ws);
          break;
        }

        case 'webrtc:signal': {
          const targetDeviceId = String(msg.targetDeviceId || '');
          const signalType = String(msg.signalType || '');
          if (!targetDeviceId || !signalType) break;
          const targets = getSocketsForDevice(room.roomCode, targetDeviceId);
          for (const t of targets) {
            sendJson(t.ws, {
              type: 'webrtc:signal',
              signal: {
                fromDeviceId: session.deviceId,
                targetDeviceId,
                signalType,
                data: msg.data || {},
              },
            });
          }
          break;
        }

        case 'clipboard:push': {
          const text = typeof msg.text === 'string' ? msg.text.slice(0, 10000) : '';
          if (!text.trim()) break;
          const id = typeof msg.id === 'string' && msg.id ? msg.id : crypto.randomUUID();
          if (room.clipboard.some((item) => item.id === id)) break;
          const item: ClipboardItem = {
            id,
            text,
            senderRole: session.role,
            senderName: selfDev?.name || (session.role === 'phone' ? 'Phone' : 'Laptop'),
            createdAt: Date.now(),
          };
          room.clipboard.unshift(item);
          if (room.clipboard.length > MAX_CLIPBOARD_ITEMS) {
            room.clipboard.length = MAX_CLIPBOARD_ITEMS;
          }
          schedulePersist();
          broadcastToRoom(room.roomCode, { type: 'clipboard:added', item });
          pushActivity(room, {
            id: crypto.randomUUID(),
            commandType: 'clipboard',
            label: 'Clipboard Synced',
            detail: text.slice(0, 100),
            targetDeviceId: null,
            targetDeviceName: session.role === 'laptop' ? 'Paired Phones' : 'Laptop',
            senderName: item.senderName,
            status: 'delivered',
            createdAt: item.createdAt,
          });
          break;
        }

        case 'clipboard:delete': {
          const id = String(msg.id || '');
          room.clipboard = room.clipboard.filter((c) => c.id !== id);
          schedulePersist();
          broadcastToRoom(room.roomCode, { type: 'clipboard:deleted', id });
          break;
        }

        case 'activity:clear': {
          room.activity = [];
          schedulePersist();
          broadcastToRoom(room.roomCode, { type: 'activity:cleared' });
          break;
        }

        case 'gallery:index': {
          const items = Array.isArray(msg.items) ? msg.items.slice(0, 120) : [];
          broadcastToRoom(
            room.roomCode,
            { type: 'gallery:index', deviceId: session.deviceId, items },
            ws,
          );
          break;
        }

        default:
          break;
      }
    });

    ws.on('close', () => {
      if (!session) return;
      sockets.delete(session);
      const room = rooms.get(session.roomCode);
      if (!room) return;
      const stillConnected = getSocketsForDevice(session.roomCode, session.deviceId).length > 0;
      if (!stillConnected) {
        const device = room.devices[session.deviceId];
        if (device) {
          device.online = false;
          device.lastSeen = Date.now();
          device.meta.streamActive = 'none';
          device.meta.alarmActive = false;
          schedulePersist();
          broadcastToRoom(session.roomCode, { type: 'device:updated', device });
        }
      }
    });
  });

  // Keepalive sweep to catch silently dropped mobile connections
  const heartbeat = setInterval(() => {
    for (const client of sockets) {
      if (!client.isAlive) {
        client.ws.terminate();
        continue;
      }
      client.isAlive = false;
      client.ws.ping();
    }
  }, 25000);

  wss.on('close', () => clearInterval(heartbeat));

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`RelayDeck server listening on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
