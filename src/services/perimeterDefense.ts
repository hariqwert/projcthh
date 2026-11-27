import { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';

export interface ThreatIncident {
    timestamp: number;
    ip: string;
    type: 'MALICIOUS_BOT' | 'SCRAPER_FLOOD' | 'HONEYPOT_TRAP' | 'EXPLOIT_PAYLOAD' | 'PROHIBITED_AGENT' | 'ADMIN_BRUTE_FORCE';
    detail: string;
    path: string;
    userAgent: string;
}

export const TWO_DAY_BAN_MS = 48 * 60 * 60 * 1000; // 48 hours (2 days)

const BAN_STORE_DIR = path.resolve(process.cwd(), 'doctor_strange');
const BAN_STORE_FILE = path.resolve(BAN_STORE_DIR, 'perimeter_bans.json');

// In-memory threat tracking & dynamic firewall (persisted to disk for multi-day bans)
const bannedIps = new Map<string, { bannedUntil: number; reason: string }>();
const requestWindowMap = new Map<string, { count: number; windowStart: number }>();
const threatIncidents: ThreatIncident[] = [];
const MAX_LOGGED_INCIDENTS = 100;
let bansLoadedFromDisk = false;

function loadBansFromDiskOnce(): void {
    if (bansLoadedFromDisk) return;
    bansLoadedFromDisk = true;
    try {
        if (!fs.existsSync(BAN_STORE_FILE)) return;
        const parsed = JSON.parse(fs.readFileSync(BAN_STORE_FILE, 'utf8'));
        const now = Date.now();
        if (Array.isArray(parsed?.bans)) {
            for (const item of parsed.bans) {
                if (item && typeof item.ip === 'string' && typeof item.bannedUntil === 'number' && item.bannedUntil > now) {
                    bannedIps.set(item.ip, { bannedUntil: item.bannedUntil, reason: String(item.reason || 'Banned') });
                }
            }
        }
    } catch {}
}

function saveBansToDisk(): void {
    try {
        if (!fs.existsSync(BAN_STORE_DIR)) {
            fs.mkdirSync(BAN_STORE_DIR, { recursive: true });
        }
        const now = Date.now();
        const bans: Array<{ ip: string; bannedUntil: number; reason: string }> = [];
        bannedIps.forEach((val, ip) => {
            if (val.bannedUntil > now) {
                bans.push({ ip, bannedUntil: val.bannedUntil, reason: val.reason });
            } else {
                bannedIps.delete(ip);
            }
        });
        fs.writeFileSync(BAN_STORE_FILE, JSON.stringify({ updatedAt: now, bans }, null, 2), 'utf8');
    } catch {}
}

// High-risk reconnaissance and exploit probe honeypots
const HONEYPOT_PATHS = new Set([
    '/.env',
    '/.env.local',
    '/.env.production',
    '/.git',
    '/.git/config',
    '/.git/head',
    '/.svn',
    '/.vscode',
    '/wp-admin',
    '/wp-login.php',
    '/xmlrpc.php',
    '/phpmyadmin',
    '/pma',
    '/admin.php',
    '/config.json',
    '/actuator',
    '/actuator/health',
    '/actuator/env',
    '/debug/vars',
    '/api/v1/dump',
    '/.aws/credentials',
    '/database.sql',
    '/dump.sql',
    '/backup.sql',
    '/solr',
    '/telescope',
    '/eval-stdin.php',
    '/cgi-bin',
    '/vendor/phpunit'
]);

// Known aggressive crawlers, scraping bots, and vulnerability scanners (excluding legitimate IPTV and media players)
const BLOCKED_BOT_REGEX = /\b(sqlmap|nikto|masscan|zgrab|nmap|nuclei|gobuster|dirbuster|acunetix|nessus|headlesschrome|phantomjs|selenium|puppeteer|playwright|scrapy|libwww-perl|packrat|harvest|emailcollector|cmsdetector|auto-scraper|site-grabber)\b/i;

// Dangerous exploit signatures in URL / parameters (targeted specifically at SQLi, RCE and LFI attacks without false positives on channel titles or category parameters)
const EXPLOIT_PAYLOAD_REGEX = /(\.\.[\/\\]|\bunion\s+select\b|\bselect\s+[\w\s,*]+\s+from\s+[a-zA-Z0-9_.]+\s+(?:where|group|order|limit)\b|<script\b|\bjavascript:|\beval\(|\bbase64_decode\s*\(|\/etc\/passwd|\/proc\/self|\bchmod\s+[0-7]+|[;&|`]\s*(?:cat|nc|curl|wget)\s+.*http)/i;

// Rate limit: 250 API requests per 1-second burst window for automated scrapers (excluding static/media assets)
const BURST_LIMIT = 250;
const BURST_WINDOW_MS = 1000;
const TEMP_BAN_DURATION_MS = 30 * 60 * 1000; // 30 minutes
const HONEYPOT_BAN_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

// Trusted / whitelisted IPs that must never be quarantined
const WHITELISTED_IPS = new Set([
    '127.0.0.1',
    '::1',
    'localhost',
    '111.92.124.169'
]);

// Static assets, channel logos, media segments, and stream/image proxies excluded from burst scraping counter
const STATIC_OR_MEDIA_EXT_REGEX = /\.(js|css|png|jpg|jpeg|gif|svg|webp|ico|woff|woff2|ttf|eot|mp4|webm|ts|m4s|m3u8|mpd|vtt|srt|json|map)$/i;

export class PerimeterDefenseShield {
    private static totalBlocked = 0;
    private static honeypotHits = 0;
    private static scrapersTerminated = 0;

    /**
     * Sanitizes client IP string
     */
    static getCleanIp(req: Request): string {
        const forwarded = (req.headers['x-forwarded-for'] as string || '').split(',')[0].trim();
        const rawIp = forwarded || req.socket.remoteAddress || '';
        return rawIp.replace(/^::ffff:/, '').trim() || '127.0.0.1';
    }

    /**
     * Checks if IP is whitelisted
     */
    static isWhitelisted(ip: string): boolean {
        return WHITELISTED_IPS.has(ip);
    }

    /**
     * Checks if IP is currently banned in perimeter firewall
     */
    static isIpBanned(ip: string): { banned: boolean; reason?: string; remainingSeconds?: number } {
        loadBansFromDiskOnce();
        const clean = (ip || '').replace(/^::ffff:/, '').trim();
        if (this.isWhitelisted(clean)) {
            bannedIps.delete(clean);
            return { banned: false };
        }
        const record = bannedIps.get(clean);
        if (!record) return { banned: false };

        const now = Date.now();
        if (record.bannedUntil > now) {
            return {
                banned: true,
                reason: record.reason,
                remainingSeconds: Math.ceil((record.bannedUntil - now) / 1000)
            };
        }

        // Expired
        bannedIps.delete(clean);
        saveBansToDisk();
        return { banned: false };
    }

    /**
     * Bans an IP immediately across the entire website and persists to disk
     */
    static banIp(ip: string, reason: string, durationMs: number = TEMP_BAN_DURATION_MS): void {
        loadBansFromDiskOnce();
        const clean = (ip || '').replace(/^::ffff:/, '').trim();
        if (!clean || this.isWhitelisted(clean)) return;
        bannedIps.set(clean, {
            bannedUntil: Date.now() + durationMs,
            reason
        });
        saveBansToDisk();
        const hours = (durationMs / 3600000).toFixed(1);
        console.warn(`[PERIMETER DEFENSE] 🔥 IP BANNED FROM ENTIRE WEBSITE: ${clean} for ${hours}h. Reason: ${reason}`);
    }

    /**
     * Logs threat incident
     */
    static logIncident(req: Request, type: ThreatIncident['type'], detail: string): void {
        const ip = this.getCleanIp(req);
        this.totalBlocked++;

        const incident: ThreatIncident = {
            timestamp: Date.now(),
            ip,
            type,
            detail,
            path: req.path || req.originalUrl || '',
            userAgent: (req.headers['user-agent'] as string) || 'none'
        };

        threatIncidents.unshift(incident);
        if (threatIncidents.length > MAX_LOGGED_INCIDENTS) {
            threatIncidents.length = MAX_LOGGED_INCIDENTS;
        }
    }

    /**
     * Express Middleman Firewall Layer
     */
    static middleware() {
        return (req: Request, res: Response, next: NextFunction) => {
            const ip = PerimeterDefenseShield.getCleanIp(req);
            const userAgent = (req.headers['user-agent'] as string) || '';
            const normalizedPath = (req.path || '').toLowerCase();
            const fullUrl = req.originalUrl || req.url || '';

            // Allow local loopback & whitelisted IPs always
            if (PerimeterDefenseShield.isWhitelisted(ip)) {
                bannedIps.delete(ip);
                return next();
            }

            // 1. Check if IP is already in dynamic ban firewall (blocks ENTIRE website)
            const banStatus = PerimeterDefenseShield.isIpBanned(ip);
            if (banStatus.banned) {
                const remainingSec = banStatus.remainingSeconds || 0;
                const remHours = Math.floor(remainingSec / 3600);
                const remMins = Math.ceil((remainingSec % 3600) / 60);
                res.setHeader('Retry-After', String(remainingSec));
                const acceptsHtml = ((req.headers['accept'] as string) || '').includes('text/html') && !normalizedPath.startsWith('/api/');
                if (acceptsHtml) {
                    const safeReason = String(banStatus.reason || 'Security Policy Violation').replace(/[<>&"']/g, '');
                    return res.status(403).send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>403 Forbidden - Access Banned</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0f;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;padding:24px;"><div style="max-width:460px;width:100%;background:#111827;border:1px solid rgba(239,68,68,0.4);border-radius:16px;padding:28px;text-align:center;"><div style="font-size:38px;margin-bottom:10px;">⛔</div><h1 style="margin:0 0 8px;font-size:22px;color:#f87171;">Access Banned (403)</h1><p style="margin:0 0 14px;color:#cbd5e1;font-size:14px;line-height:1.6;">Your IP address has been temporarily banned from the entire website.</p><div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:12px;font-size:12px;color:#94a3b8;margin-bottom:14px;"><div><strong style="color:#e2e8f0;">Reason:</strong> ${safeReason}</div><div style="margin-top:6px;"><strong style="color:#e2e8f0;">Time Remaining:</strong> ${remHours}h ${remMins}m</div></div><p style="margin:0;font-size:11px;color:#64748b;">Repeated invalid admin credentials trigger an automatic 2-day (48-hour) website-wide ban.</p></div></body></html>`);
                }
                return res.status(403).json({
                    error: "403 Forbidden: IP Banned from Entire Website",
                    reason: banStatus.reason,
                    retryAfterSeconds: remainingSec
                });
            }

            // 2. Honeypot Traps: Instant 24-hour Ban
            if (HONEYPOT_PATHS.has(normalizedPath) || normalizedPath.startsWith('/.env') || normalizedPath.startsWith('/.git')) {
                PerimeterDefenseShield.honeypotHits++;
                PerimeterDefenseShield.banIp(ip, `Honeypot Trap Triggered: ${normalizedPath}`, HONEYPOT_BAN_DURATION_MS);
                PerimeterDefenseShield.logIncident(req, 'HONEYPOT_TRAP', `Attempted recon on decoy honeypot: ${normalizedPath}`);
                return res.status(403).send("403 Forbidden: Malicious reconnaissance detected and quarantined.");
            }

            // Check if this request is a media stream, segment, manifest or M3U playlist
            const isMediaOrStreamRequest =
                STATIC_OR_MEDIA_EXT_REGEX.test(normalizedPath) ||
                normalizedPath.startsWith('/live.php') ||
                normalizedPath.startsWith('/stream_proxy.php') ||
                normalizedPath.startsWith('/sports.m3u') ||
                normalizedPath.startsWith('/playlist.php') ||
                normalizedPath.startsWith('/iptvplay.php') ||
                normalizedPath.startsWith('/play.php') ||
                normalizedPath.startsWith('/play_consumet.php') ||
                normalizedPath.startsWith('/play_bingr.php') ||
                normalizedPath.startsWith('/custom_m3u_proxy.php') ||
                normalizedPath.startsWith('/stalker_api.php') ||
                normalizedPath.startsWith('/xtream.php') ||
                normalizedPath.startsWith('/api/sports/') ||
                normalizedPath.startsWith('/api/play_stream/') ||
                normalizedPath.startsWith('/api/resolve_stream/') ||
                normalizedPath.startsWith('/api/mdtv/') ||
                normalizedPath.endsWith('.m3u') ||
                normalizedPath.endsWith('.m3u8') ||
                normalizedPath.endsWith('.mpd') ||
                normalizedPath.endsWith('.ts');

            // 3. Known Automated Attack Tooling / Malicious Bot User-Agents (never block legitimate media players)
            if (userAgent && !isMediaOrStreamRequest && BLOCKED_BOT_REGEX.test(userAgent)) {
                PerimeterDefenseShield.banIp(ip, `Prohibited Scraper/Attack Bot UA: ${userAgent.slice(0, 40)}`, TEMP_BAN_DURATION_MS);
                PerimeterDefenseShield.logIncident(req, 'MALICIOUS_BOT', `Blocked attack bot UA: ${userAgent}`);
                return res.status(403).send("403 Forbidden: Automated scrapers and scanning tools are strictly prohibited.");
            }

            // 4. Missing User-Agent on Web Client Pages (Block raw headless probes, exempt all stream/player endpoints)
            const isExemptPhpEndpoint = 
                normalizedPath.startsWith('/live.php') ||
                normalizedPath.startsWith('/stream_proxy.php') ||
                normalizedPath.startsWith('/iptvplay.php') ||
                normalizedPath.startsWith('/play.php') ||
                normalizedPath.startsWith('/play_consumet.php') ||
                normalizedPath.startsWith('/play_bingr.php') ||
                normalizedPath.startsWith('/playlist.php') ||
                normalizedPath.startsWith('/custom_m3u_proxy.php') ||
                normalizedPath.startsWith('/stalker_api.php') ||
                normalizedPath.startsWith('/xtream.php');

            const isClientPageRequest = (
                normalizedPath === '/' || 
                normalizedPath.endsWith('.html') || 
                (normalizedPath.endsWith('.php') && !isExemptPhpEndpoint)
            ) && !normalizedPath.startsWith('/api/') && !isMediaOrStreamRequest;

            if (isClientPageRequest && (!userAgent || userAgent.trim().length < 5)) {
                PerimeterDefenseShield.logIncident(req, 'PROHIBITED_AGENT', 'Request missing User-Agent header');
                return res.status(403).send("403 Forbidden: Legitimate browser client signature required.");
            }

            // 5. Exploit / Injection Payload Scanner in URL & Query String (exempt safe media/stream routes)
            if (!isMediaOrStreamRequest && EXPLOIT_PAYLOAD_REGEX.test(fullUrl)) {
                PerimeterDefenseShield.banIp(ip, `Exploit Signature Detected in Request URL`, TEMP_BAN_DURATION_MS);
                PerimeterDefenseShield.logIncident(req, 'EXPLOIT_PAYLOAD', `Dangerous payload in URL: ${fullUrl.slice(0, 80)}`);
                return res.status(403).send("403 Forbidden: Dangerous request signature prohibited by Perimeter Defense Shield.");
            }

            // 6. Anti-Scraping Burst Limiter (exempt static assets, logos, media streams, and image proxies)
            const isExemptAssetOrStream =
                STATIC_OR_MEDIA_EXT_REGEX.test(normalizedPath) ||
                normalizedPath.startsWith('/assets/') ||
                normalizedPath.startsWith('/logos/') ||
                normalizedPath.startsWith('/live.php') ||
                normalizedPath.startsWith('/stream_proxy.php') ||
                normalizedPath.startsWith('/api/comics/proxy-image') ||
                normalizedPath.startsWith('/api/admin/') ||
                normalizedPath.startsWith('/api/play_stream/');

            if (!isExemptAssetOrStream) {
                const now = Date.now();
                let tracker = requestWindowMap.get(ip);
                if (!tracker || (now - tracker.windowStart) > BURST_WINDOW_MS) {
                    tracker = { count: 1, windowStart: now };
                    requestWindowMap.set(ip, tracker);
                } else {
                    tracker.count++;
                    if (tracker.count > BURST_LIMIT) {
                        PerimeterDefenseShield.scrapersTerminated++;
                        PerimeterDefenseShield.banIp(ip, `Excessive Scraping Burst (${tracker.count} req/s)`, TEMP_BAN_DURATION_MS);
                        PerimeterDefenseShield.logIncident(req, 'SCRAPER_FLOOD', `Rate limit exceeded: ${tracker.count} requests in 1s`);
                        return res.status(429).json({
                            error: "429 Too Many Requests: Scraping burst detected. Access temporarily suspended."
                        });
                    }
                }
            }

            next();
        };
    }

    /**
     * Get live telemetry status for admin monitor
     */
    static getStatus() {
        const now = Date.now();
        const activeBanned: Array<{ ip: string; reason: string; remainingMinutes: number }> = [];
        bannedIps.forEach((val, ip) => {
            if (val.bannedUntil > now) {
                activeBanned.push({
                    ip,
                    reason: val.reason,
                    remainingMinutes: Math.ceil((val.bannedUntil - now) / 60000)
                });
            }
        });

        return {
            status: "active",
            layer: "Outermost Perimeter Defense Shield (L7 WAF + Anti-Bot)",
            totalThreatsBlocked: this.totalBlocked,
            scrapersTerminated: this.scrapersTerminated,
            honeypotHits: this.honeypotHits,
            activeBannedIpsCount: activeBanned.length,
            bannedIps: activeBanned,
            recentIncidents: threatIncidents.slice(0, 30)
        };
    }

    /**
     * Unban an IP manually
     */
    static unbanIp(ip: string): boolean {
        loadBansFromDiskOnce();
        const deleted = bannedIps.delete(ip.trim().replace(/^::ffff:/, ''));
        if (deleted) saveBansToDisk();
        return deleted;
    }

    /**
     * Clear all dynamic IP bans
     */
    static clearAllBans(): void {
        loadBansFromDiskOnce();
        bannedIps.clear();
        saveBansToDisk();
        console.log('[PERIMETER DEFENSE] All active IP bans cleared.');
    }
}
