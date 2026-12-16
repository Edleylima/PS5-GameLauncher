// The standing avatar on Home and the welcome screen (V39). The saved GLB
// model on this PC is what shows — offline, no frame, no connection. Only
// a first avatar (nothing saved yet) or a stale model goes through the
// live 360sona frame once, and the fresh model is exported and kept, so
// the next time is offline again. Off in Settings, a game running or the
// surface gone: the host is destroyed outright, never just hidden.

import { state, api, setSetting, on } from '../state.js';
import { h } from '../util.js';
import { t } from '../i18n.js';
import { FUN_CLIPS } from './sonaoffline.js';
import { SonaFrame, isManifest, avatarShouldShow } from './sona.js';
import { OfflineAvatar } from './sonaoffline.js';

let exporting = false;

/** Export the figure in a live frame as a GLB and keep it on this PC. */
export async function saveAvatarModel(frame, manifest) {
  if (exporting || !isManifest(manifest)) return false;
  exporting = true;
  try {
    const r = await frame.call('glb', {}, 180000);
    const buf = r && r.glb;
    if (!buf || !buf.byteLength) return false;
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
    const url = await api.saveAvatarModel(btoa(bin));
    if (!url) return false;
    const old = state.settings.avatarModel;
    await setSetting('avatarModel', url);
    await setSetting('avatarModelFor', manifest);
    if (old && old !== url) api.removeProfileImage(old).catch(() => {});
    return true;
  } catch {
    return false;
  } finally {
    exporting = false;
  }
}

export class SonaHost {
  /** kind: 'home' | 'welcome' — where the figure stands. */
  constructor(kind) {
    this.kind = kind;
    this.el = h(
      'div',
      { class: 'sona-host', 'aria-hidden': 'true' },
      (this.stage = h('div', { class: 'sona-stage' })),
      (this.nameEl = h('div', { class: 'sona-name' })),
      (this.hintEl = h('div', { class: 'sona-hint', text: t('LT / RT spin · X wave · Y play') }))
    );
    this.funIdx = 0;
    // A click (or tap) on him is a poke: he answers with a gesture.
    this.el.addEventListener('click', () => this.handleAction('y'));
    // An achievement landed while he is standing there: he celebrates.
    // While a game runs the host is torn down, so this costs nothing.
    this.offAch = on('achievements', (e) => {
      if (e && e.appId && (this.offline || this.live)) this.celebrate();
    });
    this.live = null;
    this.offline = null;
    this.shownFor = null;
    this.offSettings = on('settings', (k) => {
      if (k === null || ['avatar3d', 'avatarManifest', 'avatarModel', 'profileName'].includes(k)) this.sync();
    });
    this.offSleep = on('sleep', () => this.sync());
    this._vis = () => this.sync();
    document.addEventListener('visibilitychange', this._vis);
  }

  get active() {
    return !!(this.el.parentElement && this.el.offsetParent);
  }

  sync() {
    const s = state.settings;
    this.nameEl.textContent = s.profileName || '';
    const show = avatarShouldShow({
      enabled: s.avatar3d !== false,
      asleep: state.asleep,
      hidden: document.hidden,
      home: this.kind === 'home' && this.active,
      welcome: this.kind === 'welcome' && !!this.el.parentElement,
    });
    if (!show) {
      this.teardown();
      return;
    }
    const manifest = isManifest(s.avatarManifest) ? s.avatarManifest : null;
    const modelFresh = s.avatarModel && manifest && s.avatarModelFor === manifest;
    const key = modelFresh ? `glb:${s.avatarModel}` : `live:${manifest || 'starter'}`;
    if (key === this.shownFor && (this.live || this.offline)) return;
    this.teardown();
    this.shownFor = key;
    if (modelFresh) this.showOffline(s.avatarModel);
    else this.showLive(manifest);
  }

  async showOffline(model) {
    const url = window.appUrl ? window.appUrl(model) : model;
    const off = new OfflineAvatar(this.stage);
    this.offline = off;
    const ok = await off.show(url, { wave: this.kind === 'welcome' }).catch(() => false);
    if (this.offline !== off) return;
    if (ok) this.el.classList.add('on');
    else {
      // The saved model would not load: fall back to the live figure once.
      this.offline = null;
      off.destroy();
      this.shownFor = null;
      const manifest = isManifest(state.settings.avatarManifest) ? state.settings.avatarManifest : null;
      if (manifest) this.showLive(manifest);
    }
  }

  async showLive(manifest) {
    const frame = new SonaFrame(this.stage, {
      onShown: () => {
        if (this.live === frame) this.el.classList.add('on');
      },
    });
    this.live = frame;
    try {
      const shown = await frame.show(manifest, { clip: this.kind === 'welcome' ? 'GenericWave' : 'idle' });
      if (this.live !== frame) return;
      this.el.classList.add('on');
      if (isManifest(shown) && shown !== state.settings.avatarManifest) await setSetting('avatarManifest', shown);
      // Keep an offline copy of exactly this figure for next time.
      if (isManifest(shown) && state.settings.avatarModelFor !== shown) {
        saveAvatarModel(frame, shown).then((ok) => {
          if (ok && this.live === frame) this.sync();
        });
      }
    } catch {
      // No internet or the service is down: no figure, nothing broken.
      if (this.live === frame) this.teardown();
    }
  }

  /**
   * LT/RT spin him, X waves, Y plays the next fun gesture. The saved
   * model turns for real; the live frame has no turn call, so spinning
   * waits for the saved copy (it is exported the first time he shows),
   * while gestures go through its play call. Returns false when there
   * is no figure to answer, so the keys fall through to the surface.
   */
  handleAction(action) {
    if (!this.offline && !this.live) return false;
    if (action === 'l2' || action === 'r2') {
      if (!this.offline) return false;
      this.offline.turnBy(action === 'r2' ? 30 : -30);
      return true;
    }
    if (action === 'x') {
      if (this.offline) this.offline.wave();
      else this.live.call('play', { key: 'Hello there!' }).catch(() => {});
      return true;
    }
    if (action === 'y') {
      if (this.offline) this.offline.interact();
      else this.live.call('play', { key: FUN_CLIPS[this.funIdx++ % FUN_CLIPS.length] }).catch(() => {});
      return true;
    }
    return false;
  }

  celebrate() {
    if (this.offline) this.offline.celebrate();
    else if (this.live) this.live.call('play', { key: 'Hooray!' }).catch(() => {});
  }

  teardown() {
    this.el.classList.remove('on');
    this.shownFor = null;
    if (this.live) this.live.destroy();
    if (this.offline) this.offline.destroy();
    this.live = null;
    this.offline = null;
    this.stage.replaceChildren();
  }

  destroy() {
    this.teardown();
    this.offSettings && this.offSettings();
    this.offSleep && this.offSleep();
    this.offAch && this.offAch();
    document.removeEventListener('visibilitychange', this._vis);
    this.el.remove();
  }
}
