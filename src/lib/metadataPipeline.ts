// AMAKA MOVIE — Server/Edge-Safe Metadata Pipeline
// Metadata APIs return IDs and availability, not guaranteed direct 4K stream URLs.
// Stream manifests resolve only via NEXT_PUBLIC_STREAM_PROXY_BASE.
// Safeguards: SG-01, SG-02, SG-03, SG-04, SG-06, SG-07, SG-08, SG-09, SG-10,
// SG-11, SG-23, SG-24, SG-25, SG-27, SG-31, SG-32, SG-41, SG-42, SG-43, SG-44, SG-45, SG-46

import type {
  DiagnosticSnapshot,
  MediaItem,
  NormalizedIds,
  ProviderErrorEnvelope,
  ProviderName,
  ProxyRangeHeaders,
  StreamSource,
} from '../types/playback';

const DEFAULT_TIMEOUT_MS = 6500;
const MAX_RETRIES = 2;
const CB_THRESHOLD = 3;
const CB_COOLDOWN_MS = 30_000;
const CACHE_TTL_MS = 5 * 60_000;
const LRU_MAX_ENTRIES = 64;

interface EnvConfig {
  TMDB_API_KEY?: string;
  OMDB_API_KEY?: string;
  TVMAZE_API_KEY?: string;
  WATCHMODE_API_KEY?: string;
  TRAKT_CLIENT_ID?: string;
  NEXT_PUBLIC_STREAM_PROXY_BASE?: string;
}

interface CircuitState {
  failures: number;
  openUntil: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const circuits = new Map<ProviderName, CircuitState>();
const inFlight = new Map<string, Promise<unknown>>();
const lruCache = new Map<string, CacheEntry<unknown>>();

export const PROVIDER_ORDER: readonly ProviderName[] = [
  'tmdb',
  'omdb',
  'tvmaze',
  'watchmode',
  'trakt',
] as const;

export function redactSecrets(input: string): string {
  return input
    .replace(/(api_?key|token|authorization|secret|bearer)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

export function sanitizeExternalText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[<>]/g, '').replace(/\u0000/g, '').trim().slice(0, 1200);
}

export function isAllowedHttpsUrl(url?: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function makeDiagnostic(
  error: string,
  origin: string,
  impact: string,
  fix: string
): DiagnosticSnapshot {
  return {
    error: redactSecrets(error),
    origin,
    impact,
    fix,
    timestamp: new Date().toISOString(),
  };
}

export function buildProxyHeaders(rangeHeader?: string): ProxyRangeHeaders {
  const headers: ProxyRangeHeaders = {
    Accept: 'application/vnd.apple.mpegurl, video/mp4, */*',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
    headers.Range = rangeHeader;
  }
  return headers;
}

function getEnv(): EnvConfig {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  const env = g.process?.env ?? {};
  return {
    TMDB_API_KEY: env.TMDB_API_KEY,
    OMDB_API_KEY: env.OMDB_API_KEY,
    TVMAZE_API_KEY: env.TVMAZE_API_KEY,
    WATCHMODE_API_KEY: env.WATCHMODE_API_KEY,
    TRAKT_CLIENT_ID: env.TRAKT_CLIENT_ID,
    NEXT_PUBLIC_STREAM_PROXY_BASE: env.NEXT_PUBLIC_STREAM_PROXY_BASE,
  };
}

function requireEnvKey(provider: ProviderName, keyName: keyof EnvConfig): string {
  const value = getEnv()[keyName];
  if (!value || value.includes('your_') || value.trim().length < 4) {
    throw createErrorEnvelope('ENV_MISSING', provider, false, `Missing or template env var: ${keyName}`);
  }
  return value.trim();
}

export function createErrorEnvelope(
  code: string,
  provider: ProviderName,
  retryable: boolean,
  message: string,
  status?: number
): ProviderErrorEnvelope {
  return { code, provider, retryable, message: redactSecrets(message), status };
}

function isCircuitOpen(provider: ProviderName): boolean {
  const st = circuits.get(provider);
  if (!st) return false;
  if (Date.now() > st.openUntil) {
    circuits.set(provider, { failures: 0, openUntil: 0 });
    return false;
  }
  return st.failures >= CB_THRESHOLD;
}

function recordFailure(provider: ProviderName): void {
  const st = circuits.get(provider) ?? { failures: 0, openUntil: 0 };
  const failures = st.failures + 1;
  circuits.set(provider, {
    failures,
    openUntil: failures >= CB_THRESHOLD ? Date.now() + CB_COOLDOWN_MS : 0,
  });
}

function recordSuccess(provider: ProviderName): void {
  circuits.set(provider, { failures: 0, openUntil: 0 });
}

function cacheGet<T>(key: string): T | null {
  const entry = lruCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    lruCache.delete(key);
    return null;
  }
  lruCache.delete(key);
  lruCache.set(key, entry);
  return entry.value as T;
}

function cacheSet<T>(key: string, value: T): void {
  if (lruCache.size >= LRU_MAX_ENTRIES) {
    const oldestKey = lruCache.keys().next().value;
    if (oldestKey) lruCache.delete(oldestKey);
  }
  lruCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 15_000);
  const dateMs = Date.parse(headerVal);
  return Number.isNaN(dateMs) ? null : Math.max(0, Math.min(dateMs - Date.now(), 15_000));
}

async function fetchJsonWithGuard<T>(
  provider: ProviderName,
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  if (!isAllowedHttpsUrl(url)) {
    throw createErrorEnvelope('INVALID_PROTOCOL', provider, false, 'Only https:// URLs are allowed');
  }
  if (isCircuitOpen(provider)) {
    throw createErrorEnvelope('CIRCUIT_OPEN', provider, true, `${provider} circuit breaker open`);
  }

  const cacheKey = `${provider}:${url}`;
  const cached = cacheGet<T>(cacheKey);
  if (cached) return cached;

  const existing = inFlight.get(cacheKey);
  if (existing) return existing as Promise<T>;

  const task = (async () => {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        clearTimeout(timer);
        if (res.status === 429 || res.status >= 500) {
          recordFailure(provider);
          if (attempt < MAX_RETRIES) {
            const retryAfter = parseRetryAfterMs(res.headers.get('Retry-After'));
            const delay = retryAfter ?? 300 * 2 ** attempt + Math.floor(Math.random() * 250);
            await new Promise((r) => setTimeout(r, delay));
            continue;
          }
          throw createErrorEnvelope('HTTP_TRANSIENT', provider, true, `HTTP ${res.status}`, res.status);
        }
        if (!res.ok) {
          throw createErrorEnvelope('HTTP_ERROR', provider, false, `HTTP ${res.status}`, res.status);
        }
        const data = (await res.json()) as T;
        recordSuccess(provider);
        cacheSet(cacheKey, data);
        return data;
      } catch (err) {
        clearTimeout(timer);
        recordFailure(provider);
        if (attempt >= MAX_RETRIES) throw err;
      }
    }
    throw createErrorEnvelope('UNKNOWN', provider, false, 'Exhausted retries');
  })();

  inFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlight.delete(cacheKey);
  }
}

export function mergeMediaItems(base: Partial<MediaItem>, next: Partial<MediaItem>): MediaItem {
  const ids: NormalizedIds = { ...(base.ids ?? {}), ...(next.ids ?? {}) };
  return {
    id: next.id || base.id || ids.tmdbId || ids.imdbId || ids.tvmazeId || 'unknown',
    ids,
    title: sanitizeExternalText(next.title || base.title) || 'Untitled',
    subtitle: sanitizeExternalText(next.subtitle || base.subtitle) || undefined,
    overview: sanitizeExternalText(next.overview || base.overview),
    year: next.year ?? base.year,
    runtimeMinutes: next.runtimeMinutes ?? base.runtimeMinutes,
    rating: next.rating ?? base.rating,
    genres: Array.from(new Set([...(base.genres ?? []), ...(next.genres ?? [])])),
    kind: next.kind ?? base.kind ?? 'movie',
    posterUrl: isAllowedHttpsUrl(next.posterUrl) ? next.posterUrl : base.posterUrl,
    backdropUrl: isAllowedHttpsUrl(next.backdropUrl) ? next.backdropUrl : base.backdropUrl,
    sources: next.sources ?? base.sources,
  };
}

export async function fetchFromTmdb(query: string): Promise<Partial<MediaItem> | null> {
  const key = requireEnvKey('tmdb', 'TMDB_API_KEY');
  const url = `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(query)}`;
  const data = await fetchJsonWithGuard<{ results?: Array<Record<string, unknown>> }>('tmdb', url);
  const first = data?.results?.[0];
  if (!first) return null;
  return {
    ids: { tmdbId: String(first.id ?? '') },
    title: sanitizeExternalText(first.title ?? first.name),
    overview: sanitizeExternalText(first.overview),
    kind: first.media_type === 'tv' ? 'series' : 'movie',
    rating: typeof first.vote_average === 'number' ? first.vote_average : undefined,
    posterUrl: typeof first.poster_path === 'string' ? `https://image.tmdb.org/t/p/w500${first.poster_path}` : undefined,
    backdropUrl: typeof first.backdrop_path === 'string' ? `https://image.tmdb.org/t/p/w1280${first.backdrop_path}` : undefined,
  };
}

export async function fetchFromOmdb(title: string): Promise<Partial<MediaItem> | null> {
  const key = requireEnvKey('omdb', 'OMDB_API_KEY');
  const url = `https://www.omdbapi.com/?apikey=${encodeURIComponent(key)}&t=${encodeURIComponent(title)}`;
  const data = await fetchJsonWithGuard<Record<string, unknown>>('omdb', url);
  if (!data || data.Response === 'False') return null;
  return {
    ids: { imdbId: typeof data.imdbID === 'string' ? data.imdbID : undefined },
    title: sanitizeExternalText(data.Title),
    overview: sanitizeExternalText(data.Plot),
    year: Number(data.Year) || undefined,
    genres: typeof data.Genre === 'string' ? data.Genre.split(',').map((g) => g.trim()).filter(Boolean) : [],
    posterUrl: typeof data.Poster === 'string' && isAllowedHttpsUrl(data.Poster) ? data.Poster : undefined,
  };
}

export async function fetchFromTvMaze(query: string): Promise<Partial<MediaItem> | null> {
  const url = `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`;
  const data = await fetchJsonWithGuard<Array<{ show?: Record<string, unknown> }>>('tvmaze', url);
  const show = data?.[0]?.show;
  if (!show) return null;
  const image = (show.image ?? {}) as { medium?: string; original?: string };
  return {
    ids: { tvmazeId: String(show.id ?? '') },
    title: sanitizeExternalText(show.name),
    overview: sanitizeExternalText(String(show.summary ?? '').replace(/<[^>]+>/g, '')),
    kind: 'series',
    genres: Array.isArray(show.genres) ? show.genres.map(String) : [],
    posterUrl: isAllowedHttpsUrl(image.medium) ? image.medium : undefined,
    backdropUrl: isAllowedHttpsUrl(image.original) ? image.original : undefined,
  };
}

export async function fetchFromWatchmode(query: string): Promise<Partial<MediaItem> | null> {
  const key = requireEnvKey('watchmode', 'WATCHMODE_API_KEY');
  const url = `https://api.watchmode.com/v1/search/?apiKey=${encodeURIComponent(key)}&search_field=name&search_value=${encodeURIComponent(query)}`;
  const data = await fetchJsonWithGuard<{ title_results?: Array<Record<string, unknown>> }>('watchmode', url);
  const hit = data?.title_results?.[0];
  if (!hit) return null;
  return {
    ids: {
      watchmodeId: String(hit.id ?? ''),
      imdbId: typeof hit.imdb_id === 'string' ? hit.imdb_id : undefined,
      tmdbId: hit.tmdb_id ? String(hit.tmdb_id) : undefined,
    },
    title: sanitizeExternalText(hit.name),
    year: typeof hit.year === 'number' ? hit.year : undefined,
  };
}

export async function fetchFromTrakt(query: string): Promise<Partial<MediaItem> | null> {
  const clientId = requireEnvKey('trakt', 'TRAKT_CLIENT_ID');
  const url = `https://api.trakt.tv/search/movie,show?query=${encodeURIComponent(query)}`;
  const data = await fetchJsonWithGuard<Array<Record<string, unknown>>>('trakt', url, {
    headers: { 'trakt-api-version': '2', 'trakt-api-key': clientId },
  });
  const first = data?.[0];
  const node = (first?.movie ?? first?.show) as Record<string, unknown> | undefined;
  const ids = (node?.ids ?? {}) as Record<string, unknown>;
  if (!node) return null;
  return {
    ids: {
      traktSlug: typeof ids.slug === 'string' ? ids.slug : undefined,
      imdbId: typeof ids.imdb === 'string' ? ids.imdb : undefined,
      tmdbId: ids.tmdb ? String(ids.tmdb) : undefined,
    },
    title: sanitizeExternalText(node.title),
    year: typeof node.year === 'number' ? node.year : undefined,
    kind: first?.show ? 'series' : 'movie',
  };
}

export async function resolveAuthorizedStream(mediaId: string): Promise<StreamSource[]> {
  const base = requireEnvKey('proxy', 'NEXT_PUBLIC_STREAM_PROXY_BASE').replace(/\/+$/, '');
  const endpoint = `${base}/resolve?mediaId=${encodeURIComponent(mediaId)}`;
  const payload = await fetchJsonWithGuard<{ sources?: StreamSource[] }>('proxy', endpoint, {
    headers: buildProxyHeaders() as HeadersInit,
  });
  const sources = Array.isArray(payload?.sources) ? payload.sources : [];
  return sources.filter((s) => isAllowedHttpsUrl(s.url));
}

export async function resolveMetadataWithFallback(query: string): Promise<{
  item: MediaItem | null;
  errors: ProviderErrorEnvelope[];
}> {
  let merged: Partial<MediaItem> = {};
  const errors: ProviderErrorEnvelope[] = [];
  const handlers: Record<ProviderName, () => Promise<Partial<MediaItem> | null>> = {
    tmdb: () => fetchFromTmdb(query),
    omdb: () => fetchFromOmdb(query),
    tvmaze: () => fetchFromTvMaze(query),
    watchmode: () => fetchFromWatchmode(query),
    trakt: () => fetchFromTrakt(query),
    proxy: async () => null,
  };
  for (const provider of PROVIDER_ORDER) {
    try {
      const part = await handlers[provider]();
      if (part) merged = mergeMediaItems(merged, part);
    } catch (err) {
      errors.push(
        err && typeof err === 'object' && 'code' in err
          ? (err as ProviderErrorEnvelope)
          : createErrorEnvelope('PROVIDER_FAILED', provider, true, String(err))
      );
    }
  }
  return { item: merged.title ? mergeMediaItems({}, merged) : null, errors };
}

export function createSmokeSeedCatalog(): MediaItem[] {
  return [
    {
      id: 'amaka-seed-001',
      ids: { tmdbId: '00001' },
      title: 'Gold Horizon',
      subtitle: 'Local UI Smoke Seed',
      overview: 'Deterministic local catalog item for layout and focus verification.',
      year: 2026,
      runtimeMinutes: 118,
      rating: 8.4,
      genres: ['Drama', 'Cinema'],
      kind: 'movie',
    },
  ];
}
