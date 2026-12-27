export type ClientRole = 'laptop' | 'phone';

export interface DeviceMeta {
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
  cameraZoom?: number;
  recordingActive?: boolean;
  alwaysOnStandby?: boolean;
  galleryFolderLinked?: boolean;
  galleryFolderName?: string;
}

export interface PairedDevice {
  deviceId: string;
  name: string;
  role: ClientRole;
  online: boolean;
  lastSeen: number;
  connectedAt: number;
  meta: DeviceMeta;
}

export type RemoteCommandType =
  | 'ring'
  | 'stop_ring'
  | 'vibrate'
  | 'torch_on'
  | 'torch_off'
  | 'speak'
  | 'notify'
  | 'open_url'
  | 'wake_lock_on'
  | 'wake_lock_off'
  | 'camera_start_rear'
  | 'camera_start_front'
  | 'camera_stop'
  | 'camera_flip'
  | 'camera_zoom'
  | 'camera_record_start'
  | 'camera_record_stop'
  | 'screen_start'
  | 'screen_stop'
  | 'snapshot'
  | 'pointer'
  | 'gallery_list'
  | 'gallery_fetch'
  | 'gallery_open_picker'
  | 'standby_on'
  | 'standby_off';

export interface ActivityEntry {
  id: string;
  commandType: RemoteCommandType | 'clipboard' | 'file' | 'system';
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

export interface ClipboardItem {
  id: string;
  text: string;
  senderRole: ClientRole;
  senderName: string;
  createdAt: number;
}

export interface SharedFileItem {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  senderRole: ClientRole;
  senderName: string;
  createdAt: number;
  url: string;
}

export interface GalleryFolderItem {
  name: string;
  size: number;
  mimeType: string;
  lastModified: number;
  previewDataUrl?: string;
}

export interface RoomStatePayload {
  roomCode: string;
  workspaceName: string;
  createdAt: number;
  devices: PairedDevice[];
  clipboard: ClipboardItem[];
  files: SharedFileItem[];
  activity: ActivityEntry[];
}

export interface RemoteCommandMessage {
  id: string;
  type: RemoteCommandType;
  payload?: Record<string, unknown>;
  senderDeviceId: string;
  senderName: string;
  targetDeviceId: string | null;
  createdAt: number;
}

export interface WebRTCSignalMessage {
  fromDeviceId: string;
  targetDeviceId: string;
  signalType: 'offer' | 'answer' | 'ice' | 'stream_ended';
  data: Record<string, unknown>;
}
