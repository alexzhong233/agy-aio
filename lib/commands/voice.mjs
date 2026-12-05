// `agy-aio voice` subcommands: status, install, config, test, packs, uninstall.

import { c, banner, section, info, ok, warn, err as fail, table, confirm } from '../ui.mjs';
import { getPlatformInfo } from '../platform.mjs';
import {
  VOICE_MODES,
  VOICE_PACKS_REPO,
  VOICE_PLUGIN_NAME,
  normalizeVoiceMode,
  normalizeVoicePack,
  loadVoiceConfig,
  saveVoiceConfig,
  ensureVoicePack,
  getVoiceStatus,
  installVoiceNotify,
  uninstallVoiceNotify,
  playVoiceEvent
} from '../modules/voice-notify.mjs';

export function voiceUsage() {
  console.log(`
${c.bold('agy-aio voice')} <status|install|config|test|packs|uninstall> [options]

  ${c.cyan('status')}              查看语音提醒状态与当前配置
  ${c.cyan('install')}             安装 agy-voice-notify 插件（写入插件目录）
  ${c.cyan('config [key value...]')} 查看或修改配置，也支持 key=value 形式
  ${c.cyan('test [complete|error]')} 试听一次提示音
  ${c.cyan('packs [pack]')}         列出语音包；指定 pack 则下载并校验缓存
  ${c.cyan('uninstall')}           卸载语音提醒插件（保留用户配置）

${c.bold('配置键')}
  enabled, mode, pack, volume, cooldownSec, notifyOnError,
  completeText, errorText, customCompleteFile, customErrorFile

${c.bold('选项')}
  --mode <tts|pack|custom>   播放模式（${VOICE_MODES.join(' | ')}）
  --pack <id>                语音包：clean_chimes | peasant | glados | dota2_axe
  --volume <0-100>           音量
  --cooldown-sec <number>    冷却秒数
  --complete-text <text>     完成提示文本（tts 模式）
  --error-text <text>        失败提示文本（tts 模式）
  --json                     以 JSON 输出结果
  --dry-run                  预览安装/卸载，不写入文件
  -y, --yes                  跳过确认提示

${c.bold('示例')}
  agy-aio voice status
  agy-aio voice install
  agy-aio voice config mode pack
  agy-aio voice config volume 60 cooldownSec 5
  agy-aio voice packs glados
  agy-aio voice test error
  agy-aio voice uninstall --yes
`);
}

function parseBooleanFlag(value) {
  if (typeof value === 'boolean') return value;
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  return null;
}

function applyConfigChanges(config, positional, opts) {
  const next = { ...config };
  const aliases = {
    cooldown: 'cooldownSec',
    'cooldown-sec': 'cooldownSec',
    'notify-on-error': 'notifyOnError',
    'complete-text': 'completeText',
    'error-text': 'errorText',
    'custom-complete-file': 'customCompleteFile',
    'custom-error-file': 'customErrorFile'
  };

  const setters = {
    enabled: value => {
      const parsed = parseBooleanFlag(value);
      if (parsed === null) throw new Error(`enabled 需要 true/false，收到 "${value}"`);
      next.enabled = parsed;
    },
    mode: value => {
      next.mode = normalizeVoiceMode(value);
    },
    pack: value => {
      next.pack = normalizeVoicePack(value);
    },
    volume: value => {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) throw new Error(`volume 需要数字，收到 "${value}"`);
      next.volume = parsed;
    },
    cooldownSec: value => {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) throw new Error(`cooldownSec 需要数字，收到 "${value}"`);
      next.cooldownSec = parsed;
    },
    notifyOnError: value => {
      const parsed = parseBooleanFlag(value);
      if (parsed === null) throw new Error(`notifyOnError 需要 true/false，收到 "${value}"`);
      next.notifyOnError = parsed;
    },
    completeText: value => {
      next.completeText = String(value);
    },
    errorText: value => {
      next.errorText = String(value);
    },
    customCompleteFile: value => {
      next.customCompleteFile = String(value);
    },
    customErrorFile: value => {
      next.customErrorFile = String(value);
    }
  };

  let changed = false;
  const apply = (key, value) => {
    const canonical = aliases[key] || key;
    if (!Object.prototype.hasOwnProperty.call(setters, canonical)) {
      throw new Error(`未知配置项 "${key}"`);
    }
    setters[canonical](value);
    changed = true;
  };

  const items = Array.isArray(positional) ? positional : [];
  for (let index = 0; index < items.length; index += 1) {
    const item = String(items[index]);
    if (item.includes('=')) {
      const split = item.indexOf('=');
      apply(item.slice(0, split), item.slice(split + 1));
      continue;
    }
    if (index + 1 >= items.length) throw new Error(`配置项 "${item}" 缺少值`);
    apply(item, items[index + 1]);
    index += 1;
  }

  const optionMap = [
    ['mode', 'mode'],
    ['voiceMode', 'mode'],
    ['pack', 'pack'],
    ['voicePack', 'pack'],
    ['enabled', 'enabled'],
    ['volume', 'volume'],
    ['cooldownSec', 'cooldownSec'],
    ['cooldown', 'cooldownSec'],
    ['notifyOnError', 'notifyOnError'],
    ['completeText', 'completeText'],
    ['errorText', 'errorText'],
    ['customCompleteFile', 'customCompleteFile'],
    ['customErrorFile', 'customErrorFile']
  ];
  for (const [optionKey, configKey] of optionMap) {
    if (opts[optionKey] !== undefined) apply(configKey, opts[optionKey]);
  }

  return { config: next, changed };
}

function envOf(opts) {
  return opts.env || process.env;
}

function runStatusCmd(opts, platformInfo) {
  const status = getVoiceStatus({
    platformInfo,
    env: envOf(opts),
    pluginsDir: opts.pluginsDir,
    pluginsRoot: opts.pluginsRoot
  });

  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return status;
  }

  banner('agy-aio voice', 'Antigravity 任务语音提醒');
  section('当前状态');

  if (!status.supported) {
    warn(`当前平台 (${status.os}) 暂不支持语音播放，仅支持 macOS 与 Windows。`);
  }

  const config = status.config;
  table(
    [
      ['插件状态', status.installed ? c.green('已安装') : c.yellow('未安装')],
      ['开关', config.enabled ? c.green('已开启') : c.yellow('已关闭')],
      ['播放模式', config.mode],
      ['语音包', config.pack],
      ['音量 / 冷却', `${config.volume} / ${config.cooldownSec}s`],
      ['失败提醒', config.notifyOnError ? '开启' : '关闭'],
      ['已缓存语音包', status.cachedPacks.length > 0 ? status.cachedPacks.join(', ') : '无'],
      ['配置文件', status.configPath],
      ['插件目录', status.pluginDir]
    ],
    ['项目', '状态']
  );

  info('修改配置：agy-aio voice config <key> <value>');
  return status;
}

async function runInstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练安装语音提醒插件' : '安装语音提醒插件');
  const result = await installVoiceNotify({
    platformInfo,
    env: envOf(opts),
    pluginsDir: opts.pluginsDir,
    pluginsRoot: opts.pluginsRoot,
    dryRun: Boolean(opts.dryRun)
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(`[dry-run] 将写入插件目录：${result.pluginDir}`);
    return result;
  }

  ok(`语音提醒插件已安装：${VOICE_PLUGIN_NAME}`);
  info(`插件目录：${result.pluginDir}`);
  info('使用 `agy-aio voice config` 调整配置，`agy-aio voice test` 试听。');
  return result;
}

function runConfigCmd(positional, opts, platformInfo) {
  let current;
  try {
    current = loadVoiceConfig({ platformInfo, env: envOf(opts) });
  } catch (error) {
    fail(error && error.message ? error.message : String(error));
    process.exitCode = 1;
    return undefined;
  }

  let applied;
  try {
    applied = applyConfigChanges(current, positional, opts);
  } catch (error) {
    fail(error && error.message ? error.message : String(error));
    process.exitCode = 1;
    return undefined;
  }

  const saved = applied.changed
    ? saveVoiceConfig(applied.config, { platformInfo, env: envOf(opts) })
    : current;

  if (opts.json) {
    console.log(JSON.stringify(saved, null, 2));
    return saved;
  }

  section('语音提醒配置');
  table(
    [
      ['enabled', String(saved.enabled)],
      ['mode', saved.mode],
      ['pack', saved.pack],
      ['volume', String(saved.volume)],
      ['cooldownSec', String(saved.cooldownSec)],
      ['notifyOnError', String(saved.notifyOnError)],
      ['completeText', saved.completeText],
      ['errorText', saved.errorText],
      ['customCompleteFile', saved.customCompleteFile || '—'],
      ['customErrorFile', saved.customErrorFile || '—']
    ],
    ['配置项', '值']
  );
  if (applied.changed) ok('配置已保存。');
  else info('未提供修改项，显示当前配置。');
  return saved;
}

async function runTestCmd(positional, opts, platformInfo) {
  const rawEvent = positional[0] || opts.event || 'complete';
  const event = /error|fail/i.test(String(rawEvent)) ? 'error' : 'complete';
  const config = loadVoiceConfig({ platformInfo, env: envOf(opts) });

  if (config.mode === 'pack') {
    try {
      const pack = await ensureVoicePack(config.pack, { platformInfo, env: envOf(opts) });
      if (!pack.ready) warn(`语音包 ${config.pack} 未就绪，将使用文本转语音。`);
    } catch (error) {
      warn(`语音包缓存失败：${error && error.message ? error.message.split('\n')[0] : String(error)}，将使用文本转语音。`);
    }
  }

  const result = playVoiceEvent(event, { config, platformInfo, env: envOf(opts) });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.played) ok(`已播放 ${event} 提示（${result.source}）。`);
  else warn(`未播放（${result.reason || 'unknown'}）。`);
  return result;
}

async function runPacksCmd(positional, opts, platformInfo) {
  const requested = positional[0] || opts.pack;
  if (requested) {
    const result = await ensureVoicePack(requested, { platformInfo, env: envOf(opts) });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (result.offline) warn(`当前离线，使用本地缓存的 ${result.pack}。`);
    else ok(`语音包 ${result.pack} 已就绪。`);
    info(`缓存目录：${result.cacheDir}`);
    return result;
  }

  const status = getVoiceStatus({ platformInfo, env: envOf(opts) });
  if (opts.json) {
    console.log(JSON.stringify({ repo: VOICE_PACKS_REPO, packs: status.packs }, null, 2));
    return status.packs;
  }

  section('可用语音包');
  table(
    status.packs.map(pack => [
      pack.id,
      pack.name,
      pack.cached ? c.green('已缓存') : c.dim('未下载'),
      pack.description
    ]),
    ['ID', '名称', '状态', '说明']
  );
  info(`使用 \`agy-aio voice packs <id>\` 下载并校验语音包（来源：${VOICE_PACKS_REPO}）。`);
  return status.packs;
}

async function runUninstallCmd(opts, platformInfo) {
  section(opts.dryRun ? '演练卸载语音提醒插件' : '卸载语音提醒插件');

  if (!opts.yes && !opts.dryRun) {
    const proceed = await confirm('确定卸载 agy-voice-notify 插件吗？用户配置会保留。', {
      yes: Boolean(opts.yes),
      defaultYes: false
    });
    if (!proceed) {
      warn('已取消卸载。');
      return { removed: false, cancelled: true };
    }
  }

  const result = uninstallVoiceNotify({
    platformInfo,
    env: envOf(opts),
    pluginsDir: opts.pluginsDir,
    pluginsRoot: opts.pluginsRoot,
    dryRun: Boolean(opts.dryRun)
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (result.dryRun) {
    info(result.alreadyAbsent ? '[dry-run] 未检测到已安装的插件。' : `[dry-run] 将移除 ${result.pluginDir}`);
    return result;
  }
  if (result.removed) ok('语音提醒插件已卸载。');
  else info('未检测到已安装的语音提醒插件。');
  return result;
}

export async function runVoiceCmd(subcommand, positional = [], opts = {}) {
  const platformInfo = opts.platformInfo || getPlatformInfo({ env: envOf(opts) });
  const command = String(subcommand || '').trim().toLowerCase();

  if (!command) return runStatusCmd(opts, platformInfo);

  if (command === 'help' || command === '--help' || command === '-h') {
    voiceUsage();
    return undefined;
  }

  switch (command) {
    case 'status':
      return runStatusCmd(opts, platformInfo);
    case 'install':
      return runInstallCmd(opts, platformInfo);
    case 'config':
    case 'configure':
      return runConfigCmd(positional, opts, platformInfo);
    case 'test':
    case 'play':
      return runTestCmd(positional, opts, platformInfo);
    case 'packs':
    case 'pack':
      return runPacksCmd(positional, opts, platformInfo);
    case 'uninstall':
    case 'remove':
      return runUninstallCmd(opts, platformInfo);
    default:
      fail(`未知的 voice 子命令: ${command}`);
      voiceUsage();
      process.exitCode = 1;
      return undefined;
  }
}
