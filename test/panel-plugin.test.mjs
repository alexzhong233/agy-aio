// Offline unit tests for the agy-aio sidecar panel plugin and its sidecar
// attachment. Every writable path lives inside a fresh mkdtemp sandbox. The
// second sandbox installs a mock SidecarApp instead of starting a real HTTP
// server, so no port is bound and no real user directory is ever written.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getPanelPluginStatus,
  installPanelPlugin,
  uninstallPanelPlugin
} from '../lib/modules/panel-plugin.mjs';
import { attachToSidecarApp } from '../lib/ui-server/server.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'LOCALAPPDATA',
  'AGY_CAPSULE_PLUGINS_DIR',
  'AGY_AIO_PLUGINS_DIR',
  'AGY_AIO_APPLICATIONS_DIR'
];

// Sandbox for the pure plugin functions. platformInfo/env are passed
// explicitly, so process.env does not need to be touched.
function makePluginSandbox(t, osName = 'win32') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-panel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const dataDir = path.join(home, '.agy-aio');
  const pluginsRoot = path.join(home, '.gemini', 'config', 'plugins');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(pluginsRoot, { recursive: true });

  return {
    root,
    home,
    dataDir,
    pluginsRoot,
    env: {
      HOME: home,
      USERPROFILE: home,
      AGY_CAPSULE_PLUGINS_DIR: pluginsRoot,
      AGY_AIO_PLUGINS_DIR: pluginsRoot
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

// Sandbox for attachToSidecarApp: getPlatformInfo() derives dataDir from
// os.homedir(), so the process HOME / USERPROFILE are redirected for the test
// and restored in t.after().
function makeEnvSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-panel-sidecar-'));
  const home = path.join(root, 'home');
  const pluginsRoot = path.join(root, 'plugins');
  const localAppData = path.join(root, 'localappdata');
  const appsDir = path.join(root, 'Applications');
  for (const dir of [home, pluginsRoot, localAppData, appsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: localAppData,
    AGY_CAPSULE_PLUGINS_DIR: pluginsRoot,
    AGY_AIO_PLUGINS_DIR: pluginsRoot,
    AGY_AIO_APPLICATIONS_DIR: appsDir
  };
  delete env.SUDO_USER;
  delete env.SUDO_UID;
  delete env.SUDO_GID;

  const saved = new Map();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
    process.env[key] = env[key];
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, home, pluginsRoot, env };
}

class MockSidecarApp {
  constructor() {
    this.pages = new Map();
    this.apis = new Map();
  }

  page(routePath, handler) {
    this.pages.set(routePath, handler);
  }

  api(routePath, handler, method) {
    this.apis.set(`${method} ${routePath}`, handler);
  }

  apiHandler(method, routePath) {
    return this.apis.get(`${method} ${routePath}`);
  }
}

test('panel plugin: status, dry-run install, real install and uninstall in a sandbox', async t => {
  const box = makePluginSandbox(t, 'win32');
  const opts = {
    pluginsDir: box.pluginsRoot,
    platformInfo: box.platformInfo,
    env: box.env
  };
  const pluginDir = path.join(box.pluginsRoot, 'agy-aio');

  const before = getPanelPluginStatus(opts);
  assert.equal(before.supported, true);
  assert.equal(before.installed, false);
  assert.equal(before.hasSidecar, false);
  assert.equal(before.hasSkill, false);

  const dry = await installPanelPlugin({ ...opts, dryRun: true });
  assert.equal(dry.installed, false);
  assert.equal(dry.dryRun, true);
  assert.ok(dry.files.length > 0);
  assert.equal(fs.existsSync(pluginDir), false);

  const installed = await installPanelPlugin({ ...opts, dryRun: false });
  assert.equal(installed.installed, true);
  assert.equal(installed.dryRun, false);
  assert.ok(installed.version);
  assert.equal(fs.existsSync(pluginDir), true);

  const after = getPanelPluginStatus(opts);
  assert.equal(after.installed, true);
  assert.equal(after.hasSidecar, true);
  assert.equal(after.hasSkill, true);
  assert.equal(after.version, installed.version);
  assert.equal(after.updateAvailable, false);

  const removed = uninstallPanelPlugin({ ...opts, dryRun: false });
  assert.equal(removed.removed, true);
  assert.equal(removed.alreadyAbsent, false);
  assert.equal(fs.existsSync(pluginDir), false);

  const again = uninstallPanelPlugin({ ...opts, dryRun: false });
  assert.equal(again.removed, false);
  assert.equal(again.alreadyAbsent, true);
});

test('panel plugin install produces complete, self-contained, path-free artifacts', async t => {
  const box = makePluginSandbox(t, 'darwin');
  const opts = {
    pluginsDir: box.pluginsRoot,
    platformInfo: box.platformInfo,
    env: box.env
  };
  await installPanelPlugin(opts);

  const pluginDir = path.join(box.pluginsRoot, 'agy-aio');
  const read = rel => fs.readFileSync(path.join(pluginDir, rel), 'utf8');
  const readJson = rel => JSON.parse(read(rel));

  const pluginJson = readJson('plugin.json');
  assert.equal(pluginJson.name, 'agy-aio');
  assert.ok(pluginJson.version);

  const sidecarJson = readJson('sidecars/panel/sidecar.json');
  assert.equal(sidecarJson.has_web_ui, true);
  assert.equal(sidecarJson.ui_config.views[0].entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');

  assert.ok(read('sidecars/panel/server.mjs').includes('attachToSidecarApp'));
  assert.ok(read('skills/agy-aio/SKILL.md').includes('agy-aio'));

  const meta = readJson('install-meta.json');
  assert.equal(meta.name, 'agy-aio');
  assert.equal(meta.runtime, 'runtime');

  const runtimeFiles = [
    'runtime/package.json',
    'runtime/bin/agy-aio.mjs',
    'runtime/lib/ui-server/server.mjs',
    'runtime/lib/ui-server/index.html'
  ];
  for (const rel of runtimeFiles) {
    assert.equal(fs.existsSync(path.join(pluginDir, rel)), true, `missing ${rel}`);
  }

  const textFiles = [
    'plugin.json',
    'sidecars/panel/sidecar.json',
    'sidecars/panel/server.mjs',
    'skills/agy-aio/SKILL.md',
    'install-meta.json',
    ...runtimeFiles
  ];
  const leaks = [box.root, box.home, PROJECT_ROOT];
  for (const rel of textFiles) {
    const content = read(rel);
    for (const leak of leaks) {
      assert.equal(content.includes(leak), false, `${rel} leaks local absolute path ${leak}`);
    }
  }
});

test('attachToSidecarApp mounts pages and APIs on a mock SidecarApp', async t => {
  const box = makeEnvSandbox(t);
  const app = new MockSidecarApp();
  const controller = attachToSidecarApp(app, {
    env: box.env,
    pluginsDir: box.pluginsRoot,
    csrfToken: 'a'.repeat(64)
  });

  assert.equal(controller.sidecarMode, true);

  const pageHandler = app.pages.get('/');
  assert.equal(typeof pageHandler, 'function');
  const pageResult = pageHandler();
  assert.equal(typeof pageResult, 'string');
  assert.ok(pageResult.includes('/preload.js'), 'page HTML must hook /preload.js');

  const statusHandler = app.apiHandler('GET', '/api/status');
  assert.equal(typeof statusHandler, 'function');
  const statusResult = await statusHandler({});
  assert.equal(statusResult.status, 200);
  const status = JSON.parse(statusResult.body);
  assert.equal(status.sidecarMode, true);
  assert.ok(status.panelPlugin && typeof status.panelPlugin === 'object');

  const mirrorHandler = app.apiHandler('POST', '/api/mirror');
  assert.equal(typeof mirrorHandler, 'function');
  const mirrorResult = await mirrorHandler({ mirror: 'not-a-url' });
  assert.equal(mirrorResult.status, 400);

  const shutdownHandler = app.apiHandler('POST', '/api/shutdown');
  assert.equal(typeof shutdownHandler, 'function');
  const shutdownResult = await shutdownHandler({});
  assert.equal(shutdownResult.status, 400);
});
