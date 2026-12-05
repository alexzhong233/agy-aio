// Voice notifications for Antigravity task events. Zero npm dependencies.
// Keeps user config and downloaded audio under ~/.agy-aio and installs a small
// standalone hook plugin into the Antigravity plugins directory.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { getPlatformInfo, atomicWriteFile } from '../platform.mjs';
import { downloadFile, sha256File } from '../net.mjs';

export const VOICE_PLUGIN_NAME = 'agy-voice-notify';
export const VOICE_PACKS_REPO = 'PeonPing/og-packs';
export const VOICE_MODES = ['tts', 'pack', 'custom'];

export const VOICE_PACKS = {
  clean_chimes: {
    id: 'clean_chimes',
    name: '清脆风铃',
    description: '干净轻柔的风铃提示音，适合日常使用'
  },
  peasant: {
    id: 'peasant',
    name: '农夫物语',
    description: '朴实诙谐的农家风提示音'
  },
  glados: {
    id: 'glados',
    name: 'GLaDOS',
    description: '《Portal》风格的冷峻人工智能播报'
  },
  dota2_axe: {
    id: 'dota2_axe',
    name: 'Dota2 斧王',
    description: '斧王咆哮风格的强力提示音'
  }
};

const MAX_COMPLETE_FILES = 3;
const MAX_ERROR_FILES = 2;
const PLUGIN_VERSION = '1.0.0';

const DEFAULT_VOICE_CONFIG = {
  enabled: true,
  mode: 'tts',
  pack: 'clean_chimes',
  volume: 80,
  cooldownSec: 3,
  notifyOnError: true,
  completeText: '任务已完成，请回来查看',
  errorText: '任务执行出错了，请回来检查',
  customCompleteFile: '',
  customErrorFile: ''
};

// ---------------------------------------------------------------------------
// Config normalization
// ---------------------------------------------------------------------------

export function getDefaultVoiceConfig() {
  return { ...DEFAULT_VOICE_CONFIG };
}

export function normalizeVoiceMode(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!VOICE_MODES.includes(raw)) {
    throw new Error(`未知语音模式 "${value}"，可选：${VOICE_MODES.join('、')}`);
  }
  return raw;
}

export function normalizeVoicePack(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(VOICE_PACKS, raw)) {
    throw new Error(
      `未知语音包 "${value}"，可选：${Object.keys(VOICE_PACKS).join('、')}`
    );
  }
  return raw;
}

function toBool(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value == null) return fallback;
  const raw = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(raw)) return true;
  if (['false', '0', 'no', 'off'].includes(raw)) return false;
  return fallback;
}

function toNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function lenient(value, normalize, fallback) {
  try {
    return normalize(value);
  } catch {
    return fallback;
  }
}

export function normalizeVoiceConfig(raw, baseConfig) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const defaults = baseConfig && typeof baseConfig === 'object' ? { ...DEFAULT_VOICE_CONFIG, ...baseConfig } : getDefaultVoiceConfig();

  const mode = input.mode !== undefined && input.mode !== null && input.mode !== ''
    ? normalizeVoiceMode(input.mode)
    : lenient(defaults.mode, normalizeVoiceMode, DEFAULT_VOICE_CONFIG.mode);
  const pack = input.pack !== undefined && input.pack !== null && input.pack !== ''
    ? normalizeVoicePack(input.pack)
    : lenient(defaults.pack, normalizeVoicePack, DEFAULT_VOICE_CONFIG.pack);

  return {
    enabled: toBool(input.enabled, defaults.enabled),
    mode,
    pack,
    volume: Math.round(toNumber(input.volume, defaults.volume, 0, 100)),
    cooldownSec: toNumber(input.cooldownSec, defaults.cooldownSec, 0, 3600),
    notifyOnError: toBool(input.notifyOnError, defaults.notifyOnError),
    completeText:
      input.completeText == null ? defaults.completeText : String(input.completeText),
    errorText: input.errorText == null ? defaults.errorText : String(input.errorText),
    customCompleteFile:
      input.customCompleteFile == null
        ? defaults.customCompleteFile
        : String(input.customCompleteFile),
    customErrorFile:
      input.customErrorFile == null
        ? defaults.customErrorFile
        : String(input.customErrorFile)
  };
}

// ---------------------------------------------------------------------------
// Paths and config IO
// ---------------------------------------------------------------------------

function resolveInfo(platformInfo, env) {
  return platformInfo || getPlatformInfo({ env });
}

function platformOf(info) {
  return (info && (info.os || info.platform)) || process.platform;
}

function getConfigPath(info) {
  return path.join(info.dataDir, 'voice-notify.json');
}

function getCacheRoot(info) {
  return path.join(info.dataDir, 'cache', 'voice-packs');
}

function getPackCacheDir(info, pack) {
  return path.join(getCacheRoot(info), normalizeVoicePack(pack));
}

function resolvePluginPaths({ platformInfo, env = process.env, pluginsRoot, pluginsDir } = {}) {
  const info = resolveInfo(platformInfo, env);
  const root =
    pluginsRoot ||
    pluginsDir ||
    (env && env.AGY_CAPSULE_PLUGINS_DIR) ||
    path.join(info.realUserHome, '.gemini', 'config', 'plugins');
  const pluginRoot = path.resolve(root);
  return { info, pluginRoot, pluginDir: path.join(pluginRoot, VOICE_PLUGIN_NAME) };
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function loadVoiceConfig({ platformInfo, env = process.env } = {}) {
  const info = resolveInfo(platformInfo, env);
  return normalizeVoiceConfig(readJsonSafe(getConfigPath(info)));
}

export function saveVoiceConfig(config, { platformInfo, env = process.env } = {}) {
  const info = resolveInfo(platformInfo, env);
  const normalized = normalizeVoiceConfig(config);
  atomicWriteFile(getConfigPath(info), `${JSON.stringify(normalized, null, 2)}\n`, {
    platformInfo: info
  });
  return normalized;
}

// ---------------------------------------------------------------------------
// Voice pack cache
// ---------------------------------------------------------------------------

function manifestUrlFor(pack) {
  return `https://raw.githubusercontent.com/${VOICE_PACKS_REPO}/main/${encodeURIComponent(pack)}/openpeon.json`;
}

function safeFileName(name, fallbackExt = '.mp3') {
  const cleaned = path
    .basename(String(name == null ? '' : name))
    .replace(/[^A-Za-z0-9._-]/g, '_');
  const ext = path.extname(cleaned) || fallbackExt;
  return { name: cleaned || `audio${ext}`, ext };
}

function flattenEntries(value) {
  if (Array.isArray(value)) return value.flatMap(flattenEntries);
  if (value && typeof value === 'object' && Array.isArray(value.sounds)) {
    return value.sounds.flatMap(flattenEntries);
  }
  if (value && typeof value === 'object' && Array.isArray(value.files)) {
    return value.files.flatMap(flattenEntries);
  }
  return [value];
}

function collectAudioEntries(manifest, kind) {
  const categories = manifest && typeof manifest === 'object' && manifest.categories;
  const catKey = kind === 'error' ? 'task.error' : 'task.complete';
  const task = manifest && typeof manifest === 'object' && manifest.task;
  const raw =
    (categories && categories[catKey]) != null
      ? categories[catKey]
      : (task && task[kind]) != null
        ? task[kind]
        : manifest && manifest[kind];
  const entries = [];

  for (const item of flattenEntries(raw)) {
    if (item == null) continue;
    if (typeof item === 'string') {
      if (item.trim()) entries.push({ url: item.trim(), sha256: null, file: null });
      continue;
    }
    if (typeof item !== 'object') continue;
    const url = item.url || item.src || item.href || item.download || item.path || item.file;
    if (!url) continue;
    const sha = item.sha256 || item.sha || item.hash || item.checksum;
    const file = item.file || item.filename || item.name;
    entries.push({
      url: String(url),
      sha256: sha == null ? null : String(sha),
      file: file == null ? null : String(file)
    });
  }

  return entries;
}

function readCachedPack(info, pack) {
  const cacheDir = getPackCacheDir(info, pack);
  const meta = readJsonSafe(path.join(cacheDir, 'manifest.json'));
  if (!meta) return null;

  const resolveFiles = names =>
    (Array.isArray(names) ? names : [])
      .map(name => path.join(cacheDir, path.basename(String(name))))
      .filter(file => fs.existsSync(file));

  const complete = resolveFiles(meta.completeFiles);
  const error = resolveFiles(meta.errorFiles);
  if (complete.length === 0 && error.length === 0) return null;

  return {
    ready: true,
    pack: normalizeVoicePack(meta.pack || pack),
    cached: true,
    offline: false,
    cacheDir,
    complete,
    error,
    updatedAt: meta.updatedAt || null
  };
}

export function listCachedVoicePacks({ platformInfo, env = process.env } = {}) {
  const info = resolveInfo(platformInfo, env);
  let entries;
  try {
    entries = fs.readdirSync(getCacheRoot(info), { withFileTypes: true });
  } catch {
    return [];
  }

  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!Object.prototype.hasOwnProperty.call(VOICE_PACKS, entry.name)) continue;
    if (readCachedPack(info, entry.name)) result.push(entry.name);
  }
  return result;
}

export async function ensureVoicePack(
  pack,
  { platformInfo, env = process.env, timeoutMs = 30000, downloadImpl = downloadFile, hashImpl = sha256File } = {}
) {
  const canonical = normalizeVoicePack(pack);
  const info = resolveInfo(platformInfo, env);
  const cacheDir = getPackCacheDir(info, canonical);
  const manifestPath = path.join(cacheDir, 'manifest.json');
  const manifestUrl = manifestUrlFor(canonical);
  const baseUrl = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);

  let manifest;
  try {
    const manifestTemp = path.join(cacheDir, `.openpeon.${process.pid}.json`);
    await downloadImpl(manifestUrl, manifestTemp, { timeoutMs, env });
    try {
      manifest = JSON.parse(fs.readFileSync(manifestTemp, 'utf8'));
    } finally {
      fs.rmSync(manifestTemp, { force: true });
    }
  } catch (networkError) {
    const cached = readCachedPack(info, canonical);
    if (cached) return { ...cached, offline: true };
    throw networkError;
  }

  const completeEntries = collectAudioEntries(manifest, 'complete').slice(0, MAX_COMPLETE_FILES);
  const errorEntries = collectAudioEntries(manifest, 'error').slice(0, MAX_ERROR_FILES);
  if (completeEntries.length === 0 && errorEntries.length === 0) {
    const cached = readCachedPack(info, canonical);
    if (cached) return { ...cached, offline: true };
    throw new Error(`${manifestUrl} 未列出 task.complete / task.error 音频`);
  }

  const downloadGroup = async (entries, kind) => {
    const files = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      let parsedUrl;
      try {
        parsedUrl = new URL(entry.url, baseUrl).toString();
      } catch {
        parsedUrl = entry.url;
      }
      let decodedUrl = parsedUrl.split('?')[0];
      try {
        decodedUrl = decodeURIComponent(decodedUrl);
      } catch {
        // Keep the encoded URL segment if percent-decoding fails.
      }
      const { ext } = safeFileName(entry.file || decodedUrl);
      const fileName = `${kind}-${index + 1}${ext}`;
      const dest = path.join(cacheDir, fileName);
      const temp = `${dest}.dl.${process.pid}`;

      const expected = entry.sha256 ? String(entry.sha256).toLowerCase() : null;
      if (fs.existsSync(dest)) {
        const actual = (await hashImpl(dest)).toLowerCase();
        if (!expected || actual === expected) {
          files.push(fileName);
          continue;
        }
      }

      try {
        await downloadImpl(parsedUrl, temp, { timeoutMs, env });
        const actual = (await hashImpl(temp)).toLowerCase();
        if (expected && actual !== expected) {
          throw new Error(`语音包 ${canonical} 的 ${fileName} 校验失败（SHA-256 不匹配）`);
        }
        fs.renameSync(temp, dest);
      } catch (error) {
        fs.rmSync(temp, { force: true });
        throw error;
      }
      files.push(fileName);
    }
    return files;
  };

  try {
    const completeFiles = await downloadGroup(completeEntries, 'complete');
    const errorFiles = await downloadGroup(errorEntries, 'error');
    atomicWriteFile(
      manifestPath,
      `${JSON.stringify(
        {
          pack: canonical,
          source: manifestUrl,
          updatedAt: new Date().toISOString(),
          completeFiles,
          errorFiles
        },
        null,
        2
      )}\n`,
      { platformInfo: info }
    );
    return {
      ready: true,
      pack: canonical,
      cached: false,
      offline: false,
      cacheDir,
      complete: completeFiles.map(name => path.join(cacheDir, name)),
      error: errorFiles.map(name => path.join(cacheDir, name))
    };
  } catch (networkError) {
    const cached = readCachedPack(info, canonical);
    if (cached) return { ...cached, offline: true };
    throw networkError;
  }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export function getVoiceStatus({ platformInfo, env = process.env, pluginsRoot, pluginsDir } = {}) {
  const { info, pluginRoot, pluginDir } = resolvePluginPaths({
    platformInfo,
    env,
    pluginsRoot,
    pluginsDir
  });
  const os = platformOf(info);
  const config = loadVoiceConfig({ platformInfo: info, env });
  const cachedPacks = listCachedVoicePacks({ platformInfo: info, env });
  const installed =
    fs.existsSync(path.join(pluginDir, 'plugin.json')) &&
    fs.existsSync(path.join(pluginDir, 'hooks.json')) &&
    fs.existsSync(path.join(pluginDir, 'notify-hook.mjs'));

  return {
    supported: os === 'darwin' || os === 'win32',
    os,
    installed,
    pluginRoot,
    pluginDir,
    configPath: getConfigPath(info),
    config,
    enabled: config.enabled,
    mode: config.mode,
    pack: config.pack,
    cachedPacks,
    packs: Object.values(VOICE_PACKS).map(pack => ({
      ...pack,
      cached: cachedPacks.includes(pack.id)
    }))
  };
}

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------

const WIN_TTS_SCRIPT = [
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$s.Volume = [int]$env:AGY_VOICE_VOLUME',
  '$s.Speak($env:AGY_VOICE_TEXT)',
  '$s.Dispose()'
].join('\n');

const WIN_FILE_SCRIPT = [
  'Add-Type -AssemblyName PresentationCore',
  'Add-Type -AssemblyName WindowsBase',
  '$p = New-Object System.Windows.Media.MediaPlayer',
  '$p.Open([uri]$env:AGY_VOICE_FILE)',
  '$p.Volume = [double]$env:AGY_VOICE_VOLUME / 100',
  '$p.Play()',
  '$waited = 0',
  'while ($waited -lt 15000) {',
  '  if ($p.NaturalDuration.HasTimeSpan -and $p.Position -ge $p.NaturalDuration.TimeSpan) { break }',
  '  Start-Sleep -Milliseconds 200',
  '  $waited += 200',
  '}',
  '$p.Close()'
].join('\n');

function resolvePlaybackSource(event, config, info) {
  const fileKey = event === 'error' ? 'customErrorFile' : 'customCompleteFile';
  if (config.mode === 'custom' && config[fileKey] && fs.existsSync(config[fileKey])) {
    return { type: 'file', file: config[fileKey] };
  }
  if (config.mode === 'pack') {
    const cached = readCachedPack(info, config.pack);
    const files = event === 'error' ? cached && cached.error : cached && cached.complete;
    if (files && files.length > 0) return { type: 'file', file: files[0] };
  }
  return {
    type: 'tts',
    text: event === 'error' ? config.errorText : config.completeText
  };
}

export function playVoiceEvent(event = 'complete', options = {}) {
  let opts = options;
  let requested = event;
  if (event && typeof event === 'object') {
    opts = event;
    requested = event.event || 'complete';
  }
  const { config, platformInfo, env = process.env, dryRun = false } = opts || {};
  const info = resolveInfo(platformInfo, env);
  const os = platformOf(info);
  const kind = requested === 'error' ? 'error' : 'complete';
  const activeConfig = normalizeVoiceConfig(config || loadVoiceConfig({ platformInfo: info, env }));

  if (!activeConfig.enabled) return { played: false, dryRun: Boolean(dryRun), event: kind, reason: 'disabled', os };
  if (kind === 'error' && !activeConfig.notifyOnError) {
    return { played: false, dryRun: Boolean(dryRun), event: kind, reason: 'notifyOnError-disabled', os };
  }
  if (os !== 'darwin' && os !== 'win32') {
    return { played: false, dryRun: Boolean(dryRun), event: kind, reason: 'unsupported-platform', os };
  }

  const source = resolvePlaybackSource(kind, activeConfig, info);
  const base = {
    event: kind,
    mode: activeConfig.mode,
    source: source.type,
    os,
    volume: activeConfig.volume
  };

  if (dryRun) {
    return { played: false, dryRun: true, ...base, text: source.text || null, file: source.file || null };
  }

  try {
    if (os === 'win32') {
      if (source.type === 'tts') {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_TTS_SCRIPT], {
          env: {
            ...env,
            AGY_VOICE_TEXT: source.text,
            AGY_VOICE_VOLUME: String(activeConfig.volume)
          },
          stdio: 'ignore',
          windowsHide: true,
          timeout: 20000
        });
      } else {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_FILE_SCRIPT], {
          env: {
            ...env,
            AGY_VOICE_FILE: source.file,
            AGY_VOICE_VOLUME: String(activeConfig.volume)
          },
          stdio: 'ignore',
          windowsHide: true,
          timeout: 25000
        });
      }
    } else if (source.type === 'tts') {
      execFileSync('say', [source.text], { stdio: 'ignore', timeout: 20000 });
    } else {
      execFileSync('afplay', ['-v', String(activeConfig.volume / 100), source.file], {
        stdio: 'ignore',
        timeout: 20000
      });
    }
    return { played: true, ...base };
  } catch (error) {
    return {
      played: false,
      ...base,
      reason: 'play-failed',
      error: error && error.message ? error.message.split('\n')[0] : String(error)
    };
  }
}

// ---------------------------------------------------------------------------
// Plugin installation
// ---------------------------------------------------------------------------

const NOTIFY_HOOK_SOURCE = `// Generated by agy-aio voice-notify. Do not edit by hand.
// Standalone Stop hook: reads the payload from stdin, schedules playback in a
// detached process when the cooldown allows, and answers the host immediately.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const DATA_DIR = process.env.AGY_AIO_DATA_DIR || path.join(os.homedir(), '.agy-aio');
const CONFIG_PATH = path.join(DATA_DIR, 'voice-notify.json');
const LAST_PATH = path.join(DATA_DIR, 'voice-notify-last.json');
const DEFAULTS = {
  enabled: true, mode: 'tts', pack: 'clean_chimes', volume: 80,
  cooldownSec: 3, notifyOnError: true,
  completeText: 'Task complete', errorText: 'Task failed',
  customCompleteFile: '', customErrorFile: ''
};

function readJsonSafe(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function writeJsonSafe(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\\n', 'utf8');
  } catch {}
}

function loadConfig() {
  const raw = readJsonSafe(CONFIG_PATH) || {};
  const out = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (raw[key] !== undefined && raw[key] !== null) out[key] = raw[key];
  }
  const volume = Number(out.volume);
  out.volume = Number.isFinite(volume) ? Math.max(0, Math.min(100, Math.round(volume))) : 80;
  const cooldown = Number(out.cooldownSec);
  out.cooldownSec = Number.isFinite(cooldown) ? Math.max(0, cooldown) : 3;
  return out;
}

function cooldownKey(kind) {
  return kind === 'error' ? 'errorAt' : 'completeAt';
}

function withinCooldown(kind, config) {
  const state = readJsonSafe(LAST_PATH) || {};
  const last = Number(state[cooldownKey(kind)]) || 0;
  return Date.now() - last < config.cooldownSec * 1000;
}

function markPlayed(kind) {
  const state = readJsonSafe(LAST_PATH) || {};
  state[cooldownKey(kind)] = Date.now();
  writeJsonSafe(LAST_PATH, state);
}

function packAudio(kind, pack) {
  const metaPath = path.join(DATA_DIR, 'cache', 'voice-packs', pack, 'manifest.json');
  const meta = readJsonSafe(metaPath);
  if (!meta) return null;
  const names = kind === 'error' ? (meta.errorFiles || []) : (meta.completeFiles || []);
  for (const name of names) {
    const file = path.join(path.dirname(metaPath), path.basename(String(name)));
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function playbackSource(kind, config) {
  if (config.mode === 'custom') {
    const file = kind === 'error' ? config.customErrorFile : config.customCompleteFile;
    if (file && fs.existsSync(String(file))) return { type: 'file', file: String(file) };
  }
  if (config.mode === 'pack') {
    const file = packAudio(kind, String(config.pack || 'clean_chimes'));
    if (file) return { type: 'file', file };
  }
  return { type: 'tts', text: String(kind === 'error' ? config.errorText : config.completeText) };
}

function runPlayback(source, config) {
  const winOptions = extraEnv => ({
    env: { ...process.env, ...extraEnv },
    stdio: 'ignore', windowsHide: true, timeout: 25000
  });
  try {
    if (process.platform === 'win32') {
      if (source.type === 'tts') {
        const script = [
          'Add-Type -AssemblyName System.Speech',
          '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
          '$s.Volume = [int]$env:AGY_VOICE_VOLUME',
          '$s.Speak($env:AGY_VOICE_TEXT)',
          '$s.Dispose()'
        ].join('\\n');
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
          winOptions({ AGY_VOICE_TEXT: source.text, AGY_VOICE_VOLUME: String(config.volume) }));
      } else {
        const script = [
          'Add-Type -AssemblyName PresentationCore',
          'Add-Type -AssemblyName WindowsBase',
          '$p = New-Object System.Windows.Media.MediaPlayer',
          '$p.Open([uri]$env:AGY_VOICE_FILE)',
          '$p.Volume = [double]$env:AGY_VOICE_VOLUME / 100',
          '$p.Play()',
          '$waited = 0',
          'while ($waited -lt 15000) {',
          '  if ($p.NaturalDuration.HasTimeSpan -and $p.Position -ge $p.NaturalDuration.TimeSpan) { break }',
          '  Start-Sleep -Milliseconds 200',
          '  $waited += 200',
          '}',
          '$p.Close()'
        ].join('\\n');
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
          winOptions({ AGY_VOICE_FILE: source.file, AGY_VOICE_VOLUME: String(config.volume) }));
      }
    } else if (process.platform === 'darwin') {
      if (source.type === 'tts') execFileSync('say', [source.text], { stdio: 'ignore', timeout: 20000 });
      else execFileSync('afplay', ['-v', String(config.volume / 100), source.file],
        { stdio: 'ignore', timeout: 20000 });
    }
  } catch {}
}

function answer() {
  try { fs.writeSync(1, '{}'); } catch {}
}

function detectKind(payload) {
  if (!payload || typeof payload !== 'object') return 'complete';
  if (payload.error || payload.isError === true) return 'error';
  const marker = payload.terminationReason || payload.reason || payload.status || payload.type || '';
  if (/\\berror\\b|\\bfailed\\b|\\bfailure\\b/i.test(String(marker))) return 'error';
  return 'complete';
}

if (process.argv[2] === '--play') {
  const kind = process.argv[3] === 'error' ? 'error' : 'complete';
  const config = loadConfig();
  runPlayback(playbackSource(kind, config), config);
  process.exit(0);
}

let raw = '';
try { raw = fs.readFileSync(0, 'utf8'); } catch {}
answer();

if (/USER_CANCELED/i.test(raw)) process.exit(0);

let payload = {};
try { payload = JSON.parse(raw); } catch {}
if (/USER_CANCELED/i.test(JSON.stringify(payload))) process.exit(0);

const kind = detectKind(payload);
const config = loadConfig();
if (config.enabled === false) process.exit(0);
if (kind === 'error' && config.notifyOnError === false) process.exit(0);
if (withinCooldown(kind, config)) process.exit(0);
markPlayed(kind);

try {
  const child = spawn(process.execPath, [__filename, '--play', kind], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env }
  });
  child.on('error', function () {});
  child.unref();
} catch {}
process.exit(0);
`;

function getPluginFiles() {
  return [
    {
      name: 'plugin.json',
      content: `${JSON.stringify(
        {
          name: VOICE_PLUGIN_NAME,
          version: PLUGIN_VERSION,
          description: 'Antigravity 任务完成/失败语音提醒插件',
          author: 'agy-aio',
          main: 'notify-hook.mjs'
        },
        null,
        2
      )}\n`
    },
    {
      name: 'hooks.json',
      content: `${JSON.stringify(
        {
          [VOICE_PLUGIN_NAME]: {
            Stop: [{ type: 'command', command: 'node ./notify-hook.mjs', timeout: 5 }]
          }
        },
        null,
        2
      )}\n`
    },
    { name: 'notify-hook.mjs', content: NOTIFY_HOOK_SOURCE }
  ];
}

export async function installVoiceNotify({
  pluginsRoot,
  pluginsDir,
  config,
  platformInfo,
  env = process.env,
  dryRun = false
} = {}) {
  const { info, pluginRoot, pluginDir } = resolvePluginPaths({
    platformInfo,
    env,
    pluginsRoot,
    pluginsDir
  });
  const activeConfig = normalizeVoiceConfig(config || loadVoiceConfig({ platformInfo: info, env }));
  const files = getPluginFiles();

  if (!dryRun) {
    fs.mkdirSync(pluginDir, { recursive: true });
    for (const file of files) {
      atomicWriteFile(path.join(pluginDir, file.name), file.content, { platformInfo: info });
    }
    if (activeConfig.mode === 'pack') {
      try {
        await ensureVoicePack(activeConfig.pack, { platformInfo: info, env });
      } catch {
        // Non-fatal during install: hook falls back to TTS when offline/uncached.
      }
    }
  }

  return {
    installed: !dryRun,
    dryRun: Boolean(dryRun),
    pluginRoot,
    pluginDir,
    config: activeConfig,
    files: files.map(file => path.join(pluginDir, file.name))
  };
}

export function uninstallVoiceNotify({
  pluginsRoot,
  pluginsDir,
  platformInfo,
  env = process.env,
  dryRun = false
} = {}) {
  const { pluginDir } = resolvePluginPaths({ platformInfo, env, pluginsRoot, pluginsDir });
  const existed = fs.existsSync(pluginDir);
  if (!dryRun && existed) fs.rmSync(pluginDir, { recursive: true, force: true });

  return {
    removed: existed && !dryRun,
    alreadyAbsent: !existed,
    dryRun: Boolean(dryRun),
    pluginDir
  };
}
