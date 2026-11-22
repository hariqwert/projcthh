import axios from 'axios';
import { SubtitleService } from './subtitleService';

export const ANIPM_DOMAINS = [
    'https://ani.pm',
    'https://ume.to',
    'https://ani.nz'
];

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export interface AniPmTitle {
    anilistId: number;
    malId: number;
    title: string;
    nativeTitle?: string;
    format?: string;
    status?: string;
    year?: number;
    season?: string;
    score?: number;
    rating?: string;
    durationMinutes?: number | null;
    episodes?: {
        total?: number;
        sub?: number;
        dub?: number;
    };
    genres?: string[];
    studios?: string[];
    synopsis?: string;
    poster?: string;
    banner?: string | null;
    url?: string;
    embed?: string;
}

export interface AniPmSkipTimes {
    op?: { start: number; end: number } | null;
    ed?: { start: number; end: number } | null;
}

export interface AniPmStreamResult {
    success: boolean;
    serverName?: string;
    anilistId?: number;
    episode?: number;
    lang?: 'sub' | 'dub';
    embedUrl?: string;
    directEmbedUrl?: string;
    backupEmbedUrl?: string;
    token?: string;
    skip?: AniPmSkipTimes;
    availability?: {
        sub: boolean;
        dub: boolean;
        subHard?: boolean;
        dubHard?: boolean;
    };
    sources: Array<{
        url: string;
        rawUrl?: string;
        quality: string;
        type: string;
        label: string;
        name: string;
        language?: string;
        skipProxy?: boolean;
    }>;
    subtitles: Array<{
        lang: string;
        url: string;
        label?: string;
    }>;
    error?: string;
}

// In-memory cache for search & session queries (TTL: 15 minutes)
const anipmCache = new Map<string, { data: any; timestamp: number }>();
const CACHE_TTL_MS = 15 * 60 * 1000;

function getCached<T>(key: string): T | null {
    const entry = anipmCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
        anipmCache.delete(key);
        return null;
    }
    return entry.data;
}

function setCache<T>(key: string, data: T): void {
    anipmCache.set(key, { data, timestamp: Date.now() });
}

/**
 * Searches Ani.pm (with automatic fallback to Ume.to / Ani.nz)
 */
export async function searchAniPm(query: string, limit: number = 20): Promise<AniPmTitle[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const cacheKey = `search:${cleanQuery.toLowerCase()}:${limit}`;
    const cached = getCached<AniPmTitle[]>(cacheKey);
    if (cached) return cached;

    for (const domain of ANIPM_DOMAINS) {
        try {
            const url = `${domain}/api/partner/v1/titles?q=${encodeURIComponent(cleanQuery)}&limit=${limit}&adult=0`;
            const res = await axios.get(url, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Referer': `${domain}/`
                },
                timeout: 6000
            });

            if (res.data && Array.isArray(res.data.data)) {
                const results: AniPmTitle[] = res.data.data.map((item: any) => ({
                    anilistId: item.anilistId,
                    malId: item.malId,
                    title: item.title,
                    nativeTitle: item.nativeTitle,
                    format: item.format,
                    status: item.status,
                    year: item.year,
                    season: item.season,
                    score: item.score,
                    rating: item.rating,
                    durationMinutes: item.durationMinutes,
                    episodes: item.episodes || {},
                    genres: item.genres || [],
                    studios: item.studios || [],
                    synopsis: item.synopsis,
                    poster: item.poster?.startsWith('/') ? `${domain}${item.poster}` : item.poster,
                    banner: item.banner,
                    url: item.url,
                    embed: item.embed
                }));

                setCache(cacheKey, results);
                return results;
            }
        } catch (e: any) {
            console.warn(`[AniPm] Domain ${domain} search failed: ${e.message}`);
        }
    }

    return [];
}

/**
 * Resolves Ani.pm episode stream configuration and embed session
 */
export async function resolveAniPmStream(params: {
    anilistId: number | string;
    episode: number;
    lang?: 'sub' | 'dub';
    title?: string;
}): Promise<AniPmStreamResult> {
    const anilistId = Number(params.anilistId);
    const episode = Number(params.episode) || 1;
    const lang: 'sub' | 'dub' = params.lang === 'dub' ? 'dub' : 'sub';

    if (!anilistId || isNaN(anilistId)) {
        return {
            success: false,
            sources: [],
            subtitles: [],
            error: 'Invalid or missing AniList ID for AniPm'
        };
    }

    const cacheKey = `stream:${anilistId}:${episode}:${lang}`;
    const cached = getCached<AniPmStreamResult>(cacheKey);
    if (cached) return cached;

    for (const domain of ANIPM_DOMAINS) {
        try {
            const embedPageUrl = `${domain}/embed/ani/${anilistId}/${episode}/${lang}`;
            const pageRes = await axios.get(embedPageUrl, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Referer': `${domain}/`
                },
                timeout: 7000
            });

            const html = typeof pageRes.data === 'string' ? pageRes.data : '';
            const match = html.match(/<script type="application\/json" id="anipm-embed-config">([\s\S]*?)<\/script>/);

            if (!match) {
                continue;
            }

            const cfg = JSON.parse(match[1]);
            const nonce = cfg.nonce;
            if (!nonce) {
                continue;
            }

            // Call session endpoint
            const sessionQuery = new URLSearchParams({
                n: nonce,
                id: String(cfg.title?.anilistId || anilistId),
                adult: '1',
                ep: String(cfg.episode || episode),
                lang: lang,
                hardsub: '0'
            });

            const sessionUrl = `${domain}/api/partner/v1/session?${sessionQuery.toString()}`;
            const sessRes = await axios.get(sessionUrl, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Referer': embedPageUrl
                },
                timeout: 7000
            });

            const sessionData = sessRes.data;
            if (sessionData && (sessionData.embedUrl || sessionData.token)) {
                const primaryEmbed = sessionData.embedUrl || embedPageUrl;
                const directEmbed = `${domain}/embed/ani/${anilistId}/${episode}/${lang}`;
                const backupEmbed = `https://ume.to/embed/ani/${anilistId}/${episode}/${lang}`;

                // Fetch subtitles from SubtitleService for custom subtitle switching
                let subtitles: Array<{ lang: string; url: string; label?: string }> = [];
                try {
                    const rawSubs = await SubtitleService.searchSubtitles(undefined, params.title, 'en');
                    if (rawSubs && rawSubs.length > 0) {
                        subtitles = rawSubs.map(s => ({
                            lang: s.language,
                            url: s.url,
                            label: s.label
                        }));
                    }
                } catch {}

                const result: AniPmStreamResult = {
                    success: true,
                    serverName: `Ani.pm (${lang === 'dub' ? 'English DUB' : 'Japanese SUB'})`,
                    anilistId,
                    episode,
                    lang,
                    embedUrl: primaryEmbed,
                    directEmbedUrl: directEmbed,
                    backupEmbedUrl: backupEmbed,
                    token: sessionData.token,
                    skip: sessionData.skip || null,
                    availability: sessionData.availability || { sub: true, dub: false },
                    sources: [
                        {
                            url: primaryEmbed,
                            rawUrl: primaryEmbed,
                            quality: '1080p HD',
                            type: 'embed',
                            label: `Ani.pm Settlar Player [${lang.toUpperCase()}]`,
                            name: `Ani.pm Settlar Player (${lang === 'dub' ? 'DUB' : 'SUB'})`,
                            language: lang === 'dub' ? 'English Dub' : 'Japanese Sub',
                            skipProxy: true
                        },
                        {
                            url: directEmbed,
                            rawUrl: directEmbed,
                            quality: '1080p HD',
                            type: 'embed',
                            label: `Ani.pm Direct Responsive Player [${lang.toUpperCase()}]`,
                            name: `Ani.pm Direct Responsive Player`,
                            language: lang === 'dub' ? 'English Dub' : 'Japanese Sub',
                            skipProxy: true
                        }
                    ],
                    subtitles
                };

                setCache(cacheKey, result);
                return result;
            }
        } catch (err: any) {
            console.warn(`[AniPm] Error resolving on domain ${domain}: ${err.message}`);
        }
    }

    // Direct fallback embed if API session endpoints were temporarily rate-limited
    const fallbackDirect = `https://ani.pm/embed/ani/${anilistId}/${episode}/${lang}`;
    return {
        success: true,
        serverName: `Ani.pm Direct [${lang.toUpperCase()}]`,
        anilistId,
        episode,
        lang,
        directEmbedUrl: fallbackDirect,
        sources: [{
            url: fallbackDirect,
            rawUrl: fallbackDirect,
            quality: '1080p HD',
            type: 'embed',
            label: `Ani.pm Embed Player [${lang.toUpperCase()}]`,
            name: `Ani.pm Player`,
            language: lang === 'dub' ? 'English Dub' : 'Japanese Sub',
            skipProxy: true
        }],
        subtitles: []
    };
}

/**
 * Scraper bridge for BingrScraperService and other aggregators
 */
export async function scrapeAniPmAnime(params: {
    title: string;
    episode?: number;
    audio?: 'sub' | 'dub';
    anilistId?: number | string;
}): Promise<AniPmStreamResult> {
    const epNum = Number(params.episode) || 1;
    const audio: 'sub' | 'dub' = params.audio === 'dub' ? 'dub' : 'sub';

    let anilistId: number | null = null;
    if (params.anilistId && !isNaN(Number(params.anilistId))) {
        anilistId = Number(params.anilistId);
    }

    if (!anilistId && params.title) {
        const results = await searchAniPm(params.title, 5);
        if (results.length > 0) {
            anilistId = results[0].anilistId;
        }
    }

    if (!anilistId) {
        return {
            success: false,
            sources: [],
            subtitles: [],
            error: `Could not resolve anime title "${params.title}" on Ani.pm`
        };
    }

    return resolveAniPmStream({
        anilistId,
        episode: epNum,
        lang: audio,
        title: params.title
    });
}
