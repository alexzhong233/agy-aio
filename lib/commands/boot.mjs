// `agy-aio boot` subcommands: status, themes, install, use, uninstall.

import { c, banner, section, info, ok, warn, err as fail, table, confirm } from '../ui.mjs';
import { getPlatformInfo } from '../platform.mjs';
import {
  BOOT_THEMES,
  listBootThemes,
  normalizeBootTheme,
  getBootAnimationStatus,
  installBootAnimation,
  switchBootTheme,
  uninstallBootAnimation
} from '../modules/boot-animation.mjs';

export function bootUsage() {
  console.log(`
${c.bold('agy-aio boot')} <status|themes|install|use|uninstall> [options]

  ${c.cyan('status')}              查看开机动画状态、当前插画与已缓存插画
  ${c.cyan('themes')}              列出可用插画（gemini / claude / gpt）
  ${c.cyan('install')}             安装 Antigravity 开机动画底座并应用插画
  ${c.cyan('use <theme>')}         一键切换到指定插画（未安装底座时自动安装）
  ${c.cyan('uninstall')}           卸载开机动画并清理自启项与设置

${c.bold('选项')}
  --theme <name>        插画主题：gemini | claude | gpt（默认 gemini）
  --install-dir <path>  Windows 下指定开机动画安装目录
  --clear-cache         uninstall 时一并清理本地下载缓存
  --dry-run             预览操作，不写入文件
  -y, --yes             跳过确认提示
  --json                以 JSON 输出（status / themes）

${c.bold('示例')}
  agy-aio boot themes
  agy-aio boot status
  agy-aio boot install --theme gemini
  agy-aio boot use claude
  agy-aio boot use gpt
  agy-aio boot uninstall --yes
`);
}

function runStatusCmd(opts, platformInfo) {
  const status = getBootAnimationStatus({
    platformInfo,
    installDir: opts.installDir,
    env: opts.env || process.env
  });

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio boot', 'Antigravity 开机动画（不修改应用本体）');
  section('当前状态');

  if (!status.supported) {
    warn(`当前平台 (${status.os}) 暂不支持开机动画，仅支持 macOS 13+ 与 Windows 10/11。`);
    return status;
  }

  const activeText = status.activeThemeInfo
    ? `${status.activeThemeInfo.symbol} ${status.activeThemeInfo.name} (${status.activeTheme})`
    : status.installed
      ? status.activeTheme || '未知'
      : '—';

  table(
    [
      ['安装状态', status.installed ? c.green('已安装') : c.yellow('未安装')],
      ['运行状态', status.running ? c.green('运行中') : '未运行'],
      ['当前插画', activeText],
      ['已缓存插画', status.cachedThemes.length > 0 ? status.cachedThemes.join(', ') : '无'],
      ['安装位置', status.appPath || status.installDir || '—'],
      ['配置文件', status.configPath || '—']
    ],
    ['项目', '状态']
  );

  info('切换插画：agy-aio boot use <gemini|claude|gpt>');
  return status;
}

function runThemesCmd(opts, platformInfo) {
  const status = getBootAnimationStatus({
    platformInfo,
    installDir: opts.installDir,
    skipProcessCheck: true,
    env: opts.env || process.env
  });
  const themes = listBootThemes().map(item => ({
    ...item,
    active: status.activeTheme === item.id,
    cached: status.cachedThemes.includes(item.id),
    cachedTag: status.cachedTags[item.id] || null
  }));

  if (opts.json) {
    console.log(JSON.stringify({ supported: status.supported, activeTheme: status.activeTheme, themes }, null, 2));
    return themes;
  }

  section('可用开机动画插画');
  table(
    themes.map(item => [
      `${item.symbol} ${item.id}`,
      item.name,
      item.active ? c.green('生效中') : item.cached ? c.cyan('已缓存') : c.dim('未下载'),
      item.cachedTag || '—',
      item.description
    ]),
    ['ID', '名称', '状态', '缓存版本', '说明']
  );
  info('使用 `agy-aio boot use <gemini|claude|gpt>` 一键安装或切换。');
  return themes;
}

async function runInstallCmd(opts, platformInfo) {
  const theme = normalizeBootTheme(opts.theme || opts.bootTheme || 'gemini');
  const spec = BOOT_THEMES[theme];
  section(opts.dryRun ? '演练安装开机动画' : '安装开机动画');
  info(`目标插画：${spec.symbol} ${spec.name} (${theme})`);

  const result = await installBootAnimation({
    theme,
    installDir: opts.installDir,
    dryRun: Boolean(opts.dryRun),
    platformInfo,
    env: opts.env || process.env
  });

  if (result.skipped && result.supported === false) {
    warn('当前平台不支持开机动画，已跳过。');
    return result;
  }

  if (result.dryRun) {
    info(`[dry-run] 将下载并安装 ${spec.name}（底座版本按上游最新）。`);
    return result;
  }

  ok(`开机动画已安装，当前生效插画：${spec.symbol} ${spec.name}。`);
  info(`配置文件：${result.configPath || '—'}`);
  info('可使用 `agy-aio boot use <gemini|claude|gpt>` 随时切换其他两套插画。');
  return result;
}

async function runUseCmd(args, opts, platformInfo) {
  const rawTheme = args[0] || opts.theme || opts.bootTheme;
  if (!rawTheme) {
    throw new Error('请指定插画主题：agy-aio boot use <gemini|claude|gpt>');
  }

  const theme = normalizeBootTheme(rawTheme);
  const spec = BOOT_THEMES[theme];

  section(opts.dryRun ? '演练切换插画' : '切换开机动画插画');
  info(`目标插画：${spec.symbol} ${spec.name} (${theme})`);

  const result = await switchBootTheme({
    theme,
    installDir: opts.installDir,
    dryRun: Boolean(opts.dryRun),
    platformInfo,
    env: opts.env || process.env
  });

  if (result.skipped && result.supported === false) {
    warn('当前平台不支持开机动画，已跳过。');
    return result;
  }

  if (result.dryRun) {
    info(`[dry-run] 将切换 Antigravity 开机动画为 ${spec.name}${result.tag ? ` (${result.tag})` : ''}。`);
    return result;
  }

  ok(
    `已切换为 ${spec.symbol} ${spec.name}` +
      `${result.tag ? ` (${result.tag})` : ''}` +
      `${result.autoInstalledBase ? '（已自动安装底座）' : ''}。`
  );
  return result;
}

async function runUninstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练卸载开机动画' : '卸载开机动画');

  if (!opts.yes && !opts.dryRun) {
    const proceed = await confirm('确定卸载 Antigravity 开机动画并移除自启项与设置吗？', {
      yes: Boolean(opts.yes),
      defaultYes: false
    });
    if (!proceed) {
      warn('已取消卸载。');
      return { removed: false, cancelled: true };
    }
  }

  const result = uninstallBootAnimation({
    dryRun: Boolean(opts.dryRun),
    clearCache: Boolean(opts.clearCache),
    installDir: opts.installDir,
    platformInfo,
    env: opts.env || process.env
  });

  if (result.skipped && result.supported === false) {
    warn('当前平台不支持开机动画，无需卸载。');
    return result;
  }

  if (result.dryRun) {
    info(
      result.alreadyAbsent
        ? '[dry-run] 未检测到已安装的开机动画。'
        : `[dry-run] 将移除开机动画：${result.appPath || result.installDir}`
    );
    return result;
  }

  if (result.removed) ok('开机动画已卸载干净。');
  else info('未检测到已安装的开机动画。');
  return result;
}

export async function runBootCmd(subcommand, args = [], opts = {}) {
  const platformInfo = getPlatformInfo({ env: opts.env || process.env });
  const command = String(subcommand || '').trim().toLowerCase();

  if (!command) {
    return runStatusCmd(opts, platformInfo);
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    bootUsage();
    return undefined;
  }

  switch (command) {
    case 'status':
      return runStatusCmd(opts, platformInfo);
    case 'themes':
    case 'list':
      return runThemesCmd(opts, platformInfo);
    case 'install':
      return runInstallCmd(opts, platformInfo);
    case 'use':
    case 'switch':
      return runUseCmd(args, opts, platformInfo);
    case 'uninstall':
    case 'remove':
      return runUninstallCmd(opts, platformInfo);
    default:
      fail(`未知的 boot 子命令: ${command}`);
      bootUsage();
      process.exitCode = 1;
      return undefined;
  }
}
