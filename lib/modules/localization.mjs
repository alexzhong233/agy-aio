// Chinese localization orchestration for Antigravity Desktop.
// Fetches latest patches from GitHub Releases and falls back to verified local caches when offline.
// Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { getPlatformInfo, detectInstallations, atomicCopy } from '../platform.mjs';
import { getLatestRelease, downloadFile, verifySha256Sums, extractTarGz, extractZip } from '../net.mjs';
import { compareVersions } from '../version.mjs';
import {
  readAsarPackageVersion,
  isLocalizedAsar,
  findValidOfficialBackup,
  normalizeVersion
} from '../asar.mjs';

export const UPSTREAM_REPO = 'antigravity-cn-community/Antigravity-Chinese-Localization';

const LOCAL_BUILD_TIMEOUT_MS = 300000;
const MODES = new Set(['auto', 'online', 'local']);

function findCachedLocalizationEntries(platformInfo) {
  const cacheRoot = path.join(platformInfo.dataDir, 'cache', 'localization');
  let tags;
  try {
    tags = fs.readdirSync(cacheRoot, { withFileTypes: true }).filter(entry => entry.isDirectory());
  } catch {
    return [];
  }

  const entries = [];
  for (const tagEntry of tags) {
    const dir = path.join(cacheRoot, tagEntry.name);
    const asarFile = ['app.asar.ready', 'app.asar']
      .map(name => path.join(dir, name))
      .find(candidate => fs.existsSync(candidate));
    if (!asarFile) continue;

    const version = readAsarPackageVersion(asarFile);
    entries.push({
      tag: tagEntry.name,
      path: asarFile,
      version: version || normalizeVersion(tagEntry.name) || null
    });
  }

  entries.sort(
    (a, b) =>
      compareVersions(b.version || b.tag, a.version || a.tag) ??
      b.tag.localeCompare(a.tag, 'en', { numeric: true })
  );
  return entries;
}

export function findCachedLocalizationPatch({ platformInfo, clientVersion, env = process.env } = {}) {
  const info = platformInfo || getPlatformInfo({ env });
  const entries = findCachedLocalizationEntries(info);
  const latest = entries[0] || null;
  const normClient = normalizeVersion(clientVersion);
  const match = normClient
    ? entries.find(entry => entry.version && normalizeVersion(entry.version) === normClient) || null
    : latest;

  return {
    latestVersion: latest ? latest.version : null,
    latestTag: latest ? latest.tag : null,
    match
  };
}

export function evaluateLocalizationCompatibility({ clientVersion, patchVersion, bundledVersion } = {}) {
  const targetPatch = patchVersion ?? bundledVersion;

  if (!clientVersion || !targetPatch) {
    return {
      status: 'unknown',
      compatible: true,
      clientVersion: clientVersion || null,
      patchVersion: targetPatch || null,
      message: '无法读取完整版本信息，安装时需谨慎核对版本。'
    };
  }

  if (normalizeVersion(clientVersion) === normalizeVersion(targetPatch)) {
    return {
      status: 'match',
      compatible: true,
      clientVersion,
      patchVersion: targetPatch,
      message: `客户端版本 (${clientVersion}) 与汉化补丁 (${targetPatch}) 精确匹配。`
    };
  }

  return {
    status: 'mismatch',
    compatible: false,
    clientVersion,
    patchVersion: targetPatch,
    message: `客户端版本 (${clientVersion}) 与汉化补丁 (${targetPatch}) 不一致，强行覆盖可能导致白屏或异常。`
  };
}

function lstatOrNull(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

// Never follow or replace a symlink: app.asar and its backups must be regular
// files inside the install. Returns whether the path already exists.
function assertNotSymlink(targetPath, label) {
  const stat = lstatOrNull(targetPath);
  if (stat && stat.isSymbolicLink()) {
    throw new Error(`Refusing to operate on symlinked ${label}: ${targetPath}`);
  }
  return Boolean(stat);
}

function findAsset(assets, names) {
  const list = Array.isArray(assets) ? assets : [];
  for (const name of names) {
    const found = list.find(asset => asset && asset.name === name);
    if (found) return found;
  }
  return null;
}

function removeQuietly(targetPath) {
  try {
    fs.rmSync(targetPath, { force: true });
  } catch {
    // Best-effort cache cleanup.
  }
}

export function resolveLocalizationTarget({ appDir, platformInfo, installations, env = process.env } = {}) {
  const info = platformInfo || getPlatformInfo({ env });
  const detected = installations || detectInstallations({ appDir, platformInfo: info, env });
  const desktop = (detected && detected.primaryDesktop) || null;

  return {
    found: Boolean(desktop && desktop.asarPath && fs.existsSync(desktop.asarPath)),
    target: desktop,
    asarPath: (desktop && desktop.asarPath) || null,
    backupAsarPath: (desktop && desktop.backupAsarPath) || null,
    resourcesDir: (desktop && desktop.resourcesDir) || null,
    appBundlePath: (desktop && desktop.appBundlePath) || null
  };
}

export function getLocalizationStatus({ appDir, platformInfo, installations, env = process.env } = {}) {
  const info = platformInfo || getPlatformInfo({ env });
  const target = resolveLocalizationTarget({ appDir, platformInfo: info, installations, env });

  if (!target.found || !target.asarPath || !fs.existsSync(target.asarPath)) {
    const cachedInfo = findCachedLocalizationPatch({ platformInfo: info, env });
    return {
      found: false,
      localized: false,
      clientVersion: null,
      hasValidBackup: false,
      backupVersion: null,
      cachedVersion: cachedInfo.latestVersion,
      hasMatchingCache: false,
      bundledVersion: cachedInfo.latestVersion,
      versionMatch: 'unknown',
      compatibilityMessage: '未检测到 Antigravity Desktop 安装。',
      asarPath: target.asarPath,
      resourcesDir: target.resourcesDir,
      appBundlePath: target.appBundlePath
    };
  }

  const clientVersion = readAsarPackageVersion(target.asarPath);
  const localized = isLocalizedAsar(target.asarPath);
  const cachedInfo = findCachedLocalizationPatch({ platformInfo: info, clientVersion, env });
  const cachedVersion = cachedInfo.match ? cachedInfo.match.version : cachedInfo.latestVersion;
  const compat = evaluateLocalizationCompatibility({
    clientVersion,
    patchVersion: cachedVersion
  });

  const isAlreadyLocalizedClient = Boolean(localized && clientVersion);
  const versionMatch = isAlreadyLocalizedClient
    ? 'match'
    : cachedInfo.match
      ? 'match'
      : 'unknown';
  const compatibilityMessage = isAlreadyLocalizedClient
    ? `当前客户端 (${clientVersion}) 已完成汉化。`
    : cachedInfo.match
      ? `本地已有匹配客户端 (${clientVersion}) 的离线缓存补丁 (${cachedInfo.match.tag})。`
      : `客户端当前版本 (${clientVersion || '未知'})，安装/恢复时将自动从 GitHub 拉取匹配汉化补丁。`;

  const backupResult = findValidOfficialBackup({
    resourcesDir: target.resourcesDir,
    targetVersion: clientVersion,
    isLocalizedAsar
  });
  const backupExists = Boolean(target.backupAsarPath && fs.existsSync(target.backupAsarPath));

  return {
    found: true,
    localized,
    clientVersion,
    hasValidBackup: Boolean(backupResult.match),
    backupExists,
    backupPath: (backupResult.match && backupResult.match.path) || null,
    backupVersion: (backupResult.match && backupResult.match.version) || null,
    staleBackupCount: (backupResult.staleBackups && backupResult.staleBackups.length) || 0,
    cachedVersion,
    hasMatchingCache: Boolean(cachedInfo.match),
    bundledVersion: cachedVersion,
    bundledVersionMatch: compat.status,
    versionMatch,
    compatibilityMessage,
    asarPath: target.asarPath,
    backupAsarPath: target.backupAsarPath,
    resourcesDir: target.resourcesDir,
    appBundlePath: target.appBundlePath
  };
}

// Mirrors the safety rules in localize.js: only pristine archives become
// backups, a localized backup is refreshed from a clean client, and a backup
// from an older client is replaced after an official update.
export function ensureOfficialBackup({ asarPath, backupAsarPath, clientVersion, dryRun = false, platformInfo } = {}) {
  if (!asarPath) throw new Error('ensureOfficialBackup requires asarPath');
  if (!backupAsarPath) throw new Error('ensureOfficialBackup requires backupAsarPath');

  assertNotSymlink(asarPath, 'app.asar');
  const backupExists = assertNotSymlink(backupAsarPath, 'app.asar.bak');

  if (!backupExists) {
    if (isLocalizedAsar(asarPath)) {
      return { created: false, skipped: true, reason: 'source-already-localized' };
    }
    if (!dryRun) atomicCopy(asarPath, backupAsarPath, { platformInfo });
    return { created: !dryRun, dryRun, backupAsarPath, version: clientVersion ?? null };
  }

  if (isLocalizedAsar(backupAsarPath)) {
    if (!isLocalizedAsar(asarPath)) {
      if (!dryRun) atomicCopy(asarPath, backupAsarPath, { platformInfo });
      return {
        refreshed: !dryRun,
        dryRun,
        reason: 'backup-was-localized',
        backupAsarPath,
        version: clientVersion ?? null
      };
    }
    return { created: false, skipped: true, reason: 'both-localized' };
  }

  if (!isLocalizedAsar(asarPath)) {
    const bakVer = normalizeVersion(readAsarPackageVersion(backupAsarPath));
    const normClient = normalizeVersion(clientVersion);

    if (normClient && bakVer && normClient !== bakVer) {
      if (!dryRun) atomicCopy(asarPath, backupAsarPath, { platformInfo });
      return {
        refreshed: !dryRun,
        dryRun,
        reason: 'client-updated',
        oldVersion: bakVer,
        newVersion: normClient,
        backupAsarPath,
        version: normClient
      };
    }

    return { created: false, skipped: true, reason: 'valid-backup-exists' };
  }

  return { created: false, skipped: true, reason: 'valid-backup-exists' };
}

async function installFromRelease({
  release,
  target,
  clientVersion,
  mode,
  platformInfo,
  env
}) {
  const patchAsset =
    findAsset(release.assets, ['app.asar.ready']) || findAsset(release.assets, ['app.asar']);
  const sumsAsset = findAsset(release.assets, ['SHA256SUMS.txt']);

  if (!patchAsset) {
    throw new Error(`Release ${release.tag} does not provide app.asar.ready or app.asar`);
  }
  if (!sumsAsset) {
    throw new Error(
      `Release ${release.tag} does not provide SHA256SUMS.txt; refusing to install an unverified localization patch`
    );
  }

  const cacheDir = path.join(platformInfo.dataDir, 'cache', 'localization', release.tag);
  const sumsPath = path.join(cacheDir, sumsAsset.name);
  const cachedAsar = path.join(cacheDir, patchAsset.name);

  fs.mkdirSync(cacheDir, { recursive: true });
  await downloadFile(sumsAsset.url, sumsPath, { env });
  const sumsText = fs.readFileSync(sumsPath, 'utf8');

  let cacheIsValid = false;
  if (fs.existsSync(cachedAsar)) {
    const cachedCheck = await verifySha256Sums(cachedAsar, patchAsset.name, sumsText);
    cacheIsValid = cachedCheck.ok;
  }

  if (!cacheIsValid) {
    await downloadFile(patchAsset.url, cachedAsar, { env });
  }

  const verification = await verifySha256Sums(cachedAsar, patchAsset.name, sumsText);
  if (!verification.ok) {
    removeQuietly(cachedAsar);
    throw new Error(
      `SHA256 verification failed for ${patchAsset.name}: expected ${
        verification.expected || 'an entry in SHA256SUMS.txt'
      }, got ${verification.actual}`
    );
  }

  const patchVersion = readAsarPackageVersion(cachedAsar);
  if (clientVersion && !patchVersion) {
    const err = new Error(
      `无法读取在线汉化补丁版本号（客户端当前版本 ${clientVersion}），已拒绝安装以防不兼容。`
    );
    err.isVersionMismatch = true;
    err.code = 'VERSION_MISMATCH';
    throw err;
  }
  if (
    clientVersion &&
    patchVersion &&
    normalizeVersion(patchVersion) !== normalizeVersion(clientVersion)
  ) {
    const err = new Error(
      `Localization patch version ${patchVersion} does not match client version ${clientVersion}` +
        (mode === 'online' ? '; refusing to overwrite the client' : '')
    );
    err.isVersionMismatch = true;
    err.code = 'VERSION_MISMATCH';
    throw err;
  }

  ensureOfficialBackup({
    asarPath: target.asarPath,
    backupAsarPath: target.backupAsarPath,
    clientVersion,
    platformInfo
  });
  atomicCopy(cachedAsar, target.asarPath, { platformInfo });

  return {
    installed: true,
    method: 'online',
    tag: release.tag,
    clientVersion,
    patchVersion,
    asarPath: target.asarPath,
    appBundlePath: target.appBundlePath,
    needsResign: platformInfo.os === 'darwin'
  };
}

function findLocalizeScriptDir(extractedDir) {
  if (!extractedDir || !fs.existsSync(extractedDir)) return null;
  if (fs.existsSync(path.join(extractedDir, 'localize.js'))) return extractedDir;
  let entries;
  try {
    entries = fs.readdirSync(extractedDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractedDir, entry.name);
    if (fs.existsSync(path.join(candidate, 'localize.js'))) return candidate;
  }
  return null;
}

function findLatestCachedLocalSource(platformInfo) {
  const srcRoot = path.join(platformInfo.dataDir, 'cache', 'localization-src');
  let tags;
  try {
    tags = fs.readdirSync(srcRoot, { withFileTypes: true }).filter(e => e.isDirectory());
  } catch {
    return null;
  }
  const candidates = [];
  for (const tagEntry of tags) {
    const dir = findLocalizeScriptDir(path.join(srcRoot, tagEntry.name, 'extracted'));
    if (dir) candidates.push({ tag: tagEntry.name, dir });
  }
  candidates.sort((a, b) => compareVersions(b.tag, a.tag) ?? b.tag.localeCompare(a.tag, 'en', { numeric: true }));
  return candidates[0] || null;
}

async function ensureLocalizationSourceDir({ platformInfo, env, releaseFetcher }) {
  let release;
  try {
    release = releaseFetcher
      ? await releaseFetcher()
      : await getLatestRelease(UPSTREAM_REPO, { env });
  } catch (networkError) {
    const cached = findLatestCachedLocalSource(platformInfo);
    if (cached) return cached;
    throw networkError;
  }

  const cacheDir = path.join(platformInfo.dataDir, 'cache', 'localization-src', release.tag);
  const extractedDir = path.join(cacheDir, 'extracted');
  let srcDir = findLocalizeScriptDir(extractedDir);

  if (!srcDir) {
    fs.rmSync(extractedDir, { recursive: true, force: true });
    let extracted = false;
    if (release.tarballUrl) {
      try {
        const archivePath = path.join(cacheDir, 'source.tar.gz');
        await downloadFile(release.tarballUrl, archivePath, { env });
        await extractTarGz(archivePath, extractedDir);
        extracted = true;
      } catch {
        fs.rmSync(extractedDir, { recursive: true, force: true });
      }
    }
    if (!extracted && release.zipballUrl) {
      const archivePath = path.join(cacheDir, 'source.zip');
      await downloadFile(release.zipballUrl, archivePath, { env });
      await extractZip(archivePath, extractedDir);
      extracted = true;
    }
    srcDir = findLocalizeScriptDir(extractedDir);
  }

  if (!srcDir) {
    throw new Error(`Could not locate localize.js in ${UPSTREAM_REPO} (${release.tag})`);
  }

  return { tag: release.tag, dir: srcDir };
}

function installFromCachedPatch({ cached, target, clientVersion, platformInfo }) {
  ensureOfficialBackup({
    asarPath: target.asarPath,
    backupAsarPath: target.backupAsarPath,
    clientVersion,
    platformInfo
  });
  atomicCopy(cached.path, target.asarPath, { platformInfo });
  return {
    installed: true,
    method: 'cache',
    offline: true,
    tag: cached.tag,
    clientVersion,
    patchVersion: cached.version,
    asarPath: target.asarPath,
    appBundlePath: target.appBundlePath,
    needsResign: platformInfo.os === 'darwin'
  };
}

async function installFromLocalSource({ target, platformInfo, env, releaseFetcher }) {
  const defaultDesktop = detectInstallations({ platformInfo, env }).primaryDesktop || null;
  const defaultAsar = (defaultDesktop && defaultDesktop.asarPath) || null;
  const isDefaultTarget = Boolean(
    defaultAsar && target.asarPath && path.resolve(defaultAsar) === path.resolve(target.asarPath)
  );

  if (!isDefaultTarget) {
    console.warn(
      '[agy-aio] Custom Antigravity path detected; localize.js rebuilds the default installation, ' +
        `not ${target.asarPath}.`
    );
  }

  const { dir: srcDir } = await ensureLocalizationSourceDir({ platformInfo, env, releaseFetcher });

  execFileSync(process.execPath, [path.join(srcDir, 'localize.js'), '--now'], {
    cwd: srcDir,
    stdio: 'inherit',
    timeout: LOCAL_BUILD_TIMEOUT_MS
  });

  if (isDefaultTarget && !isLocalizedAsar(target.asarPath)) {
    throw new Error(`Local rebuild finished but ${target.asarPath} is still not localized`);
  }

  return isDefaultTarget;
}

export async function installLocalization({
  appDir,
  mode = 'auto',
  dryRun = false,
  allowVersionMismatch = false,
  platformInfo,
  installations,
  env = process.env,
  releaseFetcher
} = {}) {
  if (!MODES.has(mode)) {
    throw new TypeError(`Unsupported localization mode: ${mode}`);
  }

  const info = platformInfo || getPlatformInfo({ env });
  const target = resolveLocalizationTarget({ appDir, platformInfo: info, installations, env });

  if (!target.found) {
    return { installed: false, skipped: true, reason: 'antigravity-not-found' };
  }

  const clientVersion = readAsarPackageVersion(target.asarPath);
  const cachedInfo = findCachedLocalizationPatch({ platformInfo: info, clientVersion, env });

  if (dryRun) {
    const patchVer = cachedInfo.match ? cachedInfo.match.version : cachedInfo.latestVersion;
    const compat = cachedInfo.match
      ? evaluateLocalizationCompatibility({ clientVersion, patchVersion: patchVer })
      : {
          status: 'unknown',
          message: `将从 GitHub 拉取与客户端 ${clientVersion || '未知'} 匹配的在线汉化补丁。`
        };
    return {
      installed: false,
      dryRun: true,
      mode,
      clientVersion,
      cachedVersion: patchVer,
      bundledVersion: patchVer,
      versionMatch: compat.status,
      compatibilityMessage: compat.message,
      asarPath: target.asarPath,
      appBundlePath: target.appBundlePath
    };
  }

  if (mode === 'online' || mode === 'auto') {
    try {
      const release = releaseFetcher
        ? await releaseFetcher()
        : await getLatestRelease(UPSTREAM_REPO, { env });
      return await installFromRelease({ release, target, clientVersion, mode, platformInfo: info, env });
    } catch (error) {
      if (mode === 'online') {
        if (error && error.code !== 'VERSION_MISMATCH' && cachedInfo.match) {
          console.warn(
            `[agy-aio] 在线拉取汉化失败（${error.message}），已改用本地匹配缓存 (${cachedInfo.match.tag})。`
          );
          return installFromCachedPatch({
            cached: cachedInfo.match,
            target,
            clientVersion,
            platformInfo: info
          });
        }
        throw error;
      }

      if (cachedInfo.match) {
        console.warn(
          `[agy-aio] 在线汉化不可用或版本不匹配（${error && error.message ? error.message : error}），已改用本地匹配缓存 (${cachedInfo.match.tag})。`
        );
        return installFromCachedPatch({
          cached: cachedInfo.match,
          target,
          clientVersion,
          platformInfo: info
        });
      }

      if (!allowVersionMismatch) {
        if (error && error.code === 'VERSION_MISMATCH') {
          throw new Error(
            `在线汉化补丁与客户端版本不匹配（${error.message}），且本地无匹配缓存，已拒绝自动回退构建以防白屏。请等待上游汉化补丁更新。`
          );
        }
        throw new Error(
          `在线汉化下载失败（${error && error.message ? error.message : error}），且本地无匹配缓存。请联网后重试。`
        );
      }

      console.warn(
        `[agy-aio] Online localization unavailable (${error && error.message ? error.message : error}); ` +
          'falling back to a local rebuild from upstream source.'
      );
    }
  }

  await installFromLocalSource({ target, platformInfo: info, env, releaseFetcher });

  return {
    installed: true,
    method: 'local',
    clientVersion,
    asarPath: target.asarPath,
    appBundlePath: target.appBundlePath,
    needsResign: info.os === 'darwin'
  };
}

export async function restoreLocalization({
  appDir,
  mode = 'auto',
  dryRun = false,
  allowVersionMismatch = false,
  platformInfo,
  installations,
  env = process.env,
  releaseFetcher
} = {}) {
  return installLocalization({
    appDir,
    mode,
    dryRun,
    allowVersionMismatch,
    platformInfo,
    installations,
    env,
    releaseFetcher
  });
}

export function uninstallLocalization({ appDir, dryRun = false, platformInfo, installations, env = process.env } = {}) {
  const info = platformInfo || getPlatformInfo({ env });
  const target = resolveLocalizationTarget({ appDir, platformInfo: info, installations, env });

  if (!target.found || !target.asarPath) {
    return { restored: false, skipped: true, reason: 'antigravity-not-found' };
  }

  const clientVersion = readAsarPackageVersion(target.asarPath);
  const backupSearch = findValidOfficialBackup({
    resourcesDir: target.resourcesDir,
    targetVersion: clientVersion,
    isLocalizedAsar
  });

  if (!backupSearch.match) {
    const staleBackups = backupSearch.staleBackups || [];
    if (staleBackups.length > 0) {
      throw new Error(
        `Found only an app.asar backup for a different client version (` +
          `${staleBackups[0].version || 'unknown'} vs current ${clientVersion || 'unknown'}); ` +
          'restoring it would white-screen Antigravity. Download a matching official client first.'
      );
    }

    if (!isLocalizedAsar(target.asarPath)) {
      return { restored: false, alreadyOriginal: true, asarPath: target.asarPath };
    }

    throw new Error(
      `No valid unlocalized app.asar.bak backup found in ${target.resourcesDir}; cannot restore the original client`
    );
  }

  if (dryRun) {
    return {
      restored: false,
      dryRun: true,
      backupPath: backupSearch.match.path,
      asarPath: target.asarPath
    };
  }

  atomicCopy(backupSearch.match.path, target.asarPath, { platformInfo: info });

  return {
    restored: true,
    backupPath: backupSearch.match.path,
    asarPath: target.asarPath,
    appBundlePath: target.appBundlePath,
    needsResign: info.os === 'darwin'
  };
}
