import fs from 'fs';
import path from 'path';
import { Request } from 'express';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../middleware/auth';
import { getAllBoundDevices, revokeDevice } from './deviceBindingService';
import { getAllDetailedSessions, endUserStreamSession, formatDuration } from './loggerService';

export interface ActiveVisitor {
    ip: string;
    deviceId: string;
    deviceLabel: string;
    browserName: string;
    userAgent: string;
    currentPage: string;
    pageLabel: string;
    activeTab?: string;
    pageTitle?: string;
    isStreaming: boolean;
    playingStream: string;
    playingUrl: string;
    firstSeenAt: number;
    lastSeenAt: number;
}

export interface UnlockedPasswordSession {
    ip: string;
    deviceId: string;
    deviceLabel: string;
    browserName: string;
    userAgent: string;
    authMethod: string;
    enteredAt: number;
    expiresAt: number;
    currentPage?: string;
    pageLabel?: string;
    activeTab?: string;
    playingStream?: string;
    playingUrl?: string;
    isStreaming?: boolean;
    lastSeenAt?: number;
}

const UNLOCKED_META_FILE = path.join(process.cwd(), 'doctor_strange', 'unlocked_sessions_meta.json');
const UNLOCKED_IPS_FILE = path.join(process.cwd(), 'doctor_strange', 'unlocked_ips.json');

// In-Memory store for Active Visitors (swept after 90 seconds of inactivity)
const activeVisitorsMap = new Map<string, ActiveVisitor>();

// In-Memory store for Unlocked Password Sessions
const unlockedSessionsMap = new Map<string, UnlockedPasswordSession>();

/**
 * Clean and normalize client IP
 */
export function cleanIp(rawIp: any): string {
    if (!rawIp) return '127.0.0.1';
    const first = Array.isArray(rawIp) ? rawIp[0] : String(rawIp).split(',')[0].trim();
    return first.replace(/^::ffff:/, '').trim() || '127.0.0.1';
}

/**
 * Parse User Agent for human-friendly device & browser names
 */
export function parseUserAgent(ua: string): { browserName: string; deviceLabel: string } {
    if (!ua) return { browserName: 'Web Browser', deviceLabel: 'Standard Device' };
    const str = String(ua);
    let browser = 'Web Browser';
    let os = 'Device';

    if (str.includes('Edg/')) browser = 'Edge';
    else if (str.includes('Chrome/')) browser = 'Chrome';
    else if (str.includes('Firefox/')) browser = 'Firefox';
    else if (str.includes('Safari/') && !str.includes('Chrome/')) browser = 'Safari';
    else if (str.includes('VLC')) browser = 'VLC Player';
    else if (str.includes('TiviMate')) browser = 'TiviMate';
    else if (str.includes('Kodi')) browser = 'Kodi';
    else if (str.includes('ExoPlayer')) browser = 'ExoPlayer';

    if (str.includes('Windows')) os = 'Windows';
    else if (str.includes('Macintosh') || str.includes('Mac OS')) os = 'macOS';
    else if (str.includes('Android')) os = 'Android';
    else if (str.includes('iPhone') || str.includes('iPad')) os = 'iOS';
    else if (str.includes('Linux')) os = 'Linux';

    return {
        browserName: browser,
        deviceLabel: `${browser} on ${os}`
    };
}

/**
 * Get friendly page label based on request path, active tab, or page title
 */
export function getFriendlyPageLabel(p: string, activeTab?: string, pageTitle?: string): string {
    const cleanP = (p || '/').split('?')[0].toLowerCase();
    const tabSuffix = activeTab && activeTab.trim() ? ` · ${activeTab.trim()}` : '';

    if (!cleanP || cleanP === '/' || cleanP === '/hero.html' || cleanP === '/hero') return `Hero Aetheris Stage${tabSuffix}`;
    if (cleanP.includes('index.php') || cleanP === '/index.html') return `IPTV Portal (index.php)${tabSuffix}`;
    if (cleanP.includes('iptvplay.php')) return `Stalker IPTV Player${tabSuffix}`;
    if (cleanP.includes('play_consumet.php')) return `Consumet Video Player${tabSuffix}`;
    if (cleanP.includes('play_bingr.php')) return `Bingr Stream Player${tabSuffix}`;
    if (cleanP.includes('consumet')) return `Consumet Cinema${tabSuffix}`;
    if (cleanP.includes('sports')) return `Live Sports Hub${tabSuffix}`;
    if (cleanP.includes('movies') || cleanP.includes('/movie/')) return `Movies Hub${tabSuffix}`;
    if (cleanP.includes('/tv') || cleanP.includes('livetv')) return `Live TV & Series${tabSuffix}`;
    if (cleanP.includes('anime')) return `Anime Hub${tabSuffix}`;
    if (cleanP.includes('music')) return `Quantum Audio Lounge${tabSuffix}`;
    if (cleanP.includes('youtube') || cleanP.includes('youtub')) return `YouTube Theater${tabSuffix}`;
    if (cleanP.includes('comics')) return `Comics & Manga${tabSuffix}`;
    if (cleanP.includes('subway')) return `Subway Arcade${tabSuffix}`;
    if (cleanP.includes('torrent')) return `Torrent Cinema${tabSuffix}`;
    if (cleanP.includes('search')) return `Global Search${tabSuffix}`;
    if (cleanP.includes('live.php') || cleanP.includes('play_stream')) return `Live Channel Stream${tabSuffix}`;
    if (cleanP.includes('hari') || cleanP.includes('admin')) return 'Citadel Admin';
    if (pageTitle && pageTitle.trim()) return `${pageTitle.trim().slice(0, 32)}${tabSuffix}`;
    return (p.length > 28 ? p.slice(0, 28) + '...' : p) + tabSuffix;
}

/**
 * Load Unlocked Sessions from disk
 */
export function loadUnlockedSessions(): void {
    try {
        if (fs.existsSync(UNLOCKED_META_FILE)) {
            const raw = fs.readFileSync(UNLOCKED_META_FILE, 'utf8');
            const data = JSON.parse(raw);
            const now = Date.now();
            unlockedSessionsMap.clear();
            if (Array.isArray(data)) {
                for (const item of data) {
                    if (item && item.ip && item.expiresAt > now) {
                        const key = item.deviceId ? `${item.ip}_${item.deviceId}` : item.ip;
                        unlockedSessionsMap.set(key, item);
                    }
                }
            }
        }
        // Also cross-reference unlocked_ips.json to ensure every unlocked IP is present
        if (fs.existsSync(UNLOCKED_IPS_FILE)) {
            const raw = fs.readFileSync(UNLOCKED_IPS_FILE, 'utf8');
            const ips = JSON.parse(raw);
            const now = Date.now();
            if (typeof ips === 'object' && ips !== null) {
                for (const [ip, expiry] of Object.entries(ips)) {
                    if (typeof expiry === 'number' && expiry > now) {
                        const exists = Array.from(unlockedSessionsMap.values()).some(s => s.ip === ip);
                        if (!exists) {
                            unlockedSessionsMap.set(ip, {
                                ip,
                                deviceId: '',
                                deviceLabel: 'Whitelisted IP Client',
                                browserName: 'Web Browser',
                                userAgent: 'Whitelisted Session',
                                authMethod: 'Site Passcode',
                                enteredAt: now - 60000,
                                expiresAt: expiry,
                                currentPage: '/'
                            });
                        }
                    }
                }
            }
        }
    } catch (e) {
        console.error('[LiveMonitor] Failed to load unlocked sessions from disk:', e);
    }
}

/**
 * Helper to parse cookie header
 */
export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
    const cookies: Record<string, string> = {};
    if (!cookieHeader) return cookies;
    cookieHeader.split(';').forEach(cookie => {
        const parts = cookie.split('=');
        if (parts.length >= 2) {
            try {
                cookies[parts[0].trim()] = decodeURIComponent(parts.slice(1).join('=').trim());
            } catch (e: any) {
                cookies[parts[0].trim()] = parts.slice(1).join('=').trim();
            }
        }
    });
    return cookies;
}

/**
 * Persist Unlocked Sessions to disk
 */
export function persistUnlockedSessions(): void {
    try {
        const now = Date.now();
        const validSessions = Array.from(unlockedSessionsMap.values()).filter(s => s.expiresAt > now);
        fs.writeFileSync(UNLOCKED_META_FILE, JSON.stringify(validSessions, null, 2), 'utf8');

        // Also sync unlocked_ips.json
        const ipMap: Record<string, number> = {};
        for (const s of validSessions) {
            if (s.ip) {
                ipMap[s.ip] = Math.max(ipMap[s.ip] || 0, s.expiresAt);
            }
        }
        fs.writeFileSync(UNLOCKED_IPS_FILE, JSON.stringify(ipMap, null, 2), 'utf8');
    } catch (e) {
        console.error('[LiveMonitor] Failed to persist unlocked sessions:', e);
    }
}

// Initial load on startup
loadUnlockedSessions();

/**
 * Record or update real-time visitor activity from an incoming HTTP request
 */
export function recordVisitorFromRequest(req: Request): void {
    try {
        const p = req.path || '';
        // Skip purely static assets, fonts, and admin dashboard traffic so user monitor stays clean
        if (
            /\.(js|css|png|jpg|jpeg|svg|ico|gif|woff|woff2|ttf|map|webp|webmanifest)$/i.test(p) ||
            p.startsWith('/hari') ||
            p.startsWith('/api/admin') ||
            p === '/favicon.ico' ||
            p === '/sw.js'
        ) {
            return;
        }

        const ip = cleanIp(
            req.headers['x-forwarded-for'] ||
            req.headers['cf-connecting-ip'] ||
            req.headers['x-real-ip'] ||
            req.ip ||
            req.socket?.remoteAddress
        );

        const ua = (req.headers['user-agent'] as string) || '';
        const { browserName, deviceLabel: parsedDeviceLabel } = parseUserAgent(ua);
        const rawCookies = parseCookieHeader(req.headers.cookie);

        // Check hardware deviceId from headers, query, or cookies
        const deviceId = String(
            req.headers['x-device-id'] ||
            req.query?.deviceId ||
            rawCookies.site_bound_device_id ||
            rawCookies.deviceId ||
            (req as any).cookies?.deviceId ||
            ''
        ).trim();

        const queryDeviceLabel = typeof req.query?.deviceLabel === 'string' ? req.query.deviceLabel.trim() : '';
        const deviceLabel = queryDeviceLabel || parsedDeviceLabel;

        const now = Date.now();
        const isPublicStatusTelemetry = p === '/api/system/public-status';
        const isStreamRequest =
            p.includes('/live.php') ||
            p.includes('/iptvplay.php') ||
            p.includes('/api/play_stream') ||
            p.includes('/stream_proxy.php') ||
            p.includes('/play_consumet.php') ||
            p.includes('/play_bingr.php') ||
            p.startsWith('/api/stalker/play') ||
            p.startsWith('/api/stalker/stream') ||
            p.startsWith('/api/mdtv/manifest');
        const isBackgroundApi = p.startsWith('/api/') && !isPublicStatusTelemetry && !isStreamRequest;

        // Extract rich telemetry from watchdog /api/system/public-status pings or direct navigation
        let reportedPage = '';
        let reportedTab = '';
        let reportedTitle = '';
        let reportedStream = '';
        let reportedStreamUrl = '';
        let reportedStreaming = false;

        if (isPublicStatusTelemetry) {
            reportedPage = typeof req.query?.page === 'string' ? req.query.page.trim() : '';
            reportedTab = typeof req.query?.tab === 'string' ? req.query.tab.trim() : '';
            reportedTitle = typeof req.query?.title === 'string' ? req.query.title.trim() : '';
            reportedStream = typeof req.query?.stream === 'string' ? req.query.stream.trim() : '';
            reportedStreamUrl = typeof req.query?.streamUrl === 'string' ? req.query.streamUrl.trim() : '';
            reportedStreaming = !!(reportedStream || reportedStreamUrl);
        } else if (isStreamRequest) {
            reportedPage = p;
            reportedStreaming = true;
            const streamTitle = String(
                req.query?.title ||
                req.query?.name ||
                req.query?.channel ||
                req.query?.id ||
                req.params?.id ||
                (p.includes('/iptvplay.php') ? 'Fusion TV Stalker Stream' : 'Live Channel Stream')
            ).trim();
            reportedStream = streamTitle;
            reportedStreamUrl = req.originalUrl || req.url;
        } else if (!isBackgroundApi) {
            reportedPage = p;
        }

        // Auto-detect and register unlocked sessions from site_unlock_token cookie or header
        const unlockToken = rawCookies.site_unlock_token ||
                            (req.headers['x-site-unlock-token'] as string) ||
                            (req.query?.unlock_token as string);

        if (unlockToken) {
            try {
                const decoded = jwt.verify(unlockToken, JWT_SECRET) as any;
                if (decoded && decoded.unlocked === true && decoded.exp * 1000 > now) {
                    const devId = decoded.deviceId || deviceId;
                    const sessionKey = devId ? `${ip}_${devId}` : ip;
                    const pageForSession = reportedPage || '/';
                    const labelForSession = getFriendlyPageLabel(pageForSession, reportedTab, reportedTitle);
                    if (!unlockedSessionsMap.has(sessionKey)) {
                        unlockedSessionsMap.set(sessionKey, {
                            ip,
                            deviceId: devId,
                            deviceLabel: decoded.deviceLabel || deviceLabel,
                            browserName,
                            userAgent: ua,
                            authMethod: 'Site Passcode',
                            enteredAt: decoded.timestamp || (now - 60000),
                            expiresAt: decoded.exp * 1000,
                            currentPage: pageForSession,
                            pageLabel: labelForSession,
                            activeTab: reportedTab || undefined,
                            playingStream: reportedStream || undefined,
                            playingUrl: reportedStreamUrl || undefined,
                            isStreaming: reportedStreaming,
                            lastSeenAt: now
                        });
                        persistUnlockedSessions();
                    } else {
                        const existingSession = unlockedSessionsMap.get(sessionKey)!;
                        if (reportedPage) {
                            existingSession.currentPage = reportedPage;
                            existingSession.pageLabel = labelForSession;
                        }
                        if (reportedTab) existingSession.activeTab = reportedTab;
                        if (reportedStreaming) {
                            existingSession.isStreaming = true;
                            existingSession.playingStream = reportedStream;
                            existingSession.playingUrl = reportedStreamUrl;
                        } else if (isPublicStatusTelemetry) {
                            existingSession.isStreaming = false;
                            existingSession.playingStream = '';
                            existingSession.playingUrl = '';
                        }
                        if (queryDeviceLabel) existingSession.deviceLabel = queryDeviceLabel;
                        existingSession.lastSeenAt = now;
                    }
                }
            } catch (_) {}
        }

        const visitorKey = deviceId ? `${ip}_${deviceId}` : ip;
        const existing = activeVisitorsMap.get(visitorKey) || Array.from(activeVisitorsMap.values()).find(v => v.ip === ip && (!deviceId || !v.deviceId));

        if (existing) {
            existing.lastSeenAt = now;
            if (deviceId && !existing.deviceId) existing.deviceId = deviceId;
            if (queryDeviceLabel) existing.deviceLabel = queryDeviceLabel;
            if (ua) existing.userAgent = ua;

            if (reportedPage) {
                existing.currentPage = reportedPage;
                existing.pageLabel = getFriendlyPageLabel(reportedPage, reportedTab || existing.activeTab, reportedTitle || existing.pageTitle);
            }
            if (reportedTab) {
                existing.activeTab = reportedTab;
                existing.pageLabel = getFriendlyPageLabel(existing.currentPage, reportedTab, reportedTitle || existing.pageTitle);
            }
            if (reportedTitle) existing.pageTitle = reportedTitle;

            if (reportedStreaming) {
                existing.isStreaming = true;
                existing.playingStream = reportedStream;
                existing.playingUrl = reportedStreamUrl;
            } else if (isPublicStatusTelemetry) {
                existing.isStreaming = false;
                existing.playingStream = '';
                existing.playingUrl = '';
            }
        } else if (!isBackgroundApi) {
            const initPage = reportedPage || '/';
            activeVisitorsMap.set(visitorKey, {
                ip,
                deviceId,
                deviceLabel,
                browserName,
                userAgent: ua,
                currentPage: initPage,
                pageLabel: getFriendlyPageLabel(initPage, reportedTab, reportedTitle),
                activeTab: reportedTab || undefined,
                pageTitle: reportedTitle || undefined,
                isStreaming: reportedStreaming,
                playingStream: reportedStream,
                playingUrl: reportedStreamUrl,
                firstSeenAt: now,
                lastSeenAt: now
            });
        }

        // Keep matching unlocked password sessions synced with live page, tab, and active stream
        for (const s of unlockedSessionsMap.values()) {
            if (s.ip === ip || (deviceId && s.deviceId === deviceId)) {
                s.lastSeenAt = now;
                if (queryDeviceLabel) s.deviceLabel = queryDeviceLabel;
                if (reportedPage) {
                    s.currentPage = reportedPage;
                    s.pageLabel = getFriendlyPageLabel(reportedPage, reportedTab || s.activeTab, reportedTitle);
                }
                if (reportedTab) {
                    s.activeTab = reportedTab;
                    s.pageLabel = getFriendlyPageLabel(s.currentPage || '/', reportedTab, reportedTitle);
                }
                if (reportedStreaming) {
                    s.isStreaming = true;
                    s.playingStream = reportedStream;
                    s.playingUrl = reportedStreamUrl;
                } else if (isPublicStatusTelemetry) {
                    s.isStreaming = false;
                    s.playingStream = '';
                    s.playingUrl = '';
                }
            }
        }
    } catch (e) {}
}

/**
 * Register a successful password/PIN unlock
 */
export function recordPasswordUnlock(params: {
    ip: string;
    deviceId?: string;
    deviceLabel?: string;
    userAgent?: string;
    authMethod?: string;
    currentPage?: string;
    durationMs: number;
}): UnlockedPasswordSession {
    const ip = cleanIp(params.ip);
    const deviceId = params.deviceId ? String(params.deviceId).trim() : '';
    const ua = params.userAgent || '';
    const parsed = parseUserAgent(ua);
    const now = Date.now();
    const expiresAt = now + params.durationMs;
    const currentPage = params.currentPage && params.currentPage.trim() ? params.currentPage.trim() : '/';
    const pageLabel = getFriendlyPageLabel(currentPage);

    const session: UnlockedPasswordSession = {
        ip,
        deviceId,
        deviceLabel: params.deviceLabel || parsed.deviceLabel,
        browserName: parsed.browserName,
        userAgent: ua,
        authMethod: params.authMethod || 'Master PIN',
        enteredAt: now,
        expiresAt,
        currentPage,
        pageLabel,
        isStreaming: false,
        playingStream: '',
        playingUrl: '',
        lastSeenAt: now
    };

    const key = deviceId ? `${ip}_${deviceId}` : ip;
    unlockedSessionsMap.set(key, session);
    persistUnlockedSessions();

    // Immediately reflect in activeVisitorsMap so Live Monitor shows the unlocked user right away
    const existingVisitor = activeVisitorsMap.get(key);
    if (existingVisitor) {
        existingVisitor.lastSeenAt = now;
        existingVisitor.deviceLabel = session.deviceLabel;
        if (currentPage && currentPage !== '/') {
            existingVisitor.currentPage = currentPage;
            existingVisitor.pageLabel = pageLabel;
        }
    } else {
        activeVisitorsMap.set(key, {
            ip,
            deviceId,
            deviceLabel: session.deviceLabel,
            browserName: parsed.browserName,
            userAgent: ua,
            currentPage,
            pageLabel,
            isStreaming: false,
            playingStream: '',
            playingUrl: '',
            firstSeenAt: now,
            lastSeenAt: now
        });
    }

    return session;
}

/**
 * Revoke password session for IP or device
 */
export function revokePasswordSession(ip?: string, deviceId?: string): boolean {
    let changed = false;
    const targetIp = ip ? cleanIp(ip) : '';

    for (const [key, s] of Array.from(unlockedSessionsMap.entries())) {
        if ((targetIp && s.ip === targetIp) || (deviceId && s.deviceId === deviceId)) {
            unlockedSessionsMap.delete(key);
            changed = true;
        }
    }

    if (deviceId) {
        revokeDevice(deviceId);
    }

    if (changed) {
        persistUnlockedSessions();
    }
    return changed;
}

/**
 * Extend password expiry hours for IP or device
 */
export function extendPasswordSession(params: {
    ip?: string;
    deviceId?: string;
    hours: number;
    mode: 'add' | 'set';
}): { success: boolean; newExpiresAt?: number; remainingHours?: number } {
    const now = Date.now();
    const targetIp = params.ip ? cleanIp(params.ip) : '';
    let foundSession: UnlockedPasswordSession | null = null;

    for (const s of unlockedSessionsMap.values()) {
        if ((targetIp && s.ip === targetIp) || (params.deviceId && s.deviceId === params.deviceId)) {
            foundSession = s;
            break;
        }
    }

    if (!foundSession && targetIp) {
        // Create session on the fly if not exists
        foundSession = {
            ip: targetIp,
            deviceId: params.deviceId || '',
            deviceLabel: 'Authorized Device',
            browserName: 'Web Browser',
            userAgent: '',
            authMethod: 'Admin Override',
            enteredAt: now,
            expiresAt: now + (params.hours * 3600000),
            currentPage: '/',
            lastSeenAt: now
        };
        const key = params.deviceId ? `${targetIp}_${params.deviceId}` : targetIp;
        unlockedSessionsMap.set(key, foundSession);
    }

    if (!foundSession) {
        return { success: false };
    }

    const durationMs = params.hours * 3600000;
    if (params.mode === 'add') {
        const base = Math.max(now, foundSession.expiresAt);
        foundSession.expiresAt = base + durationMs;
    } else {
        foundSession.expiresAt = now + durationMs;
    }

    persistUnlockedSessions();

    const remainingHours = Math.max(0, Math.round(((foundSession.expiresAt - now) / 3600000) * 10) / 10);
    return {
        success: true,
        newExpiresAt: foundSession.expiresAt,
        remainingHours
    };
}

/**
 * Clear all password sessions
 */
export function clearAllPasswordSessions(): void {
    unlockedSessionsMap.clear();
    persistUnlockedSessions();
}

/**
 * Kick user instantly (drop active streams & remove from visitor map)
 */
export function kickUser(ip: string, deviceId?: string): boolean {
    const targetIp = cleanIp(ip);
    let kicked = false;

    // 1. Remove from active visitors
    for (const [key, v] of Array.from(activeVisitorsMap.entries())) {
        if (v.ip === targetIp || (deviceId && v.deviceId === deviceId)) {
            activeVisitorsMap.delete(key);
            kicked = true;
        }
    }

    // 2. End stream session in logger service
    try {
        endUserStreamSession(targetIp);
    } catch (e) {}

    // 3. Revoke password unlock
    revokePasswordSession(targetIp, deviceId);

    return kicked;
}

/**
 * Get comprehensive Live Monitor overview payload
 */
export function getLiveMonitorOverview(blacklist: string[] = []): any {
    const now = Date.now();

    // 1. Sweep inactive visitors (>120 seconds without request)
    for (const [key, v] of Array.from(activeVisitorsMap.entries())) {
        if (now - v.lastSeenAt > 120000) {
            activeVisitorsMap.delete(key);
        }
    }

    // 2. Sweep expired password sessions
    let sessionsChanged = false;
    for (const [key, s] of Array.from(unlockedSessionsMap.entries())) {
        if (s.expiresAt <= now) {
            unlockedSessionsMap.delete(key);
            sessionsChanged = true;
        }
    }
    if (sessionsChanged) {
        persistUnlockedSessions();
    }

    // 3. Correlate active streams from loggerService
    const detailedStreams = getAllDetailedSessions();
    const streamMapByIp = new Map<string, any>();
    for (const ds of detailedStreams) {
        streamMapByIp.set(ds.ip, ds);
    }

    // 4. Build visitors list
    const visitors = Array.from(activeVisitorsMap.values()).map(v => {
        const streamInfo = streamMapByIp.get(v.ip);
        const isStreaming = v.isStreaming || !!streamInfo;
        const playingStream = streamInfo?.streamTitle || v.playingStream || (isStreaming ? 'Active Stream' : '');
        const playingUrl = streamInfo?.streamId ? `/api/play_stream/${streamInfo.streamId}` : v.playingUrl || '';

        // Check if unlocked
        const session = Array.from(unlockedSessionsMap.values()).find(s => s.ip === v.ip || (v.deviceId && s.deviceId === v.deviceId));
        const isUnlocked = !!session && session.expiresAt > now;
        let passwordRemainingFormatted = 'Public';
        if (isUnlocked && session) {
            const remSec = Math.max(0, Math.round((session.expiresAt - now) / 1000));
            passwordRemainingFormatted = formatDuration(remSec);
        }

        const onlineSec = Math.max(1, Math.round((now - v.firstSeenAt) / 1000));
        const secondsAgo = Math.max(0, Math.round((now - v.lastSeenAt) / 1000));

        return {
            ip: v.ip,
            deviceId: v.deviceId,
            deviceLabel: v.deviceLabel,
            browserName: v.browserName,
            pageLabel: v.pageLabel || getFriendlyPageLabel(v.currentPage, v.activeTab, v.pageTitle),
            currentPage: v.currentPage,
            activeTab: v.activeTab || '',
            isStreaming,
            playingStream,
            playingUrl,
            onlineDurationFormatted: formatDuration(onlineSec),
            secondsAgo,
            isUnlocked,
            passwordRemainingFormatted
        };
    }).sort((a, b) => a.secondsAgo - b.secondsAgo);

    // 5. Build password sessions list (enriched with live activity & currently playing stream)
    const activeVisitorsList = Array.from(activeVisitorsMap.values());
    const passwordSessions = Array.from(unlockedSessionsMap.values()).map(s => {
        const liveVisitor = activeVisitorsList.find(v =>
            (s.deviceId && v.deviceId && v.deviceId === s.deviceId) || v.ip === s.ip
        );
        const streamInfo = streamMapByIp.get(s.ip);
        const isOnlineNow = !!liveVisitor || !!streamInfo;
        const totalDuration = Math.max(1000, s.expiresAt - s.enteredAt);
        const remainingMs = Math.max(0, s.expiresAt - now);
        const remainingSec = Math.round(remainingMs / 1000);
        const remainingHours = Math.max(0, Math.round((remainingMs / 3600000) * 10) / 10);
        const percentRemaining = Math.round(Math.min(100, Math.max(0, (remainingMs / totalDuration) * 100)));

        const currentPage = liveVisitor?.currentPage || s.currentPage || '/';
        const activeTab = liveVisitor?.activeTab || s.activeTab || '';
        const pageLabel = liveVisitor?.pageLabel || s.pageLabel || getFriendlyPageLabel(currentPage, activeTab);
        const isStreaming = !!(liveVisitor?.isStreaming || s.isStreaming || streamInfo);
        const playingStream = streamInfo?.streamTitle || liveVisitor?.playingStream || s.playingStream || '';
        const playingUrl = (streamInfo?.streamId ? `/api/play_stream/${streamInfo.streamId}` : '') || liveVisitor?.playingUrl || s.playingUrl || '';

        return {
            ip: s.ip,
            deviceId: s.deviceId,
            isOnlineNow,
            authMethod: s.authMethod || 'Master PIN',
            deviceLabel: liveVisitor?.deviceLabel || s.deviceLabel,
            currentPage,
            pageLabel,
            activeTab,
            isStreaming,
            playingStream,
            playingUrl,
            browserName: liveVisitor?.browserName || s.browserName,
            userAgent: s.userAgent,
            enteredAt: s.enteredAt,
            expiresAt: s.expiresAt,
            lastSeenAt: liveVisitor?.lastSeenAt || s.lastSeenAt || s.enteredAt,
            remainingFormatted: formatDuration(remainingSec),
            remainingHours,
            percentRemaining
        };
    }).sort((a, b) => Number(b.isOnlineNow) - Number(a.isOnlineNow) || b.expiresAt - a.expiresAt);

    // 6. Gather bound devices
    const boundDevices = getAllBoundDevices();

    // 7. Calculate summary metrics
    const onlineUsersCount = visitors.length;
    const activeStreamsCount = detailedStreams.length || visitors.filter(v => v.isStreaming).length;
    const passwordSessionsCount = passwordSessions.length;
    const boundDevicesCount = boundDevices.filter(d => d.status === 'authorized').length;
    const blacklistedCount = blacklist.length;

    return {
        status: 'success',
        summary: {
            onlineUsersCount,
            activeStreamsCount,
            passwordSessionsCount,
            boundDevicesCount,
            blacklistedCount
        },
        visitors,
        passwordSessions,
        boundDevices,
        blacklist
    };
}
