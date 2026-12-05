// Loopback HTTP security helpers for the local Web UI server. Node built-ins only.

import crypto from 'node:crypto';

export const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function safeEqualToken(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string' || !expected) return false;
  const bufA = Buffer.from(supplied, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isValidLoopbackHostHeader(hostHeader, expectedPort) {
  if (typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim();
  if (!trimmed || trimmed.length > 255) return false;
  if (/[\x00-\x20\x7f/?#@\\]/.test(trimmed)) return false;

  let parsed;
  try {
    parsed = new URL(`http://${trimmed}`);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return false;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return false;
  }

  if (expectedPort !== undefined && expectedPort !== null && expectedPort !== '') {
    const exp = Number(expectedPort);
    if (!Number.isInteger(exp) || exp < 1 || exp > 65535) return false;
    if (parsed.port !== '') {
      if (Number(parsed.port) !== exp) return false;
    } else {
      const explicitPortMatch = !trimmed.endsWith(']') && /:(\d+)$/.exec(trimmed);
      if (explicitPortMatch && Number(explicitPortMatch[1]) !== exp) return false;
    }
  }

  return true;
}

export function verifySameOriginAndToken(req, { securityToken, requireToken = false, expectedPort } = {}) {
  const headers = (req && req.headers) || {};
  const hostHeader = headers.host;

  if (!isValidLoopbackHostHeader(hostHeader, expectedPort)) {
    throw httpError('拒绝非本机回环 Host 请求', 403);
  }

  if (headers.origin !== undefined) {
    let sameOrigin = false;
    try {
      const scheme = req && req.socket && req.socket.encrypted ? 'https' : 'http';
      const own = new URL(`${scheme}://${hostHeader.trim()}`);
      const supplied = new URL(String(headers.origin));
      sameOrigin = LOOPBACK_HOSTS.has(own.hostname.toLowerCase()) && supplied.origin === own.origin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) {
      throw httpError('操作只允许来自本机同源控制中心', 403);
    }
  }

  if (headers['sec-fetch-site'] && String(headers['sec-fetch-site']).toLowerCase() === 'cross-site') {
    throw httpError('拒绝跨站请求，操作只允许来自本机同源控制中心', 403);
  }

  if (securityToken && requireToken === true) {
    const suppliedToken = headers['x-localizer-token'];
    if (!safeEqualToken(suppliedToken, securityToken)) {
      throw httpError('安全令牌缺失或校验失败，请刷新控制中心页面后重试', 403);
    }
  }
}

export async function readJsonBody(req, { maxBytes = 16384, allowEmpty = true } = {}) {
  const headers = (req && req.headers) || {};
  const contentType = headers['content-type'] || '';
  const isJsonContentType = /^application\/json(?:\s*;|$)/i.test(contentType);

  if (!allowEmpty && !isJsonContentType) {
    throw httpError('请求必须使用 application/json', 415);
  }

  if (headers['content-length'] !== undefined) {
    const declared = Number(headers['content-length']);
    if (!Number.isFinite(declared) || declared < 0) {
      throw httpError('Content-Length 请求头无效', 400);
    }
    if (declared > maxBytes) {
      throw httpError('请求正文过大', 413);
    }
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) {
      throw httpError('请求正文过大', 413);
    }
    chunks.push(buf);
  }

  if (size === 0) {
    if (allowEmpty) return {};
    throw httpError('请求正文必须是有效 JSON 对象', 400);
  }

  if (!isJsonContentType) {
    throw httpError('请求必须使用 application/json', 415);
  }

  const raw = Buffer.concat(chunks).toString('utf8');
  if (allowEmpty && !raw.trim()) {
    return {};
  }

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

export function createAsyncWriteLock() {
  let activeCount = 0;
  let currentOwner = null;
  let tail = Promise.resolve();

  function isLocked() {
    return activeCount > 0;
  }

  function acquire({
    owner = 'write-operation',
    wait = true,
    conflictMessage = '已有汉化、恢复或安装操作正在进行，请等待完成后重试'
  } = {}) {
    if (!wait && activeCount > 0) {
      return Promise.reject(httpError(conflictMessage, 409));
    }
    activeCount += 1;
    let releaseCurrent;
    const currentDone = new Promise(resolve => {
      releaseCurrent = resolve;
    });
    const previous = tail;
    tail = previous.then(() => currentDone);

    return previous.then(() => {
      currentOwner = owner;
      let released = false;
      return function release() {
        if (released) return;
        released = true;
        if (currentOwner === owner) currentOwner = null;
        activeCount -= 1;
        releaseCurrent();
      };
    });
  }

  async function runExclusive(task, options = {}) {
    const wait = options.wait !== undefined ? options.wait : true;
    const release = await acquire({ ...options, wait });
    try {
      return await task();
    } finally {
      release();
    }
  }

  async function tryRun(task, options = {}) {
    return runExclusive(task, { ...options, wait: false });
  }

  return {
    isLocked,
    get currentOwner() {
      return currentOwner;
    },
    acquire,
    runExclusive,
    tryRun
  };
}

export function sanitizeSingleSegmentUsername(username, { allowEmpty = true } = {}) {
  if (typeof username !== 'string') {
    throw httpError('username 参数必须是字符串', 400);
  }
  const trimmed = username.trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw httpError('username 不能为空', 400);
  }
  if (
    trimmed.length > 256 ||
    trimmed === '.' ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    throw httpError('username 包含非法路径字符或控制字符', 400);
  }
  return trimmed;
}
