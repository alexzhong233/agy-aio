// Isolated tests for lib/modules/capsule.mjs. Temp pluginsDir, temp realUserHome,
// and synthetic plugin fixtures ensure no real user files or network are touched.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getCapsuleStatus,
  installCapsule,
  uninstallCapsule,
  updateCapsuleFromUpstream
} from '../lib/modules/capsule.mjs';

const EMPTY_INSTALLATIONS = {
  desktop: [],
  ide: [],
  cli: [],
  primaryDesktop: null,
  primaryIde: null,
  allTargets: []
};

function makeSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-capsule-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });

  return {
    root,
    home,
    pluginsDir: path.join(root, 'plugins'),
    settingsPath: path.join(home, '.gemini', 'config', 'agy-capsule', 'settings.json'),
    platformInfo: {
      os: process.platform,
      arch: process.arch,
      isRoot: false,
      realUserHome: home,
      dataDir: path.join(home, '.agy-aio')
    }
  };
}

function makeFixtureSource(baseDir, version = '1.5.2') {
  const srcDir = path.join(baseDir, `capsule-src-${version}`);
  fs.mkdirSync(path.join(srcDir, 'sidecars', 'agy_capsule'), { recursive: true });
  fs.writeFileSync(
    path.join(srcDir, 'plugin.json'),
    JSON.stringify({ name: 'agy-capsule', version }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(srcDir, 'sidecars', 'agy_capsule', 'server.mjs'),
    '// mock sidecar server\n',
    'utf8'
  );
  return srcDir;
}

function seedCapsuleCache(dataDir, tag = 'v1.5.2', version = '1.5.2') {
  const cachedDir = path.join(dataDir, 'cache', 'capsule', tag, 'extracted', 'agy-capsule');
  fs.mkdirSync(path.join(cachedDir, 'sidecars', 'agy_capsule'), { recursive: true });
  fs.writeFileSync(
    path.join(cachedDir, 'plugin.json'),
    JSON.stringify({ name: 'agy-capsule', version }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(cachedDir, 'sidecars', 'agy_capsule', 'server.mjs'),
    `// cached ${version}\n`,
    'utf8'
  );
  return cachedDir;
}

test('getCapsuleStatus reports not installed and cachedVersion when available', t => {
  const box = makeSandbox(t);

  const empty = getCapsuleStatus({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.equal(empty.installed, false);
  assert.equal(empty.cachedVersion, null);
  assert.equal(empty.installedVersion, null);
  assert.equal(empty.pluginDir, path.join(box.pluginsDir, 'agy-capsule'));
  assert.equal(empty.settingsExists, false);

  seedCapsuleCache(box.platformInfo.dataDir, 'v1.5.2', '1.5.2');
  const withCache = getCapsuleStatus({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.equal(withCache.cachedVersion, '1.5.2');
  assert.equal(withCache.cachedTag, 'v1.5.2');
});

test('installCapsule with dryRun writes nothing even without local cache', t => {
  const box = makeSandbox(t);
  const pluginDir = path.join(box.pluginsDir, 'agy-capsule');

  const result = installCapsule({
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    dryRun: true,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });

  assert.equal(result.dryRun, true);
  assert.equal(result.installed, false);
  assert.equal(fs.existsSync(pluginDir), false);
  assert.equal(fs.existsSync(box.pluginsDir), false);
});

test('installCapsule copies the plugin from sourceDir and clears the update marker', t => {
  const box = makeSandbox(t);
  const pluginDir = path.join(box.pluginsDir, 'agy-capsule');
  const srcDir = makeFixtureSource(box.root, '1.5.2');

  const result = installCapsule({
    sourceDir: srcDir,
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });

  assert.equal(result.installed, true);
  assert.ok(fs.existsSync(path.join(pluginDir, 'plugin.json')));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(srcDir, 'plugin.json'), 'utf8'))
  );
  assert.ok(fs.existsSync(path.join(pluginDir, 'sidecars', 'agy_capsule', 'server.mjs')));
  assert.equal(fs.existsSync(path.join(pluginDir, '.update-in-progress')), false);

  const status = getCapsuleStatus({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.equal(status.installed, true);
  assert.equal(status.installedVersion, '1.5.2');
});

test('installCapsule and uninstallCapsule refuse a symlinked plugin dir', t => {
  const box = makeSandbox(t);
  const srcDir = makeFixtureSource(box.root, '1.5.2');
  fs.mkdirSync(box.pluginsDir, { recursive: true });
  const target = path.join(box.root, 'real-target');
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(box.pluginsDir, 'agy-capsule'), 'dir');

  assert.throws(
    () =>
      installCapsule({
        sourceDir: srcDir,
        pluginsDir: box.pluginsDir,
        setupCdp: false,
        platformInfo: box.platformInfo,
        installations: EMPTY_INSTALLATIONS
      }),
    /symlink/i
  );

  assert.throws(
    () =>
      uninstallCapsule({
        pluginsDir: box.pluginsDir,
        platformInfo: box.platformInfo,
        installations: EMPTY_INSTALLATIONS
      }),
    /symlink/i
  );
});

test('uninstallCapsule removes the plugin but preserves user settings', t => {
  const box = makeSandbox(t);
  const pluginDir = path.join(box.pluginsDir, 'agy-capsule');
  const srcDir = makeFixtureSource(box.root, '1.5.2');

  installCapsule({
    sourceDir: srcDir,
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.ok(fs.existsSync(pluginDir));

  fs.mkdirSync(path.dirname(box.settingsPath), { recursive: true });
  const settings = '{"theme":"dark"}\n';
  fs.writeFileSync(box.settingsPath, settings);

  const result = uninstallCapsule({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });

  assert.equal(result.removed, true);
  assert.equal(result.settingsPreserved, true);
  assert.equal(fs.existsSync(pluginDir), false);
  assert.equal(fs.readFileSync(box.settingsPath, 'utf8'), settings);
});

test('installCapsule preserves a newer installed version unless allowDowngrade is true', t => {
  const box = makeSandbox(t);
  const pluginDir = path.join(box.pluginsDir, 'agy-capsule');
  const srcDir = makeFixtureSource(box.root, '1.5.2');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, 'plugin.json'),
    JSON.stringify({ name: 'agy-capsule', version: '9.9.9' }),
    'utf8'
  );

  const dry = installCapsule({
    sourceDir: srcDir,
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    dryRun: true,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.preservedNewer, true);
  assert.equal(dry.keptVersion, '9.9.9');
  assert.equal(dry.sourceVersion, '1.5.2');

  const kept = installCapsule({
    sourceDir: srcDir,
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.equal(kept.installed, true);
  assert.equal(kept.preservedNewer, true);
  assert.equal(kept.keptVersion, '9.9.9');
  assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).version, '9.9.9');

  const downgraded = installCapsule({
    sourceDir: srcDir,
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    allowDowngrade: true,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS
  });
  assert.equal(downgraded.installed, true);
  assert.equal(downgraded.preservedNewer, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).version, '1.5.2');
});

test('updateCapsuleFromUpstream skips download when already at or above release tag', async t => {
  const box = makeSandbox(t);
  const pluginDir = path.join(box.pluginsDir, 'agy-capsule');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, 'plugin.json'),
    JSON.stringify({ name: 'agy-capsule', version: '1.5.2' }),
    'utf8'
  );

  const result = await updateCapsuleFromUpstream({
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS,
    releaseFetcher: async () => ({
      tag: 'v1.5.2',
      tarballUrl: 'http://127.0.0.1:1/should-not-download.tar.gz',
      zipballUrl: 'http://127.0.0.1:1/should-not-download.zip',
      assets: []
    })
  });

  assert.equal(result.updated, false);
  assert.equal(result.alreadyLatest, true);
  assert.equal(result.installed, true);
  assert.equal(result.currentVersion, '1.5.2');
});

test('updateCapsuleFromUpstream falls back to latest local cache when offline', async t => {
  const box = makeSandbox(t);
  seedCapsuleCache(box.platformInfo.dataDir, 'v1.5.0', '1.5.0');
  seedCapsuleCache(box.platformInfo.dataDir, 'v1.5.3', '1.5.3');

  const result = await updateCapsuleFromUpstream({
    pluginsDir: box.pluginsDir,
    setupCdp: false,
    platformInfo: box.platformInfo,
    installations: EMPTY_INSTALLATIONS,
    releaseFetcher: async () => {
      throw new Error('network offline');
    }
  });

  assert.equal(result.updated, true);
  assert.equal(result.offline, true);
  assert.equal(result.cached, true);
  assert.equal(result.method, 'cache');
  assert.equal(result.version, '1.5.3');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(box.pluginsDir, 'agy-capsule', 'plugin.json'), 'utf8')).version,
    '1.5.3'
  );
});
