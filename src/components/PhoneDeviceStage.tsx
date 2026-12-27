import { useEffect, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import {
  Battery,
  BatteryCharging,
  Bell,
  Camera,
  ChevronLeft,
  Circle,
  Download,
  Flashlight,
  FolderOpen,
  Globe,
  Images,
  Maximize2,
  MonitorUp,
  Moon,
  Phone,
  RefreshCw,
  Square,
  Vibrate,
  Video,
  Volume2,
  VolumeX,
  Wifi,
  ZoomIn,
} from 'lucide-react';
import { PairedDevice, RemoteCommandType } from '../types/relay';

interface PhoneDeviceStageProps {
  selectedPhone: PairedDevice | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  videoContainerRef: RefObject<HTMLDivElement | null>;
  streamStatus: 'idle' | 'waiting' | 'connected' | 'error';
  streamKind: 'none' | 'camera-rear' | 'camera-front' | 'screen';
  videoMuted: boolean;
  zoomLevel: number;
  pointerDot: { x: number; y: number } | null;
  lastSnapshot: string | null;
  onStartStream: (kind: 'camera-rear' | 'camera-front' | 'screen') => void;
  onStopStream: () => void;
  onFlipCamera: () => void;
  onZoomChange: (zoom: number) => void;
  onCapturePhoto: () => void;
  onToggleMuted: () => void;
  onToggleFullscreen: () => void;
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onClearPointer: () => void;
  onDispatchCommand: (type: RemoteCommandType, payload?: Record<string, unknown>, label?: string) => void;
  onOpenUrl: (url: string) => void;
  onSwitchTab: (tab: 'gallery' | 'files') => void;
}

export function PhoneDeviceStage({
  selectedPhone,
  videoRef,
  videoContainerRef,
  streamStatus,
  streamKind,
  videoMuted,
  zoomLevel,
  pointerDot,
  lastSnapshot,
  onStartStream,
  onStopStream,
  onFlipCamera,
  onZoomChange,
  onCapturePhoto,
  onToggleMuted,
  onToggleFullscreen,
  onPointerMove,
  onClearPointer,
  onDispatchCommand,
  onOpenUrl,
  onSwitchTab,
}: PhoneDeviceStageProps) {
  const [phoneClock, setPhoneClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  );
  const [phoneDate, setPhoneDate] = useState(() =>
    new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
  );

  useEffect(() => {
    const update = () => {
      const now = new Date();
      setPhoneClock(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      setPhoneDate(now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
    };
    const timer = setInterval(update, 15000);
    return () => clearInterval(timer);
  }, []);

  const isOnline = Boolean(selectedPhone?.online);
  const isStandby = Boolean(selectedPhone?.meta.alwaysOnStandby);
  const isTorchOn = Boolean(selectedPhone?.meta.torchActive);
  const isAlarmOn = Boolean(selectedPhone?.meta.alarmActive);
  const isRecording = Boolean(selectedPhone?.meta.recordingActive);
  const batteryLevel = selectedPhone?.meta.batteryLevel;
  const batteryCharging = Boolean(selectedPhone?.meta.batteryCharging);

  const appTiles = [
    {
      id: 'rear-cam',
      label: 'Rear Cam',
      icon: Camera,
      color: 'bg-blue-600 text-white',
      active: streamKind === 'camera-rear' && streamStatus === 'connected',
      requiresOnline: true,
      onClick: () => onStartStream('camera-rear'),
    },
    {
      id: 'front-cam',
      label: 'Selfie Cam',
      icon: RefreshCw,
      color: 'bg-sky-600 text-white',
      active: streamKind === 'camera-front' && streamStatus === 'connected',
      requiresOnline: true,
      onClick: () => onStartStream('camera-front'),
    },
    {
      id: 'screen',
      label: 'Mirror',
      icon: MonitorUp,
      color: 'bg-indigo-600 text-white',
      active: streamKind === 'screen' && streamStatus === 'connected',
      requiresOnline: true,
      onClick: () => onStartStream('screen'),
    },
    {
      id: 'gallery',
      label: 'Gallery',
      icon: Images,
      color: 'bg-emerald-600 text-white',
      active: false,
      requiresOnline: false,
      onClick: () => onSwitchTab('gallery'),
    },
    {
      id: 'torch',
      label: isTorchOn ? 'Light On' : 'Flashlight',
      icon: Flashlight,
      color: isTorchOn ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-amber-300',
      active: isTorchOn,
      requiresOnline: true,
      onClick: () =>
        onDispatchCommand(
          isTorchOn ? 'torch_off' : 'torch_on',
          {},
          isTorchOn ? 'Flashlight off.' : 'Flashlight on.',
        ),
    },
    {
      id: 'alarm',
      label: isAlarmOn ? 'Stop Ring' : 'Ring Alarm',
      icon: Bell,
      color: isAlarmOn ? 'bg-red-600 text-white' : 'bg-slate-800 text-red-400',
      active: isAlarmOn,
      requiresOnline: true,
      onClick: () =>
        onDispatchCommand(
          isAlarmOn ? 'stop_ring' : 'ring',
          {},
          isAlarmOn ? 'Alarm stopped.' : 'Ringing phone…',
        ),
    },
    {
      id: 'snap',
      label: 'Snap Photo',
      icon: Camera,
      color: 'bg-slate-800 text-blue-300',
      active: false,
      requiresOnline: true,
      onClick: onCapturePhoto,
    },
    {
      id: 'vibrate',
      label: 'Vibrate',
      icon: Vibrate,
      color: 'bg-slate-800 text-slate-200',
      active: false,
      requiresOnline: true,
      onClick: () => onDispatchCommand('vibrate', { pattern: [240, 90, 240] }, 'Vibration sent.'),
    },
    {
      id: 'youtube',
      label: 'YouTube',
      icon: Video,
      color: 'bg-rose-600 text-white',
      active: false,
      requiresOnline: true,
      onClick: () => onOpenUrl('https://youtube.com'),
    },
    {
      id: 'maps',
      label: 'Maps',
      icon: Globe,
      color: 'bg-teal-600 text-white',
      active: false,
      requiresOnline: true,
      onClick: () => onOpenUrl('https://maps.google.com'),
    },
    {
      id: 'dialer',
      label: 'Dialer',
      icon: Phone,
      color: 'bg-green-600 text-white',
      active: false,
      requiresOnline: true,
      onClick: () => onOpenUrl('tel:'),
    },
    {
      id: 'files',
      label: 'Files',
      icon: FolderOpen,
      color: 'bg-slate-800 text-slate-200',
      active: false,
      requiresOnline: false,
      onClick: () => onSwitchTab('files'),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="relative max-w-[332px] w-full mx-auto">
        <div className="hidden sm:flex flex-col gap-2.5 absolute -left-[5px] top-28 z-10">
          <button
            type="button"
            disabled={!isOnline}
            onClick={() => onDispatchCommand('vibrate', { pattern: [220, 80, 220] }, 'Vibration sent.')}
            title="Hardware button: Vibrate phone"
            aria-label="Hardware vibrate button"
            className="w-[5px] h-10 rounded-l bg-slate-600 hover:bg-blue-500 disabled:opacity-40 transition-colors"
          />
          <button
            type="button"
            disabled={!isOnline}
            onClick={() =>
              onDispatchCommand(
                isTorchOn ? 'torch_off' : 'torch_on',
                {},
                isTorchOn ? 'Flashlight off.' : 'Flashlight on.',
              )
            }
            title="Hardware button: Toggle flashlight"
            aria-label="Hardware flashlight button"
            className={`w-[5px] h-10 rounded-l transition-colors disabled:opacity-40 ${
              isTorchOn ? 'bg-amber-400' : 'bg-slate-600 hover:bg-amber-400'
            }`}
          />
        </div>

        <button
          type="button"
          disabled={!isOnline}
          onClick={() =>
            onDispatchCommand(
              isStandby ? 'standby_off' : 'standby_on',
              {},
              isStandby ? 'Waking phone screen.' : 'Phone set to Always-On standby.',
            )
          }
          title={isStandby ? 'Wake phone screen' : 'Lock into Always-On standby'}
          aria-label="Hardware power standby button"
          className={`hidden sm:block absolute -right-[5px] top-36 z-10 w-[5px] h-14 rounded-r transition-colors disabled:opacity-40 ${
            isStandby ? 'bg-blue-500' : 'bg-slate-600 hover:bg-blue-500'
          }`}
        />

        <div className="rounded-[2.85rem] p-[10px] bg-gradient-to-b from-slate-700 via-slate-800 to-slate-900 shadow-2xl ring-1 ring-slate-950/30 dark:ring-white/10">
          <div
            ref={videoContainerRef}
            className="relative rounded-[2.25rem] bg-slate-950 text-white overflow-hidden flex flex-col aspect-[9/17] border border-slate-900 select-none"
          >
            <div className="relative z-20 px-5 pt-3 pb-2 flex items-center justify-between text-[11px] font-medium text-slate-200 bg-gradient-to-b from-black/75 to-transparent shrink-0">
              <span className="font-mono tabular-nums">{phoneClock}</span>
              <div className="w-20 h-4.5 rounded-full bg-black border border-slate-800/80 flex items-center justify-end px-2">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    streamStatus === 'connected'
                      ? 'bg-emerald-400'
                      : isOnline
                        ? 'bg-blue-400'
                        : 'bg-slate-600'
                  }`}
                />
              </div>
              <div className="flex items-center gap-1.5 font-mono tabular-nums">
                <Wifi className="w-3 h-3 text-slate-300" />
                {batteryLevel !== null && batteryLevel !== undefined ? (
                  <span className="inline-flex items-center gap-0.5">
                    {batteryCharging ? (
                      <BatteryCharging className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Battery className="w-3.5 h-3.5 text-slate-300" />
                    )}
                    {batteryLevel}%
                  </span>
                ) : (
                  <span>{isOnline ? 'ON' : 'OFF'}</span>
                )}
              </div>
            </div>

            <div
              onPointerDown={onPointerMove}
              onPointerMove={(e) => {
                if (e.buttons === 1) onPointerMove(e);
              }}
              className="relative flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted={videoMuted}
                style={{ transform: `scale(${zoomLevel})` }}
                className={`w-full h-full object-cover transition-transform duration-150 cursor-crosshair ${
                  streamStatus === 'connected' ? 'block' : 'hidden'
                }`}
              />

              {streamStatus === 'connected' && (
                <div
                  className="absolute inset-x-0 bottom-0 z-20 p-3 bg-gradient-to-t from-black/90 via-black/65 to-transparent space-y-2.5"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-2">
                    <ZoomIn className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                    <input
                      type="range"
                      min={1}
                      max={4}
                      step={0.2}
                      value={zoomLevel}
                      onChange={(e) => onZoomChange(Number(e.target.value))}
                      aria-label="Camera zoom"
                      className="flex-1 accent-blue-500 h-1"
                    />
                    <span className="font-mono text-[11px] text-slate-200 tabular-nums w-8 text-right">
                      {zoomLevel.toFixed(1)}x
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={onCapturePhoto}
                        title="Snap photo to Gallery"
                        className="p-2 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
                      >
                        <Camera className="w-3.5 h-3.5" />
                      </button>
                      {streamKind !== 'screen' && (
                        <button
                          type="button"
                          onClick={onFlipCamera}
                          title="Flip camera"
                          className="p-2 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchCommand(
                            isRecording ? 'camera_record_stop' : 'camera_record_start',
                            {},
                            isRecording ? 'Saving recorded clip…' : 'Recording clip…',
                          )
                        }
                        title={isRecording ? 'Stop & save clip' : 'Record video clip'}
                        className={`p-2 rounded-lg transition-colors ${
                          isRecording ? 'bg-red-600 text-white' : 'bg-white/15 hover:bg-white/25 text-white'
                        }`}
                      >
                        {isRecording ? <Square className="w-3.5 h-3.5" /> : <Circle className="w-3.5 h-3.5 text-red-400" />}
                      </button>
                      <button
                        type="button"
                        onClick={onToggleMuted}
                        title={videoMuted ? 'Unmute audio' : 'Mute audio'}
                        className="p-2 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
                      >
                        {videoMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={onToggleFullscreen}
                        title="Fullscreen"
                        className="p-2 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={onStopStream}
                      className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium transition-colors whitespace-nowrap"
                    >
                      Stop
                    </button>
                  </div>
                </div>
              )}

              {streamStatus !== 'connected' && (
                <div className="flex-1 flex flex-col justify-between p-4 bg-gradient-to-b from-slate-900 via-[#0B1221] to-slate-950">
                  {streamStatus === 'waiting' ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 px-4">
                      <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
                        <Camera className="w-6 h-6 text-blue-400" />
                      </div>
                      <p className="text-sm font-medium text-slate-100">
                        Opening {streamKind === 'screen' ? 'phone screen' : 'camera'}…
                      </p>
                      <button
                        type="button"
                        onClick={onStopStream}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : isStandby ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 bg-black/70 -m-4 p-6">
                      <Moon className="w-7 h-7 text-blue-400" />
                      <div className="font-mono text-4xl font-semibold tracking-tight text-white tabular-nums">
                        {phoneClock}
                      </div>
                      <p className="text-xs text-slate-400">
                        {selectedPhone?.name} is in Always-On Standby
                      </p>
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => onDispatchCommand('standby_off', {}, 'Waking phone screen.')}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white disabled:opacity-40"
                      >
                        Wake screen
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="pt-1 pb-2 flex items-baseline justify-between gap-2">
                        <div>
                          <div className="font-display text-2xl font-semibold tracking-tight text-white tabular-nums">
                            {phoneClock}
                          </div>
                          <div className="text-[11px] text-slate-400">{phoneDate}</div>
                        </div>
                        <div className="text-right">
                          <div className="text-xs font-medium text-slate-200 truncate max-w-[125px]">
                            {selectedPhone?.name || 'No phone'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {isOnline ? 'Ready' : 'Offline'}
                          </div>
                        </div>
                      </div>

                      <div
                        className="grid grid-cols-3 gap-x-2.5 gap-y-3 my-auto"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        {appTiles.map((tile) => {
                          const Icon = tile.icon;
                          const disabled = tile.requiresOnline && !isOnline;
                          return (
                            <button
                              key={tile.id}
                              type="button"
                              disabled={disabled}
                              onClick={tile.onClick}
                              className="flex flex-col items-center gap-1.5 group disabled:opacity-40"
                            >
                              <span
                                className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-md transition-transform group-hover:scale-105 group-active:scale-95 ${
                                  tile.color
                                } ${tile.active ? 'ring-2 ring-white' : ''}`}
                              >
                                <Icon className="w-5 h-5" />
                              </span>
                              <span className="text-[11px] font-medium text-slate-300 leading-tight truncate max-w-full">
                                {tile.label}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="pt-2 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                        <span>Tap app icon or click anywhere to point</span>
                        {pointerDot && (
                          <button
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={onClearPointer}
                            className="text-blue-400 hover:underline shrink-0"
                          >
                            Clear dot
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {pointerDot && (
                <span
                  className="absolute z-30 w-4 h-4 -ml-2 -mt-2 rounded-full bg-blue-500 ring-4 ring-blue-500/35 pointer-events-none transition-transform duration-75"
                  style={{ left: `${pointerDot.x}%`, top: `${pointerDot.y}%` }}
                />
              )}
            </div>

            <div className="relative z-20 h-11 px-6 bg-black/90 border-t border-slate-900 flex items-center justify-around shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (streamStatus !== 'idle') onStopStream();
                  else onClearPointer();
                }}
                aria-label="Phone Back button"
                className="w-10 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (streamStatus !== 'idle') onStopStream();
                  if (isStandby && isOnline) onDispatchCommand('standby_off');
                }}
                aria-label="Phone Home button"
                className="w-14 h-8 flex items-center justify-center rounded-lg hover:bg-white/10 transition-colors"
              >
                <span className="w-10 h-1 rounded-full bg-slate-400" />
              </button>
              <button
                type="button"
                onClick={() => onSwitchTab('gallery')}
                aria-label="Open recent gallery captures"
                className="w-10 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              >
                <Square className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {lastSnapshot && (
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Latest snapshot (saved to Gallery)
            </span>
            <a
              href={lastSnapshot}
              download={`relaydeck-snapshot-${Date.now()}.png`}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              <Download className="w-3.5 h-3.5" />
              Download PNG
            </a>
          </div>
          <img
            src={lastSnapshot}
            alt="Captured snapshot from mobile phone camera"
            className="w-full max-h-44 object-cover rounded-lg border border-slate-200 dark:border-slate-800"
          />
        </div>
      )}
    </div>
  );
}
