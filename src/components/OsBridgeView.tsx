import { useState } from 'react';
import { Check, Copy, Terminal, Smartphone, ShieldCheck } from 'lucide-react';

interface SnippetBlockProps {
  title: string;
  description: string;
  code: string;
}

function SnippetBlock({ title, description, code }: SnippetBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
      <div className="px-5 py-4 flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{description}</p>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-4 bg-slate-950 text-slate-200 font-mono text-xs leading-relaxed overflow-x-auto">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function OsBridgeView() {
  return (
    <div className="max-w-4xl space-y-8">
      <div>
        <h2 className="text-2xl font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
          Full OS bridge guide
        </h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
          RelayDeck gives you instant browser-based control right now — camera streaming, screen sharing, alarm, voice messages, clipboard sync, file drop, and link launching — without installing any app. Because mobile browsers sandbox OS-level taps and locked-screen access, use the optional bridges below when you also need full unattended Android or iOS system control over the internet.
        </p>
      </div>

      <div className="grid sm:grid-cols-2 gap-6">
        <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <Smartphone className="w-4.5 h-4.5" />
          </div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Works right now in browser
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Pair any Android or iPhone in seconds using the QR code. Control flashlight, alarm ring, vibration, camera feed, screen share, clipboard, voice broadcast, URLs, and two-way files from anywhere.
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center">
            <ShieldCheck className="w-4.5 h-4.5" />
          </div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Requires native bridge
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Unlocking the lock screen, sending hardware taps/swipes into third-party apps (like WhatsApp or Settings), or reading SMS in the background requires Android ADB or Apple device management permissions.
          </p>
        </div>
      </div>

      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-slate-500 dark:text-slate-400" />
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            01. Android full screen & touch control anywhere (Tailscale + scrcpy)
          </h3>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          Install Tailscale on both your laptop and Android phone to give them a private encrypted IP over mobile data or any Wi-Fi network. Then connect once via USB to enable wireless ADB and mirror/control the entire phone with mouse and keyboard.
        </p>

        <div className="space-y-4">
          <SnippetBlock
            title="Enable wireless ADB on Android (one-time via USB)"
            description="Run this on your laptop with USB debugging enabled in Android Developer Options."
            code={`adb tcpip 5555\nadb connect <ANDROID_TAILSCALE_IP>:5555`}
          />
          <SnippetBlock
            title="Mirror and control your phone from anywhere"
            description="Streams low-latency video with full mouse taps, swipes, and laptop keyboard input."
            code={`scrcpy --tcpip=<ANDROID_TAILSCALE_IP>:5555 --turn-screen-off --stay-awake`}
          />
        </div>
      </section>

      <section className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          02. iPhone quick automations (Shortcuts URL trigger)
        </h3>
        <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          On iOS, you can launch any custom Shortcut directly from the RelayDeck Remote tab using the <span className="font-mono text-xs text-slate-800 dark:text-slate-200">shortcuts://</span> scheme or open deep links for Maps, Phone, SMS, and web apps without third-party agents.
        </p>
      </section>
    </div>
  );
}
