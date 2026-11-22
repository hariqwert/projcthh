import { SubtitleService } from './subtitleService';

export const HEXA_DOMAIN = 'https://hexa.su';

export interface HexaStreamSource {
    url: string;
    rawUrl?: string;
    quality: string;
    type: string;
    label: string;
    name: string;
    skipProxy?: boolean;
}

export interface HexaScrapeResult {
    success: boolean;
    serverName: string;
    type: 'movie' | 'tv';
    tmdbId: number;
    title?: string;
    season?: number;
    episode?: number;
    directEmbedUrl?: string;
    sources: HexaStreamSource[];
    subtitles: Array<{
        lang: string;
        url: string;
        label?: string;
    }>;
    error?: string;
}

/**
 * Resolves Hexa player embed and subtitles for movies and TV series
 */
export async function scrapeHexaStream(params: {
    tmdbId: number | string;
    type?: 'movie' | 'tv';
    season?: number;
    episode?: number;
    title?: string;
}): Promise<HexaScrapeResult> {
    const tmdbId = Number(params.tmdbId);
    const type: 'movie' | 'tv' = params.type === 'tv' ? 'tv' : 'movie';
    const s = Number(params.season) || 1;
    const e = Number(params.episode) || 1;

    if (!tmdbId || isNaN(tmdbId)) {
        return {
            success: false,
            serverName: 'Hexa.su',
            type,
            tmdbId: 0,
            sources: [],
            subtitles: [],
            error: 'Invalid TMDB ID for Hexa scraper'
        };
    }

    const subtitles: Array<{ lang: string; url: string; label?: string }> = [];
    try {
        const rawSubs = await SubtitleService.searchSubtitles(tmdbId, params.title, 'en');
        if (rawSubs && rawSubs.length > 0) {
            rawSubs.forEach(sub => {
                subtitles.push({
                    lang: sub.language,
                    url: sub.url,
                    label: sub.label
                });
            });
        }
    } catch {}

    const embedUrl = type === 'tv'
        ? `${HEXA_DOMAIN}/watch/tv/${tmdbId}/${s}/${e}`
        : `${HEXA_DOMAIN}/watch/movie/${tmdbId}`;

    return {
        success: true,
        serverName: 'Hexa.su (Player Engine)',
        type,
        tmdbId,
        title: params.title,
        season: s,
        episode: e,
        directEmbedUrl: embedUrl,
        sources: [
            {
                url: embedUrl,
                rawUrl: embedUrl,
                quality: '1080p Full HD',
                type: 'embed',
                label: 'Hexa.su Player Engine',
                name: 'Hexa.su Multi-Server Player',
                skipProxy: true
            }
        ],
        subtitles
    };
}
