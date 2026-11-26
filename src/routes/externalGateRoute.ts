import express, { Router, Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { 
    getAllBoundDevices, 
    bindDevice, 
    revokeDevice, 
    authorizeDevice,
    deleteDevice,
    isDeviceAuthorized, 
    touchDevice,
    BoundDevice 
} from '../services/deviceBindingService';
import { ensureFourHourPinRotation, getActivePin, getPinMetadata } from '../services/pinRotationService';
import { logServerEvent } from '../services/loggerService';
import { consumeNonceAtomically } from '../services/firestoreSyncService';
import { JWT_SECRET, getClientIp } from '../middleware/auth';

const router = Router();

// Route-specific raw buffer body parser (max 64KB, catches ALL content-types before global parsers)
router.use(express.raw({ type: () => true, limit: '64kb', inflate: false }));

// =========================================================================
// 1. CRYPTOGRAPHIC KEYS & ASYMMETRIC VERIFICATION SETUP
// =========================================================================

export const DEFAULT_KEY_ID = 'ed25519-2026-v1';
export const DEFAULT_DESTINATION = 'ellamoonu.ai.studio';

function parseKey(keyStr?: string): string {
    if (!keyStr) return '';
    return keyStr.trim().replace(/\\n/g, '\n');
}

const rawPubKey = parseKey(process.env.GATE_PUBLIC_KEY);
if (!rawPubKey || !rawPubKey.includes('PUBLIC KEY')) {
    throw new Error('FATAL: GATE_PUBLIC_KEY environment variable is missing. Set a valid Ed25519 public key in PEM format.');
}
export const GATE_PUBLIC_KEY = rawPubKey;

const EXPECTED_KEY_ID = (process.env.GATE_KEY_ID || DEFAULT_KEY_ID).trim();
const EXPECTED_DESTINATION = (process.env.GATE_DESTINATION || DEFAULT_DESTINATION).trim();

// =========================================================================
// 2. ROUTE-SCOPED RATE LIMITER & SAFE NONCE REPLAY SHIELD
// =========================================================================

// Route-scoped rate limiter (prevents resource exhaustion without blanket IP banning across proxies)
const gateRateLimits = new Map<string, { count: number; resetAt: number }>();
function checkGateRateLimit(ip: string): boolean {
    const now = Date.now();
    const rec = gateRateLimits.get(ip) || { count: 0, resetAt: now + 60000 };
    if (now > rec.resetAt) {
        rec.count = 0;
        rec.resetAt = now + 60000;
    }
    rec.count += 1;
    gateRateLimits.set(ip, rec);
    return rec.count <= 60; // Max 60 requests/minute per client IP
}

// Memory-leak prevention: prune stale rate limit entries every 60 seconds
setInterval(() => {
    const now = Date.now();
    for (const [ip, rec] of gateRateLimits.entries()) {
        if (now > rec.resetAt) gateRateLimits.delete(ip);
    }
}, 60000).unref();

// Anti-Replay Nonce Cache (RAM store with automatic pruning every 5 seconds)
const recentNonces = new Map<string, number>();
setInterval(() => {
    const now = Date.now();
    for (const [nonce, expiresAt] of recentNonces.entries()) {
        if (expiresAt <= now) recentNonces.delete(nonce);
    }
}, 5000).unref();

// =========================================================================
// 3. HARDENED ASYMMETRIC VERIFICATION MIDDLEWARE (Pure Ed25519)
// =========================================================================

async function verifyGateBridgeSignature(req: Request, res: Response, next: Function) {
    const clientIp = getClientIp(req);

    // 1. Route-scoped rate limiter check
    if (!checkGateRateLimit(clientIp)) {
        return res.status(429).json({
            status: 'error',
            message: 'Too many bridge requests. Rate limit exceeded (60 req/min).'
        });
    }

    const keyId = (req.headers['x-gate-key-id'] as string) ?? '';
    const destination = (req.headers['x-gate-destination'] as string) ?? '';
    const tsStr = (req.headers['x-gate-timestamp'] as string) ?? '';
    const nonce = (req.headers['x-gate-nonce'] as string) ?? '';
    const sig = (req.headers['x-gate-signature'] as string) ?? '';

    const deny = (msg: string) => {
        logServerEvent('SECURITY', `[EXTERNAL GATE] Denied request from ${clientIp}: ${msg}`, {
            ip: clientIp,
            path: req.originalUrl
        });
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    };

    // 2. Strict format validation
    if (!/^[a-zA-Z0-9_\-\.]{3,32}$/.test(keyId) || keyId !== EXPECTED_KEY_ID) {
        return deny(`Invalid or mismatched x-gate-key-id (expected: ${EXPECTED_KEY_ID})`);
    }
    if (!destination || destination !== EXPECTED_DESTINATION) {
        return deny(`Invalid or mismatched x-gate-destination (expected: ${EXPECTED_DESTINATION})`);
    }
    if (!/^\d{10}$/.test(tsStr)) {
        return deny('Invalid or missing x-gate-timestamp (must be 10-digit Unix timestamp in seconds)');
    }
    if (!/^[a-f0-9]{32}$/i.test(nonce)) {
        return deny('Invalid or missing x-gate-nonce (must be 32-character hex)');
    }
    if (!/^[a-f0-9]{128}$/i.test(sig)) {
        return deny('Invalid or missing x-gate-signature (must be 128-hex Ed25519 signature)');
    }

    // 3. Timestamp freshness check (strict ±10 seconds window, rejects past and far-future times)
    const nowSec = Math.floor(Date.now() / 1000);
    const reqTs = Number(tsStr);
    if (Math.abs(nowSec - reqTs) > 10) {
        return deny(`Request timestamp expired or skewed (${Math.abs(nowSec - reqTs)}s offset > 10s limit)`);
    }

    // 4. Construct canonical data: [keyId, destination, ts, nonce, method, pathWithQuery, bodyHash].join('\n')
    // targetPath strictly built from req.originalUrl (never from headers or body)
    const targetPath = req.originalUrl;
    const rawBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const bodyHash = crypto.createHash('sha256').update(rawBuffer).digest('hex');
    const dataToVerify = [keyId, destination, tsStr, nonce, req.method.toUpperCase(), targetPath, bodyHash].join('\n');

    // 5. Cryptographic Ed25519 signature check BEFORE nonce insertion to prevent cache exhaustion DoS
    let isValid = false;
    try {
        isValid = crypto.verify(
            null,
            Buffer.from(dataToVerify, 'utf8'),
            GATE_PUBLIC_KEY,
            Buffer.from(sig, 'hex')
        );
    } catch (e: any) {
        isValid = false;
    }

    if (!isValid) {
        return deny('Cryptographic Ed25519 signature verification failed. Message was tampered with or key is unauthorized.');
    }

    // 6. Anti-replay nonce check: MUST happen AFTER signature is cryptographically valid
    const expiresAtMs = (reqTs + 15) * 1000;
    
    // SYNCHRONOUS RESERVATION: Lock immediately in RAM to prevent concurrent in-flight race conditions
    if (recentNonces.has(nonce)) {
        return deny('Nonce already consumed (replay attack detected)');
    }
    recentNonces.set(nonce, expiresAtMs);

    // Check shared persistence across instances / restarts via Firestore transaction (fail-closed)
    try {
        const atomicSuccess = await consumeNonceAtomically(nonce, expiresAtMs);
        if (!atomicSuccess) {
            return deny('Nonce already consumed on another instance (cross-instance replay detected)');
        }
    } catch (err: any) {
        logServerEvent('SECURITY', `[EXTERNAL GATE] Shared nonce store error: ${err?.message || err}`, {
            ip: clientIp,
            path: req.originalUrl
        });
        return res.status(503).json({ status: 'error', message: 'Temporarily unavailable' });
    }

    // Parse JSON body ONLY after authentication has succeeded
    try {
        req.body = rawBuffer.length ? JSON.parse(rawBuffer.toString('utf8')) : {};
    } catch {
        return res.status(400).json({ status: 'error', message: 'Invalid JSON' });
    }

    next();
}

// Apply cryptographic shield to all /api/gate endpoints
router.use(verifyGateBridgeSignature);

// =========================================================================
// 3. INPUT VALIDATION & SANITIZATION HELPERS
// =========================================================================

function sanitizeString(input: any, maxLen = 128): string {
    if (!input || typeof input !== 'string') return '';
    return input.trim().replace(/[<>\"'`]/g, '').slice(0, maxLen);
}

function isValidDeviceId(id: string): boolean {
    return /^[a-zA-Z0-9_\-\.]{6,64}$/.test(id);
}

function isValidFingerprint(fp: string): boolean {
    return /^[a-zA-Z0-9_\-\.]{12,128}$/.test(fp);
}

// =========================================================================
// 4. SECURE BRIDGE ENDPOINTS
// =========================================================================

/**
 * GET /api/gate/status
 * Returns current lock status, active PIN, bound device count, and system telemetry
 */
router.get('/status', async (req: Request, res: Response) => {
    try {
        const meta = getPinMetadata();
        const devices = getAllBoundDevices();
        const activeDevices = devices.filter(d => d.status === 'authorized');

        return res.json({
            status: 'success',
            serverTime: Date.now(),
            siteLocked: true,
            activePin: meta.pin,
            pinExpiresAt: meta.nextRotationAt,
            totalBoundDevices: devices.length,
            activeAuthorizedDevices: activeDevices.length
        });
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Internal status inquiry error.' });
    }
});

/**
 * GET /api/gate/devices
 * Lists all bound hardware devices (sanitized public output)
 */
router.get('/devices', (req: Request, res: Response) => {
    try {
        const devices = getAllBoundDevices();
        return res.json({
            status: 'success',
            devices
        });
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to retrieve bound devices.' });
    }
});

/**
 * POST /api/gate/bind-device
 * Binds a new hardware device enrolled via Passkey or trusted invite
 */
router.post('/bind-device', (req: Request, res: Response) => {
    try {
        const { deviceId, deviceLabel, deviceFingerprint, publicKey, userAgent } = req.body || {};

        const cleanId = sanitizeString(deviceId);
        const cleanFp = sanitizeString(deviceFingerprint);
        const cleanLabel = sanitizeString(deviceLabel, 64) || 'Trusted Biometric Device';
        const cleanUa = sanitizeString(userAgent, 256) || 'Passkey Device Client';
        const cleanPubKey = typeof publicKey === 'string' ? publicKey.trim().slice(0, 2048) : undefined;

        if (!isValidDeviceId(cleanId) || !isValidFingerprint(cleanFp)) {
            return res.status(400).json({
                status: 'error',
                message: 'Invalid device parameters: deviceId and fingerprint must be alphanumeric string identifiers.'
            });
        }

        const clientIp = getClientIp(req);

        const bound = bindDevice({
            deviceId: cleanId,
            deviceLabel: cleanLabel,
            deviceFingerprint: cleanFp,
            publicKey: cleanPubKey,
            ip: clientIp,
            userAgent: cleanUa
        });

        // Generate signed 4-hour unlock JWT token for this device
        const token = jwt.sign(
            {
                unlocked: true,
                deviceId: bound.deviceId,
                fingerprint: bound.deviceFingerprint,
                ip: clientIp,
                role: 'trusted_member',
                source: 'external_gate_passkey'
            },
            JWT_SECRET,
            { expiresIn: '4h' }
        );

        logServerEvent('AUTH', `[PASSKEY GATE] Successfully enrolled and bound device ${cleanId} (${cleanLabel}) from IP ${clientIp}`);

        return res.json({
            status: 'success',
            message: 'Device cryptographically bound and authorized.',
            device: bound,
            unlockToken: token,
            expiresIn: 14400
        });
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to bind device.' });
    }
});

/**
 * POST /api/gate/revoke-device
 * Revokes authorization for a device
 */
router.post('/revoke-device', (req: Request, res: Response) => {
    try {
        const cleanId = sanitizeString(req.body?.deviceId);
        if (!isValidDeviceId(cleanId)) {
            return res.status(400).json({ status: 'error', message: 'Invalid deviceId.' });
        }

        const success = revokeDevice(cleanId);
        if (success) {
            logServerEvent('SECURITY', `[PASSKEY GATE] Revoked access for device ${cleanId}`);
            return res.json({ status: 'success', message: `Device ${cleanId} successfully revoked.` });
        } else {
            return res.status(404).json({ status: 'error', message: `Device ${cleanId} not found.` });
        }
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to revoke device.' });
    }
});

/**
 * POST /api/gate/authorize-device
 * Re-authorizes a previously revoked device
 */
router.post('/authorize-device', (req: Request, res: Response) => {
    try {
        const cleanId = sanitizeString(req.body?.deviceId);
        if (!isValidDeviceId(cleanId)) {
            return res.status(400).json({ status: 'error', message: 'Invalid deviceId.' });
        }

        const success = authorizeDevice(cleanId);
        if (success) {
            logServerEvent('SECURITY', `[PASSKEY GATE] Re-authorized device ${cleanId}`);
            return res.json({ status: 'success', message: `Device ${cleanId} successfully re-authorized.` });
        } else {
            return res.status(404).json({ status: 'error', message: `Device ${cleanId} not found.` });
        }
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to authorize device.' });
    }
});

/**
 * POST /api/gate/delete-device
 * Permanently removes a device from the register
 */
router.post('/delete-device', (req: Request, res: Response) => {
    try {
        const cleanId = sanitizeString(req.body?.deviceId);
        if (!isValidDeviceId(cleanId)) {
            return res.status(400).json({ status: 'error', message: 'Invalid deviceId.' });
        }

        const success = deleteDevice(cleanId);
        if (success) {
            logServerEvent('SECURITY', `[PASSKEY GATE] Permanently deleted device ${cleanId}`);
            return res.json({ status: 'success', message: `Device ${cleanId} permanently removed.` });
        } else {
            return res.status(404).json({ status: 'error', message: `Device ${cleanId} not found.` });
        }
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to delete device.' });
    }
});

/**
 * POST /api/gate/create-unlock-token
 * Authenticates an existing authorized device and returns a signed 4-hour unlock token
 */
router.post('/create-unlock-token', (req: Request, res: Response) => {
    try {
        const cleanId = sanitizeString(req.body?.deviceId);
        const cleanFp = sanitizeString(req.body?.deviceFingerprint);

        if (!isValidDeviceId(cleanId)) {
            return res.status(400).json({ status: 'error', message: 'Invalid deviceId.' });
        }

        const clientIp = getClientIp(req);
        const isAuth = isDeviceAuthorized(cleanId, cleanFp);

        if (!isAuth) {
            return res.status(403).json({ status: 'error', message: 'Device not authorized or has been revoked.' });
        }

        touchDevice(cleanId, clientIp);

        const token = jwt.sign(
            {
                unlocked: true,
                deviceId: cleanId,
                fingerprint: cleanFp,
                ip: clientIp,
                role: 'trusted_member',
                source: 'external_gate_passkey'
            },
            JWT_SECRET,
            { expiresIn: '4h' }
        );

        return res.json({
            status: 'success',
            unlockToken: token,
            expiresIn: 14400,
            ip: clientIp
        });
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to generate session unlock token.' });
    }
});

/**
 * POST /api/gate/rotate-pin
 * Force-rotates the 4-hour PIN immediately
 */
router.post('/rotate-pin', async (req: Request, res: Response) => {
    try {
        const result = await ensureFourHourPinRotation(true);
        logServerEvent('SECURITY', `[PASSKEY GATE] Force rotated 4-hour PIN via external gatekeeper command -> ${result.pin}`);
        return res.json({
            status: 'success',
            message: 'PIN rotated successfully.',
            newPin: result.pin,
            activePin: result.pin,
            nextRotationAt: result.nextRotationAt
        });
    } catch (err: any) {
        return res.status(500).json({ status: 'error', message: 'Failed to rotate PIN.' });
    }
});

export default router;
