// Offline unit tests for lib/modules/fast.mjs and lib/modules/powertools.mjs.
// All paths live inside fresh mkdtemp sandboxes: no network, no external zip
// tools and no writes to real user directories.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

import {
  getFastPaths,
  getFastStatus,
  installFast,
  uninstallFast
} from '../lib/modules/fast.mjs';
import {
  getPowertoolsPaths,
  getPowertoolsStatus,
  installPowertools,
  uninstallPowertools
} from '../lib/modules/powertools.mjs';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Minimal valid ZIP writer supporting Store (0) and Deflate (8) entries.
function writeZip(zipPath, entries) {
  const localParts = [];
  const centralParts = [];
  const dosTime = 0; // 00:00:00
  const dosDate = ((2020 - 1980) << 9) | (1 << 5) | 1; // 2020-01-01
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(String(entry.data ?? ''), 'utf8');
    const method = entry.method === 'store' ? 0 : 8;
    const packed = method === 0 ? data : deflateRawSync(data);
    const checksum = crc32(data);
    const isDir = entry.name.endsWith('/');
    const flags = 0x0800; // UTF-8 names

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(isDir ? 0x10 : 0x20, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + packed.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  fs.writeFileSync(zipPath, Buffer.concat([...localParts, ...centralParts, eocd]));
  return zipPath;
}

function makeSandbox(t, osName = process.platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-fast-powertools-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const dataDir = path.join(home, '.agy-aio');
  const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });

  return {
    root,
    home,
    dataDir,
    pluginsDir,
    env: {
      HOME: home,
      USERPROFILE: home,
      AGY_CAPSULE_PLUGINS_DIR: pluginsDir
    },
    platformInfo: {
      os: osName,
      arch: 'x64',
      isRoot: false,
      realUserHome: home,
      dataDir
    }
  };
}

function makeFastCache(box, tag = 'v1.2.3') {
  const cacheDir = path.join(box.dataDir, 'cache', 'fast', tag);
  const prefix = `agy-fast-${tag.replace(/^v/, '')}`;
  writeZip(path.join(cacheDir, 'source.zip'), [
    {
      name: `${prefix}/plugin.json`,
      method: 'store',
      data: JSON.stringify({ name: 'agy-fast', version: tag.replace(/^v/, '') })
    },
    { name: `${prefix}/mcp_config.json`, method: 'deflate', data: '{"mcpServers":{}}\n' },
    { name: `${prefix}/hooks.json`, method: 'store', data: '{"hooks":{}}\n' },
    { name: `${prefix}/dist/mcp-server.mjs`, method: 'store', data: 'export default {};\n' },
    { name: `${prefix}/dist/session-start.mjs`, method: 'deflate', data: 'export default {};\n' }
  ]);
  return cacheDir;
}

function makePowertoolsCache(box, tag = 'v2.0.0') {
  const cacheDir = path.join(box.dataDir, 'cache', 'powertools', tag);
  const prefix = `agy-powertools-${tag.replace(/^v/, '')}`;
  const assetName = `${prefix}.zip`;
  writeZip(path.join(cacheDir, assetName), [
    {
      name: `${prefix}/plugin.json`,
      method: 'deflate',
      data: JSON.stringify({ name: 'agy-powertools', version: tag.replace(/^v/, '') })
    },
    { name: `${prefix}/README.md`, method: 'store', data: '# agy-powertools\n' },
    { name: `${prefix}/scripts/install.mjs`, method: 'store', data: '// not executed in tests\n' },
    { name: `${prefix}/scripts/uninstall.mjs`, method: 'store', data: '// not executed in tests\n' }
  ]);
  return { cacheDir, assetName };
}

function makeSymlink(target, linkPath, type) {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    if (error && ['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return false;
    throw error;
  }
}

test('fast: initial status, dryRun, cached install and uninstall', async t => {
  const box = makeSandbox(t);
  const opts = { pluginsDir: box.pluginsDir, platformInfo: box.platformInfo, env: box.env };
  const paths = getFastPaths(opts);

  const initial = getFastStatus(opts);
  assert.equal(initial.supported, true);
  assert.equal(initial.installed, false);
  assert.equal(initial.pluginJson, false);
  assert.equal(initial.mcpConfig, false);
  assert.equal(initial.hooks, false);
  assert.equal(initial.mcpServer, false);
  assert.equal(initial.sessionStart, false);
  assert.equal(initial.version, null);
  assert.equal(initial.cachedTag, null);
  assert.equal(initial.enabledInConfig, false);
  assert.equal(fs.existsSync(paths.pluginDir), false);
  assert.equal(fs.existsSync(paths.configPath), false);

  const release = { tag: 'v1.2.3' };
  const dry = await installFast({ ...opts, dryRun: true, releaseFetcher: async () => release });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.installed, false);
  assert.equal(dry.tag, 'v1.2.3');
  assert.equal(fs.existsSync(paths.pluginDir), false);
  assert.equal(fs.existsSync(paths.configPath), false);

  makeFastCache(box, 'v1.2.3');
  assert.equal(getFastStatus(opts).cachedTag, 'v1.2.3');

  const installed = await installFast({ ...opts, releaseFetcher: async () => release });
  assert.equal(installed.installed, true);
  assert.equal(installed.version, '1.2.3');
  assert.equal(fs.existsSync(paths.pluginJsonPath), true);
  assert.equal(fs.existsSync(paths.mcpConfigPath), true);
  assert.equal(fs.existsSync(paths.hooksPath), true);
  assert.equal(fs.existsSync(paths.mcpServerPath), true);
  assert.equal(fs.existsSync(paths.sessionStartPath), true);
  const config = JSON.parse(fs.readFileSync(paths.configPath, 'utf8'));
  assert.equal(config.plugins['agy-fast'].enabled, true);

  const afterInstall = getFastStatus(opts);
  assert.equal(afterInstall.installed, true);
  assert.equal(afterInstall.version, '1.2.3');
  assert.equal(afterInstall.enabledInConfig, true);

  const dryRemove = uninstallFast({ ...opts, dryRun: true });
  assert.equal(dryRemove.dryRun, true);
  assert.equal(dryRemove.removed, false);
  assert.equal(fs.existsSync(paths.pluginDir), true);

  const removed = uninstallFast({ ...opts });
  assert.equal(removed.removed, true);
  assert.equal(removed.configUpdated, true);
  assert.equal(fs.existsSync(paths.pluginDir), false);
  const cleaned = JSON.parse(fs.readFileSync(paths.configPath, 'utf8'));
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned.plugins, 'agy-fast'), false);
  assert.equal(getFastStatus(opts).enabledInConfig, false);
});

test('fast: rejects a symlinked plugin destination', async t => {
  const box = makeSandbox(t);
  const opts = { pluginsDir: box.pluginsDir, platformInfo: box.platformInfo, env: box.env };
  const paths = getFastPaths(opts);
  const outside = path.join(box.root, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  if (!makeSymlink(outside, paths.pluginDir, 'dir')) return;

  await assert.rejects(
    installFast({ ...opts, dryRun: true, releaseFetcher: async () => ({ tag: 'v1.2.3' }) }),
    /symlink/i
  );
  assert.throws(() => uninstallFast({ ...opts }), /symlink/i);
});

test('powertools: status with settings summary, dryRun, cached install and uninstall', async t => {
  const box = makeSandbox(t);
  const opts = {
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    env: box.env,
    nodeVersion: '22.13.0'
  };
  const paths = getPowertoolsPaths(opts);
  const summaryKeys = ['enabled', 'language', 'efficientIO', 'stageUpdates', 'compact', 'proxyEnabled'];

  const empty = getPowertoolsStatus(opts);
  assert.equal(empty.supported, true);
  assert.equal(empty.installed, false);
  assert.equal(empty.settingsExists, false);
  for (const key of summaryKeys) assert.equal(empty.settings[key], null);
  assert.equal(fs.existsSync(paths.pluginDir), false);
  assert.equal(fs.existsSync(paths.configPath), false);

  fs.mkdirSync(path.dirname(paths.settingsPath), { recursive: true });
  fs.writeFileSync(
    paths.settingsPath,
    JSON.stringify({
      enabled: true,
      language: 'zh-CN',
      efficientIO: true,
      stageUpdates: false,
      compact: true,
      proxyEnabled: false,
      ignored: { nested: true }
    }),
    'utf8'
  );

  const initial = getPowertoolsStatus(opts);
  assert.equal(initial.installed, false);
  assert.equal(initial.settingsExists, true);
  assert.deepEqual(initial.settings, {
    enabled: true,
    language: 'zh-CN',
    efficientIO: true,
    stageUpdates: false,
    compact: true,
    proxyEnabled: false
  });
  assert.equal(initial.nodeOk, true);
  assert.equal(initial.isDefaultPluginsRoot, true);

  const { assetName } = makePowertoolsCache(box, 'v2.0.0');
  const release = { tag: 'v2.0.0', assets: [{ name: assetName }] };
  const installerOpts = {
    ...opts,
    skipUpstreamInstaller: true,
    releaseFetcher: async () => release
  };

  const dry = await installPowertools({ ...installerOpts, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.installed, false);
  assert.equal(dry.method, 'direct-copy');
  assert.equal(dry.skipUpstreamInstaller, true);
  assert.equal(fs.existsSync(paths.pluginDir), false);
  assert.equal(fs.existsSync(paths.configPath), false);
  assert.equal(fs.existsSync(paths.settingsPath), true);

  const installed = await installPowertools(installerOpts);
  assert.equal(installed.installed, true);
  assert.equal(installed.installMethod, 'direct-copy');
  assert.equal(installed.version, '2.0.0');
  assert.equal(fs.existsSync(path.join(paths.pluginDir, 'plugin.json')), true);
  const config = JSON.parse(fs.readFileSync(paths.configPath, 'utf8'));
  assert.equal(config.plugins['agy-powertools'].enabled, true);
  const afterInstall = getPowertoolsStatus(opts);
  assert.equal(afterInstall.installed, true);
  assert.equal(afterInstall.version, '2.0.0');
  assert.equal(afterInstall.settingsExists, true);

  const removed = uninstallPowertools({ ...opts, skipUpstreamInstaller: true, keepSettings: true });
  assert.equal(removed.removed, true);
  assert.equal(removed.method, 'direct-remove');
  assert.equal(removed.settingsPreserved, true);
  assert.equal(fs.existsSync(paths.pluginDir), false);
  assert.equal(fs.existsSync(paths.settingsPath), true);
  assert.equal(getPowertoolsStatus(opts).settingsExists, true);

  const removedSettings = uninstallPowertools({
    ...opts,
    skipUpstreamInstaller: true,
    keepSettings: false
  });
  assert.equal(removedSettings.settingsPreserved, false);
  assert.equal(fs.existsSync(paths.settingsPath), false);
});

test('powertools: rejects symlinked destination and config', async t => {
  const box = makeSandbox(t);
  const opts = {
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    env: box.env,
    nodeVersion: '22.13.0'
  };
  const paths = getPowertoolsPaths(opts);
  const outside = path.join(box.root, 'outside');
  fs.mkdirSync(outside, { recursive: true });

  if (makeSymlink(outside, paths.pluginDir, 'dir')) {
    await assert.rejects(
      installPowertools({
        ...opts,
        dryRun: true,
        skipUpstreamInstaller: true,
        releaseFetcher: async () => ({ tag: 'v2.0.0', assets: [{ name: 'agy-powertools-2.0.0.zip' }] })
      }),
      /symlink/i
    );
    assert.throws(
      () => uninstallPowertools({ ...opts, skipUpstreamInstaller: true }),
      /symlink/i
    );
  }

  const configBox = makeSandbox(t);
  const configOpts = {
    pluginsDir: configBox.pluginsDir,
    platformInfo: configBox.platformInfo,
    env: configBox.env,
    nodeVersion: '22.13.0'
  };
  const configPaths = getPowertoolsPaths(configOpts);
  const realConfig = path.join(configBox.root, 'real-config.json');
  fs.writeFileSync(realConfig, '{}', 'utf8');
  if (makeSymlink(realConfig, configPaths.configPath, 'file')) {
    await assert.rejects(
      installPowertools({
        ...configOpts,
        dryRun: true,
        skipUpstreamInstaller: true,
        releaseFetcher: async () => ({ tag: 'v2.0.0' })
      }),
      /symlink/i
    );
  }
});
