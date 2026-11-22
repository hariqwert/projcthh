#!/usr/bin/env node
/**
 * Stalker Pro 2.0 — Live Application & Post-Deployment Verification Suite
 * Verifies that the local or deployed web server is healthy, serves core HTML/PWA/JS/CSS assets
 * with strict no-cache headers, keeps lock-exempt public routes accessible, and serves valid M3U playlists.
 *
 * Usage:
 *   node scripts/verify-deployment.js                  # Verify running server at TARGET_URL or http://127.0.0.1:3000
 *   node scripts/verify-deployment.js --spawn          # Spawn server.ts locally, run all checks, and exit cleanly
 */

const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

const shouldSpawn = process.argv.includes('--spawn');
let targetBase = (
  process.env.TARGET_URL ||
  process.env.DEPLOY_URL ||
  'http://127.0.0.1:3000'
).replace(/\/+$/, '');

function requestUrl(urlStr, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
          Accept: '*/*'
        }
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          if (body.length < 16384) body += chunk.toString('utf8');
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body
          });
        });
      }
    );
    req.on('error', (err) => resolve({ status: 0, headers: {}, body: '', error: err.message }));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ status: 0, headers: {}, body: '', error: 'timeout' });
    });
    req.end();
  });
}

async function waitForServer(baseUrl, maxWaitMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const res = await requestUrl(`${baseUrl}/api/system/public-status?page=/consumet.html`, 4000);
    if (res.status === 200) return true;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

async function runVerification(baseUrl) {
  console.log('==============================================================');
  console.log(`🚀 Verifying Hosted Application at: ${baseUrl}`);
  console.log('==============================================================\n');

  let failures = 0;
  const pass = (msg) => console.log(`✅ [PASS] ${msg}`);
  const fail = (msg) => {
    failures++;
    console.error(`❌ [FAIL] ${msg}`);
  };

  // 1. Verify HTML & Static Asset Routes + No-Cache Headers
  const assetRoutes = [
    '/consumet.html',
    '/hero.html',
    '/offline.html',
    '/subway.html',
    '/youtube.html',
    '/sw.js',
    '/manifest.json',
    '/cast-pwa-helper.js',
    '/hls.min.js',
    '/local-ai.js',
    '/local-ai.css',
    '/arvio_theme.css',
    '/background_injector.js',
    '/search_launcher.js',
    '/favicon.ico'
  ];

  for (const route of assetRoutes) {
    const res = await requestUrl(`${baseUrl}${route}`);
    const cc = String(res.headers['cache-control'] || '').toLowerCase();
    if (res.status === 200) {
      if (cc.includes('no-store')) {
        pass(`GET ${route} -> 200 OK (Cache-Control: ${res.headers['cache-control']})`);
      } else {
        fail(`GET ${route} -> 200 OK but missing 'no-store' in Cache-Control (${res.headers['cache-control'] || 'none'})`);
      }
    } else {
      fail(`GET ${route} -> Expected 200 OK, got ${res.status} (${res.error || 'HTTP error'})`);
    }
  }

  // 2. Verify Public System Status & Lock-Exemption on /consumet.html & /hero.html
  for (const page of ['/consumet.html', '/hero.html']) {
    const res = await requestUrl(`${baseUrl}/api/system/public-status?page=${encodeURIComponent(page)}`);
    if (res.status === 200) {
      try {
        const data = JSON.parse(res.body);
        if (data.status === 'success' && data.locked === false) {
          pass(`GET /api/system/public-status?page=${page} -> status=success, locked=false`);
        } else {
          fail(`GET /api/system/public-status?page=${page} -> unexpected payload: ${res.body.slice(0, 160)}`);
        }
      } catch (e) {
        fail(`GET /api/system/public-status?page=${page} -> invalid JSON response`);
      }
    } else {
      fail(`GET /api/system/public-status?page=${page} -> HTTP ${res.status}`);
    }
  }

  // 3. Verify Core JSON APIs
  const jsonApis = [
    '/api/consumet/config',
    '/api/config/backgrounds',
    '/api/epg/timeline',
    '/api/sports/channels'
  ];

  for (const apiPath of jsonApis) {
    const res = await requestUrl(`${baseUrl}${apiPath}`);
    if (res.status === 200) {
      pass(`GET ${apiPath} -> 200 OK`);
    } else {
      fail(`GET ${apiPath} -> Expected 200 OK, got ${res.status}`);
    }
  }

  // 4. Verify Live Sports M3U Playlist Endpoint
  const m3uRes = await requestUrl(`${baseUrl}/sports.m3u`);
  if (m3uRes.status === 200 && m3uRes.body.trim().startsWith('#EXTM3U')) {
    pass('GET /sports.m3u -> 200 OK with valid #EXTM3U playlist header');
  } else {
    fail(`GET /sports.m3u -> Expected 200 OK #EXTM3U playlist, got status ${m3uRes.status}`);
  }

  console.log('\n==============================================================');
  if (failures > 0) {
    console.error(`💥 Application verification failed with ${failures} error(s).`);
    return false;
  }
  console.log('🎉 Hosted application verification passed 100%!');
  return true;
}

(async () => {
  let serverProc = null;
  try {
    const alreadyUp = await waitForServer(targetBase, 3000);
    if (!alreadyUp && shouldSpawn) {
      console.log('[CI] Spawning local server instance (npm start) for live verification...');
      serverProc = spawn('npx', ['tsx', 'server.ts'], {
        cwd: process.cwd(),
        env: { ...process.env, PORT: '3000', NODE_ENV: 'production' },
        stdio: 'ignore',
        detached: true
      });
      const ready = await waitForServer('http://127.0.0.1:3000', 45000);
      if (!ready) {
        console.error('❌ [FAIL] Server did not become ready on port 3000 within 45s.');
        process.exit(1);
      }
    } else if (!alreadyUp) {
      console.error(`❌ [FAIL] Target server at ${targetBase} is not reachable.`);
      process.exit(1);
    }

    const ok = await runVerification(targetBase);
    process.exit(ok ? 0 : 1);
  } finally {
    if (serverProc && serverProc.pid) {
      try {
        process.kill(-serverProc.pid, 'SIGTERM');
      } catch (e) {
        try {
          serverProc.kill('SIGTERM');
        } catch (_) {}
      }
    }
  }
})();
