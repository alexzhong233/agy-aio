// agy-fast lifecycle helpers: locate, inspect, install and uninstall the
// optional MCP acceleration plugin published by INK-Q/agy-fast. Releases are
// downloaded on demand and cached locally. Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  getPlatformInfo,
  atomicCopy,
  atomicWriteFile,
  chownToRealUser
} from '../platform.mjs';
import { getLatestRelease, downloadFile, extractZip } from '../net.mjs';
import { compareVersions } from '../version.mjs';

export const FAST_UPSTREAM_REPO = 'INK-Q/agy-fast';
export const FAST_PLUGIN_NAME = 'agy-fast';

const TAG_ARCHIVE_BASE_URL = 'https://github.com';
const DOWNLOAD_TIMEOUT_MS = 300000;
const CACHE_ZIP_NAME = 'source.zip';

function resolveInfo(platformInfo, env) {
  return platformInfo || getPlatformInfo({ env });
}

function platformOf(info) {
  return (info && (info.os || info.platform)) || process.platform;
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readPluginVersion(dir) {
  const manifest = readJsonSafe(path.join(dir, 'plugin.json'));
  return manifest && typeof manifest.version === 'string' && manifest.version
    ? manifest.version
    : null;
}

function isFastPackage(dir) {
  const manifest = readJsonSafe(path.join(dir, 'plugin.json'));
  return Boolean(manifest && manifest.name === FAST_PLUGIN_NAME);
}

function assertNotSymlink(target, label = 'Fast plugin destination') {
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

function assertNoSymlinks(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing symlink in Fast archive: ${target}`);
    }
    if (entry.isDirectory()) assertNoSymlinks(target);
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

// Copy the extracted tree without ever following a symlink, then swap it into
// place atomically so a failed install never leaves a half-written plugin.
function copyFastTree(sourceDir, destDir, platformInfo) {
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });

  for (const entry of entries) {
    const source = path.join(sourceDir, entry.name);
    const dest = path.join(destDir, entry.name);
    const stat = fs.lstatSync(source);

    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in Fast archive: ${source}`);
    }
    if (stat.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      fs.chmodSync(dest, stat.mode & 0o7777);
      copyFastTree(source, dest, platformInfo);
      chownToRealUser(dest, platformInfo);
      continue;
    }
    if (!stat.isFile()) continue;
    atomicCopy(source, dest, { mode: stat.mode & 0o7777, platformInfo });
  }
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function renameDirWithRetry(from, to) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return true;
    } catch (error) {
      const code = error && error.code;
      if (attempt < 7 && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) {
        sleepSync(80);
        continue;
      }
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'EXDEV') {
        return false;
      }
      throw error;
    }
  }
  return false;
}

function replaceFastDir(stageDir, pluginDir, info) {
  const backup = `${pluginDir}.agy-aio-backup.${process.pid}.${Date.now()}`;
  let movedBackup = false;
  try {
    if (fs.existsSync(pluginDir)) {
      assertNotSymlink(pluginDir);
      if (renameDirWithRetry(pluginDir, backup)) {
        movedBackup = true;
      } else {
        fs.rmSync(pluginDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      }
    }
    if (!renameDirWithRetry(stageDir, pluginDir)) {
      fs.mkdirSync(pluginDir, { recursive: true });
      copyFastTree(stageDir, pluginDir, info);
      fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
    }
    if (movedBackup) fs.rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    if (movedBackup && !fs.existsSync(pluginDir)) {
      try {
        fs.renameSync(backup, pluginDir);
      } catch {
        // Best effort: keep the backup rather than lose the previous plugin.
      }
    }
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
}

function setPluginEnabled(configPath, info) {
  assertNotSymlink(configPath, 'Fast config file');
  const config = readJsonSafe(configPath) || {};
  const rawPlugins = config.plugins;
  const plugins =
    rawPlugins && typeof rawPlugins === 'object' && !Array.isArray(rawPlugins)
      ? { ...rawPlugins }
      : {};
  const existing = plugins[FAST_PLUGIN_NAME];
  plugins[FAST_PLUGIN_NAME] = {
    ...(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}),
    enabled: true
  };
  atomicWriteFile(configPath, `${JSON.stringify({ ...config, plugins }, null, 2)}\n`, {
    platformInfo: info
  });
  return configPath;
}

function removePluginEntry(configPath, info) {
  assertNotSymlink(configPath, 'Fast config file');
  const config = readJsonSafe(configPath);
  const plugins = config && config.plugins;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return false;
  if (!Object.prototype.hasOwnProperty.call(plugins, FAST_PLUGIN_NAME)) return false;

  const next = { ...plugins };
  delete next[FAST_PLUGIN_NAME];
  atomicWriteFile(configPath, `${JSON.stringify({ ...config, plugins: next }, null, 2)}\n`, {
    platformInfo: info
  });
  return true;
}

function isPluginEnabledInConfig(configPath) {
  const config = readJsonSafe(configPath);
  const plugins = config && config.plugins;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return false;
  const entry = plugins[FAST_PLUGIN_NAME];
  if (entry && typeof entry === 'object') return entry.enabled === true;
  return entry === true;
}

export function getFastPaths({ pluginsDir, platformInfo, env = process.env } = {}) {
  const info = resolveInfo(platformInfo, env);
  const os = platformOf(info);
  const pluginsRoot =
    pluginsDir ||
    (env && env.AGY_AIO_PLUGINS_DIR) ||
    (env && env.AGY_CAPSULE_PLUGINS_DIR) ||
    path.join(info.realUserHome, '.gemini', 'config', 'plugins');
  const pluginDir = path.join(pluginsRoot, FAST_PLUGIN_NAME);
  const cacheRoot = path.join(info.dataDir, 'cache', 'fast');

  return {
    info,
    os,
    supported: os === 'win32' || os === 'darwin' || os === 'linux',
    pluginsRoot,
    pluginRoot: pluginsRoot,
    pluginDir,
    cacheRoot,
    configPath: path.join(path.dirname(pluginsRoot), 'config.json'),
    pluginJsonPath: path.join(pluginDir, 'plugin.json'),
    mcpConfigPath: path.join(pluginDir, 'mcp_config.json'),
    hooksPath: path.join(pluginDir, 'hooks.json'),
    mcpServerPath: path.join(pluginDir, 'dist', 'mcp-server.mjs'),
    sessionStartPath: path.join(pluginDir, 'dist', 'session-start.mjs')
  };
}

function listCacheZips(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter(entry => entry.isFile() && !entry.isSymbolicLink() && /\.zip$/i.test(entry.name))
    .map(entry => ({ name: entry.name, path: path.join(dir, entry.name) }));
}

function findLatestCachedFast(paths) {
  let entries;
  try {
    entries = fs.readdirSync(paths.cacheRoot, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const cacheDir = path.join(paths.cacheRoot, entry.name);
    const zips = listCacheZips(cacheDir);
    if (zips.length === 0) continue;
    candidates.push({ tag: entry.name, cacheDir, zips, zip: zips[0].path });
  }

  candidates.sort(
    (a, b) =>
      compareVersions(b.tag, a.tag) ?? b.tag.localeCompare(a.tag, 'en', { numeric: true })
  );
  return candidates[0] || null;
}

function findFastDir(root, maxDepth = 4) {
  if (!root || !fs.existsSync(root)) return null;
  if (isFastPackage(root)) return root;
  const nested = path.join(root, FAST_PLUGIN_NAME);
  if (isFastPackage(nested)) return nested;
  if (maxDepth <= 0) return null;

  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const found = findFastDir(path.join(root, entry.name), maxDepth - 1);
    if (found) return found;
  }
  return null;
}

function getNodeStatus() {
  const version = (process.versions && process.versions.node) || process.version || '';
  const cmp = compareVersions(version, '20.0.0');
  let nodeOk = cmp !== null ? cmp >= 0 : false;
  if (cmp === null) {
    const major = Number.parseInt(String(version).replace(/^v/, '').split('.')[0], 10);
    nodeOk = Number.isInteger(major) && major >= 20;
  }
  return { nodeVersion: version || null, nodeOk };
}

function detectRipgrep() {
  try {
    execFileSync('rg', ['--version'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000
    });
    return true;
  } catch {
    return false;
  }
}

export function getFastStatus({ pluginsDir, platformInfo, env = process.env } = {}) {
  const paths = getFastPaths({ pluginsDir, platformInfo, env });
  const files = {
    pluginJson: fs.existsSync(paths.pluginJsonPath),
    mcpConfig: fs.existsSync(paths.mcpConfigPath),
    hooks: fs.existsSync(paths.hooksPath),
    mcpServer: fs.existsSync(paths.mcpServerPath),
    sessionStart: fs.existsSync(paths.sessionStartPath)
  };
  const installed = Object.values(files).every(Boolean);
  const cached = findLatestCachedFast(paths);
  const { nodeVersion, nodeOk } = getNodeStatus();

  return {
    supported: paths.supported,
    os: paths.os,
    installed,
    ...files,
    version: installed ? readPluginVersion(paths.pluginDir) : null,
    cachedTag: cached ? cached.tag : null,
    nodeOk,
    nodeVersion,
    hasRipgrep: detectRipgrep(),
    enabledInConfig: isPluginEnabledInConfig(paths.configPath),
    pluginDir: paths.pluginDir,
    pluginRoot: paths.pluginRoot,
    cacheRoot: paths.cacheRoot,
    configPath: paths.configPath
  };
}

export async function installFast({
  pluginsDir,
  dryRun = false,
  platformInfo,
  env = process.env,
  releaseFetcher
} = {}) {
  const paths = getFastPaths({ pluginsDir, platformInfo, env });
  const info = paths.info;

  assertNotSymlink(paths.pluginDir);

  const cached = findLatestCachedFast(paths);
  let release = null;
  let fetchError = null;
  try {
    release = releaseFetcher
      ? await releaseFetcher()
      : await getLatestRelease(FAST_UPSTREAM_REPO, { env });
  } catch (error) {
    fetchError = error;
  }
  if (typeof release === 'string') release = { tag: release };

  let offline = false;
  if (!release && cached) {
    offline = true;
    release = { tag: cached.tag, source: 'cache' };
  }
  if (!release || !release.tag) {
    throw fetchError || new Error('无法获取 agy-fast 版本信息');
  }

  const tag = release.tag;
  const cacheDir = path.join(paths.cacheRoot, tag);
  const zipPath = path.join(cacheDir, CACHE_ZIP_NAME);
  const archiveUrl = `${TAG_ARCHIVE_BASE_URL}/${FAST_UPSTREAM_REPO}/archive/refs/tags/${encodeURIComponent(tag)}.zip`;
  const plan = {
    supported: paths.supported,
    os: paths.os,
    tag,
    offline,
    cachedTag: cached ? cached.tag : null,
    pluginDir: paths.pluginDir,
    configPath: paths.configPath,
    cacheRoot: paths.cacheRoot,
    archiveUrl
  };

  if (dryRun) return { installed: false, dryRun: true, ...plan };

  let sourceZip = zipPath;
  if (!fs.existsSync(sourceZip)) {
    if (offline && cached) {
      sourceZip = cached.zip;
    } else {
      fs.mkdirSync(cacheDir, { recursive: true });
      await downloadFile(archiveUrl, zipPath, { timeoutMs: DOWNLOAD_TIMEOUT_MS, env });
    }
  }

  const extractedDir = path.join(cacheDir, 'extracted');
  fs.rmSync(extractedDir, { recursive: true, force: true });
  await extractZip(sourceZip, extractedDir);

  assertNoSymlinks(extractedDir);
  const packageDir = findFastDir(extractedDir);
  if (!packageDir) {
    throw new Error(`Could not find ${FAST_PLUGIN_NAME}/plugin.json in ${archiveUrl}`);
  }
  if (!fs.existsSync(path.join(packageDir, 'dist', 'mcp-server.mjs'))) {
    throw new Error(`Fast package is missing dist/mcp-server.mjs: ${packageDir}`);
  }
  const version = readPluginVersion(packageDir);

  fs.mkdirSync(paths.pluginRoot, { recursive: true });
  const stageDir = path.join(cacheDir, `.stage-${process.pid}-${Date.now()}`);
  try {
    copyFastTree(packageDir, stageDir, info);
    chownTree(stageDir, info);
    replaceFastDir(stageDir, paths.pluginDir, info);
    chownTree(paths.pluginRoot, info);
    chownTree(paths.pluginDir, info);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  setPluginEnabled(paths.configPath, info);
  const { nodeVersion, nodeOk } = getNodeStatus();

  return {
    installed: true,
    ...plan,
    method: offline ? 'cache' : 'online',
    version,
    nodeVersion,
    nodeOk,
    hasRipgrep: detectRipgrep(),
    sourceZip
  };
}

export function uninstallFast({
  pluginsDir,
  clearCache = false,
  dryRun = false,
  platformInfo,
  env = process.env
} = {}) {
  const paths = getFastPaths({ pluginsDir, platformInfo, env });
  const info = paths.info;

  assertNotSymlink(paths.pluginDir);
  const installed = fs.existsSync(paths.pluginDir);

  if (dryRun) {
    return {
      removed: false,
      dryRun: true,
      alreadyAbsent: !installed,
      cacheCleared: false,
      configUpdated: false,
      pluginDir: paths.pluginDir,
      cacheRoot: paths.cacheRoot
    };
  }

  if (installed) fs.rmSync(paths.pluginDir, { recursive: true, force: true });
  const configUpdated = removePluginEntry(paths.configPath, info);

  let cacheCleared = false;
  if (clearCache) {
    assertNotSymlink(paths.cacheRoot, 'Fast cache directory');
    fs.rmSync(paths.cacheRoot, { recursive: true, force: true });
    cacheCleared = true;
  }

  return {
    removed: installed,
    alreadyAbsent: !installed,
    cacheCleared,
    configUpdated,
    pluginDir: paths.pluginDir,
    cacheRoot: paths.cacheRoot
  };
}
