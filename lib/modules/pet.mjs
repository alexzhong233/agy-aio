// antigravity-pet lifecycle helpers: locate, inspect, install, launch and
// uninstall the desktop-pet plugin shipped by Wlaeg/antigravity-pet.
// Releases are downloaded on demand and cached locally. Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { getPlatformInfo, atomicCopy, chownToRealUser } from '../platform.mjs';
import { getLatestRelease, downloadFile, extractZip } from '../net.mjs';
import { compareVersions } from '../version.mjs';

export const PET_UPSTREAM_REPO = 'Wlaeg/antigravity-pet';
export const PET_PLUGIN_NAME = 'antigravity-pet';

const WIN_EXE_NAME = 'AntigravityPet.exe';
const MAC_APP_NAME = 'AntigravityPet.app';
const MAC_PROCESS_PATTERN = 'AntigravityPet.app/Contents/MacOS/AntigravityPet';
const USER_DATA_DIR_NAME = '.antigravity-pet';
const DOWNLOAD_TIMEOUT_MS = 300000;
const RELEASES_BASE_URL = 'https://github.com';

function platformOf(info) {
  return (info && (info.os || info.platform)) || process.platform;
}

function readPluginVersion(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
    return typeof manifest.version === 'string' && manifest.version ? manifest.version : null;
  } catch {
    return null;
  }
}

function assertNotSymlink(target, label = 'Pet plugin destination') {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`${label} is a symlink: ${target}`);
  }
}

function chownTree(target, platformInfo) {
  chownToRealUser(target, platformInfo);
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return;
  }
  if (!stat.isDirectory()) return;

  let entries;
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    chownTree(path.join(target, entry.name), platformInfo);
  }
}

// Replicates the source tree without following symlinks, so a malicious or
// broken archive cannot make us write outside the plugin directory.
function copyPetTree(sourceDir, destDir, platformInfo) {
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });

  for (const entry of entries) {
    const source = path.join(sourceDir, entry.name);
    const dest = path.join(destDir, entry.name);
    const stat = fs.lstatSync(source);

    if (stat.isSymbolicLink()) {
      try {
        fs.rmSync(dest, { recursive: true, force: true });
      } catch {
        // The destination may not exist yet.
      }
      fs.symlinkSync(fs.readlinkSync(source), dest);
      continue;
    }

    if (stat.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      fs.chmodSync(dest, stat.mode & 0o7777);
      copyPetTree(source, dest, platformInfo);
      chownToRealUser(dest, platformInfo);
      continue;
    }

    atomicCopy(source, dest, { mode: stat.mode & 0o7777, platformInfo });
  }
}

export function getPetPaths({ pluginsDir, platformInfo, env = process.env } = {}) {
  const info = platformInfo || getPlatformInfo({ env });
  const os = platformOf(info);
  const pluginsRoot =
    pluginsDir ||
    (env && env.AGY_CAPSULE_PLUGINS_DIR) ||
    path.join(info.realUserHome, '.gemini', 'config', 'plugins');
  const pluginDir = path.join(pluginsRoot, PET_PLUGIN_NAME);
  const cacheRoot = path.join(info.dataDir, 'cache', 'pet');
  const appDir = path.join(pluginDir, 'app');

  let binaryPath = null;
  let shortcutHint = null;
  if (os === 'win32') {
    binaryPath = path.join(appDir, WIN_EXE_NAME);
    shortcutHint = 'Win + Alt + P';
  } else if (os === 'darwin') {
    binaryPath = path.join(appDir, MAC_APP_NAME);
    shortcutHint = '⌥ + ⌘ + P';
  }

  return {
    info,
    os,
    supported: os === 'win32' || os === 'darwin',
    pluginsRoot,
    pluginRoot: pluginsRoot,
    pluginDir,
    appDir,
    cacheRoot,
    binaryPath,
    shortcutHint,
    userDataDir: path.join(info.realUserHome, USER_DATA_DIR_NAME)
  };
}

function listZipFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const zips = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!/\.zip$/i.test(entry.name)) continue;
    zips.push({ name: entry.name, path: path.join(dir, entry.name) });
  }
  return zips;
}

function findLatestCachedPet(paths) {
  let entries;
  try {
    entries = fs.readdirSync(paths.cacheRoot, { withFileTypes: true }).filter(
      entry => entry.isDirectory() && !entry.isSymbolicLink()
    );
  } catch {
    return null;
  }

  const candidates = [];
  for (const entry of entries) {
    const cacheDir = path.join(paths.cacheRoot, entry.name);
    const zips = listZipFiles(cacheDir);
    if (zips.length === 0) continue;
    candidates.push({ tag: entry.name, cacheDir, zips });
  }

  candidates.sort(
    (a, b) =>
      compareVersions(b.tag, a.tag) ?? b.tag.localeCompare(a.tag, 'en', { numeric: true })
  );
  return candidates[0] || null;
}

function matchZipAssets(assets, os) {
  const zips = (Array.isArray(assets) ? assets : []).filter(
    asset => asset && typeof asset.name === 'string' && /\.zip$/i.test(asset.name)
  );
  const generic =
    zips.find(asset => /^antigravity-pet-.*\.zip$/i.test(asset.name)) || zips[0] || null;
  const mac = os === 'darwin' ? zips.find(asset => /macos/i.test(asset.name)) || null : null;
  return { generic, mac, zips };
}

function resolveZipPath(cacheDir, asset, cached) {
  if (!asset) return null;
  const local = path.join(cacheDir, asset.name);
  if (fs.existsSync(local)) return local;
  if (cached) {
    const match = cached.zips.find(zip => zip.name === asset.name);
    if (match) return match.path;
  }
  return null;
}

async function ensureZip({ cacheDir, asset, cached, tag, env }) {
  const existing = resolveZipPath(cacheDir, asset, cached);
  if (existing) return existing;

  const url =
    asset.url ||
    `${RELEASES_BASE_URL}/${PET_UPSTREAM_REPO}/releases/download/${encodeURIComponent(tag)}/${asset.name}`;
  const dest = path.join(cacheDir, asset.name);
  await downloadFile(url, dest, { timeoutMs: DOWNLOAD_TIMEOUT_MS, env });
  return dest;
}

async function extractPetZip(zipPath, destDir, os) {
  fs.mkdirSync(destDir, { recursive: true });
  if (os === 'darwin') {
    // ditto preserves the resource forks and symlinks used by .app bundles.
    try {
      execFileSync('ditto', ['-x', '-k', zipPath, destDir], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 180000
      });
      return;
    } catch {
      // Fall back to net.mjs extractZip.
    }
  }
  await extractZip(zipPath, destDir);
}

function findPackageDir(root, maxDepth = 4) {
  if (!root || !fs.existsSync(root)) return null;
  if (fs.existsSync(path.join(root, 'plugin.json'))) return root;
  if (maxDepth <= 0) return null;

  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findPackageDir(path.join(root, entry.name), maxDepth - 1);
    if (found) return found;
  }
  return null;
}

function findNamedEntry(root, name, maxDepth = 5) {
  if (!root || !fs.existsSync(root)) return null;
  if (path.basename(root) === name) return root;
  if (maxDepth <= 0) return null;

  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const found = findNamedEntry(path.join(root, entry.name), name, maxDepth - 1);
    if (found) return found;
  }
  return null;
}

function isPetRunning(paths) {
  if (paths.os === 'darwin') {
    try {
      execFileSync('pgrep', ['-f', MAC_PROCESS_PATTERN], {
        stdio: 'ignore',
        timeout: 5000
      });
      return true;
    } catch {
      return false;
    }
  }
  if (paths.os === 'win32') {
    try {
      const output = execFileSync(
        'tasklist',
        ['/FI', `IMAGENAME eq ${WIN_EXE_NAME}`, '/NH'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 5000
        }
      );
      return /antigravitypet\.exe/i.test(output);
    } catch {
      return false;
    }
  }
  return false;
}

function stopPetProcess(paths, { dryRun = false } = {}) {
  if (!isPetRunning(paths)) return false;
  if (dryRun) return true;

  if (paths.os === 'darwin') {
    try {
      execFileSync('pkill', ['-f', MAC_PROCESS_PATTERN], {
        stdio: 'ignore',
        timeout: 5000
      });
    } catch {
      // Process may already have exited.
    }
  } else if (paths.os === 'win32') {
    try {
      execFileSync('taskkill', ['/F', '/IM', WIN_EXE_NAME], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 8000
      });
    } catch {
      // Process may already have exited.
    }
  }
  return true;
}

export function getPetStatus({
  pluginsDir,
  platformInfo,
  env = process.env,
  skipProcessCheck = false
} = {}) {
  const paths = getPetPaths({ pluginsDir, platformInfo, env });
  const result = {
    supported: paths.supported,
    os: paths.os,
    installed: false,
    version: null,
    cachedTag: null,
    running: false,
    pluginDir: paths.pluginDir,
    binaryReady: false,
    shortcutHint: paths.shortcutHint
  };

  if (!paths.supported) return result;

  const installed = fs.existsSync(paths.pluginDir);
  const cached = findLatestCachedPet(paths);
  const binaryReady = fs.existsSync(paths.binaryPath);

  return {
    ...result,
    installed,
    version: installed ? readPluginVersion(paths.pluginDir) : null,
    cachedTag: cached ? cached.tag : null,
    running: installed && binaryReady && !skipProcessCheck ? isPetRunning(paths) : false,
    binaryReady
  };
}

export async function installPet({
  pluginsDir,
  dryRun = false,
  launch = false,
  platformInfo,
  env = process.env,
  releaseFetcher
} = {}) {
  const paths = getPetPaths({ pluginsDir, platformInfo, env });
  const info = paths.info;

  if (!paths.supported) {
    return {
      installed: false,
      skipped: true,
      supported: false,
      os: paths.os,
      reason: 'unsupported-platform'
    };
  }

  assertNotSymlink(paths.pluginDir);

  const cached = findLatestCachedPet(paths);
  let release = null;
  let fetchError = null;
  try {
    release = releaseFetcher
      ? await releaseFetcher()
      : await getLatestRelease(PET_UPSTREAM_REPO, { env });
  } catch (error) {
    fetchError = error;
  }

  let offline = false;
  if (!release && cached) {
    offline = true;
    release = {
      tag: cached.tag,
      assets: cached.zips.map(zip => ({ name: zip.name })),
      source: 'cache'
    };
  }
  if (!release) throw fetchError || new Error('无法获取 antigravity-pet 版本信息');

  const tag = release.tag || null;
  const { generic, mac } = matchZipAssets(release.assets, paths.os);
  const plan = {
    supported: true,
    os: paths.os,
    tag,
    offline,
    cachedTag: cached ? cached.tag : null,
    pluginDir: paths.pluginDir,
    binaryPath: paths.binaryPath,
    binaryReady: fs.existsSync(paths.binaryPath),
    shortcutHint: paths.shortcutHint
  };

  if (dryRun) {
    return { installed: false, dryRun: true, ...plan };
  }

  if (!generic && !mac) {
    throw new Error(`Release ${tag || 'unknown'} of ${PET_UPSTREAM_REPO} has no zip asset`);
  }

  const cacheDir = path.join(paths.cacheRoot, tag || 'unknown');
  fs.mkdirSync(cacheDir, { recursive: true });
  const extractedDir = path.join(cacheDir, 'extracted');
  const macExtractedDir = path.join(cacheDir, 'extracted-macos');

  let packageDir = null;
  if (generic) {
    const genericZip = await ensureZip({ cacheDir, asset: generic, cached, tag, env });
    fs.rmSync(extractedDir, { recursive: true, force: true });
    await extractPetZip(genericZip, extractedDir, paths.os);
    packageDir = findPackageDir(extractedDir);
  }

  let macApp = null;
  if (paths.os === 'darwin') {
    if (mac) {
      const macZip = await ensureZip({ cacheDir, asset: mac, cached, tag, env });
      fs.rmSync(macExtractedDir, { recursive: true, force: true });
      await extractPetZip(macZip, macExtractedDir, paths.os);
      macApp = findNamedEntry(macExtractedDir, MAC_APP_NAME);
      if (!packageDir) packageDir = findPackageDir(macExtractedDir);
    }
    // Some releases bundle the .app inside the generic zip instead.
    if (!macApp) macApp = findNamedEntry(extractedDir, MAC_APP_NAME);
    if (!macApp) throw new Error(`Release ${tag || 'unknown'} is missing ${MAC_APP_NAME}`);
  }

  if (!packageDir) packageDir = generic ? extractedDir : null;
  if (!packageDir) {
    throw new Error(
      `Could not find plugin files in ${PET_UPSTREAM_REPO} release ${tag || 'unknown'}`
    );
  }

  const version = readPluginVersion(packageDir);
  stopPetProcess(paths);

  fs.rmSync(paths.pluginDir, { recursive: true, force: true });
  fs.mkdirSync(paths.pluginDir, { recursive: true });
  copyPetTree(packageDir, paths.pluginDir, info);

  if (macApp) {
    const destApp = paths.binaryPath;
    fs.mkdirSync(path.dirname(destApp), { recursive: true });
    fs.rmSync(destApp, { recursive: true, force: true });
    copyPetTree(macApp, destApp, info);
    try {
      execFileSync('xattr', ['-dr', 'com.apple.quarantine', destApp], {
        stdio: 'ignore',
        timeout: 30000
      });
    } catch {
      // Quarantine attribute may not exist.
    }
  } else if (paths.os === 'win32' && !fs.existsSync(paths.binaryPath)) {
    const exe = findNamedEntry(extractedDir, WIN_EXE_NAME);
    if (exe) {
      fs.mkdirSync(path.dirname(paths.binaryPath), { recursive: true });
      atomicCopy(exe, paths.binaryPath, { mode: 0o755, platformInfo: info });
    }
  }

  chownTree(paths.pluginsRoot, info);
  chownTree(paths.pluginDir, info);

  const launchResult = launch
    ? launchPet({ pluginsDir, platformInfo: info, env })
    : null;

  return {
    installed: true,
    ...plan,
    version,
    binaryReady: fs.existsSync(paths.binaryPath),
    launched: Boolean(launchResult && launchResult.launched)
  };
}

export function launchPet({
  pluginsDir,
  platformInfo,
  env = process.env,
  dryRun = false
} = {}) {
  const paths = getPetPaths({ pluginsDir, platformInfo, env });

  if (!paths.supported) {
    return {
      launched: false,
      skipped: true,
      supported: false,
      os: paths.os,
      reason: 'unsupported-platform'
    };
  }

  const binaryReady = fs.existsSync(paths.binaryPath);
  const common = {
    supported: true,
    os: paths.os,
    binaryPath: paths.binaryPath,
    binaryReady,
    shortcutHint: paths.shortcutHint
  };

  if (dryRun) return { launched: false, dryRun: true, ...common };
  if (!binaryReady) return { launched: false, reason: 'binary-missing', ...common };

  try {
    if (paths.os === 'darwin') {
      const child = spawn('open', [paths.binaryPath], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn(paths.binaryPath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.on('error', () => {});
      child.unref();
    }
    return { launched: true, detached: true, ...common };
  } catch (error) {
    return {
      launched: false,
      error: error && error.message ? error.message : String(error),
      ...common
    };
  }
}

export function uninstallPet({
  pluginsDir,
  dryRun = false,
  platformInfo,
  env = process.env
} = {}) {
  const paths = getPetPaths({ pluginsDir, platformInfo, env });

  if (!paths.supported) {
    return {
      removed: false,
      skipped: true,
      supported: false,
      os: paths.os,
      reason: 'unsupported-platform'
    };
  }

  const installed = fs.existsSync(paths.pluginDir);
  const common = {
    supported: true,
    os: paths.os,
    pluginDir: paths.pluginDir,
    userDataDir: paths.userDataDir,
    userDataPreserved: fs.existsSync(paths.userDataDir)
  };

  if (dryRun) {
    return { removed: false, dryRun: true, alreadyAbsent: !installed, ...common };
  }

  stopPetProcess(paths);
  assertNotSymlink(paths.pluginDir);
  if (!fs.existsSync(paths.pluginDir)) {
    return { removed: false, alreadyAbsent: true, ...common };
  }

  fs.rmSync(paths.pluginDir, { recursive: true, force: true });
  return { removed: true, alreadyAbsent: false, ...common };
}
