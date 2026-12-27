import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink } from 'lucide-react';

interface QrCodeCardProps {
  roomCode: string;
  compact?: boolean;
}

export function QrCodeCard({ roomCode, compact = false }: QrCodeCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const companionUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?mode=phone&code=${encodeURIComponent(roomCode)}`
      : '';

  useEffect(() => {
    let cancelled = false;
    if (!companionUrl) return;
    QRCode.toDataURL(companionUrl, {
      width: 280,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [companionUrl]);

  const copyText = async (value: string, type: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(value);
      if (type === 'link') {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 1800);
      } else {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 1800);
      }
    } catch {
      // Clipboard API fallback omitted silently
    }
  };

  return (
    <div className={`flex flex-col ${compact ? 'gap-4' : 'sm:flex-row sm:items-center gap-6'}`}>
      <div className="shrink-0 w-44 h-44 bg-white border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 flex items-center justify-center mx-auto sm:mx-0">
        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt={`QR code to pair mobile phone with room ${roomCode}`}
            className="w-full h-full object-contain rounded-md"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="w-full h-full bg-slate-100 rounded-md animate-pulse" />
        )}
      </div>

      <div className="flex-1 min-w-0 space-y-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Pairing code
          </p>
          <div className="mt-1 flex items-center gap-3">
            <span className="font-mono text-3xl font-semibold tracking-[0.2em] text-slate-900 dark:text-slate-100 tabular-nums select-all">
              {roomCode}
            </span>
            <button
              type="button"
              onClick={() => copyText(roomCode, 'code')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCode ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          Scan this code with your phone camera, or open the companion link on your phone to connect over the internet.
        </p>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => copyText(companionUrl, 'link')}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            {copiedLink ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4" />}
            {copiedLink ? 'Link copied' : 'Copy phone link'}
          </button>
          <a
            href={companionUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-4 h-4" />
            Open companion tab
          </a>
        </div>
      </div>
    </div>
  );
}
