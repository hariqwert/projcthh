import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface PoisonInspectionResult {
    poisoned: boolean;
    confidence: 'high' | 'medium' | 'none';
    category?:
        | 'decoy_url'
        | 'html_masquerade'
        | 'invalid_manifest'
        | 'short_decoy_vod'
        | 'single_segment_loop'
        | 'troll_text_signature'
        | 'corrupted_binary'
        | 'null_garbage_payload'
        | 'quarantined_url'
        | 'quarantined_hash';
    reason?: string;
    totalDurationSec?: number;
    segmentCount?: number;
    isMaster?: boolean;
    isEncrypted?: boolean;
    contentHash?: string;
}

export interface PoisonRecord {
    key: string;
    url?: string;
    host?: string;
    hash?: string;
    reason: string;
    category?: string;
    server?: string;
    source: 'backend_manifest' | 'backend_segment' | 'backend_url' | 'client_report' | 'probe';
    recordedAt: number;
    expiresAt: number;
    hits: number;
}

const POISON_DB_DIR = path.resolve(process.cwd(), 'doctor_strange');
const POISON_DB_FILE = path.resolve(POISON_DB_DIR, 'poison_guard.json');

const MAX_URL_ENTRIES = 500;
const MAX_HASH_ENTRIES = 500;
const MAX_RECENT_LOG = 50;
const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes

// Shared multi-tenant CDNs whose root domain should never be globally banned (only exact URL/path or content hash)
const SHARED_CDN_HOSTS = new Set([
    'cloudfront.net',
    'akamaized.net',
    'akamaihd.net',
    'fastly.net',
    'b-cdn.net',
    'workers.dev',
    'cloudflarestream.com',
    'videodelivery.net',
    'googlevideo.com',
    'r2.dev',
    'amazonaws.com',
    'googleapis.com'
]);

// High-confidence troll/warning/decoy URL path/filename patterns (strictly scoped to avoid matching real movie titles or tokens)
const POISON_URL_PATTERNS: Array<{ re: RegExp; label: string }> = [
    { re: /(?:^|\/|_|-)(?:anti[_-]?scrape|scraper[_-]?(?:warn|block|troll)|piracy[_-]?warn|dmca[_-]?(?:notice|warn|block)|stolen[_-]?(?:stream|video))(?:[./_?&-]|$)/i, label: 'Anti-scraper decoy path' },
    { re: /(?:^|\/|_|-)(?:rickroll|troll[_-]?vid|troll[_-]?stream|warning[_-]?(?:video|clip|screen)|visit[_-]?bingr|stop[_-]?abuse)(?:[./_?&-]|$)/i, label: 'Known troll/warning video path' },
    { re: /\/(?:error\/expired|expired\.mpd|dmca\.mp4|warning\.mp4|warning\.m3u8|troll\.mp4|troll\.m3u8)(?:[?#]|$)/i, label: 'Blocked/expired decoy media' }
];

// Explicit troll / griefing text signatures found in fake manifests or MP4 metadata atoms
const TROLL_TEXT_PATTERNS: Array<{ re: RegExp; label: string }> = [
    { re: /this\s+stream\s+(?:was|is)\s+stolen/i, label: 'Stolen stream warning text' },
    { re: /stolen\s+(?:stream|video|content)/i, label: 'Stolen stream signature' },
    { re: /stop\s+abuse\s*:\s*too\s+many\s+requests/i, label: 'Upstream abuse punishment clip' },
    { re: /unauthorized\s+(?:scraper|scraping|leech|access|embed)/i, label: 'Unauthorized scraper warning' },
    { re: /anti[-_\s]?scrape(?:r)?\s+(?:warning|notice|trap|video)/i, label: 'Anti-scrape decoy warning' },
    { re: /visit\s+(?:bingr\.com|our\s+official\s+site|the\s+original\s+site)/i, label: 'Redirect/troll watermark text' },
    { re: /dmca\s+(?:takedown|notice|warning)\s+video/i, label: 'DMCA decoy video text' },
    { re: /never\s+gonna\s+give\s+you\s+up/i, label: 'Rickroll metadata signature' }
];

// Text patterns in fake 200 OK binary responses
const FAKE_200_TEXT_PATTERNS = [
    '<!doctype',
    '<html',
    '<head>',
    '<body',
    '<script',
    '403 forbidden',
    '404 not found',
    '502 bad gateway',
    '503 service unavailable',
    'access denied',
    'error 1020',
    'just a moment...',
    'attention required! | cloudflare',
    'rate limit exceeded',
    'too many requests',
    'token expired',
    'invalid token',
    'file not found',
    'stream not found',
    'video not found',
    'unauthorized access',
    '{"error"',
    '{"status":"error"',
    '{"message":"'
];

// Valid ISOBMFF (MP4 / fMP4 / M4S / M4A) top-level box 4CC signatures
const VALID_ISOBMFF_BOXES = new Set([
    'ftyp', 'styp', 'moof', 'moov', 'sidx', 'mdat', 'free', 'skip', 'wide', 'emsg', 'prft', 'pdin', 'meta', 'uuid'
]);

const poisonedUrls = new Map<string, PoisonRecord>();
const poisonedHashes = new Map<string, PoisonRecord>();
const recentBlocks: Array<{
    at: number;
    host: string;
    category: string;
    reason: string;
    server?: string;
}> = [];

let totalBlockedCount = 0;
let saveTimer: NodeJS.Timeout | null = null;
let loadedFromDisk = false;

function safeHostname(urlStr: string): string {
    try {
        return new URL(urlStr).hostname.toLowerCase();
    } catch {
        return 'unknown';
    }
}

export function normalizeStreamKey(rawUrl: string): string {
    try {
        const u = new URL(rawUrl.trim());
        // Strip common volatile cache-buster query params only; preserve auth/stream path identity
        u.hash = '';
        for (const volatile of ['_', 'cb', 'cachebust', 'rnd', 'rand', 't']) {
            u.searchParams.delete(volatile);
        }
        return `${u.origin}${u.pathname}${u.search}`.slice(0, 1024);
    } catch {
        return String(rawUrl || '').trim().slice(0, 1024);
    }
}

function loadFromDiskOnce(): void {
    if (loadedFromDisk) return;
    loadedFromDisk = true;
    try {
        if (!fs.existsSync(POISON_DB_FILE)) return;
        const raw = fs.readFileSync(POISON_DB_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        const now = Date.now();
        if (Array.isArray(parsed?.urls)) {
            for (const rec of parsed.urls) {
                if (rec && typeof rec.key === 'string' && typeof rec.expiresAt === 'number' && rec.expiresAt > now) {
                    poisonedUrls.set(rec.key, rec);
                }
            }
        }
        if (Array.isArray(parsed?.hashes)) {
            for (const rec of parsed.hashes) {
                if (rec && typeof rec.key === 'string' && typeof rec.expiresAt === 'number' && rec.expiresAt > now) {
                    poisonedHashes.set(rec.key, rec);
                }
            }
        }
        if (typeof parsed?.totalBlockedCount === 'number' && parsed.totalBlockedCount >= 0) {
            totalBlockedCount = parsed.totalBlockedCount;
        }
    } catch {
        // Ignore corrupt/missing cache file on startup
    }
}

function scheduleDiskSave(): void {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            if (!fs.existsSync(POISON_DB_DIR)) {
                fs.mkdirSync(POISON_DB_DIR, { recursive: true });
            }
            const now = Date.now();
            const urls: PoisonRecord[] = [];
            for (const [k, v] of poisonedUrls.entries()) {
                if (v.expiresAt <= now) {
                    poisonedUrls.delete(k);
                } else {
                    urls.push(v);
                }
            }
            const hashes: PoisonRecord[] = [];
            for (const [k, v] of poisonedHashes.entries()) {
                if (v.expiresAt <= now) {
                    poisonedHashes.delete(k);
                } else {
                    hashes.push(v);
                }
            }
            const payload = {
                updatedAt: now,
                totalBlockedCount,
                urls: urls.slice(-MAX_URL_ENTRIES),
                hashes: hashes.slice(-MAX_HASH_ENTRIES)
            };
            fs.writeFileSync(POISON_DB_FILE, JSON.stringify(payload, null, 2), 'utf8');
        } catch {
            // Non-fatal persistence error
        }
    }, 3000);
    if (typeof saveTimer.unref === 'function') {
        saveTimer.unref();
    }
}

function evictOldestIfFull(map: Map<string, PoisonRecord>, maxEntries: number): void {
    const now = Date.now();
    for (const [k, v] of map.entries()) {
        if (v.expiresAt <= now) map.delete(k);
    }
    while (map.size >= maxEntries) {
        const oldestKey = map.keys().next().value;
        if (!oldestKey) break;
        map.delete(oldestKey);
    }
}

function pushRecentBlock(host: string, category: string, reason: string, server?: string): void {
    totalBlockedCount++;
    recentBlocks.unshift({
        at: Date.now(),
        host,
        category,
        reason: reason.slice(0, 180),
        ...(server ? { server: server.slice(0, 48) } : {})
    });
    if (recentBlocks.length > MAX_RECENT_LOG) {
        recentBlocks.length = MAX_RECENT_LOG;
    }
}

export function isSharedCdnHost(hostname: string): boolean {
    const h = hostname.toLowerCase();
    for (const cdn of SHARED_CDN_HOSTS) {
        if (h === cdn || h.endsWith('.' + cdn)) return true;
    }
    return false;
}

export function recordPoisonedStream(params: {
    url?: string;
    hash?: string;
    reason: string;
    category?: string;
    server?: string;
    source: PoisonRecord['source'];
    ttlMs?: number;
}): void {
    loadFromDiskOnce();
    const now = Date.now();
    const ttl = Math.max(60_000, Math.min(params.ttlMs || DEFAULT_TTL_MS, 24 * 60 * 60 * 1000));
    const host = params.url ? safeHostname(params.url) : 'unknown';
    const cleanReason = String(params.reason || 'Poison stream blocked').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);

    if (params.url && params.url.trim()) {
        const key = normalizeStreamKey(params.url);
        const existing = poisonedUrls.get(key);
        if (existing) {
            existing.hits++;
            existing.expiresAt = Math.max(existing.expiresAt, now + ttl);
            existing.reason = cleanReason;
        } else {
            evictOldestIfFull(poisonedUrls, MAX_URL_ENTRIES);
            poisonedUrls.set(key, {
                key,
                url: key,
                host,
                reason: cleanReason,
                category: params.category,
                server: params.server,
                source: params.source,
                recordedAt: now,
                expiresAt: now + ttl,
                hits: 1
            });
        }
    }

    if (params.hash && /^[a-f0-9]{64}$/i.test(params.hash)) {
        const hashKey = params.hash.toLowerCase();
        const existing = poisonedHashes.get(hashKey);
        if (existing) {
            existing.hits++;
            existing.expiresAt = Math.max(existing.expiresAt, now + ttl);
        } else {
            evictOldestIfFull(poisonedHashes, MAX_HASH_ENTRIES);
            poisonedHashes.set(hashKey, {
                key: hashKey,
                hash: hashKey,
                host,
                reason: cleanReason,
                category: params.category,
                server: params.server,
                source: params.source,
                recordedAt: now,
                expiresAt: now + ttl,
                hits: 1
            });
        }
    }

    pushRecentBlock(host, params.category || 'poison_detected', cleanReason, params.server);
    scheduleDiskSave();
}

export function isPoisonedUrl(rawUrl: string): PoisonRecord | null {
    loadFromDiskOnce();
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const key = normalizeStreamKey(rawUrl);
    const rec = poisonedUrls.get(key);
    if (!rec) return null;
    if (rec.expiresAt <= Date.now()) {
        poisonedUrls.delete(key);
        return null;
    }
    return rec;
}

export function isPoisonedHash(sha256Hex: string): PoisonRecord | null {
    loadFromDiskOnce();
    if (!sha256Hex) return null;
    const rec = poisonedHashes.get(sha256Hex.toLowerCase());
    if (!rec) return null;
    if (rec.expiresAt <= Date.now()) {
        poisonedHashes.delete(sha256Hex.toLowerCase());
        return null;
    }
    return rec;
}

/**
 * Inspects a stream URL string for known poison/decoy/error paths or active quarantine hits.
 */
export function inspectStreamUrlForPoison(rawUrl: string): PoisonInspectionResult {
    loadFromDiskOnce();
    if (!rawUrl || typeof rawUrl !== 'string') {
        return { poisoned: false, confidence: 'none' };
    }

    const quarantined = isPoisonedUrl(rawUrl);
    if (quarantined) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'quarantined_url',
            reason: `Previously quarantined poison stream: ${quarantined.reason}`
        };
    }

    let pathToInspect = rawUrl;
    try {
        const parsed = new URL(rawUrl);
        pathToInspect = `${parsed.pathname}${parsed.search}`;
    } catch {
        // Keep raw string for relative paths
    }

    for (const pat of POISON_URL_PATTERNS) {
        if (pat.re.test(pathToInspect)) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'decoy_url',
                reason: `${pat.label} matched in stream URL`
            };
        }
    }

    return { poisoned: false, confidence: 'none' };
}

/**
 * Inspects an HLS M3U8 manifest for poison traps:
 * - HTML / JSON / error pages masquerading as 200 OK playlists
 * - Explicit troll / stolen-stream / anti-scraper text inside comments or URIs
 * - Single-segment infinite/repeated loop traps (excluding valid #EXT-X-BYTERANGE playlists)
 * - Short decoy VOD clips (< 95s) returned when a full movie/episode (>= 10 min) is expected
 */
export function inspectM3u8ManifestForPoison(
    manifestText: string,
    sourceUrl: string,
    options?: {
        expectedDurationSec?: number;
        isVod?: boolean;
    }
): PoisonInspectionResult {
    loadFromDiskOnce();

    if (!manifestText || typeof manifestText !== 'string') {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'invalid_manifest',
            reason: 'Empty or non-text HLS manifest payload'
        };
    }

    const trimmed = manifestText.replace(/^\uFEFF/, '').trim();
    const headLower = trimmed.slice(0, 512).toLowerCase();

    // 1. HTML / JSON / error masquerade
    if (!trimmed.startsWith('#EXTM3U')) {
        const looksHtmlOrJson =
            headLower.startsWith('<!doctype') ||
            headLower.startsWith('<html') ||
            headLower.startsWith('<script') ||
            headLower.startsWith('{') ||
            headLower.startsWith('[') ||
            FAKE_200_TEXT_PATTERNS.some((p) => headLower.includes(p));

        return {
            poisoned: true,
            confidence: 'high',
            category: looksHtmlOrJson ? 'html_masquerade' : 'invalid_manifest',
            reason: looksHtmlOrJson
                ? 'HTML/JSON/error page masquerading as HLS manifest'
                : 'Missing #EXTM3U header in HLS manifest'
        };
    }

    // 2. Check manifest hash against known poisoned manifests (only for small/decoy manifests <= 64KB)
    let manifestHash: string | undefined;
    if (trimmed.length <= 65_536) {
        manifestHash = crypto.createHash('sha256').update(trimmed).digest('hex');
        const hashHit = isPoisonedHash(manifestHash);
        if (hashHit) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'quarantined_hash',
                reason: `Known poisoned manifest fingerprint: ${hashHit.reason}`,
                contentHash: manifestHash
            };
        }
    }

    // 3. Explicit troll / stolen-stream signatures anywhere in the first 32KB
    const sampleText = trimmed.slice(0, 32_768);
    for (const pat of TROLL_TEXT_PATTERNS) {
        if (pat.re.test(sampleText)) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'troll_text_signature',
                reason: `Manifest contains ${pat.label}`,
                contentHash: manifestHash
            };
        }
    }

    const lines = trimmed.split(/\r?\n/);
    const isMaster =
        trimmed.includes('#EXT-X-STREAM-INF') || trimmed.includes('#EXT-X-I-FRAME-STREAM-INF');
    const isEncrypted =
        /#EXT-X-KEY:[^\n]*METHOD=(?:AES-128|SAMPLE-AES)/i.test(trimmed);
    const hasByteRange = trimmed.includes('#EXT-X-BYTERANGE');
    const hasEndlist = trimmed.includes('#EXT-X-ENDLIST');
    const isExplicitVod = hasEndlist || /#EXT-X-PLAYLIST-TYPE\s*:\s*VOD/i.test(trimmed);

    // Master playlist checks: inspect child variant URLs for poison patterns
    if (isMaster) {
        let variantCount = 0;
        let poisonedVariants = 0;
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            variantCount++;
            let resolvedVariant = line;
            try {
                resolvedVariant = new URL(line, sourceUrl).toString();
            } catch {}
            const vCheck = inspectStreamUrlForPoison(resolvedVariant);
            if (vCheck.poisoned) poisonedVariants++;
        }
        if (variantCount === 0) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'invalid_manifest',
                reason: 'Master HLS manifest contains zero playable variant streams',
                isMaster: true,
                isEncrypted
            };
        }
        if (poisonedVariants === variantCount) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'decoy_url',
                reason: 'All variant streams in master manifest match decoy/poison URL patterns',
                isMaster: true,
                isEncrypted,
                contentHash: manifestHash
            };
        }
        return {
            poisoned: false,
            confidence: 'none',
            isMaster: true,
            isEncrypted,
            segmentCount: variantCount
        };
    }

    // Media playlist checks
    let totalDurationSec = 0;
    const segmentUris: string[] = [];
    const uniqueSegments = new Set<string>();
    let decoySegmentCount = 0;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith('#EXTINF:')) {
            const match = line.match(/^#EXTINF:\s*([\d.]+)/);
            if (match) {
                const dur = parseFloat(match[1]);
                if (Number.isFinite(dur) && dur > 0 && dur < 3600) {
                    totalDurationSec += dur;
                }
            }
            continue;
        }
        if (line.startsWith('#')) continue;

        segmentUris.push(line);
        uniqueSegments.add(line);
        const segUrlCheck = inspectStreamUrlForPoison(line);
        if (segUrlCheck.poisoned) {
            decoySegmentCount++;
        }
    }

    const segmentCount = segmentUris.length;
    if (segmentCount === 0) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'invalid_manifest',
            reason: 'Media HLS playlist contains zero media segments',
            totalDurationSec: 0,
            segmentCount: 0,
            isMaster: false,
            isEncrypted
        };
    }

    if (decoySegmentCount > 0 && decoySegmentCount >= Math.ceil(segmentCount * 0.5)) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'decoy_url',
            reason: 'Media playlist segments point to decoy/warning/error files',
            totalDurationSec,
            segmentCount,
            isMaster: false,
            isEncrypted,
            contentHash: manifestHash
        };
    }

    // 4. Single-segment loop trap (same identical non-byterange segment repeated 8+ times in a short decoy playlist)
    if (!hasByteRange && segmentCount >= 8 && uniqueSegments.size === 1 && totalDurationSec > 0 && totalDurationSec < 120) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'single_segment_loop',
            reason: `Single-segment loop trap detected (${segmentCount} identical repeated segments)`,
            totalDurationSec,
            segmentCount,
            isMaster: false,
            isEncrypted,
            contentHash: manifestHash
        };
    }

    // 5. Short decoy VOD trap: only reject indisputable micro warning/troll clips (< 35s, <= 10 segments) when a full movie (>= 30 min) is expected
    const expectedSec = Number(options?.expectedDurationSec || 0);
    if (isExplicitVod && expectedSec >= 1800 && totalDurationSec > 0 && totalDurationSec < 35 && segmentCount <= 10) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'short_decoy_vod',
            reason: `Short decoy VOD clip (${Math.round(totalDurationSec)}s vs expected ~${Math.round(expectedSec)}s)`,
            totalDurationSec,
            segmentCount,
            isMaster: false,
            isEncrypted,
            contentHash: manifestHash
        };
    }

    return {
        poisoned: false,
        confidence: 'none',
        totalDurationSec,
        segmentCount,
        isMaster: false,
        isEncrypted
    };
}

/**
 * Checks whether a buffer looks like valid recognized media container / packet bytes.
 */
function hasRecognizedMediaSignature(buf: Buffer): boolean {
    if (buf.length < 4) return false;

    // 1. Standard MPEG-TS (0x47 sync byte at offset 0 with 188-byte stride if >= 376 bytes)
    if (buf[0] === 0x47 && (buf.length < 376 || buf[188] === 0x47)) {
        return true;
    }

    // 2. ISOBMFF / MP4 / fMP4 / M4S (box size + valid 4CC at offset 4)
    if (buf.length >= 8) {
        const box4cc = buf.toString('ascii', 4, 8);
        if (VALID_ISOBMFF_BOXES.has(box4cc)) {
            return true;
        }
    }

    // 3. WebM / Matroska (EBML magic)
    if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) {
        return true;
    }

    // 4. ID3 tag (HLS AAC/MP3 audio segments)
    if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
        return true;
    }

    // 5. ADTS AAC or MPEG audio frame sync (0xFFFx / 0xFFEx)
    if (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0) {
        return true;
    }

    // 6. Ogg / FLAC / RIFF / WebVTT
    const head4 = buf.toString('ascii', 0, 4);
    if (head4 === 'OggS' || head4 === 'fLaC' || head4 === 'RIFF') {
        return true;
    }
    if (buf.length >= 6 && buf.toString('ascii', 0, 6) === 'WEBVTT') {
        return true;
    }

    // 7. Disguised image-wrapped TS segments (PNG / JPEG / GIF used by some CDNs)
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true;
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
    if (head4 === 'GIF8') return true;

    // 8. MPEG-TS (188-byte) or M2TS (192-byte) with prepended junk bytes within first 2048 bytes
    const maxScan188 = Math.min(buf.length - 189, 2048);
    for (let i = 1; i <= maxScan188; i++) {
        if (buf[i] === 0x47 && buf[i + 188] === 0x47) {
            return true;
        }
    }
    const maxScan192 = Math.min(buf.length - 193, 2048);
    for (let i = 0; i <= maxScan192; i++) {
        if (buf[i] === 0x47 && buf[i + 192] === 0x47) {
            return true;
        }
    }

    return false;
}

/**
 * Inspects binary media segment / video chunk bytes for:
 * - Fake 200 OK HTML/JSON/plain-text error pages
 * - Known poisoned content SHA-256 hashes
 * - Explicit troll/warning strings inside MP4/WebM metadata atoms
 * - Null/all-same-byte garbage or non-AES corrupted payloads that crash MSE/HLS decoders
 */
export function inspectMediaSegmentBytesForPoison(
    buf: Buffer,
    options?: {
        contentType?: string;
        url?: string;
        isEncrypted?: boolean;
        isKey?: boolean;
        isSubtitle?: boolean;
        isByteRange?: boolean;
    }
): PoisonInspectionResult {
    loadFromDiskOnce();

    if (!Buffer.isBuffer(buf) || buf.length === 0) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'corrupted_binary',
            reason: 'Empty 0-byte media payload'
        };
    }

    // AES-128 decryption keys are typically 16 bytes of raw binary
    if (options?.isKey) {
        if (buf.length === 16 || buf.length === 32) {
            return { poisoned: false, confidence: 'none' };
        }
        const keyHead = buf.toString('utf8', 0, Math.min(buf.length, 256)).trim().toLowerCase();
        if (FAKE_200_TEXT_PATTERNS.some((p) => keyHead.includes(p))) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'html_masquerade',
                reason: 'HTML/text error returned instead of encryption key'
            };
        }
        return { poisoned: false, confidence: 'none' };
    }

    // Subtitles (WebVTT / SRT) are legitimately text
    if (options?.isSubtitle) {
        const subHead = buf.toString('utf8', 0, Math.min(buf.length, 256)).trim().toLowerCase();
        if (subHead.startsWith('<!doctype') || subHead.startsWith('<html')) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'html_masquerade',
                reason: 'HTML page returned instead of subtitle track'
            };
        }
        return { poisoned: false, confidence: 'none' };
    }

    // 1. Check SHA-256 blocklist on small/medium buffers (<= 2MB) to catch known troll files instantly
    let contentHash: string | undefined;
    if (buf.length <= 2 * 1024 * 1024) {
        contentHash = crypto.createHash('sha256').update(buf).digest('hex');
        const hashHit = isPoisonedHash(contentHash);
        if (hashHit) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'quarantined_hash',
                reason: `Known poisoned media segment fingerprint: ${hashHit.reason}`,
                contentHash
            };
        }
    }

    // 2. Check leading bytes for HTML / JSON / plain-text fake 200 OK payloads
    const inspectLen = Math.min(buf.length, 512);
    const headText = buf.toString('utf8', 0, inspectLen).replace(/^\uFEFF/, '').trim();
    const headLower = headText.toLowerCase();

    // Never misclassify valid HLS sub-playlists or WebVTT tracks as poisoned binary
    if (headText.startsWith('#EXTM3U') || headText.startsWith('WEBVTT')) {
        return { poisoned: false, confidence: 'none' };
    }

    if (
        headLower.startsWith('<!doctype') ||
        headLower.startsWith('<html') ||
        headLower.startsWith('<head') ||
        headLower.startsWith('<script') ||
        headLower.startsWith('{"error"') ||
        headLower.startsWith('{"status":"error"')
    ) {
        return {
            poisoned: true,
            confidence: 'high',
            category: 'html_masquerade',
            reason: 'HTML/JSON document masquerading as binary video segment',
            contentHash
        };
    }

    const recognized = hasRecognizedMediaSignature(buf);

    if (!recognized && buf.length < 4096) {
        for (const sig of FAKE_200_TEXT_PATTERNS) {
            if (headLower.includes(sig)) {
                return {
                    poisoned: true,
                    confidence: 'high',
                    category: 'html_masquerade',
                    reason: `Fake 200 OK text payload ("${sig}") returned as video data`,
                    contentHash
                };
            }
        }
    }

    // 3. Scan container metadata (first 64KB of MP4/WebM) for explicit troll/warning strings
    const box4cc = buf.length >= 8 ? buf.toString('ascii', 4, 8) : '';
    const isContainerHead =
        VALID_ISOBMFF_BOXES.has(box4cc) ||
        (buf.length >= 4 && buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3);
    if (isContainerHead) {
        const metaSample = buf.toString('latin1', 0, Math.min(buf.length, 65_536));
        for (const pat of TROLL_TEXT_PATTERNS) {
            if (pat.re.test(metaSample)) {
                return {
                    poisoned: true,
                    confidence: 'high',
                    category: 'troll_text_signature',
                    reason: `Video metadata contains ${pat.label}`,
                    contentHash
                };
            }
        }
    }

    // 4. Null / single-byte constant garbage check (e.g., 10KB of pure 0x00 or 0xFF designed to crash MSE)
    const sampleSize = Math.min(buf.length, 512);
    if (buf.length >= 256 && sampleSize >= 256) {
        const uniqueBytes = new Set<number>();
        for (let i = 0; i < sampleSize; i++) {
            uniqueBytes.add(buf[i]);
        }

        if (uniqueBytes.size <= 2) {
            return {
                poisoned: true,
                confidence: 'high',
                category: 'null_garbage_payload',
                reason: 'Degenerate null/constant-byte payload (corrupted stream chunk)',
                contentHash
            };
        }
    }

    // Allow all remaining binary media (disguised image/web chunks, M2TS, fMP4, AES-128 encrypted chunks, byte-range slices)
    return { poisoned: false, confidence: 'none' };
}

export function clearPoisonQuarantine(): void {
    poisonedUrls.clear();
    poisonedHashes.clear();
    try {
        if (fs.existsSync(POISON_DB_FILE)) {
            fs.unlinkSync(POISON_DB_FILE);
        }
    } catch {}
}

export function getPoisonGuardStats() {
    loadFromDiskOnce();
    const now = Date.now();
    let activeUrls = 0;
    for (const [k, v] of poisonedUrls.entries()) {
        if (v.expiresAt <= now) poisonedUrls.delete(k);
        else activeUrls++;
    }
    let activeHashes = 0;
    for (const [k, v] of poisonedHashes.entries()) {
        if (v.expiresAt <= now) poisonedHashes.delete(k);
        else activeHashes++;
    }
    return {
        totalBlocked: totalBlockedCount,
        activeQuarantinedUrls: activeUrls,
        activeQuarantinedHashes: activeHashes,
        recentBlocks: recentBlocks.slice(0, 20)
    };
}
