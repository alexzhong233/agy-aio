// Network and archive helpers. Node built-ins only.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { getPlatformInfo, atomicWriteFile } from './platform.mjs';
import { compareVersions } from './version.mjs';

const USER_AGENT = 'agy-aio/1.0';

export const GITHUB_MIRROR_PRESETS = [
  { id: 'direct', label: 'GitHub 直连', url: '' },
  { id: 'ghfast', label: 'ghfast.top（推荐 · 全站加速）', url: 'https://ghfast.top' },
  { id: 'gh-proxy', label: 'gh-proxy.com（资产 / Raw 加速）', url: 'https://gh-proxy.com' },
  { id: 'ghproxy-net', label: 'ghproxy.net（资产 / Raw 加速）', url: 'https://ghproxy.net' },
  { id: 'hk-gh-proxy', label: 'hk.gh-proxy.org（香港节点）', url: 'https://hk.gh-proxy.org' }
];

const MIRRORABLE_HOSTS = new Set([
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'codeload.github.com'
]);

export function normalizeMirrorUrl(value) {
  if (value === undefined || value === null) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower === 'direct' || lower === 'none' || lower === 'off') return '';

  const preset = GITHUB_MIRROR_PRESETS.find(item => item.id === lower);
  if (preset) return preset.url;

  if (/[\x00-\x1f\x7f\s]/.test(raw)) {
    throw new Error(`镜像地址无效: ${raw}`);
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`镜像地址不是有效 URL（需包含 https:// 或 http://）: ${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`镜像协议必须是 http:// 或 https://: ${raw}`);
  }
  return raw.replace(/\/+$/, '');
}

export function getMirrorConfigPath({ env = process.env } = {}) {
  return path.join(getPlatformInfo({ env }).dataDir, 'mirror.json');
}

export function loadMirrorConfig({ env = process.env } = {}) {
  const configPath = getMirrorConfigPath({ env });
  let mirror = '';

  if (env && env.AGY_AIO_GITHUB_MIRROR !== undefined) {
    try {
      mirror = normalizeMirrorUrl(env.AGY_AIO_GITHUB_MIRROR);
    } catch {
      mirror = '';
    }
  } else {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        mirror = normalizeMirrorUrl(parsed.mirror);
      }
    } catch {
      mirror = '';
    }
  }

  const matched = GITHUB_MIRROR_PRESETS.find(item => item.url === mirror);
  const presetId = matched ? matched.id : 'custom';
  return {
    mirror,
    presetId,
    customUrl: presetId === 'custom' ? mirror : '',
    path: configPath
  };
}

export function saveMirrorConfig(value, { env = process.env } = {}) {
  const mirror = normalizeMirrorUrl(value);
  const info = getPlatformInfo({ env });
  const configPath = path.join(info.dataDir, 'mirror.json');
  atomicWriteFile(configPath, `${JSON.stringify({ mirror }, null, 2)}\n`, { platformInfo: info });
  const matched = GITHUB_MIRROR_PRESETS.find(item => item.url === mirror);
  const presetId = matched ? matched.id : 'custom';
  return {
    mirror,
    presetId,
    customUrl: presetId === 'custom' ? mirror : '',
    path: configPath
  };
}

export function applyGithubMirror(url, mirror) {
  const normalized = mirror ? normalizeMirrorUrl(mirror) : '';
  if (!normalized) return url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!MIRRORABLE_HOSTS.has(parsed.hostname.toLowerCase())) return url;
  if (String(url).startsWith(`${normalized}/`)) return url;
  return `${normalized}/${url}`;
}

function githubToken(env) {
  return env && (env.GITHUB_TOKEN || env.GH_TOKEN);
}

function buildHeaders(url, headers, env) {
  const result = { 'User-Agent': USER_AGENT, ...headers };
  const token = githubToken(env);
  if (token && String(url).startsWith('https://api.github.com/')) {
    const hasAuth = Object.keys(result).some(key => key.toLowerCase() === 'authorization');
    if (!hasAuth) result.Authorization = `Bearer ${token}`;
  }
  return result;
}

async function responseError(response, url) {
  let detail = '';
  try {
    detail = (await response.text()).trim().slice(0, 300);
  } catch {
    // Response body may be unreadable.
  }
  const error = new Error(
    `HTTP ${response.status} ${response.statusText || ''} for ${url}${detail ? `: ${detail}` : ''}`.trim()
  );
  error.status = response.status;
  return error;
}

export async function fetchJson(url, { timeoutMs = 15000, headers = {}, env = process.env, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    headers: buildHeaders(url, headers, env),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) throw await responseError(response, url);
  return response.json();
}

async function downloadSingleUrl(url, destPath, { timeoutMs = 60000, headers = {}, env = process.env } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part.${process.pid}`;

  try {
    const response = await fetch(url, {
      headers: buildHeaders(url, headers, env),
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!response.ok) throw await responseError(response, url);

    if (response.body) {
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(partPath));
    } else {
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(partPath, buffer);
    }

    fs.renameSync(partPath, destPath);
    return destPath;
  } catch (error) {
    try {
      fs.rmSync(partPath, { force: true });
    } catch {
      // Best-effort cleanup of the partial download.
    }
    throw error;
  }
}

export async function downloadFile(
  url,
  destPath,
  { timeoutMs = 60000, headers = {}, env = process.env, mirror } = {}
) {
  const activeMirror =
    mirror !== undefined ? normalizeMirrorUrl(mirror) : loadMirrorConfig({ env }).mirror;
  const mirroredUrl = applyGithubMirror(url, activeMirror);

  if (mirroredUrl !== url) {
    try {
      return await downloadSingleUrl(mirroredUrl, destPath, { timeoutMs, headers, env });
    } catch (mirrorError) {
      try {
        return await downloadSingleUrl(url, destPath, { timeoutMs, headers, env });
      } catch {
        throw mirrorError;
      }
    }
  }

  return downloadSingleUrl(url, destPath, { timeoutMs, headers, env });
}

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function parseSha256Sums(sumsText) {
  const result = new Map();
  const lines = String(sumsText ?? '').split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;

    const digest = match[1].toLowerCase();
    const fileName = match[2].trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!fileName) continue;

    result.set(fileName, digest);
    const baseName = fileName.split('/').pop();
    if (baseName && !result.has(baseName)) result.set(baseName, digest);
  }

  return result;
}

export async function verifySha256Sums(filePath, assetName, sumsText) {
  const actual = await sha256File(filePath);
  const parsed = parseSha256Sums(sumsText);
  const key = String(assetName ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  const expected =
    parsed.get(key) ||
    parsed.get(path.basename(key)) ||
    parsed.get(String(assetName ?? '')) ||
    null;

  return {
    ok: Boolean(expected && expected === actual),
    expected,
    actual
  };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseExpandedAssetsHtml(html, ownerRepo, webBaseUrl = 'https://github.com') {
  const repo = String(ownerRepo ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!repo) return [];

  const base = String(webBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const pattern = new RegExp(
    `href=["'](?:\\/?https?:\\/\\/github\\.com)?(\\/${escapeRegExp(repo)}\\/releases\\/download\\/[^"'?#]+)["']`,
    'gi'
  );

  const seen = new Set();
  const assets = [];
  const source = String(html ?? '');

  for (const match of source.matchAll(pattern)) {
    const href = match[1];
    const rawName = href.split('/').pop() || '';
    let name = rawName;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      // Keep the raw segment if percent-decoding fails.
    }
    if (!name || seen.has(name)) continue;
    seen.add(name);
    assets.push({
      name,
      url: new URL(href, `${base}/`).toString(),
      size: null
    });
  }

  return assets;
}

export function parseReleaseTagsHtml(html, ownerRepo) {
  const repo = String(ownerRepo ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!repo) return [];

  const pattern = new RegExp(
    `href=["'](?:\\/?https?:\\/\\/github\\.com)?\\/${escapeRegExp(repo)}\\/releases\\/tag\\/([^"'?#]+)["']`,
    'gi'
  );
  const seen = new Set();
  const tags = [];
  const source = String(html ?? '');

  for (const match of source.matchAll(pattern)) {
    let tag = match[1];
    try {
      tag = decodeURIComponent(tag);
    } catch {
      // Keep raw tag segment if percent-decoding fails.
    }
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }

  return tags;
}

export async function getReleaseByTagFromWeb(
  ownerRepo,
  tag,
  { timeoutMs = 15000, fetchImpl = fetch, webBaseUrl = 'https://github.com', assetBaseUrl = webBaseUrl } = {}
) {
  const repo = String(ownerRepo ?? '').trim().replace(/^\/+|\/+$/g, '');
  const base = String(webBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const assetBase = String(assetBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const encodedTag = encodeURIComponent(tag);
  let assets = [];

  try {
    const assetsUrl = `${base}/${repo}/releases/expanded_assets/${encodedTag}`;
    const assetsResponse = await fetchImpl(assetsUrl, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (assetsResponse.ok) {
      assets = parseExpandedAssetsHtml(await assetsResponse.text(), repo, assetBase);
    }
  } catch {
    // Source-only releases or transient expanded_assets failures still leave tarballUrl/zipballUrl usable.
  }

  return {
    tag,
    name: tag,
    tarballUrl: `${assetBase}/${repo}/archive/refs/tags/${encodedTag}.tar.gz`,
    zipballUrl: `${assetBase}/${repo}/archive/refs/tags/${encodedTag}.zip`,
    assets,
    source: 'web'
  };
}

export async function getLatestReleaseFromWeb(
  ownerRepo,
  { timeoutMs = 15000, fetchImpl = fetch, webBaseUrl = 'https://github.com', assetBaseUrl = webBaseUrl } = {}
) {
  const repo = String(ownerRepo ?? '').trim().replace(/^\/+|\/+$/g, '');
  const base = String(webBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const assetBase = String(assetBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const latestUrl = `${base}/${repo}/releases/latest`;

  const response = await fetchImpl(latestUrl, {
    redirect: 'manual',
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (response.status >= 400) {
    throw await responseError(response, latestUrl);
  }

  const location = response.headers && typeof response.headers.get === 'function'
    ? response.headers.get('location') || ''
    : '';
  const candidate = location || response.url || '';
  let tagMatch = /\/releases\/tag\/([^/?#]+)/.exec(candidate);
  let tag = tagMatch ? tagMatch[1] : null;
  if (!tag && response.ok) {
    try {
      const tags = parseReleaseTagsHtml(await response.text(), repo);
      if (tags.length > 0) tag = tags[0];
    } catch {
      // Ignore HTML parse errors when falling through to error below.
    }
  }
  if (!tag) {
    throw new Error(`No GitHub release tag found for ${ownerRepo}`);
  }

  try {
    tag = decodeURIComponent(tag);
  } catch {
    // Keep raw tag if percent-decoding fails.
  }

  return getReleaseByTagFromWeb(repo, tag, { timeoutMs, fetchImpl, webBaseUrl: base, assetBaseUrl: assetBase });
}

function pickHighestPrefixedTag(tags, tagPrefix) {
  const prefix = String(tagPrefix ?? '');
  const pattern = new RegExp(`^${escapeRegExp(prefix)}(\\d+(?:\\.\\d+)*)$`);
  let bestTag = null;
  let bestVer = null;

  for (const tag of tags) {
    const match = pattern.exec(String(tag || '').trim());
    if (!match) continue;
    const ver = match[1];
    if (!bestVer || compareVersions(ver, bestVer) > 0) {
      bestTag = tag;
      bestVer = ver;
    }
  }

  return bestTag;
}

export async function getLatestReleaseByPrefix(
  ownerRepo,
  tagPrefix,
  {
    timeoutMs = 15000,
    env = process.env,
    fetchImpl = fetch,
    apiBaseUrl = 'https://api.github.com',
    webBaseUrl = 'https://github.com'
  } = {}
) {
  const repo = String(ownerRepo ?? '').trim().replace(/^\/+|\/+$/g, '');
  const prefix = String(tagPrefix ?? '');
  const base = String(webBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const apiBase = String(apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');

  const fromWebWithBase = async (targetWebBase, assetBaseUrl) => {
    const releasesUrl = `${targetWebBase}/${repo}/releases`;
    const res = await fetchImpl(releasesUrl, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) throw await responseError(res, releasesUrl);
    let bestTag = pickHighestPrefixedTag(parseReleaseTagsHtml(await res.text(), repo), prefix);

    if (!bestTag) {
      const tagsUrl = `${targetWebBase}/${repo}/tags`;
      const tagsRes = await fetchImpl(tagsUrl, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (tagsRes.ok) {
        bestTag = pickHighestPrefixedTag(parseReleaseTagsHtml(await tagsRes.text(), repo), prefix);
      }
    }

    if (!bestTag) {
      throw new Error(`No release tag matching prefix "${prefix}" found for ${ownerRepo}`);
    }
    return getReleaseByTagFromWeb(repo, bestTag, {
      timeoutMs,
      fetchImpl,
      webBaseUrl: targetWebBase,
      assetBaseUrl
    });
  };

  const fromWeb = async () => {
    const activeMirror = base === 'https://github.com' ? loadMirrorConfig({ env }).mirror : '';
    if (activeMirror) {
      try {
        return await fromWebWithBase(`${activeMirror}/https://github.com`, 'https://github.com');
      } catch {
        // Fall through to direct github.com web lookup.
      }
    }
    return fromWebWithBase(base, base);
  };

  const fromApi = async () => {
    const data = await fetchJson(`${apiBase}/repos/${repo}/releases?per_page=50`, {
      timeoutMs,
      env,
      fetchImpl
    });
    const list = (Array.isArray(data) ? data : []).filter(
      item => item && !item.draft && !item.prerelease && item.tag_name
    );
    const bestTag = pickHighestPrefixedTag(
      list.map(item => item.tag_name),
      prefix
    );
    const best = bestTag ? list.find(item => item.tag_name === bestTag) : null;
    if (!best) {
      throw new Error(`No release tag matching prefix "${prefix}" found for ${ownerRepo}`);
    }
    return {
      tag: best.tag_name,
      name: best.name || best.tag_name,
      tarballUrl: best.tarball_url,
      zipballUrl: best.zipball_url,
      assets: (best.assets || []).map(asset => ({
        name: asset.name,
        url: asset.browser_download_url,
        size: asset.size
      })),
      source: 'api'
    };
  };

  const hasToken = Boolean(githubToken(env));
  if (hasToken) {
    try {
      return await fromApi();
    } catch (apiError) {
      try {
        return await fromWeb();
      } catch {
        throw apiError;
      }
    }
  }

  try {
    return await fromWeb();
  } catch (webError) {
    try {
      return await fromApi();
    } catch (apiError) {
      if (apiError && apiError.status === 403) throw webError;
      throw apiError;
    }
  }
}

async function getLatestReleaseFromApi(
  ownerRepo,
  { timeoutMs = 15000, env = process.env, fetchImpl = fetch, apiBaseUrl = 'https://api.github.com' } = {}
) {
  const apiBase = String(apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
  const data = await fetchJson(`${apiBase}/repos/${ownerRepo}/releases/latest`, {
    timeoutMs,
    env,
    fetchImpl
  });

  return {
    tag: data.tag_name,
    name: data.name || data.tag_name,
    tarballUrl: data.tarball_url,
    zipballUrl: data.zipball_url,
    assets: (data.assets || []).map(asset => ({
      name: asset.name,
      url: asset.browser_download_url,
      size: asset.size
    })),
    source: 'api'
  };
}

export async function getLatestRelease(
  ownerRepo,
  {
    timeoutMs = 15000,
    env = process.env,
    fetchImpl = fetch,
    apiBaseUrl = 'https://api.github.com',
    webBaseUrl = 'https://github.com'
  } = {}
) {
  const hasToken = Boolean(githubToken(env));
  const base = String(webBaseUrl || 'https://github.com').replace(/\/+$/, '');
  const activeMirror = base === 'https://github.com' ? loadMirrorConfig({ env }).mirror : '';

  const fromWebWithMirrorFallback = async () => {
    if (activeMirror) {
      try {
        return await getLatestReleaseFromWeb(ownerRepo, {
          timeoutMs,
          fetchImpl,
          webBaseUrl: `${activeMirror}/https://github.com`,
          assetBaseUrl: 'https://github.com'
        });
      } catch {
        // Fall back to direct GitHub web lookup if the mirror cannot resolve expanded_assets.
      }
    }
    return getLatestReleaseFromWeb(ownerRepo, { timeoutMs, fetchImpl, webBaseUrl: base });
  };

  if (hasToken) {
    try {
      return await getLatestReleaseFromApi(ownerRepo, { timeoutMs, env, fetchImpl, apiBaseUrl });
    } catch (apiError) {
      try {
        return await fromWebWithMirrorFallback();
      } catch {
        throw apiError;
      }
    }
  }

  try {
    return await fromWebWithMirrorFallback();
  } catch (webError) {
    try {
      return await getLatestReleaseFromApi(ownerRepo, { timeoutMs, env, fetchImpl, apiBaseUrl });
    } catch (apiError) {
      if (apiError && apiError.status === 403) throw webError;
      throw apiError;
    }
  }
}

function run(file, args, options = {}) {
  return execFileSync(file, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    ...options
  });
}

export async function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });

  if (process.platform === 'win32') {
    // Paths travel through environment variables so no shell quoting is involved.
    run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Expand-Archive -LiteralPath $env:AGY_AIO_ZIP -DestinationPath $env:AGY_AIO_DEST -Force'
      ],
      { env: { ...process.env, AGY_AIO_ZIP: zipPath, AGY_AIO_DEST: destDir } }
    );
    return;
  }

  const attempts = [
    () => run('unzip', ['-o', '-q', zipPath, '-d', destDir]),
    () => run('tar', ['-xf', zipPath, '-C', destDir]),
    () => run('python3', ['-m', 'zipfile', '-e', zipPath, destDir])
  ];

  let lastError = null;
  for (const attempt of attempts) {
    try {
      attempt();
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(`Failed to extract ${zipPath}: ${lastError ? lastError.message : 'no extractor available'}`);
}

export async function extractTarGz(tarPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  run('tar', ['-xzf', tarPath, '-C', destDir]);
}
