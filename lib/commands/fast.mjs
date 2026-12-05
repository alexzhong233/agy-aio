// `agy-aio fast` subcommands: status (default), install, uninstall, help.

import { c, banner, section, info, ok, warn, err as fail, table, confirm } from '../ui.mjs';
import { getPlatformInfo } from '../platform.mjs';
import { getFastStatus, installFast, uninstallFast } from '../modules/fast.mjs';

export function fastUsage() {
  console.log(`
${c.bold('agy-aio fast')} <status|install|uninstall> [options]

  ${c.cyan('status')}              查看 agy-fast 插件状态（默认）
  ${c.cyan('install')}             安装 agy-fast 插件
  ${c.cyan('uninstall')}           卸载 agy-fast 插件

${c.bold('选项')}
  --dry-run             预览操作，不写入文件
  -y, --yes             跳过确认提示
  --json                以 JSON 输出结果
  --plugins-dir <path>  指定插件根目录
  --clear-cache         清除缓存后操作
  -h, --help            显示帮助

${c.bold('示例')}
  agy-aio fast status
  agy-aio fast status --json
  agy-aio fast install
  agy-aio fast install --dry-run
  agy-aio fast uninstall --yes
`);
}

function ripgrepLabel(value) {
  if (value === true) return c.green('可用');
  if (value === false) return c.yellow('未检测到');
  return value || '—';
}

function runStatusCmd(opts, platformInfo) {
  const status = getFastStatus({
    pluginsDir: opts.pluginsDir,
    clearCache: Boolean(opts.clearCache),
    platformInfo,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio fast', 'Antigravity 高速检索插件');
  section('当前状态');

  if (status.supported === false) {
    warn(`当前平台 (${status.os || 'unknown'}) 暂不支持 agy-fast 插件。`);
    return status;
  }

  table(
    [
      ['安装状态', status.installed ? c.green('已安装') : c.yellow('未安装')],
      ['版本', status.version || '—'],
      ['Node 版本', status.nodeVersion || '—'],
      ['ripgrep', ripgrepLabel(status.hasRipgrep ?? status.ripgrepAvailable ?? status.ripgrep)],
      ['安装位置', status.pluginDir || '—']
    ],
    ['项目', '状态']
  );
  info('使用 `agy-aio fast install` 安装 agy-fast 插件。');
  return status;
}

async function runInstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练安装 agy-fast 插件' : '安装 agy-fast 插件');

  const result = await installFast({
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

  if (result.dryRun) {
    info(`[dry-run] 将安装 agy-fast 插件到 ${result.pluginDir || '插件目录'}。`);
    return result;
  }

  ok('agy-fast 插件已安装。');
  info(`运行 agy-fast 需要 Node.js >= 20（当前 ${result.nodeVersion || '—'}）。`);
  info(`ripgrep：${ripgrepLabel(result.hasRipgrep ?? result.ripgrepAvailable ?? result.ripgrep)}。`);
  info('可在 Antigravity Customizations 中启用 agy-fast。');
  return result;
}

async function runUninstallCmd(args, opts, platformInfo) {
  section(opts.dryRun ? '演练卸载 agy-fast 插件' : '卸载 agy-fast 插件');

  if (args.length > 0) {
    warn(`忽略未知参数：${args.join(' ')}。`);
  }

  if (!opts.yes && !opts.dryRun) {
    const proceed = await confirm('确定卸载 agy-fast 插件吗？', {
      yes: Boolean(opts.yes),
      defaultYes: false
    });
    if (!proceed) {
      warn('已取消卸载。');
      return { removed: false, cancelled: true };
    }
  }

  const result = uninstallFast({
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

  if (result.dryRun) {
    info(
      result.alreadyAbsent
        ? '[dry-run] 未检测到已安装的 agy-fast 插件。'
        : `[dry-run] 将移除插件目录 ${result.pluginDir || '—'}。`
    );
    return result;
  }

  if (result.removed) ok('agy-fast 插件已卸载。');
  else info('未检测到已安装的 agy-fast 插件，无需卸载。');
  return result;
}

export async function runFastCmd(subcommand, positional = [], opts = {}) {
  const platformInfo = getPlatformInfo({ env: opts.env || process.env });
  const command = String(subcommand || '').trim().toLowerCase();
  const args = Array.isArray(positional) ? positional : [];

  if (!command || command === 'status') {
    return runStatusCmd(opts, platformInfo);
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    fastUsage();
    return undefined;
  }

  switch (command) {
    case 'install':
      return runInstallCmd(opts, platformInfo);
    case 'uninstall':
    case 'remove':
      return runUninstallCmd(args, opts, platformInfo);
    default:
      fail(`未知的 fast 子命令: ${command}`);
      fastUsage();
      process.exitCode = 1;
      return undefined;
  }
}
