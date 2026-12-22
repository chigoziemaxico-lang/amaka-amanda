# AMAKA MOVIE — Builder Handoff

Token-lean 5-file bundle for **Bolt.new**, **Lovable**, and **v0**. No versioned headers (`SG-48`).

## 3-Turn Low-Token Paste Sequence (`SG-47`)
1. **Turn 1 (UI + Contracts):** Paste `src/types/playback.ts` and `src/components/AmakaMovieShell.tsx`. Wire Tailwind tokens (`#0B0C0E`, `#14161A`, `#1D2026`, `#D4AF37`, `#E8D38D`, `#8F7324`, `#EAE6DC`, `#A6A195`) and install `hls.js`.
2. **Turn 2 (Env + Metadata Pipeline):** Paste `.env.example` and `src/lib/metadataPipeline.ts`. Keep provider API keys server/edge-only.
3. **Turn 3 (Wiring + Stop-Line):** Verify error boundary, `Range`/`206` proxy headers, keyboard/D-pad focus, and caption sanitization. **Human-approval checkpoint before production deploy/publish (`SG-28`).**

## Proxy, CORS, Range, Cache & RLS Notes
- **Range / 206 (`SG-04`, `SG-25`):** Forward `Range` header; return `206 Partial Content`, `Accept-Ranges: bytes`, `Content-Range`, `Content-Length`, and accurate `Content-Type`.
- **CORS & Referrer (`SG-25`, `SG-44`):** Lock `Access-Control-Allow-Origin`, expose `Content-Length, Content-Range, Accept-Ranges`, and set `Referrer-Policy: strict-origin-when-cross-origin`.
- **Service Worker Bypass (`SG-05`):** Bypass SW cache for `/api/*`, ranged media, `.m3u8`, and `hls.js` segments.
- **Cache Policy (`SG-24`):** Metadata JSON uses `Cache-Control: public, s-maxage=300, stale-while-revalidate=600`.
- **Supabase / RLS (`SG-02`, `SG-14`):** Enforce `auth.uid() = user_id` RLS on resume/profile tables.

## Diagnostics Shape (`SG-46`)
Emit `{ error, origin, impact, fix }` with secret/PII redaction prior to logging.

## Safeguard Index (1-50)
- `SG-01` Zero-placeholder scrub
- `SG-02` Secret & PII redaction guard
- `SG-03` Strict env-var validation
- `SG-04` Explicit `Range` / `206 Partial Content` forwarding
- `SG-05` Service-worker bypass for `/api/*`, ranged media, and `hls.js` segments
- `SG-06` `AbortController` timeouts on metadata & manifest fetches
- `SG-07` Bounded exponential retry with jitter (`429`/`5xx`)
- `SG-08` Circuit-breaker state per provider
- `SG-09` Schema/runtime response guards
- `SG-10` Normalized provider error envelopes
- `SG-11` Deterministic fallback ordering (TMDB, OMDB, TVMaze, Watchmode, Trakt)
- `SG-12` Explicit `hls.js` fatal-error recovery & MP4 failover
- `SG-13` Quality-tier honesty check (`480p`–`4K` backed by manifest levels)
- `SG-14` Debounced local resume-position persistence
- `SG-15` Full-screen API + vendor-safe fallback
- `SG-16` Keyboard & D-pad/Smart-TV focus navigation
- `SG-17` Caption/subtitle track switcher with sanitization
- `SG-18` Buffered timeline & stall/rebuffer state transitions
- `SG-19` Explicit playback state machine lock
- `SG-20` React Error Boundary wrapping player mount
- `SG-21` Media cleanup on unmount
- `SG-22` Offline/online listener with reconnect re-probe
- `SG-23` Request deduplication / in-flight map
- `SG-24` Cache TTL + stale-while-revalidate policy
- `SG-25` Content-Type, CORS & `Range` header verification
- `SG-26` Bundle-lean imports
- `SG-27` Type-safe ID mapping (`tmdbId`, `imdbId`, `tvmazeId`, `watchmodeId`, `traktSlug`)
- `SG-28` Human-approval checkpoint before production deploy/publish
- `SG-29` SHA-256 manifest generation (`SHA256SUMS.txt`)
- `SG-30` Automated Python pre-zip audit (`sys.exit(1)` on missing/empty/stubbed files)
- `SG-31` External-input & prompt-injection isolation
- `SG-32` Deterministic replay/seed helper for local UI smoke tests
- `SG-33` Audio-track / language selection guard
- `SG-34` Volume & mute persistence clamped to `[0, 1]`
- `SG-35` Playback-rate guard (`0.5x`–`2x`) with reset on source switch
- `SG-36` Poster/backdrop aspect-ratio lock (CLS guard)
- `SG-37` High-contrast focus rings for Smart TV remote & keyboard
- `SG-38` Auto-hide control overlay timer paused when pointer/focus active
- `SG-39` Seek-bar drag/scrub guard
- `SG-40` Live/VOD duration detection (`Infinity`/`NaN` safe)
- `SG-41` Per-provider rate-limit header / `Retry-After` parser
- `SG-42` Partial-response metadata merge
- `SG-43` Strict URL protocol allowlist (`https:` only)
- `SG-44` Origin/referrer policy notes for third-party CDNs
- `SG-45` Memory-bounded LRU cache
- `SG-46` Diagnostics snapshot helper (`Error -> Origin -> Impact -> Fix`)
- `SG-47` Builder-specific handoff notes (Bolt.new, Lovable, v0)
- `SG-48` Versionless ledger/checkpoint formatting
- `SG-49` Archive exclusion guard (`__pycache__`, `.DS_Store`, secret files)
- `SG-50` Final exit-code & summary gate verifying 5 core files, checksums, and all 50 markers
