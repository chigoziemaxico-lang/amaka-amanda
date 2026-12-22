// AMAKA MOVIE — Strict Playback & Catalog Contracts
// Safeguards: SG-09, SG-10, SG-13, SG-19, SG-27, SG-33, SG-46

export type QualityTier = '480p' | '720p' | '1080p' | '2K' | '4K';

export type PlaybackState =
  | 'idle'
  | 'loading'
  | 'empty'
  | 'optimistic'
  | 'ready'
  | 'retrying'
  | 'offline'
  | 'error';

export type ProviderName = 'tmdb' | 'omdb' | 'tvmaze' | 'watchmode' | 'trakt' | 'proxy';

export interface NormalizedIds {
  tmdbId?: string;
  imdbId?: string;
  tvmazeId?: string;
  watchmodeId?: string;
  traktSlug?: string;
}

export interface ProxyRangeHeaders {
  Range?: string;
  Accept?: string;
  'Accept-Ranges'?: 'bytes';
  'Content-Range'?: string;
  'Content-Type'?: string;
  'Referrer-Policy'?: 'strict-origin-when-cross-origin' | 'no-referrer';
}

export interface CaptionTrack {
  id: string;
  label: string;
  lang: string;
  src: string;
  format: 'vtt' | 'srt';
  default?: boolean;
}

export interface AudioTrackOption {
  id: string;
  label: string;
  lang: string;
}

export interface StreamSource {
  id: string;
  url: string;
  type: 'hls' | 'mp4';
  availableTiers: QualityTier[];
  captions?: CaptionTrack[];
  audioTracks?: AudioTrackOption[];
  isLive?: boolean;
}

export interface ProviderErrorEnvelope {
  code: string;
  provider: ProviderName;
  retryable: boolean;
  message: string;
  status?: number;
}

export interface DiagnosticSnapshot {
  error: string;
  origin: string;
  impact: string;
  fix: string;
  timestamp: string;
}

export interface MediaItem {
  id: string;
  ids: NormalizedIds;
  title: string;
  subtitle?: string;
  overview: string;
  year?: number;
  runtimeMinutes?: number;
  rating?: number;
  genres: string[];
  kind: 'movie' | 'series';
  posterUrl?: string;
  backdropUrl?: string;
  sources?: StreamSource[];
}

export interface CatalogRail {
  id: string;
  title: string;
  items: MediaItem[];
}

export interface ResumeRecord {
  mediaId: string;
  profileId: string;
  positionSec: number;
  durationSec: number;
  updatedAt: number;
}
