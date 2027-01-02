// Declarative settings tree: categories → sections → items.

import { api, state, refreshInfo, pushNotification, setSetting, isInstalled, suggestedGameFolders } from '../state.js';
import { fmtBytes, escapeHtml, displayVersion } from '../util.js';
import { confirmDialog, optionsMenu, infoDialog, busyDialog } from '../ui/dialogs.js';
import { update, loadUpdate, checkUpdate, downloadUpdate, installUpdate, updateStatus } from '../updates.js';
import { ytdlp, loadYtdlp } from '../thememusic.js';
import { epicItems, loadEpic } from '../epic.js';
import { xboxItems, loadXbox } from '../xbox.js';
import { SONA_CREDIT } from '../ui/sona.js';
import { guideCategory } from './guide.js';
import { openSoundStore } from './soundstore.js';
import { withBuiltinPacks } from '../sound.js';
import { exploreBackgroundList } from '../ps5media.js';
import { appearance, designBannerOn } from '../appearance.js';
import { openGallery } from './gallery.js';
import { emit, on } from '../state.js';
import { LANGUAGES } from '../i18n.js';
import { activeProfileId } from '../profiles.js';
import { openProfilePicturePicker } from '../ui/profilepicker.js';
import { openWallpaperPicker, exploreBackgroundLabel } from '../ui/wallpaperpicker.js';
import { openDesignPicker, designLabel } from '../ui/designpicker.js';
import { connectedPads } from '../input.js';
import { refreshDualsense, modelName, powerLabel, batteryText, connectionLabel } from '../dualsense.js';
import { chooseCustomBackground, customBackgroundLabel } from '../ui/themebackground.js';
import { loadStorage, loadCaptureSize, storageItems } from './storage.js';
import { browseFiles, addGameFolder, addGameFiles, showFolder, openFileManager, pickGameExe } from '../ui/filebrowser.js';
import { loadEmulators, emulatorItems } from './emulators.js';
import { loadEncoders, encoderItems } from './captureEncoders.js';
import { clearAchievementsCache, achievementsUnlockedTotal } from '../ui/achievements.js';
import { profileLevel } from '../profilelevel.js';
import { gamesIn, playtimeOf } from '../state.js';
import { wishlistList } from '../ui/wishlist.js';
import {
  sys,
  setVolume,
  setMute,
  setBrightness,
  setNightLight,
  loadHdr,
  setHdr,
  hdrDisplays,
  loadBluetooth,
  setBluetooth,
  connectDevice,
  turnOffController,
  turnOnController,
  restartController,
  unpairDevice,
  startScan,
  stopScan,
  pairDevice,
  deviceIcon,
  deviceStatus,
  loadOutputs,
  outputLabel,
  outputIcon,
  setOutput,
  loadInputs,
  inputIcon,
  setInput,
  loadWifi,
  wifiSearchAgain,
  wifiChooseNetwork,
  wifiAskDisconnect,
  wifiNetworkSub,
  wifiSignalLabel,
  wifiSecurityLabel,
  wifiNotes,
  wifiNameLabel,
  openWindowsLocation,
} from '../system.js';
import { party, loadDiscord, discordSetup, discordConnect, discordDisconnect, discordForget, statusText } from '../discord.js';
import { steam, loadFriends, setFriendsKey, forgetFriendsKey } from '../steamfriends.js';
import { sanitizeQuickMenuStyle } from '../ui/quickorder.js';
import { t } from '../i18n.js';

const onOff = (key, label, desc) => ({ type: 'toggle', key, label, desc });

// Library › Game Folders: whether the suggested folders (D:\Jogos, C:\Jogos)
// exist on this PC, checked when the section opens — never in the background.
let suggestedFoldersExist = {};
async function loadSuggestedFolders() {
  const next = {};
  await Promise.all(
    suggestedGameFolders(state.settings.folders).map(async (p) => {
      next[p] = (await api.fsKind(p).catch(() => null)) === 'dir';
    })
  );
  suggestedFoldersExist = next;
  emit('settings', 'gameFolders');
}


let gpuMenuBusy = false;
async function chooseLauncherGpu(anchor) {
  if (gpuMenuBusy) return;
  gpuMenuBusy = true;
  try {
    const current = await api.getGpuPreference();
    if (!current.supported) {
      await infoDialog({ title: 'Launcher GPU', html: escapeHtml(t('GPU preference selection is available on Windows only.')) });
      return;
    }
    const choice = await optionsMenu({
      title: 'Launcher GPU',
      anchor,
      index: current.preference,
      items: ['Let Windows decide', 'Power saving', 'High performance'].map((label, id) => ({
        id, label, checked: id === current.preference,
      })),
    });
    if (!choice || choice.id === current.preference) return;
    await api.setGpuPreference(choice.id);
    await infoDialog({
      title: 'GPU preference saved',
      html: escapeHtml(t('Fully close and reopen the launcher to apply this change. Keep Hardware Acceleration enabled to use GPU rendering. This setting applies to the launcher, not your games.')),
    });
  } catch (error) {
    const msg = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    await infoDialog({ title: 'Could not change GPU preference', html: escapeHtml(t(msg)) });
  } finally {
    gpuMenuBusy = false;
  }
}

function deviceMenu(d, anchor) {
  const items = [];
  if (d.audio) {
    items.push(
      d.connected
        ? { label: 'Disconnect', icon: 'close', run: () => connectDevice(d, false) }
        : { label: 'Connect', icon: 'link', run: () => connectDevice(d, true) }
    );
  } else if (d.kind === 'gamepad') {
    // Same controller actions as the quick menu's Controllers card.
    if (d.connected) {
      items.push(
        {
          label: 'Turn Off Controller', icon: 'power', danger: true,
          run: async () => {
            if (await confirmDialog({ title: t('Turn off {name}?', { name: d.name }), message: 'It disconnects and powers off. You will have no controller until you press its PS button to connect it again.', confirmLabel: 'Turn Off', danger: true })) turnOffController(d);
          },
        },
        {
          label: 'Restart Controller', icon: 'refresh',
          run: async () => {
            if (await confirmDialog({ title: t('Restart {name}?', { name: d.name }), message: 'It disconnects and the PC tries to reconnect it. If it powers off instead, press its PS button to connect it again.', confirmLabel: 'Restart', danger: true })) restartController(d);
          },
        }
      );
    } else {
      items.push({ label: 'Turn On / Connect', icon: 'link', run: () => turnOnController(d) });
    }
  } else {
    items.push({
      label: d.connected ? 'Connected' : 'Turn the device on to connect it',
      icon: d.connected ? 'check' : 'info',
      disabled: true,
    });
  }
  items.push({
    label: 'Forget Device',
    icon: 'trash',
    danger: true,
    run: async () => {
      if (await confirmDialog({ title: t('Forget {name}?', { name: d.name }), message: 'You will need to pair it again to use it with this PC.', confirmLabel: 'Forget', danger: true })) {
        await unpairDevice(d);
      }
    },
  });
  return optionsMenu({ title: d.name, anchor, items });
}

function discordItems() {
  const st = party.state;
  const items = [{ type: 'info', label: 'Status', value: statusText(st), valueClass: st && st.status === 'ready' ? 'ok' : '' }];
  items.push(
    {
      type: 'text',
      label: 'Client ID',
      placeholder: 'From the Discord Developer Portal',
      get: () => (party.state && party.state.clientId) || '',
      set: (v) => discordSetup({ clientId: v }),
    },
    {
      type: 'text',
      label: 'Client Secret',
      secret: true,
      placeholder: 'From the Discord Developer Portal',
      get: () => (party.state && party.state.configured ? 'saved-secret' : ''),
      set: (v) => (v ? discordSetup({ secret: v }) : null),
    }
  );
  if (st && st.configured) {
    if (st.status === 'ready') items.push({ type: 'action', icon: 'close', label: 'Disconnect', run: () => discordDisconnect() });
    else if (st.status === 'connecting' || st.status === 'authorizing') items.push({ type: 'action', icon: 'party', label: 'Connecting…', disabled: true });
    else items.push({ type: 'action', icon: 'link', label: st.authorized ? 'Reconnect to Discord' : 'Connect to Discord', run: () => discordConnect() });
  }
  items.push({ type: 'action', icon: 'external', label: 'Open Discord Developer Portal', run: () => api.openExternal('https://discord.com/developers/applications') });
  if (st && st.configured) {
    items.push({
      type: 'action',
      icon: 'trash',
      label: 'Remove Discord Setup',
      danger: true,
      run: async () => {
        if (await confirmDialog({ title: 'Remove the Discord setup?', message: 'The Client ID, secret and sign-in are deleted from this PC.', confirmLabel: 'Remove', danger: true })) await discordForget();
      },
    });
  }
  items.push({
    type: 'note',
    label:
      'One-time setup: in the Discord Developer Portal create a New Application (any name). Under OAuth2, copy the Client ID and reset/copy the Client Secret, and add the redirect http://localhost. Enter both here and choose Connect — Discord asks you to authorize the launcher. Only you can use this application, which is what lets it control your voice.',
  });
  return items;
}

/** Download yt-dlp (its progress shows in Settings › Sound › Game Theme Music). True once it's there. */
async function downloadYtdlp() {
  try {
    ytdlp.state = await api.ytdlpInstall();
    return true;
  } catch (err) {
    pushNotification({ error: true, title: 'Can’t download yt-dlp', body: String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), icon: 'info', kind: 'system', template: 'A' });
    return false;
  }
}

/** Turn game theme music on (downloading yt-dlp first if it isn't there) or off. */
async function setThemeMusic(on) {
  if (!on) return setSetting('themeMusic', false);
  if (!(ytdlp.state && ytdlp.state.installed)) {
    const ok = await confirmDialog({
      title: 'Download yt-dlp?',
      message: 'Theme music is found on YouTube with yt-dlp, a free open-source program. It is downloaded once from its GitHub page (about 17 MB) and kept up to date by the launcher. Each game’s music is downloaded the first time it plays.',
      confirmLabel: 'Download',
    });
    if (!ok || !(await downloadYtdlp())) return;
  }
  await setSetting('themeMusic', true);
}

/** Settings › Sound › Game Theme Music. */
function themeMusicItems() {
  const y = ytdlp.state;
  const installed = !!(y && y.installed);
  const items = [
    { type: 'toggle', label: 'Game Theme Music', desc: 'Play a game’s theme music when you select it.', get: () => state.settings.themeMusic === true && installed, set: (v) => setThemeMusic(v), disabled: !!(y && y.installing) },
    { type: 'range', key: 'themeMusicVolume', label: 'Theme Music Volume', min: 0, max: 100, step: 5, unit: '%' },
  ];
  if (y && y.installing) items.push({ type: 'info', label: 'yt-dlp', value: t('Downloading… {p}%', { p: Math.round((y.progress || 0) * 100) }) });
  else if (!installed) {
    // The program theme music needs, without turning the music on yet (the switch above does that).
    items.push({ type: 'action', icon: 'download', label: 'Download yt-dlp', value: (y && y.error) || 'About 17 MB', run: () => downloadYtdlp() });
  } else {
    items.push(
      { type: 'info', label: 'yt-dlp', value: y.version || '' },
      {
        type: 'action',
        icon: 'trash',
        label: 'Remove yt-dlp',
        run: async () => {
          if (!(await confirmDialog({ title: 'Remove yt-dlp?', message: 'Game theme music turns off. Turning it on again downloads yt-dlp again.', confirmLabel: 'Remove', danger: true }))) return;
          await setSetting('themeMusic', false);
          ytdlp.state = await api.ytdlpRemove();
        },
      }
    );
  }
  // Every installed game's theme, found and downloaded now instead of when it's first selected.
  const f = ytdlp.fetch;
  if (installed) items.push(onOff('themeMusicNewGames', 'Get Theme Music for New Games', 'Download the theme music of games as they’re added to your library.'));
  if (installed && f && f.running) {
    items.push(
      { type: 'info', label: 'Getting Theme Music', value: t('{done} of {total}', { done: f.done, total: f.total }) + (f.current ? ` · ${f.current}` : '') },
      { type: 'action', icon: 'close', label: f.stopping ? 'Stopping…' : 'Stop', disabled: f.stopping, run: () => api.themeStopFetch() }
    );
  } else if (installed) {
    const count = state.games.filter((g) => isInstalled(g) && g.category !== 'media').length;
    items.push({
      type: 'action',
      icon: 'download',
      label: 'Get Theme Music for All Games',
      value: f && f.total ? t('{found} of {total} found', { found: f.found, total: f.total }) : t('{n} installed games', { n: count }),
      run: () => {
        api.themeFetchAll().catch(() => {});
      },
    });
  }
  if (ytdlp.cacheSize) {
    items.push({
      type: 'action',
      icon: 'trash',
      label: 'Delete Downloaded Theme Music',
      value: fmtBytes(ytdlp.cacheSize),
      run: async () => {
        await api.themeClearCache();
        await loadYtdlp();
      },
    });
  }
  items.push({
    type: 'note',
    label:
      'A game’s theme plays while it’s selected on Home or in its game hub. It’s found on YouTube with yt-dlp, and each song is downloaded once (the launcher keeps up to 1 GB of them). It pauses while another app plays media, and the menu music waits while it plays. Choose another video or your own file in a game’s Options › Theme Music.',
  });
  return items;
}

/** Settings › System › System Software: this launcher's updates from its GitHub Releases page. */
function updateItems() {
  const s = update.state;
  const l = s && s.latest;
  const busy = s && (s.status === 'checking' || s.status === 'downloading' || s.status === 'installing');
  const items = [
    { type: 'info', label: 'Current Version', value: displayVersion((s && s.current) || state.info.version || '') },
    {
      type: 'action',
      icon: 'refresh',
      label: 'Check for Updates',
      value: updateStatus(s),
      valueClass: s && s.status === 'none' ? 'ok' : '',
      disabled: !!busy,
      run: () => checkUpdate(),
      desc:
        s && s.kind === 'portable' && s.installable
          ? 'Updates come from our own GitHub (Edleylima/PS5-GameLauncher), never from the original launcher. To install one, the new files go in while the launcher is still open — Xbox mode included — and then it restarts into the new version. Your settings, library, artwork, downloaded trailers and ps5assets stay untouched, and a backup is kept in case anything goes wrong.'
          : s && !s.installable
            ? 'Updates come from our own GitHub (Edleylima/PS5-GameLauncher), never from the original launcher. This copy cannot replace itself here, so a new version opens our download page instead.'
            : 'Updates come from our own GitHub (Edleylima/PS5-GameLauncher), never from the original launcher. To install one, the new files go in while the launcher is still open — Xbox mode included — and then it restarts into the new version. Your settings, library, artwork, downloaded trailers and ps5assets stay untouched, and a backup is kept in case anything goes wrong.',
    },
  ];
  if (s && s.installError) {
    // A swap that failed says why here, in plain words, with the log path.
    const e = s.installError;
    const reason =
      e.reason === 'locked'
        ? 'A launcher file was still in use, so the new files could not replace it. Try again, or download the zip by hand.'
        : e.reason === 'mismatch'
          ? 'The new files did not arrive complete in the launcher folder. Try again, or download the zip by hand.'
          : e.reason === 'backup'
            ? 'The backup of the previous version could not be made, so nothing was changed.'
            : e.reason === 'timeout'
              ? 'The install took too long and was given up on. Nothing was changed; try again, or download the zip by hand.'
              : null;
    items.push({
      type: 'action',
      icon: 'info',
      label: t('Update {v} didn’t install', { v: e.display || displayVersion(e.version) }),
      value: t('The previous version was restored.'),
      desc: reason,
      run: () =>
        infoDialog({
          title: t('Update {v} didn’t install', { v: e.display || displayVersion(e.version) }),
          html: `<p>${escapeHtml(reason ? t(reason) : t('Something went wrong while installing. The log is in {log}.', { log: e.log || '' }))}</p><p>${escapeHtml(t('The previous version was restored.'))}</p>`,
        }),
    });
  }
  if (l && (s.status === 'available' || s.status === 'downloading' || s.status === 'error')) {
    items.push({
      type: 'action',
      icon: 'download',
      label: s.installable ? t('Download and Install {v}', { v: displayVersion(l.version) }) : t('Download {v} from GitHub', { v: displayVersion(l.version) }),
      value: l.size ? `${Math.round(l.size / 1048576)} MB` : '',
      disabled: s.status === 'downloading',
      run: () => downloadUpdate(),
    });
  }
  if (s && s.status === 'ready') {
    items.push({
      type: 'action',
      icon: 'restart',
      label: 'Restart and Install',
      run: async () => {
        if (await confirmDialog({ title: t('Install {v}?', { v: displayVersion(l.version) }), message: 'The launcher will update itself from our GitHub and restart into the new version, without leaving Xbox mode. Your settings, library, artwork, downloaded trailers and ps5assets stay. If anything goes wrong, the previous version is restored.', confirmLabel: 'Restart and Install' })) installUpdate();
      },
    });
  }
  if (l && l.notes) {
    items.push({
      type: 'action',
      icon: 'info',
      label: t('What’s New in {v}', { v: displayVersion(l.version) }),
      // The notes are markdown (they are the GitHub release body too):
      // show the words, not the ## and ** around them.
      run: () => infoDialog({ title: l.name || displayVersion(l.version), html: l.notes.split('\n').map((line) => line.replace(/^#{1,3}\s+/, '').replace(/^-\s+/, '• ').replace(/\*\*/g, '')).filter((line) => line.trim()).map((line) => `<p>${line.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</p>`).join('') }),
    });
  }
  items.push(onOff('autoUpdateCheck', 'Check for Updates Automatically', 'Every 90 seconds while the launcher is open (paused while a game is running), it checks our GitHub for a new version and lets you know, so a version just published shows up without restarting. Turn this off to only check by hand here.'));
  return items;
}

function steamFriendsItems() {
  const st = steam.state;
  const status = !st || !st.configured
    ? 'Not set up'
    : st.status === 'ready'
      ? st.self
        ? t('{name} · {n} friends', { name: st.self.name, n: st.friends.length })
        : t('{n} friends', { n: st.friends.length })
      : st.status === 'loading' || st.status === 'idle'
        ? 'Loading…'
        : st.error || 'Not connected';
  const items = [
    { type: 'info', label: 'Status', value: status, valueClass: st && st.status === 'ready' && !st.error ? 'ok' : '' },
    st && st.source === 'local' ? { type: 'info', label: 'Friends List', value: 'Private: read from Steam on this PC' } : null,
    {
      type: 'text',
      label: 'Steam Web API Key',
      secret: true,
      placeholder: '32 letters and numbers',
      get: () => (steam.state && steam.state.configured ? 'saved-key' : ''),
      set: (v) => (v ? setFriendsKey({ key: v }) : null),
    },
    { type: 'action', icon: 'edit', label: 'Paste Key from Clipboard', run: () => setFriendsKey({ fromClipboard: true }) },
    { type: 'action', icon: 'external', label: 'Open the Steam API Key Page', run: () => api.openExternal('https://steamcommunity.com/dev/apikey') },
  ];
  if (st && st.configured) {
    items.push(
      { type: 'action', icon: 'refresh', label: 'Refresh Friends', run: () => loadFriends({ refresh: true }) },
      {
        type: 'action',
        icon: 'trash',
        label: 'Remove Steam Friends',
        danger: true,
        run: async () => {
          if (await confirmDialog({ title: 'Remove Steam Friends?', message: 'The Steam Web API key is deleted from this PC.', confirmLabel: 'Remove', danger: true })) await forgetFriendsKey();
        },
      }
    );
  }
  items.push({
    type: 'note',
    label:
      'One-time setup so your Steam friends fill the list in Friends and Messages: open the Steam API Key page below, sign in with your Steam account, register a key (any domain name, for example localhost), then paste it here with Paste Key from Clipboard or type it in the field above. The key is stored encrypted on this PC and only reads which friends are online and what they play — Steam itself never needs to stay open behind, and nothing is fetched while a game runs. Writing to a friend opens the Steam chat on the web inside the launcher and closes when you leave it. If the list comes back empty, set Friends List to Public in Steam › Profile › Edit Profile › Privacy Settings.',
  });
  return items.filter(Boolean);
}

function outputItems() {
  const list = sys.outputs;
  if (list === null) return [{ type: 'header', label: 'Looking for playback devices', busy: true }];
  if (!list.length) return [{ type: 'info', label: 'Playback devices', value: 'None found' }];
  return [
    { type: 'header', label: 'Play Sound Through' },
    ...list.map((d) => ({
      type: 'action',
      icon: outputIcon(d),
      label: outputLabel(d).name,
      value: d.default ? 'In Use' : outputLabel(d).sub,
      valueClass: d.default ? 'ok' : '',
      run: async () => {
        if (d.default) return;
        try {
          await setOutput(d.id);
        } catch (err) {
          pushNotification({ error: true, title: "Can't switch the output device", body: String(err.message || err), icon: 'info', template: 'A' });
        }
      },
    })),
    { type: 'note', label: 'This is the Windows default playback device. Games and apps that follow the default device switch with it.' },
  ];
}

// The PS5's Sound › Microphone: its Input Device.
function inputItems() {
  const list = sys.inputs;
  if (list === null) return [{ type: 'header', label: 'Looking for microphones', busy: true }];
  if (!list.length) return [{ type: 'info', label: 'Microphones', value: 'None found' }];
  return [
    { type: 'header', label: 'Input Device' },
    ...list.map((d) => ({
      type: 'action',
      icon: inputIcon(d),
      label: outputLabel(d).name,
      value: d.default ? 'In Use' : outputLabel(d).sub,
      valueClass: d.default ? 'ok' : '',
      run: async () => {
        if (d.default) return;
        try {
          await setInput(d.id);
        } catch (err) {
          pushNotification({ error: true, title: "Can't switch the input device", body: String(err.message || err), icon: 'info', template: 'A' });
        }
      },
    })),
    { type: 'note', label: 'This is the Windows default recording device. Voice chat in games and apps that follow the default device switches with it.' },
  ];
}

/* RetroAchievements (DuckStation, PCSX2, Dolphin) -------------------- */
let raInfo = { username: '', savedUsername: '', detectedUsername: '', hasKey: false };
async function loadRa() {
  if (!api.raState) return;
  try {
    raInfo = (await api.raState()) || raInfo;
    emit('ra');
  } catch {}
}
async function saveRa(patch) {
  if (!api.raSet) return;
  try {
    raInfo = (await api.raSet(patch)) || raInfo;
    clearAchievementsCache();
    emit('ra');
  } catch (err) {
    pushNotification({ error: true, title: 'RetroAchievements', body: String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), icon: 'info', kind: 'system', template: 'A' });
  }
}
// Wi-Fi (V64): the same state and actions as the quick menu's Wi-Fi
// panel. The search runs when this section is entered or asked for
// again — never in the background and never while a game runs.
function wifiItems() {
  const w = sys.wifi;
  const r = w.result;
  const busy = !!w.busy;
  const items = [];
  if (!r || w.scanning) items.push({ type: 'header', label: 'Searching for networks', busy: true });
  if (r && r.connected) {
    items.push({
      type: 'action',
      icon: 'wifi',
      // wifi| keeps t() from translating a network named like a UI word.
      label: wifiNameLabel(r.connected),
      value:
        w.busy && w.busy.kind === 'disconnect'
          ? 'Disconnecting…'
          : t('Connected · {signal} · {security}', {
              signal: wifiSignalLabel(r.connected.signal, r.connected.signalBars),
              security: wifiSecurityLabel(r.connected.security),
            }),
      valueClass: 'ok',
      desc: 'Select to disconnect. Windows may reconnect to it by itself.',
      disabled: busy || w.scanning,
      run: () => wifiAskDisconnect(),
    });
  }
  const nets = r ? (r.networks || []).filter((n) => !n.connected) : [];
  if (nets.length) {
    items.push({ type: 'header', label: 'Networks' });
    for (const net of nets) {
      items.push({
        type: 'action',
        icon: 'wifi',
        label: wifiNameLabel(net),
        value: wifiNetworkSub(net),
        desc:
          (net.security === 'enterprise' || net.security === 'wep') && !net.saved
            ? 'Needs a Windows profile already set up. Select to see how.'
            : net.saved
              ? 'Select to connect.'
              : net.security === 'open'
                ? 'Open network, no password. Select to connect.'
                : 'Select to connect. You will type its password with the controller.',
        disabled: busy || w.scanning,
        run: () => wifiChooseNetwork(net),
      });
    }
  }
  for (const note of wifiNotes()) items.push({ type: 'note', label: note });
  if (r && r.reason === 'location-denied') {
    items.push({
      type: 'action',
      icon: 'external',
      label: 'Open Windows Location Settings',
      desc: 'Opens Windows Settings on the Location page. Turn Location on and allow desktop apps to access your location, then come back here and search again.',
      disabled: busy || w.scanning,
      run: () => openWindowsLocation(),
    });
  }
  items.push({
    type: 'action',
    icon: 'refresh',
    label: 'Search Again',
    desc: 'Searches again now. Wi-Fi is only read when you open this section or ask here; nothing searches while you play.',
    disabled: busy || w.scanning,
    run: () => wifiSearchAgain(),
  });
  return items;
}

// Connection test (V61): runs only when asked, result lives on this screen.
let netTest = { busy: false, result: null, error: '' };
function connectionItems() {
  const r = netTest.result;
  return [
    {
      type: 'action',
      icon: 'refresh',
      label: netTest.busy ? 'Testing connection…' : 'Test Connection',
      desc: 'Measures ping, download and upload. It uses up to about 33 MB of data and runs only when you ask — nothing runs while you play.',
      disabled: netTest.busy,
      run: async () => {
        if (netTest.busy || !api.netTest) return;
        netTest = { busy: true, result: null, error: '' };
        emit('network');
        try {
          netTest = { busy: false, result: await api.netTest(), error: '' };
        } catch (e) {
          netTest = { busy: false, result: null, error: String((e && e.message) || e || 'Test failed') };
        }
        emit('network');
      },
    },
    { type: 'info', label: 'Ping', value: r ? `${r.pingMs} ms` : '—' },
    { type: 'info', label: 'Download', value: r ? `${r.downMbps} Mbps` : '—' },
    { type: 'info', label: 'Upload', value: r && r.upMbps ? `${r.upMbps} Mbps` : '—' },
    ...(r && r.server ? [{ type: 'info', label: 'Test Server', value: r.server }] : []),
    ...(r && r.note ? [{ type: 'note', label: r.note }] : []),
    ...(netTest.error ? [{ type: 'note', label: netTest.error }] : []),
  ];
}

// RTSS Profiles folder (V67): Windows keeps it locked, so the MSI
// information and the FPS limit cannot save their per-game profile
// without administrator rights. This button grants his own Windows
// user Modify on that one folder, once, with his confirmation here
// and the Windows permission confirmable with the controller; the
// result is verified by really writing there, and the way back
// removes the grant. Nothing runs unless he presses.
let rtssProfiles = { status: null, busy: false, result: '' };
async function loadRtssProfiles() {
  if (!api.rtssProfiles) return;
  try {
    rtssProfiles = { ...rtssProfiles, status: await api.rtssProfiles('status') };
  } catch { /* the button still works without the status */ }
  emit('games');
}
async function runRtssProfiles(action) {
  if (rtssProfiles.busy || !api.rtssProfiles) return;
  const unlock = action === 'unlock';
  const ok = await confirmDialog({
    title: unlock ? 'Unlock the RTSS Profiles Folder?' : 'Lock the RTSS Profiles Folder Again?',
    message: unlock
      ? 'Windows keeps the RTSS profile folder locked, so the MSI information and the FPS limit cannot save. This gives your Windows user permission to write in that one folder, once. If Windows asks for administrator permission, confirm Yes with the controller. It can be undone here.'
      : 'This removes the permission your Windows user was given on the RTSS profile folder. The MSI information and the FPS limit will stop saving again. If Windows asks for administrator permission, confirm Yes with the controller.',
    confirmLabel: unlock ? 'Unlock' : 'Lock Again',
  });
  if (!ok) return;
  rtssProfiles = { ...rtssProfiles, busy: true, result: '' };
  emit('games');
  const closeBusy = busyDialog({
    title: unlock ? 'Unlocking the RTSS folder…' : 'Locking the RTSS folder again…',
    message: 'If Windows asks for administrator permission, confirm Yes with the controller. The result shows here.',
  });
  let r = null;
  try {
    r = await api.rtssProfiles(action);
  } catch { r = null; }
  closeBusy();
  rtssProfiles = {
    busy: false,
    status: r && r.installed ? { installed: true, folder: r.folder, writable: r.writable } : rtssProfiles.status,
    result: r && r.ok
      ? (unlock ? 'Done: the folder is unlocked and saving works.' : 'Done: the folder is locked again.')
      : 'It did not work. Nothing was changed; try again and confirm the Windows permission with the controller.',
  };
  emit('games');
}
function rtssProfilesItems() {
  const st = rtssProfiles.status;
  if (!st) loadRtssProfiles();
  const writable = st && st.writable;
  return [
    {
      type: 'action',
      icon: 'check',
      label: writable ? 'Lock the RTSS Profiles Folder Again' : 'Unlock the RTSS Profiles Folder',
      desc: rtssProfiles.busy
        ? 'Working… If Windows asks for administrator permission, confirm Yes with the controller.'
        : st && st.installed === false
          ? 'RivaTuner Statistics Server was not found. It comes with MSI Afterburner.'
          : writable
            ? 'The folder is unlocked: the MSI information and the FPS limit save normally. Press to remove the permission again.'
            : 'Once only, with your confirmation: lets the MSI information and the FPS limit save, without running the launcher as administrator.',
      disabled: rtssProfiles.busy || (st && st.installed === false),
      run: () => runRtssProfiles(writable ? 'relock' : 'unlock'),
    },
    ...(rtssProfiles.result ? [{ type: 'note', label: rtssProfiles.result }] : []),
  ];
}

// Console System: the launcher is the face of the PC, Windows stays hidden
// underneath. These options run the embedded console-system scripts only
// when pressed, hidden, with the result back in this tab — nothing watches
// in the background, and the state is read when this section opens.
let consoleSys = { status: null, busy: false, error: '' };
async function loadConsoleSystem() {
  if (!api.consoleStatus) return;
  try {
    consoleSys = { ...consoleSys, status: await api.consoleStatus(), error: '' };
  } catch (e) {
    consoleSys = { ...consoleSys, error: String((e && e.message) || e || '') };
  }
  emit('consolesystem');
}
// Controller only, end to end: the confirmation is the dialog above,
// with the controller. The script then runs hidden and asks for nothing
// — no typing, no Enter, no click, no blue window — while this tab
// shows the progress, and its result (done, error, next step) comes
// back here in Portuguese. The only window that can appear is the
// Windows administrator permission, confirmable with the controller,
// and where that prompt is turned off nothing appears at all.
const CONSOLE_RUNNING = {
  install: 'Turning console mode on…',
  desktop: 'Bringing the desktop back…',
  restore: 'Creating the restore point…',
  undo: 'Undoing everything…',
};
async function runConsoleSystem(action, confirm, semPonto = false) {
  if (consoleSys.busy || !api.consoleRun) return;
  if (confirm && !(await confirmDialog(confirm))) return;
  consoleSys = { ...consoleSys, busy: true, error: '' };
  emit('consolesystem');
  const closeBusy = busyDialog({
    title: CONSOLE_RUNNING[action] || 'Working…',
    message: 'It runs hidden, with nothing to type or click. If Windows asks for administrator permission, confirm Yes with the controller. The result shows here.',
  });
  let result = null;
  try {
    result = await api.consoleRun(action, semPonto);
  } catch (e) {
    result = { status: 'erro', mensagem: String((e && e.message) || e || ''), proximo: '' };
  }
  closeBusy();
  consoleSys = { ...consoleSys, busy: false };
  emit('consolesystem');
  loadConsoleSystem();
  if (!result) return;
  // The install script stopped before touching anything because it
  // could not create the restore point: the choice to carry on without
  // a new one is made here, with the controller, never in a window
  // asking for a keyboard.
  if (result.status === 'sem-ponto') {
    const carryOn = await confirmDialog({
      title: 'Continue without a new restore point?',
      message: [result.mensagem, result.proximo].filter(Boolean).join('\n'),
      confirmLabel: 'Continue Anyway',
      cancelLabel: 'Stop Here',
    });
    if (carryOn) return runConsoleSystem(action, null, true);
    return;
  }
  await infoDialog({
    title: result.status === 'ok' ? 'Done' : 'It did not work',
    html: [result.mensagem, result.proximo]
      .filter(Boolean)
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join(''),
  });
}
// The step-by-step that ships with the tab, same explanation as the script
// package's LEIAME, generalized for anyone who downloads the launcher.
function consoleSystemGuide() {
  const parts = [
    ['The idea', 'The launcher stays the main screen (through the Xbox mode/AnyFSE you already use) and Windows stays hidden and lighter underneath. Everything you use keeps working as today: Steam, Epic, games, DS4Windows, the FPS limit, YouTube and Discord. The scripts are built into the launcher, in this tab — no loose files to keep.'],
    ['What changes — only this, nothing more', '1. A restore point named “Before Console System” is created before anything is touched. 2. The current state is saved in your user folder, in SistemaConsole\\estado-antes.json, with a log beside it — that file is what makes Undo exact. 3. Desktop icons are hidden. 4. The taskbar hides itself, and search box, widgets, chat and the Copilot button leave it (search still exists inside the Start menu). 5. Windows suggestions/ads and silent installs of suggested apps turn off. 6. Telemetry goes to the minimum Windows 11 Home accepts. 7. These 6 background services turn off, one by one: DiagTrack and dmwappushservice (telemetry), RetailDemo (store demo mode), MapsBroker (offline maps), Fax, and SysMain (pre-loads apps; weighs on CPU/disk). 8. These 4 scheduled telemetry tasks turn off: Consolidator, UsbCeip, Microsoft Compatibility Appraiser and ProgramDataUpdater. 9. An “Open Desktop (emergency)” shortcut is created on the desktop and in the Start menu.'],
    ['What does not change', 'The Windows shell is not replaced — that would break Xbox mode/AnyFSE, so the launcher stays the main screen the way it already works. No game anti-cheat is touched. Steam, Epic, DS4Windows, RTSS, drivers and your network are not touched, and neither is the launcher or its settings. Nothing is uninstalled and no file is deleted. No password or secret is asked, and no keyboard or mouse: you confirm here, with the controller. If Windows asks for administrator permission, you confirm Yes with the controller too — and if that prompt is turned off on your PC, nothing appears at all. A tap on PS stays the quick menu; holding PS stays Xbox.'],
    ['Before you start', 'Close games and stores. Keep the PC plugged in, with no hurry to turn it off. Read the list above: if there is an item you do not want, do not turn it on.'],
    ['Turning it on', 'Press “Turn Console Mode On” below and confirm with the controller. That is the only confirmation: the script runs hidden, with nothing to type or click, and this tab shows the progress and the result. If Windows asks for administrator permission, confirm Yes with the controller. It creates the restore point first; if it cannot (common when one was already created in the last 24 hours), this tab asks, with the controller: continue anyway or stop. Stopping changes nothing. When it says it worked, restart the PC once. What you should see: the PC turns on and lands in AnyFSE with the launcher as the main screen, as today, without icons or taskbar showing. If something looks different, use “Undo Everything” below and restart.'],
    ['Checking (5 minutes)', '1. The launcher opened by itself as the main screen. 2. A tap on PS opens the quick menu; holding PS opens Xbox. 3. A Steam game and an Epic game open normally, controller answering, FPS limit working. 4. YouTube opens normally (internet OK).'],
    ['Testing the emergency exit (do it once)', 'Press “Back to Normal Windows Now” below (or the “Open Desktop (emergency)” shortcut in the Start menu). What you should see: icons and taskbar back, with the desktop folder open. To return to console mode, press “Turn Console Mode Back On” and restart. The original state stays saved, so Undo stays exact even after turning it on again.'],
    ['Undoing everything one day', 'Press “Undo Everything, Back to How It Was” below and confirm with the controller; if Windows asks for administrator permission, confirm Yes with the controller. Nothing asks for a keyboard, and the result shows in this tab. Then restart the PC. What you should see: everything as it was before — icons, taskbar, search, widgets and background services. If the saved state file is gone, the script warns and points to the restore point instead. It guesses nothing.'],
    ['Honest warnings', 'The biggest gain is turning on straight into the launcher with less background stuff fighting for the processor. No FPS number is promised: the graphics card is usually the limit, so a game that already runs smoothly may show no visible change. A big Windows update can undo part of the adjustments (icons/taskbar showing again, a service back on) — if that happens, turn console mode on again. Nothing here runs in the background while you play: a script runs once when you press, changes the settings and closes.'],
  ];
  return parts
    .map(([head, body]) => `<p><strong>${escapeHtml(t(head))}</strong></p><p>${escapeHtml(t(body))}</p>`)
    .join('');
}
function consoleSystemItems() {
  const st = consoleSys.status;
  const installed = !!(st && st.installed);
  const busy = consoleSys.busy;
  return [
    {
      type: 'info',
      label: 'Console Mode',
      value: !st ? 'Checking…' : installed ? 'On' : 'Off',
      valueClass: installed ? 'ok' : '',
    },
    {
      type: 'info',
      label: 'Scripts',
      value: 'Built into the launcher',
    },
    {
      type: 'action',
      icon: 'fGuide',
      label: 'Step by Step',
      desc: 'How console mode works, what changes and what does not, and how to turn it on, test the emergency exit and undo everything. Read it before turning anything on. Up and down scroll, back closes.',
      run: () => infoDialog({ title: 'Console System — Step by Step', html: consoleSystemGuide() }),
    },
    {
      type: 'action',
      icon: 'exit',
      label: 'Back to Normal Windows Now',
      desc: 'Shows the desktop icons and the taskbar again right away and opens the desktop, without undoing console mode. To hide them again, turn console mode back on below or restart the PC. Nothing closes: games and apps stay as they are.',
      disabled: busy,
      run: () =>
        runConsoleSystem('desktop', {
          title: 'Back to normal Windows now?',
          message: 'The desktop icons and the taskbar come back and the desktop opens. Console mode stays installed. It runs hidden, with nothing to type or click, and the result shows here. Nothing is closed or uninstalled.',
          confirmLabel: 'Show Desktop',
        }),
    },
    {
      type: 'action',
      icon: 'power',
      label: installed ? 'Turn Console Mode Back On' : 'Turn Console Mode On',
      desc: 'The launcher stays the main screen and Windows stays hidden and lighter underneath: no desktop icons, taskbar hiding itself, suggestions and telemetry off. Steam, Epic, games, DS4Windows, the FPS limit, YouTube and Discord keep working as today. You confirm here, with the controller: the script runs hidden, with nothing to type or click, and the result shows in this tab. If Windows asks for administrator permission, confirm Yes with the controller. It creates a restore point first and saves the current state so Undo below is exact. Restart the PC once afterwards.',
      disabled: busy,
      run: () =>
        runConsoleSystem('install', {
          title: installed ? 'Turn console mode back on?' : 'Turn console mode on?',
          message: 'This confirmation, with the controller, is the only one: the script runs hidden, with nothing to type or click. If Windows asks for administrator permission, confirm Yes with the controller. A restore point is created first, nothing is uninstalled, and you restart the PC once at the end.',
          confirmLabel: 'Turn On',
        }),
    },
    {
      type: 'action',
      icon: 'check',
      label: 'Create a Restore Point Now',
      desc: 'Saves a Windows restore point named “Sistema Console” without changing anything else, with nothing to type or click. If Windows asks for administrator permission, confirm Yes with the controller. If one was already created in the last 24 hours, Windows may skip the new one.',
      disabled: busy,
      run: () =>
        runConsoleSystem('restore', {
          title: 'Create a restore point now?',
          message: 'If Windows asks for administrator permission, confirm Yes with the controller. Nothing else changes, and the result shows here.',
          confirmLabel: 'Create',
        }),
    },
    {
      type: 'action',
      icon: 'trash',
      danger: true,
      label: 'Undo Everything, Back to How It Was',
      desc: 'Puts every console-mode change back exactly as it was before: desktop icons, taskbar, suggestions, telemetry, services and scheduled tasks. Nothing is uninstalled and no file is deleted. You confirm here, with the controller: the script runs hidden, with nothing to type or click, and the result shows in this tab. If Windows asks for administrator permission, confirm Yes with the controller. Restart the PC once afterwards.',
      disabled: busy || !installed,
      run: () =>
        runConsoleSystem('undo', {
          title: 'Undo everything?',
          message: 'Windows goes back exactly to how it was before console mode. This confirmation, with the controller, is the only one: the script runs hidden, with nothing to type or click. If Windows asks for administrator permission, confirm Yes with the controller. Restart the PC once at the end.',
          confirmLabel: 'Undo Everything',
          danger: true,
        }),
    },
    {
      type: 'action',
      icon: 'refresh',
      label: 'Check Again',
      desc: 'Reads the console mode state again, for after a script finishes. Nothing runs in the background while you play: these options only act when you press them.',
      disabled: busy,
      run: () => loadConsoleSystem(),
    },
    ...(consoleSys.error ? [{ type: 'note', label: consoleSys.error }] : []),
  ];
}

function achievementItems() {
  const items = [
    onOff('steamAchievements', 'Show Steam Achievements', 'Your progress in Steam games on Home and in the game’s hub, and a pop-up for each one you unlock while you play.'),
    onOff('emulatorAchievements', 'Show Emulator Achievements', 'Trophies from RPCS3 (PS3) and shadPS4 (PS4) on this PC, plus RetroAchievements for DuckStation (PS1), PCSX2 (PS2) and Dolphin (GameCube / Wii).'),
    { type: 'header', label: 'RetroAchievements' },
    {
      type: 'text',
      label: 'RetroAchievements Username',
      placeholder: raInfo.detectedUsername ? `${raInfo.detectedUsername} (detected)` : 'Your RetroAchievements username',
      desc: 'Automatically read from DuckStation, PCSX2 or Dolphin when signed in there, or enter it here.',
      get: () => raInfo.username || '',
      set: (v) => saveRa({ username: v || '' }),
    },
    {
      type: 'text',
      label: 'RetroAchievements Web API Key',
      placeholder: 'Paste from retroachievements.org/settings',
      secret: true,
      desc: 'Used to fetch achievements and unlock pop-ups for DuckStation, PCSX2 and Dolphin. Stored encrypted on this PC.',
      get: () => (raInfo.hasKey ? 'saved-secret' : ''),
      set: (v) => (v ? saveRa({ key: v }) : null),
    },
    { type: 'action', icon: 'external', label: 'Open RetroAchievements Settings', run: () => api.openExternal('https://retroachievements.org/settings') },
  ];
  if (raInfo.hasKey) {
    items.push({
      type: 'action',
      icon: 'trash',
      label: 'Remove RetroAchievements Key',
      danger: true,
      run: async () => {
        if (!(await confirmDialog({ title: 'Remove RetroAchievements key?', message: 'Your RetroAchievements username and Web API key are removed from this PC.', confirmLabel: 'Remove', danger: true }))) return;
        raInfo = (await api.raForget()) || { username: '', savedUsername: '', detectedUsername: '', hasKey: false };
        clearAchievementsCache();
        emit('ra');
      },
    });
  }
  items.push({
    type: 'note',
    label:
      'Steam achievements and RPCS3 / shadPS4 trophies are read locally from this PC with no key needed. For DuckStation, PCSX2 and Dolphin, add your RetroAchievements Web API key above. Choose when pop-ups show in Notifications.',
  });
  return items;
}

/* PlayStation controller info --------------------------------------- */
// The same details DualSense Client shows on its device page; a DualShock 4
// (read over HID, also behind DS4Windows) shows its battery and connection.
function dualsenseItems() {
  const pads = (state.dualsense || []).filter((p) => p.model !== 'xbox');
  if (!pads.length)
    return [
      { type: 'info', label: 'No PlayStation controller connected', value: 'Connect it with USB or Bluetooth' },
      { type: 'note', label: 'With DS4Windows emulating an Xbox controller in exclusive mode, the real DualShock 4 is hidden and its battery cannot be read here. Turning exclusive mode off in DS4Windows lets the launcher read the battery from the controller itself.' },
    ];
  const yes = (v, on, off) => (v === undefined ? 'Unknown' : v ? on : off);
  const items = [];
  pads.forEach((p, i) => {
    const fw = p.firmware || {};
    const ds4 = p.model === 'dualshock4';
    items.push(
      { type: 'header', label: pads.length > 1 ? `${t(modelName(p))} ${i + 1}` : modelName(p) },
      { type: 'info', label: 'Connection', value: connectionLabel(p) },
      ...(ds4 ? [] : [{ type: 'info', label: 'Controller MAC', value: p.mac || 'Unknown' }]),
      { type: 'info', label: 'Battery Level', value: batteryText(p) },
      { type: 'info', label: 'Power State', value: p.power ? powerLabel(p) : 'Unknown' },
      { type: 'info', label: 'Polling Rate', value: p.rate ? `${p.rate} Hz` : 'Measuring…' }
    );
    if (ds4) return;
    items.push(
      { type: 'header', label: 'Connection Status' },
      { type: 'info', label: 'Headphones', value: yes(p.headphones, 'Connected', 'Not connected') },
      { type: 'info', label: 'Microphone', value: yes(p.mic, 'Connected', 'Not connected') },
      { type: 'info', label: 'Microphone Muted', value: yes(p.micMuted, 'Yes', 'No') },
      { type: 'info', label: 'USB Data', value: yes(p.usbData, 'Active', 'Inactive') },
      { type: 'info', label: 'USB Power', value: yes(p.usbPower, 'Connected', 'Not connected') },
      { type: 'header', label: 'Firmware' }
    );
    if (!p.firmware) items.push({ type: 'info', label: 'Firmware Version', value: 'Unknown' });
    else
      items.push(
        { type: 'info', label: 'Firmware Version', value: fw.version },
        { type: 'info', label: 'Update Version', value: fw.update },
        { type: 'info', label: 'Hardware', value: fw.generation ? t('Generation {n}', { n: fw.generation }) : 'Unknown' },
        { type: 'info', label: 'Model Revision', value: fw.revision },
        { type: 'info', label: 'Build Date', value: fw.buildDate },
        { type: 'info', label: 'Build Time', value: fw.buildTime },
        { type: 'info', label: 'SBL Firmware', value: fw.sbl },
        { type: 'info', label: 'DSP Firmware', value: fw.dsp },
        { type: 'info', label: 'MCU Firmware', value: fw.mcu }
      );
  });
  items.push({ type: 'action', icon: 'refresh', label: 'Read Again', run: () => refreshDualsense() });
  return items;
}

/* Controller passthrough ------------------------------------------- */
function passthroughItems() {
  if (!state.settings.controllerPassthrough) return [];
  const st = state.passthrough;
  let value = 'Starting…';
  let cls = '';
  let note = null;
  if (st) {
    if (st.hidhide === 'missing') {
      value = 'HidHide not installed';
      note = 'Install HidHide (see User Guide › Controller in Games), then turn this off and on again.';
    } else if (st.hidhide === 'denied') {
      value = 'HidHide refused access';
      note = 'HidHide only lets administrators change it on this PC. Hide your DualSense in the HidHide app yourself and add the launcher\'s syshelper.exe under Applications.';
    } else if (st.viiper === 'nodriver') {
      value = 'USB/IP driver missing';
      note = 'The virtual controller needs the usbip-win2 driver. Install VIIPER, which brings it (see User Guide › Controller in Games), then turn this off and on again.';
    } else if (st.viiper === 'missing') {
      value = 'libVIIPER is missing';
      note = 'This copy of the launcher came without libVIIPER.dll, which makes the virtual controller. Reinstall the launcher.';
    } else if (st.realGame) {
      value = 'Paused for this game';
      note = t('{name} uses the real controller, so passthrough is off while it runs. The game is paused whenever a menu is open instead.', { name: st.realGame });
    } else if (st.enabled) {
      value = st.devices ? t(st.devices === 1 ? '1 controller' : '{n} controllers', { n: st.devices }) : 'Waiting for a controller';
      cls = st.devices ? 'ok' : '';
      note = 'Games now see a virtual DualSense that goes quiet while the quick menu or the launcher is in front. What games send it reaches your controller: rumble, adaptive triggers, lights, HD haptics and the controller speaker. Your controller reconnects by itself once when this turns on, so games that had it open switch over.';
    } else if (st.error) value = st.error;
    // Programs on HidHide's own list still read the real controller (double input).
    if (st.enabled && st.allowed && st.allowed.length) {
      note = t('These programs are allowed in HidHide and still see your real controller, so games can get double input: {list}. Remove them in the HidHide app under Applications, then turn this off and on.', { list: st.allowed.join(', ') });
    } else if (st.enabled && st.inverse) {
      note = 'HidHide is set to Inverse application cover, so other programs can still see your real controller. Turn that off in the HidHide app.';
    } else if (st.enabled && st.error) {
      note = st.error;
    }
  }
  return [
    { type: 'info', label: 'Controller Passthrough', value, valueClass: cls, desc: note },
    st && st.enabled && st.xbox ? { type: 'note', label: 'Xbox controllers: games that read them through XInput get a virtual Xbox controller that goes quiet while a menu is open. Games using Windows.Gaming.Input or GameInput still see your Xbox controller (Windows doesn’t let it be hidden from them), but they ignore it while a menu is in front. A game that was already running when this turned on keeps your Xbox controller until you restart it.' } : null,
    {
      type: 'choice',
      key: 'passthroughEmulation',
      label: 'Emulate DualSense As',
      options: [
        { value: 'dualsense', label: 'DualSense' },
        { value: 'dualshock4', label: 'DualShock 4' },
        { value: 'xbox360', label: 'Xbox Controller' },
      ],
      desc: 'A game can have its own: Options › Emulated Controller on the game.',
    },
  ];
}

/* Sound themes ------------------------------------------------------ */
let packList = null;
async function loadPacks() {
  try {
    packList = await withBuiltinPacks(await api.soundPacks());
  } catch {
    packList = [];
  }
  emit('soundpacks');
}
on('soundpacks-changed', () => loadPacks());

// UI sounds come as files named after the Steam Deck sounds, or (newer packs)
// as "mappings" from those names to the pack's own files.
const isUiPack = (p) => p.ui || p.files.some((f) => /^(deck_ui_|confirmation_|bumper_end)/i.test(f)) || Object.keys(p.mappings || {}).length > 0;
const isMusicPack = (p) => !!p.music;

/** Sound Effects / Home Screen Music: the theme in use (a drop-down), browsing, removing. */
function packChoiceItems(kind) {
  const music = kind === 'music';
  const key = music ? 'musicPack' : 'soundPack';
  const items = music
    ? [onOff('ambient', 'Home Screen Music', 'Play background music while you’re in the launcher.'), { type: 'range', key: 'ambientVolume', label: 'Music Volume', min: 0, max: 100, step: 5, unit: '%' }]
    : [onOff('uiSounds', 'Sound Effects', 'Play sounds when you move around and select items.'), { type: 'range', key: 'uiVolume', label: 'Interface Volume', min: 0, max: 100, step: 5, unit: '%' }];
  if (packList === null) {
    items.push({ type: 'header', label: 'Looking for sound themes', busy: true });
    return items;
  }
  const packs = packList.filter(music ? isMusicPack : isUiPack);
  const builtin = music ? 'Generated Ambient Music' : 'Built-in Sounds';
  const current = () => packs.find((p) => p.id === state.settings[key]) || null;
  items.push({
    type: 'action',
    icon: music ? 'music' : 'volume',
    label: music ? 'Music' : 'Sound Theme',
    value: current() ? current().name : builtin,
    run: async (el) => {
      const cur = current();
      const choice = await optionsMenu({
        title: music ? 'Music' : 'Sound Theme',
        anchor: el,
        index: cur ? packs.indexOf(cur) + 1 : 0,
        items: [
          { id: null, label: builtin, checked: !cur },
          ...packs.map((p) => ({ id: p.id, label: p.name, hint: p.author, checked: cur === p })),
        ],
      });
      if (!choice || choice.id === (cur ? cur.id : null)) return;
      await setSetting(key, choice.id);
      if (music && choice.id && !state.settings.ambient) await setSetting('ambient', true);
    },
  });
  items.push({ type: 'action', icon: 'download', label: music ? 'Browse Menu Music…' : 'Browse Sound Themes…', run: () => openSoundStore({ kind: music ? 'Music' : 'Audio' }) });
  const removable = packs.filter((p) => !p.builtin);
  if (removable.length) {
    items.push({
      type: 'action',
      icon: 'trash',
      label: music ? 'Delete Menu Music…' : 'Delete a Sound Theme…',
      run: async (el) => {
        const choice = await optionsMenu({
          title: music ? 'Delete Menu Music' : 'Delete a Sound Theme',
          anchor: el,
          items: removable.map((p) => ({ id: p.id, label: p.name, hint: p.author, icon: 'trash' })),
        });
        const p = choice && removable.find((x) => x.id === choice.id);
        if (!p) return;
        const both = isUiPack(p) && isMusicPack(p);
        const ok = await confirmDialog({
          title: t('Delete {name}?', { name: p.name }),
          message: both ? 'This pack has both interface sounds and menu music; both are deleted.' : 'You can download it again from the store.',
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await api.removeSoundPack(p.id);
        await loadPacks();
      },
    });
  }
  const install = (from) => async () => {
    const picked = await browseFiles(from === 'folder' ? { title: 'Choose a Sound Pack Folder', mode: 'folder', key: 'sounds' } : { title: 'Choose a Sound Pack', mode: 'file', exts: ['zip'], key: 'sounds' });
    if (!picked) return;
    let p;
    try {
      p = await api.installSoundPack(from, picked);
    } catch (err) {
      pushNotification({
        error: true,
        title: 'Can’t install sound pack',
        body: String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
        icon: 'info',
        kind: 'system',
        template: 'A',
      });
      return;
    }
    if (!p) return;
    await loadPacks();
    await setSetting(isUiPack(p) ? 'soundPack' : 'musicPack', p.id);
  };
  items.push(
    { type: 'action', icon: 'file', label: 'Install from a .zip File…', run: install('zip') },
    { type: 'action', icon: 'folderPlus', label: 'Install from a Folder…', run: install('folder') },
    {
      type: 'note',
      label: music
        ? 'Menu music packs are Steam Deck Audio Loader packs from deckthemes.com. It plays on the home screen once you have picked your profile.'
        : 'Sound themes are Steam Deck Audio Loader packs from deckthemes.com. Sounds a theme leaves out keep the built-in ones.',
    }
  );
  return items;
}

function bluetoothItems() {
  const bt = sys.bt;
  if (!bt) return [{ type: 'header', label: 'Looking for Bluetooth', busy: true }];
  if (!bt.available) {
    return [
      { type: 'info', label: 'Bluetooth', value: 'No adapter found' },
      { type: 'note', label: bt.error || 'Plug in a Bluetooth adapter or turn Bluetooth on in Windows.' },
    ];
  }
  const items = [{ type: 'toggle', label: 'Bluetooth', icon: 'bluetooth', get: () => !!(sys.bt && sys.bt.on), set: (v) => setBluetooth(v) }];
  if (!bt.on) {
    items.push({ type: 'note', label: 'Turn Bluetooth on to use wireless controllers, headphones and speakers.' });
    return items;
  }
  items.push({ type: 'header', label: 'Paired Devices' });
  if (!bt.devices.length) items.push({ type: 'note', label: 'No paired devices yet. Open “Add a Device” to pair one.' });
  for (const d of bt.devices) {
    items.push({
      type: 'action',
      icon: deviceIcon(d),
      label: d.name,
      value: deviceStatus(d),
      valueClass: d.busy ? 'busy' : d.connected ? 'ok' : '',
      run: (el) => deviceMenu(d, el),
    });
  }
  items.push({ type: 'action', icon: 'refresh', label: 'Refresh', run: () => loadBluetooth() });
  return items;
}

function scanItems() {
  if (sys.bt && sys.bt.available && !sys.bt.on) {
    return [{ type: 'note', label: 'Bluetooth is off. Turn it on under “Devices” first.' }];
  }
  const sc = sys.btScan;
  const scanning = !!(sc && sc.scanning);
  const devs = (sc && sc.devices) || [];
  const items = [{ type: 'header', label: scanning ? 'Searching for devices' : 'Nearby devices', busy: scanning }];
  for (const d of devs) {
    items.push({
      type: 'action',
      icon: deviceIcon(d),
      label: d.name,
      value: d.busy || 'Pair',
      valueClass: d.busy ? 'busy' : '',
      run: () => pairDevice(d),
    });
  }
  if (!devs.length) {
    items.push({
      type: 'note',
      label: scanning ? 'Put your device in pairing mode — it will show up here.' : sc && sc.error ? sc.error : 'No devices found. Make sure the device is in pairing mode.',
    });
  }
  items.push({ type: 'action', icon: 'search', label: scanning ? 'Searching…' : 'Search Again', disabled: scanning, run: () => startScan() });
  return items;
}

const NOTIFY_WHEN = [
  { value: 'always', label: 'Always Show' },
  { value: 'notInGame', label: 'Hide During Games' },
  { value: 'never', label: "Don't Show" },
];
const NOTIFY_KINDS = [
  { id: 'discord', label: 'Discord Messages', icon: 'party' },
  { id: 'party', label: 'Party and Voice Chat', icon: 'mic' },
  { id: 'controller', label: 'Controllers', icon: 'gamepad' },
  { id: 'game', label: 'Game Sessions', icon: 'play' },
  { id: 'trophy', label: 'Achievements', icon: 'trophy' },
  { id: 'capture', label: 'Captures', icon: 'fCaptures' },
  { id: 'downloads', label: 'Downloads', icon: 'download' },
  { id: 'library', label: 'Library and Artwork', icon: 'library' },
  { id: 'store', label: 'Store and Wishlist', icon: 'bag' },
  { id: 'system', label: 'System', icon: 'settings' },
];

/* Captures (recording through OBS) ---------------------------------- */
function captureStatus() {
  const c = state.capture;
  if (!c) return { value: 'Checking…', cls: '' };
  if (c.installed === false) return { value: 'OBS Studio is not installed', cls: '' };
  if (!state.settings.captureEnabled) return { value: 'Off', cls: '' };
  if (c.status === 'starting') return { value: 'Starting OBS…', cls: 'busy' };
  if (c.status === 'ready') return { value: c.replay ? t('Keeping the last {n}', { n: lengthLabel(state.settings.captureClipLength) }) : 'Ready', cls: 'ok' };
  if (c.status === 'idle' || c.status === 'off') return { value: 'Starts with your next game', cls: '' };
  return { value: c.error || 'Not available', cls: '' };
}

function lengthLabel(s) {
  s = Number(s) || 60;
  return s >= 60 ? t(s === 60 ? '1 minute' : '{n} minutes', { n: s / 60 }) : t('{n} seconds', { n: s });
}

const loadCapture = () =>
  api
    .captureState()
    .then((s) => {
      state.capture = s;
      emit('capture-state', s);
    })
    .catch(() => {});

function capturesCategory() {
  return {
    id: 'captures',
    label: 'Captures',
    icon: 'fCaptures',
    desc: 'Clips, screenshots and recordings with OBS',
    sections: [
      {
        label: 'Recording',
        onEnter: loadCapture,
        items: () => {
          const st = captureStatus();
          const items = [
            onOff('captureEnabled', 'Record Gameplay', 'OBS Studio runs silently in the background while you play and keeps the last moments ready to save.'),
            { type: 'info', label: 'OBS Studio', value: st.value, valueClass: st.cls },
          ];
          if (state.capture && state.capture.installed === false) {
            items.push({ type: 'action', icon: 'external', label: 'Download OBS Studio', run: () => api.openExternal('https://obsproject.com/download') });
          }
          items.push(
            {
              type: 'choice',
              key: 'captureClipLength',
              label: 'Recent Gameplay Length',
              options: [15, 30, 60, 180, 300, 600].map((v) => ({ value: v, label: lengthLabel(v) })),
            },
            onOff('captureCreateButton', 'Create Button Opens Capture Menu', 'Press the Create button on your controller to open the capture menu.'),
            { type: 'action', icon: 'gallery', label: 'Open Media Gallery', run: () => openGallery() },
            {
              type: 'note',
              label: 'Press the Create button (or Ctrl+Alt+End) in a game to save recent gameplay, take a screenshot or start a recording. The game keeps running. The launcher uses its own OBS profile and scene collection, so your own OBS setup stays as it is. Longer recent gameplay uses more memory.',
            }
          );
          return items;
        },
      },
      {
        label: 'Video',
        items: () => [
          {
            type: 'choice',
            key: 'captureResolution',
            label: 'Resolution',
            options: [
              { value: 0, label: 'Same as Screen' },
              { value: 2160, label: '2160p (4K)' },
              { value: 1440, label: '1440p' },
              { value: 1080, label: '1080p' },
              { value: 720, label: '720p' },
            ],
          },
          { type: 'choice', key: 'captureFps', label: 'Frame Rate', options: [30, 60, 120].map((v) => ({ value: v, label: t('{n} fps', { n: v }) })) },
        ],
      },
      { label: 'Encoder and Quality', items: encoderItems, onEnter: () => loadEncoders() },
      {
        label: 'Audio',
        items: () => [
          onOff('captureGameAudioOnly', 'Game Audio Only', 'Off: everything you hear on the PC is recorded (music, voice chat…).'),
          onOff('captureMic', 'Include Microphone', 'Record your microphone’s audio along with the game’s.'),
        ],
      },
      {
        label: 'Screenshots',
        items: () => [{ type: 'choice', key: 'captureShotFormat', label: 'Screenshot Format', options: [{ value: 'png', label: 'PNG' }, { value: 'jpg', label: 'JPG' }] }],
      },
      {
        label: 'Save Location',
        onEnter: loadCapture,
        items: () => [
          { type: 'info', label: 'Folder', value: (state.capture && state.capture.dir) || '…' },
          {
            type: 'action',
            icon: 'folder',
            label: 'Change Folder…',
            run: async () => {
              const dir = await browseFiles({ title: 'Choose Where Captures Are Saved', mode: 'folder', start: await api.captureDir() });
              if (dir) await api.capturePickDir(dir).then(loadCapture);
            },
          },
          { type: 'action', icon: 'folder', label: 'Open Folder', run: async () => showFolder('Captures', await api.captureDir()) },
        ],
      },
    ],
  };
}

function notificationsCategory() {
  return {
    id: 'notifications',
    label: 'Notifications',
    icon: 'bell',
    desc: 'Pop-ups, and which ones you see when',
    sections: [
      {
        label: 'Pop-Ups',
        items: () => [
          onOff('notifPopups', 'Allow Pop-Up Notifications', 'Show notifications in pop-ups when they arrive.'),
          onOff('notifPreview', 'Show Preview', 'Show a preview of notification details in pop-ups.'),
          {
            type: 'choice',
            key: 'notifDuration',
            label: 'Display Time',
            options: [
              { value: 'short', label: 'Short' },
              { value: 'default', label: 'Default' },
              { value: 'long', label: 'Long' },
              { value: 'xlong', label: 'Extra Long' },
            ],
          },
          {
            type: 'action',
            icon: 'bell',
            label: 'Show a Test Notification',
            run: () => pushNotification({ title: 'PS5 Game Launcher', body: 'This is how notifications look.', icon: 'bell', kind: 'system' }),
          },
          { type: 'note', label: 'Select which pop-ups you want to see, and when you want to see them. While a game is running, pop-ups appear over the game. Everything is still listed under Notifications in the quick menu.' },
          ...NOTIFY_KINDS.map((k) => ({ type: 'choice', key: `notif_${k.id}`, label: k.label, icon: k.icon, options: NOTIFY_WHEN })),
        ],
      },
    ],
  };
}

export function buildSchema(router) {
  const cats = [
    guideCategory(router),
    notificationsCategory(),
    {
      id: 'store',
      label: 'Store',
      icon: 'bag',
      desc: 'Steam and Epic stores, and your wishlist',
      sections: [
        {
          label: 'Wishlist',
          items: () => [
            {
              type: 'toggle',
              label: 'Wishlist Sale Alerts',
              desc: 'When a game on your wishlist goes on sale, or its discount grows, the launcher warns you. Prices are checked only when Home or a store opens — never while a game runs, nothing watches in the background.',
              get: () => state.settings.wishlistAlerts !== false,
              set: (v) => setSetting('wishlistAlerts', v),
            },
            { type: 'info', label: 'Games on Wishlist', value: String(wishlistList().length) },
            { type: 'note', label: 'The wishlist lives in this launcher, for Steam and Epic games together, marked by store. It does not change your Steam or Epic account wishlist. Add games from a store tile’s Options or a game’s page; buying still opens the real store.' },
          ],
        },
        {
          label: 'Downloads',
          items: () => [
            {
              type: 'toggle',
              label: 'Paused Download Notice',
              desc: 'When the launcher starts and a download was left paused — PC turned off, power cut — Home announces it once with its percent, so you can resume it in Downloads where it stopped. It does not repeat every start; only a changed state announces again.',
              get: () => state.settings.pausedDownloadNotice !== false,
              set: (v) => setSetting('pausedDownloadNotice', v),
            },
            { type: 'note', label: 'Paused and queued downloads are remembered across restarts, with their progress and queue order, even with Steam or Epic closed. Finished or cancelled downloads leave the list by themselves. Nothing downloads by itself and nothing watches while you play.' },
          ],
        },
      ],
    },
    {
      id: 'library',
      label: 'Library',
      icon: 'fLibrary',
      desc: 'Game folders, emulators, scanning and artwork',
      sections: [
        {
          label: 'Game Folders',
          onEnter: () => loadSuggestedFolders(),
          items: () => [
            { type: 'header', label: 'Folders searched for games' },
            ...(state.settings.folders || []).map((f) => ({
              type: 'action',
              label: f.split(/[\\/]/).filter(Boolean).pop() || f,
              value: f,
              valueClass: 'path',
              icon: 'folder',
              run: async (el) => {
                await optionsMenu({
                  title: f,
                  anchor: el,
                  items: [
                    { label: 'Rescan Folder', icon: 'refresh', run: () => api.scan() },
                    {
                      label: 'Remove Folder',
                      icon: 'trash',
                      danger: true,
                      run: async () => {
                        if (await confirmDialog({ title: 'Remove this folder?', message: t('Games found in\n{folder}\nwill be removed from the library. No files will be deleted.', { folder: f }), confirmLabel: 'Remove', danger: true })) {
                          await api.removeFolder(f);
                        }
                      },
                    },
                  ],
                });
              },
            })),
            (state.settings.folders || []).length ? null : { type: 'info', label: 'No folders added yet', value: '' },
            ...(suggestedGameFolders(state.settings.folders).length
              ? [
                  { type: 'header', label: 'Suggested folders' },
                  ...suggestedGameFolders(state.settings.folders).map((p) => ({
                    type: 'action',
                    label: t('Add {folder}', { folder: p }),
                    value: p,
                    valueClass: 'path',
                    icon: 'folderPlus',
                    desc:
                      suggestedFoldersExist[p] === false
                        ? 'This folder doesn’t exist on this PC yet.'
                        : suggestedFoldersExist[p]
                          ? 'Found on this PC. Its games join the library right away.'
                          : undefined,
                    run: async () => {
                      if ((await api.fsKind(p).catch(() => null)) !== 'dir') {
                        suggestedFoldersExist = { ...suggestedFoldersExist, [p]: false };
                        emit('settings', 'gameFolders');
                        await infoDialog({
                          title: 'Folder not found',
                          html: escapeHtml(t('{folder} doesn’t exist on this PC yet. Create it first, or add another folder.', { folder: p })),
                        });
                        return;
                      }
                      await api.addFolder(p);
                    },
                  })),
                ]
              : []),
            {
              type: 'action',
              label: 'Add Folder…',
              icon: 'folderPlus',
              run: () => addGameFolder(),
              desc: 'Each sub-folder is one game: its main .exe (or a .bat/.cmd launcher) is detected, and installers are ignored. Shortcuts (.lnk, .url) and programs in the folder itself are detected too.',
            },
            { type: 'action', label: 'Add Games from Files…', icon: 'file', run: () => addGameFiles() },
            {
              type: 'action',
              label: 'Scan Now',
              icon: 'refresh',
              run: () => api.scan(),
              desc: 'Search the stores and these folders again for new games.',
            },
            // Folder games whose program the scan couldn't tell apart:
            // choose it here (or in the game's Options › Manage). The
            // choice is saved and respected on every rescan.
            ...(() => {
              const undecided = state.games.filter((g) => g.source === 'folder' && g.exeNeedsChoice && !g.exeChoice);
              if (!undecided.length) return [];
              return [
                { type: 'header', label: 'Choose the Game Program' },
                {
                  type: 'note',
                  label: 'These games have more than one program in their folder and the scan could not tell which one starts the game. Pick it once; the choice is saved.',
                },
                ...undecided.map((g) => ({
                  type: 'action',
                  label: g.name,
                  icon: 'play',
                  value: String((g.launch && g.launch.target) || g.exe || '').split(/[\\/]/).pop(),
                  desc: g.installDir || undefined,
                  run: (el) => pickGameExe(state.games.find((x) => x.id === g.id) || g, el),
                })),
              ];
            })(),
          ],
        },
        {
          label: 'Scanning',
          items: () => [
            onOff('scanSteam', 'Scan Steam Library', 'Add your installed Steam games to the Game Library.'),
            onOff('steamOwned', 'Show Steam Games That Aren’t Installed', 'Games you own on Steam show in the Game Library, ready to download.'),
            onOff('scanEpic', 'Scan Epic Games Library', 'Add your installed Epic Games to the Game Library.'),
            onOff('epicOwned', 'Show Epic Games That Aren’t Installed', 'Games you own on Epic show in the Game Library, ready to install with the Epic Games Launcher.'),
            onOff('scanXbox', 'Scan Xbox / Microsoft Store Games', 'Add your installed Xbox and Microsoft Store games to the Game Library.'),
            onOff('scanUbisoft', 'Scan Ubisoft Connect Library', 'Add your installed Ubisoft Connect games to the Game Library.'),
            onOff('scanGog', 'Scan GOG Library', 'Add your installed GOG games to the Game Library. No GOG Galaxy or login needed; games you own but have not installed do not show.'),
            onOff('rescanOnStartup', 'Scan for New Games at Startup', 'Look for newly installed games each time the launcher starts.'),
            onOff('steamAutoUpdate', 'Update Steam Games Right Away', 'When a game has an update, the launcher asks Steam to download it straight away instead of on Steam’s schedule.'),
            { type: 'action', label: 'Scan Now', icon: 'refresh', run: () => api.scan() },
            { type: 'header', label: 'Detected' },
            {
              type: 'info',
              label: 'Steam',
              value: state.info.steam
                ? t(state.info.steam.owned ? '{n} installed · {m} to download' : '{n} installed', { n: state.info.steam.count, m: state.info.steam.owned })
                : state.settings.scanSteam ? 'Not found' : 'Off',
            },
            state.info.steam && state.info.steam.ownedError && state.settings.steamOwned !== false
              ? { type: 'note', label: t('Couldn’t read the Steam games you own that aren’t installed: {e}', { e: state.info.steam.ownedError }) }
              : null,
            { type: 'info', label: 'Epic Games', value: state.info.epic ? 'Found' : state.settings.scanEpic ? 'Not found' : 'Off' },
            { type: 'info', label: 'Xbox', value: state.info.xbox ? 'Found' : state.settings.scanXbox !== false ? 'Not found' : 'Off' },
            { type: 'info', label: 'Ubisoft Connect', value: state.info.ubisoft ? 'Found' : state.settings.scanUbisoft !== false ? 'Not found' : 'Off' },
            { type: 'info', label: 'GOG', value: state.info.gog ? 'Found' : state.settings.scanGog !== false ? 'Not found' : 'Off' },
            {
              type: 'action',
              label: 'Restore Removed Games',
              value: state.info.excluded ? `${state.info.excluded}` : 'None',
              disabled: !state.info.excluded,
              run: async () => {
                const n = await api.restoreExcluded();
                await refreshInfo();
                pushNotification({ template: 'A', title: 'Removed games restored', body: t(n === 1 ? '1 entry will show up again.' : '{n} entries will show up again.', { n }), icon: 'refresh' });
              },
            },
          ],
        },
        { label: 'Emulators', items: emulatorItems, onEnter: () => loadEmulators() },
        {
          label: 'Artwork',
          items: () => [
            // This build reaches SteamGridDB by itself; a key of the user's own is optional.
            ...(state.info?.sgdbBuiltin && !state.settings.sgdbKey?.trim()
              ? [{ type: 'note', label: 'SteamGridDB artwork works without a key. Add your own key only if you’d rather use your own SteamGridDB account.' }]
              : []),
            {
              type: 'text',
              key: 'sgdbKey',
              label: 'SteamGridDB API Key',
              secret: true,
              placeholder: 'Paste or type your key',
              after: async (v) => (await import('../ui/sgdbkey.js')).sgdbKeyEntered(v),
            },
            { type: 'action', label: 'Get a SteamGridDB API Key', icon: 'external', run: () => api.openExternal('https://www.steamgriddb.com/profile/preferences/api') },
            {
              type: 'action',
              label: 'Re-download All Artwork',
              icon: 'download',
              run: async () => {
                if (await confirmDialog({ title: 'Re-download all artwork?', message: 'Banners, heroes and logos for every game will be fetched again.', confirmLabel: 'Download' })) api.refreshAll();
              },
            },
            {
              type: 'choice',
              key: 'tileStyle',
              label: 'Tile Artwork',
              options: [
                { value: 'auto', label: 'Automatic' },
                { value: 'hero', label: 'Hero + Logo' },
                { value: 'capsule', label: 'Box Art' },
                { value: 'banner', label: 'Banner' },
                { value: 'grid', label: 'SteamGridDB Square' },
              ],
            },
            {
              type: 'choice',
              key: 'artSource',
              label: 'Preferred Source',
              options: [
                { value: 'steam', label: 'Steam' },
                { value: 'sgdb', label: 'SteamGridDB' },
              ],
            },
          ],
        },
        {
          label: 'Game Pages',
          items: () => [
            onOff('gameTrailers', 'Game Trailers', 'A Watch Video button on a game’s page. The trailer only loads and plays when you press it.'),
            { type: 'range', key: 'trailerVolume', label: 'Trailer Volume', desc: 'While a trailer plays, up and down on the pad change its volume.', min: 0, max: 100, step: 10, unit: '%' },
          ],
        },
      ],
    },
    {
      id: 'home',
      label: 'Home Screen',
      icon: 'fHome',
      desc: 'Carousel, Explore cards, clock and store tiles',
      sections: [
        {
          label: 'Layout',
          items: () => [
            {
              type: 'choice',
              key: 'homeCount',
              label: 'Games on Home',
              options: [6, 8, 10, 12, 15, 20, 30].map((n) => ({ value: n, label: String(n) })),
            },
            {
              type: 'choice',
              key: 'homeSort',
              label: 'Order',
              options: [
                { value: 'recent', label: 'Recently Played' },
                { value: 'favorites', label: 'Favorites First' },
                { value: 'added', label: 'Recently Added' },
                { value: 'name', label: 'Alphabetical' },
                { value: 'playtime', label: 'Most Played' },
              ],
            },
            onOff('homeUninstalled', 'Show Games That Aren’t Installed on Home', 'Games you own but haven’t installed can appear in the Home carousel, with a download badge. The order and number of games above still apply.'),
            onOff('homeStore', 'Show Steam Store', 'A Steam Store tile next to Explore, as the PS5 has PlayStation Store. Pictures in the store are streamed from Steam, not saved.'),
            onOff('homeEpicStore', 'Show Epic Games Store', 'An Epic Games Store tile next to the Steam Store. It loads only when opened; nothing runs in the background.'),
          ],
        },
        {
          label: 'Explore Cards',
          items: () => [
            {
              type: 'choice',
              key: 'exploreDirection',
              label: 'Explore Card Direction',
              options: [
                { value: 'side', label: 'Sideways' },
                { value: 'grid', label: 'Grid (Wraps to the Next Row)' },
              ],
            },
            onOff('exploreNews', 'What’s New Card', 'The What’s New card in Explore, with a featured game from the launcher’s own Steam Store.'),
            onOff('exploreGameNews', 'Game News Card', 'The Game News card in Explore: real news about games in general, including ones you do not own. L1 / R1 walks through it.'),
            onOff('exploreMostPlayed', 'Most Played Card', 'The big Most Played card in Explore, with L1 / R1 to walk through your games by play time.'),
            onOff('exploreYearReview', 'Year Review Card', 'The Year Review card in Explore: hours played, your most played game, achievements unlocked and how many games entered the library. It is worked out only when you open it; nothing runs in the background. Turn it off here after you have seen it.'),
            onOff('explorePc', 'This PC Card', 'The This PC card in Explore, with your processor, graphics card, memory and system.'),
            onOff('exploreFriends', 'Friends Card', 'The Friends card in Explore.'),
            onOff('exploreDownloads', 'Downloads Card', 'The Downloads card in Explore, with the current download and its progress.'),
            onOff('exploreStorage', 'Storage Card', 'The storage card in Explore, with free space on your drives.'),
            onOff('exploreRecent', 'Recently Played Card', 'The Recently Played card in Explore.'),
            onOff('explorePad', 'Controller Card', 'The controller card in Explore, with battery and connection.'),
            onOff('exploreCaptures', 'Captures Card', 'The Captures card in Explore, with your screenshots and clips.'),
            onOff('exploreAutoCards', 'Cards Pass by Themselves', 'What’s New, Game News and Most Played advance on their own in Explore. They only move while Explore is in front with no game running, and L1 / R1 holds a card still for a while.'),
          ],
        },
        {
          label: 'Clock',
          items: () => [
            onOff('showClock', 'Show Clock', 'Show the time at the top right of the home screen.'), onOff('clock24', '24-Hour Clock', 'Show the time in 24-hour format.'),
            {
              type: 'choice',
              key: 'clockPosition',
              label: 'Clock Position',
              icon: 'clock',
              options: [
                { value: 'after', label: 'After the Buttons' },
                { value: 'before', label: 'Before the Buttons' },
              ],
            },
            onOff('showDate', 'Show Date', 'Show the date beside the clock at the top, like “Mon, Dec 14”.'),
          ],
        },
      ],
    },
    {
      id: 'sound',
      label: 'Sound',
      icon: 'fSound',
      desc: 'Volume, microphone, output device and interface sounds',
      sections: [
        {
          label: 'Volume',
          items: () =>
            sys.volume === null
              ? [{ type: 'info', label: 'System volume', value: 'Not available' }]
              : [
                  { type: 'header', label: 'Windows' },
                  { type: 'range', label: 'System Volume', min: 0, max: 100, step: 2, unit: '%', get: () => sys.volume, set: (v) => setVolume(v) },
                  { type: 'toggle', label: 'Mute', desc: 'Mute all sound on this PC.', get: () => sys.muted, set: (v) => setMute(v) },
                ],
        },
        // The PS5's tab and switch names: Microphone, Audio Output, Sound Effects, Home Screen Music.
        { label: 'Audio Output', items: outputItems, onEnter: () => loadOutputs() },
        { label: 'Microphone', items: inputItems, onEnter: () => loadInputs() },
        { label: 'Sound Effects', items: () => packChoiceItems('ui'), onEnter: () => loadPacks() },
        { label: 'Home Screen Music', items: () => packChoiceItems('music'), onEnter: () => loadPacks() },
        { label: 'Game Theme Music', items: themeMusicItems, onEnter: () => loadYtdlp() },
      ],
    },
    capturesCategory(),
    {
      id: 'screen',
      label: 'Screen and Video',
      icon: 'fScreen',
      desc: 'Brightness, HDR and full screen',
      sections: [
        {
          label: 'Display',
          items: () => [
            ...hdrDisplays().map((d, _i, all) => ({
              type: 'toggle',
              icon: 'display',
              label: all.length > 1 ? t('HDR · {name}', { name: d.name || t('Display {n}', { n: d.index + 1 }) }) : 'HDR',
              get: () => !!(sys.hdr[d.index] && sys.hdr[d.index].on),
              set: (v) => setHdr(d.index, v),
            })),
            sys.hdr && sys.hdr.length && !hdrDisplays().length ? { type: 'info', icon: 'display', label: 'HDR', value: 'Not supported by this display' } : null,
            sys.nightLight === null
              ? null
              : { type: 'toggle', icon: 'nightLight', label: 'Night Light', desc: 'Show warmer colors on your display to reduce blue light.', get: () => !!sys.nightLight, set: (v) => setNightLight(v) },
            onOff('fullscreen', 'Full Screen', 'Press F11 at any time to toggle full screen.'),
            onOff('hardwareAcceleration', 'Hardware Acceleration', 'Use GPU acceleration when available. Fully close and reopen the launcher after changing this setting.'),
            {
              type: 'action',
              label: 'Launcher GPU',
              run: chooseLauncherGpu,
              desc: 'Fully close and reopen the launcher after changing Hardware Acceleration or Launcher GPU. Windows selects the adapter for each GPU preference.',
            },
          ],
        },
        {
          label: 'Brightness',
          items: () => {
            if (sys.displays === null) return [{ type: 'info', label: 'Looking for displays…', value: '' }];
            if (!sys.displays.length) {
              return [
                {
                  type: 'info',
                  label: 'Brightness control',
                  value: 'Not supported',
                  desc: 'No display answered over DDC/CI. Turn on “DDC/CI” in your monitor’s on-screen menu, then reopen this page.',
                },
              ];
            }
            const many = sys.displays.length > 1;
            const ddc = 'Brightness is set on the monitor itself over DDC/CI, the same as its own buttons.';
            return [
              many
                ? {
                    type: 'range',
                    label: 'All Displays',
                    icon: 'sun',
                    min: 0,
                    max: 100,
                    step: 5,
                    unit: '%',
                    get: () => Math.round(sys.displays.reduce((a, d) => a + d.percent, 0) / sys.displays.length),
                    set: (v) => setBrightness(-1, v),
                    desc: ddc,
                  }
                : null,
              ...sys.displays.map((d, i) => ({
                type: 'range',
                label: many ? d.name || `Display ${i + 1}` : 'Brightness',
                icon: many ? 'display' : 'sun',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
                get: () => (sys.displays[i] ? sys.displays[i].percent : 0),
                set: (v) => setBrightness(i, v),
                desc: ddc,
              })),
            ];
          },
        },
      ],
    },
    {
      id: 'accessories',
      label: 'Accessories',
      icon: 'fAccessories',
      desc: 'Controllers, Bluetooth and shortcuts',
      sections: [
        {
          label: 'Controllers',
          items: () => {
            // With passthrough on the launcher doesn't use the browser's controller list (see input.js):
            // DualSense controllers come from the helper then.
            const pads = connectedPads().map((p) => ({ label: p.id.replace(/\s*\(.*\)\s*$/, '') || 'Gamepad', value: p.kind === 'ps' ? 'PlayStation' : 'Xbox / XInput' }));
            // With passthrough the helper reads them all: its list (Xbox pads too).
            const ds = state.dualsense || [];
            if (!pads.length) for (const p of ds) pads.push({ label: modelName(p), value: p.model === 'xbox' ? 'Xbox / XInput' : 'PlayStation' });
            // Xbox / XInput controllers' batteries (the helper: GameInput, else XInput).
            const xbox = ds.filter((p) => p.model === 'xbox');
            return [
              { type: 'header', label: 'Connected' },
              ...(pads.length ? pads.map((p) => ({ type: 'info', label: p.label, value: p.value })) : [{ type: 'info', label: 'No controllers detected', value: 'Press a button' }]),
              ...(xbox.length ? [{ type: 'header', label: 'Battery Level' }, ...xbox.map((p) => ({ type: 'info', label: modelName(p), value: typeof p.battery === 'number' ? `${batteryText(p)} · ${t(powerLabel(p))}` : t(powerLabel(p)) }))] : []),
              ...(xbox.some((p) => p.power === 'notReported')
                ? [{ type: 'note', label: 'A controller connected through Xbox emulation (such as DS4Windows) does not report its battery this way, so no level is shown for it. A DualShock 4 the launcher can see directly shows its real battery under PlayStation Controller.' }]
                : []),
              {
                type: 'choice',
                key: 'prompts',
                label: 'Button Prompts',
                options: [
                  { value: 'auto', label: 'Automatic' },
                  { value: 'xbox', label: 'Xbox' },
                  { value: 'ps', label: 'PlayStation' },
                  { value: 'keyboard', label: 'Keyboard' },
                ],
              },
              {
                type: 'choice',
                key: 'stickDeadzone',
                label: 'Stick Dead Zone',
                options: [
                  { value: 'small', label: 'Small' },
                  { value: 'normal', label: 'Normal' },
                  { value: 'large', label: 'Large' },
                ],
                desc: 'How far the left stick travels before it moves in the launcher. It does not change games: with DS4Windows, button remapping and stick curves for games stay in DS4Windows itself.',
              },
              onOff('showControllerBattery', 'Show Controller Battery', 'Show the controller battery level on Home and in the quick menu, when the controller reports it.'),
              onOff('vibration', 'Vibration', 'Get feedback through vibrations on your controller while navigating the launcher.'),
              {
                type: 'choice',
                key: 'vibrationIntensity',
                label: 'Vibration Intensity',
                options: [
                  { value: 'strong', label: 'Strong' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'weak', label: 'Weak' },
                ],
                desc: 'How strong the vibration and the DualSense’s haptic feedback are in the launcher. With Block Controller in Games on, games get the same.',
              },
            ];
          },
        },
        { label: 'PlayStation Controller', items: dualsenseItems, onEnter: () => refreshDualsense() },
        { label: 'Bluetooth', items: bluetoothItems, onEnter: () => loadBluetooth() },
        { label: 'Add a Device', items: scanItems, onEnter: () => startScan(), onLeave: () => stopScan() },
        {
          label: 'Shortcuts',
          items: () => [
            { type: 'header', label: 'Controller' },
            { type: 'info', label: 'Quick Menu', value: 'Guide / PS button' },
            { type: 'info', label: 'Emergency Return to the Launcher', value: 'Hold L1 + R1 + Options for 2 seconds', desc: 'For a game where neither the quick menu nor the Xbox windows show: hold L1, R1 and Options together for two seconds and the launcher comes back to the front. The game is not closed.' },
            { type: 'info', label: 'Emergency Force-Close', value: 'Hold L1 + R1 + Share for 3 seconds', desc: 'If even that does not take the screen back: hold L1, R1 and Share together for three seconds and the game is closed by force and the launcher comes back to the front. Unsaved progress is lost. Apps like DS4Windows and MSI Afterburner are never closed.' },
            { type: 'info', label: 'Options', value: 'Menu / Options button' },
            { type: 'info', label: 'Switch Tabs', value: 'LB / RB' },
            { type: 'header', label: 'Keyboard' },
            { type: 'info', label: 'Quick Menu', value: 'Home or F1' },
            { type: 'info', label: 'Options', value: 'O' },
            { type: 'info', label: 'Search', value: 'S' },
            { type: 'info', label: 'Full Screen', value: 'F11' },
          ],
        },
      ],
    },
    {
      id: 'appearance',
      label: 'Appearance',
      icon: 'appearance',
      desc: 'Design and background',
      sections: [
        {
          label: 'Design',
          items: () => [
            {
              type: 'action',
              label: 'Design…',
              icon: 'sparkle',
              value: designLabel(),
              desc: 'Pick a PlayStation generation design, as in the PS5’s 30th Anniversary update, or a game theme with its official key art standing still behind Home — chosen by seeing each theme, not by name. It also changes the background light and the colours. Sound effects stay as set in Sound › Sound Effects.',
              run: () => openDesignPicker(),
            },
            // With a design picked: what else it may change.
            ...(appearance() === 'ps5'
              ? []
              : [
                  onOff('designFocus', 'Design Colours on Focus and Menus', 'Also colour the focus, its glint, and menus such as a game’s Options in the design’s colours. The PS5 keeps these as in its own design.'),
                  { ...onOff('designBanner', 'Design Art on Home', 'Show the design’s band across the top of Home, behind the tiles and the game’s art.'), get: designBannerOn, set: (v) => setSetting('designBanner', v) },
                ]),
            onOff('themeIcons', 'Theme Icons', 'With a game theme on, the icons at the top (search, settings, profile) and in the quick menu take the theme’s colour and shape — a pixel gear on Minecraft, a neon cut on Cyberpunk. Turn it off to keep the original icons; the theme, art and effect stay.'),
          ],
        },
        {
          label: 'Background',
          items: () => [
            {
              type: 'action',
              label: 'Home Background',
              icon: 'image',
              value: customBackgroundLabel(),
              desc: 'Your own picture behind Home’s first screen, in place of the theme’s art, with the theme effect still over it. Choose by seeing it: wallpapers from your library games, the Explore wallpapers, official Steam background art, a SteamGridDB search, or an image file on this PC. A selected game’s own art still shows on its tile. Back to Default returns to the theme’s background.',
              run: (el) => chooseCustomBackground(el),
            },
            {
              type: 'choice',
              key: 'background',
              label: 'Theme Background',
              options: [
                { value: 'animated', label: 'Animated' },
                { value: 'static', label: 'Static' },
                { value: 'off', label: 'Black' },
              ],
            },
            // The PS5's Welcome Hub backgrounds, when this copy has them (scripts/ps5-backgrounds.js).
            ...(exploreBackgroundList().length
              ? [
                  {
                    type: 'action',
                    label: 'Explore Background…',
                    icon: 'image',
                    value: exploreBackgroundLabel(),
                    desc: 'Shown behind Explore on Home, as on the PS5 — chosen by seeing each wallpaper, with a big preview.',
                    run: () => openWallpaperPicker('explore'),
                  },
                ]
              : []),
            {
              type: 'choice',
              key: 'themeEffect',
              label: 'Theme Effect',
              icon: 'sparkle',
              options: [
                { value: 'auto', label: 'Automatic (each game)' },
                { value: 'leaves', label: 'Leaves' },
                { value: 'maple', label: 'Maple Leaves' },
                { value: 'goldleaves', label: 'Golden Leaves' },
                { value: 'snow', label: 'Snow' },
                { value: 'rain', label: 'Rain' },
                { value: 'neonrain', label: 'Neon Rain' },
                { value: 'confetti', label: 'Confetti' },
                { value: 'petals', label: 'Petals' },
                { value: 'embers', label: 'Embers' },
                { value: 'sparks', label: 'Sparks' },
                { value: 'golddust', label: 'Golden Dust' },
                { value: 'fireflies', label: 'Fireflies' },
                { value: 'spores', label: 'Spores' },
                { value: 'stars', label: 'Stars' },
                { value: 'pixels', label: 'Pixels' },
                { value: 'ps3', label: 'PS3 Waves' },
                { value: 'ps4', label: 'PS4 Particles' },
                { value: 'ps5', label: 'PS5 Light' },
                { value: 'ps5fx', label: 'PS5 Effect' },
                { value: 'waves2', label: 'Double Waves' },
                { value: 'vwaves', label: 'Vertical Waves' },
                { value: 'grid', label: 'Light Grid' },
                { value: 'rings', label: 'Light Rings' },
                { value: 'beams', label: 'Light Beams' },
                { value: 'xbeams', label: 'Crossed Beams' },
                { value: 'fanbeams', label: 'Beam Fan' },
                { value: 'aurora', label: 'Aurora Waves' },
                { value: 'vortex', label: 'Spiral Waves' },
                { value: 'sonar', label: 'Sonar Waves' },
                { value: 'fireworks', label: 'Colored Fireworks' },
                { value: 'off', label: 'Off' },
              ],
              desc: 'A moving effect over the background, like the dynamic themes of the PS3, PS4 and PS5. Automatic follows the selected game: snow for God of War, rain for Breakpoint, petals for Forza, graphite waves for dark games like Limbo, and every other game gets an effect of its own. The console effects (waves, particles, light, grid, rings, beams, aurora, spiral, sonar) follow the game colours even picked by hand; the natural ones (leaves, snow, rain…) keep their own colours with any design. PS5 Effect is the console’s own background particles — golden and blue flakes rising out of focus — over any theme or background, in the selected game’s colours on Automatic, or the Effect Colour you pick. It pauses while a game is running.',
            },
            {
              type: 'choice',
              key: 'themeEffectColor',
              label: 'Effect Colour',
              icon: 'palette',
              options: [
                { value: 'auto', label: 'Automatic (game colours)' },
                { value: 'white', label: 'White' },
                { value: 'gold', label: 'Gold' },
                { value: 'blue', label: 'Blue' },
                { value: 'red', label: 'Red' },
                { value: 'green', label: 'Green' },
                { value: 'pink', label: 'Pink' },
                { value: 'purple', label: 'Purple' },
                { value: 'orange', label: 'Orange' },
                { value: 'cyan', label: 'Cyan' },
                { value: 'turquoise', label: 'Turquoise' },
                { value: 'lilac', label: 'Lilac' },
                { value: 'silver', label: 'Silver' },
                { value: 'copper', label: 'Copper' },
                { value: 'black', label: 'Black (graphite)' },
              ],
              desc: 'Tint the theme effect — particles, waves or light — in one colour, keeping its shape and motion. Automatic keeps each game’s natural colours.',
            },
            onOff('newYearSalvo', 'New Year Fireworks Salvo', 'At midnight from December 31 to January 1, a bigger colored fireworks salvo and “Happy New Year” on Home, once per turn of the year. It only fires with the launcher open on Home at midnight; if you are playing, nothing interrupts the game and the message waits for your return to Home that day. The New Year theme stays in the theme list all year, and its everyday fireworks are the Theme Effect above — Off there turns them off.'),
            {
              type: 'choice',
              key: 'backgroundMotion',
              label: 'Background Motion',
              icon: 'image',
              options: [
                { value: 'off', label: 'Off' },
                { value: 'slow', label: 'Slow' },
                { value: 'normal', label: 'Normal' },
              ],
              desc: 'A gentle zoom and drift over the theme or selected game art, like a living wallpaper. Slow barely moves; Normal is a little more noticeable. Off keeps the picture perfectly still. Reduce Motion always wins.',
            },
            {
              type: 'choice',
              key: 'themeQuality',
              label: 'Background Quality',
              icon: 'image',
              options: [
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' },
                { value: 'original', label: 'Original' },
              ],
              desc: 'How sharp the background art is. High uses the 3840-pixel official art and is the best balance. Original keeps every pixel and uses more memory. Low and Medium are lighter on the processor.',
            },
          ],
        },
        {
          label: 'Interface',
          items: () => [
            {
              type: 'choice',
              key: 'font',
              label: 'Font',
              icon: 'palette',
              options: [
                { value: 'system', label: 'Segoe UI (Windows)' },
                { value: 'sst', label: 'SST (PlayStation)' },
              ],
            },
            {
              type: 'choice',
              key: 'uiScale',
              label: 'Interface Size',
              options: [80, 90, 100, 110, 125].map((n) => ({ value: n, label: `${n}%` })),
            },
            {
              type: 'choice',
              key: 'qmStyle',
              label: 'Quick Menu Style',
              icon: 'guide',
              get: () => sanitizeQuickMenuStyle(state.settings.qmStyle),
              options: [
                { value: 'classic', label: 'Classic' },
                { value: 'panel', label: 'New Panel' },
                { value: 'info', label: 'New Panel With Information' },
              ],
              desc: 'Classic is the quick menu as it has always been. New Panel puts Home, the running game, Controllers, Notifications and Power in a large row, with the other shortcuts grouped below and the usual cards and panels. New Panel With Information adds an information centre — game updates, free games in the menu only, downloads, achievements, friends online, news and free space — read when the menu opens, never watched while you play. Customize order and hidden shortcuts are separate for each style: changing one style does not change the others, and a style you have not customized yet starts from your current order and hidden shortcuts.',
            },
            onOff('reduceMotion', 'Reduce Motion'),          ],
        },
      ],
    },
    {
      id: 'games',
      label: 'Games',
      icon: 'gamepad',
      desc: 'Launching, the quick menu over games and performance',
      sections: [
        {
          label: 'Game Launch',
          items: () => [
            {
              type: 'choice',
              key: 'onLaunch',
              label: 'When a Game Starts',
              options: [
                { value: 'minimize', label: 'Minimize Launcher' },
                { value: 'stay', label: 'Keep Launcher Open' },
                { value: 'close', label: 'Close Launcher' },
              ],
            },
            onOff('restoreOnExit', 'Return to Launcher When Game Closes', 'When you close a game, the launcher comes back to the front.'),
            onOff('pauseDownloadsWhilePlaying', 'Pause Downloads While Playing', 'Before a game opens, pause Steam downloads and downloads running through the launcher, and resume them by themselves when the game closes. Steam restarts in the background to pause, so opening can take a little longer. The Epic Games Launcher does not let other programs pause its downloads, so an Epic download keeps going (and Epic stays open).'),
            onOff('closeUnusedStoresOnLaunch', 'Close Unused Stores When a Game Starts', 'After a game starts, close the other store apps to free memory and processor. The game’s own store stays open. Known Steam and Epic downloads are protected; downloads inside Ubisoft Connect or the EA App cannot be detected, so leave this off while they are downloading. Local shortcuts keep Steam and the EA App open, because a shortcut may depend on them.'),
            onOff('minimizeSteamOnGameStart', 'Minimize Steam When a Game Starts', 'When a game starts, Steam’s window is minimized instead of staying in front. Steam keeps running hidden, so the game never closes with it.'),
            onOff('preferDirect', 'Start Games Directly', 'Xbox games always start directly, without the Xbox app. Steam starts hidden in the tray and Epic in silent mode, so no store window opens. With Start Games Directly on, Epic games that run offline start from their own executable without the Epic launcher. Online games still need their store for sign-in. Change it per game in its Options › Launch Method.'),
            { type: 'note', label: 'Play time is tracked for games started directly from an executable. Steam play time is read from your Steam client.' },
          ],
        },
        {
          label: 'In-Game Overlay',
          items: () => [
            onOff('overlay', 'Quick Menu Over Games', 'Press the Guide / PS button while playing to open the quick menu on top of the game. It is a separate window, so nothing is injected into the game. It shows over borderless and most full-screen games; games running in exclusive full screen may minimize while it is open.'),
            onOff('overlayHotkey', 'Keyboard Shortcut (Ctrl+Alt+Home)', 'Ctrl+Alt+Home works as the PS button, and Ctrl+Alt+End as the Create button.'),
            { type: 'info', label: 'Emergency Return to the Launcher', value: 'Hold L1 + R1 + Options for 2 seconds', desc: 'For a game where neither the quick menu nor the Xbox windows show: hold L1, R1 and Options together for two seconds and the launcher comes back to the front. The game is not closed.' },
            { type: 'info', label: 'Emergency Force-Close', value: 'Hold L1 + R1 + Share for 3 seconds', desc: 'If even that does not take the screen back: hold L1, R1 and Share together for three seconds and the game is closed by force and the launcher comes back to the front. Unsaved progress is lost. Apps like DS4Windows and MSI Afterburner are never closed.' },
            onOff('pauseGames', 'Pause Game While Menus Are Open', 'Pausing keeps your button presses from reaching the game while the quick menu or home screen is in front. Games with anti-cheat are never paused (nothing touches them), and neither are games connected to a server, since pausing would disconnect them. Change it per game in its Options › Pause in Menus.'),
            onOff('freezeGameOnQuickMenu', 'Freeze the Game When the Quick Menu Opens', 'Opening the quick menu freezes the game itself, so it stops behind the menu instead of running on, and it unfreezes when you close the menu, go back to the game or close the game — it is never left frozen. Games with anti-cheat are never frozen, and a game set to Never in its Options › Pause in Menus stays as you set it. An online game can disconnect while frozen; turn this off for those. Apps are never frozen.'),
            {
              type: 'toggle',
              label: 'Block Controller in Games While Menus Are Open',
              get: () => !!state.settings.controllerPassthrough,
              set: async (v) => {
                // The controller reconnects once either way, which takes a moment.
                pushNotification({ title: v ? 'Setting up your controller…' : 'Switching back to your controller…', body: 'It reconnects in a moment. Wait a few seconds before pressing buttons.', icon: 'gamepad', kind: 'controller' });
                await setSetting('controllerPassthrough', v);
              },
            },
            ...passthroughItems(),
          ],
        },
        {
          label: 'Performance',
          items: () => [
            onOff('performanceMode', 'Performance Mode', 'Free the processor for the game: close the other stores, pause downloads that can be paused, give the game high priority and use the High performance power plan while it runs. Everything is put back when the game closes, and tools in Apps, like DS4Windows and MSI Afterburner, are never closed. If any part fails, the game still opens.'),
            onOff('msiOsd', 'MSI Information on the Game Screen', 'In a running game, the Quick Menu game panel gains MSI Information: turn the MSI Afterburner overlay (FPS, temperatures and usage) on or off on that game screen alone, without leaving the game, remembered per game. It uses RivaTuner Statistics Server, which comes with MSI Afterburner and already draws that overlay, so nothing new runs in the background while you play. If MSI Afterburner is closed, the panel says so — without it there are no temperatures to show — and if RTSS is not installed or not running, nothing changes.'),
            onOff('fpsLimiter', 'FPS Limit in the Quick Menu', 'In a running game, the Quick Menu game panel gains an FPS limit for that game alone: Off, 30, 45, 60, 90, 120 or fine adjustment one by one, with the current FPS beside it. It uses RivaTuner Statistics Server, which comes with MSI Afterburner, and changes the limit without leaving the game. Nothing runs in the background while you play: RTSS holds the limit, and the launcher only reads the current FPS while the panel is open. If RTSS is not installed or not running, the panel says so and nothing changes. The limit is remembered per game.'),
            ...rtssProfilesItems(),
            ...(state.settings.performanceMode ? [
              onOff('performanceCloseStores', 'Close the Other Stores', 'After the game starts, close the other store apps. The game’s own store stays open, and local shortcuts keep Steam and the EA App open. A store with a known download that could not be paused stays open too; downloads inside Ubisoft Connect or the EA App cannot be detected.'),
              onOff('performancePauseDownloads', 'Pause Downloads', 'Before the game opens, pause Steam downloads (Steam restarts in the background, so opening can take a little longer) and downloads running through the launcher. The Epic Games Launcher does not let downloads be paused from outside, so an Epic download keeps Epic open instead. Paused downloads stay paused until you resume them.'),
              onOff('performanceHighPriority', 'High Game Priority', 'While you play, Windows gives the game high processor priority. It goes back to normal when the game closes or when you return to the launcher. Games with anti-cheat are left alone.'),
              onOff('performancePowerPlan', 'High Performance Power Plan', 'While a game runs, Windows uses the High performance power plan. Your previous plan comes back when the game closes.'),
            ] : []),
          ],
        },
      ],
    },
    {
      id: 'system',
      label: 'System',
      icon: 'fSystem',
      desc: 'Software, language, startup and debug',
      sections: [
        { label: 'System Software', items: updateItems, onEnter: () => loadUpdate() },
        { label: 'Wi-Fi', items: wifiItems, onEnter: () => loadWifi() },
        { label: 'Connection', items: connectionItems },
        { label: 'Console System', items: consoleSystemItems, onEnter: () => loadConsoleSystem() },
        {
          label: 'Language',
          items: () => [
            {
              type: 'choice',
              key: 'language',
              label: 'Language',
              icon: 'globe',
              options: LANGUAGES,
              desc: 'The interface reloads in the new language. Game names and descriptions stay as they come from the store.',
            },
          ],
        },
        {
          label: 'Startup',
          items: () => [
            onOff('startupScreen', 'Startup Screen', 'The opening every time: black, the small health notice, sparse golden dust, then the launcher’s mark in a luminous ring with “Press the PS button on your controller.” — only that button goes on — then it fades to near black into the profile select over the same dark backdrop, and Home builds in. Turn it off to open straight on Home. Reduce Motion skips the animation and goes straight to the profile.'),
            onOff('launchAtStartup', 'Start with Windows', 'Start the launcher when you sign in to Windows.'),
            onOff('coldBoot', 'Cold Boot Animation', 'When Windows starts the launcher, play the PS5’s start-up: its particles and light, then “Press the PS button on your controller.” Opening the launcher yourself goes straight in.'),
            onOff('welcomeScreen', 'Show Welcome Screen', 'Choose a user each time the launcher starts.'),
            { type: 'action', icon: 'restart', label: 'Run Setup Again', run: async () => (await import('./setup.js')).runSetup() },
          ],
        },
        {
          label: 'Debug',
          items: () => [
            onOff('debugMode', 'Debug Mode', 'Records how smoothly the launcher runs (every frame, button presses, CPU and GPU use), so a hitch can be looked into afterwards without making it happen again. Right after a hitch, press F8 or both stick buttons (L3 + R3) to save a report of the last 30 seconds. Recording costs a little CPU. The next time the launcher starts, it also opens a debugging port that only programs on this PC can reach.'),
            state.settings.debugMode ? onOff('debugHud', 'Performance Overlay', 'Frame rate, the slowest frames, and CPU and GPU use in the top-left corner.') : null,
            state.settings.debugMode ? onOff('debugTrace', 'Record Chromium Trace', 'Also keeps a full trace of the last 20 seconds or so (rendering, GPU and compositing) and saves it with each report. Uses about 100 MB more memory and some CPU. Works after a restart with Debug Mode on.') : null,
            { type: 'action', icon: 'folder', label: 'Open Debug Logs', run: () => api.debugOpenFolder() },
          ],
        },
      ],
    },
    {
      id: 'users',
      label: 'Users and Accounts',
      icon: 'fUsers',
      desc: 'Profile name and avatar',
      sections: [
        {
          label: 'Profile',
          items: () => [
            { type: 'text', key: 'profileName', label: 'Profile Name' },
            onOff('profileLevel', 'Profile Level', 'Your level beside your avatar and profile name, from hours played and achievements unlocked. It is calculated when the profile shows; nothing runs while you play.'),
            { type: 'info', label: 'Level', value: (() => { const p = profileLevel(gamesIn('game').reduce((n, g) => n + playtimeOf(g), 0), achievementsUnlockedTotal()); return `Level ${p.level} · ${p.hours}h · ${p.unlocked}`; })() },
            {
              type: 'action',
              label: 'Profile Picture…',
              icon: 'image',
              desc: 'Choose by seeing it: characters and covers from the games in your library, classics drawn by the launcher, or a picture file of your own. Confirm applies, Back cancels.',
              run: () => openProfilePicturePicker(activeProfileId()),
            },
            { type: 'note', label: 'Add more users, or switch between them, on the welcome screen when the launcher starts.' },
          ],
        },
        {
          label: 'Avatar',
          items: () => [
            onOff('avatar3d', 'Avatar', 'Your avatar stands on Home and the welcome screen, beside your name. Off, it is gone from everywhere and nothing loads. The saved avatar shows even without internet; dressing it in the editor needs a connection.'),
            onOff('avatarReactions', 'Avatar Reactions', 'His animations run by themselves with the avatar project’s own clips: on a game the main one matches it — football on FC, driving on a racing game, the lightsaber on Star Wars — with the game’s prop online and the saved animation offline. He also celebrates downloads and achievements, looks at the Explore cards, and gets bored or falls asleep when left alone. Off, he just stands there; LT, RT, X and triangle still work.'),
            onOff('avatarOnBoot', 'Avatar on Start-Up', 'Show the avatar while the launcher opens, on the profile select screen too. Off, he only appears on Home, so that screen stays clean.'),
            {
              type: 'choice',
              key: 'avatarWhere',
              label: 'Where the Avatar Appears',
              desc: 'On the main tab and the Steam and Epic stores, or on every tab — Games and Apps too.',
              options: [
                { value: 'main', label: 'Main, Steam and Epic' },
                { value: 'all', label: 'All Tabs' },
              ],
            },
            {
              type: 'action',
              label: 'Edit Avatar…',
              icon: 'image',
              run: async () => (await import('../ui/sonaeditor.js')).openAvatarEditor(),
            },
            { type: 'note', label: `${SONA_CREDIT} — https://360sona.com` },
          ],
        },
        {
          label: 'Social',
          items: () => [
            {
              type: 'choice',
              key: 'socialStartTab',
              label: 'Friends and Messages Opens On',
              desc: 'Friends and Messages opens on the launcher’s own list — Steam friends, Discord conversations and servers, easy on the pad. Choosing a conversation opens that conversation’s web page inside the launcher, where reading and writing by text works; sign in once and the session stays saved on this PC. Going back closes the page for good, and outside this screen no Steam or Discord app stays open behind and nothing runs in the background. While a conversation page is open it weighs like a browser tab; with a game running it does not exist at all.',
              options: [
                { value: 'discord', label: 'Discord' },
                { value: 'steam', label: 'Steam' },
              ],
            },
            {
              type: 'choice',
              key: 'socialPointerSpeed',
              label: 'Pointer Speed in Conversations',
              desc: 'How fast the right stick moves the pointer in a conversation’s web page. It was too fast to aim with on the TV, so every choice here is slower than before.',
              options: [
                { value: 'slow', label: 'Slow' },
                { value: 'normal', label: 'Normal' },
                { value: 'fast', label: 'Fast' },
              ],
            },
            onOff('discordWithSocialScreen', 'Open and Close Discord With the Social Screen', 'Entering Friends and Messages opens Discord minimized, if it is installed and not already running, so the list of conversations and servers fills by itself; leaving the screen — or starting a game — closes it again, so nothing stays open behind and nothing weighs on the game. A Discord you opened yourself is never closed, only the one the launcher opened. Without Discord installed nothing changes: the web page works as before. The list itself still needs Discord connected once in Settings › Discord.'),
            {
              type: 'action',
              icon: 'close',
              label: 'Sign Out of Discord Web',
              run: async () => {
                if (!(await confirmDialog({ title: 'Sign out of Discord Web?', message: 'The saved Discord session on this PC is erased. Next time Friends and Messages asks you to sign in again.', confirmLabel: 'Sign Out', danger: true }))) return;
                const { clearSocialSession } = await import('../ui/social.js');
                pushNotification({ title: (await clearSocialSession('discord')) ? 'Signed out of Discord Web' : 'Couldn’t sign out of Discord Web' });
              },
            },
            {
              type: 'action',
              icon: 'close',
              label: 'Sign Out of Steam Web',
              run: async () => {
                if (!(await confirmDialog({ title: 'Sign out of Steam Web?', message: 'The saved Steam session on this PC is erased. Next time Friends and Messages asks you to sign in again.', confirmLabel: 'Sign Out', danger: true }))) return;
                const { clearSocialSession } = await import('../ui/social.js');
                pushNotification({ title: (await clearSocialSession('steam')) ? 'Signed out of Steam Web' : 'Couldn’t sign out of Steam Web' });
              },
            },
            { type: 'note', label: 'In the screen: up and down walk the list, cross opens a conversation, L1/R1 switch between Steam and Discord. In a conversation the right stick moves the pointer, cross clicks, a text field gets the keyboard, square sends the message, and back closes the page.' },
          ],
        },
        { label: 'Discord', items: discordItems, onEnter: () => loadDiscord() },
        { label: 'Steam Friends', items: steamFriendsItems, onEnter: () => loadFriends() },
        { label: 'Achievements', items: achievementItems, onEnter: () => loadRa() },
        {
          label: 'Linked Platforms',
          items: () => [{ type: 'info', label: 'Steam', value: state.info.steam ? state.info.steam.persona || 'Signed in' : 'Not detected' }, ...epicItems(), ...xboxItems()],
          onEnter: () => (loadEpic(), loadXbox()),
        },
      ],
    },
    {
      id: 'storage',
      label: 'Storage',
      icon: 'fStorage',
      desc: 'Drives, installed games and library data',
      sections: [
        { label: 'PC Storage', items: () => storageItems(router), onEnter: () => (loadStorage(), loadCaptureSize()) },
        {
          label: 'Files',
          items: () => [
            {
              type: 'action',
              label: 'File Explorer',
              icon: 'folder',
              desc: 'Browse this PC and open, move or delete files and folders with the controller.',
              run: () => openFileManager(),
            },
            { type: 'note', label: 'Deleting in the file explorer deletes for good — it does not go to the Recycle Bin, and it asks first. System folders and the launcher’s own files are protected.' },
          ],
        },
        {
          label: 'Library Data',
          items: () => [
            { type: 'info', label: 'Games', value: String(state.games.filter((g) => g.category !== 'media').length) },
            { type: 'info', label: 'Media Apps', value: String(state.games.filter((g) => g.category === 'media').length) },
            { type: 'info', label: 'Artwork Cache', value: state.cacheSize == null ? 'Calculating…' : fmtBytes(state.cacheSize), async: 'cache' },
            { type: 'action', label: 'Open Data Folder', icon: 'folder', run: async () => showFolder('Data Folder', await api.dataDir()) },
            {
              type: 'action',
              label: 'Reset Library',
              icon: 'trash',
              danger: true,
              run: async () => {
                if (await confirmDialog({ title: 'Reset the library?', message: 'All games, play history and cached artwork will be removed. Settings and folders are kept. A new scan will run afterwards.', confirmLabel: 'Reset', danger: true })) {
                  await api.resetLibrary();
                  api.scan();
                }
              },
            },
          ],
        },
      ],
    },
    {
      id: 'about',
      label: 'About',
      icon: 'fAbout',
      desc: 'Version information',
      sections: [
        {
          label: 'Software',
          items: () => [
            { type: 'info', label: 'PS5 Game Launcher', value: displayVersion(state.info.version) },
            { type: 'info', label: 'Electron', value: state.info.electron },
            { type: 'info', label: 'Chromium', value: state.info.chrome },
            { type: 'info', label: 'System', value: state.info.platform },
            { type: 'note', label: 'Game artwork and details are provided by Steam and (optionally) SteamGridDB. This launcher is not affiliated with Sony Interactive Entertainment or Valve.' },
            { type: 'note', label: `${SONA_CREDIT} — https://360sona.com` },
          ],
        },
      ],
    },
  ];
  // Grouped by purpose: who you are, your games and Home, how it looks,
  // how games run, then the PC itself (sound, screen, accessories with
  // Bluetooth inside), captures and notifications, storage, system last
  // but About. Every option kept its key; only its place moved.
  const order = ['guide', 'users', 'library', 'home', 'appearance', 'games', 'sound', 'screen', 'accessories', 'captures', 'notifications', 'storage', 'system', 'about'];
  return order.map((id) => cats.find((c) => c.id === id)).filter(Boolean);
}

// The first-time setup (views/setup.js) shows some of the same rows.
export { discordItems, themeMusicItems, packChoiceItems, loadPacks };
