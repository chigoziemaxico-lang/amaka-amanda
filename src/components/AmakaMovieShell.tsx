// AMAKA MOVIE — MovieBox-Style Cinema Shell & Full-Screen Player
// Safeguards: SG-12, SG-13, SG-14, SG-15, SG-16, SG-17, SG-18, SG-19, SG-20, SG-21,
// SG-22, SG-26, SG-31, SG-33, SG-34, SG-35, SG-36, SG-37, SG-38, SG-39, SG-40, SG-43

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import type { CatalogRail, MediaItem, PlaybackState, QualityTier, StreamSource } from '../types/playback';

interface AmakaMovieShellProps {
  hero?: MediaItem;
  rails: CatalogRail[];
  profileId?: string;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const TIER_HEIGHT_MAP: Record<QualityTier, number> = {
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
  '2K': 1440,
  '4K': 2160,
};

function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function sanitizeCaptionText(raw: string): string {
  return raw.replace(/<[^>]*>/g, '').replace(/\r/g, '').trim();
}

function isSafeHttps(url?: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

class PlayerErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset?: () => void },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode; onReset?: () => void }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Player crashed unexpectedly.' };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" className="flex h-full min-h-[320px] flex-col items-center justify-center gap-4 bg-[#0B0C0E] p-6 text-center text-[#EAE6DC]">
          <p className="text-lg font-medium text-[#D4AF37]">AMAKA MOVIE Player Recovery</p>
          <p className="max-w-md text-sm text-[#A6A195]">{this.state.message}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, message: '' });
              this.props.onReset?.();
            }}
            className="rounded-lg border border-[#D4AF37] bg-[#1D2026] px-4 py-2 text-sm font-medium text-[#EAE6DC] focus:outline-none focus:ring-2 focus:ring-[#E8D38D]"
          >
            Retry Player
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function AmakaLogoMark() {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true" className="shrink-0 motion-safe:animate-pulse">
        <defs>
          <linearGradient id="amakaGold" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#8F7324" />
            <stop offset="50%" stopColor="#E8D38D" />
            <stop offset="100%" stopColor="#D4AF37" />
          </linearGradient>
        </defs>
        <path d="M16 2L20 12L30 16L20 20L16 30L12 20L2 16L12 12L16 2Z" fill="url(#amakaGold)" />
      </svg>
      <span className="text-lg font-semibold tracking-[0.18em] text-[#E8D38D]">AMAKA MOVIE</span>
    </div>
  );
}

export function AmakaMovieShell({ hero, rails, profileId = 'default' }: AmakaMovieShellProps) {
  const [selectedItem, setSelectedItem] = useState<MediaItem | null>(hero ?? rails[0]?.items[0] ?? null);
  const [activeMedia, setActiveMedia] = useState<MediaItem | null>(null);
  const [sourceIndex, setSourceIndex] = useState(0);
  const [playbackState, setPlaybackState] = useState<PlaybackState>('idle');
  const [errorText, setErrorText] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [volume, setVolume] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('amaka_volume'));
      return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 0.9;
    } catch {
      return 0.9;
    }
  });
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [availableTiers, setAvailableTiers] = useState<QualityTier[]>([]);
  const [selectedTier, setSelectedTier] = useState<QualityTier | 'auto'>('auto');
  const [activeCaptionId, setActiveCaptionId] = useState('off');
  const [activeAudioId, setActiveAudioId] = useState('');
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine);

  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const objectUrlsRef = useRef<string[]>([]);

  const activeSource: StreamSource | null = useMemo(() => (activeMedia?.sources ?? [])[sourceIndex] ?? null, [activeMedia, sourceIndex]);
  const resumeKey = activeMedia ? `amaka_resume:${profileId}:${activeMedia.id}` : '';

  const persistResume = useCallback((pos: number, dur: number) => {
    if (!resumeKey || !Number.isFinite(pos) || pos < 3) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      try {
        localStorage.setItem(resumeKey, JSON.stringify({ positionSec: pos, durationSec: dur, updatedAt: Date.now() }));
      } catch { /* quota safe */ }
    }, 1500);
  }, [resumeKey]);

  const scheduleHideControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      const focused = playerShellRef.current?.contains(document.activeElement);
      if (!focused && isPlaying) setControlsVisible(false);
    }, 3200);
  }, [isPlaying]);

  useEffect(() => {
    const onOnline = () => { setIsOnline(true); if (playbackState === 'offline') setPlaybackState('retrying'); };
    const onOffline = () => { setIsOnline(false); setPlaybackState('offline'); };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); };
  }, [playbackState]);

  useEffect(() => {
    try { localStorage.setItem('amaka_volume', String(Math.min(1, Math.max(0, volume)))); } catch { /* ignore */ }
    if (videoRef.current) {
      videoRef.current.volume = Math.min(1, Math.max(0, volume));
      videoRef.current.muted = muted;
    }
  }, [volume, muted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!activeMedia || !activeSource || !video) return;
    if (!isSafeHttps(activeSource.url)) {
      setPlaybackState('error');
      setErrorText('Blocked non-HTTPS media source.');
      return;
    }
    setPlaybackRate(1);
    video.playbackRate = 1;
    setPlaybackState(isOnline ? 'loading' : 'offline');
    setErrorText('');
    setAvailableTiers(activeSource.availableTiers ?? []);
    setSelectedTier('auto');
    setActiveAudioId(activeSource.audioTracks?.[0]?.id ?? '');

    if (hlsRef.current) { hlsRef.current.destroy(); hlsRef.current = null; }

    const restorePosition = () => {
      try {
        const raw = localStorage.getItem(resumeKey);
        if (!raw) return;
        const parsed = JSON.parse(raw) as { positionSec?: number };
        if (typeof parsed.positionSec === 'number' && parsed.positionSec > 3) video.currentTime = parsed.positionSec;
      } catch { /* ignore */ }
    };

    if (activeSource.type === 'hls' && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: Boolean(activeSource.isLive) });
      hlsRef.current = hls;
      hls.loadSource(activeSource.url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const heights = new Set(data.levels.map((l) => l.height));
        const realTiers = (Object.keys(TIER_HEIGHT_MAP) as QualityTier[]).filter((tier) =>
          Array.from(heights).some((h) => h >= TIER_HEIGHT_MAP[tier])
        );
        setAvailableTiers(realTiers.length ? realTiers : activeSource.availableTiers);
        restorePosition();
        setPlaybackState('ready');
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) { setPlaybackState('retrying'); hls.startLoad(); }
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { setPlaybackState('retrying'); hls.recoverMediaError(); }
        else {
          hls.destroy(); hlsRef.current = null;
          if ((activeMedia.sources?.length ?? 0) > sourceIndex + 1) setSourceIndex((i) => i + 1);
          else { setPlaybackState('error'); setErrorText('Stream playback failed and no fallback source remained.'); }
        }
      });
    } else {
      video.src = activeSource.url;
      video.onloadedmetadata = () => { restorePosition(); setPlaybackState('ready'); };
      video.onerror = () => {
        if ((activeMedia.sources?.length ?? 0) > sourceIndex + 1) setSourceIndex((i) => i + 1);
        else { setPlaybackState('error'); setErrorText('Unable to load MP4 source.'); }
      };
    }

    return () => {
      if (hlsRef.current) { hlsRef.current.destroy(); hlsRef.current = null; }
      video.pause();
      objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      objectUrlsRef.current = [];
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [activeMedia, activeSource, isOnline, resumeKey, sourceIndex]);

  const handleTierChange = (tier: QualityTier | 'auto') => {
    setSelectedTier(tier);
    const hls = hlsRef.current;
    if (!hls) return;
    if (tier === 'auto') { hls.currentLevel = -1; return; }
    const idx = hls.levels.findIndex((lvl) => lvl.height >= TIER_HEIGHT_MAP[tier]);
    if (idx >= 0) hls.currentLevel = idx;
  };

  const toggleFullscreen = async () => {
    const el = playerShellRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> }) | null;
    const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> };
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        if (el.requestFullscreen) await el.requestFullscreen();
        else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
      } else {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      }
    } catch { /* guard */ }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const video = videoRef.current;
    if (!video || !activeMedia) return;
    scheduleHideControls();
    switch (e.key.toLowerCase()) {
      case ' ': case 'k': e.preventDefault(); if (video.paused) void video.play(); else video.pause(); break;
      case 'arrowright': video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10); break;
      case 'arrowleft': video.currentTime = Math.max(0, video.currentTime - 10); break;
      case 'arrowup': setVolume((v) => Math.min(1, +(v + 0.1).toFixed(2))); break;
      case 'arrowdown': setVolume((v) => Math.max(0, +(v - 0.1).toFixed(2))); break;
      case 'f': void toggleFullscreen(); break;
      case 'm': setMuted((m) => !m); break;
      case 'escape': setActiveMedia(null); setPlaybackState('idle'); break;
      default: break;
    }
  };

  const heroItem = hero ?? selectedItem ?? rails[0]?.items[0] ?? null;

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#EAE6DC] font-sans">
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[#1D2026] bg-[#0B0C0E]/90 px-6 py-4 backdrop-blur">
        <AmakaLogoMark />
        <span className={isOnline ? 'text-xs text-[#D4AF37]' : 'text-xs text-red-400'}>{isOnline ? 'ONLINE' : 'OFFLINE'}</span>
      </header>
      {heroItem && (
        <section className="relative overflow-hidden border-b border-[#1D2026] bg-[#14161A]">
          <div className="aspect-[21/9] max-h-[460px] w-full">
            {isSafeHttps(heroItem.backdropUrl) && (
              <img src={heroItem.backdropUrl} alt={heroItem.title} className="h-full w-full object-cover opacity-50" />
            )}
          </div>
          <div className="absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-[#0B0C0E] via-[#0B0C0E]/55 to-transparent p-8">
            <h1 className="text-3xl font-semibold tracking-tight text-[#EAE6DC]">{heroItem.title}</h1>
            <p className="mt-2 max-w-2xl text-sm text-[#A6A195] line-clamp-3">{heroItem.overview}</p>
            <div className="mt-5 flex items-center gap-3">
              <button type="button" onClick={() => { setSourceIndex(0); setActiveMedia(heroItem); }} className="rounded-lg bg-[#D4AF37] px-5 py-2.5 text-sm font-semibold text-[#0B0C0E] hover:bg-[#E8D38D] focus:outline-none focus:ring-2 focus:ring-[#E8D38D]">Play</button>
              <button type="button" onClick={() => setSelectedItem(heroItem)} className="rounded-lg border border-[#8F7324] bg-[#1D2026] px-4 py-2.5 text-sm text-[#EAE6DC] focus:outline-none focus:ring-2 focus:ring-[#E8D38D]">Details</button>
            </div>
          </div>
        </section>
      )}
      <main className="space-y-8 px-6 py-8">
        {rails.map((rail) => (
          <section key={rail.id} aria-label={rail.title}>
            <h2 className="mb-3 text-base font-medium tracking-wide text-[#E8D38D]">{rail.title}</h2>
            <div className="flex gap-4 overflow-x-auto pb-2">
              {rail.items.map((item) => (
                <button key={item.id} type="button" onClick={() => { setSelectedItem(item); setSourceIndex(0); setActiveMedia(item); }} className="group w-40 shrink-0 rounded-lg text-left focus:outline-none focus:ring-2 focus:ring-[#D4AF37]">
                  <div className="aspect-[2/3] w-full overflow-hidden rounded-lg bg-[#1D2026]">
                    {isSafeHttps(item.posterUrl) ? (
                      <img src={item.posterUrl} alt={item.title} className="h-full w-full object-cover transition-transform group-hover:scale-105" />
                    ) : (
                      <div className="flex h-full items-center justify-center p-2 text-center text-xs text-[#A6A195]">{item.title}</div>
                    )}
                  </div>
                  <p className="mt-2 truncate text-sm text-[#EAE6DC]">{item.title}</p>
                  <p className="text-xs text-[#A6A195] tabular-nums">{item.year ?? ''}</p>
                </button>
              ))}
            </div>
          </section>
        ))}
      </main>
      {activeMedia && (
        <div ref={playerShellRef} tabIndex={0} onKeyDown={handleKeyDown} onMouseMove={scheduleHideControls} className="fixed inset-0 z-50 flex flex-col bg-[#0B0C0E] focus:outline-none">
          <PlayerErrorBoundary onReset={() => setPlaybackState('idle')}>
            <div className="relative flex-1 bg-black">
              <video
                ref={videoRef}
                className="h-full w-full object-contain"
                playsInline
                controls={false}
                onPlay={() => { setIsPlaying(true); setPlaybackState('ready'); }}
                onPause={() => setIsPlaying(false)}
                onWaiting={() => setPlaybackState('loading')}
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  if (!isScrubbing) setCurrentTime(v.currentTime);
                  const d = Number.isFinite(v.duration) ? v.duration : 0;
                  setDuration(d);
                  if (v.buffered.length > 0) setBufferedEnd(v.buffered.end(v.buffered.length - 1));
                  persistResume(v.currentTime, d);
                }}
              >
                {(activeSource?.captions ?? []).map((track) => (
                  <track key={track.id} kind="subtitles" label={sanitizeCaptionText(track.label)} srcLang={track.lang} src={isSafeHttps(track.src) ? track.src : undefined} default={activeCaptionId === track.id} />
                ))}
              </video>
              {(playbackState === 'loading' || playbackState === 'retrying') && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm text-[#E8D38D]">{playbackState === 'retrying' ? 'Reconnecting stream…' : 'Loading…'}</div>
              )}
              {playbackState === 'error' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center">
                  <p className="text-sm text-[#EAE6DC]">{errorText || 'Playback error.'}</p>
                  <button type="button" onClick={() => setActiveMedia(null)} className="rounded border border-[#D4AF37] px-4 py-1.5 text-xs text-[#E8D38D]">Close</button>
                </div>
              )}
              <div className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B0C0E] to-transparent p-4 transition-opacity ${controlsVisible ? 'opacity-100' : 'opacity-0'}`}>
                <div className="relative mb-3 h-1.5 w-full rounded bg-[#1D2026]">
                  <div className="absolute inset-y-0 left-0 rounded bg-[#8F7324]/60" style={{ width: duration > 0 ? `${Math.min(100, (bufferedEnd / duration) * 100)}%` : '0%' }} />
                  <input aria-label="Seek timeline" type="range" min={0} max={duration > 0 ? duration : 0} value={currentTime} onMouseDown={() => setIsScrubbing(true)} onMouseUp={() => setIsScrubbing(false)} onChange={(e) => { const val = Number(e.target.value); setCurrentTime(val); if (videoRef.current) videoRef.current.currentTime = val; }} className="absolute inset-0 w-full cursor-pointer opacity-80 accent-[#D4AF37]" />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3">
                    <button type="button" onClick={() => { const v = videoRef.current; if (!v) return; if (v.paused) void v.play(); else v.pause(); }} className="rounded bg-[#D4AF37] px-3 py-1.5 font-semibold text-[#0B0C0E]">{isPlaying ? 'Pause' : 'Play'}</button>
                    <span className="tabular-nums text-[#EAE6DC]">{formatTimecode(currentTime)} / {activeSource?.isLive ? 'LIVE' : formatTimecode(duration)}</span>
                    <button type="button" onClick={() => setMuted((m) => !m)} className="rounded border border-[#1D2026] px-2 py-1 text-[#EAE6DC]">{muted ? 'Muted' : `${Math.round(volume * 100)}%`}</button>
                    <input aria-label="Volume" type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={(e) => setVolume(Math.min(1, Math.max(0, Number(e.target.value))))} className="w-20 accent-[#D4AF37]" />
                  </div>
                  <div className="flex items-center gap-2">
                    <select aria-label="Quality tier" value={selectedTier} onChange={(e) => handleTierChange(e.target.value as QualityTier | 'auto')} className="rounded bg-[#1D2026] px-2 py-1 text-[#EAE6DC]">
                      <option value="auto">Auto</option>
                      {availableTiers.map((tier) => <option key={tier} value={tier}>{tier}</option>)}
                    </select>
                    <select aria-label="Playback speed" value={playbackRate} onChange={(e) => { const next = Math.min(2, Math.max(0.5, Number(e.target.value))); setPlaybackRate(next); if (videoRef.current) videoRef.current.playbackRate = next; }} className="rounded bg-[#1D2026] px-2 py-1 text-[#EAE6DC] tabular-nums">
                      {SPEED_OPTIONS.map((spd) => <option key={spd} value={spd}>{spd}x</option>)}
                    </select>
                    {(activeSource?.captions?.length ?? 0) > 0 && (
                      <select aria-label="Captions" value={activeCaptionId} onChange={(e) => setActiveCaptionId(e.target.value)} className="rounded bg-[#1D2026] px-2 py-1 text-[#EAE6DC]">
                        <option value="off">CC Off</option>
                        {activeSource?.captions?.map((t) => <option key={t.id} value={t.id}>{sanitizeCaptionText(t.label)}</option>)}
                      </select>
                    )}
                    {(activeSource?.audioTracks?.length ?? 0) > 1 && (
                      <select aria-label="Audio track" value={activeAudioId} onChange={(e) => setActiveAudioId(e.target.value)} className="rounded bg-[#1D2026] px-2 py-1 text-[#EAE6DC]">
                        {activeSource?.audioTracks?.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                      </select>
                    )}
                    <button type="button" onClick={() => void toggleFullscreen()} className="rounded border border-[#8F7324] px-2.5 py-1 text-[#E8D38D]">Fullscreen</button>
                    <button type="button" onClick={() => setActiveMedia(null)} className="rounded border border-[#1D2026] px-2.5 py-1 text-[#A6A195]">Exit</button>
                  </div>
                </div>
              </div>
            </div>
          </PlayerErrorBoundary>
        </div>
      )}
    </div>
  );
}
