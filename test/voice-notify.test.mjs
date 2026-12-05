// Offline unit tests for lib/modules/voice-notify.mjs. All paths live inside
// fresh mkdtemp sandboxes and never play real audio or touch real user directories.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VOICE_MODES,
  VOICE_PACKS,
  normalizeVoiceMode,
  normalizeVoicePack,
  normalizeVoiceConfig,
  loadVoiceConfig,
  saveVoiceConfig,
  ensureVoicePack,
  listCachedVoicePacks,
  getVoiceStatus,
  installVoiceNotify,
  uninstallVoiceNotify,
  playVoiceEvent
} from '../lib/modules/voice-notify.mjs';

function makeSandbox(t, osName = 'win32') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-voice-'));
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

test('voice mode/pack normalization and config persistence', t => {
  const box = makeSandbox(t, 'win32');

  assert.deepEqual(VOICE_MODES, ['tts', 'pack', 'custom']);
  assert.ok(VOICE_PACKS.clean_chimes && VOICE_PACKS.peasant && VOICE_PACKS.glados && VOICE_PACKS.dota2_axe);
  assert.equal(normalizeVoiceMode('TTS'), 'tts');
  assert.equal(normalizeVoicePack('Peasant'), 'peasant');
  assert.throws(() => normalizeVoiceMode('bogus'), /未知语音模式/);
  assert.throws(() => normalizeVoicePack('bogus'), /未知语音包/);
  assert.throws(() => normalizeVoiceConfig({ mode: 'bogus' }), /未知语音模式/);

  const saved = saveVoiceConfig(
    { mode: 'pack', pack: 'glados', volume: 150, completeText: '搞定了' },
    { platformInfo: box.platformInfo, env: box.env }
  );
  assert.equal(saved.mode, 'pack');
  assert.equal(saved.pack, 'glados');
  assert.equal(saved.volume, 100);

  const loaded = loadVoiceConfig({ platformInfo: box.platformInfo, env: box.env });
  assert.equal(loaded.pack, 'glados');
  assert.equal(loaded.completeText, '搞定了');
});

test('ensureVoicePack parses OpenPeon categories and falls back to offline cache', async t => {
  const box = makeSandbox(t, 'darwin');
  const completeAudio = Buffer.from('fake-complete-wav');
  const errorAudio = Buffer.from('fake-error-wav');
  const completeSha = crypto.createHash('sha256').update(completeAudio).digest('hex');
  const errorSha = crypto.createHash('sha256').update(errorAudio).digest('hex');

  const manifest = {
    cesp_version: '1.0',
    name: 'peasant',
    categories: {
      'task.complete': {
        sounds: [{ file: 'sounds/PeasantJobDone.wav', sha256: completeSha }]
      },
      'task.error': {
        sounds: [{ file: 'sounds/PeasantYesAttack4.wav', sha256: errorSha }]
      }
    }
  };

  const downloaded = await ensureVoicePack('peasant', {
    platformInfo: box.platformInfo,
    env: box.env,
    downloadImpl: async (url, dest) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (url.endsWith('openpeon.json')) {
        fs.writeFileSync(dest, JSON.stringify(manifest), 'utf8');
      } else if (url.includes('PeasantJobDone')) {
        fs.writeFileSync(dest, completeAudio);
      } else {
        fs.writeFileSync(dest, errorAudio);
      }
      return dest;
    }
  });

  assert.equal(downloaded.ready, true);
  assert.equal(downloaded.offline, false);
  assert.equal(downloaded.complete.length, 1);
  assert.equal(downloaded.error.length, 1);
  assert.deepEqual(listCachedVoicePacks({ platformInfo: box.platformInfo, env: box.env }), ['peasant']);

  const offline = await ensureVoicePack('peasant', {
    platformInfo: box.platformInfo,
    env: box.env,
    downloadImpl: async () => {
      throw new Error('network unreachable');
    }
  });
  assert.equal(offline.ready, true);
  assert.equal(offline.offline, true);
});

test('installVoiceNotify writes valid Antigravity hook plugin and playVoiceEvent supports dry-run', async t => {
  const box = makeSandbox(t, 'win32');

  const dry = await installVoiceNotify({
    pluginsDir: box.pluginsDir,
    dryRun: true,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(dry.installed, false);
  assert.equal(dry.dryRun, true);
  assert.equal(fs.existsSync(path.join(box.pluginsDir, 'agy-voice-notify')), false);

  const installed = await installVoiceNotify({
    pluginsDir: box.pluginsDir,
    dryRun: false,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(installed.installed, true);

  const pluginDir = path.join(box.pluginsDir, 'agy-voice-notify');
  const hooksJson = JSON.parse(fs.readFileSync(path.join(pluginDir, 'hooks.json'), 'utf8'));
  assert.equal(hooksJson['agy-voice-notify'].Stop[0].command, 'node ./notify-hook.mjs');
  assert.equal(fs.existsSync(path.join(pluginDir, 'notify-hook.mjs')), true);

  const status = getVoiceStatus({
    pluginsDir: box.pluginsDir,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(status.installed, true);

  const customFile = path.join(box.root, 'done.wav');
  fs.writeFileSync(customFile, 'RIFF', 'utf8');
  const dryCustom = playVoiceEvent('complete', {
    dryRun: true,
    config: { mode: 'custom', customCompleteFile: customFile, volume: 75 },
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(dryCustom.dryRun, true);
  assert.equal(dryCustom.source, 'file');
  assert.equal(dryCustom.file, customFile);

  const uninstalled = uninstallVoiceNotify({
    pluginsDir: box.pluginsDir,
    dryRun: false,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(uninstalled.removed, true);
  assert.equal(fs.existsSync(pluginDir), false);
});
