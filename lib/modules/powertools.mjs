// agy-powertools lifecycle helpers: locate, inspect, install and uninstall the
// agy-powertools plugin shipped by WhiteBr1ck/agy-powertools. Releases are
// downloaded on demand and cached locally. Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { getPlatformInfo, atomicCopy, atomicWriteFile, chownToRealUser } from '../platform.mjs';
import { getLatestRelease, downloadFile, extractZip } from '../net.mjs';
import { compareVersions } from '../version.mjs';

export const POWERTOOLS_UPSTREAM_REPO = 'WhiteBr1ck/agy-powertools';
export const POWERTOOLS_PLUGIN_NAME = 'agy-powertools';

const MIN_NODE_VERSION = '22.13.0';
const DOWNLOAD_TIMEOUT_MS = 300000;
const RELEASES_BASE_URL = 'https://github.com';
const SETTINGS_SUMMARY_KEYS = [
  'enabled',
  'language',
  'efficientIO',
  'stageUpdates',
  'compact',
  'proxyEnabled'
];

function platformOf(info) {
  return (info && (info.os || info.platform)) || process.platform;
}

function samePath(left, right, os) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return os === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function nodeVersionOf(nodeVersion) {
  if (nodeVersion !== undefined && nodeVersion !== null) return String(nodeVersion);
  return String((process.versions && process.versions.node) || '');
}

function isNodeOk(nodeVersion) {
  const cmp = compareVersions(nodeVersionOf(nodeVersion), MIN_NODE_VERSION);
  return cmp !== null && cmp >= 0;
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readPluginManifest(dir) {
  return readJsonSafe(path.join(dir, 'plugin.json'));
}

function readPluginVersion(dir) {
  const manifest = readPluginManifest(dir);
  return manifest && typeof manifest.version === 'string' && manifest.version
    ? manifest.version
    : null;
}

function isPowertoolsManifest(dir) {
  const manifest = readPluginManifest(dir);
  return Boolean(manifest && manifest.name === POWERTOOLS_PLUGIN_NAME);
}

function summarizeSettings(settingsPath) {
  const parsed = readJsonSafe(settingsPath);
  const summary = {};
  for (const key of SETTINGS_SUMMARY_KEYS) {
    const value = parsed && parsed[key];
    summary[key] =
      value === undefined || value === null || typeof value === 'object' ? null : value;
  }
  return summary;
}

function assertNotSymlink(target, label = 'Powertools destination') {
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
function copyPowertoolsTree(sourceDir, destDir, platformInfo) {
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
      copyPowertoolsTree(source, dest, platformInfo);
      chownToRealUser(dest, platformInfo);
      continue;
    }

    atomicCopy(source, dest, { mode: stat.mode & 0o7777, platformInfo });
  }
}

function enableInConfig(paths, info) {
  assertNotSymlink(paths.configPath, 'Powertools plugin config');
  const config = readJsonSafe(paths.configPath) || {};
  const existing =
    config.plugins && typeof config.plugins === 'object' && !Array.isArray(config.plugins)
      ? config.plugins
      : {};
  const self =
    existing[POWERTOOLS_PLUGIN_NAME] && typeof existing[POWERTOOLS_PLUGIN_NAME] === 'object'
      ? existing[POWERTOOLS_PLUGIN_NAME]
      : {};
  config.plugins = {
    ...existing,
    [POWERTOOLS_PLUGIN_NAME]: { ...self, enabled: true }
  };
  atomicWriteFile(paths.configPath, `${JSON.stringify(config, null, 2)}\n`, {
    platformInfo: info
  });
  chownToRealUser(paths.configPath, info);
  return paths.configPath;
}

function runUpstreamScript(scriptPath, args, { cwd, info, env }) {
  try {
    return execFileSync(process.execPath, [scriptPath, ...args], {
      cwd,
      env: { ...process.env, ...(env || {}) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024
    });
  } catch (error) {
    const detail = error && error.stderr ? String(error.stderr).trim() : '';
    throw new Error(
      `agy-powertools upstream script failed (${path.basename(scriptPath)})${detail ? `: ${detail}` : ''}`
    );
  }
}

export function getPowertoolsPaths({
  pluginsDir,
  pluginsRoot,
  platformInfo,
  env = process.env
} = {}) {
  const info = platformInfo || getPlatformInfo({ env });
  const os = platformOf(info);
  const home = info.realUserHome;
  const defaultPluginsRoot = path.join(home, '.gemini', 'config', 'plugins');
  const root =
    pluginsDir ||
    pluginsRoot ||
    (env && env.AGY_AIO_PLUGINS_DIR) ||
    (env && env.AGY_CAPSULE_PLUGINS_DIR) ||
    defaultPluginsRoot;
  const pluginsRootResolved = path.resolve(root);
  const pluginDir = path.join(pluginsRootResolved, POWERTOOLS_PLUGIN_NAME);
  const settingsDir = path.join(
    home,
    '.gemini',
    'antigravity',
    'plugin_data',
    POWERTOOLS_PLUGIN_NAME
  );

  return {
    info,
    os,
    pluginRoot: pluginsRootResolved,
    pluginsRoot: pluginsRootResolved,
    defaultPluginsRoot,
    isDefaultPluginsRoot: samePath(pluginsRootResolved, defaultPluginsRoot, os),
    pluginDir,
    pluginJsonPath: path.join(pluginDir, 'plugin.json'),
    cacheRoot: path.join(info.dataDir, 'cache', 'powertools'),
    settingsDir,
    settingsPath: path.join(settingsDir, 'settings.json'),
    configPath: path.join(path.dirname(pluginsRootResolved), 'config.json'),
    installerPath: path.join(pluginDir, 'scripts', 'install.mjs'),
    uninstallerPath: path.join(pluginDir, 'scripts', 'uninstall.mjs'),
    supported: true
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

function findPowertoolsPackageDir(root, maxDepth = 4) {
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
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const found = findPowertoolsPackageDir(path.join(root, entry.name), maxDepth - 1);
    if (found) return found;
  }
  return null;
}

function findLatestCachedPowertools(paths) {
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
    const dir = findPowertoolsPackageDir(path.join(cacheDir, 'extracted'));
    if (zips.length === 0 && !dir) continue;
    candidates.push({ tag: entry.name, cacheDir, zips, dir });
  }

  candidates.sort(
    (a, b) =>
      compareVersions(b.tag, a.tag) ?? b.tag.localeCompare(a.tag, 'en', { numeric: true })
  );
  return candidates[0] || null;
}

function osPattern(os) {
  if (os === 'win32') return /win(32|dows)?/i;
  if (os === 'darwin') return /mac|darwin|osx|apple/i;
  if (os === 'linux') return /linux/i;
  return /(win32|windows|mac|darwin|linux)/i;
}

function chooseAsset(release, os) {
  const zips = (Array.isArray(release && release.assets) ? release.assets : []).filter(
    asset => asset && typeof asset.name === 'string' && /\.zip$/i.test(asset.name)
  );
  const pattern = osPattern(os);
  const named = zips.filter(asset => /^agy-powertools-.*\.zip$/i.test(asset.name));
  const specific = named.find(asset => pattern.test(asset.name)) || named[0] || null;
  if (specific) return specific;

  if (release && release.zipballUrl) {
    const tag =
      typeof release.tag === 'string' && release.tag
        ? release.tag.replace(/[^A-Za-z0-9._-]/g, '_')
        : 'source';
    return { name: `${tag}.zip`, url: release.zipballUrl };
  }

  return zips.find(asset => pattern.test(asset.name)) || zips[0] || null;
}

async function ensureZip({ cacheDir, asset, cached, tag, env }) {
  if (!asset) return null;
  const local = path.join(cacheDir, asset.name);
  if (fs.existsSync(local)) return local;
  if (cached) {
    const match = cached.zips.find(zip => zip.name === asset.name);
    if (match) return match.path;
  }

  const url =
    asset.url ||
    `${RELEASES_BASE_URL}/${POWERTOOLS_UPSTREAM_REPO}/releases/download/${encodeURIComponent(tag || '')}/${asset.name}`;
  await downloadFile(url, local, { timeoutMs: DOWNLOAD_TIMEOUT_MS, env });
  return local;
}

function validatePackageDir(packageDir) {
  const manifest = readPluginManifest(packageDir);
  if (!manifest) {
    throw new Error(`agy-powertools release is missing a valid plugin.json: ${packageDir}`);
  }
  if (manifest.name && manifest.name !== POWERTOOLS_PLUGIN_NAME) {
    throw new Error(
      `Unexpected plugin name in agy-powertools release: ${manifest.name} (expected ${POWERTOOLS_PLUGIN_NAME})`
    );
  }
  return manifest;
}

function removeSettingsSafe(settingsPath) {
  try {
    const stat = fs.lstatSync(settingsPath);
    if (stat.isFile() || stat.isSymbolicLink()) {
      fs.unlinkSync(settingsPath);
      return true;
    }
  } catch {
    // The settings file may not exist.
  }
  return false;
}

function clearCacheSafe(cacheRoot) {
  if (!fs.existsSync(cacheRoot)) return false;
  assertNotSymlink(cacheRoot, 'Powertools cache directory');
  fs.rmSync(cacheRoot, { recursive: true, force: true });
  return true;
}

export function getPowertoolsStatus({
  pluginsDir,
  pluginsRoot,
  platformInfo,
  env = process.env,
  nodeVersion
} = {}) {
  const paths = getPowertoolsPaths({ pluginsDir, pluginsRoot, platformInfo, env });
  const installed = isPowertoolsManifest(paths.pluginDir);
  const cached = findLatestCachedPowertools(paths);
  const settingsExists = fs.existsSync(paths.settingsPath);

  const summary = summarizeSettings(paths.settingsPath);

  return {
    supported: true,
    os: paths.os,
    platform: paths.os,
    installed,
    pluginDirExists: fs.existsSync(paths.pluginDir),
    version: installed ? readPluginVersion(paths.pluginDir) : null,
    cachedTag: cached ? cached.tag : null,
    nodeOk: isNodeOk(nodeVersion),
    nodeVersion: nodeVersionOf(nodeVersion),
    pluginRoot: paths.pluginRoot,
    pluginsRoot: paths.pluginsRoot,
    pluginDir: paths.pluginDir,
    pluginJsonPath: paths.pluginJsonPath,
    cacheRoot: paths.cacheRoot,
    settingsPath: paths.settingsPath,
    settingsExists,
    settings: summary,
    settingsSummary: summary,
    configPath: paths.configPath,
    installerPath: paths.installerPath,
    uninstallerPath: paths.uninstallerPath,
    isDefaultPluginsRoot: paths.isDefaultPluginsRoot
  };
}

export async function installPowertools({
  pluginsDir,
  pluginsRoot,
  dryRun = false,
  skipUpstreamInstaller = false,
  platformInfo,
  env = process.env,
  releaseFetcher,
  nodeVersion
} = {}) {
  const paths = getPowertoolsPaths({ pluginsDir, pluginsRoot, platformInfo, env });
  const info = paths.info;
  const nodeOk = isNodeOk(nodeVersion);

  assertNotSymlink(paths.pluginDir, 'Powertools plugin destination');
  assertNotSymlink(paths.configPath, 'Powertools plugin config');

  const cached = findLatestCachedPowertools(paths);
  let release = null;
  let fetchError = null;
  try {
    release = releaseFetcher
      ? await releaseFetcher()
      : await getLatestRelease(POWERTOOLS_UPSTREAM_REPO, { env });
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
  if (!release) throw fetchError || new Error('无法获取 agy-powertools 版本信息');

  const tag = release.tag || null;
  const asset = chooseAsset(release, paths.os);
  const cacheDir = path.join(paths.cacheRoot, tag || 'unknown');
  const extractedDir = path.join(cacheDir, 'extracted');
  const stagedScript = path.join(extractedDir, 'scripts', 'install.mjs');
  const canUseUpstream =
    paths.isDefaultPluginsRoot &&
    nodeOk &&
    !skipUpstreamInstaller &&
    (fs.existsSync(stagedScript) || fs.existsSync(paths.installerPath));

  const plan = {
    supported: true,
    os: paths.os,
    tag,
    offline,
    cachedTag: cached ? cached.tag : null,
    asset: asset ? asset.name : null,
    nodeOk,
    isDefaultPluginsRoot: paths.isDefaultPluginsRoot,
    skipUpstreamInstaller: Boolean(skipUpstreamInstaller),
    method: canUseUpstream ? 'upstream-installer' : 'direct-copy',
    pluginDir: paths.pluginDir,
    cacheRoot: paths.cacheRoot,
    settingsPath: paths.settingsPath,
    configPath: paths.configPath
  };

  if (dryRun) return { installed: false, dryRun: true, ...plan };

  if (!asset && !cached) {
    throw new Error(`Release ${tag || 'unknown'} of ${POWERTOOLS_UPSTREAM_REPO} has no zip asset`);
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  let packageDir = findPowertoolsPackageDir(extractedDir);
  if (!packageDir) {
    const zipPath = await ensureZip({ cacheDir, asset, cached, tag, env });
    if (!zipPath && cached && cached.dir) packageDir = cached.dir;
    if (!packageDir) {
      if (!zipPath) throw new Error(`No local archive found for agy-powertools ${tag || 'unknown'}`);
      fs.rmSync(extractedDir, { recursive: true, force: true });
      await extractZip(zipPath, extractedDir);
      packageDir = findPowertoolsPackageDir(extractedDir);
    }
  }
  if (!packageDir) {
    throw new Error(
      `Could not find plugin files in ${POWERTOOLS_UPSTREAM_REPO} release ${tag || 'unknown'}`
    );
  }

  const manifest = validatePackageDir(packageDir);
  const version = typeof manifest.version === 'string' ? manifest.version : tag;
  const scriptPath = path.join(packageDir, 'scripts', 'install.mjs');
  const sourceMethod = offline ? 'cache' : 'online';

  if (paths.isDefaultPluginsRoot && nodeOk && !skipUpstreamInstaller && fs.existsSync(scriptPath)) {
    const output = runUpstreamScript(scriptPath, ['--home', info.realUserHome, '--json'], {
      cwd: packageDir,
      info,
      env
    });
    return {
      installed: true,
      ...plan,
      method: sourceMethod,
      installMethod: 'upstream-installer',
      usedUpstreamInstaller: true,
      version,
      upstreamOutput: output ? String(output).trim().slice(0, 2000) : null
    };
  }

  assertNotSymlink(paths.pluginDir, 'Powertools plugin destination');
  fs.rmSync(paths.pluginDir, { recursive: true, force: true });
  fs.mkdirSync(paths.pluginDir, { recursive: true });
  copyPowertoolsTree(packageDir, paths.pluginDir, info);
  chownTree(paths.pluginRoot, info);
  chownTree(paths.pluginDir, info);
  const configPath = enableInConfig(paths, info);

  return {
    installed: true,
    ...plan,
    method: sourceMethod,
    installMethod: 'direct-copy',
    usedUpstreamInstaller: false,
    version,
    configPath
  };
}

export function uninstallPowertools({
  pluginsDir,
  pluginsRoot,
  keepSettings = true,
  clearCache = false,
  dryRun = false,
  skipUpstreamInstaller = false,
  platformInfo,
  env = process.env,
  nodeVersion
} = {}) {
  const paths = getPowertoolsPaths({ pluginsDir, pluginsRoot, platformInfo, env });
  const info = paths.info;
  const nodeOk = isNodeOk(nodeVersion);
  const exists = fs.existsSync(paths.pluginDir);
  const settingsPreserved = keepSettings && fs.existsSync(paths.settingsPath);

  const result = {
    supported: true,
    os: paths.os,
    pluginDir: paths.pluginDir,
    settingsPath: paths.settingsPath,
    cacheRoot: paths.cacheRoot,
    keepSettings: Boolean(keepSettings),
    settingsPreserved,
    nodeOk,
    alreadyAbsent: !exists
  };

  if (dryRun) {
    return {
      removed: false,
      dryRun: true,
      ...result,
      method: !skipUpstreamInstaller && exists && fs.existsSync(paths.uninstallerPath)
        ? 'upstream-uninstaller'
        : 'direct-remove'
    };
  }

  const useUpstream =
    !skipUpstreamInstaller && paths.isDefaultPluginsRoot && exists && nodeOk && fs.existsSync(paths.uninstallerPath);
  const args = useUpstream
    ? ['--home', info.realUserHome, ...(keepSettings ? ['--keep-settings'] : [])]
    : [];

  if (useUpstream) {
    runUpstreamScript(paths.uninstallerPath, args, { cwd: paths.pluginDir, info, env });
  } else if (exists) {
    assertNotSymlink(paths.pluginDir, 'Powertools plugin destination');
    fs.rmSync(paths.pluginDir, { recursive: true, force: true });
  }

  if (!keepSettings) removeSettingsSafe(paths.settingsPath);
  const cacheCleared = clearCache ? clearCacheSafe(paths.cacheRoot) : false;

  return {
    removed: exists,
    dryRun: false,
    ...result,
    method: useUpstream ? 'upstream-uninstaller' : 'direct-remove',
    settingsPreserved: keepSettings && fs.existsSync(paths.settingsPath),
    cacheCleared
  };
}
