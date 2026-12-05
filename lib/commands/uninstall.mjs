// `agy-aio uninstall` — remove injected patches and the capsule plugin while
// keeping official backups and user settings. Node built-ins only.

import {
  getPlatformInfo,
  detectInstallations,
  isAntigravityRunning,
  stopAntigravityProcesses
} from '../platform.mjs';
import { isPermissionError, resignAppBundle } from '../codesign.mjs';
import { getCdpStatus } from '../launcher.mjs';
import { uninstallCapsule } from '../modules/capsule.mjs';
import { uninstallLocalization } from '../modules/localization.mjs';
import { uninstallProxy } from '../modules/proxy.mjs';
import { uninstallBootAnimation } from '../modules/boot-animation.mjs';
import { uninstallPet } from '../modules/pet.mjs';
import { uninstallVoiceNotify } from '../modules/voice-notify.mjs';
import { uninstallFast } from '../modules/fast.mjs';
import { uninstallPowertools } from '../modules/powertools.mjs';
import { uninstallPanelPlugin } from '../modules/panel-plugin.mjs';
import { banner, section, info, ok, warn, err, step, confirm } from '../ui.mjs';

const DEFAULT_MODULES = ['localization', 'proxy', 'capsule'];
const ALL_MODULES = ['localization', 'proxy', 'capsule', 'boot', 'pet', 'voice', 'fast', 'powertools', 'panel'];
const MODULE_ALIASES = new Map([
  ['l10n', 'localization'],
  ['localization', 'localization'],
  ['chinese', 'localization'],
  ['proxy', 'proxy'],
  ['capsule', 'capsule'],
  ['boot', 'boot'],
  ['animation', 'boot'],
  ['boot-animation', 'boot'],
  ['bootanimation', 'boot'],
  ['pet', 'pet'],
  ['desktop-pet', 'pet'],
  ['antigravity-pet', 'pet'],
  ['voice', 'voice'],
  ['sound', 'voice'],
  ['voice-notify', 'voice'],
  ['notify', 'voice'],
  ['fast', 'fast'],
  ['agy-fast', 'fast'],
  ['mcp-fast', 'fast'],
  ['powertools', 'powertools'],
  ['agy-powertools', 'powertools'],
  ['pt', 'powertools'],
  ['panel', 'panel'],
  ['agy-plugin', 'panel'],
  ['sidecar', 'panel'],
  ['ui-plugin', 'panel'],
  ['agy-aio', 'panel']
]);

function toList(value) {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : String(value).split(',');
  return items.map(item => String(item).trim().toLowerCase()).filter(Boolean);
}

function normalizeModules({ only, skip } = {}) {
  const requested = toList(only);
  const selected = new Set();

  for (const name of requested.length > 0 ? requested : DEFAULT_MODULES) {
    const canonical = MODULE_ALIASES.get(name);
    if (!canonical) {
      throw new Error(
        `未知模块 "${name}"，可用模块：localization（l10n/chinese）、proxy、capsule、boot、pet、voice、fast、powertools、panel`
      );
    }
    selected.add(canonical);
  }

  for (const name of toList(skip)) {
    const canonical = MODULE_ALIASES.get(name);
    if (!canonical) {
      throw new Error(
        `--skip 中的未知模块 "${name}"，可用模块：localization（l10n/chinese）、proxy、capsule、boot、pet、voice、fast、powertools、panel`
      );
    }
    selected.delete(canonical);
  }

  return ALL_MODULES.filter(name => selected.has(name));
}

function collectResignBundles(results) {
  const bundles = new Set();
  for (const result of results) {
    if (!result || !result.needsResign) continue;
    if (result.appBundlePath) bundles.add(result.appBundlePath);
    for (const bundle of result.modifiedAppBundles || []) bundles.add(bundle);
  }
  return [...bundles];
}

function reportProxy(result, dryRun) {
  if (!result) return;
  const count = (result.restoredTargets || []).length;
  if (dryRun) {
    info(`演练：将还原 ${count} 个代理目标。`);
    return;
  }
  if (result.restored && count > 0) ok(`已还原 ${count} 个代理目标，并删除注入的库文件。`);
  else info('没有需要还原的代理目标。');
}

function reportLocalization(result, dryRun) {
  if (!result) return;
  if (dryRun) {
    info('演练：将使用官方备份恢复 app.asar。');
    return;
  }
  if (result.restored) ok('已恢复官方 app.asar（备份文件保留）。');
  else if (result.alreadyOriginal) info('app.asar 已是官方原版，无需恢复。');
  else if (result.skipped) warn('未找到 Antigravity Desktop，已跳过汉化还原。');
}

function reportCapsule(result, dryRun) {
  if (!result) return;
  if (dryRun) {
    info(`演练：将移除插件目录 ${result.pluginDir}。`);
    return;
  }
  if (result.removed) {
    ok(`已移除 agy-capsule${result.settingsPreserved ? '（插件设置已保留）' : ''}。`);
  } else if (result.alreadyAbsent) {
    info('未安装 agy-capsule，跳过。');
  }
}

function reportBootAnimation(result, dryRun) {
  if (!result) return;
  if (result.skipped && result.supported === false) {
    info('当前平台不支持开机动画，跳过。');
    return;
  }
  if (dryRun) {
    info(
      result.alreadyAbsent
        ? '演练：未检测到已安装的开机动画。'
        : `演练：将卸载开机动画 ${result.appPath || result.installDir}。`
    );
    return;
  }
  if (result.removed) ok('已卸载开机动画。');
  else if (result.alreadyAbsent) info('未安装开机动画，跳过。');
}

export async function runUninstall(opts = {}) {
  const {
    only,
    layers,
    skip,
    undoCdp = false,
    appDir = '',
    pluginsDir,
    dryRun = false,
    yes = false,
    env = process.env
  } = opts;

  banner(
    'agy-aio uninstall',
    dryRun ? '演练模式：只打印将要移除的内容' : '移除胶囊插件、汉化补丁与透明代理'
  );

  let modules;
  try {
    modules = normalizeModules({ only: only ?? layers, skip });
  } catch (error) {
    err(error.message);
    process.exitCode = 1;
    return { ok: false, error: error.message };
  }

  if (modules.length === 0) {
    warn('没有选中任何模块，未做任何修改。');
    return { ok: true, skipped: true, modules };
  }

  const platformInfo = getPlatformInfo({ env });
  const installations = detectInstallations({ appDir, platformInfo, env });
  info(`平台：${platformInfo.os}/${platformInfo.arch}，模块：${modules.join('、')}`);
  if (dryRun) warn('演练模式已开启：不会关闭进程、删除文件或执行重签。');

  if (!yes && !dryRun) {
    const proceed = await confirm(
      `即将移除：${modules.join('、')}。汉化备份与插件设置会保留。是否继续？`,
      { yes, defaultYes: false }
    );
    if (!proceed) {
      warn('已取消，未做任何修改。');
      return { ok: false, cancelled: true, modules };
    }
  }

  let proxyResult = null;
  let l10nResult = null;
  let capsuleResult = null;
  let bootResult = null;
  let petResult = null;
  let voiceResult = null;
  let fastResult = null;
  let powertoolsResult = null;
  let panelResult = null;
  let resignedBundles = [];

  try {
    if (
      !dryRun &&
      (modules.includes('proxy') ||
        modules.includes('localization') ||
        (modules.includes('capsule') &&
          undoCdp &&
          getCdpStatus({ platformInfo, installations }).mode === 'native')) &&
      isAntigravityRunning()
    ) {
      info('正在关闭 Antigravity…');
      const stopped = await stopAntigravityProcesses({ timeoutMs: 5000 });
      if (!stopped || isAntigravityRunning()) {
        throw new Error('Antigravity 仍在运行，无法安全移除补丁。请手动退出后重试。');
      }
      ok('Antigravity 已关闭。');
    }

    section('移除补丁（按代理 → 汉化 → 插件顺序）');
    let index = 0;

    if (modules.includes('proxy')) {
      index += 1;
      step(index, modules.length, '移除透明代理');
      proxyResult = await uninstallProxy({
        appDir,
        dryRun,
        platformInfo,
        installations,
        env
      });
      reportProxy(proxyResult, dryRun);
    }

    if (modules.includes('localization')) {
      index += 1;
      step(index, modules.length, '还原官方 app.asar');
      l10nResult = uninstallLocalization({
        appDir,
        dryRun,
        platformInfo,
        installations,
        env
      });
      reportLocalization(l10nResult, dryRun);
    }

    if (modules.includes('capsule')) {
      index += 1;
      step(index, modules.length, '移除 agy-capsule 插件');
      capsuleResult = uninstallCapsule({
        pluginsDir,
        undoCdp,
        dryRun,
        platformInfo,
        installations,
        env
      });
      reportCapsule(capsuleResult, dryRun);
    }

    if (modules.includes('boot')) {
      index += 1;
      step(index, modules.length, '移除开机动画');
      bootResult = uninstallBootAnimation({
        dryRun,
        platformInfo,
        env
      });
      reportBootAnimation(bootResult, dryRun);
    }

    if (modules.includes('pet')) {
      index += 1;
      step(index, modules.length, '移除 AI 桌宠');
      petResult = uninstallPet({
        pluginsDir,
        dryRun,
        platformInfo,
        env
      });
      if (dryRun) {
        info(
          petResult.alreadyAbsent
            ? '演练：未检测到已安装的 AI 桌宠。'
            : `演练：将移除 AI 桌宠目录 ${petResult.pluginDir}。`
        );
      } else if (petResult.removed) {
        ok('已移除 AI 桌宠（个人配饰与设置保留）。');
      } else {
        info('未安装 AI 桌宠，跳过。');
      }
    }

    if (modules.includes('voice')) {
      index += 1;
      step(index, modules.length, '移除完工语音插件');
      voiceResult = uninstallVoiceNotify({
        pluginsDir,
        dryRun,
        platformInfo,
        env
      });
      if (dryRun) {
        info(
          voiceResult.alreadyAbsent
            ? '演练：未检测到已安装的完工语音插件。'
            : `演练：将移除完工语音插件目录 ${voiceResult.pluginDir}。`
        );
      } else if (voiceResult.removed) {
        ok('已移除完工语音插件（配置与缓存语音包保留）。');
      } else {
        info('未安装完工语音插件，跳过。');
      }
    }

    if (modules.includes('fast')) {
      index += 1;
      step(index, modules.length, '移除 MCP 加速插件（agy-fast）');
      fastResult = uninstallFast({
        pluginsDir,
        dryRun,
        platformInfo,
        env
      });
      if (dryRun) {
        info(
          fastResult.alreadyAbsent
            ? '演练：未检测到已安装的 agy-fast 插件。'
            : `演练：将移除 agy-fast 目录 ${fastResult.pluginDir}。`
        );
      } else if (fastResult.removed) {
        ok('已移除 agy-fast 加速插件。');
      } else {
        info('未安装 agy-fast 插件，跳过。');
      }
    }

    if (modules.includes('powertools')) {
      index += 1;
      step(index, modules.length, '移除原生增强插件（agy-powertools）');
      powertoolsResult = uninstallPowertools({
        pluginsDir,
        keepSettings: true,
        dryRun,
        platformInfo,
        env
      });
      if (dryRun) {
        info(
          powertoolsResult.alreadyAbsent
            ? '演练：未检测到已安装的 agy-powertools 插件。'
            : `演练：将移除 agy-powertools 目录 ${powertoolsResult.pluginDir}。`
        );
      } else if (powertoolsResult.removed) {
        ok('已移除 agy-powertools 插件（个人设置已保留）。');
      } else {
        info('未安装 agy-powertools 插件，跳过。');
      }
    }

    if (modules.includes('panel')) {
      index += 1;
      step(index, modules.length, '移除 agy-aio 侧栏插件');
      panelResult = uninstallPanelPlugin({
        pluginsDir,
        dryRun,
        platformInfo,
        env
      });
      if (dryRun) {
        info(
          panelResult.alreadyAbsent
            ? '演练：未检测到已安装的 agy-aio 侧栏插件。'
            : `演练：将移除 agy-aio 侧栏插件目录 ${panelResult.pluginDir}。`
        );
      } else if (panelResult.removed) {
        ok('已移除 agy-aio 侧栏控制面板插件（用户配置与缓存保留）。');
      } else {
        info('未安装 agy-aio 侧栏插件，跳过。');
      }
    }

    resignedBundles = collectResignBundles([l10nResult, proxyResult, capsuleResult]);
    if (platformInfo.os === 'darwin' && resignedBundles.length > 0) {
      section('统一重签 macOS 应用包');
      if (dryRun) {
        info(`演练：将对 ${resignedBundles.length} 个应用包统一重签。`);
      } else {
        for (const bundle of resignedBundles) {
          info(`重签 ${bundle}`);
          const signed = resignAppBundle(bundle);
          if (signed && signed.signed) ok(`已重签 ${bundle}。`);
          else warn(`重签未完成：${bundle}`);
        }
      }
    }

    section('完成');
    if (dryRun) {
      info('以上为演练结果，未做任何修改。');
    } else {
      ok('卸载完成。汉化备份与插件设置已保留，可随时重新安装。');
    }
    info('运行 agy-aio status 查看当前状态。');

    return {
      ok: true,
      dryRun,
      modules,
      platformInfo,
      proxy: proxyResult,
      localization: l10nResult,
      capsule: capsuleResult,
      bootAnimation: bootResult,
      pet: petResult,
      voice: voiceResult,
      fast: fastResult,
      powertools: powertoolsResult,
      panelPlugin: panelResult,
      resignedBundles
    };
  } catch (error) {
    if (!isPermissionError(error)) throw error;

    err('权限不足，无法修改 Antigravity 安装目录。');
    info('请选择以下任一方式后重试：');
    info('  1. sudo ./uninstall.sh');
    info('  2. sudo agy-aio uninstall');
    info('  3. 将 Antigravity.app 移到 ~/Applications（用户目录）后重新运行');
    process.exitCode = 1;
    return { ok: false, permissionError: true, error: error.message };
  }
}
