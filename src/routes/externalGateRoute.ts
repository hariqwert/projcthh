import { Router, Request, Response } from 'express';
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

const router = Router();

// Bridge secret key from environment or fallback
const GATE_BRIDGE_SECRET = process.env.GATE_BRIDGE_SECRET || 'aetheris_gate_secret_super_secure_2026';
const JWT_SECRET = process.env.JWT_SECRET || 'aetheris_quantum_jwt_secret_2026';

// Derived secondary validation key for dual-layer authentication
const GATE_INTERNAL_KEY = crypto.createHash('sha256').update(`${GATE_BRIDGE_SECRET}:internal_gatekeeper_v1`).digest('hex');

// =========================================================================
// 1. ANTI-BRUTE-FORCE & ATTACK MITIGATION SHIELD
// =========================================================================

// Track failed authentication attempts per IP (3 strikes -> 24h ban)
const failedAttemptsByIp = new Map<string, { count: number; lockedUntil: number }>();
const BANNED_IPS = new Set<string>();

function getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
        return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress || '127.0.0.1';
}

function recordFailedAttempt(ip: string, reason: string, details?: any) {
    const now = Date.now();
    const existing = failedAttemptsByIp.get(ip) || { count: 0, lockedUntil: 0 };
    existing.count += 1;

    logServerEvent('SECURITY', `[EXTERNAL GATE SHIELD] Invalid bridge request from IP ${ip}: ${reason}`, {
        ip,
        strikes: existing.count,
        ...details
    });

    if (existing.count >= 3) {
        existing.lockedUntil = now + (24 * 60 * 60 * 1000); // 24-hour lockout
        BANNED_IPS.add(ip);
        logServerEvent('SECURITY', `[EXTERNAL GATE SHIELD] 🚨 IP ${ip} PERMANENTLY BANNED FOR 24H (Exceeded maximum allowed failed bridge attempts)`);
    }

    failedAttemptsByIp.set(ip, existing);
}

// Anti-Replay Nonce Cache with 60-second TTL
const recentNonces = new Map<string, number>();
function purgeStaleNonces() {
    const cutoff = Date.now() - 60000;
    for (const [nonce, ts] of recentNonces.entries()) {
        if (ts < cutoff) recentNonces.delete(nonce);
    }
}
setInterval(purgeStaleNonces, 30000);

// =========================================================================
// 2. CRYPTOGRAPHIC VERIFICATION MIDDLEWARE (HMAC-SHA256 + NONCE + TIMESTAMP)
// =========================================================================

function verifyGateBridgeSignature(req: Request, res: Response, next: Function) {
    const clientIp = getClientIp(req);
    const now = Date.now();

    // Check if IP is banned
    if (BANNED_IPS.has(clientIp)) {
        const attempt = failedAttemptsByIp.get(clientIp);
        if (attempt && now < attempt.lockedUntil) {
            return res.status(403).json({
                status: 'error',
                message: 'Access Denied: Your IP is locked for 24 hours due to suspicious activity.'
            });
        } else {
            BANNED_IPS.delete(clientIp);
            failedAttemptsByIp.delete(clientIp);
        }
    }

    // Layer 1: Check Required Cryptographic Headers
    const gateKey = req.headers['x-gate-key'] as string;
    const timestampStr = req.headers['x-gate-timestamp'] as string;
    const nonce = req.headers['x-gate-nonce'] as string;
    const clientSig = req.headers['x-gate-signature'] as string;

    if (!gateKey || !timestampStr || !nonce || !clientSig) {
        recordFailedAttempt(clientIp, 'Missing required cryptographic headers');
        return res.status(401).json({
            status: 'error',
            message: 'Unauthorized: Missing required cryptographic headers.'
        });
    }

    // Layer 2: Constant-Time Internal Key Verification
    const expectedKeyBuf = Buffer.from(GATE_INTERNAL_KEY, 'utf8');
    const clientKeyBuf = Buffer.from(gateKey, 'utf8');
    if (expectedKeyBuf.length !== clientKeyBuf.length || !crypto.timingSafeEqual(expectedKeyBuf, clientKeyBuf)) {
        recordFailedAttempt(clientIp, 'Invalid dual-layer gate key');
        return res.status(403).json({
            status: 'error',
            message: 'Forbidden: Invalid gateway authentication credentials.'
        });
    }

    // Layer 3: Anti-Replay Timestamp Freshness (Strict 10-second Window)
    const timestamp = Number(timestampStr);
    if (isNaN(timestamp) || Math.abs(now - timestamp) > 10000) {
        recordFailedAttempt(clientIp, `Timestamp expired or skewed (${Math.round(Math.abs(now - timestamp) / 1000)}s offset)`);
        return res.status(401).json({
            status: 'error',
            message: 'Unauthorized: Request timestamp expired (> 10s skew).'
        });
    }

    // Layer 4: Anti-Replay Nonce Verification
    if (recentNonces.has(nonce)) {
        recordFailedAttempt(clientIp, `Duplicate nonce detected: ${nonce}`);
        return res.status(401).json({
            status: 'error',
            message: 'Unauthorized: Nonce already consumed (replay attack).'
        });
    }
    recentNonces.set(nonce, now);

    // Layer 5: Cryptographic HMAC-SHA256 Anti-Tamper Check
    const bodyStr = req.body && Object.keys(req.body).length > 0 ? JSON.stringify(req.body) : '';
    const payload = `${timestampStr}:${nonce}:${bodyStr}`;
    const expectedSig = crypto.createHmac('sha256', GATE_BRIDGE_SECRET).update(payload).digest('hex');

    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    const clientBuf = Buffer.from(clientSig, 'utf8');

    if (expectedBuf.length !== clientBuf.length || !crypto.timingSafeEqual(expectedBuf, clientBuf)) {
        recordFailedAttempt(clientIp, 'Cryptographic HMAC signature mismatch');
        return res.status(403).json({
            status: 'error',
            message: 'Forbidden: Cryptographic signature mismatch. Payload was tampered or invalid.'
        });
    }

    // Successfully verified: clear any strike counter for good client
    failedAttemptsByIp.delete(clientIp);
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
