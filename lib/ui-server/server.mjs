// agy-aio 本机 Web 控制面板服务端。纯 Node.js ESM，零 npm 依赖。
// 仅绑定 127.0.0.1，所有写操作都要求同源回环请求 + CSRF 安全令牌。
// 同时提供两种挂载方式：startUiServer（独立本地服务）与 attachToSidecarApp（Antigravity Sidecar）。

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getPlatformInfo, detectInstallations, isAntigravityRunning, detectLocalProxyPort } from '../platform.mjs';
import {
  getConfigPath,
  getDefaultConfig,
  loadConfig,
  saveConfig,
  updateProxyEndpoint,
  syncConfigToTarget
} from '../config.mjs';
import {
  getLatestRelease,
  GITHUB_MIRROR_PRESETS,
  normalizeMirrorUrl,
  loadMirrorConfig,
  saveMirrorConfig
} from '../net.mjs';
import { launchAntigravity, getCdpStatus } from '../launcher.mjs';
import { getCapsuleStatus } from '../modules/capsule.mjs';
import {
  getLocalizationStatus,
  evaluateLocalizationCompatibility,
  UPSTREAM_REPO as L10N_REPO
} from '../modules/localization.mjs';
import { getProxyStatus, testProxyConnectivity } from '../modules/proxy.mjs';
import {
  getBootAnimationStatus,
  checkBootAnimationReleases,
  installBootAnimation,
  switchBootTheme,
  uninstallBootAnimation,
  normalizeBootTheme,
  updateBootPreferences,
  applyCustomBootMedia
} from '../modules/boot-animation.mjs';
import {
  PET_UPSTREAM_REPO,
  getPetStatus,
  launchPet
} from '../modules/pet.mjs';
import {
  VOICE_MODES,
  VOICE_PACKS,
  normalizeVoiceMode,
  normalizeVoicePack,
  normalizeVoiceConfig,
  loadVoiceConfig,
  saveVoiceConfig,
  ensureVoicePack,
  getVoiceStatus,
  playVoiceEvent
} from '../modules/voice-notify.mjs';
import {
  FAST_UPSTREAM_REPO,
  getFastStatus,
  installFast,
  uninstallFast
} from '../modules/fast.mjs';
import {
  POWERTOOLS_UPSTREAM_REPO,
  getPowertoolsStatus,
  installPowertools,
  uninstallPowertools
} from '../modules/powertools.mjs';
import {
  getPanelPluginStatus,
  installPanelPlugin,
  uninstallPanelPlugin
} from '../modules/panel-plugin.mjs';
import { runInstall } from '../commands/install.mjs';
import { runRestore } from '../commands/restore.mjs';
import { runUninstall } from '../commands/uninstall.mjs';
import {
  isValidLoopbackHostHeader,
  readJsonBody,
  createAsyncWriteLock,
  httpError
} from '../http-security.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.join(HERE, 'index.html');

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const BIND_HOST = '127.0.0.1';
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const MAX_JSON_BYTES = 65536;

const CAPSULE_REPO = 'Lumidarin/agy-capsule';
const PROXY_REPO = 'yuaotian/antigravity-proxy';

const PROXY_TEST_TARGETS = ['daily-cloudcode-pa.googleapis.com', 'oauth2.googleapis.com'];

const GET_API_ROUTES = ['/api/status', '/api/proxy/config'];

const POST_API_ROUTES = [
  '/api/proxy/config',
  '/api/proxy/detect',
  '/api/proxy/test',
  '/api/updates/check',
  '/api/actions/install',
  '/api/actions/restore',
  '/api/actions/uninstall',
  '/api/actions/launch',
  '/api/boot/install',
  '/api/boot/theme',
  '/api/boot/config',
  '/api/boot/custom-media',
  '/api/boot/uninstall',
  '/api/pet/launch',
  '/api/voice/config',
  '/api/voice/test',
  '/api/mirror',
  '/api/fast/install',
  '/api/fast/uninstall',
  '/api/powertools/install',
  '/api/powertools/uninstall',
  '/api/panel/install',
  '/api/panel/uninstall',
  '/api/shutdown'
];

const DETACH_MODULES = ['localization', 'proxy', 'capsule'];

/* ------------------------------------------------------------------ *
 * 安全校验
 * ------------------------------------------------------------------ */

function tokensEqual(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string' || expected.length === 0) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyLoopbackRequest(req, { csrfToken, expectedPort, requireToken = false } = {}) {
  const headers = (req && req.headers) || {};

  if (!isValidLoopbackHostHeader(headers.host, expectedPort)) {
    throw httpError('拒绝非本机回环 Host 请求', 403);
  }

  if (headers.origin !== undefined) {
    let sameOrigin = false;
    try {
      const own = new URL(`http://${String(headers.host).trim()}`);
      const supplied = new URL(String(headers.origin));
      sameOrigin =
        LOOPBACK_HOSTNAMES.has(own.hostname.toLowerCase()) &&
        LOOPBACK_HOSTNAMES.has(supplied.hostname.toLowerCase()) &&
        supplied.origin === own.origin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) throw httpError('拒绝跨源请求', 403);
  }

  if (headers['sec-fetch-site'] && String(headers['sec-fetch-site']).toLowerCase() === 'cross-site') {
    throw httpError('拒绝跨站请求', 403);
  }

  if (requireToken && !tokensEqual(headers['x-agy-aio-token'], csrfToken)) {
    throw httpError('安全令牌缺失或校验失败', 403);
  }
}

/* ------------------------------------------------------------------ *
 * 通用工具
 * ------------------------------------------------------------------ */

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toStringArray(value) {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list
    .map(item => String(item).trim())
    .filter(Boolean);
}

function toIntegerArray(value, label) {
  const list = Array.isArray(value) ? value : toStringArray(value);
  const numbers = list.map(item => Number(item));
  if (numbers.some(n => !Number.isInteger(n) || n < 1 || n > 65535)) {
    throw httpError(`${label} 必须是 1-65535 的整数集合`, 400);
  }
  return numbers;
}

const CDP_MODES = new Set(['native', 'wrapper', 'none']);

// 只把已知的 CDP 模式透传给 runInstall / runRestore，避免任意字符串进入安装流程。
function normalizeCdpMode(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const mode = String(value);
  if (!CDP_MODES.has(mode)) {
    throw httpError('cdpMode 必须是 native、wrapper 或 none', 400);
  }
  return mode;
}

function safeSync(fn, fallback = {}) {
  try {
    return fn();
  } catch (error) {
    return { ...fallback, error: error && error.message ? error.message : String(error) };
  }
}

async function safeAsync(fn, fallback = {}) {
  try {
    return await fn();
  } catch (error) {
    return { ...fallback, error: error && error.message ? error.message : String(error) };
  }
}

function loadConfigSafe(configPath) {
  try {
    const loaded = loadConfig(configPath);
    return { config: loaded.config, exists: loaded.exists, path: loaded.path };
  } catch (error) {
    return {
      config: getDefaultConfig(),
      exists: false,
      path: configPath,
      error: error && error.message ? error.message : String(error)
    };
  }
}

function formatLogArg(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

// 在写锁内临时接管 console.log：既照常打印到终端，又把去除 ANSI 的日志返回给前端。
export async function captureConsoleLogs(fn) {
  const logs = [];
  const original = console.log;
  console.log = (...args) => {
    const line = args.map(formatLogArg).join(' ');
    logs.push(line.replace(ANSI_PATTERN, ''));
    original.apply(console, args);
  };

  try {
    const result = await fn();
    return { result, logs };
  } catch (error) {
    if (error && typeof error === 'object') error.logs = logs;
    throw error;
  } finally {
    console.log = original;
  }
}

// 保存配置后需要同步 config.json 的目录：桌面端 / IDE 的二进制目录与 CLI 所在目录，
// 这些位置都是 Antigravity 实际读取 config.json 的地方。
export function collectSyncDirs(installations, os) {
  const dirs = new Set();
  const add = dirPath => {
    if (!dirPath || typeof dirPath !== 'string') return;
    if (/\.orig$/i.test(dirPath)) return;
    dirs.add(path.resolve(dirPath));
  };

  const entries = isPlainObject(installations) ? installations : {};
  const desktop = Array.isArray(entries.desktop) ? entries.desktop : [];
  const ide = Array.isArray(entries.ide) ? entries.ide : [];
  const cli = Array.isArray(entries.cli) ? entries.cli : [];

  if (os === 'win32') {
    for (const entry of [...desktop, ...ide]) {
      if (!entry) continue;
      add(entry.exePath ? path.dirname(entry.exePath) : entry.resourcesDir || entry.rootDir);
    }
    for (const entry of cli) {
      const bin = entry && (entry.cliBinPath || entry.exePath);
      if (bin) add(path.dirname(bin));
    }
    return [...dirs];
  }

  for (const entry of [...desktop, ...ide]) {
    if (!entry) continue;
    for (const bin of Array.isArray(entry.languageServers) ? entry.languageServers : []) {
      add(path.dirname(bin));
    }
  }
  for (const entry of cli) {
    const bin = entry && (entry.cliBinPath || entry.exePath);
    if (bin) add(path.dirname(bin));
  }
  return [...dirs];
}

function syncConfigEverywhere(installations, os, config, platformInfo) {
  const syncedDirs = [];
  const syncErrors = [];

  for (const dir of collectSyncDirs(installations, os)) {
    try {
      syncConfigToTarget(dir, config, { force: true, platformInfo });
      syncedDirs.push(dir);
    } catch (error) {
      syncErrors.push({ dir, error: error && error.message ? error.message : String(error) });
    }
  }

  return { syncedDirs, syncErrors };
}

/* ------------------------------------------------------------------ *
 * 配置校验
 * ------------------------------------------------------------------ */

function sanitizeRule(rule, index) {
  if (!isPlainObject(rule)) {
    throw httpError(`第 ${index + 1} 条分流规则必须是对象`, 400);
  }
  if (rule.action !== 'direct' && rule.action !== 'proxy') {
    throw httpError(`第 ${index + 1} 条分流规则的 action 必须是 direct 或 proxy`, 400);
  }

  const next = { ...rule };
  next.enabled = rule.enabled !== false;
  next.action = rule.action;
  next.name =
    typeof rule.name === 'string' && rule.name.trim() ? rule.name.trim() : `规则 ${index + 1}`;
  next.domains = toStringArray(rule.domains);
  if (rule.ip_cidrs_v4 !== undefined) next.ip_cidrs_v4 = toStringArray(rule.ip_cidrs_v4);
  return next;
}

function applyProxyRules(config, input) {
  if (!isPlainObject(input)) throw httpError('proxy_rules 必须是对象', 400);

  const baseRules = isPlainObject(config.proxy_rules) ? config.proxy_rules : {};
  const merged = { ...baseRules, ...input };

  if (merged.routing !== undefined) {
    if (!isPlainObject(merged.routing)) throw httpError('proxy_rules.routing 必须是对象', 400);
    const baseRouting = isPlainObject(baseRules.routing) ? baseRules.routing : {};
    const routing = { ...baseRouting, ...merged.routing };

    if (routing.rules !== undefined) {
      if (!Array.isArray(routing.rules)) {
        throw httpError('proxy_rules.routing.rules 必须是数组', 400);
      }
      routing.rules = routing.rules.map((rule, index) => sanitizeRule(rule, index));
    }
    if (routing.default_action !== undefined) {
      if (routing.default_action !== 'direct' && routing.default_action !== 'proxy') {
        throw httpError("proxy_rules.routing.default_action 必须是 'direct' 或 'proxy'", 400);
      }
    }
    merged.routing = routing;
  }

  if (merged.allowed_ports !== undefined) {
    merged.allowed_ports = toIntegerArray(merged.allowed_ports, 'proxy_rules.allowed_ports');
  }

  return merged;
}

function applyFakeIp(config, input) {
  if (!isPlainObject(input)) throw httpError('fake_ip 必须是对象', 400);
  const patch = {};
  if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);
  if (input.cidr !== undefined) {
    if (typeof input.cidr !== 'string' || !input.cidr.trim()) {
      throw httpError('fake_ip.cidr 必须是非空字符串', 400);
    }
    patch.cidr = input.cidr.trim();
  }
  return { ...(isPlainObject(config.fake_ip) ? config.fake_ip : {}), ...patch };
}

function applyTimeout(config, input) {
  if (!isPlainObject(input)) throw httpError('timeout 必须是对象', 400);
  const patch = {};
  for (const key of ['connect_ms', 'send_ms', 'recv_ms']) {
    if (input[key] === undefined) continue;
    const value = Number(input[key]);
    if (!Number.isInteger(value) || value < 1 || value > 600000) {
      throw httpError(`timeout.${key} 必须是 1-600000 的整数`, 400);
    }
    patch[key] = value;
  }
  return { ...(isPlainObject(config.timeout) ? config.timeout : {}), ...patch };
}

/* ------------------------------------------------------------------ *
 * 状态采集
 * ------------------------------------------------------------------ */

export async function buildStatus({ appDir, pluginsDir, env, sidecarMode = false } = {}) {
  const platformInfo = getPlatformInfo({ env });
  const installations = detectInstallations({ appDir, platformInfo, env });
  const configPath = getConfigPath(platformInfo);
  const configResult = loadConfigSafe(configPath);
  const running = isAntigravityRunning();

  const capsule = safeSync(() => getCapsuleStatus({ pluginsDir, platformInfo, installations, env }));
  const localization = safeSync(() =>
    getLocalizationStatus({ appDir, platformInfo, installations, env })
  );
  const proxy = await safeAsync(() =>
    getProxyStatus({
      appDir,
      config: configResult.config,
      platformInfo,
      installations,
      env
    })
  );
  const bootAnimation = safeSync(() => getBootAnimationStatus({ platformInfo, env }));
  const pet = safeSync(() => getPetStatus({ pluginsDir, platformInfo, env }));
  const voice = safeSync(() => getVoiceStatus({ pluginsDir, platformInfo, env }));
  const fast = safeSync(() => getFastStatus({ pluginsDir, platformInfo, env }));
  const powertools = safeSync(() => getPowertoolsStatus({ pluginsDir, platformInfo, env }));
  const mirror = safeSync(() => ({
    ...loadMirrorConfig({ env }),
    presets: GITHUB_MIRROR_PRESETS
  }));
  const panelPlugin = safeSync(() =>
    getPanelPluginStatus({ pluginsDir, platformInfo, env })
  );

  const status = {
    platform: platformInfo,
    node: process.version,
    running,
    installations,
    capsule,
    localization,
    proxy,
    bootAnimation,
    pet,
    voice,
    fast,
    powertools,
    mirror,
    panelPlugin,
    sidecarMode,
    config: configResult.config,
    configPath,
    configExists: configResult.exists
  };
  if (configResult.error) status.configError = configResult.error;
  return status;
}

function normalizeTag(tag) {
  return String(tag == null ? '' : tag)
    .trim()
    .replace(/^v/i, '');
}

/* ------------------------------------------------------------------ *
 * HTTP 助手
 * ------------------------------------------------------------------ */

function sendJson(res, statusCode, payload, headOnly = false) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(headOnly ? undefined : body);
}

function sendHtml(res, html, headOnly = false) {
  const body = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  });
  res.end(headOnly ? undefined : body);
}

function renderPanelHtml(csrfToken) {
  const template = fs.readFileSync(HTML_PATH, 'utf8');
  return template.split('{{CSRF_TOKEN}}').join(String(csrfToken || ''));
}

function errorResult(error) {
  const code = error && Number.isInteger(error.statusCode) ? error.statusCode : 500;
  const status = code >= 400 && code <= 599 ? code : 500;
  const payload = {
    ok: false,
    error: error && error.message ? String(error.message) : '服务器内部错误'
  };
  if (error && Array.isArray(error.logs)) payload.logs = error.logs;
  return { status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) };
}

/* ------------------------------------------------------------------ *
 * 共享 UI 控制器：独立服务与 Sidecar 两种模式共用同一套路由逻辑
 * ------------------------------------------------------------------ */

export function createUiController({
  appDir = '',
  pluginsDir,
  env = process.env,
  sidecarMode = false,
  onShutdown = null
} = {}) {
  const platformInfo = getPlatformInfo({ env });
  const writeLock = createAsyncWriteLock();

  const detectInstalls = () => detectInstallations({ appDir, platformInfo, env });

  async function executeAction(owner, task) {
    const previousExitCode = process.exitCode;
    try {
      return await writeLock.tryRun(() => captureConsoleLogs(task), {
        owner,
        conflictMessage: '已有安装、恢复或卸载操作正在进行，请稍后再试'
      });
    } finally {
      process.exitCode = previousExitCode;
    }
  }

  async function readInput(readBody, options = {}) {
    if (typeof readBody !== 'function') return {};
    return readBody({ maxBytes: MAX_JSON_BYTES, ...options });
  }

  function canonicalModule(name) {
    const key = String(name == null ? '' : name).trim().toLowerCase();
    if (key === 'l10n' || key === 'chinese') return 'localization';
    return key;
  }

  // 只有会修改 Antigravity 本体、需要停机写入的动作才需要脱离执行。
  function shouldDetach(action, body) {
    if (Boolean(body.dryRun)) return false;
    if (action === 'restore') return true;

    const raw = body.only !== undefined && body.only !== null ? body.only : body.layers;
    const requested = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : null;
    const modules = new Set();
    for (const name of requested && requested.length > 0 ? requested : DETACH_MODULES) {
      modules.add(canonicalModule(name));
    }
    const skip = body.skip !== undefined && body.skip !== null ? body.skip : '';
    for (const name of Array.isArray(skip) ? skip : String(skip).split(',')) {
      modules.delete(canonicalModule(name));
    }

    if (modules.has('localization') || modules.has('proxy')) return true;
    if (modules.has('capsule')) {
      if (action === 'install') {
        const effMode = body.cdpMode || getCdpStatus({ platformInfo, installations: detectInstalls() }).mode;
        if (effMode === 'native') return true;
      } else if (action === 'uninstall' && Boolean(body.undoCdp)) {
        if (getCdpStatus({ platformInfo, installations: detectInstalls() }).mode === 'native') return true;
      }
    }
    return false;
  }

  function detachAction(action, body) {
    const info = getPlatformInfo({ env });
    fs.mkdirSync(info.dataDir, { recursive: true });
    const jobFile = path.join(info.dataDir, 'sidecar-job.json');
    const logFile = path.join(
      info.dataDir,
      `sidecar-${action}-${process.pid}-${Date.now()}.log`
    );
    const job = {
      action,
      options: {
        ...body,
        appDir: body.appDir ?? appDir,
        pluginsDir: body.pluginsDir ?? pluginsDir,
        relaunch: body.relaunch !== false
      },
      logFile,
      delayMs: 800
    };
    fs.writeFileSync(jobFile, `${JSON.stringify(job)}\n`, 'utf8');

    const child = spawn(process.execPath, [path.join(HERE, 'detached-runner.mjs'), jobFile], {
      cwd: HERE,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env
    });
    child.unref();

    return {
      ok: true,
      detached: true,
      logFile,
      logs: [
        '检测到 Antigravity 仍在运行，任务已交给后台执行器，待关闭 Antigravity 后继续。',
        `日志文件：${logFile}`
      ]
    };
  }

  function guardAction(action, body) {
    if (sidecarMode && shouldDetach(action, body) && isAntigravityRunning()) {
      return detachAction(action, body);
    }
    return null;
  }

  async function handleGet(pathname) {
    if (pathname === '/api/status') {
      return buildStatus({ appDir, pluginsDir, env, sidecarMode });
    }
    if (pathname === '/api/proxy/config') {
      const configPath = getConfigPath(platformInfo);
      const result = loadConfigSafe(configPath);
      const payload = { config: result.config, exists: result.exists, path: configPath };
      if (result.error) payload.error = result.error;
      return payload;
    }
    throw httpError('接口不存在', 404);
  }

  async function handlePost(pathname, readBody) {
    if (pathname === '/api/proxy/config') {
      const body = await readInput(readBody, { allowEmpty: false });
      const configPath = getConfigPath(platformInfo);
      let config = loadConfigSafe(configPath).config;

      if (body.proxy !== undefined) {
        if (!isPlainObject(body.proxy)) throw httpError('proxy 必须是对象', 400);
        try {
          config = updateProxyEndpoint(config, body.proxy);
        } catch (error) {
          throw httpError(`代理配置无效：${error.message}`, 400);
        }
      }
      if (body.fake_ip !== undefined) config = { ...config, fake_ip: applyFakeIp(config, body.fake_ip) };
      if (body.timeout !== undefined) config = { ...config, timeout: applyTimeout(config, body.timeout) };
      if (body.child_injection !== undefined) config = { ...config, child_injection: Boolean(body.child_injection) };
      if (body.target_processes !== undefined) {
        const list = toStringArray(body.target_processes);
        if (list.length === 0) throw httpError('target_processes 不能为空', 400);
        config = { ...config, target_processes: list };
      }
      if (body.proxy_rules !== undefined) {
        config = { ...config, proxy_rules: applyProxyRules(config, body.proxy_rules) };
      }

      saveConfig(config, configPath, platformInfo);

      let syncedDirs = [];
      let syncErrors = [];
      if (body.sync !== false) {
        const installations = detectInstalls();
        ({ syncedDirs, syncErrors } = syncConfigEverywhere(
          installations,
          platformInfo.os,
          config,
          platformInfo
        ));
      }

      const payload = { ok: true, config, path: configPath, syncedDirs };
      if (syncErrors.length > 0) payload.syncErrors = syncErrors;
      return payload;
    }

    if (pathname === '/api/proxy/detect') {
      await readInput(readBody, { allowEmpty: true });
      const detected = await detectLocalProxyPort({ env });
      return { ok: true, found: Boolean(detected), detected };
    }

    if (pathname === '/api/proxy/test') {
      const body = await readInput(readBody, { allowEmpty: true });
      const configPath = getConfigPath(platformInfo);
      let config = loadConfigSafe(configPath).config;

      if (body.host !== undefined || body.port !== undefined || body.type !== undefined) {
        try {
          config = updateProxyEndpoint(config, { host: body.host, port: body.port, type: body.type });
        } catch (error) {
          throw httpError(`代理配置无效：${error.message}`, 400);
        }
      }

      const results = await Promise.all(
        PROXY_TEST_TARGETS.map(targetHost =>
          testProxyConnectivity(config, { targetHost, targetPort: 443 })
        )
      );
      const allPassed = results.length > 0 && results.every(result => result.ok);
      return { ok: allPassed, results };
    }

    if (pathname === '/api/updates/check') {
      await readInput(readBody, { allowEmpty: true });
      const repos = [
        ['capsule', CAPSULE_REPO],
        ['localization', L10N_REPO],
        ['proxy', PROXY_REPO],
        ['pet', PET_UPSTREAM_REPO],
        ['fast', FAST_UPSTREAM_REPO],
        ['powertools', POWERTOOLS_UPSTREAM_REPO]
      ];

      const [settled, bootUpdates] = await Promise.all([
        Promise.allSettled(repos.map(([, repo]) => getLatestRelease(repo, { env }))),
        checkBootAnimationReleases({ env }).catch(() => null)
      ]);

      const updates = {};
      settled.forEach((outcome, index) => {
        const [key, repo] = repos[index];
        if (outcome.status === 'fulfilled' && outcome.value && outcome.value.tag) {
          updates[key] = {
            repo,
            tag: outcome.value.tag,
            name: outcome.value.name || outcome.value.tag,
            error: null
          };
        } else {
          const reason = outcome.status === 'rejected' ? outcome.reason : new Error('未返回 release 信息');
          updates[key] = {
            repo,
            tag: null,
            name: null,
            error: reason && reason.message ? reason.message.split('\n')[0] : String(reason)
          };
        }
      });

      if (bootUpdates) {
        updates.bootAnimation = bootUpdates;
      }

      const localization = safeSync(() =>
        getLocalizationStatus({ appDir, platformInfo, installations: detectInstalls(), env })
      );
      const clientVersion = localization.clientVersion || null;
      const upstreamTag = updates.localization && updates.localization.tag;

      if (clientVersion && upstreamTag) {
        const normalized = normalizeTag(upstreamTag);
        const compat = evaluateLocalizationCompatibility({ clientVersion, patchVersion: normalized });
        updates.localization.normalizedTag = normalized;
        updates.localization.match = compat.status;
        updates.localization.compatible = compat.compatible;
        updates.localization.message = compat.message;
      }

      return { ok: true, updates, clientVersion };
    }

    if (pathname === '/api/actions/install') {
      const body = await readInput(readBody, { allowEmpty: true });
      const detached = guardAction('install', body);
      if (detached) return detached;

      const cdpMode = normalizeCdpMode(body.cdpMode);
      let bootTheme;
      if (body.bootTheme !== undefined) {
        try {
          bootTheme = normalizeBootTheme(body.bootTheme);
        } catch (error) {
          throw httpError(error.message, 400);
        }
      }
      let voiceMode;
      if (body.voiceMode !== undefined) {
        try {
          voiceMode = normalizeVoiceMode(body.voiceMode);
        } catch (error) {
          throw httpError(error.message, 400);
        }
      }
      let voicePack;
      if (body.voicePack !== undefined) {
        try {
          voicePack = normalizeVoicePack(body.voicePack);
        } catch (error) {
          throw httpError(error.message, 400);
        }
      }
      const { result, logs } = await executeAction('install', () =>
        runInstall({
          ...body,
          // 显式覆盖为已校验的值，保证 cdpMode / bootTheme / voiceMode / voicePack 合法。
          ...(cdpMode ? { cdpMode } : {}),
          ...(bootTheme ? { bootTheme } : {}),
          ...(voiceMode ? { voiceMode } : {}),
          ...(voicePack ? { voicePack } : {}),
          yes: true,
          appDir: body.appDir ?? appDir,
          pluginsDir: body.pluginsDir ?? pluginsDir,
          env
        })
      );
      return { ok: result ? result.ok !== false : true, result, logs };
    }

    if (pathname === '/api/actions/restore') {
      const body = await readInput(readBody, { allowEmpty: true });
      const detached = guardAction('restore', body);
      if (detached) return detached;

      const cdpMode = normalizeCdpMode(body.cdpMode);
      const { result, logs } = await executeAction('restore', () =>
        runRestore({
          ...body,
          ...(cdpMode ? { cdpMode } : {}),
          yes: true,
          appDir: body.appDir ?? appDir,
          pluginsDir: body.pluginsDir ?? pluginsDir,
          env
        })
      );
      return { ok: result ? result.ok !== false : true, result, logs };
    }

    if (pathname === '/api/actions/uninstall') {
      const body = await readInput(readBody, { allowEmpty: true });
      const detached = guardAction('uninstall', body);
      if (detached) return detached;

      const { result, logs } = await executeAction('uninstall', () =>
        runUninstall({
          ...body,
          // 只有布尔 true 才移除 CDP 入口，避免字符串 "false" 被当成真值。
          undoCdp: Boolean(body.undoCdp),
          yes: true,
          appDir: body.appDir ?? appDir,
          pluginsDir: body.pluginsDir ?? pluginsDir,
          env
        })
      );
      return { ok: result ? result.ok !== false : true, result, logs };
    }

    if (pathname === '/api/actions/launch') {
      const body = await readInput(readBody, { allowEmpty: true });
      const installations = detectInstalls();
      const result = launchAntigravity({
        dryRun: Boolean(body.dryRun),
        platformInfo,
        installations
      });
      const ok =
        Boolean(result) &&
        result.supported !== false &&
        (result.launched === true || result.dryRun === true || result.configured === true);
      return { ok, result };
    }

    if (pathname === '/api/boot/install') {
      const body = await readInput(readBody, { allowEmpty: true });
      let theme = 'gemini';
      if (body.theme !== undefined && body.theme !== null && body.theme !== '') {
        try {
          theme = normalizeBootTheme(body.theme);
        } catch (error) {
          throw httpError(error.message, 400);
        }
      }
      const { result, logs } = await executeAction('boot-install', async () => {
        const resBoot = await installBootAnimation({
          theme,
          dryRun: Boolean(body.dryRun),
          installDir: body.installDir,
          platformInfo,
          env
        });
        console.log(
          resBoot.dryRun
            ? `[dry-run] 将安装开机动画（主题：${theme}）`
            : resBoot.installed
              ? `开机动画安装完成（当前插画：${resBoot.theme}）`
              : `开机动画未安装：${resBoot.reason || 'skipped'}`
        );
        return resBoot;
      });
      return { ok: true, result, logs };
    }

    if (pathname === '/api/boot/theme') {
      const body = await readInput(readBody, { allowEmpty: false });
      let theme;
      try {
        if (!body || !body.theme) throw new Error('请指定 theme（gemini、claude 或 gpt）');
        theme = normalizeBootTheme(body.theme);
      } catch (error) {
        throw httpError(error.message, 400);
      }
      const { result, logs } = await executeAction('boot-theme', async () => {
        const resBoot = await switchBootTheme({
          theme,
          dryRun: Boolean(body.dryRun),
          installDir: body.installDir,
          platformInfo,
          env
        });
        console.log(
          resBoot.dryRun
            ? `[dry-run] 将切换开机动画插画为 ${theme}${resBoot.tag ? ` (${resBoot.tag})` : ''}`
            : resBoot.switched
              ? `已切换开机动画插画为 ${resBoot.theme}${resBoot.tag ? ` (${resBoot.tag})` : ''}`
              : `开机动画切换未执行：${resBoot.reason || 'skipped'}`
        );
        return resBoot;
      });
      return { ok: true, result, logs };
    }

    if (pathname === '/api/boot/config') {
      const body = await readInput(readBody, { allowEmpty: false });
      const { result, logs } = await executeAction('boot-config', () => {
        let updated;
        try {
          updated = updateBootPreferences(body, {
            installDir: body.installDir,
            dryRun: Boolean(body.dryRun),
            restart: body.restart !== false,
            platformInfo,
            env
          });
        } catch (error) {
          throw httpError(error.message, 400);
        }
        console.log(
          updated.dryRun
            ? '[dry-run] 将保存开机动画播放与壁纸参数'
            : `已保存开机动画与壁纸参数（透明度 ${Math.round((updated.preferences?.residualAlpha ?? 0.25) * 100)}%）`
        );
        return updated;
      });
      return { ok: true, result, logs };
    }

    if (pathname === '/api/boot/custom-media') {
      const body = await readInput(readBody, { allowEmpty: false });
      const { result, logs } = await executeAction('boot-custom-media', () => {
        let applied;
        try {
          applied = applyCustomBootMedia({
            introPath: body.introPath,
            loopPath: body.loopPath,
            installDir: body.installDir,
            dryRun: Boolean(body.dryRun),
            restart: body.restart !== false,
            platformInfo,
            env
          });
        } catch (error) {
          throw httpError(error.message, 400);
        }
        console.log(
          applied.dryRun
            ? '[dry-run] 将替换本地开机动画 / 壁纸 MP4'
            : '已应用自定义本地 MP4 壁纸 / 开场动画'
        );
        return applied;
      });
      return { ok: true, result, logs };
    }

    if (pathname === '/api/boot/uninstall') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('boot-uninstall', () => {
        const resBoot = uninstallBootAnimation({
          dryRun: Boolean(body.dryRun),
          clearCache: Boolean(body.clearCache),
          installDir: body.installDir,
          platformInfo,
          env
        });
        console.log(
          resBoot.dryRun
            ? resBoot.alreadyAbsent
              ? '[dry-run] 未检测到已安装的开机动画'
              : `[dry-run] 将卸载开机动画：${resBoot.appPath || resBoot.installDir}`
            : resBoot.removed
              ? '开机动画已卸载干净'
              : '未检测到已安装的开机动画'
        );
        return resBoot;
      });
      return { ok: true, result, logs };
    }

    if (pathname === '/api/pet/launch') {
      const body = await readInput(readBody, { allowEmpty: true });
      const result = launchPet({
        pluginsDir,
        dryRun: Boolean(body.dryRun),
        platformInfo,
        env
      });
      const ok = Boolean(result && (result.launched || result.dryRun));
      return { ok, result };
    }

    if (pathname === '/api/panel/install') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('panel-install', async () => {
        const res = await installPanelPlugin({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          pluginsRoot: body.pluginsRoot,
          dryRun: Boolean(body.dryRun),
          platformInfo,
          env
        });
        console.log(
          res.dryRun
            ? '[dry-run] 将安装 agy-aio 控制面板插件'
            : `控制面板插件已安装（版本 ${res.version || 'unknown'}）`
        );
        return res;
      });
      return {
        ok: true,
        result,
        status: getPanelPluginStatus({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          pluginsRoot: body.pluginsRoot,
          platformInfo,
          env
        }),
        logs
      };
    }

    if (pathname === '/api/panel/uninstall') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('panel-uninstall', () => {
        const res = uninstallPanelPlugin({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          pluginsRoot: body.pluginsRoot,
          dryRun: Boolean(body.dryRun),
          platformInfo,
          env
        });
        console.log(
          res.dryRun
            ? '[dry-run] 将卸载 agy-aio 控制面板插件'
            : res.removed
              ? '控制面板插件已卸载'
              : '未检测到已安装的控制面板插件'
        );
        return res;
      });
      return {
        ok: true,
        result,
        status: getPanelPluginStatus({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          pluginsRoot: body.pluginsRoot,
          platformInfo,
          env
        }),
        logs
      };
    }

    if (pathname === '/api/fast/install') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('fast-install', async () => {
        const res = await installFast({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          dryRun: Boolean(body.dryRun),
          platformInfo,
          env
        });
        console.log(
          res.dryRun
            ? `[dry-run] 将安装 agy-fast (${res.tag || 'latest'})`
            : `agy-fast 已安装（版本 ${res.version || res.tag || 'unknown'}）`
        );
        return res;
      });
      return {
        ok: true,
        result,
        status: getFastStatus({ pluginsDir: body.pluginsDir ?? pluginsDir, platformInfo, env }),
        logs
      };
    }

    if (pathname === '/api/fast/uninstall') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('fast-uninstall', () => {
        const res = uninstallFast({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          clearCache: Boolean(body.clearCache),
          dryRun: Boolean(body.dryRun),
          platformInfo,
          env
        });
        console.log(
          res.dryRun
            ? '[dry-run] 将卸载 agy-fast 插件'
            : res.removed
              ? 'agy-fast 插件已卸载'
              : '未检测到已安装的 agy-fast 插件'
        );
        return res;
      });
      return {
        ok: true,
        result,
        status: getFastStatus({ pluginsDir: body.pluginsDir ?? pluginsDir, platformInfo, env }),
        logs
      };
    }

    if (pathname === '/api/powertools/install') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('powertools-install', async () => {
        const res = await installPowertools({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          dryRun: Boolean(body.dryRun),
          skipUpstreamInstaller: Boolean(body.skipUpstreamInstaller),
          platformInfo,
          env
        });
        console.log(
          res.dryRun
            ? `[dry-run] 将安装 agy-powertools (${res.tag || 'latest'})`
            : `agy-powertools 已安装（版本 ${res.version || res.tag || 'unknown'}）`
        );
        return res;
      });
      return {
        ok: true,
        result,
        status: getPowertoolsStatus({ pluginsDir: body.pluginsDir ?? pluginsDir, platformInfo, env }),
        logs
      };
    }

    if (pathname === '/api/powertools/uninstall') {
      const body = await readInput(readBody, { allowEmpty: true });
      const { result, logs } = await executeAction('powertools-uninstall', () => {
        const res = uninstallPowertools({
          pluginsDir: body.pluginsDir ?? pluginsDir,
          keepSettings: body.purge !== true,
          clearCache: Boolean(body.clearCache),
          dryRun: Boolean(body.dryRun),
          skipUpstreamInstaller: Boolean(body.skipUpstreamInstaller),
          platformInfo,
          env
        });
        console.log(
          res.dryRun
            ? '[dry-run] 将卸载 agy-powertools 插件'
            : res.removed
              ? 'agy-powertools 插件已卸载'
              : '未检测到已安装的 agy-powertools 插件'
        );
        return res;
      });
      return {
        ok: true,
        result,
        status: getPowertoolsStatus({ pluginsDir: body.pluginsDir ?? pluginsDir, platformInfo, env }),
        logs
      };
    }

    if (pathname === '/api/voice/config') {
      const body = await readInput(readBody, { allowEmpty: false });
      let nextCfg;
      try {
        const current = loadVoiceConfig({ platformInfo, env });
        nextCfg = normalizeVoiceConfig(body, current);
      } catch (error) {
        throw httpError(error.message, 400);
      }
      const dryRun = Boolean(body.dryRun);
      const { result, logs } = await executeAction('voice-config', async () => {
        let packResult = null;
        if (!dryRun) {
          saveVoiceConfig(nextCfg, { platformInfo, env });
          console.log(`完工语音设置已保存（模式：${nextCfg.mode}）。`);
          if (nextCfg.mode === 'pack' && body.downloadPack !== false) {
            packResult = await ensureVoicePack(nextCfg.pack, { platformInfo, env });
            console.log(`语音包 ${nextCfg.pack} 已就绪（${packResult.method === 'cache' ? '本地缓存' : '已下载'}）。`);
          }
        } else {
          console.log(`[dry-run] 将保存完工语音配置（模式：${nextCfg.mode}）。`);
        }
        return {
          config: nextCfg,
          packResult,
          status: getVoiceStatus({ pluginsDir, platformInfo, env })
        };
      });
      return { ok: true, config: result.config, status: result.status, logs };
    }

    if (pathname === '/api/voice/test') {
      const body = await readInput(readBody, { allowEmpty: true });
      const event = body.event === 'error' ? 'error' : 'complete';
      let testCfg;
      try {
        const current = loadVoiceConfig({ platformInfo, env });
        testCfg = isPlainObject(body.config)
          ? normalizeVoiceConfig(body.config, current)
          : normalizeVoiceConfig(body, current);
      } catch (error) {
        throw httpError(error.message, 400);
      }
      const dryRun = Boolean(body.dryRun);
      if (!dryRun && testCfg.mode === 'pack') {
        await ensureVoicePack(testCfg.pack, { platformInfo, env });
      }
      const result = playVoiceEvent(event, {
        config: testCfg,
        dryRun,
        platformInfo,
        env
      });
      return { ok: true, result, mode: testCfg.mode, pack: testCfg.pack };
    }

    if (pathname === '/api/mirror') {
      const body = await readInput(readBody, { allowEmpty: false });
      let saved;
      try {
        const normalized = normalizeMirrorUrl(body.mirror);
        saved = saveMirrorConfig(normalized, { env });
      } catch (error) {
        throw httpError(error.message, 400);
      }
      return {
        ok: true,
        mirror: { ...saved, presets: GITHUB_MIRROR_PRESETS }
      };
    }

    if (pathname === '/api/shutdown') {
      await readInput(readBody, { allowEmpty: true });
      if (sidecarMode) throw httpError('Sidecar 模式下不能关闭控制面板', 400);
      if (typeof onShutdown === 'function') onShutdown();
      return { ok: true };
    }

    throw httpError('接口不存在', 404);
  }

  async function dispatch({ method = 'GET', pathname = '/', readBody, body } = {}) {
    if (method === 'GET' || method === 'HEAD') return handleGet(pathname);
    if (method !== 'POST') throw httpError('不支持的请求方法', 405);
    const reader =
      typeof readBody === 'function'
        ? readBody
        : async () => (body !== undefined ? body : {});
    return handlePost(pathname, reader);
  }

  return {
    platformInfo,
    sidecarMode,
    dispatch,
    buildStatus: () => buildStatus({ appDir, pluginsDir, env, sidecarMode }),
    routes: () => ({ get: [...GET_API_ROUTES], post: [...POST_API_ROUTES] })
  };
}

/* ------------------------------------------------------------------ *
 * Antigravity Sidecar 挂载
 * ------------------------------------------------------------------ */

export function attachToSidecarApp(app, opts = {}) {
  const { env = process.env, appDir = '', pluginsDir, csrfToken } = opts;
  const controller = createUiController({
    appDir,
    pluginsDir,
    env,
    sidecarMode: true,
    onShutdown: null
  });
  const token = csrfToken || (env && env.ANTIGRAVITY_CSRF_TOKEN) || '';

  if (typeof app.page === 'function') {
    app.page('/', () => renderPanelHtml(token));
  }

  if (typeof app.api === 'function') {
    const register = (routePath, method) => {
      app.api(
        routePath,
        async ctx => {
          const readBody = async () => {
            if (ctx === undefined || ctx === null) return {};
            const hasWrapper =
              typeof ctx === 'object' &&
              !Array.isArray(ctx) &&
              (Object.prototype.hasOwnProperty.call(ctx, 'body') ||
                (ctx.req && typeof ctx.req === 'object' && Object.prototype.hasOwnProperty.call(ctx.req, 'body')));
            const raw = hasWrapper
              ? ctx.body !== undefined
                ? ctx.body
                : ctx.req && ctx.req.body
              : ctx;
            if (raw === undefined || raw === null) return {};
            if (typeof raw === 'string') {
              if (!raw.trim()) return {};
              let parsed;
              try {
                parsed = JSON.parse(raw);
              } catch {
                throw httpError('请求正文必须是有效 JSON 对象', 400);
              }
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw httpError('请求正文必须是有效 JSON 对象', 400);
              }
              return parsed;
            }
            if (typeof raw !== 'object' || Array.isArray(raw)) {
              throw httpError('请求正文必须是有效 JSON 对象', 400);
            }
            return raw;
          };
          try {
            const payload = await controller.dispatch({
              method,
              pathname: routePath,
              readBody
            });
            return {
              status: 200,
              contentType: 'application/json; charset=utf-8',
              body: JSON.stringify(payload)
            };
          } catch (error) {
            return errorResult(error);
          }
        },
        method
      );
    };
    for (const routePath of GET_API_ROUTES) register(routePath, 'GET');
    for (const routePath of POST_API_ROUTES) register(routePath, 'POST');
  }

  return controller;
}

/* ------------------------------------------------------------------ *
 * 服务启动
 * ------------------------------------------------------------------ */

export async function startUiServer({
  port = 3399,
  strictPort = false,
  host = BIND_HOST,
  appDir = '',
  pluginsDir,
  env = process.env
} = {}) {
  if (host !== BIND_HOST && host !== 'localhost') {
    throw new Error(`控制面板只允许绑定本机回环地址（收到 host=${host}）。`);
  }

  const csrfToken = crypto.randomBytes(32).toString('hex');

  let server = null;
  let boundPort = 0;

  const controller = createUiController({
    appDir,
    pluginsDir,
    env,
    sidecarMode: false,
    onShutdown: () => {
      setTimeout(() => {
        try {
          if (server) {
            server.close();
            if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
          }
        } catch {
          // 关闭阶段的异常无需再反馈给调用方。
        }
      }, 50);
    }
  });

  const currentPort = () => {
    if (boundPort) return boundPort;
    const address = server && server.address();
    return address && typeof address === 'object' ? address.port : 0;
  };

  const renderHtml = () => renderPanelHtml(csrfToken);

  async function handleRequest(req, res) {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';

    if (!rawUrl.startsWith('/')) throw httpError('无效的请求路径', 400);

    const isRead = method === 'GET' || method === 'HEAD';
    verifyLoopbackRequest(req, {
      csrfToken,
      expectedPort: currentPort(),
      requireToken: !isRead
    });

    const pathname = rawUrl.split('?')[0];

    if (isRead) {
      if (pathname === '/') {
        sendHtml(res, renderHtml(), method === 'HEAD');
        return;
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (pathname === '/preload.js') {
        const body = Buffer.from('// standalone mode\n', 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/javascript',
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(method === 'HEAD' ? undefined : body);
        return;
      }
      if (pathname.startsWith('/api/')) {
        const payload = await controller.dispatch({ method, pathname });
        sendJson(res, 200, payload, method === 'HEAD');
        return;
      }
      throw httpError('页面不存在', 404);
    }

    if (method !== 'POST') {
      throw httpError('不支持的请求方法', 405);
    }
    if (!pathname.startsWith('/api/')) {
      throw httpError('接口不存在', 404);
    }

    const payload = await controller.dispatch({
      method,
      pathname,
      readBody: opts => readJsonBody(req, opts)
    });
    sendJson(res, 200, payload);
  }

  const createServerFor = candidatePort =>
    http.createServer((req, res) => {
      handleRequest(req, res).catch(error => {
        const statusCode =
          error && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599
            ? error.statusCode
            : 500;
        if (res.headersSent) {
          try {
            res.destroy();
          } catch {
            // 连接可能已经关闭。
          }
          return;
        }
        const payload = {
          ok: false,
          error: error && error.message ? String(error.message) : '服务器内部错误'
        };
        if (error && Array.isArray(error.logs)) payload.logs = error.logs;
        try {
          sendJson(res, statusCode, payload);
        } catch {
          try {
            res.destroy();
          } catch {
            // 客户端可能已经断开，无需继续处理。
          }
        }
      });
    });

  let candidatePort = port;

  for (;;) {
    const attempt = createServerFor(candidatePort);
    try {
      await new Promise((resolve, reject) => {
        const onError = error => {
          attempt.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          attempt.removeListener('error', onError);
          resolve();
        };
        attempt.once('error', onError);
        attempt.once('listening', onListening);
        attempt.listen(candidatePort, BIND_HOST);
      });
      server = attempt;
      break;
    } catch (error) {
      try {
        attempt.on('error', () => {});
        attempt.close();
      } catch {
        // 端口未监听时无需清理。
      }
      const canRetry =
        error &&
        error.code === 'EADDRINUSE' &&
        port !== 0 &&
        !strictPort &&
        candidatePort < port + 10;
      if (canRetry) {
        candidatePort += 1;
        continue;
      }
      throw new Error(
        `无法在 ${BIND_HOST}:${candidatePort} 启动控制面板：${
          error && error.message ? error.message : String(error)
        }`
      );
    }
  }

  const address = server.address();
  boundPort = address && typeof address === 'object' ? address.port : candidatePort;

  server.on('error', error => {
    console.error(`[agy-aio] 控制面板服务器错误：${error && error.message ? error.message : error}`);
  });

  const close = () =>
    new Promise(resolve => {
      if (!server || !server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    });

  return {
    server,
    host: BIND_HOST,
    port: boundPort,
    url: `http://${BIND_HOST}:${boundPort}`,
    csrfToken,
    close
  };
}
