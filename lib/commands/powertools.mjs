// `agy-aio powertools` subcommands: status (default), install, uninstall, help.

import { c, banner, section, info, ok, warn, err as fail, table, confirm } from '../ui.mjs';
import { getPlatformInfo } from '../platform.mjs';
import {
  getPowertoolsStatus,
  installPowertools,
  uninstallPowertools
} from '../modules/powertools.mjs';

export function powertoolsUsage() {
  console.log(`
${c.bold('agy-aio powertools')} <status|install|uninstall> [options]

  ${c.cyan('status')}              查看 Powertools 状态与关键设置（默认）
  ${c.cyan('install')}             安装 Powertools
  ${c.cyan('uninstall')}           卸载 Powertools（默认保留设置）

${c.bold('选项')}
  --dry-run             预览操作，不写入文件
  -y, --yes             跳过确认提示
  --json                以 JSON 输出结果
  --plugins-dir <path>  指定插件根目录
  --clear-cache         清除本地缓存后操作
  --purge               卸载时一并清除设置（默认保留）
  -h, --help            显示帮助

${c.bold('示例')}
  agy-aio powertools status
  agy-aio powertools status --json
  agy-aio powertools install
  agy-aio powertools install --clear-cache --dry-run
  agy-aio powertools uninstall --yes
  agy-aio powertools uninstall --purge --yes
`);
}

function formatSettingValue(value) {
  if (value === true) return c.green('开启');
  if (value === false) return c.yellow('关闭');
  if (value == null || value === '') return '—';
  if (Array.isArray(value)) return value.length ? value.join(', ') : '—';
  return String(value);
}

function printSettingsSummary(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
  const rows = Object.entries(settings).map(([key, value]) => [key, formatSettingValue(value)]);
  if (rows.length > 0) table(rows, ['设置', '值']);
}

function runStatusCmd(opts, platformInfo) {
  const status = getPowertoolsStatus({
    pluginsDir: opts.pluginsDir,
    clearCache: Boolean(opts.clearCache),
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio powertools', 'Antigravity Powertools 能力扩展');
  section('当前状态');

  if (status.supported === false) {
    warn(`当前平台 (${status.os || 'unknown'}) 暂不支持 Powertools。`);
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

  if (status.settings) {
    section('关键设置');
    printSettingsSummary(status.settings);
  }
  info('使用 `agy-aio powertools install` 安装 Powertools。');
  return status;
}

async function runInstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练安装 Powertools' : '安装 Powertools');

  const result = await installPowertools({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    clearCache: Boolean(opts.clearCache),
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result && result.skipped && result.supported === false) {
    warn('当前平台不支持 Powertools，已跳过。');
    return result;
  }

  if (result && result.dryRun) {
    info(`[dry-run] 将安装 Powertools${result.version ? ` (${result.version})` : ''} 到 ${result.pluginDir || '插件目录'}。`);
    return result;
  }

  ok(`Powertools 已安装${result && result.version ? ` (${result.version})` : ''}。`);

  const settings =
    (result && result.settings) ||
    getPowertoolsStatus({
      pluginsDir: opts.pluginsDir,
      platformInfo,
      env: opts.env || process.env
    }).settings;
  if (settings) {
    section('当前关键设置');
    printSettingsSummary(settings);
  }

  info('请重启 Antigravity 使 Powertools 生效。');
  return result;
}

async function runUninstallCmd(args, opts, platformInfo) {
  section(opts.dryRun ? '演练卸载 Powertools' : '卸载 Powertools');

  if (args.length > 0) {
    warn(`忽略未知参数：${args.join(' ')}。`);
  }

  const keepSettings = !Boolean(opts.purge);

  if (!opts.yes && !opts.dryRun) {
    const question = keepSettings
      ? '确定卸载 Powertools 吗？（设置会保留）'
      : '确定卸载 Powertools 并清除全部设置吗？';
    const proceed = await confirm(question, {
      yes: Boolean(opts.yes),
      defaultYes: false
    });
    if (!proceed) {
      warn('已取消卸载。');
      return { removed: false, cancelled: true };
    }
  }

  const result = uninstallPowertools({
    pluginsDir: opts.pluginsDir,
    dryRun: Boolean(opts.dryRun),
    keepSettings,
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result && result.skipped && result.supported === false) {
    warn('当前平台不支持 Powertools，无需卸载。');
    return result;
  }

  if (result && result.dryRun) {
    info(
      result.alreadyAbsent
        ? '[dry-run] 未检测到已安装的 Powertools。'
        : `[dry-run] 将移除插件目录 ${result.pluginDir || '—'}${keepSettings ? '（保留设置）' : '并清除设置'}。`
    );
    return result;
  }

  if (result && result.removed) {
    ok(keepSettings ? 'Powertools 已卸载，设置已保留。' : 'Powertools 已卸载，设置已清除。');
  } else {
    info('未检测到已安装的 Powertools，无需卸载。');
  }
  return result;
}

export async function runPowertoolsCmd(subcommand, positional = [], opts = {}) {
  const platformInfo = getPlatformInfo({ env: opts.env || process.env });
  const command = String(subcommand || '').trim().toLowerCase();
  const args = Array.isArray(positional) ? positional : [];

  if (!command || command === 'status') {
    return runStatusCmd(opts, platformInfo);
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    powertoolsUsage();
    return undefined;
  }

  switch (command) {
    case 'install':
      return runInstallCmd(opts, platformInfo);
    case 'uninstall':
    case 'remove':
      return runUninstallCmd(args, opts, platformInfo);
    default:
      fail(`未知的 powertools 子命令: ${command}`);
      powertoolsUsage();
      process.exitCode = 1;
      return undefined;
  }
}
