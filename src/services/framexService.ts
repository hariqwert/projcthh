import axios from 'axios';
import { fetchAniListEpisodes, resolveMalIdFromTitle } from './animeScraperService';

export const FRAMEX_API_HOSTS = [
    'https://api.framextv.pro',
    'https://api.framextv.tech',
    'https://api.framextv.cc',
    'https://api.framextv.xyz'
];

export const FRAMEX_API_BASE = 'https://api.framextv.pro';
export const FRAMEX_FRONTEND_ORIGIN = 'https://framextv.cc';

const FRAMEX_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
    'Origin': FRAMEX_FRONTEND_ORIGIN,
    'Referer': `${FRAMEX_FRONTEND_ORIGIN}/`
};

export interface FrameXSource {
    url: string;
    rawUrl: string;
    proxyUrl?: string;
    quality: string;
    type: string;
    server: string;
    label: string;
    name: string;
    headers?: Record<string, string>;
    audio?: string;
    audioTracks?: Array<{ id: string; language: string; label: string; default?: boolean }>;
    skipProxy?: boolean;
}

export interface FrameXSubtitle {
    lang: string;
    label: string;
    url: string;
}

export interface FrameXStreamResult {
    success: boolean;
    provider?: string;
    server?: string;
    audio?: string;
    primaryM3u8?: string;
    sources: FrameXSource[];
    subtitles: FrameXSubtitle[];
    audioTracks?: Array<{ id: string; language: string; label: string; default?: boolean }>;
    title?: string;
    meta?: any;
    error?: string;
}

// ============================================
// 🔐 1. REVERSE-ENGINEERED MOVY / MINER XIX CIPHER
// ============================================
const WECOLLEGE_BASE = 'https://api.wecollege.net';
const MOVY_ORIGIN = 'https://www.movy.sx';
const MOVY_REFERER = 'https://www.movy.sx/';

function ue(e: number | bigint): number {
    let t = BigInt(e) & 4294967295n;
    t ^= t >> 16n;
    t = (t * 2246822507n) & 4294967295n;
    t ^= t >> 13n;
    t = (t * 3266489909n) & 4294967295n;
    return Number((t ^ (t >> 16n)) & 4294967295n);
}

function de(e: number, t: number): number {
    const n = t & 31;
    return n === 0 ? (e >>> 0) : ((e << n) | (e >>> (32 - n))) >>> 0;
}

function fe(e: string): number {
    let t = 2166136261;
    for (let n = 0; n < e.length; n++) {
        t = Math.imul(t ^ e.charCodeAt(n), 16777619) >>> 0;
    }
    return ue(t);
}

function pe(e: string, t: number) {
    const n = new Uint32Array(61);
    const r = new Uint8Array(61);
    let i = ue(fe(e) ^ ue(((t ^ 2654435769) >>> 0)));
    for (let k = 0; k < 8; k++) {
        const idx = i % 61;
        i = de((i + 2654435769) >>> 0, 7 + (7 & k));
        n[idx] = (i ^ ue(i)) >>> 0;
        r[idx] = 1;
        i = ue((i + idx) >>> 0);
    }
    return { s: n, isSet: r, acc: ue(((2779096485 ^ i) >>> 0)) };
}

function me(e: { s: Uint32Array; isSet: Uint8Array; acc: number }, t: number): number {
    let n = e.acc;
    const r = n % 61;
    let i = 0;
    let a = 0;
    if (e.isSet[r]) {
        i = 4294967295;
        a = e.s[r];
    }
    const o = Math.imul(t + 1, 2654435769) >>> 0;
    const s = n;
    const c = (a ^ o) >>> 0;
    n = ue(((de(((s ^ c | (s & c & i)) >>> 0) + n >>> 0, 31 & r) ^ de(n, 31 & (r * 7))) + 2654435769) >>> 0);
    e.s[r] = n;
    e.isSet[r] = 1;
    e.acc = n;
    return n;
}

function E(e: string): Uint8Array {
    let t = e.replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4 !== 0) t += '=';
    const n = Buffer.from(t, 'base64');
    return new Uint8Array(n);
}

function he(e: string, t: string, n: number): string {
    const r = E(e.trim());
    if (r.length <= 4) throw new Error('Ciphertext too short');
    const i = pe(t, n);
    const a = r.length;
    let o = 0;
    let s = 0;
    while (s < a) {
        const k = me(i, o++);
        r[s] ^= k & 255;
        s++;
        if (s < a) { r[s] ^= (k >> 8) & 255; s++; }
        if (s < a) { r[s] ^= (k >> 16) & 255; s++; }
        if (s < a) { r[s] ^= (k >> 24) & 255; s++; }
    }
    if (r[0] !== 109 || r[1] !== 118 || r[2] !== 109 || r[3] !== 49) {
        throw new Error(`Invalid magic prefix: ${String.fromCharCode(...r.slice(0, 4))}`);
    }
    return Buffer.from(r.subarray(4)).toString('utf-8');
}

/**
 * Scrape direct high-definition streams via FrameX's reverse-engineered Movy / Miner XIX engine
 */
export async function scrapeMinerMovyDirect(tmdbId: number | string, type: 'movie' | 'tv' = 'movie', season = 1, episode = 1): Promise<{
    server: string;
    sources: FrameXSource[];
    subtitles: FrameXSubtitle[];
} | null> {
    try {
        const seedRes = await axios.get(`${WECOLLEGE_BASE}/seed?mediaId=${tmdbId}`, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Referer': MOVY_REFERER,
                'Origin': MOVY_ORIGIN
            },
            timeout: 3500
        });
        const seed = seedRes.data?.seed;
        if (!seed) return null;

        const endpoints = ['miami', 'boise', 'atlanta', 'seattle', 'phoenix'];
        for (const ep of endpoints) {
            const params = new URLSearchParams({
                mediaType: type,
                tmdbId: String(tmdbId),
                enc: '2',
                seed
            });
            if (type === 'tv') {
                params.set('seasonId', String(season));
                params.set('episodeId', String(episode));
            }
            try {
                const res = await axios.get(`${WECOLLEGE_BASE}/${ep}/sources?${params.toString()}`, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                        'Referer': MOVY_REFERER,
                        'Origin': MOVY_ORIGIN
                    },
                    timeout: 3500
                });
                if (res.status === 200 && typeof res.data === 'string' && res.data.length > 10) {
                    const decrypted = he(res.data, seed, parseInt(String(tmdbId), 10));
                    const parsed = JSON.parse(decrypted);
                    if (Array.isArray(parsed.sources) && parsed.sources.length > 0) {
                        return {
                            server: `Miner XIX (${ep.toUpperCase()})`,
                            sources: parsed.sources.map((s: any) => ({
                                url: s.url,
                                rawUrl: s.url,
                                quality: s.quality || '1080p',
                                type: (s.url && s.url.includes('.mp4')) ? 'video/mp4' : 'application/x-mpegurl',
                                server: `Miner XIX (${ep.toUpperCase()})`,
                                label: `FrameX Miner · ${ep.toUpperCase()} (${s.quality || '1080p'})`,
                                name: `FrameX | Miner ${ep.toUpperCase()}`,
                                skipProxy: true
                            })),
                            subtitles: (parsed.subtitles || []).map((sub: any) => ({
                                url: sub.url,
                                lang: sub.lang || sub.language || 'en',
                                label: sub.label || sub.language || 'English'
                            }))
                        };
                    }
                }
            } catch (_) {}
        }
    } catch (_) {}
    return null;
}

// ============================================
// 📡 2. METADATA & PROVIDERS
// ============================================

/**
 * Fetch anime metadata from FrameX TV backend (AniList ID)
 */
export async function getFrameXAnimeMeta(anilistId: number | string): Promise<any | null> {
    for (const host of FRAMEX_API_HOSTS) {
        try {
            const res = await axios.get(`${host}/anime/api/meta?id=${anilistId}`, {
                headers: FRAMEX_HEADERS,
                timeout: 4000
            });
            if (res.status === 200 && res.data?.meta) {
                return res.data.meta;
            }
        } catch (_) {}
    }
    return null;
}

/**
 * Fetch available anime providers from FrameX backend
 */
export async function getFrameXAnimeProviders(): Promise<Array<{ id: string; name: string; audio: string; tagline: string }>> {
    for (const host of FRAMEX_API_HOSTS) {
        try {
            const res = await axios.get(`${host}/anime/api/providers`, {
                headers: FRAMEX_HEADERS,
                timeout: 3500
            });
            if (res.status === 200 && Array.isArray(res.data?.providers)) {
                return res.data.providers;
            }
        } catch (_) {}
    }
    return [];
}

/**
 * Normalize any relative FrameX stream/proxy URL into an absolute playable endpoint
 */
export function normalizeFrameXStreamUrl(url: string, baseHost = FRAMEX_API_BASE): string {
    if (!url) return '';
    const trimmed = url.trim();
    if (trimmed.startsWith('/')) {
        return `${baseHost}${trimmed}`;
    }
    return trimmed;
}

function detectFrameXSourceType(s: any, directUrl: string): string {
    const rawType = (s.type || '').toLowerCase();
    const urlLower = directUrl.toLowerCase();
    if (rawType === 'mp4' || urlLower.includes('.mp4')) {
        return 'video/mp4';
    }
    if (rawType === 'dash' || urlLower.includes('.mpd')) {
        return 'application/dash+xml';
    }
    return 'application/x-mpegurl';
}

/**
 * Fast concurrent health probe for FrameX sources.
 */
export async function probeAndRankFrameXSources(sources: FrameXSource[]): Promise<FrameXSource[]> {
    if (!sources || sources.length === 0) return [];
    if (sources.length === 1 && !sources[0].url.includes('cheaptruckrepairs.cc')) {
        sources[0].skipProxy = sources[0].skipProxy ?? true;
        return sources;
    }

    const probed = await Promise.all(sources.map(async (src) => {
        const rawUrl = src.url;
        const decoded = decodeURIComponent(rawUrl).toLowerCase();
        const isHls = decoded.includes('.m3u8') || decoded.includes('/m3u8') || (src.type && (src.type.includes('mpegurl') || src.type.includes('hls')));

        if (!isHls) {
            return {
                source: { ...src, skipProxy: src.skipProxy ?? true },
                rank: src.type === 'embed' ? 100 : 80,
                healthy: true
            };
        }

        try {
            const mRes = await axios.get(rawUrl, {
                headers: { 'Referer': FRAMEX_FRONTEND_ORIGIN, 'User-Agent': 'Mozilla/5.0' },
                timeout: 3000
            });

            if (mRes.status !== 200 || !mRes.data || typeof mRes.data !== 'string') {
                return { source: { ...src, skipProxy: src.skipProxy ?? true }, rank: -1, healthy: false };
            }

            const lines = mRes.data.split('\n').map(l => l.trim());
            const variantLines = lines.filter(l => l && !l.startsWith('#'));

            if (variantLines.length === 0) {
                return { source: { ...src, skipProxy: src.skipProxy ?? true }, rank: 90, healthy: true };
            }

            return {
                source: { ...src, skipProxy: src.skipProxy ?? true },
                rank: 100,
                healthy: true
            };
        } catch (_) {
            return { source: { ...src, skipProxy: src.skipProxy ?? true }, rank: 50, healthy: true };
        }
    }));

    const hasHealthy = probed.some(p => p.healthy && p.rank > 0);
    const filtered = hasHealthy ? probed.filter(p => p.healthy && p.rank > 0) : probed;

    filtered.sort((a, b) => b.rank - a.rank);
    return filtered.map(p => p.source);
}

// ============================================
// ⛩️ 3. FRAMEX ANIME RESOLVER (SUB + DUB)
// ============================================
async function scrapeFrameXAnimeInternal(params: {
    id?: number | string;
    season?: number;
    episode?: number;
    title?: string;
    anilistId?: number | string;
    malId?: number | string;
    subType?: 'sub' | 'dub';
    provider?: string;
}): Promise<FrameXStreamResult> {
    const season = params.season || 1;
    const episode = params.episode || 1;
    const requestedSubType = params.subType;

    let targetAniId = params.anilistId ? Number(params.anilistId) : undefined;
    let targetMalId = params.malId ? Number(params.malId) : undefined;

    if (!targetAniId && (params.title || targetMalId)) {
        try {
            const aniDetails = await fetchAniListEpisodes({ malId: targetMalId, title: params.title });
            if (aniDetails && aniDetails.id) {
                targetAniId = aniDetails.id;
                if (!targetMalId && aniDetails.idMal) {
                    targetMalId = aniDetails.idMal;
                }
            }
        } catch (_) {}
    }

    if (!targetAniId && params.id) {
        targetAniId = Number(params.id);
    }

    if (!targetAniId) {
        return {
            success: false,
            sources: [],
            subtitles: [],
            error: 'Could not resolve AniList ID for FrameX anime stream'
        };
    }

    const resolveAudioStream = async (audioType: 'sub' | 'dub'): Promise<{
        sources: FrameXSource[];
        subtitles: FrameXSubtitle[];
        provider?: string;
        server?: string;
        meta?: any;
    } | null> => {
        const providersToTry = params.provider
            ? [params.provider]
            : (audioType === 'dub'
                ? ['grand_warden_dub', 'goblin_dub', 'wizard_dub', 'valkyrie_dub', 'archer_dub', 'healer_dub', '']
                : ['', 'grand_warden', 'goblin', 'wizard', 'valkyrie', 'super_pekka']);

        for (const host of FRAMEX_API_HOSTS) {
            for (const prov of providersToTry) {
                try {
                    let streamEndpoint = `${host}/anime/api/stream?id=${targetAniId}&type=anime&episode=${episode}&sub_type=${audioType}&season=${season}`;
                    if (prov) {
                        streamEndpoint += `&provider=${encodeURIComponent(prov)}`;
                    }

                    const res = await axios.get(streamEndpoint, {
                        headers: FRAMEX_HEADERS,
                        timeout: 5000
                    });

                    if (res.status === 200 && res.data?.success && Array.isArray(res.data?.sources) && res.data.sources.length > 0) {
                        const langLabel = audioType === 'dub' ? 'English Dub' : 'Japanese Sub';
                        const sources: FrameXSource[] = res.data.sources.map((s: any) => {
                            const directUrl = normalizeFrameXStreamUrl(s.url, host);
                            const srcType = detectFrameXSourceType(s, directUrl);
                            return {
                                url: directUrl,
                                rawUrl: directUrl,
                                quality: s.quality || '1080p',
                                type: srcType,
                                server: s.server || res.data.server || 'FrameX Anime',
                                label: `FrameX | ${s.server || 'Fast HLS'} (${langLabel})`,
                                name: `FrameX Anime | ${s.server || '1080p'} [${langLabel}]`,
                                headers: s.headers || {
                                    'Referer': FRAMEX_FRONTEND_ORIGIN,
                                    'Origin': FRAMEX_FRONTEND_ORIGIN
                                },
                                audio: audioType,
                                skipProxy: s.skipProxy ?? true
                            };
                        });

                        let subtitles: FrameXSubtitle[] = [];
                        try {
                            const subRes = await axios.get(`${host}/anime/api/subtitles?id=${targetAniId}&type=anime&episode=${episode}`, {
                                headers: FRAMEX_HEADERS,
                                timeout: 3500
                            });
                            if (subRes.status === 200 && Array.isArray(subRes.data?.subtitles)) {
                                subtitles = subRes.data.subtitles.map((sub: any) => ({
                                    lang: sub.lang || sub.language || 'en',
                                    label: sub.label || sub.display || 'English',
                                    url: normalizeFrameXStreamUrl(sub.url, host)
                                }));
                            }
                        } catch (_) {}

                        const rankedSources = await probeAndRankFrameXSources(sources);
                        const finalSources = rankedSources.length > 0 ? rankedSources : sources;

                        return {
                            sources: finalSources,
                            subtitles,
                            provider: res.data.provider || prov || 'default',
                            server: res.data.server || 'FrameX Anime',
                            meta: res.data.meta
                        };
                    }
                } catch (_) {}
            }
        }
        return null;
    };

    if (requestedSubType === 'dub' || requestedSubType === 'sub') {
        const singleRes = await resolveAudioStream(requestedSubType);
        if (singleRes && singleRes.sources.length > 0) {
            return {
                success: true,
                provider: singleRes.provider,
                server: singleRes.server,
                audio: requestedSubType,
                primaryM3u8: singleRes.sources[0]?.url,
                sources: singleRes.sources,
                subtitles: singleRes.subtitles,
                meta: singleRes.meta
            };
        }
    }

    const [subOutcome, dubOutcome] = await Promise.allSettled([
        resolveAudioStream('sub'),
        resolveAudioStream('dub')
    ]);

    const subData = subOutcome.status === 'fulfilled' ? subOutcome.value : null;
    const dubData = dubOutcome.status === 'fulfilled' ? dubOutcome.value : null;

    if (!subData && !dubData) {
        return {
            success: false,
            sources: [],
            subtitles: [],
            error: `No working anime streams found from FrameX for AniList ID #${targetAniId}`
        };
    }

    const combinedSources: FrameXSource[] = [
        ...(subData ? subData.sources : []),
        ...(dubData ? dubData.sources : [])
    ];

    const combinedSubtitles: FrameXSubtitle[] = [
        ...(subData ? subData.subtitles : []),
        ...(dubData ? dubData.subtitles : [])
    ];

    return {
        success: combinedSources.length > 0,
        provider: subData?.provider || dubData?.provider || 'FrameX Anime Engine',
        server: (subData && dubData) ? 'FrameX Anime (Multi-Audio Dual Feed)' : (subData ? 'FrameX Anime (Sub)' : 'FrameX Anime (Dub)'),
        audio: (subData && dubData) ? 'multi' : (subData ? 'sub' : 'dub'),
        primaryM3u8: combinedSources[0]?.url,
        sources: combinedSources,
        subtitles: combinedSubtitles,
        meta: subData?.meta || dubData?.meta
    };
}

// ============================================
// 🎬 4. FRAMEX MOVIE & TV RESOLVER
// ============================================
async function scrapeFrameXMovieTvInternal(params: {
    id?: number | string;
    type?: 'movie' | 'tv';
    season?: number;
    episode?: number;
    provider?: string;
}): Promise<FrameXStreamResult> {
    const tmdbId = params.id ? Number(params.id) : 0;
    const type = params.type === 'tv' ? 'tv' : 'movie';
    const season = params.season || 1;
    const episode = params.episode || 1;

    if (!tmdbId) {
        return {
            success: false,
            sources: [],
            subtitles: [],
            error: 'TMDB ID is required for FrameX movie/tv streams'
        };
    }

    const gatheredSources: FrameXSource[] = [];
    const gatheredSubtitles: FrameXSubtitle[] = [];

    // Step A: Reverse-Engineered Miner XIX Direct HLS
    try {
        const minerResult = await scrapeMinerMovyDirect(tmdbId, type, season, episode);
        if (minerResult && minerResult.sources.length > 0) {
            gatheredSources.push(...minerResult.sources);
            gatheredSubtitles.push(...minerResult.subtitles);
        }
    } catch (_) {}

    // Step B: FrameX Multi-Host Cloud Pro & Tech APIs
    const providersToTry = params.provider ? [params.provider] : ['titan', 'giant', 'vidly', 'miner', ''];

    for (const host of FRAMEX_API_HOSTS) {
        for (const prov of providersToTry) {
            try {
                let streamEndpoint = `${host}/api/stream?id=${tmdbId}&type=${type}`;
                if (type === 'tv') {
                    streamEndpoint += `&season=${season}&episode=${episode}`;
                }
                if (prov) {
                    streamEndpoint += `&provider=${encodeURIComponent(prov)}`;
                }

                const res = await axios.get(streamEndpoint, {
                    headers: FRAMEX_HEADERS,
                    timeout: 4000
                });

                if (res.status === 200 && res.data?.success && Array.isArray(res.data?.sources) && res.data.sources.length > 0) {
                    const hostSources: FrameXSource[] = res.data.sources.map((s: any) => {
                        const directUrl = normalizeFrameXStreamUrl(s.url, host);
                        const srcType = detectFrameXSourceType(s, directUrl);
                        return {
                            url: directUrl,
                            rawUrl: directUrl,
                            quality: s.quality || '4K / 1080p',
                            type: srcType,
                            server: s.server || res.data.provider || 'FrameX Stream Engine',
                            label: `FrameX | ${s.server || 'Direct Stream'}`,
                            name: `FrameX ${type === 'movie' ? 'Movie' : 'TV'} | ${s.quality || '1080p'}`,
                            headers: s.headers || {
                                'Referer': FRAMEX_FRONTEND_ORIGIN,
                                'Origin': FRAMEX_FRONTEND_ORIGIN
                            },
                            audioTracks: s.audioTracks,
                            skipProxy: s.skipProxy ?? true
                        };
                    });

                    gatheredSources.push(...hostSources);

                    if (Array.isArray(res.data?.subtitles)) {
                        for (const sub of res.data.subtitles) {
                            gatheredSubtitles.push({
                                lang: sub.lang || sub.language || 'en',
                                label: sub.label || sub.display || 'English',
                                url: normalizeFrameXStreamUrl(sub.url, host)
                            });
                        }
                    }

                    // If we have at least 2 working sources, break out to keep latency minimal
                    if (gatheredSources.length >= 2) break;
                }
            } catch (_) {}
        }
        if (gatheredSources.length >= 2) break;
    }

    // Prioritize official FrameX TV Embed so stream never cuts off at 10 minutes
    const framexEmbedUrl = type === 'tv'
        ? `https://framextv.cc/embed/tv/${tmdbId}/${season}/${episode}`
        : `https://framextv.cc/embed/movie/${tmdbId}`;

    gatheredSources.unshift({
        url: framexEmbedUrl,
        rawUrl: framexEmbedUrl,
        quality: '1080p Embed (Full Duration)',
        type: 'embed',
        server: 'FrameX Web Player',
        label: 'FrameX TV Official Embed (No 10-Min Limit)',
        name: `FrameX ${type === 'movie' ? 'Movie' : 'TV'} | Full Embed`,
        isEmbed: true,
        skipProxy: true
    } as any);

    if (gatheredSources.length > 0) {
        const rankedSources = await probeAndRankFrameXSources(gatheredSources);
        const finalSources = rankedSources.length > 0 ? rankedSources : gatheredSources;

        return {
            success: true,
            provider: 'FrameX Multi-Cluster',
            server: 'FrameX TV Pro',
            primaryM3u8: finalSources[0]?.url,
            sources: finalSources,
            subtitles: gatheredSubtitles
        };
    }

    return {
        success: false,
        sources: [],
        subtitles: [],
        error: 'No active streams found on FrameX'
    };
}

/**
 * Scrape live stream from FrameX TV (Movie, TV Series, or Anime) with bidirectional fallback
 */
export async function scrapeFrameXStream(params: {
    id?: number | string;
    type?: 'movie' | 'tv' | 'anime';
    season?: number;
    episode?: number;
    title?: string;
    anilistId?: number | string;
    malId?: number | string;
    subType?: 'sub' | 'dub';
    provider?: string;
}): Promise<FrameXStreamResult> {
    const isAnime = params.type === 'anime' || Boolean(params.anilistId);

    if (isAnime) {
        const animeRes = await scrapeFrameXAnimeInternal(params);
        if (animeRes.success && animeRes.sources.length > 0) {
            return animeRes;
        }

        if (params.id) {
            const fallbackRes = await scrapeFrameXMovieTvInternal({
                id: params.id,
                type: (params.type === 'movie' ? 'movie' : 'tv'),
                season: params.season,
                episode: params.episode
            });
            if (fallbackRes.success && fallbackRes.sources.length > 0) {
                return fallbackRes;
            }
        }

        return animeRes;
    } else {
        const tvMovieRes = await scrapeFrameXMovieTvInternal({
            id: params.id,
            type: (params.type === 'tv' ? 'tv' : 'movie'),
            season: params.season,
            episode: params.episode
        });
        if (tvMovieRes.success && tvMovieRes.sources.length > 0) {
            return tvMovieRes;
        }

        if (params.malId || params.anilistId) {
            const animeFallback = await scrapeFrameXAnimeInternal({
                ...params,
                season: params.season,
                episode: params.episode
            });
            if (animeFallback.success && animeFallback.sources.length > 0) {
                return animeFallback;
            }
        }

        return tvMovieRes;
    }
}
