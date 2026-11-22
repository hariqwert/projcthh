#!/usr/bin/env node
/**
 * Stalker Pro 2.0 — Architecture & Specification Compliance Validator
 * Validates adherence to AGENTS.md, Pure Stream Playlists, Zero Local Device Cache policy,
 * JSON schema integrity, and core application file structure.
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
let failures = 0;
let checks = 0;

function pass(msg) {
  checks++;
  console.log(`✅ [PASS] ${msg}`);
}

function fail(msg) {
  checks++;
  failures++;
  console.error(`❌ [FAIL] ${msg}`);
}

console.log('==============================================================');
console.log('🛡️  Stalker Pro 2.0 — CI Architecture & Spec Validator');
console.log('==============================================================\n');

// 1. Validate Required Core Files
const requiredFiles = [
  'server.ts',
  'package.json',
  'tsconfig.json',
  'metadata.json',
  'manifest.json',
  'AGENTS.md',
  'src/proxy.ts',
  'src/stalkerAPI.ts',
  'src/routes/admin.ts',
  'src/routes/sportsM3u.ts',
  'consumet.html',
  'hero.html',
  'offline.html',
  'subway.html',
  'sw.js',
  'public/sw.js',
  'protected_admin/hari.html',
  'protected_admin/hari.js'
];

for (const relPath of requiredFiles) {
  const fullPath = path.join(ROOT, relPath);
  if (fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0) {
    pass(`Core file present: ${relPath}`);
  } else {
    fail(`Missing or empty core file: ${relPath}`);
  }
}

// 2. Validate JSON Configuration & Catalog Files
const jsonFiles = [
  'package.json',
  'tsconfig.json',
  'metadata.json',
  'manifest.json',
  'assets/channels.json'
];

for (const relPath of jsonFiles) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    fail(`JSON file missing: ${relPath}`);
    continue;
  }
  try {
    JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    pass(`Valid JSON syntax: ${relPath}`);
  } catch (err) {
    fail(`Invalid JSON in ${relPath}: ${err.message}`);
  }
}

// 3. Validate AGENTS.md Cardinal Rule: Pure Stream Playlists (.m3u)
// Streams in .m3u playlists MUST NEVER point to HTML embed URLs (e.g. /player/..., aioplayer.html, .html)
const m3uDirs = ['assets', 'data'];
const forbiddenHtmlPatterns = [/\/player\//i, /aioplayer\.html/i, /\.html(\?|$)/i];
let m3uCheckedCount = 0;

for (const dir of m3uDirs) {
  const fullDir = path.join(ROOT, dir);
  if (!fs.existsSync(fullDir)) continue;
  const entries = fs.readdirSync(fullDir);
  for (const entry of entries) {
    if (!entry.endsWith('.m3u') && !entry.endsWith('.m3u8')) continue;
    const filePath = path.join(fullDir, entry);
    if (!fs.statSync(filePath).isFile()) continue;
    const content = fs.readFileSync(filePath, 'utf8').trim();
    if (!content) continue;

    m3uCheckedCount++;
    const lines = content.split(/\r?\n/);
    if (!lines[0].startsWith('#EXTM3U')) {
      fail(`Playlist ${dir}/${entry} is missing #EXTM3U header`);
      continue;
    }

    let htmlEmbedViolations = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('#')) continue;
      for (const pat of forbiddenHtmlPatterns) {
        if (pat.test(line)) {
          htmlEmbedViolations++;
          console.error(`   ↳ Violation in ${dir}/${entry}:${i + 1} -> ${line.slice(0, 120)}`);
        }
      }
    }

    if (htmlEmbedViolations === 0) {
      pass(`Pure stream playlist verified: ${dir}/${entry}`);
    } else {
      fail(`Playlist ${dir}/${entry} contains ${htmlEmbedViolations} forbidden HTML embed URL(s)`);
    }
  }
}

if (m3uCheckedCount === 0) {
  fail('No .m3u playlists found to validate in assets/ or data/');
}

// 4. Validate Zero Local Device Cache Policy in Service Workers & Server
const swFiles = ['sw.js', 'public/sw.js', 'public/arvio/sw.js'].filter(f => fs.existsSync(path.join(ROOT, f)));
for (const swRel of swFiles) {
  const swContent = fs.readFileSync(path.join(ROOT, swRel), 'utf8');
  if (swContent.includes('cache.put(') || swContent.includes('cache.addAll(')) {
    fail(`Service worker ${swRel} contains forbidden CacheStorage caching calls (cache.put / cache.addAll)`);
  } else if (swContent.includes('caches.delete') && swContent.includes('unregister')) {
    pass(`Service worker ${swRel} enforces cache cleanup & self-unregistration`);
  } else {
    fail(`Service worker ${swRel} is missing cache cleanup or unregistration logic`);
  }
}

const serverContent = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
if (
  serverContent.includes('no-store, no-cache, must-revalidate, private, max-age=0') &&
  serverContent.includes('export function isLockExemptPath')
) {
  pass('server.ts enforces strict no-store cache headers and exports isLockExemptPath()');
} else {
  fail('server.ts is missing strict no-store cache headers or isLockExemptPath()');
}

console.log('\n==============================================================');
if (failures > 0) {
  console.error(`💥 Validation failed with ${failures} error(s) out of ${checks} checks.`);
  process.exit(1);
} else {
  console.log(`🎉 All ${checks} architectural & specification checks passed!`);
  process.exit(0);
}
