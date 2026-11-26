import fs from 'fs';
import path from 'path';
import { initializeApp } from 'firebase/app';
import { getFirestore, doc, setDoc, getDoc, collection, getDocs, deleteDoc, disableNetwork, enableNetwork, onSnapshot, setLogLevel, runTransaction } from 'firebase/firestore';

const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
let db: any = null;
let quotaExceeded = false;
let quotaResetTime = 0;

// Embedded production client configuration for mythic-water-m6ppv
// Ensures Cloud Run instances automatically connect to Firestore even when gitignore excludes local config
const DEFAULT_FIREBASE_CONFIG = {
    projectId: "mythic-water-m6ppv",
    appId: "1:969110847048:web:4dfadbee12ba68729a227d",
    apiKey: "AIzaSyD7ZbONXrLYT4zzLZGGEnhbNG4sliSk5xA",
    authDomain: "mythic-water-m6ppv.firebaseapp.com",
    firestoreDatabaseId: "ai-studio-lasthl-f870c9d7-7388-4dc1-a652-ae0f309bd035",
    storageBucket: "mythic-water-m6ppv.firebasestorage.app",
    messagingSenderId: "969110847048"
};

export interface SyncedAdminAuth {
    adminUser: string;
    adminPassword?: string;
    adminPass?: string;
    adminPassHash?: string;
    adminGatePass: string;
    gatePass?: string;
    gatePassHash?: string;
    admin2faPin: string;
    updatedAt?: string;
}

let syncedAdminAuth: SyncedAdminAuth = {
    adminUser: (process.env.ADMIN_USER || 'stalker_citadel_7751cc').trim(),
    adminPassword: (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || 'Abk0WEERWsFvDoi!').trim(),
    adminPass: (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || 'Abk0WEERWsFvDoi!').trim(),
    adminPassHash: (process.env.ADMIN_PASS_HASH || '').trim(),
    adminGatePass: (process.env.ADMIN_GATE_PASS || 'B897BFB8C965').trim(),
    gatePass: (process.env.ADMIN_GATE_PASS || 'B897BFB8C965').trim(),
    gatePassHash: (process.env.ADMIN_GATE_PASS_HASH || '').trim(),
    admin2faPin: (process.env.ADMIN_2FA_PIN || '366820').trim()
};

/**
 * Returns effective Admin Citadel credentials with priority:
 * 1. Process environment variables (if provided)
 * 2. Real-time synced Firestore credentials (from system_config/admin_auth)
 * 3. Hardened default citadel credentials
 */
export function getEffectiveAdminCredentials(): SyncedAdminAuth {
    const adminPass = (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || syncedAdminAuth.adminPassword || 'Abk0WEERWsFvDoi!').trim();
    const gatePass = (process.env.ADMIN_GATE_PASS || syncedAdminAuth.adminGatePass || 'B897BFB8C965').trim();
    const passHash = (process.env.ADMIN_PASS_HASH || syncedAdminAuth.adminPassHash || '').trim();
    const gatePassHash = (process.env.ADMIN_GATE_PASS_HASH || syncedAdminAuth.gatePassHash || passHash).trim();
    return {
        adminUser: (process.env.ADMIN_USER || syncedAdminAuth.adminUser || 'stalker_citadel_7751cc').trim(),
        adminPassword: adminPass,
        adminPass: adminPass,
        adminPassHash: passHash,
        adminGatePass: gatePass,
        gatePass: gatePass,
        gatePassHash: gatePassHash,
        admin2faPin: (process.env.ADMIN_2FA_PIN || syncedAdminAuth.admin2faPin || '366820').trim()
    };
}

function loadFirebaseConfig(): any | null {
    if (fs.existsSync(configPath)) {
        try {
            return JSON.parse(fs.readFileSync(configPath, 'utf8'));
        } catch (e) {
            console.error('[Firestore] Failed parsing firebase-applet-config.json:', e);
        }
    }
    if (process.env.FIREBASE_CONFIG) {
        try {
            return JSON.parse(process.env.FIREBASE_CONFIG);
        } catch (_) {}
    }
    if (process.env.FIREBASE_API_KEY && process.env.FIREBASE_PROJECT_ID) {
        return {
            apiKey: process.env.FIREBASE_API_KEY,
            authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${process.env.FIREBASE_PROJECT_ID}.firebaseapp.com`,
            projectId: process.env.FIREBASE_PROJECT_ID,
            storageBucket: process.env.FIREBASE_STORAGE_BUCKET || `${process.env.FIREBASE_PROJECT_ID}.appspot.com`,
            messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
            appId: process.env.FIREBASE_APP_ID || '',
            firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || '(default)'
        };
    }
    return DEFAULT_FIREBASE_CONFIG;
}

const resolvedFirebaseConfig = loadFirebaseConfig();
if (resolvedFirebaseConfig) {
    try {
        setLogLevel('silent');
        const app = initializeApp(resolvedFirebaseConfig);
        db = resolvedFirebaseConfig.firestoreDatabaseId
            ? getFirestore(app, resolvedFirebaseConfig.firestoreDatabaseId)
            : getFirestore(app);
        console.log('[Firestore] Initialized Successfully.');
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            if (db) disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }
        console.error('[Firestore] Failed to initialize:', e);
    }
}

export function isFirestoreInitialized(): boolean {
    return !!db;
}

export interface SiteLockPinSyncPayload {
    siteLockPassword: string;
    siteLockMode?: boolean;
    siteLockEpoch?: number;
    siteLockPinAutoRotate?: boolean;
    siteLockPinRotatedAt?: number;
    siteLockPinNextRotationAt?: number;
    rotationIntervalHours?: number;
}

const PIN_ROTATION_HOURS = 4;
const PIN_ROTATION_MS = PIN_ROTATION_HOURS * 60 * 60 * 1000;

export async function syncPinToFirestore(payload: SiteLockPinSyncPayload): Promise<boolean> {
    if (!db) return false;
    try {
        const nowIso = new Date().toISOString();
        const pinDoc: Record<string, any> = {
            siteLockPassword: payload.siteLockPassword,
            siteLockEpoch: payload.siteLockEpoch || Date.now(),
            siteLockPinAutoRotate: payload.siteLockPinAutoRotate !== false,
            siteLockPinRotatedAt: payload.siteLockPinRotatedAt || Date.now(),
            siteLockPinNextRotationAt: payload.siteLockPinNextRotationAt || (Date.now() + PIN_ROTATION_MS),
            rotationIntervalHours: payload.rotationIntervalHours || PIN_ROTATION_HOURS,
            updatedAt: nowIso
        };
        if (typeof payload.siteLockMode === 'boolean') {
            pinDoc.siteLockMode = payload.siteLockMode;
        }

        // Write dedicated PIN document + merge into high-priority system/config
        await Promise.all([
            setDoc(doc(db, 'system_config', 'site_lock_pin'), pinDoc, { merge: true }),
            setDoc(doc(db, 'system', 'config'), pinDoc, { merge: true })
        ]);
        console.log(`[Firestore] Synced 4-hour Site Lock PIN (next rotation: ${new Date(pinDoc.siteLockPinNextRotationAt).toISOString()}).`);
        return true;
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }
        console.error('[Firestore] Failed to sync Site Lock PIN:', e?.message || e);
        return false;
    }
}

const DOCTOR_STRANGE_DIR = path.join(process.cwd(), 'doctor_strange');
const ADMIN_DB_PATH = path.join(DOCTOR_STRANGE_DIR, 'admin_db.json');
const PORTALS_BACKUP_PATH = path.join(DOCTOR_STRANGE_DIR, 'portals_backup.json');

const NON_PORTAL_SYSTEM_FILES = new Set([
    'genre.json',
    'iptv_logo_map.json',
    'm3u_playlists.json',
    'favorites.json',
    'recents.json',
    'multiverse.log',
    'login.stalker',
    'token.stalker',
    'active_playlist_id.txt',
    'admin_db.json',
    'portals_backup.json',
    'poison_guard.json',
    'bound_devices.json',
    'unlocked_ips.json',
    'stream_health.json'
]);

function syncActivePortalLoginFile(portals: any[], activeStalkerPortalId?: string) {
    try {
        if (!Array.isArray(portals) || portals.length === 0) return;
        const activePortal =
            (activeStalkerPortalId && portals.find((p: any) => p && p.id === activeStalkerPortalId)) ||
            portals.find((p: any) => p && (p.type === 'stalker' || !p.type) && p.isDefault) ||
            portals.find((p: any) => p && (p.type === 'stalker' || !p.type));
        if (!activePortal || !activePortal.id) return;

        const loginFile = path.join(DOCTOR_STRANGE_DIR, 'login.stalker');
        const portalFile = path.join(DOCTOR_STRANGE_DIR, `${activePortal.id}.json`);

        if (!fs.existsSync(loginFile)) {
            if (fs.existsSync(portalFile)) {
                fs.writeFileSync(loginFile, fs.readFileSync(portalFile, 'utf8'), 'utf8');
            } else if (activePortal.url) {
                const payload: Record<string, any> = {
                    Name: activePortal.name || activePortal.id,
                    URL: activePortal.url,
                    type: activePortal.type || 'stalker',
                    MAC: activePortal.mac || '',
                    Model: activePortal.model || 'MAG250'
                };
                if (activePortal.sn) payload.SN = activePortal.sn;
                if (activePortal.deviceId1) payload.D1 = activePortal.deviceId1;
                if (activePortal.deviceId2) payload.D2 = activePortal.deviceId2;
                if (activePortal.sig) payload.Sig = activePortal.sig;
                fs.writeFileSync(loginFile, JSON.stringify(payload, null, 2), 'utf8');
            }
        }
    } catch (_) {}
}

function writePortalsBackup(portals: any[], activeStalkerPortalId?: string) {
    try {
        if (!fs.existsSync(DOCTOR_STRANGE_DIR)) {
            fs.mkdirSync(DOCTOR_STRANGE_DIR, { recursive: true });
        }
        const payload = {
            portals: Array.isArray(portals) ? portals : [],
            activeStalkerPortalId: activeStalkerPortalId || '',
            updatedAt: new Date().toISOString()
        };
        const tmpFile = PORTALS_BACKUP_PATH + '.tmp';
        fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 4), 'utf8');
        fs.renameSync(tmpFile, PORTALS_BACKUP_PATH);
        if (payload.portals.length > 0) {
            syncActivePortalLoginFile(payload.portals, payload.activeStalkerPortalId);
        }
    } catch (_) {}
}

function recoverPortalsFromDisk(): { portals: any[]; activeStalkerPortalId?: string } {
    // 1. Primary recovery: dedicated portals_backup.json snapshot
    try {
        if (fs.existsSync(PORTALS_BACKUP_PATH)) {
            const raw = fs.readFileSync(PORTALS_BACKUP_PATH, 'utf8').trim();
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed?.portals) && parsed.portals.length > 0) {
                    return {
                        portals: parsed.portals,
                        activeStalkerPortalId: parsed.activeStalkerPortalId || undefined
                    };
                }
            }
        }
    } catch (_) {}

    // 2. Secondary recovery: scan per-portal JSON config files in doctor_strange/
    const recovered: any[] = [];
    let activeHost = '';
    const loginFile = path.join(DOCTOR_STRANGE_DIR, 'login.stalker');
    try {
        if (fs.existsSync(loginFile)) {
            const activeLogin = JSON.parse(fs.readFileSync(loginFile, 'utf8'));
            if (activeLogin?.URL) {
                activeHost = new URL(activeLogin.URL).host;
            }
        }
    } catch (_) {}

    try {
        if (fs.existsSync(DOCTOR_STRANGE_DIR)) {
            const files = fs.readdirSync(DOCTOR_STRANGE_DIR);
            for (const file of files) {
                if (NON_PORTAL_SYSTEM_FILES.has(file)) continue;
                if (file.startsWith('m3u_channels_') || file.startsWith('favorites_') || file.startsWith('recents_')) continue;
                if (!file.endsWith('.json')) continue;
                try {
                    const data = JSON.parse(fs.readFileSync(path.join(DOCTOR_STRANGE_DIR, file), 'utf8'));
                    if (data && data.URL) {
                        const host = new URL(data.URL).host;
                        const portalType = data.type || (data.username && data.password && !data.MAC ? 'xtream' : 'stalker');
                        recovered.push({
                            id: path.basename(file, '.json'),
                            name: data.Name || host,
                            url: data.URL,
                            type: portalType,
                            username: data.username || '',
                            password: data.password || '',
                            mac: data.MAC || '',
                            model: data.Model || 'MAG250',
                            sn: data.SN || data.sn || '',
                            deviceId1: data.D1 || data.deviceId1 || '',
                            deviceId2: data.D2 || data.deviceId2 || '',
                            isDefault: activeHost ? host === activeHost : recovered.length === 0
                        });
                    }
                } catch (_) {}
            }
        }
    } catch (_) {}

    if (recovered.length > 0) {
        const active = recovered.find((p) => p.isDefault) || recovered[0];
        return { portals: recovered, activeStalkerPortalId: active?.id };
    }

    // 3. Tertiary recovery: fallback directly to login.stalker if present
    try {
        if (fs.existsSync(loginFile)) {
            const data = JSON.parse(fs.readFileSync(loginFile, 'utf8'));
            if (data && data.URL) {
                const host = new URL(data.URL).host;
                const portalId = (data.Name || host).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'default_portal';
                return {
                    portals: [{
                        id: portalId,
                        name: data.Name || host,
                        url: data.URL,
                        type: data.type || 'stalker',
                        mac: data.MAC || '',
                        model: data.Model || 'MAG250',
                        sn: data.SN || data.sn || '',
                        deviceId1: data.D1 || data.deviceId1 || '',
                        deviceId2: data.D2 || data.deviceId2 || '',
                        isDefault: true
                    }],
                    activeStalkerPortalId: portalId
                };
            }
        }
    } catch (_) {}

    return { portals: [] };
}

/**
 * Protects configured portals and activeStalkerPortalId from being wiped by partial writes
 * and keeps portals_backup.json synchronized for automatic recovery.
 */
export function ensurePortalsIntegrity(dbData: any, options?: { allowEmptyPortals?: boolean }): any {
    const safeData = { ...(dbData || {}) };
    const allowEmpty = !!options?.allowEmptyPortals;

    if (!allowEmpty) {
        let existing: any = null;
        try {
            if (fs.existsSync(ADMIN_DB_PATH)) {
                const raw = fs.readFileSync(ADMIN_DB_PATH, 'utf8').trim();
                if (raw) existing = JSON.parse(raw);
            }
        } catch (_) {}

        if (!Array.isArray(safeData.portals) || safeData.portals.length === 0) {
            if (existing && Array.isArray(existing.portals) && existing.portals.length > 0) {
                safeData.portals = existing.portals;
                if (!safeData.activeStalkerPortalId && existing.activeStalkerPortalId) {
                    safeData.activeStalkerPortalId = existing.activeStalkerPortalId;
                }
            } else {
                const recovered = recoverPortalsFromDisk();
                if (recovered.portals.length > 0) {
                    safeData.portals = recovered.portals;
                    if (!safeData.activeStalkerPortalId && recovered.activeStalkerPortalId) {
                        safeData.activeStalkerPortalId = recovered.activeStalkerPortalId;
                    }
                }
            }
        }

        if (!safeData.activeStalkerPortalId) {
            if (existing && existing.activeStalkerPortalId) {
                safeData.activeStalkerPortalId = existing.activeStalkerPortalId;
            } else if (Array.isArray(safeData.portals) && safeData.portals.length > 0) {
                const preferred =
                    safeData.portals.find((p: any) => p && (p.type === 'stalker' || !p.type) && p.isDefault) ||
                    safeData.portals.find((p: any) => p && (p.type === 'stalker' || !p.type)) ||
                    safeData.portals[0];
                if (preferred?.id) {
                    safeData.activeStalkerPortalId = preferred.id;
                }
            }
        }
    }

    if (Array.isArray(safeData.portals) && (safeData.portals.length > 0 || allowEmpty)) {
        writePortalsBackup(safeData.portals, safeData.activeStalkerPortalId);
    }

    return safeData;
}

/**
 * Checks admin_db.json and restores portals from backup/disk if missing,
 * ensuring backup snapshot is up to date when portals are present.
 */
export function restorePortalsFromBackupIfNeeded(): any {
    let current: any = {};
    try {
        if (fs.existsSync(ADMIN_DB_PATH)) {
            const raw = fs.readFileSync(ADMIN_DB_PATH, 'utf8').trim();
            if (raw) current = JSON.parse(raw);
        }
    } catch (_) {}

    const hadPortals = Array.isArray(current.portals) && current.portals.length > 0;
    const hadActiveId = !!current.activeStalkerPortalId;
    const restored = ensurePortalsIntegrity(current, { allowEmptyPortals: false });
    const nowHasPortals = Array.isArray(restored.portals) && restored.portals.length > 0;
    const nowHasActiveId = !!restored.activeStalkerPortalId;

    if ((!hadPortals && nowHasPortals) || (!hadActiveId && nowHasActiveId)) {
        try {
            const tmpFile = ADMIN_DB_PATH + '.tmp';
            fs.writeFileSync(tmpFile, JSON.stringify(restored, null, 4), 'utf8');
            fs.renameSync(tmpFile, ADMIN_DB_PATH);
            console.log(`[AdminDB] Auto-restored ${restored.portals.length} configured portal(s) from backup.`);
        } catch (err) {
            console.error('[AdminDB] Failed to persist restored portals:', err);
        }
    }
    return restored;
}

export async function syncFromFirestore() {
    if (!db) return;
    try {
        const docRef = doc(db, 'system_config', 'admin_db');
        const coreConfigRef = doc(db, 'system', 'config');
        const pinRef = doc(db, 'system_config', 'site_lock_pin');
        const authRef = doc(db, 'system_config', 'admin_auth');

        const [docSnap, coreSnap, pinSnap, authSnap] = await Promise.all([
            getDoc(docRef),
            getDoc(coreConfigRef),
            getDoc(pinRef).catch(() => null),
            getDoc(authRef).catch(() => null)
        ]);

        if (authSnap && authSnap.exists()) {
            const authData = authSnap.data();
            if (authData.adminUser) syncedAdminAuth.adminUser = authData.adminUser;
            if (authData.adminPassword) syncedAdminAuth.adminPassword = authData.adminPassword;
            if (authData.adminPassHash) syncedAdminAuth.adminPassHash = authData.adminPassHash;
            if (authData.adminGatePass) syncedAdminAuth.adminGatePass = authData.adminGatePass;
            if (authData.admin2faPin) syncedAdminAuth.admin2faPin = authData.admin2faPin;
            console.log(`[Firestore] Synced admin credentials from cloud (User: ${syncedAdminAuth.adminUser})`);
        }

        let finalData: any = null;

        if (docSnap.exists()) {
            const data = docSnap.data();
            // Automatically clean any mass-imported 1736 non-sports channels from sports and liveEvents
            if (Array.isArray(data.sports)) {
                data.sports = data.sports.filter((s: any) => !s.id?.startsWith('sports_1736_') && !(s.url || '').includes('exmxbxe.cfd'));
            }
            if (Array.isArray(data.liveEvents)) {
                data.liveEvents = data.liveEvents.filter((s: any) => !s.id?.startsWith('sports_1736_') && !(s.url || '').includes('exmxbxe.cfd'));
            }
            finalData = data;
        }

        // Apply core config overrides if present (High priority flags + PIN metadata)
        if (coreSnap.exists()) {
            const coreData = coreSnap.data();
            if (!finalData) finalData = {};
            finalData.systemStatus = coreData.status || finalData.systemStatus;
            finalData.maintenanceMode = coreData.maintenanceMode !== undefined ? coreData.maintenanceMode : finalData.maintenanceMode;
            finalData.siteLockMode = coreData.siteLockMode !== undefined ? coreData.siteLockMode : finalData.siteLockMode;
            if (coreData.siteLockPassword) finalData.siteLockPassword = coreData.siteLockPassword;
            if (coreData.siteLockEpoch) finalData.siteLockEpoch = coreData.siteLockEpoch;
            if (coreData.siteLockPinAutoRotate !== undefined) finalData.siteLockPinAutoRotate = coreData.siteLockPinAutoRotate;
            if (coreData.siteLockPinRotatedAt) finalData.siteLockPinRotatedAt = coreData.siteLockPinRotatedAt;
            if (coreData.siteLockPinNextRotationAt) finalData.siteLockPinNextRotationAt = coreData.siteLockPinNextRotationAt;
        }

        // Apply dedicated site_lock_pin document if newer
        if (pinSnap && pinSnap.exists()) {
            const pinData = pinSnap.data();
            if (!finalData) finalData = {};
            if (typeof pinData.siteLockMode === 'boolean' && finalData.siteLockMode === undefined) {
                finalData.siteLockMode = pinData.siteLockMode;
            }
            const remoteRotatedAt = Number(pinData.siteLockPinRotatedAt || 0);
            const currentRotatedAt = Number(finalData.siteLockPinRotatedAt || 0);
            if (pinData.siteLockPassword && remoteRotatedAt >= currentRotatedAt) {
                finalData.siteLockPassword = pinData.siteLockPassword;
                if (pinData.siteLockEpoch) finalData.siteLockEpoch = pinData.siteLockEpoch;
                if (pinData.siteLockPinAutoRotate !== undefined) finalData.siteLockPinAutoRotate = pinData.siteLockPinAutoRotate;
                if (pinData.siteLockPinRotatedAt) finalData.siteLockPinRotatedAt = pinData.siteLockPinRotatedAt;
                if (pinData.siteLockPinNextRotationAt) finalData.siteLockPinNextRotationAt = pinData.siteLockPinNextRotationAt;
            }
        }

        if (finalData) {
            // Preserve local Stalker portals and siteLockMode if Firestore doc omits them
            try {
                if (fs.existsSync(ADMIN_DB_PATH)) {
                    const localExisting = JSON.parse(fs.readFileSync(ADMIN_DB_PATH, 'utf8'));
                    if (finalData.siteLockMode === undefined && typeof localExisting.siteLockMode === 'boolean') {
                        finalData.siteLockMode = localExisting.siteLockMode;
                    }
                    if ((!Array.isArray(finalData.portals) || finalData.portals.length === 0) && Array.isArray(localExisting.portals) && localExisting.portals.length > 0) {
                        finalData.portals = localExisting.portals;
                        finalData.activeStalkerPortalId = finalData.activeStalkerPortalId || localExisting.activeStalkerPortalId;
                    }
                    if ((!finalData.stalkerPortals || finalData.stalkerPortals.length === 0) && Array.isArray(localExisting.stalkerPortals) && localExisting.stalkerPortals.length > 0) {
                        finalData.stalkerPortals = localExisting.stalkerPortals;
                        finalData.activeStalkerPortalId = finalData.activeStalkerPortalId || localExisting.activeStalkerPortalId;
                    }
                }
            } catch (_) {}

            finalData = ensurePortalsIntegrity(finalData, { allowEmptyPortals: false });
            const tmpFile = ADMIN_DB_PATH + '.tmp';
            fs.writeFileSync(tmpFile, JSON.stringify(finalData, null, 4), 'utf8');
            fs.renameSync(tmpFile, ADMIN_DB_PATH);
            console.log('[Firestore] Successfully downloaded, sanitized and applied config to admin_db.json');

            // Persist the clean config back to Firestore if we changed something (sanitization)
            if (docSnap.exists()) {
                setDoc(docRef, finalData, { merge: true }).catch(() => {});
            }
        } else {
            console.log('[Firestore] No existing config found in Firestore. Awaiting first local save.');
        }
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }

        console.error('[Firestore] Error syncing from Firestore:', e);
    }
}

/**
 * Start a real-time listener for system configuration changes in Firestore.
 * This ensures that if settings or the 6-hour rotating PIN are changed in Firestore
 * (e.g. by another instance), this instance stays in sync immediately.
 */
export function startFirestoreListener(onUpdate?: (data: any) => void) {
    if (!db) return;
    try {
        const docRef = doc(db, 'system_config', 'admin_db');
        const coreConfigRef = doc(db, 'system', 'config');
        const pinRef = doc(db, 'system_config', 'site_lock_pin');
        const authRef = doc(db, 'system_config', 'admin_auth');

        // Listen to admin authentication credentials for instant cloud sync
        onSnapshot(authRef, (docSnap: any) => {
            if (docSnap.exists()) {
                const authData = docSnap.data();
                if (authData.adminUser) syncedAdminAuth.adminUser = authData.adminUser;
                if (authData.adminPassword) syncedAdminAuth.adminPassword = authData.adminPassword;
                if (authData.adminPassHash) syncedAdminAuth.adminPassHash = authData.adminPassHash;
                if (authData.adminGatePass) syncedAdminAuth.adminGatePass = authData.adminGatePass;
                if (authData.admin2faPin) syncedAdminAuth.admin2faPin = authData.admin2faPin;
                console.log(`[Firestore] Real-time admin auth credentials update detected: user=${syncedAdminAuth.adminUser}`);
            }
        });

        const mergeLocalAndNotify = (patch: any) => {
            try {
                let currentLocal: any = {};
                if (fs.existsSync(ADMIN_DB_PATH)) {
                    const raw = fs.readFileSync(ADMIN_DB_PATH, 'utf8').trim();
                    if (raw) currentLocal = JSON.parse(raw);
                }
                const merged = { ...currentLocal, ...patch };
                const tmpFile = ADMIN_DB_PATH + '.tmp';
                fs.writeFileSync(tmpFile, JSON.stringify(merged, null, 4), 'utf8');
                fs.renameSync(tmpFile, ADMIN_DB_PATH);
            } catch (_) {}
            if (onUpdate) onUpdate(patch);
        };

        // Listen to core config for instant reflection
        onSnapshot(coreConfigRef, (docSnap: any) => {
            if (docSnap.exists()) {
                const data = docSnap.data();
                console.log('[Firestore] Core config update detected:', {
                    status: data.status,
                    maintenanceMode: data.maintenanceMode,
                    siteLockMode: data.siteLockMode,
                    siteLockPinRotatedAt: data.siteLockPinRotatedAt
                });
                const patch: any = {};
                if (data.status !== undefined) patch.systemStatus = data.status;
                if (data.maintenanceMode !== undefined) patch.maintenanceMode = data.maintenanceMode;
                if (data.siteLockMode !== undefined) patch.siteLockMode = data.siteLockMode;
                if (data.siteLockPassword) patch.siteLockPassword = data.siteLockPassword;
                if (data.siteLockEpoch) patch.siteLockEpoch = data.siteLockEpoch;
                if (data.siteLockPinAutoRotate !== undefined) patch.siteLockPinAutoRotate = data.siteLockPinAutoRotate;
                if (data.siteLockPinRotatedAt) patch.siteLockPinRotatedAt = data.siteLockPinRotatedAt;
                if (data.siteLockPinNextRotationAt) patch.siteLockPinNextRotationAt = data.siteLockPinNextRotationAt;
                mergeLocalAndNotify(patch);
            }
        });

        // Listen to dedicated PIN document for instant 4-hour PIN rotation sync
        onSnapshot(pinRef, (docSnap: any) => {
            if (docSnap.exists()) {
                const pinData = docSnap.data();
                if (pinData.siteLockPassword) {
                    const pinPatch: any = {
                        siteLockPassword: pinData.siteLockPassword,
                        siteLockEpoch: pinData.siteLockEpoch,
                        siteLockPinAutoRotate: pinData.siteLockPinAutoRotate,
                        siteLockPinRotatedAt: pinData.siteLockPinRotatedAt,
                        siteLockPinNextRotationAt: pinData.siteLockPinNextRotationAt
                    };
                    if (typeof pinData.siteLockMode === 'boolean') {
                        pinPatch.siteLockMode = pinData.siteLockMode;
                    }
                    mergeLocalAndNotify(pinPatch);
                }
            }
        });

        return onSnapshot(docRef, (docSnap: any) => {
            if (docSnap.exists()) {
                const data = docSnap.data();
                let currentLocal: any = {};
                try {
                    if (fs.existsSync(ADMIN_DB_PATH)) {
                        const rawContent = fs.readFileSync(ADMIN_DB_PATH, 'utf8').trim();
                        if (rawContent) currentLocal = JSON.parse(rawContent);
                    }
                } catch (_) {}

                // Only write if there's a meaningful change to avoid infinite loops or unnecessary I/O
                // Focus on core system state flags AND rotating PIN fields
                const effectiveRemoteLock = typeof data.siteLockMode === 'boolean' ? data.siteLockMode : currentLocal.siteLockMode;
                const stateChanged = effectiveRemoteLock !== currentLocal.siteLockMode ||
                                   data.maintenanceMode !== currentLocal.maintenanceMode ||
                                   data.systemStatus !== currentLocal.systemStatus ||
                                   data.siteLockPassword !== currentLocal.siteLockPassword ||
                                   data.siteLockEpoch !== currentLocal.siteLockEpoch ||
                                   data.siteLockPinRotatedAt !== currentLocal.siteLockPinRotatedAt ||
                                   data.siteLockPinNextRotationAt !== currentLocal.siteLockPinNextRotationAt ||
                                   data.siteLockPinAutoRotate !== currentLocal.siteLockPinAutoRotate;

                const portalsChanged = Array.isArray(data.portals) && data.portals.length > 0 &&
                                       JSON.stringify(data.portals) !== JSON.stringify(currentLocal.portals || []);

                if (stateChanged || portalsChanged) {
                    console.log('[Firestore] Real-time update detected for system state / Site Lock PIN / Portals. Syncing...');
                    const mergedData = { ...currentLocal, ...data };
                    // Never allow an admin_db snapshot missing siteLockMode to accidentally flip lock mode off
                    if (typeof data.siteLockMode !== 'boolean' && typeof currentLocal.siteLockMode === 'boolean') {
                        mergedData.siteLockMode = currentLocal.siteLockMode;
                    }
                    if ((!Array.isArray(data.portals) || data.portals.length === 0) && Array.isArray(currentLocal.portals) && currentLocal.portals.length > 0) {
                        mergedData.portals = currentLocal.portals;
                        mergedData.activeStalkerPortalId = data.activeStalkerPortalId || currentLocal.activeStalkerPortalId;
                    }
                    const protectedMerged = ensurePortalsIntegrity(mergedData, { allowEmptyPortals: false });
                    const tmpFile = ADMIN_DB_PATH + '.tmp';
                    fs.writeFileSync(tmpFile, JSON.stringify(protectedMerged, null, 4), 'utf8');
                    fs.renameSync(tmpFile, ADMIN_DB_PATH);
                    if (onUpdate) onUpdate(protectedMerged);
                }
            }
        }, (err: any) => {
            console.error('[Firestore Listener] Error:', err);
        });
    } catch (e: any) {
        console.error('[Firestore Listener] Setup failed:', e);
    }
}

export async function syncToFirestore(dbData: any) {
    if (!db) return;
    try {
        const docRef = doc(db, 'system_config', 'admin_db');
        await setDoc(docRef, dbData, { merge: true });

        const nowIso = new Date().toISOString();
        // HIGH PRIORITY SYNC: Also sync core state flags + 4-hour rotating PIN to smaller, faster documents
        // Only write boolean flags when explicitly present so unrelated saves can NEVER reset siteLockMode to false
        const coreConfigRef = doc(db, 'system', 'config');
        const corePayload: Record<string, any> = {
            status: dbData.systemStatus || dbData.status || 'active',
            siteLockPassword: dbData.siteLockPassword || '202012',
            siteLockEpoch: dbData.siteLockEpoch || Date.now(),
            siteLockPinAutoRotate: dbData.siteLockPinAutoRotate !== false,
            siteLockPinRotatedAt: dbData.siteLockPinRotatedAt || Date.now(),
            siteLockPinNextRotationAt: dbData.siteLockPinNextRotationAt || (Date.now() + PIN_ROTATION_MS),
            rotationIntervalHours: PIN_ROTATION_HOURS,
            updatedAt: nowIso
        };
        if (typeof dbData.maintenanceMode === 'boolean') corePayload.maintenanceMode = dbData.maintenanceMode;
        if (typeof dbData.siteLockMode === 'boolean') corePayload.siteLockMode = dbData.siteLockMode;

        await setDoc(coreConfigRef, corePayload, { merge: true });

        if (dbData.siteLockPassword) {
            const pinPayload: Record<string, any> = {
                siteLockPassword: dbData.siteLockPassword,
                siteLockEpoch: dbData.siteLockEpoch || Date.now(),
                siteLockPinAutoRotate: dbData.siteLockPinAutoRotate !== false,
                siteLockPinRotatedAt: dbData.siteLockPinRotatedAt || Date.now(),
                siteLockPinNextRotationAt: dbData.siteLockPinNextRotationAt || (Date.now() + PIN_ROTATION_MS),
                rotationIntervalHours: PIN_ROTATION_HOURS,
                updatedAt: nowIso
            };
            if (typeof dbData.siteLockMode === 'boolean') pinPayload.siteLockMode = dbData.siteLockMode;
            await setDoc(doc(db, 'system_config', 'site_lock_pin'), pinPayload, { merge: true });
        }

        // HIGH PRIORITY: Sync Admin Citadel Credentials to system_config/admin_auth
        const adminCreds = getEffectiveAdminCredentials();
        await setDoc(doc(db, 'system_config', 'admin_auth'), {
            adminUser: adminCreds.adminUser,
            adminPassword: adminCreds.adminPassword,
            adminPassHash: adminCreds.adminPassHash,
            adminGatePass: adminCreds.adminGatePass,
            admin2faPin: adminCreds.admin2faPin,
            updatedAt: nowIso
        }, { merge: true }).catch(() => {});

        console.log('[Firestore] Successfully uploaded admin_db.json, core config, and Site Lock PIN to Firestore.');
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }

        console.error('[Firestore] Error syncing to Firestore:', e);
    }
}

/**
 * Dedicated function to sync Admin Citadel credentials directly to Firestore
 */
export async function syncAdminCredentialsToFirestore(): Promise<void> {
    if (!db) return;
    try {
        const nowIso = new Date().toISOString();
        const adminCreds = getEffectiveAdminCredentials();
        await setDoc(doc(db, 'system_config', 'admin_auth'), {
            adminUser: adminCreds.adminUser,
            adminPassword: adminCreds.adminPassword,
            adminPassHash: adminCreds.adminPassHash,
            adminGatePass: adminCreds.adminGatePass,
            admin2faPin: adminCreds.admin2faPin,
            updatedAt: nowIso
        }, { merge: true });
        console.log(`[Firestore] Successfully synced Admin Citadel credentials to cloud (User: "${adminCreds.adminUser}")`);
    } catch (e: any) {
        console.error('[Firestore] Failed syncing Admin Citadel credentials:', e?.message || e);
    }
}

/**
 * Unified function to save admin database both locally and to Firestore.
 * Ensures consistent state across the entire application and protects critical lock fields from accidental omission.
 */
export function saveAndSyncAdminDB(dbData: any, options?: { allowEmptyPortals?: boolean }) {
    try {
        let safeData = { ...(dbData || {}) };
        try {
            if (fs.existsSync(ADMIN_DB_PATH)) {
                const existingRaw = fs.readFileSync(ADMIN_DB_PATH, 'utf8').trim();
                if (existingRaw) {
                    const existing = JSON.parse(existingRaw);
                    // Preserve lock & PIN fields if an unrelated caller omitted them
                    if (safeData.siteLockMode === undefined && typeof existing.siteLockMode === 'boolean') {
                        safeData.siteLockMode = existing.siteLockMode;
                    }
                    if (!safeData.siteLockPassword && existing.siteLockPassword) {
                        safeData.siteLockPassword = existing.siteLockPassword;
                    }
                    if (safeData.siteLockEpoch === undefined && existing.siteLockEpoch !== undefined) {
                        safeData.siteLockEpoch = existing.siteLockEpoch;
                    }
                    if (safeData.siteLockPinAutoRotate === undefined && existing.siteLockPinAutoRotate !== undefined) {
                        safeData.siteLockPinAutoRotate = existing.siteLockPinAutoRotate;
                    }
                    if (!safeData.siteLockPinRotatedAt && existing.siteLockPinRotatedAt) {
                        safeData.siteLockPinRotatedAt = existing.siteLockPinRotatedAt;
                    }
                    if (!safeData.siteLockPinNextRotationAt && existing.siteLockPinNextRotationAt) {
                        safeData.siteLockPinNextRotationAt = existing.siteLockPinNextRotationAt;
                    }
                }
            }
        } catch (_) {}

        safeData = ensurePortalsIntegrity(safeData, options);

        const tmpFile = ADMIN_DB_PATH + '.tmp';
        fs.writeFileSync(tmpFile, JSON.stringify(safeData, null, 4), 'utf8');
        fs.renameSync(tmpFile, ADMIN_DB_PATH);
        syncToFirestore(safeData).catch(() => {});
        if (safeData && safeData.streamSourcesConfig) {
            syncStreamSourcesToFirestore(safeData.streamSourcesConfig).catch(() => {});
        }
    } catch (err) {
        console.error('[AdminDB] Save failed:', err);
    }
}

/**
 * Sync stream source configurations (SonyLIV, FanCode, JioTV) and active file details to Firestore
 */
export async function syncStreamSourcesToFirestore(streamSourcesConfig: any) {
    if (!db || !streamSourcesConfig) return;
    try {
        const docRef = doc(db, 'system_config', 'stream_sources');
        await setDoc(docRef, {
            ...streamSourcesConfig,
            updatedAt: new Date().toISOString(),
            timestamp: Date.now()
        });
        console.log('[Firestore] Successfully synced stream_sources config & active file metadata to Firestore.');
    } catch (e: any) {
        console.warn('[Firestore] Failed to sync stream_sources:', e?.message || e);
    }
}

/**
 * Load stream source configurations from Firestore if available
 */
export async function getStreamSourcesFromFirestore(): Promise<any | null> {
    if (!db) return null;
    try {
        const docRef = doc(db, 'system_config', 'stream_sources');
        const snap = await getDoc(docRef);
        if (snap.exists()) {
            return snap.data();
        }
    } catch (e: any) {
        console.warn('[Firestore] Failed to read stream_sources:', e?.message || e);
    }
    return null;
}

const MAX_CHUNK_SIZE = 900000;

export async function syncM3uFromFirestore() {
    if (!db) return;
    try {
        const vaultDir = path.join(process.cwd(), 'doctor_strange', 'm3u_playlists');
        if (!fs.existsSync(vaultDir)) fs.mkdirSync(vaultDir, { recursive: true });

        const m3uRef = collection(db, 'm3u_playlists');
        const qSnap = await getDocs(m3uRef);
        
        const fileChunks: { [filename: string]: { [index: number]: { content: string, total: number } } } = {};
        
        qSnap.forEach(docSnap => {
            const data = docSnap.data();
            const filename = data.filename;
            const index = data.index || 0;
            const content = data.content || '';
            const total = data.totalChunks || 1;
            
            if (filename) {
                if (!fileChunks[filename]) fileChunks[filename] = {};
                fileChunks[filename][index] = { content, total };
            }
        });
        
        for (const filename of Object.keys(fileChunks)) {
            const chunksMap = fileChunks[filename];
            const maxIndex = Math.max(...Object.keys(chunksMap).map(Number));
            // Ensure we use the totalChunks from the chunk to know how many valid chunks there are
            let totalChunks = 0;
            if (chunksMap[0]) totalChunks = chunksMap[0].total;
            else if (chunksMap[maxIndex]) totalChunks = chunksMap[maxIndex].total;
            
            let fullContent = '';
            for (let i = 0; i < totalChunks; i++) {
                if (chunksMap[i]) {
                    fullContent += chunksMap[i].content;
                }
            }
            
            if (fullContent.length > 0) {
                const filePath = path.join(vaultDir, filename);
                fs.writeFileSync(filePath, fullContent, 'utf8');
            }
        }
        console.log(`[Firestore] Successfully downloaded ${Object.keys(fileChunks).length} M3U playlists from Firestore.`);
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }
    
        console.error('[Firestore] Error syncing M3U from Firestore:', e);
    }
}

export async function syncM3uToFirestore(filename: string, content: string) {
    if (!db) return;
    try {
        const chunks = [];
        for (let i = 0; i < content.length; i += MAX_CHUNK_SIZE) {
            chunks.push(content.substring(i, i + MAX_CHUNK_SIZE));
        }
        
        for (let i = 0; i < chunks.length; i++) {
            const docRef = doc(db, 'm3u_playlists', `${filename}_chunk_${i}`);
            await setDoc(docRef, {
                filename,
                index: i,
                content: chunks[i],
                totalChunks: chunks.length,
                updatedAt: Date.now()
            });
        }
        
        for (let i = chunks.length; i < chunks.length + 50; i++) {
            const docRef = doc(db, 'm3u_playlists', `${filename}_chunk_${i}`);
            await deleteDoc(docRef).catch(() => {});
        }
        
        console.log(`[Firestore] Successfully uploaded M3U ${filename} to Firestore in ${chunks.length} chunks.`);
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }
    
        console.error(`[Firestore] Error syncing M3U ${filename} to Firestore:`, e);
    }
}

export async function deleteM3uFromFirestore(filename: string) {
    if (!db) return;
    try {
        for (let i = 0; i < 50; i++) {
            const docRef = doc(db, 'm3u_playlists', `${filename}_chunk_${i}`);
            await deleteDoc(docRef).catch(() => {});
        }
        console.log(`[Firestore] Successfully deleted M3U ${filename} from Firestore.`);
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }
    
        console.error(`[Firestore] Error deleting M3U ${filename} from Firestore:`, e);
    }
}

let logQueue: any[] = [];
let isFlushingLogs = false;

export async function logIpToFirestore(ip: string, reqPath: string) {
    if (!db) return;
    // Only log real IPs
    if (ip === '127.0.0.1' || ip === '::1') return;
    
    logQueue.push({
        ip: ip,
        path: reqPath,
        time: Date.now()
    });
}

// Background task to flush logs to Firestore
setInterval(async () => {
    if (!db || logQueue.length === 0 || isFlushingLogs) return;
    if (quotaExceeded) {
        if (Date.now() > quotaResetTime) {
            quotaExceeded = false;
            enableNetwork(db).catch(() => {});
        } else {
            return;
        }
    }
    isFlushingLogs = true;
    
    try {
        const logsToFlush = [...logQueue];
        logQueue = [];
        
        const today = new Date().toISOString().split('T')[0];
        const docRef = doc(db, 'analytics', today);
        const docSnap = await getDoc(docRef);
        
        let data: any = { logs: [] };
        if (docSnap.exists()) {
            data = docSnap.data();
            if (!data.logs) data.logs = [];
        }
        
        data.logs.push(...logsToFlush);
        
        // Trim to last 1000 logs per day to avoid huge docs
        if (data.logs.length > 1000) data.logs = data.logs.slice(-1000);
        
        await setDoc(docRef, data);
    } catch(e: any) {
        if (e.message && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded. Pausing analytics logs for 1 hour.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000; // 1 hour
        } else if (e.message && e.message.includes('permission')) {
            // Handled silently
        } else {
            console.warn('[Firestore Analytics] Log notice:', e?.message || e);
        }
    } finally {
        isFlushingLogs = false;
    }
}, 60000); // Flush every 60 seconds



export async function getAnalyticsFromFirestore(days = 7) {
    if (!db) return { error: "Firestore not initialized" };
    try {
        const results: any = {};
        for (let i = 0; i < days; i++) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const dateStr = d.toISOString().split('T')[0];
            const docRef = doc(db, 'analytics', dateStr);
            const docSnap = await getDoc(docRef).catch(()=>null);
            if (docSnap && docSnap.exists()) {
                results[dateStr] = docSnap.data().logs || [];
            }
        }
        return results;
    } catch (e: any) {
        if (e && e.message && e.message.includes && e.message.includes('RESOURCE_EXHAUSTED')) {
            console.log('[Firestore] Quota exceeded in another operation. Disabling network.');
            disableNetwork(db).catch(() => {});
            quotaExceeded = true;
            quotaResetTime = Date.now() + 3600000;
        }
    
        console.error("Failed to fetch analytics:", e);
        return { error: e.message };
    }
}

/**
 * Cross-Instance Atomic Anti-Replay Nonce Verification
 * Uses Firestore runTransaction for an atomic check-and-create across instances.
 * Fail-closed: Throws on Firestore failure/offline so the gate verifier returns HTTP 503.
 */
export async function consumeNonceAtomically(nonce: string, expiresAtMs: number): Promise<boolean> {
    if (!db) {
        throw new Error('Firestore shared nonce database is not initialized');
    }
    const nonceRef = doc(db, 'system_nonces', nonce);
    return await runTransaction(db, async (txn) => {
        const snap = await txn.get(nonceRef);
        if (snap.exists()) {
            return false; // Replay attack across instances detected
        }
        txn.set(nonceRef, {
            nonce,
            expiresAt: expiresAtMs,
            consumedAt: Date.now()
        });
        return true;
    });
}
