// Offline unit tests for lib/modules/pet.mjs. All paths live inside fresh
// mkdtemp sandboxes and never touch real user directories or download from the network.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  getPetPaths,
  getPetStatus,
  installPet,
  launchPet,
  uninstallPet
} from '../lib/modules/pet.mjs';

function makeSandbox(t, osName = process.platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-pet-'));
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

function createFakeZip(sourceDir, zipPath) {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Compress-Archive -Path (Join-Path $env:AGY_SRC "*") -DestinationPath $env:AGY_ZIP -Force'
      ],
      {
        env: { ...process.env, AGY_SRC: sourceDir, AGY_ZIP: zipPath },
        stdio: 'ignore',
        windowsHide: true
      }
    );
    return true;
  }
  try {
    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: sourceDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('getPetStatus reports unsupported on linux and detects installed version', t => {
  const linuxBox = makeSandbox(t, 'linux');
  const linuxStatus = getPetStatus({
    pluginsDir: linuxBox.pluginsDir,
    platformInfo: linuxBox.platformInfo,
    env: linuxBox.env,
    skipProcessCheck: true
  });
  assert.equal(linuxStatus.supported, false);
  assert.equal(linuxStatus.installed, false);

  const box = makeSandbox(t, 'win32');
  const paths = getPetPaths({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(paths.supported, true);
  assert.equal(paths.shortcutHint, 'Win + Alt + P');

  fs.mkdirSync(path.join(paths.pluginDir, 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(paths.pluginDir, 'plugin.json'),
    JSON.stringify({ name: 'antigravity-pet', version: '4.7.0' }),
    'utf8'
  );
  fs.writeFileSync(path.join(paths.pluginDir, 'app', 'AntigravityPet.exe'), 'fake', 'utf8');

  const status = getPetStatus({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    env: box.env,
    skipProcessCheck: true
  });
  assert.equal(status.installed, true);
  assert.equal(status.version, '4.7.0');
  assert.equal(status.binaryReady, true);
});

test('installPet dryRun, cached offline install and uninstall preserve user data', async t => {
  const box = makeSandbox(t, process.platform === 'darwin' ? 'darwin' : 'win32');
  const cacheTag = 'v4.7.0';
  const cacheDir = path.join(box.dataDir, 'cache', 'pet', cacheTag);
  const staging = path.join(box.root, 'fake-release');
  fs.mkdirSync(path.join(staging, 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(staging, 'plugin.json'),
    JSON.stringify({ name: 'antigravity-pet', version: '4.7.0' }),
    'utf8'
  );
  if (box.platformInfo.os === 'darwin') {
    fs.mkdirSync(path.join(staging, 'app', 'AntigravityPet.app', 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(
      path.join(staging, 'app', 'AntigravityPet.app', 'Contents', 'MacOS', 'AntigravityPet'),
      'fake-bin',
      'utf8'
    );
  } else {
    fs.writeFileSync(path.join(staging, 'app', 'AntigravityPet.exe'), 'fake-exe', 'utf8');
  }

  const zipPath = path.join(cacheDir, 'antigravity-pet-v4.7.0.zip');
  const zipped = createFakeZip(staging, zipPath);

  const dry = await installPet({
    pluginsDir: box.pluginsDir,
    dryRun: true,
    launch: false,
    platformInfo: box.platformInfo,
    env: box.env,
    releaseFetcher: async () => ({
      tag: cacheTag,
      assets: [{ name: 'antigravity-pet-v4.7.0.zip' }]
    })
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.installed, false);
  assert.equal(fs.existsSync(path.join(box.pluginsDir, 'antigravity-pet')), false);

  if (zipped) {
    const installed = await installPet({
      pluginsDir: box.pluginsDir,
      dryRun: false,
      launch: false,
      platformInfo: box.platformInfo,
      env: box.env,
      releaseFetcher: async () => {
        throw new Error('offline');
      }
    });
    assert.equal(installed.installed, true);
    assert.equal(installed.offline, true);
    assert.equal(installed.version, '4.7.0');
    assert.equal(installed.binaryReady, true);

    const dryLaunch = launchPet({
      pluginsDir: box.pluginsDir,
      dryRun: true,
      platformInfo: box.platformInfo,
      env: box.env
    });
    assert.equal(dryLaunch.dryRun, true);
    assert.equal(dryLaunch.binaryReady, true);
  }

  const userData = path.join(box.home, '.antigravity-pet');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'state.json'), '{"tasks":42}', 'utf8');

  const removed = uninstallPet({
    pluginsDir: box.pluginsDir,
    dryRun: false,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(fs.existsSync(path.join(box.pluginsDir, 'antigravity-pet')), false);
  assert.equal(fs.existsSync(path.join(userData, 'state.json')), true);
  assert.equal(removed.userDataPreserved, true);
});
