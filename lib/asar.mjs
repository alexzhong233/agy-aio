// Self-maintained ASAR metadata reader and official backup resolver. Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';

const MAX_HEADER_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const LOCALIZED_CACHE_MAX = 128;
const localizedAsarCache = new Map();
const MARKER_ENGINE = Buffer.from('// Antigravity 2.0 Chinese Localization Engine');
const MARKER_MENU = Buffer.from('menuTranslationMap');
const MARKER_DOM = Buffer.from('DOM_TRANSLATOR_INJECTION');

function readExactly(fd, size, position) {
  const buffer = Buffer.alloc(size);
  let received = 0;
  while (received < size) {
    const count = fs.readSync(fd, buffer, received, size - received, position + received);
    if (count === 0) throw new Error('Truncated ASAR data');
    received += count;
  }
  return buffer;
}

function packageVersion(bytes) {
  const metadata = JSON.parse(utf8.decode(bytes));
  if (
    !isObject(metadata) ||
    typeof metadata.version !== 'string' ||
    metadata.version.length > 128 ||
    !metadata.version.trim() ||
    /[\x00-\x1f\x7f]/.test(metadata.version)
  ) {
    return null;
  }
  return metadata.version;
}

function unpackedPackage(asarPath, size) {
  const directory = `${asarPath}.unpacked`;
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  const packagePath = path.join(directory, 'package.json');
  const file = fs.lstatSync(packagePath);
  if (!file.isFile() || file.isSymbolicLink() || file.size !== size) return null;
  let fd;
  try {
    fd = fs.openSync(packagePath, 'r');
    if (fs.fstatSync(fd).size !== size) return null;
    return packageVersion(readExactly(fd, size, 0));
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function readAsarPackageVersion(asarPath) {
  let fd;
  try {
    if (typeof asarPath !== 'string' || !asarPath) return null;
    const archive = path.resolve(asarPath);
    const stat = fs.lstatSync(archive);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    fd = fs.openSync(archive, 'r');
    const archiveSize = fs.fstatSync(fd).size;
    if (!Number.isSafeInteger(archiveSize) || archiveSize < 16) return null;
    const prefix = readExactly(fd, 8, 0);
    if (prefix.readUInt32LE(0) !== 4) return null;
    const headerSize = prefix.readUInt32LE(4);
    if (
      headerSize < 8 ||
      headerSize > MAX_HEADER_BYTES ||
      headerSize % 4 !== 0 ||
      headerSize > archiveSize - 8
    ) {
      return null;
    }
    const header = readExactly(fd, headerSize, 8);
    const payloadSize = header.readUInt32LE(0);
    const jsonSize = header.readInt32LE(4);
    if (
      payloadSize !== headerSize - 4 ||
      jsonSize <= 0 ||
      jsonSize > headerSize - 8 ||
      8 + Math.ceil(jsonSize / 4) * 4 !== headerSize
    ) {
      return null;
    }
    const tree = JSON.parse(utf8.decode(header.subarray(8, 8 + jsonSize)));
    if (
      !isObject(tree) ||
      !isObject(tree.files) ||
      !Object.prototype.hasOwnProperty.call(tree.files, 'package.json')
    ) {
      return null;
    }
    const entry = tree.files['package.json'];
    if (
      !isObject(entry) ||
      entry.link !== undefined ||
      entry.files !== undefined ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 1 ||
      entry.size > MAX_PACKAGE_BYTES ||
      (entry.unpacked !== undefined && typeof entry.unpacked !== 'boolean')
    ) {
      return null;
    }
    if (entry.unpacked === true) return unpackedPackage(archive, entry.size);
    if (typeof entry.offset !== 'string' || !/^\d+$/.test(entry.offset)) return null;
    const offset = Number(entry.offset);
    const position = 8 + headerSize + offset;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(position) ||
      position < 8 + headerSize ||
      entry.size > archiveSize - position
    ) {
      return null;
    }
    return packageVersion(readExactly(fd, entry.size, position));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

export function isLocalizedAsar(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  const resolved = path.resolve(filePath);
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return false;
    const cached = localizedAsarCache.get(resolved);
    if (
      cached &&
      cached.size === stat.size &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.ctimeMs === stat.ctimeMs
    ) {
      localizedAsarCache.delete(resolved);
      localizedAsarCache.set(resolved, cached);
      return cached.localized;
    }
    const buf = fs.readFileSync(resolved);
    const localized =
      buf.includes(MARKER_ENGINE) || buf.includes(MARKER_MENU) || buf.includes(MARKER_DOM);
    if (localizedAsarCache.has(resolved)) {
      localizedAsarCache.delete(resolved);
    } else if (localizedAsarCache.size >= LOCALIZED_CACHE_MAX) {
      localizedAsarCache.delete(localizedAsarCache.keys().next().value);
    }
    localizedAsarCache.set(resolved, {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      localized
    });
    return localized;
  } catch {
    localizedAsarCache.delete(resolved);
    return false;
  }
}

export function normalizeVersion(ver) {
  if (!ver || typeof ver !== 'string') return '';
  return ver.trim().replace(/^[vV]/, '');
}

export function isBackupFilename(name) {
  if (typeof name !== 'string' || !name) return false;
  if (name.endsWith('.stage') || name.endsWith('.part')) return false;
  return (
    name === 'app.asar.bak' ||
    name.startsWith('app.asar.backup-') ||
    name.startsWith('app.asar.bak.')
  );
}

function kindOfBackup(name) {
  if (name === 'app.asar.bak') return 'primary';
  if (name.startsWith('app.asar.backup-')) return 'installer-backup';
  return 'archived-bak';
}

function kindRank(kind) {
  if (kind === 'primary') return 0;
  if (kind === 'installer-backup') return 1;
  return 2;
}

function compareNormalizedVersionsDesc(normA, normB) {
  if (normA && !normB) return -1;
  if (!normA && normB) return 1;
  if (!normA && !normB) return 0;
  const partsA = normA.split(/[.-]/).map(s => (/^\d+$/.test(s) ? Number(s) : s));
  const partsB = normB.split(/[.-]/).map(s => (/^\d+$/.test(s) ? Number(s) : s));
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const a = partsA[i] !== undefined ? partsA[i] : 0;
    const b = partsB[i] !== undefined ? partsB[i] : 0;
    if (typeof a === 'number' && typeof b === 'number') {
      if (a !== b) return b - a;
    } else {
      const cmp = String(b).localeCompare(String(a));
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function listBackupCandidates(resourcesDir, options = {}) {
  let targetDir = resourcesDir;
  let checkLocalized = options && options.isLocalizedAsar;
  if (resourcesDir && typeof resourcesDir === 'object') {
    targetDir = resourcesDir.resourcesDir;
    checkLocalized = resourcesDir.isLocalizedAsar;
  }
  if (typeof targetDir !== 'string' || !targetDir) return [];
  const isLocalizedFn = typeof checkLocalized === 'function' ? checkLocalized : isLocalizedAsar;
  const resolvedDir = path.resolve(targetDir);

  let names;
  try {
    const dirStat = fs.lstatSync(resolvedDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return [];
    names = fs.readdirSync(resolvedDir);
  } catch {
    return [];
  }

  const candidates = [];
  for (const name of names) {
    if (!isBackupFilename(name)) continue;
    const filePath = path.join(resolvedDir, name);
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) continue;
      if (isLocalizedFn(filePath)) continue;
      const version = readAsarPackageVersion(filePath);
      const normalizedVersion = normalizeVersion(version);
      const kind = kindOfBackup(name);
      candidates.push({
        name,
        path: filePath,
        version,
        normalizedVersion,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        kind
      });
    } catch {
      // Ignore unreadable or concurrently deleted entries.
    }
  }

  candidates.sort((a, b) => {
    const verCmp = compareNormalizedVersionsDesc(a.normalizedVersion, b.normalizedVersion);
    if (verCmp !== 0) return verCmp;
    const rankCmp = kindRank(a.kind) - kindRank(b.kind);
    if (rankCmp !== 0) return rankCmp;
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.name.localeCompare(a.name);
  });

  return candidates;
}

export function findValidOfficialBackup({ resourcesDir, targetVersion, isLocalizedAsar: customIsLocalized } = {}) {
  const candidates = listBackupCandidates(resourcesDir, { isLocalizedAsar: customIsLocalized });
  if (candidates.length === 0) {
    return { match: null, staleBackups: [], candidates: [] };
  }

  const normTarget = normalizeVersion(targetVersion);
  if (normTarget) {
    const matching = candidates.filter(c => c.normalizedVersion === normTarget);
    const staleBackups = candidates.filter(c => c.normalizedVersion !== normTarget);
    if (matching.length > 0) {
      return { match: matching[0], staleBackups, candidates };
    }
    return { match: null, staleBackups, candidates };
  }

  return {
    match: candidates[0],
    staleBackups: candidates.slice(1),
    candidates
  };
}
