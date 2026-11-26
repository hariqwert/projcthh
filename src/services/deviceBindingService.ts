import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export interface BoundDevice {
    deviceId: string;
    deviceLabel: string;
    deviceFingerprint: string;
    publicKey?: string;
    ip: string;
    userAgent: string;
    firstBoundAt: number;
    lastSeenAt: number;
    status: 'authorized' | 'revoked';
}

const BOUND_DEVICES_FILE = path.join(process.cwd(), 'doctor_strange', 'bound_devices.json');

// In-memory cache of bound devices
let boundDevicesMap = new Map<string, BoundDevice>();

function loadBoundDevices(): void {
    try {
        if (!fs.existsSync(BOUND_DEVICES_FILE)) {
            const dir = path.dirname(BOUND_DEVICES_FILE);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(BOUND_DEVICES_FILE, JSON.stringify([], null, 2), 'utf8');
            return;
        }
        const data = JSON.parse(fs.readFileSync(BOUND_DEVICES_FILE, 'utf8'));
        if (Array.isArray(data)) {
            boundDevicesMap.clear();
            for (const d of data) {
                if (d && d.deviceId) {
                    boundDevicesMap.set(d.deviceId, d);
                }
            }
        }
    } catch (e) {
        boundDevicesMap = new Map();
    }
}

function persistBoundDevices(): void {
    try {
        const arr = Array.from(boundDevicesMap.values());
        fs.writeFileSync(BOUND_DEVICES_FILE, JSON.stringify(arr, null, 2), 'utf8');
    } catch (e) {}
}

loadBoundDevices();

/**
 * Verify if input PIN matches Configured 2FA PIN or Site Lock PIN using constant-time comparison
 */
export function verifyMasterPin(inputPin: string, configuredPin?: string): boolean {
    const cleanInput = String(inputPin || '').trim();
    if (!cleanInput) return false;
    const envPin = (process.env.ADMIN_2FA_PIN || '366820').trim();
    const allowedPins = [
        envPin,
        String(configuredPin || '').trim()
    ].filter(Boolean);

    return allowedPins.some(pin => {
        if (!pin || pin.length !== cleanInput.length) return false;
        try {
            return crypto.timingSafeEqual(Buffer.from(cleanInput), Buffer.from(pin));
        } catch {
            return false;
        }
    });
}

/**
 * Register or update hardware device binding
 */
export function bindDevice(params: {
    deviceId: string;
    deviceFingerprint: string;
    deviceLabel?: string;
    publicKey?: string;
    ip: string;
    userAgent: string;
}): BoundDevice {
    const now = Date.now();
    const existing = boundDevicesMap.get(params.deviceId);

    if (existing) {
        existing.lastSeenAt = now;
        existing.ip = params.ip.replace('::ffff:', '');
        existing.status = 'authorized';
        if (params.deviceLabel) existing.deviceLabel = params.deviceLabel;
        persistBoundDevices();
        return existing;
    }

    const device: BoundDevice = {
        deviceId: params.deviceId || crypto.randomBytes(16).toString('hex'),
        deviceLabel: params.deviceLabel || 'Browser Device',
        deviceFingerprint: params.deviceFingerprint,
        publicKey: params.publicKey,
        ip: params.ip.replace('::ffff:', ''),
        userAgent: params.userAgent || 'Unknown Browser',
        firstBoundAt: now,
        lastSeenAt: now,
        status: 'authorized'
    };

    boundDevicesMap.set(device.deviceId, device);
    persistBoundDevices();
    return device;
}

/**
 * Verify if device is valid and bound
 */
export function isDeviceAuthorized(deviceId: string, fingerprint?: string): boolean {
    if (!deviceId && !fingerprint) return false;
    let dev = deviceId ? boundDevicesMap.get(deviceId) : undefined;
    if (!dev) {
        loadBoundDevices();
        if (deviceId) dev = boundDevicesMap.get(deviceId);
    }
    // If not found by deviceId, check by exact hardware fingerprint
    if (!dev && fingerprint) {
        for (const d of boundDevicesMap.values()) {
            if (d.deviceFingerprint === fingerprint) {
                dev = d;
                // Cache alias for fast future lookups
                if (deviceId && d.status === 'authorized') {
                    boundDevicesMap.set(deviceId, d);
                }
                break;
            }
        }
    }
    // Device must be explicitly enrolled and present in bound register
    if (!dev) return false;
    // If device is explicitly revoked by admin, reject
    if (dev.status === 'revoked') return false;
    if (dev.status !== 'authorized') return false;
    // If fingerprint provided, it must match the registered hardware fingerprint
    if (fingerprint && dev.deviceFingerprint && dev.deviceFingerprint !== fingerprint) {
        return false;
    }
    return true;
}

/**
 * Get device by either deviceId or fingerprint
 */
export function getBoundDevice(deviceId?: string, fingerprint?: string): BoundDevice | undefined {
    if (boundDevicesMap.size === 0) loadBoundDevices();
    if (deviceId && boundDevicesMap.has(deviceId)) {
        return boundDevicesMap.get(deviceId);
    }
    if (fingerprint) {
        for (const d of boundDevicesMap.values()) {
            if (d.deviceFingerprint === fingerprint) return d;
        }
    }
    return undefined;
}

/**
 * Update device last seen
 */
export function touchDevice(deviceId: string, ip?: string): void {
    const dev = boundDevicesMap.get(deviceId);
    if (dev) {
        dev.lastSeenAt = Date.now();
        if (ip) dev.ip = ip.replace('::ffff:', '');
    }
}

/**
 * Revoke device
 */
export function revokeDevice(deviceId: string): boolean {
    const dev = boundDevicesMap.get(deviceId);
    if (dev) {
        dev.status = 'revoked';
        persistBoundDevices();
        return true;
    }
    return false;
}

/**
 * Re-authorize a previously revoked device
 */
export function authorizeDevice(deviceId: string): boolean {
    const dev = boundDevicesMap.get(deviceId);
    if (dev) {
        dev.status = 'authorized';
        persistBoundDevices();
        return true;
    }
    return false;
}

/**
 * Permanently delete a device from register
 */
export function deleteDevice(deviceId: string): boolean {
    if (boundDevicesMap.has(deviceId)) {
        boundDevicesMap.delete(deviceId);
        persistBoundDevices();
        return true;
    }
    return false;
}

/**
 * Revoke all bound devices
 */
export function revokeAllDevices(): void {
    for (const dev of boundDevicesMap.values()) {
        dev.status = 'revoked';
    }
    persistBoundDevices();
}

/**
 * List all bound devices
 */
export function getAllBoundDevices(): BoundDevice[] {
    return Array.from(boundDevicesMap.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}
