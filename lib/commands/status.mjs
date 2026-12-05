// `agy-aio status` — read-only diagnostic report for every layer.
// Node built-ins only.

import {
  getPlatformInfo,
  detectInstallations,
  isAntigravityRunning
} from '../platform.mjs';
import { getConfigPath, getDefaultConfig, loadConfig } from '../config.mjs';
import { getCapsuleStatus } from '../modules/capsule.mjs';
import { getLocalizationStatus } from '../modules/localization.mjs';
import { getProxyStatus } from '../modules/proxy.mjs';
import { getBootAnimationStatus } from '../modules/boot-animation.mjs';
import { getPetStatus } from '../modules/pet.mjs';
import { getVoiceStatus } from '../modules/voice-notify.mjs';
import { getFastStatus } from '../modules/fast.mjs';
import { getPowertoolsStatus } from '../modules/powertools.mjs';
import { getPanelPluginStatus } from '../modules/panel-plugin.mjs';
import { compareVersions } from '../version.mjs';
import { c, banner, section, info, ok, warn, table } from '../ui.mjs';

const OS_LABELS = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux'
};

const CODESIGN_LABELS = {
  google: 'Google 官方签名',
  adhoc: 'ad-hoc 签名',
  unsigned: '未签名',
  missing: '文件缺失',
  unknown: '未知',
  'not-applicable': '不适用'
};

function osLabel(os) {
  return OS_LABELS[os] || String(os || '未知');
}

function flag(value, yes, no) {
  return value ? c.green(yes) : c.yellow(no);
}

function installationRows(installations) {
  const rows = [];
  const groups = [
    ['Desktop', installations.desktop],
    ['IDE', installations.ide],
    ['CLI', installations.cli]
  ];

  for (const [kind, entries] of groups) {
    for (const entry of entries || []) {
      rows.push([kind, entry.name || kind, entry.rootDir || entry.exePath || '—']);
    }
  }

  return rows;
}

function printCapsule(capsule) {
  const cdpState =
    capsule.cdp?.mode === 'native'
      ? c.green('免壳原生注入 (原版 App 直接生效)')
      : capsule.cdp?.configured
        ? c.green('独立启动器 (Antigravity-CDP.app / 快捷方式)')
        : c.yellow('未配置');

  const cachedVersion = capsule.cachedVersion ?? capsule.bundledVersion ?? null;

  section('胶囊插件（agy-capsule）');
  table(
    [
      ['安装状态', flag(capsule.installed, '已安装', '未安装')],
      ['已安装版本', capsule.installedVersion || '—'],
      ['本地缓存', cachedVersion || '—'],
      ['CDP 启动器', cdpState]
    ],
    ['项目', '状态']
  );
  info(`插件目录：${capsule.pluginDir}`);

  if (capsule.cdp && capsule.cdp.launchers && capsule.cdp.launchers.length > 0) {
    info(`启动器路径：${capsule.cdp.launchers.join(', ')}`);
  }
  if (capsule.cdp && capsule.cdp.supported === false) {
    warn('当前平台不支持自动配置 CDP 启动器。');
  }
  if (capsule.installed && capsule.installedVersion && cachedVersion) {
    const cmp = compareVersions(capsule.installedVersion, cachedVersion);
    if (cmp !== null && cmp < 0) {
      warn('已安装版本低于本地缓存版本，可运行 agy-aio install 或 agy-aio update --apply 更新插件。');
    } else if (cmp !== null && cmp > 0) {
      info('已安装版本高于本地缓存版本（来自上游最新 Release）。');
    } else if (cmp === null && capsule.installedVersion !== cachedVersion) {
      warn('已安装版本与本地缓存版本不一致，可运行 agy-aio install 更新插件。');
    }
  }
}

function printLocalization(localization) {
  section('中文汉化');
  if (!localization.found) {
    warn('未找到 Antigravity Desktop 的 app.asar，无法检查汉化状态。');
    return;
  }

  const backupState = localization.hasValidBackup
    ? c.green('有效')
    : localization.backupExists
      ? c.yellow('存在但版本不匹配')
      : c.yellow('未找到');

  const versionMatchState =
    localization.versionMatch === 'match'
      ? c.green('匹配')
      : localization.versionMatch === 'mismatch'
        ? c.red('不匹配（存在白屏风险）')
        : c.yellow('未知');

  table(
    [
      ['客户端版本', localization.clientVersion || '未知'],
      ['缓存补丁版本', localization.cachedVersion ?? localization.bundledVersion ?? '—'],
      ['版本匹配', versionMatchState],
      ['汉化状态', flag(localization.localized, '已汉化', '未汉化')],
      ['官方原版备份', backupState],
      ['备份版本', localization.backupVersion || '—']
    ],
    ['项目', '状态']
  );

  if (localization.versionMatch === 'mismatch') {
    warn(
      localization.compatibilityMessage ||
        '客户端版本与汉化补丁版本不一致，请先运行 agy-aio update 检查匹配版本。'
    );
  }

  if (localization.localized && !localization.hasValidBackup) {
    warn('缺少可用的官方原版备份，卸载前请先准备与当前客户端版本一致的官方 app.asar。');
  }
}

function printProxy(proxy, configResult) {
  section('透明代理');
  const endpoint = proxy.proxy || {};
  const endpointText =
    endpoint.host && endpoint.port
      ? `${endpoint.host}:${endpoint.port} (${endpoint.type || '未知'})`
      : '未配置';

  table(
    [
      ['代理端点', endpointText],
      ['本地端口', flag(proxy.portOpen, '可连通', '无法连接')],
      ['构建/缓存组件', flag(proxy.artifactsReady, '就绪', '缺失')],
      ['配置文件', configResult.exists ? c.green('已写入') : c.yellow('未创建（使用默认值）')]
    ],
    ['项目', '状态']
  );

  const targets = proxy.targets || [];
  if (targets.length === 0) {
    info('未发现可注入的目标二进制或 DLL。');
    return;
  }

  if (proxy.os === 'win32') {
    table(
      targets.map(target => [
        `${target.name} · ${target.targetDir || '—'}`,
        target.kind === 'cli'
          ? `dbghelp.dll ${target.dbghelpDllExists ? '有' : '无'} · antigravity_proxy.dll ${
              target.proxyDllExists ? '有' : '无'
            }`
          : `version.dll ${target.versionDllExists ? '有' : '无'}`,
        flag(target.patched, '已注入', '未注入'),
        flag(target.configJsonExists, '已同步', '未同步')
      ]),
      ['目标', 'DLL', '补丁', '配置']
    );
    return;
  }

  table(
    targets.map(target => [
      `${target.name} · ${target.targetPath}`,
      flag(target.patched, '已注入', '未注入'),
      CODESIGN_LABELS[target.codesign] || target.codesign || '未知',
      flag(target.origExists, '已备份', '无备份')
    ]),
    ['目标', '补丁', '签名', '原文件备份']
  );
}

function printBootAnimation(boot) {
  section('开机动画（ai-boot-animations）');
  if (!boot || !boot.supported) {
    info('当前平台暂不支持开机动画（仅支持 macOS 13+ 与 Windows 10/11）。');
    return;
  }

  const activeText = boot.activeThemeInfo
    ? `${boot.activeThemeInfo.symbol} ${boot.activeThemeInfo.name} (${boot.activeTheme})`
    : boot.installed
      ? boot.activeTheme || '未知'
      : '—';

  table(
    [
      ['安装状态', flag(boot.installed, '已安装', '未安装')],
      ['运行状态', boot.running ? c.green('运行中') : '未运行'],
      ['当前插画', activeText],
      ['已缓存插画', boot.cachedThemes && boot.cachedThemes.length > 0 ? boot.cachedThemes.join(', ') : '无'],
      ['安装位置', boot.appPath || boot.installDir || '—']
    ],
    ['项目', '状态']
  );
  info('使用 `agy-aio boot use <gemini|claude|gpt>` 可在三套插画间自由切换。');
}

function printPet(pet) {
  section('AI 桌宠（antigravity-pet）');
  if (!pet || !pet.supported) {
    info('当前平台暂不支持 AI 桌宠（仅支持 macOS 与 Windows）。');
    return;
  }
  table(
    [
      ['安装状态', flag(pet.installed, '已安装', '未安装')],
      ['版本', pet.version || '—'],
      ['本地缓存', pet.cachedTag || '—'],
      ['运行状态', pet.running ? c.green('运行中') : '未运行'],
      ['快捷键', pet.shortcutHint || '—'],
      ['插件目录', pet.pluginDir || '—']
    ],
    ['项目', '状态']
  );
}

function printVoice(voice) {
  section('完工语音提醒（agy-voice-notify）');
  const cfg = (voice && voice.config) || {};
  table(
    [
      ['安装状态', flag(voice && voice.installed, '已安装', '未安装')],
      ['声音模式', cfg.mode || 'tts'],
      ['语音包 / 音源', cfg.mode === 'pack' ? cfg.pack : cfg.mode === 'custom' ? cfg.customCompleteFile || '未设置' : '系统 TTS'],
      ['已缓存语音包', voice && voice.cachedPacks && voice.cachedPacks.length > 0 ? voice.cachedPacks.join(', ') : '无'],
      ['插件目录', (voice && voice.pluginDir) || '—']
    ],
    ['项目', '状态']
  );
}

function printPanelPlugin(panelPlugin) {
  section('侧栏控制面板插件（agy-aio）');
  table(
    [
      ['安装状态', flag(panelPlugin && panelPlugin.installed, '已安装', '未安装')],
      ['已安装版本', (panelPlugin && panelPlugin.installedVersion) || '—'],
      ['当前套件版本', (panelPlugin && panelPlugin.bundledVersion) || '—'],
      ['Sidecar 入口', panelPlugin && panelPlugin.hasSidecar ? c.green('就绪') : '未部署'],
      ['Bundled Skill', panelPlugin && panelPlugin.hasSkill ? c.green('就绪') : '未部署'],
      ['插件目录', (panelPlugin && panelPlugin.pluginDir) || '—']
    ],
    ['项目', '状态']
  );
}

function printFast(fast) {
  section('MCP 加速插件（agy-fast）');
  table(
    [
      ['安装状态', flag(fast && fast.installed, '已安装', '未安装')],
      ['版本', (fast && fast.version) || '—'],
      ['本地缓存', (fast && fast.cachedTag) || '—'],
      ['Node >= 20', fast && fast.nodeOk ? c.green(fast.nodeVersion || '就绪') : c.yellow((fast && fast.nodeVersion) || '版本过低')],
      ['ripgrep (rg)', fast && fast.hasRipgrep ? c.green('就绪') : '未检测到（可选）'],
      ['配置启用', fast && fast.enabledInConfig ? c.green('已启用') : '未写入'],
      ['插件目录', (fast && fast.pluginDir) || '—']
    ],
    ['项目', '状态']
  );
}

function printPowertools(powertools) {
  section('原生界面增强（agy-powertools）');
  const summary = (powertools && powertools.settingsSummary) || {};
  const enabledFlags = [
    summary.compact ? '紧凑排版' : null,
    summary.stageUpdates ? '阶段汇报' : null,
    summary.efficientIO ? '并行检索引导' : null
  ]
    .filter(Boolean)
    .join(' / ');
  table(
    [
      ['安装状态', flag(powertools && powertools.installed, '已安装', '未安装')],
      ['版本', (powertools && powertools.version) || '—'],
      ['本地缓存', (powertools && powertools.cachedTag) || '—'],
      ['Node >= 22.13', powertools && powertools.nodeOk ? c.green(powertools.nodeVersion || '就绪') : c.yellow((powertools && powertools.nodeVersion) || '版本过低')],
      ['界面语言 / 特性', `${summary.language || '—'}${enabledFlags ? ` (${enabledFlags})` : ''}`],
      ['插件目录', (powertools && powertools.pluginDir) || '—']
    ],
    ['项目', '状态']
  );
}

export async function runStatus(opts = {}) {
  const { json = false, appDir = '', pluginsDir, env = process.env } = opts;

  const platformInfo = getPlatformInfo({ env });
  const installations = detectInstallations({ appDir, platformInfo, env });
  const configPath = getConfigPath(platformInfo);

  let configResult;
  try {
    configResult = loadConfig(configPath);
  } catch (error) {
    configResult = {
      config: getDefaultConfig(),
      exists: false,
      path: configPath,
      error: error.message
    };
  }

  const running = isAntigravityRunning();
  const capsule = getCapsuleStatus({ pluginsDir, platformInfo, installations, env });
  const localization = getLocalizationStatus({ appDir, platformInfo, installations, env });
  const proxy = await getProxyStatus({
    appDir,
    config: configResult.config,
    platformInfo,
    installations,
    env
  });
  const bootAnimation = getBootAnimationStatus({ platformInfo, env });
  const pet = getPetStatus({ pluginsDir, platformInfo, env });
  const voice = getVoiceStatus({ pluginsDir, platformInfo, env });
  const fast = getFastStatus({ pluginsDir, platformInfo, skipProcessCheck: Boolean(opts.skipProcessCheck), env });
  const powertools = getPowertoolsStatus({ pluginsDir, platformInfo, env });
  const panelPlugin = getPanelPluginStatus({ pluginsDir, platformInfo, env });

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
    panelPlugin
  };

  if (json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio 状态报告', `${osLabel(platformInfo.os)} · ${platformInfo.arch} · Node ${process.version}`);

  section('系统环境');
  table(
    [
      ['操作系统', `${osLabel(platformInfo.os)} (${platformInfo.os})`],
      ['架构', platformInfo.arch],
      ['Node 版本', process.version],
      ['运行状态', running ? c.yellow('运行中') : '未运行']
    ],
    ['项目', '值']
  );
  info(`配置文件：${configPath}`);
  if (configResult.error) {
    warn(`配置文件无法解析：${configResult.error}`);
  }

  section('Antigravity 安装路径');
  const rows = installationRows(installations);
  if (rows.length === 0) {
    warn('未检测到本机 Antigravity 安装（Desktop / IDE / CLI）。');
  } else {
    ok(`已检测到 ${rows.length} 个安装目标。`);
    table(rows, ['类型', '名称', '路径']);
  }

  printCapsule(capsule);
  printLocalization(localization);
  printProxy(proxy, configResult);
  printBootAnimation(bootAnimation);
  printPet(pet);
  printVoice(voice);
  printFast(fast);
  printPowertools(powertools);
  printPanelPlugin(panelPlugin);

  info('运行 agy-aio install 安装缺失组件；Antigravity 更新后运行 agy-aio restore 恢复补丁。');

  return status;
}
