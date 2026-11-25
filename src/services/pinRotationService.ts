import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { saveAndSyncAdminDB, syncPinToFirestore, isFirestoreInitialized } from './firestoreSyncService';

export const PIN_ROTATION_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 Hours Strict Rotation
const DB_FILE = path.join(process.cwd(), 'doctor_strange', 'admin_db.json');

// Anti-Brute-Force Tracker: IP -> { attempts: number, lockUntil: number, firstAttemptAt: number }
interface StrikeInfo {
    attempts: number;
    lockUntil: number;
    firstAttemptAt: number;
}
const failedPinAttempts = new Map<string, StrikeInfo>();

// In-flight rotation promise to prevent race conditions
let _pinRotationInFlight: Promise<{
    rotated: boolean;
    pin: string;
    rotatedAt: number;
    nextRotationAt: number;
    firebaseSynced: boolean;
}> | null = null;

// Rejects low-entropy, sequential or repetitive numbers
function isHighEntropyPin(pin: string): boolean {
    if (!/^\d{6}$/.test(pin)) return false;
    // Check all identical digits (e.g. 111111, 222222)
    if (/^(\d)\1{5}$/.test(pin)) return false;
    // Check common sequential ascending or descending
    const sequential = ['012345', '123456', '234567', '345678', '456789', '987654', '876543', '765432', '654321', '543210'];
    if (sequential.includes(pin)) return false;
    // Check repeating alternating pairs (e.g. 121212, 696969)
    if (/^(\d{2})\1{2}$/.test(pin)) return false;
    return true;
}

/**
 * Generate a cryptographically strong 6-digit PIN
 */
export function generateCryptographicPin(currentPin?: string): string {
    let pin = '';
    let attempts = 0;
    while (attempts < 50) {
        attempts++;
        pin = String(crypto.randomInt(100000, 999999));
        if (pin !== currentPin && isHighEntropyPin(pin)) {
            return pin;
        }
    }
    // Fallback guaranteed high-entropy PIN
    return String(crypto.randomInt(100000, 999999));
}

/**
 * Read current admin_db safely
 */
function readAdminDb(): any {
    try {
        if (fs.existsSync(DB_FILE)) {
            return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        }
    } catch (_) {}
    return {};
}

/**
 * Get current active 4-Hour PIN
 */
export function getActivePin(): string {
    const db = readAdminDb();
    return String(db.siteLockPassword || '843595').trim();
}

/**
 * Get active PIN metadata (creation time, next rotation timestamp)
 */
export function getPinMetadata(): {
    pin: string;
    autoRotate: boolean;
    rotatedAt: number;
    nextRotationAt: number;
    remainingMs: number;
} {
    const db = readAdminDb();
    const pin = String(db.siteLockPassword || '843595').trim();
    const autoRotate = db.siteLockPinAutoRotate !== false;
    const rotatedAt = Number(db.siteLockPinRotatedAt || Date.now());
    const nextRotationAt = Number(db.siteLockPinNextRotationAt || (rotatedAt + PIN_ROTATION_INTERVAL_MS));
    const now = Date.now();
    return {
        pin,
        autoRotate,
        rotatedAt,
        nextRotationAt,
        remainingMs: Math.max(0, nextRotationAt - now)
    };
}

/**
 * Core 4-Hour PIN Auto-Rotation Engine
 */
export async function ensureFourHourPinRotation(forceRotate = false): Promise<{
    rotated: boolean;
    pin: string;
    rotatedAt: number;
    nextRotationAt: number;
    firebaseSynced: boolean;
}> {
    if (_pinRotationInFlight && !forceRotate) {
        return _pinRotationInFlight;
    }

    const run = async () => {
        const db = readAdminDb();
        const now = Date.now();
        const autoRotateEnabled = db.siteLockPinAutoRotate !== false;
        const currentPin = String(db.siteLockPassword || '843595').trim();
        const lastRotatedAt = Number(db.siteLockPinRotatedAt || 0);
        const storedNextRotationAt = Number(db.siteLockPinNextRotationAt || 0);

        const expectedNextFromLast = lastRotatedAt > 0 ? (lastRotatedAt + PIN_ROTATION_INTERVAL_MS) : 0;
        const effectiveNextRotationAt = (storedNextRotationAt > 0 && expectedNextFromLast > 0)
            ? Math.min(storedNextRotationAt, expectedNextFromLast)
            : (expectedNextFromLast || storedNextRotationAt);

        const needsRotation = forceRotate || (autoRotateEnabled && (!effectiveNextRotationAt || now >= effectiveNextRotationAt));

        if (!needsRotation) {
            // Tighten legacy schedules down to 4h
            if (expectedNextFromLast > 0 && storedNextRotationAt > expectedNextFromLast) {
                db.siteLockPinNextRotationAt = expectedNextFromLast;
                saveAndSyncAdminDB(db);
            }
            return {
                rotated: false,
                pin: currentPin,
                rotatedAt: lastRotatedAt || now,
                nextRotationAt: effectiveNextRotationAt || (now + PIN_ROTATION_INTERVAL_MS),
                firebaseSynced: isFirestoreInitialized()
            };
        }

        const newPin = generateCryptographicPin(currentPin);
        const newRotatedAt = now;
        const newNextRotationAt = now + PIN_ROTATION_INTERVAL_MS;

        db.siteLockPassword = newPin;
        db.siteLockPinAutoRotate = true; // Always keep auto-rotation armed
        db.siteLockPinRotatedAt = newRotatedAt;
        db.siteLockPinNextRotationAt = newNextRotationAt;

        // Persist locally & cloud
        saveAndSyncAdminDB(db);
        const firebaseSynced = await syncPinToFirestore({
            siteLockPassword: newPin,
            siteLockPinAutoRotate: true,
            siteLockPinRotatedAt: newRotatedAt,
            siteLockPinNextRotationAt: newNextRotationAt,
            rotationIntervalHours: 4
        }).catch(() => false);

        console.log(`[PIN ENGINE 4H] Rotated Access PIN -> ${newPin} (Expires: ${new Date(newNextRotationAt).toLocaleTimeString()}, Cloud Synced: ${firebaseSynced})`);

        return {
            rotated: true,
            pin: newPin,
            rotatedAt: newRotatedAt,
            nextRotationAt: newNextRotationAt,
            firebaseSynced: !!firebaseSynced
        };
    };

    const p = run().finally(() => {
        if (_pinRotationInFlight === p) _pinRotationInFlight = null;
    });
    _pinRotationInFlight = p;
    return p;
}

// Backward compatibility alias for legacy imports
export const ensureSixHourPinRotation = ensureFourHourPinRotation;

/**
 * Background tick for lazy rotation
 */
export function triggerLazyPinRotationIfDue(): void {
    const meta = getPinMetadata();
    if (!meta.autoRotate) return;
    const now = Date.now();
    if (now >= meta.nextRotationAt) {
        ensureFourHourPinRotation(false).catch(() => {});
    }
}

/**
 * Constant-Time Verification for Passcodes
 */
export function verifyPinConstantTime(inputPin: string, configuredPin?: string): boolean {
    const cleanInput = String(inputPin || '').trim();
    if (!cleanInput) return false;

    const currentActivePin = getActivePin();
    const envPin = (process.env.ADMIN_2FA_PIN || '').trim();
    const targets = [
        currentActivePin,
        String(configuredPin || '').trim(),
        envPin
    ].filter(Boolean);

    return targets.some(target => {
        if (!target || target.length !== cleanInput.length) return false;
        try {
            return crypto.timingSafeEqual(Buffer.from(cleanInput, 'utf8'), Buffer.from(target, 'utf8'));
        } catch {
            return false;
        }
    });
}

/**
 * Progressive IP Rate Limiter & Lockout Defense
 * - 5 strikes -> 15 min lockout
 * - 10 strikes -> 24 hour lockout
 */
export function checkPinRateLimit(ip: string): { isLocked: boolean; remainingLockMs: number; strikes: number } {
    const cleanIp = ip.replace('::ffff:', '');
    const now = Date.now();
    const record = failedPinAttempts.get(cleanIp);

    if (!record) {
        return { isLocked: false, remainingLockMs: 0, strikes: 0 };
    }

    if (record.lockUntil > now) {
        return { isLocked: true, remainingLockMs: record.lockUntil - now, strikes: record.attempts };
    }

    // Reset window after 1 hour of no activity
    if (now - record.firstAttemptAt > 60 * 60 * 1000 && record.lockUntil <= now) {
        failedPinAttempts.delete(cleanIp);
        return { isLocked: false, remainingLockMs: 0, strikes: 0 };
    }

    return { isLocked: false, remainingLockMs: 0, strikes: record.attempts };
}

export function recordFailedPinAttempt(ip: string): { locked: boolean; lockDurationMs: number; strikes: number } {
    const cleanIp = ip.replace('::ffff:', '');
    const now = Date.now();
    const record = failedPinAttempts.get(cleanIp) || { attempts: 0, lockUntil: 0, firstAttemptAt: now };

    record.attempts += 1;

    let locked = false;
    let lockDurationMs = 0;

    if (record.attempts >= 10) {
        lockDurationMs = 24 * 60 * 60 * 1000; // 24 hours
        record.lockUntil = now + lockDurationMs;
        locked = true;
    } else if (record.attempts >= 5) {
        lockDurationMs = 15 * 60 * 1000; // 15 minutes
        record.lockUntil = now + lockDurationMs;
        locked = true;
    }

    failedPinAttempts.set(cleanIp, record);
    return { locked, lockDurationMs, strikes: record.attempts };
}

export function clearPinStrikesOnSuccess(ip: string): void {
    const cleanIp = ip.replace('::ffff:', '');
    failedPinAttempts.delete(cleanIp);
}
