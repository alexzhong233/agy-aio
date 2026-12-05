// agy-aio 脱离后台执行器。纯 Node.js ESM，零 npm 依赖，兼容 Windows/macOS/Linux。
// 由 Sidecar 在"关闭 Antigravity 后再执行"的安装/恢复/卸载任务中拉起：
//   node detached-runner.mjs <jobFilePath>
// 任务单是一次性的：读取后立即删除，先延时让 HTTP 响应返回侧栏，再接管 console
// 并将带时间戳、去 ANSI 的完整日志写入 ~/.agy-aio 下的日志文件。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runInstall } from '../commands/install.mjs';
import { runRestore } from '../commands/restore.mjs';
import { runUninstall } from '../commands/uninstall.mjs';
import { launchAntigravity } from '../launcher.mjs';
import { getPlatformInfo, detectInstallations } from '../platform.mjs';

const DATA_DIR = path.join(os.homedir(), '.agy-aio');
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const DEFAULT_DELAY_MS = 800;
const MAX_DELAY_MS = 60000;

const ACTIONS = {
  install: runInstall,
  restore: runRestore,
  uninstall: runUninstall
};

function formatArg(value) {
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

function timestamp() {
  const d = new Date();
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
  );
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeDelayMs(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return DEFAULT_DELAY_MS;
  return Math.min(num, MAX_DELAY_MS);
}

function resolveLogFile(value) {
  const raw = String(value || '');
  let target = raw;
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    target = path.join(os.homedir(), raw.slice(2));
  }
  return path.isAbsolute(target) ? target : path.resolve(DATA_DIR, target);
}

async function main() {
  const jobFilePath = process.argv[2];
  if (!jobFilePath) {
    console.error('用法：node detached-runner.mjs <jobFilePath>');
    process.exitCode = 1;
    return;
  }

  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFilePath, 'utf8'));
  } catch (error) {
    console.error(`读取任务文件失败：${error && error.message ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  } finally {
    // 任务单读过即作废，删除失败也不影响本次执行。
    try {
      fs.unlinkSync(jobFilePath);
    } catch {
      // 忽略。
    }
  }

  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    console.error('任务文件内容不是有效对象。');
    process.exitCode = 1;
    return;
  }

  const action = String(job.action || '');
  const run = ACTIONS[action];
  const options =
    job.options && typeof job.options === 'object' && !Array.isArray(job.options) ? job.options : {};
  const logFile = resolveLogFile(job.logFile || `${action || 'job'}-${Date.now()}.log`);

  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, '', 'utf8');
  } catch (error) {
    console.error(`无法写入日志文件 ${logFile}：${error && error.message ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  function appendLog(text) {
    const plain = String(text).replace(ANSI_PATTERN, '');
    const body = plain
      .split(/\r?\n/)
      .map(line => `[${timestamp()}] ${line}\n`)
      .join('');
    try {
      fs.appendFileSync(logFile, body, 'utf8');
    } catch {
      // 日志写入失败不应中断任务本身。
    }
  }

  appendLog(`=== detached-runner 启动：action=${action} pid=${process.pid} ===`);
  if (!run) {
    appendLog(`错误：未知 action "${action}"（仅支持 install / restore / uninstall）。`);
    process.exitCode = 1;
    return;
  }

  // 先让 HTTP 响应返回侧栏，再关闭 Antigravity 并写入补丁。
  await sleep(normalizeDelayMs(job.delayMs));

  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => {
    appendLog(args.map(formatArg).join(' '));
    originalLog.apply(console, args);
  };
  console.error = (...args) => {
    appendLog(args.map(formatArg).join(' '));
    originalError.apply(console, args);
  };

  let ok = false;
  let failure = '';
  try {
    const result = await run({ ...options, yes: true, env: process.env });
    ok = Boolean(result) && result.ok !== false;
    if (!ok) failure = result && result.error ? String(result.error) : '任务返回失败';
    appendLog(`任务结果：${ok ? '成功' : `失败（${failure}）`}`);
  } catch (error) {
    failure = error && error.message ? error.message : String(error);
    appendLog(`任务异常：${failure}`);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }

  if (ok && options.relaunch === true) {
    try {
      const platformInfo = getPlatformInfo({ env: process.env });
      const installations = detectInstallations({ platformInfo, env: process.env });
      const launched = launchAntigravity({ platformInfo, installations });
      const state =
        launched && launched.launched === false
          ? `未启动（${launched.reason || 'unknown'}）`
          : '成功';
      appendLog(`重新拉起 Antigravity：${state}`);
    } catch (error) {
      appendLog(`重新拉起 Antigravity 失败：${error && error.message ? error.message : String(error)}`);
    }
  }

  appendLog(`=== detached-runner 结束：${ok ? '成功' : '失败'} ===`);
  process.exitCode = ok ? 0 : 1;
}

main()
  .catch(error => {
    console.error(`detached-runner 致命错误：${error && error.message ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => {
    // 所有同步日志均已落盘，主动退出以免被其他模块残留的句柄挂住。
    process.exit(process.exitCode || 0);
  });
