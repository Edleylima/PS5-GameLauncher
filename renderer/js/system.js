// Now-playing media, system volume and display brightness, backed by the
// native helper in the main process. Media is only polled while something on
// screen is watching it.

import { api, state, emit, pushNotification } from './state.js';
import { t } from './i18n.js';
import { escapeHtml } from './util.js';

export const sys = {
  media: null, // last media state from the helper
  mediaApp: null, // session the user picked (null = automatic)
  art: null, // cover art data URL
  artKey: null,
  volume: null,
  muted: false,
  outputs: null, // playback devices [{ id, name, desc, adapter, default }]
  inputs: null, // recording devices (microphones), the same shape
  displays: null, // [{ name, percent, method }]
  nightLight: null, // true / false, null = unknown or unsupported
  hdr: null, // [{ name, supported, on }] per display, null = not read yet
  bt: null, // { available, on, devices: [...] }
  btScan: null, // { scanning, devices: [...] }
  // Wi-Fi (V64): result is the backend's last scan, message the last
  // connect/disconnect outcome worth keeping on screen. Nothing here is
  // read until a Wi-Fi panel or Settings section is opened.
  wifi: { scanning: false, busy: null, result: null, message: null },
};

/* ------------------------------------------------------------------ */
/* Playback clock                                                      */
/* ------------------------------------------------------------------ */

// Apps only refresh their timeline now and then, and right after a play/pause
// they keep reporting the old position for a moment. We run our own clock and
// only accept a reported position once the app has published a fresh one.
const clock = { key: null, pos: 0, at: 0, playing: false, changedAt: 0 };
let pending = null; // expected status after one of our own commands
const playbackJobs = new Map(); // one serialized playback request per media app
const PLAYBACK_COOLDOWN_MS = 500;
const playbackAcceptedAt = new Map();

function clockNow() {
  return clock.pos + (clock.playing ? (Date.now() - clock.at) / 1000 : 0);
}

function syncClock(st) {
  if (!st || !st.active) return;
  const now = Date.now();
  const key = `${st.app}|${st.key}`;
  const playing = st.status === 'Playing';
  const reported = (st.position || 0) + (playing && st.updated && st.updated <= now ? (now - st.updated) / 1000 : 0);
  if (clock.key === null || key !== clock.key) {
    const first = clock.key === null;
    // On a track change the app may still report the previous track's timeline.
    const stale = !first && (!st.updated || now - st.updated > 2500);
    Object.assign(clock, { key, pos: stale ? 0 : reported, at: now, playing, changedAt: stale ? now : 0 });
    return;
  }
  if (playing !== clock.playing) {
    // Status changed outside the launcher; the app's timeline may already be
    // from around the moment it happened, so allow a little slack.
    Object.assign(clock, { pos: clockNow(), at: now, playing, changedAt: now - 1500 });
  }
  const fresh = st.updated && st.updated > clock.changedAt;
  if (fresh && Math.abs(reported - clockNow()) > 0.8) Object.assign(clock, { pos: reported, at: now });
}

/** Jump the local clock (used while seeking). */
export function seekLocal(sec) {
  Object.assign(clock, { pos: Math.max(0, sec), at: Date.now(), changedAt: Date.now() });
  emit('media', sys.media);
}

let watchers = 0;
let timer = null;
let polling = false;
let appVolPending = null; // { app, value, until }: the media app's volume we just set

export async function pollMedia() {
  if (polling) return sys.media;
  polling = true;
  try {
    const pendingAtStart = pending;
    const st = await api.media(sys.mediaApp, sys.artKey);
    st.receivedAt = Date.now();
    // The app's volume we just set: a poll that started before can't know it yet.
    if (appVolPending) {
      if (Date.now() > appVolPending.until) appVolPending = null;
      else if (st.active && st.app === appVolPending.app) st.appVolume = appVolPending.value;
    }
    // Our own play/pause may not have reached the app yet — keep showing it.
    if (pending && st.active && st.app === pending.app) {
      // A poll started before a click cannot acknowledge that newer request.
      if (!pending.sending && (Date.now() > pending.until || (pending === pendingAtStart && st.status === pending.status))) pending = null;
      else st.status = pending.status;
    }
    syncClock(st);
    if (st.art) sys.art = st.art;
    if ((st.artKey || null) !== sys.artKey) {
      sys.artKey = st.artKey || null;
      if (!st.artKey) sys.art = null;
    }
    delete st.art;
    sys.media = st;
    emit('media', st);
  } catch {
    sys.media = { active: false, sessions: [], error: true };
    emit('media', sys.media);
  } finally {
    polling = false;
  }
  return sys.media;
}

/** Start polling while the returned function has not been called. */
export function watchMedia() {
  watchers++;
  if (watchers === 1) {
    pollMedia();
    timer = setInterval(() => {
      if (!document.hidden && !state.asleep) pollMedia();
    }, 1000);
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    watchers = Math.max(0, watchers - 1);
    if (!watchers) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function mediaPosition() {
  const m = sys.media;
  if (!m || !m.active) return 0;
  const pos = clockNow();
  return Math.max(0, m.duration > 0 ? Math.min(pos, m.duration) : pos);
}

export async function mediaCommand(action, value) {
  const m = sys.media;
  if (!m || !m.active) return;
  if (action === 'toggle') {
    const now = Date.now();
    // Ignore extra clicks before changing either the UI/clock or native playback.
    // Keep the guard active for slow requests too; ignored clicks are not queued.
    if (playbackJobs.has(m.app) || now - (playbackAcceptedAt.get(m.app) ?? -Infinity) < PLAYBACK_COOLDOWN_MS) return;
    playbackAcceptedAt.set(m.app, now);
    // Optimistic update so the button responds instantly; the clock simply
    // freezes / resumes where it is.
    m.status = m.status === 'Playing' ? 'Paused' : 'Playing';
    Object.assign(clock, { pos: clockNow(), at: now, playing: m.status === 'Playing', changedAt: now });
    emit('media', m);
    return requestPlayback(m);
  } else if (action === 'seek') {
    seekLocal(value);
  }
  try {
    await api.mediaCommand(m.app, action, value);
  } catch {}
  setTimeout(pollMedia, action === 'toggle' ? 400 : 700);
}

// Use explicit target states: repeated native toggles can race the app's
// delayed status updates. While one request runs, retain only the latest intent.
function requestPlayback(m) {
  const request = { app: m.app, status: m.status, sending: true, until: Infinity };
  pending = request;
  const existing = playbackJobs.get(m.app);
  if (existing) {
    existing.request = request;
    return existing.promise;
  }
  const job = { request };
  playbackJobs.set(m.app, job);
  job.promise = (async () => {
    while (true) {
      const sent = job.request;
      let ok = false;
      try {
        ok = (await api.mediaCommand(sent.app, sent.status === 'Playing' ? 'play' : 'pause')) !== false;
      } catch {}
      if (job.request !== sent) continue;
      if (pending === sent) {
        if (ok) {
          sent.sending = false;
          sent.until = Date.now() + 2500;
        } else {
          pending = null;
        }
      }
      playbackJobs.delete(sent.app);
      setTimeout(pollMedia, ok ? 400 : 0);
      return;
    }
  })();
  return job.promise;
}

export function selectSession(appId) {
  sys.mediaApp = appId;
  sys.artKey = null;
  sys.art = null;
  return pollMedia();
}

export function appName(id) {
  if (!id) return 'Media';
  const known = {
    'spotify.exe': 'Spotify',
    spotify: 'Spotify',
    chrome: 'Google Chrome',
    msedge: 'Microsoft Edge',
    brave: 'Brave',
    opera: 'Opera',
    '308046b0af4a39cb': 'Firefox',
    'vlc.exe': 'VLC',
    'tidal.exe': 'TIDAL',
    'amazon music.exe': 'Amazon Music',
  };
  const low = id.toLowerCase();
  if (known[low]) return known[low];
  if (low.includes('zunemusic')) return 'Media Player';
  if (low.includes('zunevideo')) return 'Movies & TV';
  if (low.includes('applemusic')) return 'Apple Music';
  if (low.includes('spotify')) return 'Spotify';
  const base = id.split('!').pop().split('\\').pop().replace(/\.exe$/i, '');
  return base.replace(/^[A-Za-z0-9]+\./, '').replace(/_[a-z0-9]{10,}$/i, '') || id;
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/* ------------------------------------------------------------------ */
/* Volume                                                              */
/* ------------------------------------------------------------------ */

export async function loadVolume() {
  try {
    const v = await api.getVolume();
    sys.volume = v.volume;
    sys.muted = v.muted;
  } catch {
    sys.volume = null;
  }
  emit('volume');
  return sys.volume;
}

export function setVolume(v) {
  sys.volume = Math.max(0, Math.min(100, Math.round(v)));
  if (sys.muted && v > 0) setMute(false);
  emit('volume');
  return api.setVolume(sys.volume).catch(() => {});
}

/**
 * The playing app's own volume, { volume, muted } (Windows' per-app level in
 * the Volume Mixer); null when that app has no audio session right now.
 */
export function mediaVolume() {
  const m = sys.media;
  return (m && m.active && m.appVolume) || null;
}

/** Change only the playing app's volume (the Music card); the system volume stays as it is. */
export function setMediaVolume(v) {
  const m = sys.media;
  const cur = mediaVolume();
  if (!cur) return Promise.resolve(false);
  const value = Math.max(0, Math.min(100, Math.round(v)));
  m.appVolume = { volume: value, muted: value > 0 ? false : cur.muted };
  appVolPending = { app: m.app, value: m.appVolume, until: Date.now() + 1500 };
  emit('media', m);
  return api.setAppVolume(m.app, value).catch(() => false);
}

export function setMute(m) {
  sys.muted = !!m;
  emit('volume');
  return api.setMute(sys.muted).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Playback device                                                     */
/* ------------------------------------------------------------------ */

export async function loadOutputs() {
  try {
    sys.outputs = await api.audioOutputs();
  } catch {
    sys.outputs = [];
  }
  emit('outputs');
  return sys.outputs;
}

export function currentOutput() {
  return (sys.outputs || []).find((d) => d.default) || null;
}

/** "Speakers" + "Realtek(R) Audio" from "Speakers (Realtek(R) Audio)". */
export function outputLabel(d) {
  return { name: d.desc || d.name, sub: d.adapter || '' };
}

export function outputIcon(d) {
  const t = `${d.desc} ${d.name} ${d.adapter}`.toLowerCase();
  if (/head(phone|set)|earphone|airpods|buds|hands-free/.test(t)) return 'headphones';
  if (/^\d+ - |hdmi|displayport|monitor|\btv\b|nvidia high definition|amd high definition|intel\(r\) display audio/.test(t)) return 'display';
  return 'speaker';
}

export async function setOutput(id) {
  const prev = sys.outputs;
  if (prev) sys.outputs = prev.map((d) => ({ ...d, default: d.id === id }));
  emit('outputs');
  try {
    await api.setAudioOutput(id);
  } catch (err) {
    sys.outputs = prev;
    emit('outputs');
    throw err;
  }
  // Volume and mute belong to the device, so read them again.
  loadVolume();
}

/* ------------------------------------------------------------------ */
/* Recording device (microphone)                                       */
/* ------------------------------------------------------------------ */

export async function loadInputs() {
  try {
    sys.inputs = await api.audioInputs();
  } catch {
    sys.inputs = [];
  }
  emit('inputs');
  return sys.inputs;
}

export function currentInput() {
  return (sys.inputs || []).find((d) => d.default) || null;
}

export function inputIcon(d) {
  const t = `${d.desc} ${d.name} ${d.adapter}`.toLowerCase();
  if (/head(phone|set)|earphone|airpods|buds|hands-free/.test(t)) return 'headset';
  return 'mic';
}

export async function setInput(id) {
  const prev = sys.inputs;
  if (prev) sys.inputs = prev.map((d) => ({ ...d, default: d.id === id }));
  emit('inputs');
  try {
    await api.setAudioInput(id);
  } catch (err) {
    sys.inputs = prev;
    emit('inputs');
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Brightness                                                          */
/* ------------------------------------------------------------------ */

export async function loadBrightness() {
  try {
    sys.displays = await api.getBrightness();
  } catch {
    sys.displays = [];
  }
  emit('brightness');
  return sys.displays;
}

export function setBrightness(index, v) {
  v = Math.max(0, Math.min(100, Math.round(v)));
  if (!sys.displays) return;
  if (index < 0) sys.displays.forEach((d) => (d.percent = v));
  else if (sys.displays[index]) sys.displays[index].percent = v;
  emit('brightness');
  return api.setBrightness(v, index).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Night Light                                                         */
/* ------------------------------------------------------------------ */

export async function loadNightLight() {
  try {
    const r = await api.getNightLight();
    sys.nightLight = r && r.available ? !!r.on : null;
  } catch {
    sys.nightLight = null;
  }
  emit('nightlight');
  return sys.nightLight;
}

/* ------------------------------------------------------------------ */
/* HDR                                                                 */
/* ------------------------------------------------------------------ */

export async function loadHdr() {
  try {
    sys.hdr = (await api.getHdr()) || [];
  } catch {
    sys.hdr = [];
  }
  emit('hdr');
  return sys.hdr;
}

/** The displays that can show HDR. */
export function hdrDisplays() {
  return (sys.hdr || []).map((d, index) => ({ ...d, index })).filter((d) => d.supported);
}

/** Windows' "Use HDR" for one display (index into sys.hdr). The screen goes dark for a moment while it switches. */
export async function setHdr(index, on) {
  if (sys.hdr && sys.hdr[index]) sys.hdr[index] = { ...sys.hdr[index], on: !!on };
  emit('hdr');
  try {
    await api.setHdr(!!on, index);
  } catch (err) {
    pushNotification({ error: true, title: 'HDR', body: cleanError(err), icon: 'display' });
  }
  // What Windows ended up with (a display can refuse).
  setTimeout(loadHdr, 1500);
}

export async function setNightLight(on) {
  sys.nightLight = !!on;
  emit('nightlight');
  try {
    await api.setNightLight(!!on);
  } catch (err) {
    pushNotification({ error: true, title: 'Night light', body: cleanError(err), icon: 'moon' });
    await loadNightLight();
  }
}

/* ------------------------------------------------------------------ */
/* Bluetooth                                                           */
/* ------------------------------------------------------------------ */

function cleanError(err) {
  return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

let btLoading = null;

export function loadBluetooth() {
  if (btLoading) return btLoading;
  btLoading = api
    .btState()
    .then((st) => {
      // Keep "busy" flags for devices we are working on.
      const busy = new Map(((sys.bt && sys.bt.devices) || []).filter((d) => d.busy).map((d) => [d.id, d.busy]));
      st.devices = (st.devices || []).map((d) => (busy.has(d.id) ? { ...d, busy: busy.get(d.id) } : d));
      st.devices.sort((a, b) => b.connected - a.connected || a.name.localeCompare(b.name));
      sys.bt = st;
    })
    .catch((err) => {
      sys.bt = { available: false, on: false, devices: [], error: cleanError(err) };
    })
    .finally(() => {
      btLoading = null;
      emit('bluetooth');
    });
  return btLoading;
}

/** Re-read a few times while Windows finishes connecting / pairing. */
function followUp(times = [1500, 4000, 8000]) {
  times.forEach((t) => setTimeout(loadBluetooth, t));
}

export async function setBluetooth(on) {
  if (sys.bt) {
    sys.bt.on = !!on;
    emit('bluetooth');
  }
  try {
    const res = await api.btRadio(!!on);
    if (res && res !== 'Allowed') pushNotification({ title: 'Bluetooth', body: t("Windows didn't allow this ({reason}).", { reason: res }), icon: 'bluetooth' });
  } catch (err) {
    pushNotification({ error: true, title: 'Bluetooth', body: cleanError(err), icon: 'bluetooth' });
  }
  followUp([800, 2500]);
}

function markBusy(dev, label) {
  const d = sys.bt && sys.bt.devices.find((x) => x.id === dev.id);
  if (d) d.busy = label;
  emit('bluetooth');
}

export async function connectDevice(dev, connect = true) {
  markBusy(dev, connect ? 'Connecting…' : 'Disconnecting…');
  try {
    await api.btConnect(dev.address, connect);
  } catch (err) {
    pushNotification({ error: true, title: dev.name, body: cleanError(err), icon: 'bluetooth' });
  }
  // The request is asynchronous on Windows' side — watch the status settle.
  setTimeout(() => markBusy(dev, null), 9000);
  followUp([1500, 3500, 6000, 9500]);
}

/* Controllers over Bluetooth: disconnecting drops the link and the pad
   powers itself off (pairing kept). A pad that powered off cannot be woken
   from the PC -- connecting only works while it is still awake, otherwise
   its PS / Xbox button does it. Nothing here runs outside the menu that
   asked for it. */
export async function turnOffController(dev) {
  markBusy(dev, 'Turning off…');
  try {
    await api.btPadDisconnect(dev.address);
    pushNotification({ title: dev.name, body: 'Controller turned off. Press its PS button to connect it again.', icon: 'gamepad', kind: 'system' });
  } catch (err) {
    pushNotification({ error: true, title: dev.name, body: cleanError(err), icon: 'gamepad', kind: 'system' });
  }
  setTimeout(() => markBusy(dev, null), 6000);
  followUp([1200, 3000, 6000]);
}

export async function turnOnController(dev) {
  markBusy(dev, 'Connecting…');
  try {
    await api.btPadConnect(dev.address);
  } catch (err) {
    pushNotification({ error: true, title: dev.name, body: cleanError(err), icon: 'gamepad', kind: 'system' });
  }
  setTimeout(() => markBusy(dev, null), 9000);
  followUp([1500, 3500, 6000, 9500]);
}

/** Disconnect, wait a moment, then ask Windows to reconnect it. If the pad
 *  powered itself off in between, only its own button brings it back. */
export async function restartController(dev) {
  markBusy(dev, 'Restarting…');
  try {
    await api.btPadDisconnect(dev.address);
    await new Promise((r) => setTimeout(r, 2500));
    await api.btPadConnect(dev.address);
    pushNotification({ title: dev.name, body: 'Restarting the controller… if it does not come back, press its PS button.', icon: 'gamepad', kind: 'system' });
  } catch (err) {
    pushNotification({ error: true, title: dev.name, body: cleanError(err), icon: 'gamepad', kind: 'system' });
  }
  setTimeout(() => markBusy(dev, null), 9000);
  followUp([1500, 4000, 7000, 10000]);
}

export async function unpairDevice(dev) {
  markBusy(dev, 'Removing…');
  try {
    const res = await api.btUnpair(dev.id);
    pushNotification({ error: res !== 'Unpaired', title: dev.name, body: res === 'Unpaired' ? 'Device forgotten.' : t("Can't forget the device ({reason}).", { reason: res }), icon: 'bluetooth' });
  } catch (err) {
    pushNotification({ error: true, title: dev.name, body: cleanError(err), icon: 'bluetooth' });
  }
  markBusy(dev, null);
  loadBluetooth();
}

let scanTimer = null;
let scanBusy = false;

export async function startScan() {
  sys.btScan = { scanning: true, devices: [] };
  emit('btscan');
  try {
    await api.btScan('start');
  } catch (err) {
    sys.btScan = { scanning: false, devices: [], error: cleanError(err) };
    emit('btscan');
    return;
  }
  clearInterval(scanTimer);
  scanBusy = false;
  scanTimer = setInterval(async () => {
    if (scanBusy) return;
    scanBusy = true;
    try {
      const r = await api.btScan('results');
      if (!scanTimer) return;
      const pairing = new Map(((sys.btScan && sys.btScan.devices) || []).filter((d) => d.busy).map((d) => [d.id, d.busy]));
      r.devices = (r.devices || []).map((d) => (pairing.has(d.id) ? { ...d, busy: pairing.get(d.id) } : d));
      sys.btScan = r;
      emit('btscan');
      if (!r.scanning) {
        clearInterval(scanTimer);
        scanTimer = null;
      }
    } catch {} finally {
      scanBusy = false;
    }
  }, 1500);
}

export function stopScan() {
  clearInterval(scanTimer);
  scanTimer = null;
  if (sys.btScan && sys.btScan.scanning) {
    sys.btScan.scanning = false;
    emit('btscan');
  }
  api.btScan('stop').catch(() => {});
}

export async function pairDevice(dev) {
  const d = sys.btScan && sys.btScan.devices.find((x) => x.id === dev.id);
  if (d) d.busy = 'Pairing…';
  emit('btscan');
  try {
    const res = await api.btPair(dev.id);
    const ok = res === 'Paired' || res === 'AlreadyPaired';
    pushNotification({ error: !ok, title: dev.name, body: ok ? 'Paired and ready to use.' : t('Pairing failed ({reason}). Make sure the device is in pairing mode.', { reason: res }), icon: 'bluetooth' });
    if (ok && sys.btScan) sys.btScan.devices = sys.btScan.devices.filter((x) => x.id !== dev.id);
  } catch (err) {
    pushNotification({ error: true, title: dev.name, body: cleanError(err), icon: 'bluetooth' });
  }
  if (d) d.busy = null;
  emit('btscan');
  followUp([500, 3000, 7000]);
}

export function deviceIcon(dev) {
  const n = (dev.name || '').toLowerCase();
  if (dev.kind === 'audio') return /speaker|charge|flip|boom|soundbar|xtreme|pulse|go\b|sound/.test(n) ? 'speaker' : 'headphones';
  return { gamepad: 'gamepad', keyboard: 'keyboard', mouse: 'mouse', phone: 'phone', computer: 'display', input: 'gamepad' }[dev.kind] || 'bluetooth';
}

export function deviceStatus(dev) {
  if (dev.busy) return dev.busy;
  return dev.connected ? 'Connected' : 'Not connected';
}

/* ------------------------------------------------------------------ */
/* Wi-Fi                                                               */
/* ------------------------------------------------------------------ */

// Searched only when the user opens the Wi-Fi panel or the Settings
// section, or asks to search again — never warmed up with the menu and
// never watched while a game runs. The panel and Settings share this
// state and these actions, so both always show the same real networks.
let wifiLoading = null;
let wifiToken = 0;

function emitWifi() {
  emit('wifi');
  // Settings re-renders its System category on 'network' (settings.js).
  emit('network');
}

/**
 * The networks to list: only ones the current search really detected
 * in range (a real signal reading), grouped by network keeping the
 * best signal — duplicates of the same network (several access points
 * or bands) show once, with the strongest one's real signal/security.
 * A saved-profile list (savedOnly, from an older helper) and any row
 * without a signal are dropped: a network that is off or out of reach
 * never appears just because Windows has it saved (V7.0). The saved
 * flag itself stays internal (connecting needs no password); it is
 * never shown.
 */
export function wifiDetectedNetworks(result) {
  if (!result || result.savedOnly || !Array.isArray(result.networks)) return [];
  const byKey = new Map();
  for (const net of result.networks) {
    if (!net || typeof net.signal !== 'number' || !Number.isFinite(net.signal)) continue;
    const key = net.ssidHex || String(net.ssid || '').toLowerCase();
    if (!key) continue;
    const old = byKey.get(key);
    if (!old) byKey.set(key, { ...net });
    else {
      const best = net.signal > old.signal ? { ...net } : old;
      best.connected = !!(old.connected || net.connected);
      best.saved = !!(old.saved || net.saved);
      best.profileName = best.profileName || old.profileName || net.profileName || null;
      byKey.set(key, best);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    Number(!!b.connected) - Number(!!a.connected) || b.signal - a.signal || String(a.ssid).localeCompare(String(b.ssid)));
}

/** Search once; a second ask while one runs joins it instead of doubling. */
export function loadWifi() {
  if (wifiLoading) return wifiLoading;
  const token = ++wifiToken;
  sys.wifi.scanning = true;
  emitWifi();
  wifiLoading = (async () => {
    try {
      const result = await api.wifiScan();
      if (token !== wifiToken) return sys.wifi.result; // superseded: discard
      sys.wifi.result = {
        ok: !!(result && result.ok),
        reason: (result && result.reason) || 'error',
        adapter: (result && result.adapter) || null,
        connected: (result && result.connected) || null,
        // Only networks the search really detected in range now, like a
        // phone or a normal PC (V7.0): saved Windows profiles that are
        // off or out of reach never appear. wifiDetectedNetworks also
        // guards against an older helper still sending a saved list.
        networks: wifiDetectedNetworks(result),
        hiddenCount: (result && result.hiddenCount) || 0,
        checks: (result && result.checks) || null,
        scanCompleted: !result || result.scanCompleted !== false,
      };
    } catch {
      if (token !== wifiToken) return sys.wifi.result;
      sys.wifi.result = { ok: false, reason: 'error', adapter: null, connected: null, networks: [], hiddenCount: 0, scanCompleted: false };
    } finally {
      if (token === wifiToken) {
        wifiLoading = null;
        sys.wifi.scanning = false;
        emitWifi();
      }
    }
    return sys.wifi.result;
  })();
  return wifiLoading;
}

/** "Search again": the old outcome goes, a fresh search starts. */
export function wifiSearchAgain() {
  sys.wifi.message = null;
  return loadWifi();
}

export function wifiSecurityLabel(security) {
  return t(
    {
      open: 'Open network',
      wpa: 'WPA',
      wpa2: 'WPA2',
      wpa3: 'WPA3',
      wpa2wpa3: 'WPA2/WPA3',
      wep: 'WEP',
      enterprise: 'Enterprise (802.1X)',
      unknown: 'Security not reported by Windows',
    }[security] || 'Security not reported by Windows'
  );
}

/** A network's name, or plain words when Windows' bytes were unreadable. */
export function wifiNameLabel(net) {
  return net && net.ssid ? `wifi|${net.ssid}` : 'Network With an Unreadable Name';
}

/** Open Windows' own Location page (controller navigates there). */
export function openWindowsLocation() {
  if (api.openExternal) api.openExternal('ms-settings:privacy-location');
}

export function wifiSignalLabel(signal, signalBars = null) {
  if (typeof signal === 'number' && Number.isFinite(signal))
    return t('Signal {n}%', { n: Math.max(0, Math.min(100, Math.round(signal))) });
  // The connected network read through WinRT reports bars, not percent;
  // bars are shown as bars, never converted to an invented percent.
  if (typeof signalBars === 'number' && Number.isFinite(signalBars))
    return t('Signal {n} of 5 bars', { n: Math.max(0, Math.min(5, Math.round(signalBars))) });
  return t('Signal unknown');
}

/** One network's second line: state, signal and security, all real. */
export function wifiNetworkSub(net) {
  const busy = sys.wifi.busy;
  if (busy && busy.ssidHex && net.ssidHex && busy.ssidHex === net.ssidHex) return t(busy.kind === 'disconnect' ? 'Disconnecting…' : 'Connecting…');
  const parts = [];
  if (net.connected) parts.push(t('Connected'));
  parts.push(wifiSignalLabel(net.signal), wifiSecurityLabel(net.security));
  return parts.join(' · ');
}

/**
 * Why a search came back empty (or thin), naming the real cause in plain
 * words and the exact Windows place to fix it. Null when there is nothing
 * to explain.
 */
export function wifiReasonText(result) {
  if (!result) return null;
  const found = (result.networks || []).length;
  switch (result.reason) {
    case 'location-denied': {
      // Name the exact switch that is off when Windows tells us; the
      // connected network above is real either way, only the nearby
      // list is what Windows hides behind Location.
      const detail = result.checks && result.checks.locationDetail;
      if (detail === 'master-off')
        return t('Windows hides the nearby Wi-Fi list while Location services are off. Turn Location services on in Windows Settings › Privacy & security › Location, then search again.');
      if (detail === 'apps-off')
        return t('Windows hides the nearby Wi-Fi list while apps cannot access your location. In Windows Settings › Privacy & security › Location, allow apps to access your location, then search again.');
      if (detail === 'desktop-off')
        return t('Windows hides the nearby Wi-Fi list while desktop apps cannot access your location. In Windows Settings › Privacy & security › Location, allow desktop apps to access your location, then search again.');
      return t('Windows is not letting the launcher see the nearby Wi-Fi networks. Turn Location on in Windows Settings › Privacy & security › Location, and allow desktop apps to access your location, then search again.');
    }
    case 'service-stopped':
      return t('The Windows WLAN AutoConfig service is stopped, so Wi-Fi cannot be searched. Start the WLAN AutoConfig service in Windows, then search again.');
    case 'no-adapter':
      return t('No Wi-Fi adapter was found on this PC. Plug in a Wi-Fi adapter or turn Wi-Fi on in Windows, then search again.');
    case 'radio-off':
      return t('Wi-Fi is turned off on this PC. Turn Wi-Fi on in Windows, then search again.');
    case 'scan-timeout':
      return found
        ? t('The search took too long, so this list may be incomplete. Search again to refresh it.')
        : t('The search took too long and found nothing yet. Search again.');
    case 'no-networks':
      return result.adapter
        ? t('No Wi-Fi networks were found by {adapter}. Move closer to the router, then search again.', { adapter: result.adapter })
        : t('No Wi-Fi networks were found. Move closer to the router, then search again.');
    case 'error':
      return t('Wi-Fi could not be searched on this PC. Search again; if it keeps failing, check Wi-Fi in Windows.');
    default:
      return null;
  }
}

/** The notes under the list: last outcome, empty-search cause, hidden count. */
export function wifiNotes() {
  const notes = [];
  const w = sys.wifi;
  if (w.message) notes.push(w.message.text);
  const reason = wifiReasonText(w.result);
  if (reason) notes.push(reason);
  else if (w.result && w.result.scanCompleted === false && (w.result.networks || []).length)
    notes.push(t('The search did not finish, so this list may be incomplete. Search again to refresh it.'));
  const hidden = (w.result && w.result.hiddenCount) || 0;
  if (hidden > 0)
    notes.push(
      hidden === 1
        ? t('1 hidden network is not shown.')
        : t('{n} hidden networks are not shown.', { n: hidden })
    );
  return notes;
}

function wifiSetMessage(error, text) {
  sys.wifi.message = { error: !!error, text };
  pushNotification({ error: !!error, title: 'Wi-Fi', body: text, icon: 'wifi', kind: 'system' });
  emitWifi();
}

/**
 * Connect to one network. The password goes straight to the backend and
 * nowhere else: never logged, never saved in settings by the launcher
 * (Windows keeps the profile, as it does for its own Wi-Fi list).
 */
export async function connectWifi(net, password) {
  if (!net || sys.wifi.busy) return null;
  // A search still running is stale the moment we act on its list.
  wifiToken++;
  wifiLoading = null;
  sys.wifi.scanning = false;
  sys.wifi.message = null;
  sys.wifi.busy = { kind: 'connect', ssidHex: net.ssidHex || null, ssid: net.ssid };
  emitWifi();
  let res = null;
  try {
    res = await api.wifiConnect({
      ssidHex: net.ssidHex,
      ssid: net.ssid,
      security: net.security,
      profileName: net.profileName || null,
      password: password || null,
    });
  } catch {
    res = null;
  }
  password = null;
  sys.wifi.busy = null;
  const reason = (res && res.reason) || 'error';
  if (res && res.ok) wifiSetMessage(false, t('Connected to {name}.', { name: net.ssid }));
  else if (reason === 'wrong-password') wifiSetMessage(true, t('Wrong password for {name}. Check the password and try again.', { name: net.ssid }));
  else if (reason === 'timeout') wifiSetMessage(true, t('Connecting to {name} took too long and Windows gave up. Try again, closer to the router if you can.', { name: net.ssid }));
  else if (reason === 'enterprise')
    wifiSetMessage(true, t('{name} needs a Windows profile with its sign-in already set up. Connect once in Windows, then it can be connected from here.', { name: net.ssid }));
  else wifiSetMessage(true, t('Could not connect to {name}. Search again, then try once more.', { name: net.ssid }));
  // The real state after the attempt, searched fresh.
  await loadWifi();
  return res;
}

export async function disconnectWifi(name) {
  if (sys.wifi.busy) return null;
  wifiToken++;
  wifiLoading = null;
  sys.wifi.scanning = false;
  sys.wifi.message = null;
  const connected = sys.wifi.result && sys.wifi.result.connected;
  sys.wifi.busy = { kind: 'disconnect', ssidHex: null, ssid: name || (connected && connected.ssid) || '' };
  emitWifi();
  let res = null;
  try {
    res = await api.wifiDisconnect();
  } catch {
    res = null;
  }
  sys.wifi.busy = null;
  if (res && res.ok) wifiSetMessage(false, name ? t('Disconnected from {name}.', { name }) : t('Disconnected from Wi-Fi.'));
  else wifiSetMessage(true, t('Could not disconnect from Wi-Fi. Try again.'));
  await loadWifi();
  return res;
}

/** Ask, then disconnect: the profile stays and Windows may reconnect alone. */
export async function wifiAskDisconnect() {
  const connected = sys.wifi.result && sys.wifi.result.connected;
  if (!connected || sys.wifi.busy) return;
  const { confirmDialog } = await import('./ui/dialogs.js');
  const ok = await confirmDialog({
    title: t('Disconnect from {name}?', { name: connected.ssid }),
    message: t('Windows may reconnect to it by itself. This does not forget the network.'),
    confirmLabel: 'Disconnect',
    danger: true,
  });
  if (ok) await disconnectWifi(connected.ssid);
}

/**
 * Picking a detected network, shared by the panel and Settings: a
 * known/open one asks
 * first (naming the network that will drop), a new password is typed on
 * the on-screen keyboard, and enterprise/WEP without a Windows profile
 * is explained instead of asking for a password that cannot work.
 */
export async function wifiChooseNetwork(net) {
  if (!net || sys.wifi.busy || sys.wifi.scanning) return;
  if (net.connected) return wifiAskDisconnect();
  const { confirmDialog, textDialog, infoDialog } = await import('./ui/dialogs.js');
  const connected = sys.wifi.result && sys.wifi.result.connected;
  const drops = connected && connected.ssid !== net.ssid ? connected : null;
  if ((net.security === 'enterprise' || net.security === 'wep') && !net.saved) {
    await infoDialog({
      title: t('Connect to {name}?', { name: net.ssid }),
      html: `<p>${escapeHtml(
        net.security === 'enterprise'
          ? t('{name} is an enterprise network. It needs a Windows profile with its sign-in already set up; connect once in Windows, then it can be connected from here when the search finds it.', { name: net.ssid })
          : t('{name} uses old WEP security. It needs a Windows profile already set up; connect once in Windows, then it can be connected from here when the search finds it.', { name: net.ssid })
      )}</p>`,
    });
    return;
  }
  if (net.saved || net.security === 'open') {
    const ok = await confirmDialog({
      title: t('Connect to {name}?', { name: net.ssid }),
      message: drops
        ? t('The current network, {current}, will disconnect.', { current: drops.ssid })
        : net.security === 'open' && !net.saved
          ? t('This is an open network with no password.')
          : t('No password is needed to connect.'),
      confirmLabel: 'Connect',
    });
    if (ok) await connectWifi(net, null);
    return;
  }
  let password = await textDialog({ title: t('Password for {name}', { name: net.ssid }), secret: true, placeholder: 'Wi-Fi password', okLabel: 'Connect' });
  if (password === null) return;
  if (!password) {
    wifiSetMessage(true, t('Type the Wi-Fi password for {name}, or go back to cancel.', { name: net.ssid }));
    return;
  }
  if (drops) {
    const ok = await confirmDialog({
      title: t('Connect to {name}?', { name: net.ssid }),
      message: t('The current network, {current}, will disconnect.', { current: drops.ssid }),
      confirmLabel: 'Connect',
    });
    if (!ok) {
      password = null;
      return;
    }
  }
  await connectWifi(net, password);
  password = null;
}
