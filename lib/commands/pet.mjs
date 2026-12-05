// `agy-aio pet` subcommands: status, install, launch, uninstall.

import { c, banner, section, info, ok, warn, err as fail, table, confirm } from '../ui.mjs';
import { getPlatformInfo } from '../platform.mjs';
import { getPetStatus, installPet, launchPet, uninstallPet } from '../modules/pet.mjs';

export function petUsage() {
  console.log(`
${c.bold('agy-aio pet')} <status|install|launch|uninstall> [options]

  ${c.cyan('status')}              查看桌宠插件状态、版本与缓存
  ${c.cyan('install')}             从上游下载并安装 antigravity-pet 插件
  ${c.cyan('launch')}              启动宠物程序（已安装时）
  ${c.cyan('uninstall')}           停止进程并卸载插件（保留用户数据）

${c.bold('选项')}
  --dry-run             预览操作，不下载、不写入文件
  -y, --yes             跳过确认提示
  --json                以 JSON 输出结果
  --plugins-dir <path>  指定插件根目录
  -h, --help            显示帮助

${c.bold('快捷键')}
  Windows               Win + Alt + P
  macOS                 ⌥ + ⌘ + P

${c.bold('示例')}
  agy-aio pet status
  agy-aio pet status --json
  agy-aio pet install
  agy-aio pet install --dry-run
  agy-aio pet launch
  agy-aio pet uninstall --yes
`);
}

function runStatusCmd(opts, platformInfo) {
  const status = getPetStatus({
    platformInfo,
    pluginsDir: opts.pluginsDir,
    skipProcessCheck: Boolean(opts.skipProcessCheck),
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio pet', 'Antigravity 桌宠插件');
  section('当前状态');

  if (!status.supported) {
    warn(`当前平台 (${status.os}) 暂不支持桌宠插件，仅支持 macOS 与 Windows。`);
    return status;
  }

  table(
    [
      ['安装状态', status.installed ? c.green('已安装') : c.yellow('未安装')],
      ['运行状态', status.running ? c.green('运行中') : '未运行'],
      ['版本', status.version || '—'],
      ['缓存版本', status.cachedTag || '—'],
      ['程序文件', status.binaryReady ? c.green('就绪') : c.yellow('缺失')],
      ['安装位置', status.pluginDir],
      ['快捷键', status.shortcutHint || '—']
    ],
    ['项目', '状态']
  );
  info('使用 `agy-aio pet install` 安装，`agy-aio pet launch` 启动。');
  return status;
}

async function runInstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练安装桌宠插件' : '安装桌宠插件');

  const result = await installPet({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    launch: !opts.noLaunch,
    platformInfo,
    env: opts.env || process.env
  });

  if (result.skipped && result.supported === false) {
    warn('当前平台不支持桌宠插件，已跳过。');
    return result;
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(
      `[dry-run] 将安装 antigravity-pet${result.tag ? ` (${result.tag})` : ''}` +
        `${result.offline ? '（使用本地缓存）' : ''} 到 ${result.pluginDir}。`
    );
    return result;
  }

  ok(`桌宠插件已安装${result.version ? ` (${result.version})` : ''}。`);
  info(`程序文件：${result.binaryPath || '—'}`);
  info(`快捷键：${result.shortcutHint || '—'}`);
  if (result.launched) info('宠物已脱离终端启动。');
  return result;
}

function runLaunchCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练启动桌宠' : '启动桌宠');

  const result = launchPet({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    platformInfo,
    env: opts.env || process.env
  });

  if (result.skipped && result.supported === false) {
    warn('当前平台不支持桌宠插件，无法启动。');
    return result;
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(`[dry-run] 将启动 ${result.binaryPath || '宠物程序'}。`);
    return result;
  }

  if (!result.launched) {
    if (result.reason === 'binary-missing') {
      fail(`未找到宠物程序：${result.binaryPath || '—'}，请先运行 agy-aio pet install。`);
    } else if (result.error) {
      fail(`启动失败：${result.error}`);
    } else {
      warn('宠物未能启动。');
    }
    process.exitCode = 1;
    return result;
  }

  ok(`宠物已启动（快捷键 ${result.shortcutHint || '—'}）。`);
  return result;
}

async function runUninstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练卸载桌宠插件' : '卸载桌宠插件');

  if (!opts.yes && !opts.dryRun) {
    const proceed = await confirm('确定停止宠物进程并卸载 antigravity-pet 吗？（用户数据会保留）', {
      yes: Boolean(opts.yes),
      defaultYes: false
    });
    if (!proceed) {
      warn('已取消卸载。');
      return { removed: false, cancelled: true };
    }
  }

  const result = uninstallPet({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    platformInfo,
    env: opts.env || process.env
  });

  if (result.skipped && result.supported === false) {
    warn('当前平台不支持桌宠插件，无需卸载。');
    return result;
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(
      result.alreadyAbsent
        ? '[dry-run] 未检测到已安装的桌宠插件。'
        : `[dry-run] 将移除插件目录 ${result.pluginDir}。`
    );
    return result;
  }

  if (result.removed) ok('桌宠插件已卸载，用户数据已保留。');
  else info('未检测到已安装的桌宠插件。');
  return result;
}

export async function runPetCmd(subcommand, positional = [], opts = {}) {
  const platformInfo = getPlatformInfo({ env: opts.env || process.env });
  const command = String(subcommand || '').trim().toLowerCase();

  if (!command) {
    return runStatusCmd(opts, platformInfo);
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    petUsage();
    return undefined;
  }

  switch (command) {
    case 'status':
      return runStatusCmd(opts, platformInfo);
    case 'install':
      return runInstallCmd(opts, platformInfo);
    case 'launch':
    case 'start':
      return runLaunchCmd(opts, platformInfo);
    case 'uninstall':
    case 'remove':
      return runUninstallCmd(opts, platformInfo);
    default:
      fail(`未知的 pet 子命令: ${command}`);
      petUsage();
      process.exitCode = 1;
      return undefined;
  }
}
