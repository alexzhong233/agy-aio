// Offline unit tests for lib/modules/boot-animation.mjs. All paths live inside
// fresh mkdtemp sandboxes and never touch real user directories or registry.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizeBootTheme,
  listBootThemes,
  mergeThemeConfig,
  getBootAnimationStatus,
  ensureThemeMedia,
  applyBootThemeAssets,
  uninstallBootAnimation,
  normalizeBootPreferences,
  updateBootPreferences,
  applyCustomBootMedia
} from '../lib/modules/boot-animation.mjs';

function makeSandbox(t, osName = 'win32') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-aio-boot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const dataDir = path.join(home, '.agy-aio');
  const appData = path.join(home, 'AppData', 'Roaming');
  const localAppData = path.join(home, 'AppData', 'Local');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });

  return {
    root,
    home,
    dataDir,
    appData,
    localAppData,
    env: {
      HOME: home,
      USERPROFILE: home,
      APPDATA: appData,
      LOCALAPPDATA: localAppData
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

test('normalizeBootTheme resolves canonical names and aliases, rejects unknown', () => {
  assert.equal(normalizeBootTheme('gemini'), 'gemini');
  assert.equal(normalizeBootTheme('agy'), 'gemini');
  assert.equal(normalizeBootTheme('Antigravity'), 'gemini');
  assert.equal(normalizeBootTheme('claude'), 'claude');
  assert.equal(normalizeBootTheme('gpt'), 'gpt');
  assert.equal(normalizeBootTheme('codex'), 'gpt');
  assert.equal(normalizeBootTheme('ChatGPT'), 'gpt');

  assert.throws(() => normalizeBootTheme('unknown-theme'), /未知开机动画主题/);
  assert.throws(() => normalizeBootTheme(''), /未知开机动画主题/);
});

test('listBootThemes returns all 3 themes with metadata', () => {
  const themes = listBootThemes();
  assert.deepEqual(
    themes.map(item => item.id),
    ['gemini', 'claude', 'gpt']
  );
  for (const item of themes) {
    assert.ok(item.name);
    assert.ok(item.symbol);
    assert.ok(item.description);
    assert.ok(item.tagPrefix);
  }
});

test('mergeThemeConfig preserves user preferences and switches theme timing/subtitles', () => {
  const userPrefs = {
    playIntro: false,
    loopBackground: true,
    residualAlpha: 0.42,
    introVolume: 0.35,
    customFlag: 'keep-me'
  };

  const claudeCfg = mergeThemeConfig(userPrefs, 'claude');
  assert.equal(claudeCfg.playIntro, false);
  assert.equal(claudeCfg.loopBackground, true);
  assert.equal(claudeCfg.residualAlpha, 0.42);
  assert.equal(claudeCfg.introVolume, 0.35);
  assert.equal(claudeCfg.customFlag, 'keep-me');
  assert.equal(claudeCfg.fadeStartSeconds, 10.767);
  assert.equal(claudeCfg.showSubtitles, true);
  assert.equal(claudeCfg.subtitles.length, 2);
  assert.match(claudeCfg.subtitles[0].text, /moonlight/i);

  const geminiCfg = mergeThemeConfig(claudeCfg, 'gemini');
  assert.equal(geminiCfg.residualAlpha, 0.42);
  assert.equal(geminiCfg.introVolume, 0.35);
  assert.equal(geminiCfg.fadeStartSeconds, 12.93);
  assert.equal(geminiCfg.showSubtitles, false);

  const gptCfg = mergeThemeConfig(geminiCfg, 'gpt');
  assert.equal(gptCfg.fadeStartSeconds, 11.4);
  assert.equal(gptCfg.showSubtitles, true);
  assert.match(gptCfg.subtitles[0].text, /Every answer/i);
});

test('applyBootThemeAssets on Windows updates assets, loop-x2 mtime, config and state', t => {
  const box = makeSandbox(t, 'win32');
  const installDir = path.join(box.root, 'AntigravityBootAnimation');
  const assetsDir = path.join(installDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(installDir, 'AntigravityBootAnimation.exe'), 'fake-exe', 'utf8');

  const mediaRoot = path.join(box.root, 'media-claude');
  fs.mkdirSync(mediaRoot, { recursive: true });
  const introPath = path.join(mediaRoot, 'intro.mp4');
  const loopPath = path.join(mediaRoot, 'loop.mp4');
  const loopX2Path = path.join(mediaRoot, 'loop-x2.mp4');
  fs.writeFileSync(introPath, 'claude-intro', 'utf8');
  fs.writeFileSync(loopPath, 'claude-loop', 'utf8');
  fs.writeFileSync(loopX2Path, 'claude-loop-x2', 'utf8');

  const configPath = path.join(box.appData, 'AntigravityBootAnimation', 'config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ introVolume: 0.5, residualAlpha: 0.15 }), 'utf8');

  const res1 = applyBootThemeAssets({
    theme: 'claude',
    media: { introPath, loopPath, loopX2Path, tag: 'v1.2.6' },
    installDir,
    tag: 'v1.2.6',
    platformInfo: box.platformInfo,
    env: box.env
  });

  assert.equal(res1.applied, true);
  assert.equal(res1.theme, 'claude');
  assert.equal(fs.readFileSync(path.join(assetsDir, 'intro.mp4'), 'utf8'), 'claude-intro');
  assert.equal(fs.readFileSync(path.join(assetsDir, 'loop.mp4'), 'utf8'), 'claude-loop');
  assert.equal(fs.readFileSync(path.join(assetsDir, 'loop-x2.mp4'), 'utf8'), 'claude-loop-x2');

  const loopStat = fs.statSync(path.join(assetsDir, 'loop.mp4'));
  const loopX2Stat = fs.statSync(path.join(assetsDir, 'loop-x2.mp4'));
  assert.ok(loopX2Stat.mtimeMs > loopStat.mtimeMs, 'loop-x2.mp4 must have newer mtime than loop.mp4');

  const updatedCfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(updatedCfg.introVolume, 0.5);
  assert.equal(updatedCfg.residualAlpha, 0.15);
  assert.equal(updatedCfg.fadeStartSeconds, 10.767);
  assert.equal(updatedCfg.showSubtitles, true);

  // Switching to media without loop-x2.mp4 must clean up the stale loop-x2.mp4.
  fs.writeFileSync(introPath, 'gpt-intro', 'utf8');
  fs.writeFileSync(loopPath, 'gpt-loop', 'utf8');
  applyBootThemeAssets({
    theme: 'gpt',
    media: { introPath, loopPath, loopX2Path: null, tag: 'gpt-v1.2.5' },
    installDir,
    tag: 'gpt-v1.2.5',
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(fs.existsSync(path.join(assetsDir, 'loop-x2.mp4')), false);
  assert.equal(fs.readFileSync(path.join(assetsDir, 'intro.mp4'), 'utf8'), 'gpt-intro');
});

test('applyBootThemeAssets on macOS writes Contents/Resources and skips codesign when requested', t => {
  const box = makeSandbox(t, 'darwin');
  const appPath = path.join(box.home, 'Applications', 'AntigravityBootAnimation.app');
  fs.mkdirSync(path.join(appPath, 'Contents', 'Resources'), { recursive: true });

  const mediaRoot = path.join(box.root, 'media-mac');
  fs.mkdirSync(mediaRoot, { recursive: true });
  const introPath = path.join(mediaRoot, 'intro.mp4');
  const loopPath = path.join(mediaRoot, 'loop.mp4');
  fs.writeFileSync(introPath, 'mac-gpt-intro', 'utf8');
  fs.writeFileSync(loopPath, 'mac-gpt-loop', 'utf8');

  const result = applyBootThemeAssets({
    theme: 'gpt',
    media: { introPath, loopPath, tag: 'gpt-v1.2.5' },
    appPath,
    tag: 'gpt-v1.2.5',
    platformInfo: box.platformInfo,
    env: box.env,
    skipCodesign: true
  });

  assert.equal(result.applied, true);
  assert.equal(fs.readFileSync(path.join(appPath, 'Contents', 'Resources', 'intro.mp4'), 'utf8'), 'mac-gpt-intro');
  assert.equal(fs.readFileSync(path.join(appPath, 'Contents', 'Resources', 'loop.mp4'), 'utf8'), 'mac-gpt-loop');

  const status = getBootAnimationStatus({
    platformInfo: box.platformInfo,
    env: box.env,
    skipProcessCheck: true,
    skipSystemProbe: true
  });
  assert.equal(status.supported, true);
  assert.equal(status.installed, true);
  assert.equal(status.activeTheme, 'gpt');
  assert.equal(status.activeThemeTag, 'gpt-v1.2.5');
});

test('getBootAnimationStatus reports Linux unsupported and detects cached Windows themes', t => {
  const linuxBox = makeSandbox(t, 'linux');
  const linuxStatus = getBootAnimationStatus({
    platformInfo: linuxBox.platformInfo,
    env: linuxBox.env,
    skipProcessCheck: true,
    skipSystemProbe: true
  });
  assert.equal(linuxStatus.supported, false);
  assert.equal(linuxStatus.installed, false);

  const winBox = makeSandbox(t, 'win32');
  const cachedClaude = path.join(
    winBox.dataDir,
    'cache',
    'boot-animation',
    'claude',
    'v1.2.6',
    'win32',
    'extracted',
    'ClaudeBootAnimation-Windows',
    'assets'
  );
  fs.mkdirSync(cachedClaude, { recursive: true });
  fs.writeFileSync(path.join(cachedClaude, 'intro.mp4'), 'x', 'utf8');
  fs.writeFileSync(path.join(cachedClaude, 'loop.mp4'), 'y', 'utf8');

  const winStatus = getBootAnimationStatus({
    platformInfo: winBox.platformInfo,
    env: winBox.env,
    skipProcessCheck: true,
    skipSystemProbe: true
  });
  assert.equal(winStatus.supported, true);
  assert.equal(winStatus.installed, false);
  assert.deepEqual(winStatus.cachedThemes, ['claude']);
  assert.equal(winStatus.cachedTags.claude, 'v1.2.6');
});

test('uninstallBootAnimation dryRun leaves files intact and real uninstall cleans sandbox', t => {
  const box = makeSandbox(t, 'darwin');
  const appPath = path.join(box.home, 'Applications', 'AntigravityBootAnimation.app');
  const plistPath = path.join(
    box.home,
    'Library',
    'LaunchAgents',
    'io.github.celestewynne0506-pixel.antigravity-boot-animation.plist'
  );
  const configDir = path.join(box.home, 'Library', 'Application Support', 'AntigravityBootAnimation');
  fs.mkdirSync(path.join(appPath, 'Contents', 'Resources'), { recursive: true });
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(plistPath, '<plist/>', 'utf8');
  fs.writeFileSync(path.join(configDir, 'config.json'), '{}', 'utf8');

  const dry = uninstallBootAnimation({
    dryRun: true,
    platformInfo: box.platformInfo,
    env: box.env,
    skipSystemProbe: true
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.alreadyAbsent, false);
  assert.equal(fs.existsSync(appPath), true);

  const removed = uninstallBootAnimation({
    dryRun: false,
    clearCache: true,
    platformInfo: box.platformInfo,
    env: box.env,
    skipSystemProbe: true
  });
  assert.equal(removed.removed, true);
  assert.equal(fs.existsSync(appPath), false);
  assert.equal(fs.existsSync(plistPath), false);
  assert.equal(fs.existsSync(configDir), false);
});

test('ensureThemeMedia falls back to latest local cache when offline', async t => {
  const box = makeSandbox(t, 'win32');
  const assetsDir = path.join(
    box.dataDir,
    'cache',
    'boot-animation',
    'claude',
    'v1.2.6',
    'win32',
    'extracted',
    'ClaudeBootAnimation-Windows',
    'assets'
  );
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'intro.mp4'), 'intro', 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'loop.mp4'), 'loop', 'utf8');

  const media = await ensureThemeMedia({
    theme: 'claude',
    platformInfo: box.platformInfo,
    env: box.env,
    releaseFetcher: async () => {
      throw new Error('network offline');
    }
  });

  assert.equal(media.ready, true);
  assert.equal(media.cached, true);
  assert.equal(media.offline, true);
  assert.equal(media.tag, 'v1.2.6');
  assert.equal(media.introPath, path.join(assetsDir, 'intro.mp4'));
  assert.equal(media.loopPath, path.join(assetsDir, 'loop.mp4'));
});

test('normalizeBootPreferences, updateBootPreferences and applyCustomBootMedia work in sandbox', t => {
  const box = makeSandbox(t, 'win32');
  const installDir = path.join(box.root, 'AntigravityBootAnimation');
  fs.mkdirSync(path.join(installDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'AntigravityBootAnimation.exe'), 'fake-exe', 'utf8');

  assert.throws(() => normalizeBootPreferences({ residualAlpha: 1.5 }), /residualAlpha/);
  assert.throws(() => normalizeBootPreferences({ introVolume: -0.2 }), /introVolume/);

  const updated = updateBootPreferences(
    { playIntro: false, loopBackground: true, residualAlpha: 0.4, introVolume: 0.25 },
    { installDir, restart: false, platformInfo: box.platformInfo, env: box.env }
  );
  assert.equal(updated.updated, true);
  assert.equal(updated.preferences.playIntro, false);
  assert.equal(updated.preferences.residualAlpha, 0.4);
  assert.equal(updated.preferences.introVolume, 0.25);

  const customLoop = path.join(box.root, 'my-bg.mp4');
  fs.writeFileSync(customLoop, 'custom-mp4-data', 'utf8');
  assert.throws(
    () =>
      applyCustomBootMedia({
        loopPath: path.join(box.root, 'missing.mp4'),
        installDir,
        restart: false,
        platformInfo: box.platformInfo,
        env: box.env
      }),
    /不存在/
  );

  const applied = applyCustomBootMedia({
    loopPath: customLoop,
    installDir,
    restart: false,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.theme, 'custom');
  assert.equal(fs.readFileSync(path.join(installDir, 'assets', 'loop.mp4'), 'utf8'), 'custom-mp4-data');
  assert.equal(fs.readFileSync(path.join(installDir, 'assets', 'loop-x2.mp4'), 'utf8'), 'custom-mp4-data');

  const status = getBootAnimationStatus({
    installDir,
    skipProcessCheck: true,
    platformInfo: box.platformInfo,
    env: box.env
  });
  assert.equal(status.activeTheme, 'custom');
  assert.equal(status.preferences.playIntro, false);
  assert.equal(status.preferences.residualAlpha, 0.4);
});
