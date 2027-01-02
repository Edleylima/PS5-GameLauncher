// The standing avatar on Home and the welcome screen (V39). The saved GLB
// model on this PC is what shows — offline, no frame, no connection. Only
// a first avatar (nothing saved yet) or a stale model goes through the
// live 360sona frame once, and the fresh model is exported and kept, so
// the next time is offline again. Off in Settings, a game running or the
// surface gone: the host is destroyed outright, never just hidden.
//
// Direct commands (V40, as Edley asked): whenever he is on screen,
// LT/RT spin him, X waves, Y plays a gesture — no mode to enter first.
// Those four buttons do nothing else on Home, so navigation behind him
// never moves; every other press falls through to the surface.

import { state, api, setSetting, on, gamesIn, playtimeOf } from '../state.js';
import { profileLevel } from '../profilelevel.js';
import { achievementsUnlockedTotal } from './achievements.js';
import { h } from '../util.js';
import { t } from '../i18n.js';
import { IDLE_STOCK, BORED_STOCK, SLEEP_STOCK, EXPLORE_STOCK, STORE_STOCK, PROP_ITEMS, editorNameFor, FUN_STOCK, gameThemeFor, makeBag } from './sonaclips.js';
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
    // The stock action clips ride along when the native exporter is
    // present (below); failing that, the editor model above is enough.
    await ensureStockModel(manifest).catch(() => false);
    return true;
  } catch {
    return false;
  } finally {
    exporting = false;
  }
}

let stockExporting = false;

/**
 * Export the stock action model (kick, drive, punch…) for this exact
 * figure, through the backend's native 360sona exporter when it is
 * present beside the launcher. The export needs the connection once;
 * after it, those clips play offline like the rest. No exporter, no
 * connection or a refused export: false, and the editor model keeps
 * standing on its own — nothing breaks and no error shows.
 */
export async function ensureStockModel(manifest) {
  if (stockExporting || !isManifest(manifest)) return false;
  if (state.settings.avatarStockModel && state.settings.avatarStockModelFor === manifest) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (!api.exportAvatarStock) return false;
  stockExporting = true;
  try {
    const url = await api.exportAvatarStock(manifest);
    if (!url) return false;
    const old = state.settings.avatarStockModel;
    await setSetting('avatarStockModel', url);
    await setSetting('avatarStockModelFor', manifest);
    if (old && old !== url) api.removeProfileImage(old).catch(() => {});
    return true;
  } catch {
    return false;
  } finally {
    stockExporting = false;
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
    this.pendingTurn = 0; // spin asked for while only the live frame is up
    this.idleTimer = 0;
    this.faceTimer = 0; // left side/back-on, he turns back front (below)
    this.returnWave = false; // a game just closed: wave as he reappears
    this.lastActivity = Date.now(); // for bored/sleepy when left alone
    this.sleeping = false;
    this.greeted = false; // time-of-day greeting, once per Home session
    this.dlActive = null; // downloads in flight, to spot one finishing
    // A click (or tap) on him pokes him: a fun gesture, like Y.
    this.el.addEventListener('click', () => this.handleAction('y'));
    // An achievement landed while he is standing there: he celebrates.
    // While a game runs the host is torn down, so this costs nothing.
    this.offAch = on('achievements', (e) => {
      if (e && e.appId && this.reactionsOn() && (this.offline || this.live)) this.celebrate();
    });
    // A download finishing while he stands there: he celebrates it.
    // The event also ticks with progress, so this only compares the
    // handful of in-flight ids — no polling of our own. The first
    // snapshot just records what was already running.
    this.offDl = on('downloads', () => {
      const items = (state.downloads && state.downloads.items) || [];
      const active = new Set(items.filter((d) => d.status === 'downloading' || d.status === 'installing').map((d) => d.appid));
      const was = this.dlActive;
      this.dlActive = active;
      if (!was || this.kind !== 'home' || !this.reactionsOn()) return;
      const finished = [...was].some((id) => !active.has(id) && items.some((d) => d.appid === id && d.status !== 'error'));
      if (finished && this.el.classList.contains('on') && !this.deep) this.celebrate();
    });
    this.live = null;
    this.offline = null;
    this.shownFor = null;
    this.offSettings = on('settings', (k) => {
      if (k === null || ['avatar3d', 'avatarOnBoot', 'avatarWhere', 'avatarManifest', 'avatarModel', 'avatarStockModel', 'profileName', 'avatarReactions'].includes(k)) this.sync();
    });
    this.offSleep = on('sleep', (asleep) => {
      // Back from a game (or the PC waking): he waves hello as Home
      // comes back, once he is actually standing there again.
      if (!asleep && this.kind === 'home') {
        this.returnWave = true;
        // Only for the return itself: if he is off-screen (a game tile
        // with "main" where) and shows up much later, no stale wave.
        clearTimeout(this.returnTimer);
        this.returnTimer = setTimeout(() => (this.returnWave = false), 20000);
      }
      this.sync();
    });
    this._vis = () => this.sync();
    document.addEventListener('visibilitychange', this._vis);
    // Home is drawn behind the boot stage from the first moment; the
    // figure must wait for Home itself, never stand on the dark logo or
    // press-PS screens (V41). The stage owns body.booting, so watch it:
    // booting on tears the Home figure down, booting off brings him in
    // with Home's build-in. The welcome host lives inside the stage and
    // is untouched by this.
    this._booting = document.body.classList.contains('booting');
    this._bootObs = new MutationObserver(() => {
      const booting = document.body.classList.contains('booting');
      if (booting === this._booting) return;
      this._booting = booting;
      if (this.kind === 'home') this.sync();
    });
    this._bootObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  /** Reactions to the quiet screens (idle gestures, return wave,
   *  celebration). He does not react to the selected game.
   *  avatarReactions off in Settings silences them all; the direct
   *  LT/RT/X/Y commands are Edley's and always stay. */
  reactionsOn() {
    return state.settings.avatarReactions !== false;
  }

  get active() {
    return !!(this.el.parentElement && this.el.offsetParent);
  }

  /** Home rolled down into the cards: he steps aside (see avatar.css). */
  setDeep(deep) {
    if (this.deep === !!deep) return;
    this.deep = !!deep;
    // Stepped aside: no idle gestures behind the cards.
    this.scheduleIdle();
  }

  /** Edley did something: the bored/sleepy clock starts over, and a
   *  sleeping figure wakes with a start. */
  activity() {
    this.lastActivity = Date.now();
    if (this.sleeping) {
      this.sleeping = false;
      if (this.reactionsOn() && this.el.classList.contains('on')) this.gesture('confused');
    }
  }

  /** One named gesture on whichever figure is up. */
  gesture(name) {
    if (this.offline) this.offline.gesture(name);
    else if (this.live) this.live.play(editorNameFor(name)).catch(() => {});
  }

  /**
   * Home tells him which tile is selected (explore/store/epicstore/
   * game…) and, on a game, which game — so his main animation is the
   * game's own (V42: football on FC), by itself, no triangle press.
   * Landing on a game starts that animation soon after; moving along
   * the row restarts the short wait, so walking the tiles does not
   * fire a gesture per tile, and one already playing is never cut.
   */
  setContext(type, gameName = null) {
    const changed = this.context !== type || this.gameName !== gameName;
    this.context = type;
    this.gameName = gameName;
    if (!changed) return;
    this.themeCount = 0;
    this.activity();
    this.sync();
    if (type === 'game' && this.reactionsOn()) this.scheduleIdle(1100);
  }

  /** The theme of the game in focus, or null. */
  theme() {
    return this.context === 'game' ? gameThemeFor(this.gameName) : null;
  }

  /**
   * His animations run by themselves (V42, Edley's ask — before, he
   * only moved when triangle was pressed, and the idle gaps were so
   * long it read as manual-only). On a game tile the main animation
   * is that game's theme (football on FC, driving on a racer, the
   * lightsaber on Star Wars), online prop when there is a connection
   * and the saved model's clip when there is not; on Explore and the
   * stores he looks around and shows off. A gesture already playing
   * is waited out, never cut. Torn down, deep in the cards, reactions
   * off or a game running all stop the clock outright — nothing of
   * this runs while a game is open.
   */
  scheduleIdle(delay = null) {
    if (this.kind !== 'home' || this.deep || !this.reactionsOn() || (!this.offline && !this.live)) {
      clearTimeout(this.idleTimer);
      this.idleTimer = 0;
      return;
    }
    // A wait already counting is left alone (V43): sync() and moving
    // between quiet screens used to restart the full 20-32s every
    // time, so on Home/Steam/Epic he barely ever gestured at all.
    if (delay === null && this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = 0;
    const wait = delay !== null ? delay : this.context === 'game' ? 8000 + Math.random() * 6000 : 9000 + Math.random() * 7000;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = 0;
      if (!this.el.classList.contains('on') || this.deep || !this.reactionsOn()) return;
      // Mid-gesture or mid-prop: wait for it to finish, then go.
      if (this.propBusy || (this.offline && this.offline.playing)) {
        this.scheduleIdle(2200);
        return;
      }
      this.autoGesture();
      this.scheduleIdle();
    }, wait);
  }

  /**
   * One themed gesture (V43): the game's main animation every other
   * time, and in between a shuffle bag of the theme's other clips —
   * football on FC without kick-kick-kick forever, and never the
   * same clip twice in a row.
   */
  themedGesture(theme) {
    this.themeCount = (this.themeCount || 0) + 1;
    if (this.themeCount % 2 === 1 || !theme.clips || theme.clips.length < 2) {
      this.gesture(theme.clip);
      return;
    }
    if (!this.themeBags) this.themeBags = new Map();
    if (!this.themeBags.has(theme.id)) {
      this.themeBags.set(theme.id, makeBag(theme.clips.filter((c) => c !== theme.clip)));
    }
    this.gesture(this.themeBags.get(theme.id).next());
  }

  /** One automatic gesture for where he is standing. */
  autoGesture() {
    // How long Edley has left him alone decides the mood: bored after
    // ~4 minutes, asleep after ~8 (snoring now and then until any
    // navigation or command wakes him — see activity()).
    const alone = Date.now() - this.lastActivity;
    if (alone > 4 * 60000) {
      const pool = alone > 8 * 60000 ? SLEEP_STOCK : BORED_STOCK;
      if (alone > 8 * 60000) this.sleeping = true;
      if (this.offline) this.offline.idleGesture(pool);
      else if (this.live) this.live.play(editorNameFor(pool[Math.floor(Math.random() * pool.length)])).catch(() => {});
      return;
    }
    const theme = this.theme();
    if (this.context === 'game') {
      if (theme && theme.prop && this.offline && Date.now() - (this.lastThemedPropAt || 0) > 50000 && this.propPerformance(false, theme.prop)) {
        this.lastThemedPropAt = Date.now();
        return;
      }
      if (theme) {
        this.themedGesture(theme);
        return;
      }
      // A game with no theme of its own: the fun cycle, by itself.
      if (this.offline) this.offline.interact();
      else if (this.live) this.live.play(editorNameFor(FUN_STOCK[this.funIdx++ % FUN_STOCK.length])).catch(() => {});
      return;
    }
    let pool = IDLE_STOCK;
    if (this.context === 'explore') pool = EXPLORE_STOCK;
    else if (this.context === 'store' || this.context === 'epicstore') pool = STORE_STOCK;
    // No free prop performance on the quiet screens (V43): a Halo
    // hammer or a lightsaber appearing on Home for no reason, bigger
    // than the figure beside it, is what Edley reported. Props stay
    // with their game (above) and with Y by hand.
    if (this.offline) this.offline.idleGesture(pool);
    else if (this.live) this.live.play(editorNameFor(pool[Math.floor(Math.random() * pool.length)])).catch(() => {});
  }

  /**
   * First time he stands on Home this session, he greets by the hour:
   * a stretch in the morning, a wave through the day, a yawn late at
   * night. Once only — the welcome screen and the return-from-game
   * wave are their own moments.
   */
  greet() {
    if (this.kind !== 'home' || this.greeted || this.returnWave || !this.reactionsOn()) return;
    this.greeted = true;
    const hour = new Date().getHours();
    setTimeout(() => {
      if (!this.el.classList.contains('on') || this.deep) return;
      if (hour >= 22 || hour < 6) this.gesture('yawn');
      else if (hour < 12) this.gesture('stretch');
      else this.wave();
    }, 900);
  }

  sync() {
    const s = state.settings;
    const lvl = s.profileLevel === false ? null : profileLevel(gamesIn('game').reduce((n, g) => n + playtimeOf(g), 0), achievementsUnlockedTotal());
    this.nameEl.textContent = [s.profileName || '', lvl ? t('Level {n}', { n: lvl.level }) : ''].filter(Boolean).join(' · ');
    const show = avatarShouldShow({
      enabled: s.avatar3d !== false,
      asleep: state.asleep,
      hidden: document.hidden,
      home: this.kind === 'home' && this.active,
      welcome: this.kind === 'welcome' && !!this.el.parentElement,
      onBoot: s.avatarOnBoot !== false,
      where: s.avatarWhere || 'main',
      context: this.context || 'explore',
      booting: document.body.classList.contains('booting'),
    });
    if (!show) {
      this.teardown();
      return;
    }
    const manifest = isManifest(s.avatarManifest) ? s.avatarManifest : null;
    const modelFresh = s.avatarModel && manifest && s.avatarModelFor === manifest;
    const stockFresh = modelFresh && s.avatarStockModel && s.avatarStockModelFor === manifest;
    const key = modelFresh ? `glb:${s.avatarModel}:${stockFresh ? s.avatarStockModel : ''}` : `live:${manifest || 'starter'}`;
    if (key === this.shownFor && (this.live || this.offline)) {
      // Already standing there (a settings flip, say): idle follows.
      this.scheduleIdle();
      return;
    }
    this.teardown();
    this.shownFor = key;
    if (modelFresh) this.showOffline(s.avatarModel, stockFresh ? s.avatarStockModel : null, manifest);
    else this.showLive(manifest);
  }

  async showOffline(model, stockModel = null, manifest = null) {
    const url = window.appUrl ? window.appUrl(model) : model;
    const stockUrl = stockModel ? (window.appUrl ? window.appUrl(stockModel) : stockModel) : null;
    const off = new OfflineAvatar(this.stage);
    this.offline = off;
    const ok = await off.show(url, { wave: this.kind === 'welcome', stockUrl }).catch(() => false);
    // No stock action model yet for this figure: export it once in the
    // background (needs the connection); when it lands, sync() stands
    // him back up with kick/drive in the Y cycle.
    if (ok && !stockModel && manifest) ensureStockModel(manifest).catch(() => false);
    if (this.offline !== off) return;
    if (ok) {
      this.el.classList.add('on');
      if (this.pendingTurn) {
        off.turnBy(this.pendingTurn);
        this.pendingTurn = 0;
        this.scheduleFaceFront();
      }
      this.scheduleIdle();
      this.greet();
      if (this.returnWave) {
        this.returnWave = false;
        if (this.reactionsOn()) setTimeout(() => this.offline === off && this.wave(), 700);
      }
    }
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
      // A live frame that comes back inside a white box (some
      // animations do) is hidden, not shown; the offline copy still
      // exports below and takes over transparent.
      if (await frame.whiteBox()) frame.frame.style.opacity = '0';
      if (this.live !== frame) return;
      this.el.classList.add('on');
      this.scheduleIdle();
      this.greet();
      if (this.returnWave) {
        this.returnWave = false;
        if (this.reactionsOn()) setTimeout(() => this.live === frame && this.wave(), 700);
      }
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
   * Only the live frame up (no saved model yet): export now, so LT/RT
   * spin for real as soon as the offline copy lands. Gestures already
   * work on the live frame meanwhile (play {clip}).
   */
  ensureModel() {
    if (this.offline || !this.live) return;
    const manifest = isManifest(state.settings.avatarManifest) ? state.settings.avatarManifest : null;
    if (manifest && state.settings.avatarModelFor !== manifest) {
      const frame = this.live;
      saveAvatarModel(frame, manifest).then((ok) => {
        if (ok && this.live === frame) this.sync();
      });
    }
  }

  wave() {
    if (this.offline) this.offline.wave();
    else if (this.live) this.live.play('Hello there!').catch(() => {});
  }

  playFun() {
    // Triangle keeps switching by hand (V42): on a game the main
    // animation is that game's theme — its prop online now and then,
    // its clip otherwise, alternating with the fun cycle — so FC
    // never pulls an axe again. Off a game, Y mixes the stock clips
    // from the saved model (offline) with a real carryable prop
    // online every fifth press. No connection, or the performance
    // fails: the stock gesture plays instead, no error on screen.
    // A gesture already playing finishes first; this one queues.
    this.yPresses = (this.yPresses || 0) + 1;
    const theme = this.theme();
    if (theme && theme.prop && this.yPresses % 3 === 0 && this.propPerformance(false, theme.prop)) return;
    if (theme && this.yPresses % 2 === 1) {
      this.themedGesture(theme);
      return;
    }
    if (!theme && this.yPresses % 5 === 0 && this.propPerformance()) return;
    if (this.offline) this.offline.interact();
    else if (this.live) this.live.play(editorNameFor(FUN_STOCK[this.funIdx++ % FUN_STOCK.length])).catch(() => {});
  }

  /**
   * A prop performance, online only: the live 360sona frame stands in
   * the same stage wearing a real carryable (or the one he already
   * wears) and plays its own 'Prop' clip; the saved offline figure
   * waits hidden underneath and comes back after. The item streams
   * from 360sona for these seconds and is never saved; his manifest
   * in Settings is untouched. At most once in ten minutes from the
   * idle reactions; Y asks directly. Returns false at once when it
   * cannot run (offline, no manifest, already performing, a game
   * running tears the host down anyway).
   */
  propPerformance(fromIdle = false, wantedItem = null) {
    if (this.propBusy || this.kind !== 'home' || this.deep) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    const manifest = isManifest(state.settings.avatarManifest) ? state.settings.avatarManifest : null;
    if (!manifest || !this.offline) return false;
    const now = Date.now();
    if (fromIdle && now - (this.lastPropAt || 0) < 10 * 60000) return false;
    this.lastPropAt = now;
    this.propBusy = true;
    const badProps = Array.isArray(state.settings.avatarPropWhiteBox) ? state.settings.avatarPropWhiteBox : [];
    const item = wantedItem || PROP_ITEMS[(this.propIdx = ((this.propIdx || 0) + 1) % PROP_ITEMS.length)];
    // A prop whose animation already showed the white box on this PC
    // is not performed again; the themed/stock gesture takes the moment.
    if (wantedItem && badProps.includes(item.id)) return false;
    const wrap = h('div', { class: 'sona-prop-stage' });
    // The live runtime frames the figure much closer than our offline
    // camera does, so unscaled he suddenly stood huge for the prop
    // and shrank back after (Edley's V42 report). Scale the whole
    // stage down around his feet so he keeps the offline size.
    wrap.style.cssText = 'position:absolute;inset:0;opacity:0;transition:opacity .35s ease;transform:scale(0.62);transform-origin:50% 88%';
    this.stage.append(wrap);
    const frame = new SonaFrame(wrap);
    this.propFrame = frame;
    const done = () => {
      clearTimeout(this.propTimer);
      this.propTimer = 0;
      if (this.propFrame === frame) this.propFrame = null;
      frame.destroy();
      wrap.remove();
      const canvas = this.stage.querySelector('canvas');
      if (canvas) canvas.style.visibility = '';
      this.propBusy = false;
      // A command pressed mid-performance plays now it has finished,
      // instead of being lost or cutting it (V42).
      if (this.pendingPropAction && this.el.classList.contains('on')) {
        const a = this.pendingPropAction;
        this.pendingPropAction = null;
        if (a === 'y') this.playFun();
        else if (a === 'x') this.wave();
      } else this.pendingPropAction = null;
    };
    this.propDone = done;
    (async () => {
      try {
        await frame.show(manifest, { clip: null });
        if (this.propFrame !== frame) return;
        // Already wearing a carryable of his own? That one performs.
        const worn = await frame.call('worn').catch(() => null);
        const ownItem = worn && Array.isArray(worn.worn)
          ? worn.worn.find((w) => w && (w.section === 'carryable' || String(w.id || '').startsWith('00001000-')))
          : null;
        const own = !!ownItem;
        if (own && !wantedItem && badProps.includes(ownItem.id)) throw new Error('white-box prop');
        // A themed performance wears the game's own prop even when he
        // already carries something else (V42: no axe on FC); a free
        // performance lets his own carryable perform.
        if (!own || wantedItem) await frame.call('wear', { id: item.id });
        if (this.propFrame !== frame) return;
        // Reveal first, then play: playing first spent the start of
        // the animation hidden behind the load (V43).
        const canvas = this.stage.querySelector('canvas');
        if (canvas) canvas.style.visibility = 'hidden';
        wrap.style.opacity = '1';
        await frame.play('Prop');
        if (this.propFrame !== frame) return;
        // Some prop animations lose the transparent background and
        // stand in a big white square (Edley's red-ball photo). A
        // snapshot a moment in proves it; then only this performance
        // ends, the offline figure returns, the prop is remembered
        // so it is not performed again, and the moment's own gesture
        // plays instead. Working props are untouched.
        setTimeout(async () => {
          if (this.propFrame !== frame) return;
          if (!(await frame.whiteBox())) return;
          if (this.propFrame !== frame) return;
          const badId = wantedItem ? item.id : (ownItem && ownItem.id) || item.id;
          const bad = Array.isArray(state.settings.avatarPropWhiteBox) ? state.settings.avatarPropWhiteBox : [];
          if (badId && !bad.includes(badId)) setSetting('avatarPropWhiteBox', [...bad, badId]).catch(() => {});
          done();
          const theme = this.theme();
          if (theme) this.themedGesture(theme);
          else if (this.offline) this.offline.idleGesture(IDLE_STOCK);
        }, 700);
        // Long enough for the prop's own animation to run to its end
        // instead of cutting in the middle (V42).
        this.propTimer = setTimeout(done, 9500);
      } catch {
        // No connection after all, or the service refused: the stock
        // gesture takes the moment, nothing breaks on screen.
        if (this.propFrame === frame) {
          done();
          // Fall back to the moment's own gesture, never a random
          // one: no crawl or sit landing on FC (V43).
          const theme = this.theme();
          if (theme) this.themedGesture(theme);
          else if (this.offline) this.offline.idleGesture(IDLE_STOCK);
        }
      }
    })();
    return true;
  }

  /**
   * Direct commands, whenever he is standing there: LT/RT spin, X waves,
   * Y plays. Nothing else is ours — arrows, confirm, Back, Guide and the
   * rest fall through, so Home navigates exactly as before. Spinning
   * the live frame is impossible (no turn call), so the turn is
   * remembered and applied when the exported model takes over.
   */
  handleAction(action) {
    if (this.deep) return false; // stepped aside while the cards are up
    if ((!this.offline && !this.live) || !this.el.classList.contains('on')) return false;
    // Mid prop performance the figure on screen is the live frame:
    // direct commands wait the few seconds out instead of moving the
    // hidden offline figure or navigating behind him.
    if (this.propBusy && ['l2', 'r2', 'x', 'y'].includes(action)) {
      if (action === 'x' || action === 'y') this.pendingPropAction = action;
      return true;
    }
    this.activity();
    // Any direct command is Edley playing with him: the turn-back-front
    // count below starts over, so it never fights whoever is spinning.
    if (action === 'l2' || action === 'r2' || action === 'x' || action === 'y') this.scheduleFaceFront();
    if (action === 'l2' || action === 'r2') {
      const deg = action === 'r2' ? 30 : -30;
      if (this.offline) this.offline.turnBy(deg);
      else {
        this.pendingTurn += deg;
        this.ensureModel();
      }
      return true;
    }
    if (action === 'x') {
      this.wave();
      return true;
    }
    if (action === 'y') {
      this.playFun();
      return true;
    }
    return false;
  }

  /**
   * Left side-on or back-on, he turns back to face front on his own
   * after a few seconds untouched (Edley's ask, V41): every LT/RT (or
   * X/Y) press restarts the count, and a gesture still playing is
   * waited out rather than turned through — the turn
   * itself is the offline figure's slow faceFront(). Home only; the
   * editor keeps whatever angle Edley leaves it at. Still only the
   * live frame up: the remembered spin is simply dropped, so a model
   * landing later does not turn him after the moment has passed.
   */
  scheduleFaceFront() {
    if (this.kind !== 'home') return;
    clearTimeout(this.faceTimer);
    this.faceTimer = setTimeout(() => this.faceFrontWhenFree(0), 4500);
  }

  faceFrontWhenFree(waited) {
    this.faceTimer = 0;
    if (this.offline && this.offline.playing && waited < 8000) {
      this.faceTimer = setTimeout(() => this.faceFrontWhenFree(waited + 600), 600);
      return;
    }
    if (this.offline) this.offline.faceFront();
    else this.pendingTurn = 0;
  }

  celebrate() {
    if (this.offline) this.offline.celebrate();
    else if (this.live) this.live.play('Hooray!').catch(() => {});
  }

  teardown() {
    if (this.propDone) this.propDone();
    this.propDone = null;
    this.pendingTurn = 0;
    clearTimeout(this.idleTimer);
    this.idleTimer = 0;
    clearTimeout(this.faceTimer);
    this.faceTimer = 0;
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
    this._bootObs && this._bootObs.disconnect();
    this.offSettings && this.offSettings();
    this.offSleep && this.offSleep();
    this.offAch && this.offAch();
    this.offDl && this.offDl();
    document.removeEventListener('visibilitychange', this._vis);
    this.el.remove();
  }
}
