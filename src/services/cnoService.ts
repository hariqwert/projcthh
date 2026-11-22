import axios from 'axios';
import { SubtitleService } from './subtitleService';

export const CNO_DOMAINS = [
    'https://beta.cno.to',
    'https://cno.to'
];

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export interface CnoStreamSource {
    url: string;
    rawUrl?: string;
    quality: string;
    type: string;
    label: string;
    name: string;
    bandwidth?: number;
    resolution?: string;
    skipProxy?: boolean;
}

export interface CnoScrapeResult {
    success: boolean;
    serverName: string;
    type: 'movie' | 'tv';
    tmdbId: number;
    title?: string;
    season?: number;
    episode?: number;
    masterM3u8?: string;
    directEmbedUrl?: string;
    sources: CnoStreamSource[];
    subtitles: Array<{
        lang: string;
        url: string;
        label?: string;
    }>;
    error?: string;
}

/**
 * Decodes base64 string safely
 */
function safeBase64Decode(str: string): string {
    try {
        let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4 !== 0) b64 += '=';
        return Buffer.from(b64, 'base64').toString('utf8');
    } catch {
        return '';
    }
}

/**
 * Resolves direct HLS master manifest or embed from CNO
 */
export async function scrapeCnoStream(params: {
    tmdbId: number | string;
    type?: 'movie' | 'tv';
    season?: number;
    episode?: number;
    title?: string;
}): Promise<CnoScrapeResult> {
    const tmdbId = Number(params.tmdbId);
    const type: 'movie' | 'tv' = params.type === 'tv' ? 'tv' : 'movie';
    const s = Number(params.season) || 1;
    const e = Number(params.episode) || 1;

    if (!tmdbId || isNaN(tmdbId)) {
        return {
            success: false,
            serverName: 'Cno.to',
            type,
            tmdbId: 0,
            sources: [],
            subtitles: [],
            error: 'Invalid TMDB ID for CNO scraper'
        };
    }

    const subtitles: Array<{ lang: string; url: string; label?: string }> = [];
    try {
        const rawSubs = await SubtitleService.searchSubtitles(tmdbId, params.title, 'en');
        if (rawSubs && rawSubs.length > 0) {
            rawSubs.forEach(s => {
                subtitles.push({
                    lang: s.language,
                    url: s.url,
                    label: s.label
                });
            });
        }
    } catch {}

    for (const domain of CNO_DOMAINS) {
        try {
            const masterPath = type === 'tv'
                ? `/screen/master/tv/${tmdbId}/${s}/${e}`
                : `/screen/master/movie/${tmdbId}`;
            const masterUrl = `${domain}${masterPath}`;

            const res = await axios.get(masterUrl, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Referer': `${domain}/watch/${tmdbId}`
                },
                timeout: 5000,
                validateStatus: (status) => status < 500
            });

            if (res.status === 200 && typeof res.data === 'string' && res.data.includes('#EXTM3U')) {
                const manifest = res.data;
                const lines = manifest.split('\n');
                const sources: CnoStreamSource[] = [];

                // Master manifest URL
                sources.push({
                    url: masterUrl,
                    rawUrl: masterUrl,
                    quality: 'Adaptive Multi-Bitrate (Up to 4K)',
                    type: 'application/x-mpegurl',
                    label: 'Cno.to Master HLS (Adaptive 4K/1080p)',
                    name: 'Cno.to Direct Master Stream',
                    skipProxy: false
                });

                // Extract individual stream resolutions
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i].trim();
                    if (line.startsWith('#EXT-X-STREAM-INF:')) {
                        const nextLine = lines[i + 1]?.trim() || '';
                        if (nextLine && !nextLine.startsWith('#')) {
                            let resMatch = line.match(/RESOLUTION=(\d+x\d+)/i);
                            let bwMatch = line.match(/BANDWIDTH=(\d+)/i);
                            let resolution = resMatch ? resMatch[1] : '';
                            let bandwidth = bwMatch ? Number(bwMatch[1]) : undefined;

                            let qualityLabel = '1080p';
                            if (resolution.startsWith('3840x')) qualityLabel = '4K Ultra HD';
                            else if (resolution.startsWith('2560x') || resolution.startsWith('2584x')) qualityLabel = '1440p Quad HD';
                            else if (resolution.startsWith('1920x')) qualityLabel = '1080p Full HD';
                            else if (resolution.startsWith('1280x')) qualityLabel = '720p HD';
                            else if (resolution.startsWith('854x') || resolution.startsWith('640x')) qualityLabel = '480p SD';

                            let streamUrl = nextLine;
                            if (streamUrl.startsWith('/')) {
                                streamUrl = `${domain}${streamUrl}`;
                            }

                            // Try to extract direct CDN URL if base64 encoded
                            let directCdnUrl: string | undefined = undefined;
                            const b64PartMatch = streamUrl.match(/\/([a-zA-Z0-9_-]{20,})\.m3u8/);
                            if (b64PartMatch) {
                                const decoded = safeBase64Decode(b64PartMatch[1]);
                                if (decoded.startsWith('http')) {
                                    directCdnUrl = decoded;
                                }
                            }

                            sources.push({
                                url: directCdnUrl || streamUrl,
                                rawUrl: streamUrl,
                                quality: qualityLabel,
                                type: 'application/x-mpegurl',
                                label: `Cno.to [${qualityLabel}]`,
                                name: `Cno.to ${qualityLabel} Stream`,
                                resolution,
                                bandwidth,
                                skipProxy: false
                            });
                        }
                    }
                }

                return {
                    success: true,
                    serverName: 'Cno.to (Direct 4K/1080p HLS)',
                    type,
                    tmdbId,
                    title: params.title,
                    season: s,
                    episode: e,
                    masterM3u8: masterUrl,
                    sources,
                    subtitles
                };
            }
        } catch (e: any) {
            console.warn(`[CNO] Failed to fetch master stream from ${domain}: ${e.message}`);
        }
    }

    // Strict No-Embed Policy: Do not return HTML iframe/embed fallbacks. Direct M3U8 streams only.
    return {
        success: false,
        serverName: 'Cno.to',
        type,
        tmdbId,
        title: params.title,
        season: s,
        episode: e,
        sources: [],
        subtitles,
        error: 'Direct M3U8 stream not available on Cno.to (no-embed policy enforced)'
    };
}
