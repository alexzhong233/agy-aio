// Boot animation orchestration for Antigravity via wynneceles/ai-boot-animations.
// Downloads official upstream releases on demand (never bundled in repo) and lets
// users freely install, switch between Gemini / Claude / GPT illustrations, and uninstall.
// Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import {
  getPlatformInfo,
  atomicCopy,
  atomicWriteFile,
  chownToRealUser
} from '../platform.mjs';
import { getLatestReleaseByPrefix, downloadFile, extractZip } from '../net.mjs';
import { resignAppBundle } from '../codesign.mjs';
import { compareVersions } from '../version.mjs';

export const BOOT_UPSTREAM_REPO = 'wynneceles/ai-boot-animations';

const MAC_BUNDLE_ID = 'io.github.celestewynne0506-pixel.antigravity-boot-animation';
const MAC_APP_NAME = 'AntigravityBootAnimation.app';
const MAC_EXE_NAME = 'AntigravityBootAnimation';
const WIN_APP_NAME = 'AntigravityBootAnimation';
const WIN_EXE_NAME = 'AntigravityBootAnimation.exe';
const DOWNLOAD_TIMEOUT_MS = 300000;

export const BOOT_THEMES = {
  gemini: {
    id: 'gemini',
    name: 'Gemini 双剑少女',
    shortName: 'Gemini',
    symbol: '✦',
    description: '发光线稿 → 剑尖星芒 → 双剑相击（Antigravity 默认）',
    tagPrefix: 'gemini-v',
    macAsset: 'AntigravityBootAnimation.zip',
    winAsset: 'AntigravityBootAnimation-Windows.zip',
    macRootDir: 'AntigravityBootAnimation',
    macAppName: 'AntigravityBootAnimation.app',
    winRootDir: 'AntigravityBootAnimation-Windows',
    configPatch: {
      fadeStartSeconds: 12.93,
      showSubtitles: false,
      subtitles: [
        { text: 'Where twin stars align, my blades carve a new horizon.', start: 2.68, end: 6.86 },
        { text: 'Ready to rewrite the universe?', start: 8.0, end: 10.2 }
      ]
    }
  },
  claude: {
    id: 'claude',
    name: '月下持剑少女 (Claude)',
    shortName: 'Claude',
    symbol: '✨',
    description: '线稿 → 上色 → 剑光、火凤、烟花',
    tagPrefix: 'v',
    macAsset: 'ClaudeBootAnimation.zip',
    winAsset: 'ClaudeBootAnimation-Windows.zip',
    macRootDir: 'ClaudeBootAnimation',
    macAppName: 'ClaudeBootAnimation.app',
    winRootDir: 'ClaudeBootAnimation-Windows',
    configPatch: {
      fadeStartSeconds: 10.767,
      showSubtitles: true,
      subtitles: [
        { text: 'Under the moonlight... the blade awakens.', start: 4.087, end: 7.189 },
        { text: 'I am Claude. Ask me anything.', start: 8.281, end: 11.3 }
      ]
    }
  },
  gpt: {
    id: 'gpt',
    name: '星空塔罗龙娘 (GPT)',
    shortName: 'GPT',
    symbol: '🌙',
    description: '展翅、七张牌亮起 → 光带环绕 → 甩牌挡嘴',
    tagPrefix: 'gpt-v',
    macAsset: 'GPTBootAnimation.zip',
    winAsset: 'GPTBootAnimation-Windows.zip',
    macRootDir: 'GPTBootAnimation',
    macAppName: 'GPTBootAnimation.app',
    winRootDir: 'GPTBootAnimation-Windows',
    configPatch: {
      fadeStartSeconds: 11.4,
      showSubtitles: true,
      subtitles: [
        { text: 'Every answer... is already in my hand.', start: 3.2, end: 7.2 },
        { text: 'All I lack... is your question.', start: 8.65, end: 11.6 }
      ]
    }
  }
};

const THEME_ALIASES = new Map([
  ['gemini', 'gemini'],
  ['agy', 'gemini'],
  ['antigravity', 'gemini'],
  ['claude', 'claude'],
  ['gpt', 'gpt'],
  ['codex', 'gpt'],
  ['chatgpt', 'gpt']
]);

const DEFAULT_PREFERENCES = {
  playIntro: true,
  loopBackground: true,
  fadeDurationSeconds: 1.2,
  residualAlpha: 0.25,
  introVolume: 1.0,
  subtitleFadeSeconds: 0.5,
  subtitleWidthRatio: 0.6
};

const CUSTOM_THEME_INFO = {
  id: 'custom',
  name: '自定义本地视频',
  shortName: 'Custom',
  symbol: '🎞',
  description: '用户自定义本地 MP4 开场动画与循环壁纸'
};

function parseUnitRatio(value, label) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 1) {
    throw new Error(`${label} 必须是 0 到 1 之间的数值`);
  }
  return Math.round(num * 1000) / 1000;
}

export function normalizeBootPreferences(input = {}, existingConfig = {}) {
  const base =
    existingConfig && typeof existingConfig === 'object' && !Array.isArray(existingConfig)
      ? existingConfig
      : {};
  const patch = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const next = { ...DEFAULT_PREFERENCES, ...base };

  if (patch.playIntro !== undefined) next.playIntro = Boolean(patch.playIntro);
  if (patch.loopBackground !== undefined) next.loopBackground = Boolean(patch.loopBackground);
  if (patch.showSubtitles !== undefined) next.showSubtitles = Boolean(patch.showSubtitles);

  if (patch.residualAlpha !== undefined) {
    next.residualAlpha = parseUnitRatio(patch.residualAlpha, 'residualAlpha');
  } else {
    const existingAlpha = Number(next.residualAlpha);
    next.residualAlpha =
      Number.isFinite(existingAlpha) && existingAlpha >= 0 && existingAlpha <= 1
        ? existingAlpha
        : DEFAULT_PREFERENCES.residualAlpha;
  }

  if (patch.introVolume !== undefined) {
    next.introVolume = parseUnitRatio(patch.introVolume, 'introVolume');
  } else {
    const existingVol = Number(next.introVolume);
    next.introVolume =
      Number.isFinite(existingVol) && existingVol >= 0 && existingVol <= 1
        ? existingVol
        : DEFAULT_PREFERENCES.introVolume;
  }

  return next;
}

export function normalizeBootTheme(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  const canonical = THEME_ALIASES.get(raw);
  if (!canonical) {
    throw new Error(`未知开机动画主题 "${value}"，可选：gemini、claude、gpt`);
  }
  return canonical;
}

export function listBootThemes() {
  return Object.values(BOOT_THEMES).map(theme => ({
    id: theme.id,
    name: theme.name,
    shortName: theme.shortName,
    symbol: theme.symbol,
    description: theme.description,
    tagPrefix: theme.tagPrefix
  }));
}

export function mergeThemeConfig(existingConfig, themeId) {
  const canonical = normalizeBootTheme(themeId);
  const spec = BOOT_THEMES[canonical];
  const base =
    existingConfig && typeof existingConfig === 'object' && !Array.isArray(existingConfig)
      ? existingConfig
      : {};

  return {
    ...DEFAULT_PREFERENCES,
    ...base,
    fadeStartSeconds: spec.configPatch.fadeStartSeconds,
    showSubtitles: spec.configPatch.showSubtitles,
    subtitles: spec.configPatch.subtitles.map(item => ({ ...item }))
  };
}

function platformOf(info) {
  return (info && (info.os || info.platform)) || process.platform;
}

function resolveInfo(platformInfo, env) {
  return platformInfo || getPlatformInfo({ env });
}

function isSupportedOs(os) {
  return os === 'darwin' || os === 'win32';
}

function getStatePath(info) {
  return path.join(info.dataDir, 'boot-animation.json');
}

function readState(statePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(statePath, state, info) {
  atomicWriteFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { platformInfo: info });
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function inferThemeFromConfig(config) {
  if (!config || typeof config !== 'object') return null;
  const fade = Number(config.fadeStartSeconds);
  if (!Number.isFinite(fade)) return null;
  if (Math.abs(fade - 10.767) < 0.15) return 'claude';
  if (Math.abs(fade - 11.4) < 0.15) return 'gpt';
  if (Math.abs(fade - 12.93) < 0.25) return 'gemini';
  return null;
}

function probeWindowsRunRegistryDir() {
  if (process.platform !== 'win32') return null;
  try {
    const script =
      `$p = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '${WIN_APP_NAME}' -ErrorAction SilentlyContinue).'${WIN_APP_NAME}'; ` +
      `if ($p) { Write-Output $p }`;
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 8000 }
    ).trim();
    if (!output) return null;
    const exePath = output.replace(/^"+|"+$/g, '').trim();
    return exePath ? path.dirname(exePath) : null;
  } catch {
    return null;
  }
}

function resolvePaths({ platformInfo, env = process.env, installDir, skipSystemProbe = false } = {}) {
  const info = resolveInfo(platformInfo, env);
  const os = platformOf(info);
  const statePath = getStatePath(info);
  const state = readState(statePath);
  const cacheRoot = path.join(info.dataDir, 'cache', 'boot-animation');

  if (os === 'darwin') {
    const appPath = path.join(info.realUserHome, 'Applications', MAC_APP_NAME);
    const plistPath = path.join(info.realUserHome, 'Library', 'LaunchAgents', `${MAC_BUNDLE_ID}.plist`);
    const configDir = path.join(info.realUserHome, 'Library', 'Application Support', 'AntigravityBootAnimation');
    const configPath = path.join(configDir, 'config.json');
    const logPath = path.join(info.realUserHome, 'Library', 'Logs', 'AntigravityBootAnimation.log');
    return {
      info,
      os,
      supported: true,
      statePath,
      state,
      cacheRoot,
      appPath,
      plistPath,
      configDir,
      configPath,
      logPath,
      installDir: path.dirname(appPath)
    };
  }

  if (os === 'win32') {
    const appData = (env && env.APPDATA) || path.join(info.realUserHome, 'AppData', 'Roaming');
    const localAppData = (env && env.LOCALAPPDATA) || path.join(info.realUserHome, 'AppData', 'Local');
    const configDir = path.join(appData, WIN_APP_NAME);
    const configPath = path.join(configDir, 'config.json');
    const logDir = path.join(localAppData, WIN_APP_NAME);

    let resolvedDir = null;
    if (installDir) {
      resolvedDir = path.resolve(installDir);
    } else if (state.installDir && fs.existsSync(path.join(state.installDir, WIN_EXE_NAME))) {
      resolvedDir = path.resolve(state.installDir);
    } else if (!skipSystemProbe) {
      const regDir = probeWindowsRunRegistryDir();
      if (regDir && fs.existsSync(path.join(regDir, WIN_EXE_NAME))) {
        resolvedDir = path.resolve(regDir);
      }
    }

    if (!resolvedDir) {
      const fallbackDir = path.join(localAppData, 'Programs', WIN_APP_NAME);
      if (fs.existsSync(path.join(fallbackDir, WIN_EXE_NAME))) {
        resolvedDir = path.resolve(fallbackDir);
      }
    }

    return {
      info,
      os,
      supported: true,
      statePath,
      state,
      cacheRoot,
      appPath: resolvedDir ? path.join(resolvedDir, WIN_EXE_NAME) : null,
      configDir,
      configPath,
      logDir,
      installDir: resolvedDir
    };
  }

  return {
    info,
    os,
    supported: false,
    statePath,
    state,
    cacheRoot,
    appPath: null,
    configDir: null,
    configPath: null,
    installDir: null
  };
}

function isBootProcessRunning(os) {
  if (os === 'darwin') {
    try {
      execFileSync('pgrep', ['-f', `${MAC_APP_NAME}/Contents/MacOS/${MAC_EXE_NAME}`], {
        stdio: 'ignore',
        timeout: 5000
      });
      return true;
    } catch {
      return false;
    }
  }
  if (os === 'win32') {
    try {
      const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${WIN_EXE_NAME}`, '/NH'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 5000
      });
      return out.toLowerCase().includes(WIN_EXE_NAME.toLowerCase());
    } catch {
      return false;
    }
  }
  return false;
}

function stopBootProcess(paths) {
  if (paths.os === 'darwin') {
    if (typeof process.getuid === 'function' || paths.info.realUid != null) {
      const uid = paths.info.realUid ?? process.getuid();
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${MAC_BUNDLE_ID}`], {
          stdio: 'ignore',
          timeout: 8000
        });
      } catch {
        // Service may not be loaded.
      }
    }
    try {
      execFileSync('pkill', ['-f', `${MAC_APP_NAME}/Contents/MacOS/${MAC_EXE_NAME}`], {
        stdio: 'ignore',
        timeout: 5000
      });
    } catch {
      // Process may not be running.
    }
    return;
  }

  if (paths.os === 'win32') {
    try {
      execFileSync('taskkill', ['/F', '/IM', WIN_EXE_NAME], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 8000
      });
    } catch {
      // Process may not be running.
    }
  }
}

function startBootProcess(paths) {
  if (paths.os === 'darwin') {
    const uid = paths.info.realUid ?? (typeof process.getuid === 'function' ? process.getuid() : null);
    if (uid != null && paths.plistPath && fs.existsSync(paths.plistPath)) {
      try {
        execFileSync('launchctl', ['bootstrap', `gui/${uid}`, paths.plistPath], {
          stdio: 'ignore',
          timeout: 8000
        });
        return true;
      } catch {
        // Fall through to opening the app directly.
      }
    }
    if (paths.appPath && fs.existsSync(paths.appPath)) {
      const child = spawn('open', ['-g', paths.appPath], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
      return true;
    }
    return false;
  }

  if (paths.os === 'win32') {
    const exePath = paths.installDir ? path.join(paths.installDir, WIN_EXE_NAME) : paths.appPath;
    if (!exePath || !fs.existsSync(exePath)) return false;
    const child = spawn(exePath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.on('error', () => {});
    child.unref();
    return true;
  }

  return false;
}

function findDirRecursive(baseDir, predicate, maxDepth = 4) {
  if (!baseDir || !fs.existsSync(baseDir)) return null;
  if (predicate(baseDir)) return baseDir;
  if (maxDepth <= 0) return null;

  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findDirRecursive(path.join(baseDir, entry.name), predicate, maxDepth - 1);
    if (found) return found;
  }
  return null;
}

function locateExtractedMedia(extractedDir, os, themeSpec) {
  if (!extractedDir || !fs.existsSync(extractedDir)) return null;

  if (os === 'darwin') {
    const appDir = findDirRecursive(
      extractedDir,
      dir => dir.endsWith('.app') && fs.existsSync(path.join(dir, 'Contents', 'Resources', 'intro.mp4')),
      4
    );
    if (!appDir) return null;
    const resDir = path.join(appDir, 'Contents', 'Resources');
    const introPath = path.join(resDir, 'intro.mp4');
    const loopPath = path.join(resDir, 'loop.mp4');
    if (!fs.existsSync(introPath) || !fs.existsSync(loopPath)) return null;

    const packageRoot = findDirRecursive(
      extractedDir,
      dir => fs.existsSync(path.join(dir, themeSpec.macAppName)),
      3
    );

    return {
      introPath,
      loopPath,
      loopX2Path: null,
      appBundlePath: appDir,
      packageRoot: packageRoot || path.dirname(appDir)
    };
  }

  if (os === 'win32') {
    const assetsDir = findDirRecursive(
      extractedDir,
      dir =>
        fs.existsSync(path.join(dir, 'intro.mp4')) && fs.existsSync(path.join(dir, 'loop.mp4')),
      4
    );
    if (!assetsDir) return null;
    const packageRoot = path.dirname(assetsDir);
    const loopX2 = path.join(assetsDir, 'loop-x2.mp4');
    return {
      introPath: path.join(assetsDir, 'intro.mp4'),
      loopPath: path.join(assetsDir, 'loop.mp4'),
      loopX2Path: fs.existsSync(loopX2) ? loopX2 : null,
      packageRoot
    };
  }

  return null;
}

function scanCachedThemes(cacheRoot, os) {
  const cachedThemes = [];
  const cachedTags = {};

  for (const theme of Object.values(BOOT_THEMES)) {
    const themeDir = path.join(cacheRoot, theme.id);
    let tagEntries;
    try {
      tagEntries = fs.readdirSync(themeDir, { withFileTypes: true }).filter(e => e.isDirectory());
    } catch {
      continue;
    }

    for (const entry of tagEntries) {
      const extractedDir = path.join(themeDir, entry.name, os, 'extracted');
      if (locateExtractedMedia(extractedDir, os, theme)) {
        if (!cachedThemes.includes(theme.id)) cachedThemes.push(theme.id);
        cachedTags[theme.id] = entry.name;
      }
    }
  }

  return { cachedThemes, cachedTags };
}

export function getBootAnimationStatus({
  platformInfo,
  env = process.env,
  installDir,
  skipProcessCheck = false,
  skipSystemProbe = false
} = {}) {
  const paths = resolvePaths({ platformInfo, env, installDir, skipSystemProbe });
  const themes = listBootThemes();

  if (!paths.supported) {
    return {
      supported: false,
      os: paths.os,
      installed: false,
      running: false,
      installDir: null,
      appPath: null,
      configPath: null,
      activeTheme: null,
      activeThemeInfo: null,
      cachedThemes: [],
      cachedTags: {},
      themes
    };
  }

  const installed =
    paths.os === 'darwin'
      ? Boolean(paths.appPath && fs.existsSync(paths.appPath))
      : Boolean(paths.installDir && fs.existsSync(path.join(paths.installDir, WIN_EXE_NAME)));

  const running = installed && !skipProcessCheck ? isBootProcessRunning(paths.os) : false;
  const config = readJsonSafe(paths.configPath);

  let activeTheme = null;
  if (installed) {
    const rawStateTheme = paths.state.activeTheme;
    if (rawStateTheme === 'custom') {
      activeTheme = 'custom';
    } else if (rawStateTheme && BOOT_THEMES[rawStateTheme]) {
      activeTheme = rawStateTheme;
    } else {
      activeTheme = inferThemeFromConfig(config) || 'gemini';
    }
  }

  const { cachedThemes, cachedTags } = scanCachedThemes(paths.cacheRoot, paths.os);
  const preferences = normalizeBootPreferences({}, config || {});

  return {
    supported: true,
    os: paths.os,
    installed,
    running,
    installDir: paths.installDir,
    appPath: paths.appPath,
    configPath: paths.configPath,
    activeTheme,
    activeThemeInfo:
      activeTheme === 'custom'
        ? CUSTOM_THEME_INFO
        : activeTheme
          ? BOOT_THEMES[activeTheme]
          : null,
    activeThemeTag:
      activeTheme && activeTheme !== 'custom'
        ? (paths.state.themes && paths.state.themes[activeTheme] && paths.state.themes[activeTheme].tag) ||
          (activeTheme === 'gemini' ? paths.state.installedTag || null : null)
        : null,
    installedTag: paths.state.installedTag || null,
    cachedThemes,
    cachedTags,
    preferences,
    customMedia: paths.state.customMedia || null,
    themes
  };
}

function isBootInstalled(paths) {
  return paths.os === 'darwin'
    ? Boolean(paths.appPath && fs.existsSync(paths.appPath))
    : Boolean(paths.installDir && fs.existsSync(path.join(paths.installDir, WIN_EXE_NAME)));
}

function validateMp4File(rawPath, label) {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed) return null;
  const resolved = path.resolve(trimmed);
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch {
    throw new Error(`${label} 文件不存在: ${resolved}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} 必须是普通 .mp4 文件: ${resolved}`);
  }
  if (!/\.mp4$/i.test(resolved)) {
    throw new Error(`${label} 必须是 .mp4 视频文件: ${resolved}`);
  }
  return resolved;
}

export function updateBootPreferences(
  patch = {},
  {
    installDir,
    dryRun = false,
    restart = true,
    platformInfo,
    env = process.env,
    skipSystemProbe
  } = {}
) {
  const paths = resolvePaths({
    platformInfo,
    env,
    installDir,
    skipSystemProbe: skipSystemProbe ?? Boolean(installDir)
  });

  if (!paths.supported) {
    return { updated: false, skipped: true, supported: false };
  }

  const existingConfig = readJsonSafe(paths.configPath) || {};
  const nextConfig = normalizeBootPreferences(patch, existingConfig);
  const installed = isBootInstalled(paths);

  if (dryRun) {
    return {
      updated: false,
      dryRun: true,
      supported: true,
      installed,
      configPath: paths.configPath,
      preferences: {
        playIntro: nextConfig.playIntro,
        loopBackground: nextConfig.loopBackground,
        residualAlpha: nextConfig.residualAlpha,
        introVolume: nextConfig.introVolume
      }
    };
  }

  atomicWriteFile(paths.configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, {
    platformInfo: paths.info
  });

  let restarted = false;
  if (installed && restart) {
    stopBootProcess(paths);
    restarted = startBootProcess(paths);
  }

  return {
    updated: true,
    supported: true,
    installed,
    restarted,
    configPath: paths.configPath,
    preferences: {
      playIntro: nextConfig.playIntro,
      loopBackground: nextConfig.loopBackground,
      residualAlpha: nextConfig.residualAlpha,
      introVolume: nextConfig.introVolume
    }
  };
}

export function applyCustomBootMedia({
  introPath,
  loopPath,
  installDir,
  dryRun = false,
  restart = true,
  skipCodesign = false,
  platformInfo,
  env = process.env,
  skipSystemProbe
} = {}) {
  const paths = resolvePaths({
    platformInfo,
    env,
    installDir,
    skipSystemProbe: skipSystemProbe ?? Boolean(installDir)
  });

  if (!paths.supported) {
    return { applied: false, skipped: true, supported: false };
  }

  const validIntro = validateMp4File(introPath, '开场视频 (intro.mp4)');
  const validLoop = validateMp4File(loopPath, '循环壁纸 (loop.mp4)');
  if (!validIntro && !validLoop) {
    throw new Error('请至少提供 intro.mp4 或 loop.mp4 的本地文件路径');
  }

  const installed = isBootInstalled(paths);
  if (dryRun) {
    return {
      applied: false,
      dryRun: true,
      supported: true,
      installed,
      theme: 'custom',
      introPath: validIntro,
      loopPath: validLoop
    };
  }

  if (!installed) {
    throw new Error('请先安装开机动画底座后再替换本地 MP4');
  }

  stopBootProcess(paths);

  if (paths.os === 'darwin') {
    const resDir = path.join(paths.appPath, 'Contents', 'Resources');
    fs.mkdirSync(resDir, { recursive: true });
    if (validIntro) {
      atomicCopy(validIntro, path.join(resDir, 'intro.mp4'), { platformInfo: paths.info });
    }
    if (validLoop) {
      atomicCopy(validLoop, path.join(resDir, 'loop.mp4'), { platformInfo: paths.info });
    }
    if (!skipCodesign) {
      resignAppBundle(paths.appPath);
    }
  } else if (paths.os === 'win32') {
    const assetsDir = path.join(paths.installDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    if (validIntro) {
      atomicCopy(validIntro, path.join(assetsDir, 'intro.mp4'), { platformInfo: paths.info });
    }
    if (validLoop) {
      const destLoop = path.join(assetsDir, 'loop.mp4');
      const destLoopX2 = path.join(assetsDir, 'loop-x2.mp4');
      atomicCopy(validLoop, destLoop, { platformInfo: paths.info });
      atomicCopy(validLoop, destLoopX2, { platformInfo: paths.info });
      const loopStat = fs.statSync(destLoop);
      const newer = new Date(Math.max(Date.now(), loopStat.mtimeMs + 2000));
      fs.utimesSync(destLoopX2, newer, newer);
    }
  }

  const prevState = readState(paths.statePath);
  const nextState = {
    ...prevState,
    activeTheme: 'custom',
    installDir: paths.installDir || prevState.installDir || null,
    customMedia: {
      introPath: validIntro || (prevState.customMedia && prevState.customMedia.introPath) || null,
      loopPath: validLoop || (prevState.customMedia && prevState.customMedia.loopPath) || null,
      updatedAt: new Date().toISOString()
    }
  };
  writeState(paths.statePath, nextState, paths.info);

  const restarted = restart ? startBootProcess(paths) : false;

  return {
    applied: true,
    supported: true,
    theme: 'custom',
    introPath: validIntro,
    loopPath: validLoop,
    restarted
  };
}

export async function checkBootAnimationReleases({ env = process.env, releaseFetcher } = {}) {
  const entries = Object.values(BOOT_THEMES);
  const settled = await Promise.allSettled(
    entries.map(spec =>
      releaseFetcher
        ? releaseFetcher(spec)
        : getLatestReleaseByPrefix(BOOT_UPSTREAM_REPO, spec.tagPrefix, { env })
    )
  );

  const result = {};
  entries.forEach((spec, idx) => {
    const outcome = settled[idx];
    if (outcome.status === 'fulfilled' && outcome.value && outcome.value.tag) {
      result[spec.id] = {
        id: spec.id,
        name: spec.name,
        tag: outcome.value.tag,
        error: null
      };
    } else {
      const reason = outcome.status === 'rejected' ? outcome.reason : new Error('未返回 release 信息');
      result[spec.id] = {
        id: spec.id,
        name: spec.name,
        tag: null,
        error: reason && reason.message ? reason.message.split('\n')[0] : String(reason)
      };
    }
  });

  return result;
}

async function extractBootZip(zipPath, destDir, os) {
  if (os === 'darwin') {
    fs.mkdirSync(destDir, { recursive: true });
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

function findLatestCachedThemeMedia(info, os, themeSpec) {
  const themeRoot = path.join(info.dataDir, 'cache', 'boot-animation', themeSpec.id);
  let tagEntries;
  try {
    tagEntries = fs.readdirSync(themeRoot, { withFileTypes: true }).filter(e => e.isDirectory());
  } catch {
    return null;
  }

  const prefixRe = new RegExp(`^${themeSpec.tagPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+(?:\\.\\d+)*)$`);
  const candidates = [];
  for (const tagEntry of tagEntries) {
    const cacheDir = path.join(themeRoot, tagEntry.name, os);
    const extractedDir = path.join(cacheDir, 'extracted');
    const media = locateExtractedMedia(extractedDir, os, themeSpec);
    if (!media) continue;
    const m = prefixRe.exec(tagEntry.name);
    candidates.push({
      tag: tagEntry.name,
      ver: m ? m[1] : tagEntry.name,
      cacheDir,
      extractedDir,
      ...media
    });
  }

  candidates.sort((a, b) => compareVersions(b.ver, a.ver) ?? b.tag.localeCompare(a.tag, 'en', { numeric: true }));
  return candidates[0] || null;
}

export async function ensureThemeMedia({
  theme = 'gemini',
  platformInfo,
  env = process.env,
  releaseFetcher,
  dryRun = false
} = {}) {
  const canonical = normalizeBootTheme(theme);
  const spec = BOOT_THEMES[canonical];
  const info = resolveInfo(platformInfo, env);
  const os = platformOf(info);

  if (!isSupportedOs(os)) {
    return { ready: false, supported: false, theme: canonical, reason: 'unsupported-platform' };
  }

  let release;
  try {
    release = releaseFetcher
      ? await releaseFetcher(spec)
      : await getLatestReleaseByPrefix(BOOT_UPSTREAM_REPO, spec.tagPrefix, { env });
  } catch (networkError) {
    const cached = findLatestCachedThemeMedia(info, os, spec);
    if (!cached) throw networkError;
    if (dryRun) {
      return {
        ready: true,
        dryRun: true,
        cached: true,
        offline: true,
        theme: canonical,
        tag: cached.tag,
        assetName: os === 'darwin' ? spec.macAsset : spec.winAsset,
        cacheDir: cached.cacheDir
      };
    }
    return {
      ready: true,
      cached: true,
      offline: true,
      theme: canonical,
      assetName: os === 'darwin' ? spec.macAsset : spec.winAsset,
      ...cached
    };
  }

  const assetName = os === 'darwin' ? spec.macAsset : spec.winAsset;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const matched =
    assets.find(a => a && a.name === assetName) || {
      name: assetName,
      url: `https://github.com/${BOOT_UPSTREAM_REPO}/releases/download/${encodeURIComponent(release.tag)}/${assetName}`
    };

  const cacheDir = path.join(info.dataDir, 'cache', 'boot-animation', canonical, release.tag, os);
  const zipPath = path.join(cacheDir, assetName);
  const extractedDir = path.join(cacheDir, 'extracted');

  if (dryRun) {
    const existing = locateExtractedMedia(extractedDir, os, spec);
    return {
      ready: Boolean(existing),
      dryRun: true,
      cached: Boolean(existing),
      theme: canonical,
      tag: release.tag,
      assetName,
      cacheDir
    };
  }

  const existing = locateExtractedMedia(extractedDir, os, spec);
  if (existing) {
    return {
      ready: true,
      cached: true,
      theme: canonical,
      tag: release.tag,
      assetName,
      cacheDir,
      extractedDir,
      ...existing
    };
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  await downloadFile(matched.url, zipPath, { timeoutMs: DOWNLOAD_TIMEOUT_MS, env });
  fs.rmSync(extractedDir, { recursive: true, force: true });
  await extractBootZip(zipPath, extractedDir, os);

  const media = locateExtractedMedia(extractedDir, os, spec);
  if (!media) {
    throw new Error(`Downloaded ${assetName} (${release.tag}) is missing intro.mp4 / loop.mp4`);
  }

  return {
    ready: true,
    cached: false,
    theme: canonical,
    tag: release.tag,
    assetName,
    cacheDir,
    extractedDir,
    ...media
  };
}

export function applyBootThemeAssets({
  theme,
  media,
  installDir,
  appPath,
  configPath,
  statePath,
  tag,
  platformInfo,
  env = process.env,
  skipCodesign = false,
  dryRun = false
} = {}) {
  const canonical = normalizeBootTheme(theme);
  const paths = resolvePaths({ platformInfo, env, installDir, skipSystemProbe: true });
  const os = paths.os;
  const targetAppPath = appPath || paths.appPath;
  const targetInstallDir = installDir ? path.resolve(installDir) : paths.installDir;
  const targetConfigPath = configPath || paths.configPath;
  const targetStatePath = statePath || paths.statePath;

  if (!isSupportedOs(os)) {
    return { applied: false, supported: false, theme: canonical };
  }

  if (dryRun) {
    return {
      applied: false,
      dryRun: true,
      theme: canonical,
      appPath: targetAppPath,
      installDir: targetInstallDir,
      configPath: targetConfigPath
    };
  }

  if (os === 'darwin') {
    if (!targetAppPath || !fs.existsSync(targetAppPath)) {
      throw new Error(`AntigravityBootAnimation.app not found at ${targetAppPath}`);
    }
    if (!media || !media.introPath || !media.loopPath) {
      throw new Error('media.introPath and media.loopPath are required');
    }
    const resourcesDir = path.join(targetAppPath, 'Contents', 'Resources');
    fs.mkdirSync(resourcesDir, { recursive: true });
    atomicCopy(media.introPath, path.join(resourcesDir, 'intro.mp4'), { platformInfo: paths.info });
    atomicCopy(media.loopPath, path.join(resourcesDir, 'loop.mp4'), { platformInfo: paths.info });
    if (!skipCodesign) {
      resignAppBundle(targetAppPath);
    }
  } else if (os === 'win32') {
    if (!targetInstallDir || !fs.existsSync(targetInstallDir)) {
      throw new Error(`AntigravityBootAnimation directory not found at ${targetInstallDir}`);
    }
    if (!media || !media.introPath || !media.loopPath) {
      throw new Error('media.introPath and media.loopPath are required');
    }
    const assetsDir = path.join(targetInstallDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const destIntro = path.join(assetsDir, 'intro.mp4');
    const destLoop = path.join(assetsDir, 'loop.mp4');
    const destLoopX2 = path.join(assetsDir, 'loop-x2.mp4');

    atomicCopy(media.introPath, destIntro, { platformInfo: paths.info });
    atomicCopy(media.loopPath, destLoop, { platformInfo: paths.info });

    if (media.loopX2Path && fs.existsSync(media.loopX2Path)) {
      atomicCopy(media.loopX2Path, destLoopX2, { platformInfo: paths.info });
      const loopStat = fs.statSync(destLoop);
      const newer = new Date(Math.max(Date.now(), loopStat.mtimeMs + 2000));
      fs.utimesSync(destLoopX2, newer, newer);
    } else {
      fs.rmSync(destLoopX2, { force: true });
    }
  }

  const existingConfig = readJsonSafe(targetConfigPath);
  const nextConfig = mergeThemeConfig(existingConfig, canonical);
  atomicWriteFile(targetConfigPath, `${JSON.stringify(nextConfig, null, 2)}\n`, {
    platformInfo: paths.info
  });

  const prevState = readState(targetStatePath);
  const nextState = {
    ...prevState,
    activeTheme: canonical,
    installDir: targetInstallDir || prevState.installDir || null,
    installedTag: prevState.installedTag || (canonical === 'gemini' ? tag || null : null),
    themes: {
      ...(prevState.themes && typeof prevState.themes === 'object' ? prevState.themes : {}),
      [canonical]: {
        tag: tag || (media && media.tag) || null,
        updatedAt: new Date().toISOString()
      }
    }
  };
  writeState(targetStatePath, nextState, paths.info);

  return {
    applied: true,
    theme: canonical,
    tag: tag || (media && media.tag) || null,
    appPath: targetAppPath,
    installDir: targetInstallDir,
    configPath: targetConfigPath
  };
}

function installMacBase(baseMedia, paths) {
  const srcApp = baseMedia.appBundlePath;
  if (!srcApp || !fs.existsSync(srcApp)) {
    throw new Error('Downloaded macOS package is missing AntigravityBootAnimation.app');
  }

  const uid = paths.info.realUid ?? (typeof process.getuid === 'function' ? process.getuid() : null);
  stopBootProcess(paths);

  fs.mkdirSync(path.dirname(paths.appPath), { recursive: true });
  fs.mkdirSync(path.dirname(paths.plistPath), { recursive: true });
  fs.rmSync(paths.appPath, { recursive: true, force: true });

  execFileSync('ditto', [srcApp, paths.appPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120000
  });

  try {
    execFileSync('xattr', ['-dr', 'com.apple.quarantine', paths.appPath], {
      stdio: 'ignore',
      timeout: 30000
    });
  } catch {
    // Quarantine attribute may not exist.
  }

  chownToRealUser(paths.appPath, paths.info);

  const exePath = path.join(paths.appPath, 'Contents', 'MacOS', MAC_EXE_NAME);
  const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${MAC_BUNDLE_ID}</string>
  <key>ProgramArguments</key><array><string>${exePath}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
`;
  atomicWriteFile(paths.plistPath, plistXml, { platformInfo: paths.info });

  if (uid != null) {
    try {
      execFileSync('launchctl', ['bootstrap', `gui/${uid}`, paths.plistPath], {
        stdio: 'ignore',
        timeout: 8000
      });
    } catch {
      // Fallback handled by startBootProcess.
    }
  }

  return path.dirname(paths.appPath);
}

function installWindowsBase(baseMedia, installDir) {
  const pkgRoot = baseMedia.packageRoot;
  const installScript = pkgRoot ? path.join(pkgRoot, 'install.ps1') : null;
  if (!installScript || !fs.existsSync(installScript)) {
    throw new Error('Downloaded Windows package is missing install.ps1');
  }

  const psArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', installScript];
  if (installDir) {
    psArgs.push('-Dir', path.resolve(installDir));
  }

  execFileSync('powershell.exe', psArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 180000
  });

  if (installDir) {
    return path.join(path.resolve(installDir), WIN_APP_NAME);
  }
  return probeWindowsRunRegistryDir();
}

export async function installBootAnimation({
  theme = 'gemini',
  installDir,
  dryRun = false,
  restart = true,
  platformInfo,
  env = process.env,
  releaseFetcher
} = {}) {
  const canonical = normalizeBootTheme(theme);
  const paths = resolvePaths({ platformInfo, env, installDir });

  if (!paths.supported) {
    return {
      installed: false,
      skipped: true,
      supported: false,
      reason: 'unsupported-platform',
      theme: canonical
    };
  }

  if (dryRun) {
    return {
      installed: false,
      dryRun: true,
      supported: true,
      theme: canonical,
      installDir: paths.installDir,
      appPath: paths.appPath,
      configPath: paths.configPath
    };
  }

  const baseMedia = await ensureThemeMedia({
    theme: 'gemini',
    platformInfo: paths.info,
    env,
    releaseFetcher,
    dryRun: false
  });

  let actualInstallDir = paths.installDir;
  if (paths.os === 'darwin') {
    actualInstallDir = installMacBase(baseMedia, paths);
  } else if (paths.os === 'win32') {
    actualInstallDir = installWindowsBase(baseMedia, installDir);
  }

  const nextState = {
    ...readState(paths.statePath),
    activeTheme: 'gemini',
    installDir: actualInstallDir || paths.installDir || null,
    installedTag: baseMedia.tag || null
  };
  writeState(paths.statePath, nextState, paths.info);

  const updatedPaths = resolvePaths({
    platformInfo: paths.info,
    env,
    installDir: actualInstallDir || installDir,
    skipSystemProbe: true
  });

  if (canonical === 'gemini') {
    applyBootThemeAssets({
      theme: 'gemini',
      media: baseMedia,
      installDir: updatedPaths.installDir,
      appPath: updatedPaths.appPath,
      configPath: updatedPaths.configPath,
      statePath: updatedPaths.statePath,
      tag: baseMedia.tag,
      platformInfo: paths.info,
      env
    });
  } else {
    const themeMedia = await ensureThemeMedia({
      theme: canonical,
      platformInfo: paths.info,
      env,
      releaseFetcher,
      dryRun: false
    });
    stopBootProcess(updatedPaths);
    applyBootThemeAssets({
      theme: canonical,
      media: themeMedia,
      installDir: updatedPaths.installDir,
      appPath: updatedPaths.appPath,
      configPath: updatedPaths.configPath,
      statePath: updatedPaths.statePath,
      tag: themeMedia.tag,
      platformInfo: paths.info,
      env
    });
  }

  if (restart) {
    startBootProcess(updatedPaths);
  }

  return {
    installed: true,
    supported: true,
    theme: canonical,
    tag: baseMedia.tag,
    installDir: updatedPaths.installDir,
    appPath: updatedPaths.appPath,
    configPath: updatedPaths.configPath
  };
}

export async function switchBootTheme({
  theme,
  installDir,
  dryRun = false,
  platformInfo,
  env = process.env,
  releaseFetcher
} = {}) {
  const canonical = normalizeBootTheme(theme);
  const paths = resolvePaths({ platformInfo, env, installDir });

  if (!paths.supported) {
    return {
      switched: false,
      skipped: true,
      supported: false,
      reason: 'unsupported-platform',
      theme: canonical
    };
  }

  const status = getBootAnimationStatus({
    platformInfo: paths.info,
    env,
    installDir,
    skipProcessCheck: true
  });

  if (!status.installed) {
    const installed = await installBootAnimation({
      theme: canonical,
      installDir,
      dryRun,
      platformInfo: paths.info,
      env,
      releaseFetcher
    });
    return {
      switched: !dryRun && Boolean(installed.installed),
      autoInstalledBase: !dryRun,
      ...installed
    };
  }

  if (dryRun) {
    const mediaPreview = await ensureThemeMedia({
      theme: canonical,
      platformInfo: paths.info,
      env,
      releaseFetcher,
      dryRun: true
    }).catch(() => ({ theme: canonical, tag: null }));
    return {
      switched: false,
      dryRun: true,
      supported: true,
      theme: canonical,
      tag: mediaPreview.tag || null,
      installDir: status.installDir,
      appPath: status.appPath
    };
  }

  const media = await ensureThemeMedia({
    theme: canonical,
    platformInfo: paths.info,
    env,
    releaseFetcher,
    dryRun: false
  });

  const resolvedPaths = resolvePaths({
    platformInfo: paths.info,
    env,
    installDir: status.installDir,
    skipSystemProbe: true
  });

  stopBootProcess(resolvedPaths);

  const applied = applyBootThemeAssets({
    theme: canonical,
    media,
    installDir: resolvedPaths.installDir,
    appPath: resolvedPaths.appPath,
    configPath: resolvedPaths.configPath,
    statePath: resolvedPaths.statePath,
    tag: media.tag,
    platformInfo: paths.info,
    env
  });

  const restarted = startBootProcess(resolvedPaths);

  return {
    switched: true,
    supported: true,
    theme: canonical,
    tag: media.tag,
    cached: Boolean(media.cached),
    restarted,
    ...applied
  };
}

export function uninstallBootAnimation({
  dryRun = false,
  clearCache = false,
  platformInfo,
  env = process.env,
  installDir,
  skipSystemProbe = false
} = {}) {
  const paths = resolvePaths({ platformInfo, env, installDir, skipSystemProbe });

  if (!paths.supported) {
    return { removed: false, skipped: true, supported: false, reason: 'unsupported-platform' };
  }

  const installed =
    paths.os === 'darwin'
      ? Boolean(paths.appPath && fs.existsSync(paths.appPath))
      : Boolean(paths.installDir && fs.existsSync(path.join(paths.installDir, WIN_EXE_NAME)));

  if (dryRun) {
    return {
      removed: false,
      dryRun: true,
      supported: true,
      alreadyAbsent: !installed,
      installDir: paths.installDir,
      appPath: paths.appPath,
      configDir: paths.configDir
    };
  }

  stopBootProcess(paths);

  if (paths.os === 'darwin') {
    fs.rmSync(paths.plistPath, { force: true });
    fs.rmSync(paths.appPath, { recursive: true, force: true });
    fs.rmSync(paths.configDir, { recursive: true, force: true });
    fs.rmSync(paths.logPath, { force: true });
    try {
      execFileSync('defaults', ['delete', MAC_BUNDLE_ID], { stdio: 'ignore', timeout: 5000 });
    } catch {
      // Defaults domain may not exist.
    }
  } else if (paths.os === 'win32') {
    if (process.platform === 'win32') {
      const targetExe = paths.installDir ? path.join(paths.installDir, WIN_EXE_NAME) : '';
      const escapedExe = targetExe.replace(/'/g, "''");
      const psScript =
        `Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '${WIN_APP_NAME}' -ErrorAction SilentlyContinue; ` +
        (targetExe
          ? `Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences' -Name '${escapedExe}' -ErrorAction SilentlyContinue;`
          : '');
      try {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 8000
        });
      } catch {
        // Registry cleanup is best-effort.
      }
    }

    if (paths.installDir && fs.existsSync(paths.installDir)) {
      fs.rmSync(paths.installDir, { recursive: true, force: true });
      const parentDir = path.dirname(paths.installDir);
      if (path.basename(parentDir) === 'AIBootAnimations') {
        try {
          if (fs.readdirSync(parentDir).length === 0) {
            fs.rmdirSync(parentDir);
          }
        } catch {
          // Ignore if non-empty or inaccessible.
        }
      }
    }
    if (paths.configDir) fs.rmSync(paths.configDir, { recursive: true, force: true });
    if (paths.logDir) fs.rmSync(paths.logDir, { recursive: true, force: true });
  }

  fs.rmSync(paths.statePath, { force: true });
  if (clearCache) {
    fs.rmSync(paths.cacheRoot, { recursive: true, force: true });
  }

  return {
    removed: installed,
    alreadyAbsent: !installed,
    supported: true,
    cacheCleared: Boolean(clearCache),
    installDir: paths.installDir,
    appPath: paths.appPath
  };
}
