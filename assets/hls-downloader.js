/**
 * Bingr Direct-First Lossless HLS / M3U8 & MP4 Download Engine
 *
 * - Direct-first (Zero Server Proxy): Probes and downloads directly from upstream CDN to browser.
 * - Automatic Proxy Fallback: Only falls back to /stream_proxy.php when upstream CDN blocks browser CORS.
 * - True Lossless Output:
 *     1) MP4  — Browser-side lossless TS->MP4 remux (mux.js) or fMP4 init+chunk assembly / direct MP4.
 *     2) TS   — Raw lossless MPEG-TS assembly with client-side fake-header sync-byte (0x47) cleaning.
 *     3) M3U8 — Pure direct media playlist export + 1-click Direct URL & FFmpeg lossless copy command.
 * - Companion Subtitles: Download matching-filename .srt or .vtt alongside video or standalone.
 */
(function (global) {
    'use strict';

    const DEFAULT_DIRECT_WORKERS = 10;
    const DEFAULT_PROXY_WORKERS = 6;
    const INITIAL_PAGE_TITLE = typeof document !== 'undefined' ? document.title : '';

    const ANIME_SUB_SERVERS = [
        { id: 'anikoto', name: 'Anikoto HD', note: '1080p Japanese Sub HLS' },
        { id: 'megaplay_buzz', name: 'MegaPlay Buzz', note: 'Multi-Bitrate HLS' },
        { id: 'animepahe', name: 'AnimePahe', note: 'Direct CDN MP4/HLS' },
        { id: 'anivexa', name: 'Kitsune Anivexa', note: '1080p Sub/Dub HLS' },
        { id: 'reanime', name: 'ReAnime', note: 'Decrypted HLS' },
        { id: 'tokyoinsider', name: 'TokyoInsider', note: 'Direct 1080p MP4' },
        { id: 'bing_anime', name: 'Bing Anime', note: 'Direct HLS' },
        { id: 'hianime', name: 'HiAnime', note: 'MegaPlay Scraper' },
        { id: 'vidlink', name: 'VidLink Pro', note: 'Direct CDN' },
        { id: 'vidrift', name: 'Vidrift', note: 'Multi-Provider HLS' }
    ];

    const ANIME_DUB_SERVERS = [
        { id: 'anikoto_dub', name: 'Anikoto HD Dub', note: '1080p English Dub HLS' },
        { id: 'anivexa', name: 'Kitsune Anivexa', note: '1080p Dub/Sub HLS' },
        { id: 'hianime', name: 'HiAnime', note: 'Multi-Audio Dub/Sub' },
        { id: 'megaplay_buzz', name: 'MegaPlay Buzz', note: 'Multi-Bitrate HLS' },
        { id: 'animepahe', name: 'AnimePahe', note: 'Direct CDN MP4/HLS' },
        { id: 'bing_anime', name: 'Bing Anime', note: 'Multi-Audio HLS' },
        { id: 'animesalt', name: 'AnimeSalt', note: 'Multi-Audio Anime' },
        { id: 'tokyoinsider', name: 'TokyoInsider', note: 'Direct MP4 CDN' },
        { id: 'vidlink', name: 'VidLink Pro', note: 'Direct CDN' }
    ];

    const MOVIE_TV_SERVERS = [
        { id: 'vidlink', name: 'VidLink Pro', note: 'Direct 1080p CDN' },
        { id: 'vidrift', name: 'Vidrift', note: 'Multi-Provider HLS' },
        { id: 'm4u', name: 'Movie 4U', note: 'Direct M3U8 Master' },
        { id: 'prism', name: 'Prism', note: 'Multi-Audio 1080p' },
        { id: 's80', name: 'Moscow', note: 'Fast Direct HLS' },
        { id: 's30', name: 'Nova', note: 'Fast Direct HLS' },
        { id: 'filmu', name: 'Filmu / Vidly', note: 'Native HLS' },
        { id: 's62', name: 'Bastion', note: 'Dual Audio & Dubs' },
        { id: 's31', name: 'Orion', note: 'Worker Direct CDN' },
        { id: 'sm_hub', name: 'SM Movie Hub', note: 'Direct VOD / Dual Audio' },
        { id: 's70', name: 'Polaris', note: 'Multi-Language Dubs' },
        { id: 'flux', name: 'Flux', note: 'Direct 1080p HLS' },
        { id: 'framex', name: 'FrameX TV', note: '4K / 1080p Multi-Source' },
        { id: 'cinepro', name: 'CinePro Core', note: '4K / 1080p Streamer' }
    ];

    // Runtime state
    const state = {
        isOpen: false,
        mediaMode: 'movie', // 'movie' | 'tv' | 'anime'
        subDubMode: 'sub', // 'sub' | 'dub'
        selectedServer: '',
        selectedFormat: 'mp4', // 'mp4' | 'ts' | 'm3u8'
        directOnlyStrict: false, // false = Direct-first + Auto Proxy Fallback on CORS; true = Strict Zero-Proxy
        concurrency: DEFAULT_DIRECT_WORKERS,

        // Probed stream state
        probing: false,
        probeError: '',
        rawStreamUrl: '',
        streamReferer: '',
        streamKind: 'unknown', // 'hls' | 'mp4' | 'drm' | 'embed' | 'unknown'
        transportMode: 'idle', // 'idle' | 'direct' | 'proxy-fallback'
        variants: [], // [{ index, label, resolution, height, bandwidth, codecs, url, audioGroup, estimatedBytes }]
        selectedVariantIdx: 0,
        audioTracks: [], // [{ index, name, lang, groupId, url, isDefault }]
        selectedAudioIdx: -1, // -1 = muxed / default
        manifestSubtitles: [], // [{ label, lang, url }]
        durationSec: 0,
        segmentCount: 0,
        isFmp4: false,
        hasAes128: false,
        activeMediaPlaylistUrl: '',
        activeMediaPlaylistText: '',
        activeSegments: [], // parsed segments for selected variant
        activeInitUrl: null,
        activeKeyInfo: null,
        activeAudioSegments: [], // parsed segments when #EXT-X-MEDIA:TYPE=AUDIO has separate URI
        activeAudioUrl: '',
        lastProbedKey: '',

        // Subtitle selection
        subtitles: [], // combined player + manifest subtitles
        selectedSubtitleIdx: -1, // -1 = None
        subtitleFormat: 'srt', // 'srt' | 'vtt'
        includeSubtitleWithVideo: true,
        fetchingSubtitles: false,

        // Active download job
        downloading: false,
        paused: false,
        abortCtrl: null,
        pauseWaiters: [],
        downloadedBytes: 0,
        totalBytesEstimate: 0,
        completedSegments: 0,
        totalSegments: 0,
        speedBps: 0,
        etaSec: 0,
        statusText: '',
        phaseText: '',
        errorText: '',

        // Retained completed download (stays alive for 1-tap re-save if browser blocks background auto-download)
        completedDownload: null, // { blobUrl, filename, sizeBytes, ext, savedToDisk }
        completedSubtitle: null  // { blobUrl, filename }
    };

    /* ------------------------------------------------------------------
     * UNTHROTTLED BACKGROUND TIMER (INLINE WEB WORKER) + SCREEN WAKE LOCK
     * ------------------------------------------------------------------ */

    let bgTimerWorker = null;
    let bgTimerSeq = 1;
    const bgTimerCallbacks = new Map();

    function getBgTimerWorker() {
        if (bgTimerWorker !== null) return bgTimerWorker || null;
        try {
            const code = 'const t=new Map();self.onmessage=e=>{const d=e.data;if(d.c==="s"){t.set(d.i,setTimeout(()=>{t.delete(d.i);self.postMessage(d.i);},d.m));}else if(d.c==="x"){const h=t.get(d.i);if(h){clearTimeout(h);t.delete(d.i);}}};';
            const blob = new Blob([code], { type: 'application/javascript' });
            const w = new Worker(URL.createObjectURL(blob));
            w.onmessage = (e) => {
                const cb = bgTimerCallbacks.get(e.data);
                if (cb) {
                    bgTimerCallbacks.delete(e.data);
                    cb();
                }
            };
            w.onerror = () => {
                bgTimerWorker = false;
            };
            bgTimerWorker = w;
            return w;
        } catch (_) {
            bgTimerWorker = false;
            return null;
        }
    }

    function bgSleep(ms, signal) {
        if (ms <= 0) return Promise.resolve();
        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) return reject(new DOMException('Download cancelled', 'AbortError'));
            const w = getBgTimerWorker();
            let fallbackTimer = null;
            let workerId = 0;

            const cleanup = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
                if (fallbackTimer) {
                    clearTimeout(fallbackTimer);
                    fallbackTimer = null;
                }
                if (workerId && bgTimerCallbacks.has(workerId)) {
                    bgTimerCallbacks.delete(workerId);
                    try { if (w) w.postMessage({ c: 'x', i: workerId }); } catch (_) {}
                }
            };

            function onAbort() {
                cleanup();
                reject(new DOMException('Download cancelled', 'AbortError'));
            }
            if (signal) signal.addEventListener('abort', onAbort, { once: true });

            if (w) {
                workerId = bgTimerSeq++;
                bgTimerCallbacks.set(workerId, () => {
                    if (signal) signal.removeEventListener('abort', onAbort);
                    resolve();
                });
                try {
                    w.postMessage({ c: 's', i: workerId, m: Math.max(1, Math.round(ms)) });
                    return;
                } catch (_) {
                    bgTimerCallbacks.delete(workerId);
                    workerId = 0;
                }
            }

            fallbackTimer = setTimeout(() => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve();
            }, ms);
        });
    }

    let wakeLockSentinel = null;
    async function acquireWakeLock() {
        try {
            if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
                if (!wakeLockSentinel) {
                    wakeLockSentinel = await navigator.wakeLock.request('screen');
                    wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
                }
            }
        } catch (_) {
            wakeLockSentinel = null;
        }
    }

    async function releaseWakeLock() {
        if (wakeLockSentinel) {
            try { await wakeLockSentinel.release(); } catch (_) {}
            wakeLockSentinel = null;
        }
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && state.downloading) {
                acquireWakeLock();
            }
        });
    }

    if (typeof global.addEventListener === 'function') {
        global.addEventListener('beforeunload', (e) => {
            if (state.downloading) {
                e.preventDefault();
                e.returnValue = 'A lossless video download is still running in the background.';
                return e.returnValue;
            }
        });
    }

    function clearCompletedBlobs() {
        if (state.completedDownload && state.completedDownload.blobUrl) {
            try { URL.revokeObjectURL(state.completedDownload.blobUrl); } catch (_) {}
        }
        if (state.completedSubtitle && state.completedSubtitle.blobUrl) {
            try { URL.revokeObjectURL(state.completedSubtitle.blobUrl); } catch (_) {}
        }
        state.completedDownload = null;
        state.completedSubtitle = null;
    }

    function syncPageTitle(pct) {
        if (typeof document === 'undefined') return;
        if (state.downloading) {
            const speedStr = state.speedBps > 0 ? ` · ${formatSpeed(state.speedBps)}` : '';
            document.title = `[${pct}%${speedStr}] Downloading...`;
        } else if (state.completedDownload) {
            document.title = `[Ready] ${state.completedDownload.filename}`;
        } else if (INITIAL_PAGE_TITLE) {
            document.title = INITIAL_PAGE_TITLE;
        }
    }

    /* ------------------------------------------------------------------
     * UTILITIES
     * ------------------------------------------------------------------ */

    function getContext() {
        if (typeof global.getBingrDownloaderContext === 'function') {
            return global.getBingrDownloaderContext();
        }
        return {
            mediaType: 'movie',
            isAnime: false,
            mediaId: '',
            malId: '',
            anilistId: '',
            imdbId: '',
            title: document.title || 'Video',
            season: 1,
            episode: 1,
            currentServer: 'vidlink',
            activeStreamUrl: global.bingrActiveStreamUrl || '',
            sources: global.bingrSources || [],
            subtitles: [],
            apiHeaders: { 'Content-Type': 'application/json' },
            durationSec: global.bingrDuration || 0
        };
    }

    function unwrapProxyUrl(url) {
        if (!url || typeof url !== 'string') return { rawUrl: '', referer: '' };
        let cur = url.trim();
        let referer = '';
        for (let i = 0; i < 5; i++) {
            const isProxy =
                cur.includes('stream_proxy.php') ||
                cur.includes('/api/proxy/') ||
                cur.includes('/api/stream-proxy') ||
                cur.includes('/api/bingr/manifest') ||
                cur.includes('/api/bingr/segment') ||
                cur.includes('live.php?url=') ||
                cur.includes('live.php?id=http');
            if (!isProxy) break;
            try {
                const parsed = new URL(cur, global.location.origin);
                if (!referer) {
                    referer = parsed.searchParams.get('referer') || parsed.searchParams.get('ref') || '';
                }
                const inner = parsed.searchParams.get('url') || parsed.searchParams.get('id') || '';
                if (inner && (inner.startsWith('http://') || inner.startsWith('https://') || inner.startsWith('/'))) {
                    cur = inner;
                    continue;
                }
            } catch (_) {}
            break;
        }
        return { rawUrl: cur, referer };
    }

    function buildProxyUrl(rawUrl, referer, keepDirectSegments) {
        if (!rawUrl) return '';
        if (rawUrl.startsWith('/stream_proxy.php')) return rawUrl;
        let p = `/stream_proxy.php?url=${encodeURIComponent(rawUrl)}`;
        if (referer) p += `&referer=${encodeURIComponent(referer)}`;
        if (keepDirectSegments) p += '&direct=1';
        return p;
    }

    function sanitizeFilename(name) {
        return String(name || 'video')
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
            .replace(/\s+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_|_$/g, '')
            .slice(0, 96) || 'video';
    }

    function buildBaseFilename() {
        const ctx = getContext();
        const parts = [ctx.title || 'Video'];
        if (ctx.mediaType === 'tv' || ctx.mediaType === 'anime' || ctx.isAnime) {
            const s = String(ctx.season || 1).padStart(2, '0');
            const e = String(ctx.episode || 1).padStart(2, '0');
            parts.push(ctx.isAnime ? `E${e}` : `S${s}E${e}`);
        }
        if (ctx.isAnime) {
            parts.push(state.subDubMode === 'dub' ? 'DUB' : 'SUB');
        }
        const v = state.variants[state.selectedVariantIdx];
        if (v && v.height) {
            parts.push(`${v.height}p`);
        }
        return sanitizeFilename(parts.join('_'));
    }

    function formatBytes(bytes) {
        if (!bytes || !isFinite(bytes) || bytes <= 0) return '—';
        const units = ['B', 'KB', 'MB', 'GB'];
        let u = 0;
        let val = bytes;
        while (val >= 1024 && u < units.length - 1) {
            val /= 1024;
            u++;
        }
        return `${val >= 100 || u === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[u]}`;
    }

    function formatSpeed(bps) {
        if (!bps || !isFinite(bps) || bps <= 0) return '0.0 MB/s';
        if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
        return `${(bps / 1024).toFixed(0)} KB/s`;
    }

    function formatEta(sec) {
        if (!sec || !isFinite(sec) || sec <= 0 || sec > 86400) return '--:--';
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    function formatDuration(sec) {
        if (!sec || !isFinite(sec) || sec <= 0) return '';
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
        return `${m}m ${String(s).padStart(2, '0')}s`;
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function notify(msg) {
        if (typeof global.showToast === 'function') {
            global.showToast(msg);
        }
    }

    /* ------------------------------------------------------------------
     * DIRECT-FIRST FETCH WITH PER-HOST CORS CACHE & 429 RATE-LIMIT HANDLING
     * ------------------------------------------------------------------ */

    const hostTransportCache = new Map(); // hostname -> 'direct' | 'proxy'

    function getHostname(u) {
        try {
            return new URL(u, global.location.origin).hostname.toLowerCase();
        } catch (_) {
            return '';
        }
    }

    function parseRetryAfterMs(res) {
        try {
            const ra = res.headers.get('retry-after');
            if (!ra) return 0;
            const sec = parseFloat(ra);
            if (isFinite(sec) && sec > 0) return Math.min(30000, Math.ceil(sec * 1000));
            const dateMs = Date.parse(ra);
            if (isFinite(dateMs)) return Math.min(30000, Math.max(1000, dateMs - Date.now()));
        } catch (_) {}
        return 0;
    }

    function createHttpError(message, status, retryAfterMs) {
        const err = new Error(message);
        err.httpStatus = status;
        err.retryAfterMs = retryAfterMs || 0;
        return err;
    }

    async function smartFetch(rawUrl, options = {}) {
        const { signal, referer = state.streamReferer, forceProxy = false, range = null, isSegment = false } = options;
        const headers = {};
        if (range) headers['Range'] = range;

        const host = getHostname(rawUrl);
        const cachedHostRoute = host ? hostTransportCache.get(host) : null;
        const useProxyDirectly = forceProxy || (cachedHostRoute === 'proxy' && !state.directOnlyStrict);

        if (!useProxyDirectly) {
            try {
                const res = await fetch(rawUrl, {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'omit',
                    headers,
                    signal
                });
                if (res.ok || res.status === 206) {
                    if (host) hostTransportCache.set(host, 'direct');
                    if (isSegment) {
                        state.transportMode = (state.transportMode === 'proxy-fallback') ? 'hybrid-direct' : 'direct';
                    } else if (state.transportMode === 'idle') {
                        state.transportMode = 'direct';
                    }
                    return { response: res, viaProxy: false };
                }
                // HTTP 429 / 503 on direct CDN: do NOT mark host as CORS-blocked; bubble rate-limit for cooldown retry
                if (res.status === 429 || res.status === 503) {
                    if (host) hostTransportCache.set(host, 'direct');
                    throw createHttpError(`Direct CDN rate-limited (HTTP ${res.status})`, res.status, parseRetryAfterMs(res));
                }
                // Upstream rejected direct browser request (401/403/400) — eligible for proxy fallback
                if (state.directOnlyStrict) {
                    throw createHttpError(`Direct CDN returned HTTP ${res.status} (Strict Direct Mode enabled)`, res.status, 0);
                }
            } catch (err) {
                if (err && (err.name === 'AbortError' || err.httpStatus === 429 || err.httpStatus === 503)) throw err;
                if (state.directOnlyStrict) {
                    throw new Error('Upstream CDN blocked direct browser CORS (disable Strict Direct Mode to allow automatic proxy fallback).');
                }
            }
        }

        // Automatic Proxy Fallback (ONLY when direct browser fetch for this hostname failed due to CORS / Referer lock)
        // Pass direct=1 for manifests so /stream_proxy.php leaves segment URLs as raw upstream CDN URLs
        const proxied = buildProxyUrl(rawUrl, referer, !isSegment);
        const proxyRes = await fetch(proxied, {
            method: 'GET',
            headers,
            signal
        });
        if (!proxyRes.ok && proxyRes.status !== 206) {
            throw createHttpError(
                `Proxy fallback returned HTTP ${proxyRes.status}`,
                proxyRes.status,
                parseRetryAfterMs(proxyRes)
            );
        }
        if (host) hostTransportCache.set(host, 'proxy');
        if (isSegment || state.transportMode === 'idle') {
            state.transportMode = 'proxy-fallback';
        }
        return { response: proxyRes, viaProxy: true };
    }

    /* ------------------------------------------------------------------
     * HLS / M3U8 PARSER
     * ------------------------------------------------------------------ */

    function parseAttrList(attrStr) {
        const attrs = {};
        const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
        let m;
        while ((m = regex.exec(attrStr)) !== null) {
            attrs[m[1]] = m[3] !== undefined ? m[3] : m[4];
        }
        return attrs;
    }

    function resolveUrl(rel, base) {
        if (!rel) return '';
        try {
            const resolved = new URL(rel.trim(), base).href;
            // Always unwrap nested /stream_proxy.php URLs so segments stay Direct-First (Zero Server Proxy)
            const unwrapped = unwrapProxyUrl(resolved);
            return unwrapped.rawUrl || resolved;
        } catch (_) {
            const unwrapped = unwrapProxyUrl(rel.trim());
            return unwrapped.rawUrl || rel.trim();
        }
    }

    function parseMasterPlaylist(text, baseUrl) {
        const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        const variants = [];
        const audioTracks = [];
        const subtitles = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;

            if (line.startsWith('#EXT-X-MEDIA:')) {
                const attrs = parseAttrList(line.slice('#EXT-X-MEDIA:'.length));
                const uri = attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '';
                if (attrs.TYPE === 'AUDIO') {
                    audioTracks.push({
                        index: audioTracks.length,
                        name: attrs.NAME || attrs.LANGUAGE || `Audio ${audioTracks.length + 1}`,
                        lang: (attrs.LANGUAGE || '').toLowerCase(),
                        groupId: attrs['GROUP-ID'] || '',
                        url: uri,
                        isDefault: attrs.DEFAULT === 'YES'
                    });
                } else if (attrs.TYPE === 'SUBTITLES' && uri) {
                    subtitles.push({
                        label: attrs.NAME || attrs.LANGUAGE || 'HLS Subtitles',
                        lang: (attrs.LANGUAGE || 'en').toLowerCase(),
                        url: uri,
                        isHlsSubtitle: true
                    });
                }
            } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
                const attrs = parseAttrList(line.slice('#EXT-X-STREAM-INF:'.length));
                // Find next non-comment line
                let nextUrl = '';
                for (let j = i + 1; j < lines.length; j++) {
                    const candidate = lines[j].trim();
                    if (!candidate) continue;
                    if (candidate.startsWith('#')) continue;
                    nextUrl = resolveUrl(candidate, baseUrl);
                    i = j;
                    break;
                }
                if (!nextUrl) continue;

                const bw = parseInt(attrs['AVERAGE-BANDWIDTH'] || attrs.BANDWIDTH || '0', 10) || 0;
                const resStr = attrs.RESOLUTION || '';
                let height = 0;
                if (resStr.includes('x')) {
                    height = parseInt(resStr.split('x')[1], 10) || 0;
                }
                let qualityLabel = height
                    ? (height >= 2160 ? '2160p 4K' : height >= 1440 ? '1440p QHD' : height >= 1080 ? '1080p FHD' : height >= 720 ? '720p HD' : `${height}p`)
                    : (bw > 0 ? `${(bw / 1000000).toFixed(1)} Mbps` : `Stream ${variants.length + 1}`);

                variants.push({
                    index: variants.length,
                    label: qualityLabel,
                    resolution: resStr,
                    height,
                    bandwidth: bw,
                    codecs: attrs.CODECS || '',
                    audioGroup: attrs.AUDIO || '',
                    url: nextUrl
                });
            }
        }

        // Sort highest resolution, then highest bandwidth first
        variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
        variants.forEach((v, idx) => { v.index = idx; });

        return { variants, audioTracks, subtitles };
    }

    function parseMediaPlaylist(text, baseUrl) {
        const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        const segments = [];
        let mediaSequence = 0;
        let currentKey = null;
        let initMapUrl = null;
        let totalDuration = 0;
        let pendingDuration = 0;
        let pendingByteRange = null;
        let pendingDiscontinuity = false;
        let drmDetected = false;
        let drmMethod = '';

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;

            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                mediaSequence = parseInt(line.split(':')[1], 10) || 0;
            } else if (line.startsWith('#EXT-X-DISCONTINUITY')) {
                pendingDiscontinuity = true;
            } else if (line.startsWith('#EXT-X-MAP:')) {
                const attrs = parseAttrList(line.slice('#EXT-X-MAP:'.length));
                if (attrs.URI) initMapUrl = resolveUrl(attrs.URI, baseUrl);
            } else if (line.startsWith('#EXT-X-KEY:')) {
                const attrs = parseAttrList(line.slice('#EXT-X-KEY:'.length));
                const method = (attrs.METHOD || 'NONE').toUpperCase();
                if (method === 'NONE') {
                    currentKey = null;
                } else if (method === 'AES-128' && attrs.URI) {
                    currentKey = {
                        method: 'AES-128',
                        uri: resolveUrl(attrs.URI, baseUrl),
                        ivHex: attrs.IV || null
                    };
                } else if (method.includes('SAMPLE-AES') || (attrs.KEYFORMAT && !attrs.KEYFORMAT.includes('identity'))) {
                    drmDetected = true;
                    drmMethod = method;
                }
            } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
                const br = line.slice('#EXT-X-BYTERANGE:'.length).trim();
                const [lenStr, offStr] = br.split('@');
                pendingByteRange = {
                    length: parseInt(lenStr, 10) || 0,
                    offset: offStr !== undefined ? parseInt(offStr, 10) : null
                };
            } else if (line.startsWith('#EXTINF:')) {
                const val = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
                pendingDuration = isFinite(val) ? val : 0;
            } else if (!line.startsWith('#')) {
                const segUrl = resolveUrl(line, baseUrl);
                // Guard: Never treat HTML pages as media segments
                const seqNum = mediaSequence + segments.length;
                segments.push({
                    index: segments.length,
                    seq: seqNum,
                    url: segUrl,
                    duration: pendingDuration,
                    key: currentKey ? { ...currentKey } : null,
                    byteRange: pendingByteRange,
                    discontinuity: pendingDiscontinuity
                });
                totalDuration += pendingDuration;
                pendingDuration = 0;
                pendingByteRange = null;
                pendingDiscontinuity = false;
            }
        }

        // Compute explicit byte ranges if sequential offsets omitted
        let runningOffset = 0;
        for (const seg of segments) {
            if (seg.byteRange) {
                if (seg.byteRange.offset === null) {
                    seg.byteRange.offset = runningOffset;
                }
                runningOffset = seg.byteRange.offset + seg.byteRange.length;
            }
        }

        const isFmp4 = Boolean(initMapUrl) || segments.some(s => /\.(m4s|mp4|m4a|cmfv|cmfa)(\?|$)/i.test(s.url));
        const hasAes128 = segments.some(s => s.key && s.key.method === 'AES-128');

        return {
            segments,
            initMapUrl,
            totalDuration,
            isFmp4,
            hasAes128,
            drmDetected,
            drmMethod
        };
    }

    /* ------------------------------------------------------------------
     * CLIENT-SIDE MPEG-TS SYNC-BYTE CLEANER (ZERO-PROXY CDN DECODER)
     * ------------------------------------------------------------------ */

    function cleanTsBuffer(bytes) {
        if (!bytes || bytes.length < 188) return bytes;
        if (typeof global.alignTsSegment === 'function') {
            const aligned = global.alignTsSegment(bytes);
            if (aligned && aligned.byteLength >= 188) return aligned;
        }
        // Fallback: scan up to 32KB for 0x47 sync + trim trailing non-188 bytes
        let offset = -1;
        if (bytes[0] === 0x47 && (bytes.length < 376 || bytes[188] === 0x47)) {
            offset = 0;
        } else {
            const scanLimit = Math.min(bytes.length - 188, 32768);
            for (let i = 0; i <= scanLimit; i++) {
                if (bytes[i] === 0x47 && bytes[i + 188] === 0x47) {
                    if (i + 376 >= bytes.length || bytes[i + 376] === 0x47) {
                        offset = i;
                        break;
                    }
                }
            }
        }
        if (offset < 0) return bytes;
        const usableLen = Math.floor((bytes.length - offset) / 188) * 188;
        return usableLen >= 188 ? bytes.subarray(offset, offset + usableLen) : bytes;
    }

    /* ------------------------------------------------------------------
     * HLS AES-128 STANDARD TRANSPORT DECRYPTION (WEB CRYPTO API)
     * ------------------------------------------------------------------ */

    const aesKeyCache = new Map();

    async function getAesCryptoKey(keyUri, signal) {
        if (aesKeyCache.has(keyUri)) return aesKeyCache.get(keyUri);
        const { response } = await smartFetch(keyUri, { signal });
        const rawKey = await response.arrayBuffer();
        const cryptoKey = await crypto.subtle.importKey(
            'raw',
            rawKey,
            { name: 'AES-CBC' },
            false,
            ['decrypt']
        );
        aesKeyCache.set(keyUri, cryptoKey);
        return cryptoKey;
    }

    function buildAesIv(ivHex, seq) {
        const iv = new Uint8Array(16);
        if (ivHex) {
            const clean = ivHex.replace(/^0x/i, '').padStart(32, '0');
            for (let i = 0; i < 16; i++) {
                iv[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
            }
            return iv;
        }
        // RFC 8216: Default IV is 128-bit big-endian Media Sequence Number
        let num = seq;
        for (let i = 15; i >= 8 && num > 0; i--) {
            iv[i] = num & 0xff;
            num = Math.floor(num / 256);
        }
        return iv;
    }

    async function decryptAes128Segment(bytes, keyInfo, seq, signal) {
        const cryptoKey = await getAesCryptoKey(keyInfo.uri, signal);
        const iv = buildAesIv(keyInfo.ivHex, seq);
        const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-CBC', iv },
            cryptoKey,
            bytes
        );
        return new Uint8Array(decrypted);
    }

    /* ------------------------------------------------------------------
     * SUBTITLE HELPERS (.SRT / .VTT CONVERSION & DOWNLOAD)
     * ------------------------------------------------------------------ */

    function vttToSrt(vttText) {
        let text = String(vttText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        text = text.replace(/^WEBVTT[^\n]*\n+/i, '');
        text = text.replace(/^NOTE[\s\S]*?(?=\n\n|$)/gm, '');
        const blocks = text.trim().split(/\n{2,}/);
        const out = [];
        let idx = 1;
        for (const block of blocks) {
            const lines = block.split('\n').filter(l => l.trim() !== '');
            const timeLineIdx = lines.findIndex(l => l.includes('-->'));
            if (timeLineIdx === -1) continue;
            let timeLine = lines[timeLineIdx]
                .replace(/(\d{2}:\d{2}:\d{2})\.(\d{3})/g, '$1,$2')
                .replace(/(^|\s)(\d{2}:\d{2})\.(\d{3})/g, '$100:$2,$3')
                .replace(/\s+(align|position|line|size):[^\s]+/gi, '')
                .trim();
            const body = lines.slice(timeLineIdx + 1).join('\n').replace(/<[^>]+>/g, '');
            if (!body.trim()) continue;
            out.push(`${idx++}\n${timeLine}\n${body}`);
        }
        return out.join('\n\n') + '\n';
    }

    function srtToVtt(srtText) {
        const clean = String(srtText || '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
        return clean.startsWith('WEBVTT') ? clean : `WEBVTT\n\n${clean}`;
    }

    async function fetchSubtitleRawText(subObj, signal) {
        if (!subObj || !subObj.url) throw new Error('No subtitle URL available');
        let text = '';

        // Direct-first for subtitle fetch, fallback to /api/subtitles/vtt
        try {
            const { response } = await smartFetch(subObj.url, { signal });
            text = await response.text();
        } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            const fallbackUrl = `/api/subtitles/vtt?url=${encodeURIComponent(subObj.url)}`;
            const res = await fetch(fallbackUrl, { signal });
            if (!res.ok) throw new Error(`Subtitle fetch failed (HTTP ${res.status})`);
            text = await res.text();
        }

        // If subtitle URL was an HLS subtitle playlist (.m3u8), fetch its VTT segments and join
        if (text.includes('#EXTM3U') && text.includes('#EXTINF')) {
            const parsed = parseMediaPlaylist(text, subObj.url);
            const parts = [];
            for (const seg of parsed.segments) {
                const { response } = await smartFetch(seg.url, { signal });
                parts.push(await response.text());
            }
            text = parts.join('\n\n');
        }
        return text;
    }

    async function downloadSubtitleTrack(subObj, targetFmt, baseName) {
        const text = await fetchSubtitleRawText(subObj);

        const isVttSource = text.trim().startsWith('WEBVTT');
        let finalText = text;
        if (targetFmt === 'srt') {
            finalText = isVttSource ? vttToSrt(text) : text;
        } else {
            finalText = isVttSource ? text : srtToVtt(text);
        }

        const langCode = sanitizeFilename((subObj.lang || subObj.label || 'sub').slice(0, 12)).toLowerCase();
        const filename = `${baseName || buildBaseFilename()}.${langCode}.${targetFmt}`;
        const mime = targetFmt === 'srt' ? 'application/x-subrip;charset=utf-8' : 'text/vtt;charset=utf-8';
        const subBlob = new Blob([finalText], { type: mime });
        const blobUrl = URL.createObjectURL(subBlob);
        if (state.completedSubtitle && state.completedSubtitle.blobUrl) {
            try { URL.revokeObjectURL(state.completedSubtitle.blobUrl); } catch (_) {}
        }
        state.completedSubtitle = { blobUrl, filename };
        triggerUrlDownload(blobUrl, filename);
        notify(`Saved subtitle: ${filename}`);
    }

    function triggerUrlDownload(url, filename) {
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            try { document.body.removeChild(a); } catch (_) {}
        }, 1500);
    }

    function triggerBlobDownload(blob, filename, options = {}) {
        const url = URL.createObjectURL(blob);
        triggerUrlDownload(url, filename);
        if (!options.keepAlive) {
            // Keep Blob URL alive for 60s so mobile / slow storage browsers always finish saving
            setTimeout(() => {
                try { URL.revokeObjectURL(url); } catch (_) {}
            }, 60000);
        }
        return url;
    }

    /* ------------------------------------------------------------------
     * SOURCE RESOLUTION & MANIFEST PROBING
     * ------------------------------------------------------------------ */

    function getServersForCurrentMode() {
        const ctx = getContext();
        if (ctx.isAnime || ctx.mediaType === 'anime') {
            return state.subDubMode === 'dub' ? ANIME_DUB_SERVERS : ANIME_SUB_SERVERS;
        }
        return MOVIE_TV_SERVERS;
    }

    function syncSubtitlesFromContext() {
        const ctx = getContext();
        const merged = [];
        const seen = new Set();

        for (const s of (ctx.subtitles || [])) {
            if (!s || !s.url || seen.has(s.url)) continue;
            seen.add(s.url);
            merged.push({
                label: s.label || s.lang || 'Subtitle',
                lang: (s.lang || '').toLowerCase(),
                url: s.url
            });
        }
        for (const ms of state.manifestSubtitles) {
            if (!ms || !ms.url || seen.has(ms.url)) continue;
            seen.add(ms.url);
            merged.push(ms);
        }
        state.subtitles = merged;
        if (state.selectedSubtitleIdx === -1 && merged.length > 0) {
            const engIdx = merged.findIndex(s =>
                (s.lang && s.lang.startsWith('en')) ||
                (s.label && s.label.toLowerCase().includes('english'))
            );
            state.selectedSubtitleIdx = engIdx >= 0 ? engIdx : 0;
        }
    }

    async function fetchMoreSubtitles() {
        const ctx = getContext();
        if (state.fetchingSubtitles) return;
        state.fetchingSubtitles = true;
        renderModal();
        try {
            const tmdbParam = (ctx.mediaId && ctx.mediaId !== '{{ID}}') ? `&tmdbId=${encodeURIComponent(ctx.mediaId)}` : '';
            const imdbParam = ctx.imdbId ? `&imdbId=${encodeURIComponent(ctx.imdbId)}` : '';
            const sParam = (ctx.mediaType === 'tv' || ctx.mediaType === 'anime') ? `&season=${ctx.season}&episode=${ctx.episode}` : '';
            const res = await fetch(`/api/subtitles/fetch?title=${encodeURIComponent(ctx.title || '')}${tmdbParam}${imdbParam}${sParam}`);
            const data = await res.json();
            if (data && Array.isArray(data.subtitles) && data.subtitles.length > 0) {
                const seen = new Set(state.subtitles.map(s => s.url));
                for (const s of data.subtitles) {
                    if (s && s.url && !seen.has(s.url)) {
                        seen.add(s.url);
                        state.subtitles.push({
                            label: s.label || s.lang || 'Subtitle',
                            lang: (s.lang || '').toLowerCase(),
                            url: s.url
                        });
                    }
                }
                if (state.selectedSubtitleIdx === -1 && state.subtitles.length > 0) {
                    state.selectedSubtitleIdx = 0;
                }
                notify(`Loaded ${data.subtitles.length} subtitle track(s)`);
            } else {
                notify('No additional subtitles found for this title');
            }
        } catch (err) {
            notify('Subtitle lookup failed');
        } finally {
            state.fetchingSubtitles = false;
            renderModal();
        }
    }

    async function resolveServerStream(serverId, useCurrentActiveIfMatching) {
        const ctx = getContext();
        state.probing = true;
        state.probeError = '';
        state.transportMode = 'idle';
        state.variants = [];
        state.audioTracks = [];
        state.manifestSubtitles = [];
        state.selectedVariantIdx = 0;
        state.selectedAudioIdx = -1;
        state.activeSegments = [];
        state.segmentCount = 0;
        state.durationSec = ctx.durationSec || 0;
        state.streamKind = 'unknown';
        renderModal();

        try {
            let candidateUrl = '';
            let referer = '';
            let resolvedSubtitles = [];

            if (useCurrentActiveIfMatching && serverId === ctx.currentServer && ctx.activeStreamUrl) {
                const unwrapped = unwrapProxyUrl(ctx.activeStreamUrl);
                candidateUrl = unwrapped.rawUrl;
                referer = unwrapped.referer;
                const matchedSrc = (ctx.sources || []).find(s => s && (s.url === ctx.activeStreamUrl || s.url === candidateUrl));
                if (matchedSrc && (matchedSrc.referer || matchedSrc.referrer)) {
                    referer = matchedSrc.referer || matchedSrc.referrer;
                }
            }

            if (!candidateUrl) {
                const payload = {
                    type: ctx.isAnime ? 'anime' : ctx.mediaType,
                    t: ctx.isAnime ? 'anime' : ctx.mediaType,
                    media_type: ctx.isAnime ? 'anime' : ctx.mediaType,
                    id: ctx.mediaId,
                    tmdbId: ctx.mediaId,
                    title: ctx.title,
                    season: (ctx.mediaType === 'tv' || ctx.mediaType === 'anime' || ctx.isAnime) ? ctx.season : undefined,
                    episode: (ctx.mediaType === 'tv' || ctx.mediaType === 'anime' || ctx.isAnime) ? ctx.episode : undefined,
                    s: (ctx.mediaType === 'tv' || ctx.mediaType === 'anime' || ctx.isAnime) ? ctx.season : undefined,
                    e: (ctx.mediaType === 'tv' || ctx.mediaType === 'anime' || ctx.isAnime) ? ctx.episode : undefined,
                    srv: serverId,
                    strictSrv: true,
                    malId: ctx.malId || undefined,
                    anilistId: ctx.anilistId || undefined,
                    dub: state.subDubMode === 'dub' ? true : undefined
                };

                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 18000);
                let data;
                try {
                    const res = await fetch('/api/bingr/stream', {
                        method: 'POST',
                        headers: ctx.apiHeaders || { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                        signal: ctrl.signal
                    });
                    data = await res.json();
                } finally {
                    clearTimeout(timer);
                }

                if (!data || !data.success) {
                    throw new Error((data && data.message) || `Server "${serverId}" returned no downloadable stream. Try another server.`);
                }

                const firstSource = (data.sources && data.sources[0]) || null;
                const rawCandidate = data.primaryM3u8 || (firstSource ? firstSource.url : '');
                if (!rawCandidate) {
                    throw new Error(`No stream URL returned by "${serverId}".`);
                }
                if (firstSource && firstSource.type === 'embed' && !rawCandidate.includes('.m3u8') && !rawCandidate.includes('.mp4')) {
                    state.streamKind = 'embed';
                    throw new Error(`Server "${serverId}" returned an HTML embed instead of a direct video stream. Choose another server.`);
                }

                const unwrapped = unwrapProxyUrl(rawCandidate);
                candidateUrl = unwrapped.rawUrl;
                referer = unwrapped.referer || (firstSource && (firstSource.referer || firstSource.referrer)) || '';
                if (Array.isArray(data.subtitles)) {
                    resolvedSubtitles = data.subtitles;
                }
            }

            state.rawStreamUrl = candidateUrl;
            state.streamReferer = referer;

            if (resolvedSubtitles.length > 0) {
                const seen = new Set(state.subtitles.map(s => s.url));
                for (const s of resolvedSubtitles) {
                    if (s && s.url && !seen.has(s.url)) {
                        seen.add(s.url);
                        state.subtitles.push({
                            label: s.label || s.lang || 'Subtitle',
                            lang: (s.lang || '').toLowerCase(),
                            url: s.url
                        });
                    }
                }
            }

            // Detect direct MP4 vs HLS M3U8
            const lowerUrl = candidateUrl.toLowerCase();
            const isDirectMp4 =
                (lowerUrl.includes('.mp4') || lowerUrl.includes('.mkv') || lowerUrl.includes('tokyoinsider.com')) &&
                !lowerUrl.includes('.m3u8');

            if (isDirectMp4) {
                await probeDirectMp4(candidateUrl);
            } else {
                await probeHlsManifest(candidateUrl);
            }

            syncSubtitlesFromContext();
        } catch (err) {
            state.probeError = (err && err.message) ? err.message : 'Unable to probe this server stream.';
        } finally {
            state.probing = false;
            renderModal();
        }
    }

    async function probeDirectMp4(rawUrl) {
        state.streamKind = 'mp4';
        state.selectedFormat = 'mp4';
        let contentLength = 0;
        try {
            const { response } = await smartFetch(rawUrl, { range: 'bytes=0-1' });
            const cr = response.headers.get('content-range');
            if (cr && cr.includes('/')) {
                contentLength = parseInt(cr.split('/')[1], 10) || 0;
            } else {
                contentLength = parseInt(response.headers.get('content-length') || '0', 10) || 0;
            }
        } catch (_) {
            // Direct probe failed; still allow direct link download or retry on download
        }

        state.variants = [{
            index: 0,
            label: 'Direct MP4 (Original)',
            resolution: 'Native',
            height: 1080,
            bandwidth: 0,
            codecs: 'MP4',
            url: rawUrl,
            estimatedBytes: contentLength
        }];
        state.selectedVariantIdx = 0;
        state.totalBytesEstimate = contentLength;
    }

    async function probeHlsManifest(rawUrl) {
        const { response } = await smartFetch(rawUrl);
        const text = await response.text();

        if (!text || !text.includes('#EXTM3U')) {
            throw new Error('Server did not return a valid HLS (.m3u8) playlist. Try switching to another server.');
        }

        state.streamKind = 'hls';

        if (text.includes('#EXT-X-STREAM-INF')) {
            const master = parseMasterPlaylist(text, rawUrl);
            state.variants = master.variants;
            state.audioTracks = master.audioTracks;
            state.manifestSubtitles = master.subtitles;
            if (state.audioTracks.length > 0) {
                const defIdx = state.audioTracks.findIndex(a => a.isDefault);
                state.selectedAudioIdx = defIdx >= 0 ? defIdx : 0;
            }
            if (state.variants.length === 0) {
                throw new Error('Master playlist contains no video quality variants.');
            }
            state.selectedVariantIdx = 0;
            await inspectSelectedVariant(0);
        } else {
            // Single-variant media playlist
            state.variants = [{
                index: 0,
                label: 'Original Quality',
                resolution: 'Source',
                height: 0,
                bandwidth: 0,
                codecs: '',
                url: rawUrl
            }];
            state.selectedVariantIdx = 0;
            applyParsedMediaPlaylist(text, rawUrl, 0);
        }
    }

    async function inspectSelectedVariant(variantIdx) {
        const variant = state.variants[variantIdx];
        if (!variant || state.streamKind !== 'hls') return;
        state.selectedVariantIdx = variantIdx;
        try {
            const { response } = await smartFetch(variant.url);
            const text = await response.text();
            applyParsedMediaPlaylist(text, variant.url, variantIdx);
            await inspectSelectedAudioTrack();
        } catch (err) {
            state.probeError = `Could not inspect quality variant: ${err.message || err}`;
        }
    }

    async function inspectSelectedAudioTrack() {
        state.activeAudioSegments = [];
        state.activeAudioUrl = '';
        const variant = state.variants[state.selectedVariantIdx];
        if (!variant || state.audioTracks.length === 0) return;

        let chosen = state.selectedAudioIdx >= 0 ? state.audioTracks[state.selectedAudioIdx] : null;
        if (!chosen && variant.audioGroup) {
            chosen = state.audioTracks.find(a => a.groupId === variant.audioGroup && a.isDefault)
                || state.audioTracks.find(a => a.groupId === variant.audioGroup)
                || null;
            if (chosen) state.selectedAudioIdx = chosen.index;
        }
        if (!chosen || !chosen.url) return;

        try {
            const { response } = await smartFetch(chosen.url);
            const text = await response.text();
            if (text && text.includes('#EXTM3U')) {
                const parsedAudio = parseMediaPlaylist(text, chosen.url);
                if (!parsedAudio.drmDetected && parsedAudio.segments.length > 0) {
                    state.activeAudioUrl = chosen.url;
                    state.activeAudioSegments = parsedAudio.segments;
                }
            }
        } catch (_) {
            // Optional audio track probe failed; proceed with video playlist
        }
    }

    function applyParsedMediaPlaylist(text, mediaUrl, variantIdx) {
        const parsed = parseMediaPlaylist(text, mediaUrl);
        if (parsed.drmDetected) {
            state.streamKind = 'drm';
            state.probeError = `DRM-protected stream (${parsed.drmMethod}) cannot be losslessly remuxed in browser. Pick a standard HLS server.`;
            return;
        }
        state.activeMediaPlaylistUrl = mediaUrl;
        state.activeMediaPlaylistText = text;
        state.activeSegments = parsed.segments;
        state.activeInitUrl = parsed.initMapUrl;
        state.segmentCount = parsed.segments.length;
        state.durationSec = parsed.totalDuration || state.durationSec;
        state.isFmp4 = parsed.isFmp4;
        state.hasAes128 = parsed.hasAes128;

        // Estimate file sizes across all variants using bandwidth * duration
        for (const v of state.variants) {
            if (v.bandwidth > 0 && state.durationSec > 0) {
                v.estimatedBytes = Math.round((v.bandwidth / 8) * state.durationSec);
            }
        }
        const curV = state.variants[variantIdx];
        state.totalBytesEstimate = (curV && curV.estimatedBytes) ? curV.estimatedBytes : 0;
    }

    /* ------------------------------------------------------------------
     * PAUSE / RESUME / CANCEL PRIMITIVES
     * ------------------------------------------------------------------ */

    function waitIfPaused(signal) {
        if (!state.paused) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const onAbort = () => reject(new DOMException('Download cancelled', 'AbortError'));
            if (signal) {
                if (signal.aborted) return onAbort();
                signal.addEventListener('abort', onAbort, { once: true });
            }
            state.pauseWaiters.push(() => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve();
            });
        });
    }

    function togglePauseDownload() {
        if (!state.downloading) return;
        state.paused = !state.paused;
        if (!state.paused) {
            const waiters = state.pauseWaiters.splice(0, state.pauseWaiters.length);
            waiters.forEach(fn => fn());
            state.statusText = 'Resuming download...';
        } else {
            state.statusText = 'Paused';
            state.speedBps = 0;
        }
        renderModal();
        updateMiniPill();
    }

    function cancelDownload() {
        if (state.abortCtrl) {
            try { state.abortCtrl.abort(); } catch (_) {}
        }
        state.paused = false;
        const waiters = state.pauseWaiters.splice(0, state.pauseWaiters.length);
        waiters.forEach(fn => fn());
        state.downloading = false;
        state.statusText = 'Download cancelled';
        state.speedBps = 0;
        releaseWakeLock();
        syncPageTitle(0);
        renderModal();
        updateMiniPill();
    }

    /* ------------------------------------------------------------------
     * MAIN DOWNLOAD EXECUTION ENGINE
     * ------------------------------------------------------------------ */

    async function startDownload() {
        if (state.downloading || state.probing) return;
        if (!state.rawStreamUrl) {
            notify('Select and probe a server stream first');
            return;
        }

        const baseName = buildBaseFilename();

        // Format 3: Direct M3U8 Playlist Export (Instant, Zero Bandwidth)
        if (state.selectedFormat === 'm3u8' && state.streamKind === 'hls') {
            exportDirectM3u8(baseName);
            if (state.includeSubtitleWithVideo && state.selectedSubtitleIdx >= 0 && state.subtitles[state.selectedSubtitleIdx]) {
                bgSleep(1400).then(() => {
                    downloadSubtitleTrack(state.subtitles[state.selectedSubtitleIdx], state.subtitleFormat, baseName).catch(() => {});
                });
            }
            return;
        }

        clearCompletedBlobs();

        state.downloading = true;
        state.paused = false;
        state.errorText = '';
        state.downloadedBytes = 0;
        state.completedSegments = 0;
        state.totalSegments = state.activeSegments.length;
        state.speedBps = 0;
        state.etaSec = 0;
        state.abortCtrl = new AbortController();
        const signal = state.abortCtrl.signal;

        const targetExt = (state.streamKind === 'mp4' || state.selectedFormat === 'mp4') ? 'mp4' : 'ts';
        const finalFilename = `${baseName}.${targetExt}`;

        // Try File System Access API for direct-to-disk zero-RAM streaming on top-level Chromium desktop
        let fileWritable = null;
        let isTopLevel = false;
        try { isTopLevel = global.self === global.top; } catch (_) { isTopLevel = false; }
        if (isTopLevel && typeof global.showSaveFilePicker === 'function') {
            try {
                const mime = targetExt === 'mp4' ? 'video/mp4' : 'video/mp2t';
                const handle = await global.showSaveFilePicker({
                    suggestedName: finalFilename,
                    types: [{
                        description: targetExt === 'mp4' ? 'Lossless MP4 Video' : 'Lossless MPEG-TS Video',
                        accept: { [mime]: [`.${targetExt}`] }
                    }]
                });
                fileWritable = await handle.createWritable();
            } catch (pickerErr) {
                if (pickerErr && pickerErr.name === 'AbortError') {
                    // User closed save dialog
                    state.downloading = false;
                    state.statusText = '';
                    renderModal();
                    updateMiniPill();
                    return;
                }
                // Fallback silently to slab-buffered Blob download
                fileWritable = null;
            }
        }

        acquireWakeLock();
        renderModal();
        updateMiniPill();

        try {
            let savedInfo = null;
            if (state.streamKind === 'mp4') {
                savedInfo = await downloadProgressiveMp4(state.rawStreamUrl, finalFilename, fileWritable, signal);
            } else {
                savedInfo = await downloadHlsSegments(finalFilename, targetExt, fileWritable, signal);
            }

            if (fileWritable) {
                await fileWritable.close();
                fileWritable = null;
                savedInfo = {
                    blobUrl: null,
                    filename: (savedInfo && savedInfo.filename) || finalFilename,
                    sizeBytes: state.downloadedBytes,
                    ext: targetExt,
                    savedToDisk: true,
                    embeddedSubtitle: Boolean(savedInfo && savedInfo.embeddedSubtitle)
                };
            }

            state.completedDownload = savedInfo;
            const actualFilename = (savedInfo && savedInfo.filename) || finalFilename;
            const subBaked = Boolean(savedInfo && savedInfo.embeddedSubtitle);
            state.statusText = `Ready · ${actualFilename} (${formatBytes(savedInfo ? savedInfo.sizeBytes : state.downloadedBytes)})${subBaked ? ' · Subtitles inside MP4' : ''}`;
            state.phaseText = subBaked ? 'Completed (Subtitles Embedded)' : 'Completed';
            notify(subBaked ? `Video ready with embedded subtitles: ${actualFilename}` : `Video ready: ${actualFilename}`);

            // Only download a separate sidecar subtitle file if it wasn't already embedded inside the MP4
            if (!subBaked && state.includeSubtitleWithVideo && state.selectedSubtitleIdx >= 0 && state.subtitles[state.selectedSubtitleIdx]) {
                const chosenSub = state.subtitles[state.selectedSubtitleIdx];
                const chosenSubFmt = state.subtitleFormat;
                await bgSleep(2200);
                try {
                    await downloadSubtitleTrack(chosenSub, chosenSubFmt, baseName);
                } catch (subErr) {
                    notify('Video ready, but subtitle download failed');
                }
            }
        } catch (err) {
            if (fileWritable) {
                try { await fileWritable.abort(); } catch (_) {}
            }
            if (err && err.name === 'AbortError') {
                state.statusText = 'Download cancelled';
            } else {
                state.errorText = (err && err.message) ? err.message : 'Download failed';
                state.statusText = 'Failed';
            }
        } finally {
            state.downloading = false;
            state.paused = false;
            state.abortCtrl = null;
            state.speedBps = 0;
            releaseWakeLock();
            syncPageTitle(100);
            renderModal();
            updateMiniPill();
        }
    }

    function exportDirectM3u8(baseName) {
        const variant = state.variants[state.selectedVariantIdx];
        const selectedAudio = (state.selectedAudioIdx >= 0 && state.audioTracks[state.selectedAudioIdx]) || null;
        const targetMediaUrl = state.activeMediaPlaylistUrl || (variant ? variant.url : state.rawStreamUrl);
        let content = '';

        if (selectedAudio && selectedAudio.url && variant) {
            // Multi-track direct master playlist pairing exact chosen video quality + audio language
            const groupId = selectedAudio.groupId || 'audio-main';
            const resAttr = variant.resolution ? `,RESOLUTION=${variant.resolution}` : '';
            const codecsAttr = variant.codecs ? `,CODECS="${variant.codecs}"` : '';
            content = [
                '#EXTM3U',
                '#EXT-X-VERSION:3',
                `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="${groupId}",NAME="${selectedAudio.name}",LANGUAGE="${selectedAudio.lang || 'und'}",DEFAULT=YES,AUTOSELECT=YES,URI="${selectedAudio.url}"`,
                `#EXT-X-STREAM-INF:BANDWIDTH=${variant.bandwidth || 4000000}${resAttr}${codecsAttr},AUDIO="${groupId}"`,
                targetMediaUrl
            ].join('\n') + '\n';
        } else if (state.activeSegments.length > 0) {
            // Build a pure, spec-compliant direct media M3U8 pointing directly to raw upstream segment URLs
            const lines = [
                '#EXTM3U',
                '#EXT-X-VERSION:3',
                '#EXT-X-TARGETDURATION:10',
                '#EXT-X-MEDIA-SEQUENCE:0'
            ];
            if (state.activeInitUrl) {
                lines.push(`#EXT-X-MAP:URI="${state.activeInitUrl}"`);
            }
            let lastKeyUri = '';
            for (const seg of state.activeSegments) {
                if (seg.key && seg.key.method === 'AES-128' && seg.key.uri !== lastKeyUri) {
                    lastKeyUri = seg.key.uri;
                    lines.push(`#EXT-X-KEY:METHOD=AES-128,URI="${seg.key.uri}"${seg.key.ivHex ? `,IV=${seg.key.ivHex}` : ''}`);
                }
                lines.push(`#EXTINF:${(seg.duration || 4).toFixed(3)},`);
                lines.push(seg.url);
            }
            lines.push('#EXT-X-ENDLIST');
            content = lines.join('\n') + '\n';
        } else {
            // Pure master wrapper pointing directly to raw media stream URL (NEVER HTML embed)
            content = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=${variant?.bandwidth || 4000000}\n${targetMediaUrl}\n`;
        }

        const filename = `${baseName}.m3u8`;
        triggerBlobDownload(new Blob([content], { type: 'application/vnd.apple.mpegurl;charset=utf-8' }), filename);
        notify(`Saved direct M3U8 playlist: ${filename}`);
    }

    async function downloadProgressiveMp4(rawUrl, filename, fileWritable, signal) {
        state.phaseText = 'Streaming direct MP4';
        state.statusText = 'Connecting to CDN...';
        updateProgressUI();

        const { response } = await smartFetch(rawUrl, { signal, isSegment: true });
        const total = parseInt(response.headers.get('content-length') || '0', 10) || state.totalBytesEstimate || 0;
        state.totalBytesEstimate = total;
        state.totalSegments = 1;

        const reader = response.body && response.body.getReader ? response.body.getReader() : null;
        if (!reader) {
            const buf = await response.arrayBuffer();
            const u8 = new Uint8Array(buf);
            state.downloadedBytes = u8.byteLength;
            state.completedSegments = 1;
            if (fileWritable) {
                await fileWritable.write(u8);
                return null;
            }
            const blob = new Blob([u8], { type: 'video/mp4' });
            const blobUrl = triggerBlobDownload(blob, filename, { keepAlive: true });
            return { blobUrl, filename, sizeBytes: blob.size, ext: 'mp4', savedToDisk: false };
        }

        const memChunks = fileWritable ? null : [];
        const speedWindow = [];
        let lastUi = 0;

        while (true) {
            await waitIfPaused(signal);
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
                state.downloadedBytes += value.byteLength;
                const now = performance.now();
                speedWindow.push({ t: now, b: value.byteLength });
                while (speedWindow.length > 1 && now - speedWindow[0].t > 3000) speedWindow.shift();

                if (fileWritable) {
                    await fileWritable.write(value);
                } else {
                    memChunks.push(value);
                }
                if (now - lastUi > 220) {
                    lastUi = now;
                    const winSec = Math.max(0.25, (now - speedWindow[0].t) / 1000);
                    let winBytes = 0;
                    for (let i = 0; i < speedWindow.length; i++) winBytes += speedWindow[i].b;
                    state.speedBps = winBytes / winSec;
                    state.etaSec = total > state.downloadedBytes && state.speedBps > 0 ? (total - state.downloadedBytes) / state.speedBps : 0;
                    state.statusText = `${formatBytes(state.downloadedBytes)}${total ? ` / ${formatBytes(total)}` : ''}`;
                    updateProgressUI();
                }
            }
        }

        state.completedSegments = 1;
        if (!fileWritable) {
            const blob = new Blob(memChunks, { type: 'video/mp4' });
            const blobUrl = triggerBlobDownload(blob, filename, { keepAlive: true });
            return { blobUrl, filename, sizeBytes: blob.size, ext: 'mp4', savedToDisk: false };
        }
        return null;
    }

    function abortableSleep(ms, signal) {
        return bgSleep(ms, signal);
    }

    async function fetchSegmentWithRetry(seg, signal, rateControl) {
        let lastErr = null;
        const range = seg.byteRange
            ? `bytes=${seg.byteRange.offset}-${seg.byteRange.offset + seg.byteRange.length - 1}`
            : null;

        const maxAttempts = 8;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            await waitIfPaused(signal);
            // Respect shared worker cooldown gate if another worker hit HTTP 429/503
            if (rateControl && rateControl.cooldownUntil > Date.now()) {
                await bgSleep(rateControl.cooldownUntil - Date.now(), signal);
                await waitIfPaused(signal);
            }
            if (rateControl && rateControl.pacingDelayMs > 0) {
                await bgSleep(rateControl.pacingDelayMs, signal);
            }
            try {
                const { response } = await smartFetch(seg.url, { signal, range, isSegment: true });
                let bytes = new Uint8Array(await response.arrayBuffer());
                if (seg.key && seg.key.method === 'AES-128') {
                    bytes = await decryptAes128Segment(bytes, seg.key, seg.seq, signal);
                }
                if (!state.isFmp4) {
                    bytes = cleanTsBuffer(bytes);
                }
                // Auto-recovery: ramp concurrency back up and decay pacing after clean segments
                if (rateControl && (rateControl.pacingDelayMs > 0 || rateControl.maxWorkers < rateControl.targetWorkers)) {
                    rateControl.cleanStreak = (rateControl.cleanStreak || 0) + 1;
                    if (rateControl.cleanStreak >= 6) {
                        rateControl.pacingDelayMs = Math.max(0, rateControl.pacingDelayMs - 80);
                        if (rateControl.maxWorkers < rateControl.targetWorkers) {
                            rateControl.maxWorkers++;
                        }
                        rateControl.cleanStreak = 0;
                    }
                }
                return bytes;
            } catch (err) {
                if (err && err.name === 'AbortError') throw err;
                lastErr = err;
                const isRateLimited = Boolean(err && (err.httpStatus === 429 || err.httpStatus === 503));
                const isTransient = isRateLimited || (err && (err.httpStatus === 502 || err.httpStatus === 504 || !err.httpStatus));

                if (!isRateLimited && attempt >= 4) {
                    break;
                }

                let waitMs = isRateLimited
                    ? (err.retryAfterMs || Math.min(20000, 1800 * Math.pow(1.5, attempt - 1)))
                    : Math.min(4500, attempt * 600);
                // Add slight jitter so workers don't stampede simultaneously
                waitMs = Math.round(waitMs + Math.random() * 400);

                if (isRateLimited && rateControl) {
                    rateControl.hits = (rateControl.hits || 0) + 1;
                    rateControl.cleanStreak = 0;
                    rateControl.cooldownUntil = Math.max(rateControl.cooldownUntil || 0, Date.now() + waitMs);
                    rateControl.maxWorkers = Math.max(2, Math.floor(rateControl.maxWorkers / 2));
                    rateControl.pacingDelayMs = Math.min(450, (rateControl.pacingDelayMs || 60) + 90);
                    state.statusText = `CDN busy (429) — cooling ${(waitMs / 1000).toFixed(1)}s (${rateControl.maxWorkers}x workers)`;
                    updateProgressUI();
                }

                if (!isTransient) break;
                await bgSleep(waitMs, signal);
            }
        }
        throw lastErr || new Error(`Segment #${seg.index + 1} failed after retries`);
    }

    async function downloadHlsSegments(filename, targetExt, fileWritable, signal) {
        const segments = state.activeSegments;
        if (!segments || segments.length === 0) {
            throw new Error('No media segments found in the selected HLS playlist.');
        }

        const wantMp4Remux = targetExt === 'mp4' && !state.isFmp4;
        let mp4Muxer = null;
        if (wantMp4Remux) {
            if (typeof global.LosslessTsToMp4Muxer === 'function') {
                mp4Muxer = new global.LosslessTsToMp4Muxer(fileWritable ? {
                    onWriteChunk: async (chunk) => {
                        await fileWritable.write(chunk);
                    },
                    onPatchMdatSize: async (position, sizeBytes) => {
                        await fileWritable.write({ type: 'write', position, data: sizeBytes });
                    }
                } : {});
                await mp4Muxer.init();
            } else {
                notify('Standard MP4 muxer unavailable — saving as raw lossless TS');
            }
        }

        const memChunks = (fileWritable || mp4Muxer) ? null : [];
        const fallbackRawTsChunks = (!fileWritable && mp4Muxer) ? [] : null;
        let hevcFallbackTriggered = false;

        // Write fMP4 init map first if present
        if (state.isFmp4 && state.activeInitUrl) {
            state.phaseText = 'Fetching CMAF init segment';
            updateProgressUI();
            const { response } = await smartFetch(state.activeInitUrl, { signal, isSegment: true });
            const initBytes = new Uint8Array(await response.arrayBuffer());
            if (fileWritable) {
                await fileWritable.write(initBytes);
            } else {
                memChunks.push(initBytes);
            }
            state.downloadedBytes += initBytes.byteLength;
        }

        state.phaseText = mp4Muxer ? 'Downloading & lossless MP4 muxing' : (state.isFmp4 ? 'Downloading lossless fMP4' : 'Downloading lossless TS');
        state.totalSegments = segments.length;
        updateProgressUI();

        const readyQueue = new Map(); // idx -> { segBytes, audBytes, discontinuity }
        let nextToFetch = 0;
        let nextToWrite = 0;
        let writeChain = Promise.resolve();
        let workerError = null;

        const speedWindow = [];
        let lastUi = 0;

        async function flushOrdered() {
            while (readyQueue.has(nextToWrite)) {
                const item = readyQueue.get(nextToWrite);
                readyQueue.delete(nextToWrite);
                const curIdx = nextToWrite;
                nextToWrite++;

                if (mp4Muxer && !hevcFallbackTriggered) {
                    if (fallbackRawTsChunks && curIdx < 2) {
                        fallbackRawTsChunks.push(item.segBytes);
                    }
                    await mp4Muxer.pushTsSegment(item.segBytes, item.discontinuity);
                    if (item.audBytes && item.audBytes.byteLength > 0) {
                        await mp4Muxer.pushSeparateAudioSegment(item.audBytes, item.discontinuity);
                    }

                    // Clean fallback if HEVC/H.265 detected (saves raw lossless .ts instead of broken MP4)
                    if (mp4Muxer.unsupportedCodec && !fileWritable) {
                        const codecName = mp4Muxer.unsupportedCodec;
                        hevcFallbackTriggered = true;
                        mp4Muxer = null;
                        notify(`${codecName} stream detected — saving as raw lossless .ts`);
                    } else if (curIdx === 1 && fallbackRawTsChunks) {
                        fallbackRawTsChunks.length = 0;
                    }
                } else {
                    const outArr = memChunks || fallbackRawTsChunks;
                    if (fileWritable) {
                        await fileWritable.write(item.segBytes);
                    } else if (outArr) {
                        outArr.push(item.segBytes);
                    }
                }
            }
        }

        // Probe first segment route to unlock maximum parallel direct CDN throughput (10x direct, 6x proxy)
        const segHost = getHostname(segments[0].url);
        const initialProxy = segHost && hostTransportCache.get(segHost) === 'proxy';
        const workerPoolSize = Math.min(state.concurrency || DEFAULT_DIRECT_WORKERS, segments.length);
        const initialTarget = initialProxy ? Math.min(DEFAULT_PROXY_WORKERS, workerPoolSize) : workerPoolSize;

        const rateControl = {
            cooldownUntil: 0,
            pacingDelayMs: 0,
            maxWorkers: initialTarget,
            targetWorkers: initialTarget,
            hits: 0,
            cleanStreak: 0
        };

        async function worker(workerId) {
            while (!workerError) {
                if (signal.aborted) return;
                await waitIfPaused(signal);

                // Memory backpressure: only pause fetching if >18 segments are queued waiting for ordered flush
                while (!workerError && !signal.aborted && readyQueue.size >= 18) {
                    await bgSleep(80, signal);
                }

                // Dynamically park excess workers when rateControl throttles concurrency down
                while (!workerError && !signal.aborted && workerId >= rateControl.maxWorkers) {
                    if (nextToFetch >= segments.length) return;
                    await bgSleep(250, signal);
                }
                if (workerError || signal.aborted) return;

                const idx = nextToFetch++;
                if (idx >= segments.length) return;

                try {
                    const segBytes = await fetchSegmentWithRetry(segments[idx], signal, rateControl);
                    // After segment 0 succeeds, tune worker ceiling based on actual segment transport
                    if (idx === 0) {
                        const actualRoute = segHost ? hostTransportCache.get(segHost) : null;
                        if (actualRoute === 'direct' && rateControl.hits === 0) {
                            rateControl.targetWorkers = workerPoolSize;
                            rateControl.maxWorkers = workerPoolSize;
                            rateControl.pacingDelayMs = 0;
                        } else if (actualRoute === 'proxy' && rateControl.hits === 0) {
                            const proxyCap = Math.min(DEFAULT_PROXY_WORKERS, workerPoolSize);
                            rateControl.targetWorkers = proxyCap;
                            rateControl.maxWorkers = proxyCap;
                            rateControl.pacingDelayMs = 0;
                        }
                    }

                    let audBytes = null;
                    if (state.activeAudioSegments && state.activeAudioSegments[idx] && !state.isFmp4) {
                        try {
                            audBytes = await fetchSegmentWithRetry(state.activeAudioSegments[idx], signal, rateControl);
                        } catch (_) {
                            audBytes = null;
                        }
                    }

                    const addedBytes = segBytes.byteLength + (audBytes ? audBytes.byteLength : 0);
                    state.downloadedBytes += addedBytes;
                    state.completedSegments++;

                    const now = performance.now();
                    speedWindow.push({ t: now, b: addedBytes });
                    while (speedWindow.length > 1 && now - speedWindow[0].t > 3000) speedWindow.shift();

                    readyQueue.set(idx, {
                        segBytes,
                        audBytes,
                        discontinuity: Boolean(segments[idx].discontinuity)
                    });

                    // Pipeline ordered muxing/disk writes asynchronously WITHOUT blocking this worker from fetching the next segment!
                    writeChain = writeChain.then(() => flushOrdered()).catch((e) => {
                        if (!workerError) workerError = e;
                    });

                    if (now - lastUi > 180 || state.completedSegments === segments.length) {
                        lastUi = now;
                        const winSec = Math.max(0.25, (now - speedWindow[0].t) / 1000);
                        let winBytes = 0;
                        for (let i = 0; i < speedWindow.length; i++) winBytes += speedWindow[i].b;
                        state.speedBps = winBytes / winSec;
                        const avgBytesPerSeg = state.downloadedBytes / Math.max(1, state.completedSegments);
                        state.totalBytesEstimate = Math.round(avgBytesPerSeg * segments.length);
                        const remBytes = Math.max(0, state.totalBytesEstimate - state.downloadedBytes);
                        state.etaSec = state.speedBps > 0 ? remBytes / state.speedBps : 0;
                        state.statusText = `${state.completedSegments} / ${segments.length} chunks`;
                        updateProgressUI();
                    }
                } catch (err) {
                    if (!workerError) workerError = err;
                    return;
                }
            }
        }

        await Promise.all(Array.from({ length: workerPoolSize }, (_, wIdx) => worker(wIdx)));
        if (workerError) throw workerError;
        await writeChain;
        if (workerError) throw workerError;

        // If separate audio playlist has extra trailing segments beyond video count, finish them cleanly
        if (mp4Muxer && !hevcFallbackTriggered && state.activeAudioSegments && state.activeAudioSegments.length > segments.length) {
            for (let aIdx = segments.length; aIdx < state.activeAudioSegments.length; aIdx++) {
                try {
                    const tailAud = await fetchSegmentWithRetry(state.activeAudioSegments[aIdx], signal, rateControl);
                    await mp4Muxer.pushSeparateAudioSegment(tailAud, Boolean(state.activeAudioSegments[aIdx].discontinuity));
                } catch (_) {}
            }
        }

        if (mp4Muxer && !hevcFallbackTriggered) {
            let embeddedSubtitle = false;
            if (
                state.includeSubtitleWithVideo &&
                state.selectedSubtitleIdx >= 0 &&
                state.subtitles[state.selectedSubtitleIdx] &&
                typeof global.parseSubtitleTextToCues === 'function'
            ) {
                const chosenSub = state.subtitles[state.selectedSubtitleIdx];
                state.phaseText = 'Embedding subtitle inside MP4';
                state.statusText = `Fetching ${chosenSub.label || 'subtitle'}...`;
                updateProgressUI();
                try {
                    const rawSubText = await fetchSubtitleRawText(chosenSub, signal);
                    const cues = global.parseSubtitleTextToCues(rawSubText);
                    if (cues && cues.length > 0) {
                        mp4Muxer.setSubtitleCues(cues, chosenSub.lang || 'eng', chosenSub.label || 'Subtitles');
                        embeddedSubtitle = true;
                    }
                } catch (subEmbedErr) {
                    if (subEmbedErr && subEmbedErr.name === 'AbortError') throw subEmbedErr;
                    console.warn('[BingrDownloader] Inline subtitle embed skipped:', subEmbedErr);
                }
            }

            state.phaseText = embeddedSubtitle
                ? 'Finalizing MP4 with embedded subtitle track'
                : 'Finalizing standard MP4 index (moov)';
            updateProgressUI();
            const result = await mp4Muxer.finalize();
            const hasEmbeddedSub = embeddedSubtitle && (result.subtitleSamples > 0);
            if (!fileWritable) {
                if (result.videoSamples === 0 && result.audioSamples === 0) {
                    throw new Error('No H.264/AAC frames found in stream — try downloading as .TS format.');
                }
                const blob = new Blob(result.chunks, { type: 'video/mp4' });
                const blobUrl = triggerBlobDownload(blob, filename, { keepAlive: true });
                return { blobUrl, filename, sizeBytes: blob.size, ext: 'mp4', savedToDisk: false, embeddedSubtitle: hasEmbeddedSub };
            }
            return { blobUrl: null, filename, sizeBytes: state.downloadedBytes, ext: 'mp4', savedToDisk: true, embeddedSubtitle: hasEmbeddedSub };
        } else if (!fileWritable) {
            const outExt = hevcFallbackTriggered ? 'ts' : targetExt;
            const outName = filename.replace(/\.(mp4|ts)$/i, `.${outExt}`);
            const mime = outExt === 'mp4' ? 'video/mp4' : 'video/mp2t';
            const outParts = memChunks || fallbackRawTsChunks || [];
            const blob = new Blob(outParts, { type: mime });
            const blobUrl = triggerBlobDownload(blob, outName, { keepAlive: true });
            return { blobUrl, filename: outName, sizeBytes: blob.size, ext: outExt, savedToDisk: false, embeddedSubtitle: false };
        }
        return null;
    }

    /* ------------------------------------------------------------------
     * CLIPBOARD HELPERS (DIRECT URL & FFMPEG LOSSLESS COMMAND)
     * ------------------------------------------------------------------ */

    function copyTextToClipboard(text, label) {
        if (!text) return;
        const done = () => notify(`Copied ${label}`);
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
        } else {
            fallbackCopy(text, done);
        }
    }

    function fallbackCopy(text, cb) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); if (cb) cb(); } catch (_) {}
        document.body.removeChild(ta);
    }

    /* ------------------------------------------------------------------
     * MODAL UI & BACKGROUND MINIMIZED PILL RENDERING
     * ------------------------------------------------------------------ */

    function getModalEl() {
        return document.getElementById('bingrDownloadModal');
    }

    function computeProgressPct() {
        if (state.totalSegments > 0) {
            return Math.min(100, Math.round((state.completedSegments / state.totalSegments) * 100));
        }
        if (state.totalBytesEstimate > 0) {
            return Math.min(100, Math.round((state.downloadedBytes / state.totalBytesEstimate) * 100));
        }
        return state.completedDownload ? 100 : 0;
    }

    function ensureMiniPillEl() {
        let pill = document.getElementById('bingrDlMiniPill');
        if (pill) return pill;
        pill = document.createElement('button');
        pill.type = 'button';
        pill.id = 'bingrDlMiniPill';
        pill.className = 'hidden fixed bottom-20 left-4 z-[55] flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#0a0a0c]/95 backdrop-blur-md border border-zinc-700/80 shadow-2xl text-left text-xs text-white hover:border-zinc-500 transition-colors cursor-pointer max-w-[270px]';
        pill.addEventListener('click', (e) => {
            if (e) e.stopPropagation();
            openDownloadModal(true);
        });
        const host = document.getElementById('playerContainer') || document.body;
        host.appendChild(pill);
        return pill;
    }

    function updateMiniPill() {
        const pill = ensureMiniPillEl();
        const modal = getModalEl();
        const modalClosed = !modal || modal.classList.contains('hidden');
        const showPill = modalClosed && (state.downloading || Boolean(state.completedDownload));

        if (!showPill) {
            pill.classList.add('hidden');
            return;
        }

        const pct = computeProgressPct();
        pill.classList.remove('hidden');

        if (state.downloading) {
            const speedText = state.paused ? 'Paused' : formatSpeed(state.speedBps);
            pill.innerHTML = `
                <span class="w-2 h-2 rounded-full ${state.paused ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'} shrink-0"></span>
                <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-2 text-[11px] font-semibold text-zinc-100">
                        <span class="truncate">${state.paused ? 'Paused' : 'Downloading'} · ${formatBytes(state.downloadedBytes)} · ${escapeHtml(speedText)}</span>
                        <span class="font-mono tabular-nums text-white shrink-0">${pct}%</span>
                    </div>
                    <div class="w-full h-1.5 rounded-full bg-zinc-800 mt-1 overflow-hidden">
                        <div class="h-full bg-white transition-all duration-150" style="width:${pct}%"></div>
                    </div>
                </div>
            `;
        } else if (state.completedDownload) {
            pill.innerHTML = `
                <span class="w-2 h-2 rounded-full bg-emerald-400 shrink-0"></span>
                <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-2 text-[11px] font-semibold text-emerald-300">
                        <span class="truncate">Video Ready · Tap to Save</span>
                        <span class="font-mono tabular-nums text-zinc-300 shrink-0">${formatBytes(state.completedDownload.sizeBytes)}</span>
                    </div>
                    <div class="text-[10px] font-mono tabular-nums text-zinc-400 truncate mt-0.5">
                        ${escapeHtml(state.completedDownload.filename)}
                    </div>
                </div>
            `;
        }
    }

    /**
     * Zero-flicker surgical DOM update during active downloads (avoids tearing down modal DOM every 180ms).
     */
    function updateProgressUI() {
        const pct = computeProgressPct();
        syncPageTitle(pct);
        updateMiniPill();

        const pctEl = document.getElementById('dlProgPct');
        const barEl = document.getElementById('dlProgBar');
        const phaseEl = document.getElementById('dlProgPhase');
        const statusEl = document.getElementById('dlProgStatus');
        const statsEl = document.getElementById('dlProgStats');
        const transportEl = document.getElementById('dlTransportLabel');

        if (!pctEl || !barEl) {
            if (state.isOpen) renderModal();
            return;
        }

        pctEl.textContent = `${pct}%`;
        barEl.style.width = `${pct}%`;
        if (phaseEl) phaseEl.textContent = state.phaseText || state.statusText || '';
        if (statusEl) statusEl.textContent = state.statusText || '';
        if (statsEl) {
            statsEl.textContent = `${formatBytes(state.downloadedBytes)} · ${formatSpeed(state.speedBps)} · ETA ${formatEta(state.etaSec)}`;
        }
        if (transportEl) {
            if (state.transportMode === 'direct') {
                transportEl.textContent = 'Direct CDN · Zero Server Proxy';
                transportEl.className = 'text-emerald-400 font-medium';
            } else if (state.transportMode === 'hybrid-direct') {
                transportEl.textContent = 'Segments Direct CDN · Zero Proxy Data';
                transportEl.className = 'text-emerald-400 font-medium';
            } else if (state.transportMode === 'proxy-fallback') {
                transportEl.textContent = 'Proxy Fallback · Upstream CORS Restricted';
                transportEl.className = 'text-amber-400 font-medium';
            }
        }
    }

    function openDownloadModal(force) {
        const modal = getModalEl();
        const backdrop = document.getElementById('mobileModalBackdrop');
        if (!modal) return;

        const isHidden = modal.classList.contains('hidden');
        const shouldHide = force !== undefined ? !force : !isHidden;

        if (shouldHide) {
            modal.classList.add('hidden');
            state.isOpen = false;
            if (backdrop) backdrop.classList.add('hidden');
            updateMiniPill();
            if (state.downloading) {
                notify('Downloading in background — tap bottom-left progress pill anytime');
            }
            return;
        }

        if (typeof global.closeAllOpenModals === 'function') {
            global.closeAllOpenModals(false, 'bingrDownloadModal');
        }
        modal.classList.remove('hidden');
        state.isOpen = true;
        if (backdrop) backdrop.classList.remove('hidden');
        updateMiniPill();

        const ctx = getContext();
        state.mediaMode = ctx.isAnime ? 'anime' : ctx.mediaType;
        if (ctx.currentServer === 'anikoto_dub') {
            state.subDubMode = 'dub';
        }
        if (!state.selectedServer) {
            state.selectedServer = ctx.currentServer || (ctx.isAnime ? 'anikoto' : 'vidlink');
        }

        syncSubtitlesFromContext();

        // Auto-probe active stream immediately on first open or when episode/active stream changed
        const currentUnwrapped = unwrapProxyUrl(ctx.activeStreamUrl || '').rawUrl;
        const ctxKey = `${ctx.mediaId}:${ctx.season}:${ctx.episode}:${ctx.currentServer}`;
        const contextChanged = state.lastProbedKey !== ctxKey;
        if (!state.downloading && !state.probing && (contextChanged || !state.rawStreamUrl || (state.selectedServer === ctx.currentServer && currentUnwrapped && currentUnwrapped !== state.rawStreamUrl))) {
            state.lastProbedKey = ctxKey;
            state.selectedServer = ctx.currentServer || state.selectedServer;
            resolveServerStream(state.selectedServer, true);
        } else {
            renderModal();
        }
    }

    function renderModal() {
        const body = document.getElementById('bingrDownloadBody');
        if (!body) return;

        const ctx = getContext();
        const servers = getServersForCurrentMode();
        const isAnime = ctx.isAnime || ctx.mediaType === 'anime';
        const isSeries = ctx.mediaType === 'tv' || isAnime;
        const selectedVariant = state.variants[state.selectedVariantIdx] || null;
        const activeTargetUrl = state.activeMediaPlaylistUrl || (selectedVariant ? selectedVariant.url : state.rawStreamUrl);

        // Transport line (clean unboxed text, zero static pill boxes)
        let transportLabel = 'Ready to inspect direct CDN';
        let transportColor = 'text-zinc-400';
        if (state.probing) {
            transportLabel = 'Probing direct CDN connection...';
            transportColor = 'text-zinc-300';
        } else if (state.transportMode === 'direct') {
            transportLabel = 'Direct CDN · Zero Server Proxy';
            transportColor = 'text-emerald-400';
        } else if (state.transportMode === 'hybrid-direct') {
            transportLabel = 'Segments Direct CDN · Zero Proxy Data';
            transportColor = 'text-emerald-400';
        } else if (state.transportMode === 'proxy-fallback') {
            transportLabel = 'Proxy Fallback · Upstream CORS Restricted';
            transportColor = 'text-amber-400';
        }

        const pct = state.totalSegments > 0
            ? Math.min(100, Math.round((state.completedSegments / state.totalSegments) * 100))
            : (state.totalBytesEstimate > 0 ? Math.min(100, Math.round((state.downloadedBytes / state.totalBytesEstimate) * 100)) : 0);

        const titleMetaParts = [
            isAnime ? 'Anime' : (ctx.mediaType === 'tv' ? 'TV Series' : 'Movie'),
            isSeries ? (isAnime ? `Episode ${ctx.episode}` : `S${String(ctx.season).padStart(2, '0')} E${String(ctx.episode).padStart(2, '0')}`) : null,
            state.durationSec > 0 ? formatDuration(state.durationSec) : null,
            state.segmentCount > 0 ? `${state.segmentCount} chunks` : null
        ].filter(Boolean).join(' · ');

        const ffmpegCmd = activeTargetUrl
            ? (state.activeAudioUrl
                ? `ffmpeg -i "${activeTargetUrl}" -i "${state.activeAudioUrl}" -c copy "${buildBaseFilename()}.mp4"`
                : `ffmpeg -i "${activeTargetUrl}" -c copy "${buildBaseFilename()}.mp4"`)
            : '';

        body.innerHTML = `
            <!-- Title & Transport Metadata (Clean unboxed inline text) -->
            <div class="pb-2.5 border-b border-zinc-800 space-y-0.5">
                <div class="text-xs sm:text-sm font-bold text-white truncate">${escapeHtml(ctx.title)}</div>
                <div class="text-[11px] sm:text-xs text-zinc-400 flex items-center justify-between gap-2 flex-wrap">
                    <span class="truncate">${escapeHtml(titleMetaParts)}</span>
                    <span id="dlTransportLabel" class="${transportColor} font-medium shrink-0">${escapeHtml(transportLabel)}</span>
                </div>
            </div>

            <!-- Anime Sub / Dub Segmented Switcher -->
            ${isAnime ? `
            <div class="pt-2.5">
                <div class="text-[11px] sm:text-xs font-medium text-zinc-400 mb-1">Language Mode</div>
                <div class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-zinc-900 border border-zinc-800">
                    <button type="button" data-dl-subdub="sub" class="min-h-[34px] sm:min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${state.subDubMode === 'sub' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'}">
                        Japanese Sub
                    </button>
                    <button type="button" data-dl-subdub="dub" class="min-h-[34px] sm:min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${state.subDubMode === 'dub' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'}">
                        English Dub
                    </button>
                </div>
            </div>
            ` : ''}

            <!-- Video Server Selector -->
            <div class="pt-2.5">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-[11px] sm:text-xs font-medium text-zinc-400">Video Server</span>
                    <button type="button" id="dlBtnReprobe" class="text-[11px] sm:text-xs text-zinc-300 hover:text-white underline underline-offset-2 cursor-pointer" ${state.probing || state.downloading ? 'disabled' : ''}>
                        ${state.probing ? 'Inspecting...' : 'Refresh stream'}
                    </button>
                </div>
                <div class="flex items-center gap-2 min-w-0">
                    <select id="dlServerSelect" class="flex-1 min-w-0 min-h-[36px] sm:min-h-[40px] rounded-xl bg-zinc-900 border border-zinc-800 px-2.5 sm:px-3 text-xs font-medium text-zinc-100 focus:border-zinc-500 cursor-pointer" ${state.downloading ? 'disabled' : ''}>
                        ${servers.map(s => `
                            <option value="${escapeHtml(s.id)}" ${state.selectedServer === s.id ? 'selected' : ''}>
                                ${escapeHtml(s.name)} — ${escapeHtml(s.note)}${s.id === ctx.currentServer ? ' (Active)' : ''}
                            </option>
                        `).join('')}
                        ${!servers.some(s => s.id === state.selectedServer) && state.selectedServer ? `
                            <option value="${escapeHtml(state.selectedServer)}" selected>${escapeHtml(state.selectedServer)} (Active)</option>
                        ` : ''}
                    </select>
                </div>
            </div>

            <!-- Quality / Resolution Variants -->
            <div class="pt-2.5">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-[11px] sm:text-xs font-medium text-zinc-400">Video Quality</span>
                    <span class="text-[11px] sm:text-xs font-mono tabular-nums text-zinc-500">
                        ${selectedVariant && selectedVariant.estimatedBytes ? `Est. ${formatBytes(selectedVariant.estimatedBytes)}` : ''}
                    </span>
                </div>

                ${state.probing ? `
                    <div class="py-3 px-3 rounded-xl bg-zinc-900/70 border border-zinc-800 text-xs text-zinc-400 flex items-center gap-2.5">
                        <span class="w-4 h-4 border-2 border-zinc-600 border-t-zinc-200 rounded-full animate-spin shrink-0"></span>
                        <span>Resolving raw stream and checking direct CDN access...</span>
                    </div>
                ` : state.probeError ? `
                    <div class="p-2.5 sm:p-3 rounded-xl bg-red-950/35 border border-red-900/60 text-xs text-red-200 space-y-1.5">
                        <div>${escapeHtml(state.probeError)}</div>
                        <button type="button" id="dlBtnRetryProbe" class="text-xs font-semibold text-white underline underline-offset-2 cursor-pointer">
                            Retry probe
                        </button>
                    </div>
                ` : state.variants.length > 0 ? `
                    <div class="grid grid-cols-2 gap-1.5 max-h-32 sm:max-h-36 overflow-y-auto custom-scrollbar">
                        ${state.variants.map((v, idx) => {
                            const active = idx === state.selectedVariantIdx;
                            const bwText = v.bandwidth > 0 ? `${(v.bandwidth / 1000000).toFixed(1)} Mbps` : (v.resolution || 'Direct');
                            const estText = v.estimatedBytes ? formatBytes(v.estimatedBytes) : '';
                            return `
                                <button type="button" data-dl-variant="${idx}" class="min-h-[38px] sm:min-h-[42px] px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-left transition-colors cursor-pointer border min-w-0 ${active ? 'bg-zinc-100 text-zinc-950 border-zinc-100' : 'bg-zinc-900 text-zinc-200 border-zinc-800 hover:bg-zinc-800'}" ${state.downloading ? 'disabled' : ''}>
                                    <div class="text-xs font-bold truncate">${escapeHtml(v.label)}</div>
                                    <div class="text-[10px] sm:text-[11px] font-mono tabular-nums ${active ? 'text-zinc-700' : 'text-zinc-400'} truncate">
                                        ${escapeHtml(bwText)}${estText ? ` · ${escapeHtml(estText)}` : ''}
                                    </div>
                                </button>
                            `;
                        }).join('')}
                    </div>
                ` : `
                    <div class="py-2.5 px-3 rounded-xl bg-zinc-900/70 border border-zinc-800 text-xs text-zinc-400">
                        Select a server above to inspect available video qualities.
                    </div>
                `}
            </div>

            <!-- HLS Audio Track Picker (Only shown when master manifest exposes multiple tracks) -->
            ${state.audioTracks.length > 1 ? `
            <div class="pt-2.5">
                <div class="text-[11px] sm:text-xs font-medium text-zinc-400 mb-1">Audio Track</div>
                <select id="dlAudioTrackSelect" class="w-full min-h-[36px] sm:min-h-[38px] rounded-xl bg-zinc-900 border border-zinc-800 px-2.5 sm:px-3 text-xs font-medium text-zinc-100 cursor-pointer" ${state.downloading ? 'disabled' : ''}>
                    ${state.audioTracks.map((a, idx) => `
                        <option value="${idx}" ${idx === state.selectedAudioIdx ? 'selected' : ''}>
                            ${escapeHtml(a.name)}${a.lang ? ` (${escapeHtml(a.lang.toUpperCase())})` : ''}
                        </option>
                    `).join('')}
                </select>
            </div>
            ` : ''}

            <!-- Output Format Selector (MP4 | TS | M3U8) -->
            <div class="pt-2.5">
                <div class="flex items-center justify-between gap-2 mb-1">
                    <span class="text-[11px] sm:text-xs font-medium text-zinc-400 shrink-0">Lossless Format</span>
                    <span class="text-[10px] sm:text-[11px] text-zinc-500 truncate">
                        ${state.selectedFormat === 'mp4' ? 'Lossless remux · Zero re-encode' : state.selectedFormat === 'ts' ? 'Raw cleaned MPEG-TS stream' : 'Direct playlist for VLC / 1DM / FFmpeg'}
                    </span>
                </div>
                <div class="grid grid-cols-3 gap-1 p-1 rounded-xl bg-zinc-900 border border-zinc-800">
                    <button type="button" data-dl-format="mp4" class="min-h-[34px] sm:min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${state.selectedFormat === 'mp4' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'}" ${state.downloading ? 'disabled' : ''}>
                        MP4
                    </button>
                    <button type="button" data-dl-format="ts" class="min-h-[34px] sm:min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${state.selectedFormat === 'ts' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'} ${state.streamKind === 'mp4' ? 'opacity-40' : ''}" ${state.downloading || state.streamKind === 'mp4' ? 'disabled' : ''}>
                        TS
                    </button>
                    <button type="button" data-dl-format="m3u8" class="min-h-[34px] sm:min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${state.selectedFormat === 'm3u8' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'} ${state.streamKind === 'mp4' ? 'opacity-40' : ''}" ${state.downloading || state.streamKind === 'mp4' ? 'disabled' : ''}>
                        M3U8
                    </button>
                </div>
            </div>

            <!-- Subtitle Track Picker -->
            <div class="pt-2.5 border-t border-zinc-800 mt-2.5">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-[11px] sm:text-xs font-medium text-zinc-400">Subtitle Track</span>
                    <button type="button" id="dlBtnFetchSubs" class="text-[11px] sm:text-xs text-zinc-300 hover:text-white underline underline-offset-2 cursor-pointer" ${state.fetchingSubtitles ? 'disabled' : ''}>
                        ${state.fetchingSubtitles ? 'Searching...' : 'Find more'}
                    </button>
                </div>
                <div class="flex items-center gap-1.5 min-w-0">
                    <select id="dlSubtitleSelect" class="flex-1 min-w-0 min-h-[36px] sm:min-h-[38px] rounded-xl bg-zinc-900 border border-zinc-800 px-2.5 sm:px-3 text-xs font-medium text-zinc-100 cursor-pointer">
                        <option value="-1" ${state.selectedSubtitleIdx === -1 ? 'selected' : ''}>None</option>
                        ${state.subtitles.map((sub, idx) => `
                            <option value="${idx}" ${idx === state.selectedSubtitleIdx ? 'selected' : ''}>
                                ${escapeHtml(sub.label)}${sub.lang ? ` (${escapeHtml(sub.lang.toUpperCase())})` : ''}
                            </option>
                        `).join('')}
                    </select>
                    <select id="dlSubtitleFmtSelect" class="w-[68px] sm:w-20 shrink-0 min-h-[36px] sm:min-h-[38px] rounded-xl bg-zinc-900 border border-zinc-800 px-1.5 sm:px-2 text-xs font-mono text-zinc-100 cursor-pointer">
                        <option value="srt" ${state.subtitleFormat === 'srt' ? 'selected' : ''}>.SRT</option>
                        <option value="vtt" ${state.subtitleFormat === 'vtt' ? 'selected' : ''}>.VTT</option>
                    </select>
                    <button type="button" id="dlBtnSaveSubOnly" class="min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] sm:text-xs font-semibold text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer ${state.selectedSubtitleIdx < 0 ? 'opacity-40' : ''}" ${state.selectedSubtitleIdx < 0 ? 'disabled' : ''}>
                        Save Sub
                    </button>
                </div>
                ${state.selectedSubtitleIdx >= 0 ? `
                <label class="mt-2 flex items-center gap-2 text-[11px] sm:text-xs text-zinc-300 cursor-pointer select-none">
                    <input type="checkbox" id="dlChkIncludeSub" class="rounded bg-zinc-900 border-zinc-700 shrink-0" ${state.includeSubtitleWithVideo ? 'checked' : ''} />
                    <span class="leading-snug">${(state.selectedFormat === 'mp4' && state.streamKind !== 'mp4' && !state.isFmp4) ? 'Embed subtitle directly inside .MP4 video' : 'Save matching subtitle file alongside video'}</span>
                </label>
                ` : ''}
            </div>

            <!-- Transfer Policy Toggle -->
            <div class="pt-2 flex items-center justify-between gap-2 text-[11px] sm:text-xs text-zinc-400">
                <label class="flex items-center gap-2 cursor-pointer select-none">
                    <input type="checkbox" id="dlChkStrictDirect" class="rounded bg-zinc-900 border-zinc-700 shrink-0" ${state.directOnlyStrict ? 'checked' : ''} ${state.downloading ? 'disabled' : ''} />
                    <span class="leading-snug">Strict zero-proxy only (disable CORS fallback)</span>
                </label>
            </div>

            <!-- Live Progress Area (Mobile-Optimized Bar) -->
            ${(state.downloading || state.statusText || state.errorText || state.completedDownload) ? `
            <div class="mt-2.5 p-2.5 sm:p-3 rounded-xl bg-zinc-900/90 border border-zinc-800 space-y-1.5 sm:space-y-2">
                <div class="flex items-center justify-between text-xs gap-2">
                    <span id="dlProgPhase" class="font-semibold text-zinc-100 truncate">${escapeHtml(state.phaseText || state.statusText)}</span>
                    <span id="dlProgPct" class="font-mono tabular-nums text-zinc-200 font-bold shrink-0">${pct}%</span>
                </div>
                <div class="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                    <div id="dlProgBar" class="h-full bg-white transition-all duration-150" style="width: ${pct}%;"></div>
                </div>
                <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between text-[10px] sm:text-[11px] font-mono tabular-nums text-zinc-400 gap-0.5 sm:gap-2">
                    <span id="dlProgStatus" class="truncate">${escapeHtml(state.statusText)}</span>
                    <span id="dlProgStats" class="shrink-0 text-zinc-300 sm:text-zinc-400">${formatBytes(state.downloadedBytes)} · ${formatSpeed(state.speedBps)} · ETA ${formatEta(state.etaSec)}</span>
                </div>
                ${state.errorText ? `<div class="text-[11px] sm:text-xs text-red-400 break-words">${escapeHtml(state.errorText)}</div>` : ''}
                ${(!state.downloading && state.completedDownload && state.completedDownload.blobUrl) ? `
                <div class="pt-2 border-t border-zinc-800 flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <a id="dlBtnSaveReadyVideo" href="${state.completedDownload.blobUrl}" download="${escapeHtml(state.completedDownload.filename)}" class="flex-1 min-w-[150px] min-h-[36px] sm:min-h-[38px] px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer">
                        <span class="truncate">Save .${escapeHtml((state.completedDownload.ext || 'mp4').toUpperCase())} · ${formatBytes(state.completedDownload.sizeBytes)}</span>
                    </a>
                    ${state.completedSubtitle && state.completedSubtitle.blobUrl ? `
                    <a id="dlBtnSaveReadySub" href="${state.completedSubtitle.blobUrl}" download="${escapeHtml(state.completedSubtitle.filename)}" class="min-h-[36px] sm:min-h-[38px] px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold flex items-center justify-center whitespace-nowrap transition-colors cursor-pointer">
                        Save Sub
                    </a>
                    ` : ''}
                    <button type="button" id="dlBtnClearReady" class="min-h-[36px] sm:min-h-[38px] px-2.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-white text-xs cursor-pointer" title="Clear ready file from memory">
                        Clear
                    </button>
                </div>
                ` : ''}
            </div>
            ` : ''}

            <!-- Primary Action Row -->
            <div class="pt-2.5 mt-2 border-t border-zinc-800 space-y-2">
                ${state.downloading ? `
                    <div class="grid grid-cols-3 gap-1.5 sm:gap-2">
                        <button type="button" id="dlBtnMinimize" class="min-h-[38px] sm:min-h-[42px] px-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate">
                            Background
                        </button>
                        <button type="button" id="dlBtnPauseResume" class="min-h-[38px] sm:min-h-[42px] px-2 rounded-xl bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] sm:text-xs font-bold transition-colors cursor-pointer truncate">
                            ${state.paused ? 'Resume' : 'Pause'}
                        </button>
                        <button type="button" id="dlBtnCancel" class="min-h-[38px] sm:min-h-[42px] px-2 rounded-xl bg-zinc-900 hover:bg-red-950/60 border border-zinc-700 hover:border-red-700 text-zinc-200 text-[11px] sm:text-xs font-bold transition-colors cursor-pointer truncate">
                            Cancel
                        </button>
                    </div>
                ` : `
                    <button type="button" id="dlBtnStart" class="w-full min-h-[40px] sm:min-h-[44px] rounded-xl bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2" ${state.probing || !state.rawStreamUrl || state.streamKind === 'drm' || state.streamKind === 'embed' ? 'disabled' : ''}>
                        <span>${state.selectedFormat === 'm3u8' ? 'Download Direct .M3U8 Playlist' : `Download Lossless .${state.selectedFormat.toUpperCase()}`}</span>
                    </button>
                `}

                ${activeTargetUrl ? `
                <div class="grid grid-cols-2 gap-1.5 sm:gap-2">
                    <button type="button" id="dlBtnCopyUrl" class="min-h-[34px] sm:min-h-[36px] px-2.5 sm:px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer truncate">
                        Copy Stream URL
                    </button>
                    <button type="button" id="dlBtnCopyFfmpeg" class="min-h-[34px] sm:min-h-[36px] px-2.5 sm:px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer truncate">
                        Copy FFmpeg Cmd
                    </button>
                </div>
                ` : ''}
            </div>
        `;

        bindModalEvents(activeTargetUrl, ffmpegCmd);
    }

    function bindModalEvents(activeTargetUrl, ffmpegCmd) {
        const body = document.getElementById('bingrDownloadBody');
        if (!body) return;

        body.querySelectorAll('[data-dl-subdub]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (state.downloading) return;
                const mode = btn.getAttribute('data-dl-subdub');
                if (mode === state.subDubMode) return;
                state.subDubMode = mode;
                const list = getServersForCurrentMode();
                state.selectedServer = list[0].id;
                resolveServerStream(state.selectedServer, false);
            });
        });

        const serverSel = body.querySelector('#dlServerSelect');
        if (serverSel) {
            serverSel.addEventListener('change', (e) => {
                state.selectedServer = e.target.value;
                resolveServerStream(state.selectedServer, false);
            });
        }

        const reprobeBtn = body.querySelector('#dlBtnReprobe');
        if (reprobeBtn) {
            reprobeBtn.addEventListener('click', () => {
                resolveServerStream(state.selectedServer, false);
            });
        }

        const retryBtn = body.querySelector('#dlBtnRetryProbe');
        if (retryBtn) {
            retryBtn.addEventListener('click', () => {
                resolveServerStream(state.selectedServer, false);
            });
        }

        body.querySelectorAll('[data-dl-variant]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (state.downloading) return;
                const idx = parseInt(btn.getAttribute('data-dl-variant'), 10);
                if (isNaN(idx) || idx === state.selectedVariantIdx) return;
                state.probing = true;
                renderModal();
                await inspectSelectedVariant(idx);
                state.probing = false;
                renderModal();
            });
        });

        const audioSel = body.querySelector('#dlAudioTrackSelect');
        if (audioSel) {
            audioSel.addEventListener('change', async (e) => {
                state.selectedAudioIdx = parseInt(e.target.value, 10);
                await inspectSelectedAudioTrack();
                renderModal();
            });
        }

        body.querySelectorAll('[data-dl-format]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (state.downloading) return;
                const fmt = btn.getAttribute('data-dl-format');
                if (fmt) {
                    state.selectedFormat = fmt;
                    renderModal();
                }
            });
        });

        const subSel = body.querySelector('#dlSubtitleSelect');
        if (subSel) {
            subSel.addEventListener('change', (e) => {
                state.selectedSubtitleIdx = parseInt(e.target.value, 10);
                renderModal();
            });
        }

        const subFmtSel = body.querySelector('#dlSubtitleFmtSelect');
        if (subFmtSel) {
            subFmtSel.addEventListener('change', (e) => {
                state.subtitleFormat = e.target.value;
            });
        }

        const chkIncludeSub = body.querySelector('#dlChkIncludeSub');
        if (chkIncludeSub) {
            chkIncludeSub.addEventListener('change', (e) => {
                state.includeSubtitleWithVideo = Boolean(e.target.checked);
            });
        }

        const chkStrict = body.querySelector('#dlChkStrictDirect');
        if (chkStrict) {
            chkStrict.addEventListener('change', (e) => {
                state.directOnlyStrict = Boolean(e.target.checked);
                resolveServerStream(state.selectedServer, true);
            });
        }

        const fetchSubsBtn = body.querySelector('#dlBtnFetchSubs');
        if (fetchSubsBtn) {
            fetchSubsBtn.addEventListener('click', () => fetchMoreSubtitles());
        }

        const saveSubBtn = body.querySelector('#dlBtnSaveSubOnly');
        if (saveSubBtn) {
            saveSubBtn.addEventListener('click', async () => {
                const sub = state.subtitles[state.selectedSubtitleIdx];
                if (!sub) return;
                try {
                    await downloadSubtitleTrack(sub, state.subtitleFormat, buildBaseFilename());
                } catch (err) {
                    notify(err.message || 'Subtitle download failed');
                }
            });
        }

        const startBtn = body.querySelector('#dlBtnStart');
        if (startBtn) {
            startBtn.addEventListener('click', () => startDownload());
        }

        const minBtn = body.querySelector('#dlBtnMinimize');
        if (minBtn) {
            minBtn.addEventListener('click', () => openDownloadModal(false));
        }

        const clearReadyBtn = body.querySelector('#dlBtnClearReady');
        if (clearReadyBtn) {
            clearReadyBtn.addEventListener('click', () => {
                clearCompletedBlobs();
                state.statusText = '';
                state.phaseText = '';
                syncPageTitle(0);
                renderModal();
                updateMiniPill();
            });
        }

        const pauseBtn = body.querySelector('#dlBtnPauseResume');
        if (pauseBtn) {
            pauseBtn.addEventListener('click', () => togglePauseDownload());
        }

        const cancelBtn = body.querySelector('#dlBtnCancel');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => cancelDownload());
        }

        const copyUrlBtn = body.querySelector('#dlBtnCopyUrl');
        if (copyUrlBtn) {
            copyUrlBtn.addEventListener('click', () => copyTextToClipboard(activeTargetUrl, 'direct stream URL'));
        }

        const copyFfmpegBtn = body.querySelector('#dlBtnCopyFfmpeg');
        if (copyFfmpegBtn) {
            copyFfmpegBtn.addEventListener('click', () => copyTextToClipboard(ffmpegCmd, 'FFmpeg lossless command'));
        }
    }

    // Export clean public API
    global.toggleBingrDownloadModal = openDownloadModal;
    global.BingrDownloader = {
        open: () => openDownloadModal(true),
        close: () => openDownloadModal(false),
        toggle: openDownloadModal,
        cancel: cancelDownload,
        onModalHidden: () => {
            state.isOpen = false;
            updateMiniPill();
        },
        getState: () => ({ ...state })
    };
})(window);
