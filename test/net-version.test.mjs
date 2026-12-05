// Offline unit tests for lib/version.mjs and GitHub release web-fallback in lib/net.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { normalizeVersionTag, compareVersions } from '../lib/version.mjs';
import {
  getLatestRelease,
  getLatestReleaseFromWeb,
  getLatestReleaseByPrefix,
  parseExpandedAssetsHtml,
  parseReleaseTagsHtml,
  normalizeMirrorUrl,
  applyGithubMirror,
  saveMirrorConfig,
  loadMirrorConfig
} from '../lib/net.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise(resolve => {
    if (!server.listening) {
      resolve();
      return;
    }
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

test('normalizeVersionTag trims whitespace and strips leading v', () => {
  assert.equal(normalizeVersionTag(' v1.5.2 '), '1.5.2');
  assert.equal(normalizeVersionTag('V2.35.0'), '2.35.0');
  assert.equal(normalizeVersionTag('2.34.0.1'), '2.34.0.1');
  assert.equal(normalizeVersionTag(null), '');
});

test('compareVersions compares 3-part, 4-part, multi-digit and prerelease versions', () => {
  assert.equal(compareVersions('v1.5.2', '1.5.1'), 1);
  assert.equal(compareVersions('1.5.2', 'v1.5.2'), 0);
  assert.equal(compareVersions('v2.6.6', 'v2.10.0'), -1);
  assert.equal(compareVersions('2.34.0.1', '2.34.0'), 1);
  assert.equal(compareVersions('2.35.0', '2.34.0.1'), 1);
  assert.equal(compareVersions('1.5.2', '1.5.2-beta.1'), 1);
  assert.equal(compareVersions('1.5.2-alpha.2', '1.5.2-alpha.10'), -1);
  assert.equal(compareVersions('1.5.2-1', '1.5.2-alpha'), -1);
  assert.equal(compareVersions('1.5.2+build1', '1.5.2+build2'), 0);
  assert.equal(compareVersions('invalid', '1.0.0'), null);
  assert.equal(compareVersions('', '1.0.0'), null);
});

test('parseExpandedAssetsHtml extracts and deduplicates release download links', () => {
  const html = `
    <ul>
      <li><a href="/owner/repo/releases/download/v2.35.0/app.asar.ready">app.asar.ready</a></li>
      <li><a href='/owner/repo/releases/download/v2.35.0/SHA256SUMS.txt'>SHA256SUMS.txt</a></li>
      <li><a href="/owner/repo/releases/download/v2.35.0/app.asar.ready?download=1">dup</a></li>
      <li><a href="/other/repo/releases/download/v1.0.0/ignored.zip">ignored</a></li>
      <li><a href="/owner/repo/releases/download/v2.35.0/my%20file.zip">decoded</a></li>
    </ul>
  `;

  const assets = parseExpandedAssetsHtml(html, 'owner/repo', 'https://github.com');
  assert.deepEqual(assets, [
    {
      name: 'app.asar.ready',
      url: 'https://github.com/owner/repo/releases/download/v2.35.0/app.asar.ready',
      size: null
    },
    {
      name: 'SHA256SUMS.txt',
      url: 'https://github.com/owner/repo/releases/download/v2.35.0/SHA256SUMS.txt',
      size: null
    },
    {
      name: 'my file.zip',
      url: 'https://github.com/owner/repo/releases/download/v2.35.0/my%20file.zip',
      size: null
    }
  ]);
});

test('getLatestRelease prefers web without token and skips API requests', async t => {
  let apiCalls = 0;

  const server = http.createServer((req, res) => {
    if (req.url === '/owner/repo/releases/latest') {
      res.writeHead(302, { Location: '/owner/repo/releases/tag/v2.35.0' });
      res.end();
      return;
    }
    if (req.url === '/owner/repo/releases/expanded_assets/v2.35.0') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <a href="/owner/repo/releases/download/v2.35.0/app.asar.ready">app.asar.ready</a>
        <a href="/owner/repo/releases/download/v2.35.0/SHA256SUMS.txt">SHA256SUMS.txt</a>
      `);
      return;
    }
    if (req.url.startsWith('/repos/')) {
      apiCalls += 1;
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const port = await listen(server);
  t.after(() => closeServer(server));
  const base = `http://127.0.0.1:${port}`;

  const release = await getLatestRelease('owner/repo', {
    env: {},
    apiBaseUrl: base,
    webBaseUrl: base
  });

  assert.equal(apiCalls, 0);
  assert.equal(release.source, 'web');
  assert.equal(release.tag, 'v2.35.0');
  assert.equal(release.tarballUrl, `${base}/owner/repo/archive/refs/tags/v2.35.0.tar.gz`);
  assert.equal(release.zipballUrl, `${base}/owner/repo/archive/refs/tags/v2.35.0.zip`);
  assert.equal(release.assets.length, 2);
  assert.equal(release.assets[0].name, 'app.asar.ready');
  assert.equal(release.assets[1].name, 'SHA256SUMS.txt');
});

test('getLatestRelease falls back to web when tokened API returns 403 rate limit', async t => {
  let apiCalls = 0;

  const server = http.createServer((req, res) => {
    if (req.url === '/repos/owner/repo/releases/latest') {
      apiCalls += 1;
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
      return;
    }
    if (req.url === '/owner/repo/releases/latest') {
      res.writeHead(302, { Location: 'https://github.com/owner/repo/releases/tag/v1.5.2' });
      res.end();
      return;
    }
    if (req.url === '/owner/repo/releases/expanded_assets/v1.5.2') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const port = await listen(server);
  t.after(() => closeServer(server));
  const base = `http://127.0.0.1:${port}`;

  const release = await getLatestRelease('owner/repo', {
    env: { GITHUB_TOKEN: 'dummy-token' },
    apiBaseUrl: base,
    webBaseUrl: base
  });

  assert.equal(apiCalls, 1);
  assert.equal(release.source, 'web');
  assert.equal(release.tag, 'v1.5.2');
  assert.deepEqual(release.assets, []);
});

test('getLatestRelease falls back to API when web lookup fails', async t => {
  let webCalls = 0;
  let apiCalls = 0;

  const server = http.createServer((req, res) => {
    if (req.url === '/owner/repo/releases/latest') {
      webCalls += 1;
      res.writeHead(500);
      res.end('server error');
      return;
    }
    if (req.url === '/repos/owner/repo/releases/latest') {
      apiCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v2.6.6',
          name: 'Release 2.6.6',
          tarball_url: 'https://example.invalid/tar',
          zipball_url: 'https://example.invalid/zip',
          assets: [
            {
              name: 'SHA256SUMS.txt',
              browser_download_url: 'https://example.invalid/SHA256SUMS.txt',
              size: 128
            }
          ]
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const port = await listen(server);
  t.after(() => closeServer(server));
  const base = `http://127.0.0.1:${port}`;

  const release = await getLatestRelease('owner/repo', {
    env: {},
    apiBaseUrl: base,
    webBaseUrl: base
  });

  assert.equal(webCalls, 1);
  assert.equal(apiCalls, 1);
  assert.equal(release.source, 'api');
  assert.equal(release.tag, 'v2.6.6');
  assert.equal(release.assets[0].name, 'SHA256SUMS.txt');

  await assert.rejects(
    getLatestReleaseFromWeb('owner/repo', { webBaseUrl: base }),
    /HTTP 500/
  );
});

test('parseReleaseTagsHtml and getLatestReleaseByPrefix select highest matching tag and ignore test tags', async t => {
  const html = `
    <a href="/wynneceles/ai-boot-animations/releases/tag/test-perf-1">test-perf-1</a>
    <a href="/wynneceles/ai-boot-animations/releases/tag/v1.2.5">v1.2.5</a>
    <a href="/wynneceles/ai-boot-animations/releases/tag/v1.2.6">v1.2.6</a>
    <a href="/wynneceles/ai-boot-animations/releases/tag/gpt-v1.2.4">gpt-v1.2.4</a>
    <a href="/wynneceles/ai-boot-animations/releases/tag/gpt-v1.2.5">gpt-v1.2.5</a>
    <a href="/wynneceles/ai-boot-animations/releases/tag/gemini-v1.0.2">gemini-v1.0.2</a>
    <a href="/wynneceles/ai-boot-animations/releases/tag/gemini-v1.1.0">gemini-v1.1.0</a>
  `;

  const parsedTags = parseReleaseTagsHtml(html, 'wynneceles/ai-boot-animations');
  assert.ok(parsedTags.includes('gemini-v1.1.0'));
  assert.ok(parsedTags.includes('v1.2.6'));
  assert.ok(parsedTags.includes('gpt-v1.2.5'));

  const server = http.createServer((req, res) => {
    if (req.url === '/wynneceles/ai-boot-animations/releases') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.url === '/wynneceles/ai-boot-animations/releases/expanded_assets/gemini-v1.1.0') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<a href="/wynneceles/ai-boot-animations/releases/download/gemini-v1.1.0/AntigravityBootAnimation.zip">mac</a>'
      );
      return;
    }
    if (req.url === '/wynneceles/ai-boot-animations/releases/expanded_assets/v1.2.6') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<a href="/wynneceles/ai-boot-animations/releases/download/v1.2.6/ClaudeBootAnimation.zip">mac</a>'
      );
      return;
    }
    if (req.url === '/wynneceles/ai-boot-animations/releases/expanded_assets/gpt-v1.2.5') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<a href="/wynneceles/ai-boot-animations/releases/download/gpt-v1.2.5/GPTBootAnimation.zip">mac</a>'
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const port = await listen(server);
  t.after(() => closeServer(server));
  const base = `http://127.0.0.1:${port}`;

  const gemini = await getLatestReleaseByPrefix('wynneceles/ai-boot-animations', 'gemini-v', {
    env: {},
    apiBaseUrl: base,
    webBaseUrl: base
  });
  const claude = await getLatestReleaseByPrefix('wynneceles/ai-boot-animations', 'v', {
    env: {},
    apiBaseUrl: base,
    webBaseUrl: base
  });
  const gpt = await getLatestReleaseByPrefix('wynneceles/ai-boot-animations', 'gpt-v', {
    env: {},
    apiBaseUrl: base,
    webBaseUrl: base
  });

  assert.equal(gemini.tag, 'gemini-v1.1.0');
  assert.equal(gemini.assets[0].name, 'AntigravityBootAnimation.zip');
  assert.equal(claude.tag, 'v1.2.6');
  assert.equal(claude.assets[0].name, 'ClaudeBootAnimation.zip');
  assert.equal(gpt.tag, 'gpt-v1.2.5');
  assert.equal(gpt.assets[0].name, 'GPTBootAnimation.zip');
});

test('normalizeMirrorUrl, applyGithubMirror and persistent mirror config work across platforms', t => {
  assert.equal(normalizeMirrorUrl(''), '');
  assert.equal(normalizeMirrorUrl('direct'), '');
  assert.equal(normalizeMirrorUrl('ghfast'), 'https://ghfast.top');
  assert.equal(normalizeMirrorUrl('https://mirror.example/'), 'https://mirror.example');
  assert.throws(() => normalizeMirrorUrl('ftp://mirror.example'), /http/);
  assert.throws(() => normalizeMirrorUrl('not a url'), /镜像地址/);

  assert.equal(
    applyGithubMirror('https://github.com/Wlaeg/antigravity-pet/releases/download/v4.7.0/a.zip', 'ghfast'),
    'https://ghfast.top/https://github.com/Wlaeg/antigravity-pet/releases/download/v4.7.0/a.zip'
  );
  assert.equal(
    applyGithubMirror('https://raw.githubusercontent.com/PeonPing/og-packs/main/peasant/openpeon.json', 'https://gh-proxy.com/'),
    'https://gh-proxy.com/https://raw.githubusercontent.com/PeonPing/og-packs/main/peasant/openpeon.json'
  );
  assert.equal(
    applyGithubMirror('https://api.github.com/repos/owner/repo', 'ghfast'),
    'https://api.github.com/repos/owner/repo'
  );

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-mirror-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, USERPROFILE: root };

  saveMirrorConfig('https://ghfast.top/', { env });
  const loaded = loadMirrorConfig({ env });
  assert.equal(loaded.mirror, 'https://ghfast.top');
  assert.equal(loaded.presetId, 'ghfast');

  const overridden = loadMirrorConfig({ env: { ...env, AGY_AIO_GITHUB_MIRROR: 'gh-proxy' } });
  assert.equal(overridden.mirror, 'https://gh-proxy.com');
  assert.equal(overridden.presetId, 'gh-proxy');
});
