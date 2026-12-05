// `agy-aio panel` subcommands: status (default), install, uninstall, help.

import { c, banner, section, info, ok, warn, err as fail, table, confirm } from '../ui.mjs';
import { getPlatformInfo } from '../platform.mjs';
import {
  getPanelPluginStatus,
  installPanelPlugin,
  uninstallPanelPlugin
} from '../modules/panel-plugin.mjs';

export function panelUsage() {
  console.log(`
${c.bold('agy-aio panel')} <status|install|uninstall> [options]

  ${c.cyan('status')}              查看 agy-aio 侧栏控制面板插件状态（默认）
  ${c.cyan('install')}             安装 agy-aio 侧栏控制面板插件
  ${c.cyan('uninstall')}           卸载 agy-aio 侧栏控制面板插件

${c.bold('选项')}
  --dry-run             预览操作，不写入文件
  -y, --yes             跳过确认提示
  --json                以 JSON 输出结果
  --plugins-dir <path>  指定插件根目录
  -h, --help            显示帮助

${c.bold('示例')}
  agy-aio panel status
  agy-aio panel status --json
  agy-aio panel install
  agy-aio panel install --dry-run
  agy-aio panel uninstall --yes
`);
}

function runStatusCmd(opts, platformInfo) {
  const status = getPanelPluginStatus({
    pluginsDir: opts.pluginsDir,
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio panel', 'Antigravity 侧栏控制面板插件');
  section('当前状态');

  if (status.supported === false) {
    warn(`当前平台 (${status.os || 'unknown'}) 暂不支持该控制面板插件。`);
    return status;
  }

  table(
    [
      ['安装状态', status.installed ? c.green('已安装') : c.yellow('未安装')],
      ['版本', status.version || '—'],
      ['安装位置', status.pluginDir || '—']
    ],
    ['项目', '状态']
  );
  info('使用 `agy-aio panel install` 安装控制面板插件。');
  return status;
}

async function runInstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练安装控制面板插件' : '安装控制面板插件');

  const result = await installPanelPlugin({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(`[dry-run] 将安装 agy-aio 控制面板插件到 ${result.pluginDir || '插件目录'}。`);
    return result;
  }

  ok('agy-aio 控制面板插件已安装。');
  info('可在 Antigravity 插件管理中启用 agy-aio 侧栏控制面板。');
  return result;
}

async function runUninstallCmd(args, opts, platformInfo) {
  section(opts.dryRun ? '演练卸载控制面板插件' : '卸载控制面板插件');

  if (args.length > 0) {
    warn(`忽略未知参数：${args.join(' ')}。`);
  }

  if (!opts.yes && !opts.dryRun) {
    const proceed = await confirm('确定卸载 agy-aio 控制面板插件吗？', {
      yes: Boolean(opts.yes),
      defaultYes: false
    });
    if (!proceed) {
      warn('已取消卸载。');
      return { removed: false, cancelled: true };
    }
  }

  const result = uninstallPanelPlugin({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(
      result.alreadyAbsent
        ? '[dry-run] 未检测到已安装的控制面板插件。'
        : `[dry-run] 将移除插件目录 ${result.pluginDir || '—'}。`
    );
    return result;
  }

  if (result.removed) ok('agy-aio 控制面板插件已卸载。');
  else info('未检测到已安装的控制面板插件，无需卸载。');
  return result;
}

export async function runPanelCmd(subcommand, positional = [], opts = {}) {
  const platformInfo = getPlatformInfo({ env: opts.env || process.env });
  const command = String(subcommand || '').trim().toLowerCase();
  const args = Array.isArray(positional) ? positional : [];

  if (!command || command === 'status') {
    return runStatusCmd(opts, platformInfo);
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    panelUsage();
    return undefined;
  }

  switch (command) {
    case 'install':
      return runInstallCmd(opts, platformInfo);
    case 'uninstall':
    case 'remove':
      return runUninstallCmd(args, opts, platformInfo);
    default:
      fail(`未知的 panel 子命令: ${command}`);
      panelUsage();
      process.exitCode = 1;
      return undefined;
  }
}
