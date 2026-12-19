// Friends and messages, in both interface modes. The main screen is the
// launcher's own, in the Game Base's dress (the quick menu's social panel):
// Steam friends with their presence, Discord conversations and servers —
// all easy on the pad, nothing heavy open. Choosing a conversation opens
// that conversation's own web page (Discord Web, Steam Chat on the web) in
// an embedded page, where reading and writing by text really works; going
// back destroys the page, and leaving the screen destroys it too, so no
// Steam or Discord app ever stays open behind and nothing polls. Signing
// in happens once inside the page; the session is kept in that page's own
// profile on this PC (src-tauri/src/webview.rs, main/main.js
// guardWebviews). Settings › Users and Accounts › Social picks the tab it
// opens on, the pointer speed in the web page, and can sign either
// service out (the saved session is erased).
//
// The Discord app (V47, Settings › Social › Open and Close Discord With
// the Social Screen, on by default): entering this screen opens Discord
// minimized if it is installed and not running, so the native list fills
// with conversations and servers by itself; leaving the screen — or a
// game starting — closes it again. Only the Discord the launcher opened
// is ever closed: one that was already open stays the user's (the
// backends keep ownership, main/discord.js and src-tauri/src/discord.rs).
// Without Discord installed nothing changes and the web page works.
//
// The native lists come from what the launcher already knows: Steam
// friends from the Web API key (Settings › Steam Friends) and Discord
// conversations/servers from the local connection (Settings › Discord).
// Without those, the screen still offers the service's web page directly,
// which needs neither app nor key. The controller drives the web page
// with the right-stick pointer (ui/webpointer.js): cross clicks, a text
// field gets the on-screen keyboard, and square sends Enter.

import { h, timeAgo } from '../util.js';
import { icon } from '../icons.js';
import { api, state, on } from '../state.js';
import { sfx } from '../sound.js';
import { mountOverlay, FocusList } from './overlay.js';
import { renderHints } from './glyphs.js';
import { WebPointer } from './webpointer.js';
import { steam, loadFriends, friendsList, presenceText } from '../steamfriends.js';
import { party, loadDiscord, conversations, discordGuilds, discordTextChannels, rememberDiscordChannel } from '../discord.js';
import { t } from '../i18n.js';

const PAGES = {
  steam: { partition: 'persist:steamchat', start: 'https://steamcommunity.com/chat/' },
  discord: { partition: 'persist:discordchat', start: 'https://discord.com/app' },
};

// Pointer speed in the web page (Settings › Social). The old fixed speed
// crossed the whole page in about a second and was hard to aim with on
// the TV; even Fast is slower than that now.
const POINTER_SPEEDS = { slow: 0.28, normal: 0.45, fast: 0.75 };

let openCtl = null;

function makePage(which, url) {
  const page = PAGES[which];
  const w = document.createElement('webview');
  w.className = 'social-webview';
  w.setAttribute('partition', page.partition);
  // Sign-in pop-ups open in this same view.
  w.setAttribute('allowpopups', '');
  w.setAttribute('useragent', navigator.userAgent.replace(/ (?:Electron|ps5[\w-]*)\/\S+/gi, ''));
  w.setAttribute('src', url || page.start);
  return w;
}

/**
 * Sign a service out of its web page: the saved session (cookies and site
 * data in that page's profile) is erased, so the next visit asks to sign
 * in again. The page is created hidden just for this and destroyed right
 * after; nothing stays open. Resolves true when it was erased.
 */
export async function clearSocialSession(which) {
  const page = PAGES[which];
  if (!page) return false;
  const box = h('div', { class: 'social-clear-box' });
  const w = makePage(which);
  box.append(w);
  document.body.append(box);
  try {
    await new Promise((resolve) => {
      const done = () => resolve();
      w.addEventListener('dom-ready', done, { once: true });
      w.addEventListener('did-fail-load', done, { once: true });
      setTimeout(done, 8000);
    });
    if (typeof w.clearBrowsingData === 'function') await w.clearBrowsingData();
    else if (api.clearWebSession) await api.clearWebSession(page.partition);
    else return false;
    return true;
  } catch {
    return false;
  } finally {
    w.remove();
    box.remove();
  }
}

/**
 * Open the screen. tab: 'steam' | 'discord' (default: the Social setting).
 * openSettings sends the setup rows to Settings (category 'users').
 */
export function openSocial({ tab = null, openSettings = null } = {}) {
  if (openCtl && !openCtl.closed) return openCtl;

  let current =
    tab === 'steam' || tab === 'discord'
      ? tab
      : state.settings && state.settings.socialStartTab === 'steam'
        ? 'steam'
        : 'discord';
  let view = 'list'; // 'list' (native) | 'web' (one conversation's page)
  let guild = null; // Discord: the server whose text channels are listed
  let web = null;
  let webUrl = null;
  let veilTimer = 0;
  let guilds = null; // Discord servers, once loaded
  let channels = null; // the open server's text channels
  let loadError = '';

  const tabBtn = (id, ic, label) =>
    h(
      'button',
      { class: 'social-tab fx', dataset: { tab: id }, onclick: () => setTab(id) },
      h('span', { class: 'social-tab-ic', html: icon(ic) }),
      h('span', { text: label })
    );
  const tabs = { steam: tabBtn('steam', 'steam', 'Steam'), discord: tabBtn('discord', 'discord', 'Discord') };
  const title = h('div', { class: 'social-title', text: t('Friends and Messages') });
  const list = h('div', { class: 'social-list' });
  const veilText = h('div', { class: 'social-veil-text', text: t('Loading…') });
  const veil = h(
    'div',
    { class: 'social-veil' },
    h('div', { class: 'spinner' }),
    veilText,
    h('div', {
      class: 'social-veil-sub',
      text: t('Sign in once and the session stays saved on this PC. Going back closes the page for good — nothing stays open behind.'),
    })
  );
  const box = h('div', { class: 'social-web loading', hidden: true }, veil);
  const hints = h('div', { class: 'social-hints' });
  const root = h(
    'div',
    { class: 'overlay social-overlay' },
    h(
      'div',
      { class: 'social' },
      h(
        'div',
        { class: 'social-head' },
        h('span', { class: 'social-head-ic', html: icon('friends') }),
        title,
        h('div', { class: 'social-tabs' }, tabs.steam, tabs.discord)
      ),
      list,
      box,
      hints
    )
  );

  const speed = POINTER_SPEEDS[state.settings && state.settings.socialPointerSpeed] || POINTER_SPEEDS.normal;
  const pointer = new WebPointer(box, { getWeb: () => web, onWake: () => pointer.show(), speed });
  const nav = new FocusList([]);
  let rows = []; // [{ el, run }] in focus order

  function renderHintsFor() {
    renderHints(
      hints,
      view === 'web'
        ? [
            ['rstick', 'Move'],
            ['confirm', 'Click'],
            ['x', 'Send'],
            ['y', 'Refresh'],
            ['back', 'Back'],
          ]
        : [
            [['l1', 'r1'], 'Switch Tabs'],
            ['confirm', 'Select'],
            ['y', 'Refresh'],
            ['back', guild ? 'Back' : 'Close'],
          ]
    );
  }

  /* ------------------------- the native list ------------------------- */

  function row({ img = null, ic = null, name, sub = '', badge = '', chip = '', dot = '', run }) {
    const av = h('span', { class: `social-av${ic ? ' icon' : ''}` });
    if (img) av.append(h('img', { src: img, alt: '' }));
    else if (ic) av.innerHTML = icon(ic);
    else av.textContent = (name || '?').charAt(0).toUpperCase();
    const el = h(
      'button',
      { class: 'social-row fx', onclick: () => run && run() },
      av,
      dot ? h('span', { class: `social-dot ${dot}` }) : null,
      h(
        'span',
        { class: 'social-row-text' },
        h('b', { text: name }),
        sub ? h('em', { text: sub }) : null
      ),
      chip ? h('span', { class: 'social-chip', text: chip }) : null,
      badge ? h('span', { class: 'social-badge', text: badge }) : null,
      h('span', { class: 'social-chev', html: icon('chevronRight') })
    );
    rows.push({ el, run });
    return el;
  }

  const section = (label) => h('div', { class: 'social-section', text: label });
  const note = (text) => h('div', { class: 'social-note', text });

  function openWeb(which, url, name) {
    view = 'web';
    webUrl = url || PAGES[which].start;
    title.textContent = name || t('Friends and Messages');
    list.hidden = true;
    box.hidden = false;
    renderHintsFor();
    mount(which, webUrl);
    requestAnimationFrame(() => requestAnimationFrame(() => view === 'web' && pointer.show()));
  }

  function closeWeb() {
    // The page is destroyed, not hidden: nothing stays open behind.
    if (web) web.remove();
    web = null;
    webUrl = null;
    view = 'list';
    title.textContent = guild ? guild.name : t('Friends and Messages');
    box.hidden = true;
    list.hidden = false;
    renderHintsFor();
    renderList();
  }

  function discordRows() {
    const out = [
      row({
        ic: 'discord',
        name: t('Open Discord on the Web'),
        sub: t('Servers, groups and direct messages — read and write there'),
        run: () => openWeb('discord', PAGES.discord.start, 'Discord'),
      }),
    ];
    const st = party.state;
    if (!st || st.status !== 'ready') {
      out.push(
        note(
          t('The list of conversations and servers here needs Discord connected once in Settings › Discord. The web page above works without it — nothing stays open behind.')
        )
      );
      return out;
    }
    const convs = conversations();
    if (convs.length) {
      out.push(section(t('Recent Conversations')));
      for (const c of convs) {
        out.push(
          row({
            img: c.icon,
            ic: c.guildId && !c.icon ? 'chat' : null,
            name: c.name,
            sub: [c.guildName, c.last, timeAgo(c.time)].filter(Boolean).join(' · '),
            badge: c.unread ? String(c.unread) : '',
            run: () => {
              rememberDiscordChannel(c);
              openWeb('discord', `https://discord.com/channels/${c.guildId || '@me'}/${c.channelId}`, c.name);
            },
          })
        );
      }
    }
    out.push(section(t('Servers')));
    if (loadError) out.push(note(loadError));
    else if (!guilds) out.push(note(t('Loading your servers…')));
    else if (!guilds.length) out.push(note(t('No servers yet.')));
    else
      for (const g of guilds) {
        out.push(
          row({
            img: g.icon,
            name: g.name,
            sub: t('Text channels'),
            run: () => openGuild(g),
          })
        );
      }
    return out;
  }

  function channelRows() {
    const out = [];
    if (loadError) out.push(note(loadError));
    else if (!channels) out.push(note(t('Loading channels…')));
    else if (!channels.length) out.push(note(t('This server has no text channels.')));
    else
      for (const c of channels) {
        out.push(
          row({
            ic: 'chat',
            name: `# ${c.name}`,
            sub: c.topic || '',
            run: () => {
              // Going there to read and write makes it a recent
              // conversation — his own messages raise no notification,
              // so without this the channel never showed up there.
              rememberDiscordChannel({ channelId: c.id, guildId: guild.id, guildName: guild.name, name: `# ${c.name}`, icon: guild.icon || null });
              openWeb('discord', `https://discord.com/channels/${guild.id}/${c.id}`, `# ${c.name}`);
            },
          })
        );
      }
    return out;
  }

  function steamRows() {
    const out = [
      row({
        ic: 'steam',
        name: t('Open Steam Chat on the Web'),
        sub: t('Your friends and conversations — read and write there'),
        run: () => openWeb('steam', PAGES.steam.start, t('Steam Chat')),
      }),
    ];
    const st = steam.state;
    if (!st || !st.configured) {
      // One-time key setup, one press away: the row lands in
      // Settings › Users and Accounts › Steam Friends. With the key
      // saved, this list fills by itself when the screen opens —
      // fetched then, no Steam app open behind, no polling.
      if (openSettings)
        out.push(
          row({
            ic: 'settings',
            name: t('Set Up Steam Friends'),
            sub: t('One-time key in Settings › Users and Accounts › Steam Friends'),
            run: () => {
              finish();
              openSettings('Steam Friends');
            },
          })
        );
      out.push(
        note(
          t('The friends list here needs the one-time Steam key from Settings. The web chat above works without it — nothing stays open behind.')
        )
      );
      return out;
    }
    if (!st.updated) {
      out.push(note(st.status === 'error' ? t('Couldn’t load your friends. Press triangle to try again.') : t('Loading your friends…')));
      return out;
    }
    const listF = friendsList();
    if (!listF.length) {
      out.push(note(t('No friends yet.')));
      return out;
    }
    const online = listF.filter((f) => f.state !== 'offline');
    const offline = listF.filter((f) => f.state === 'offline');
    const friendRow = (f) =>
      row({
        img: f.avatar,
        name: f.name,
        sub: presenceText(f),
        dot: f.state === 'offline' ? 'off' : f.state === 'away' || f.state === 'snooze' ? 'away' : 'on',
        chip: f.game && f.lobby ? t('Joinable') : '',
        // Steam Chat on the web has no per-friend address to open; the
        // page opens on the chat list and the friend is one click there.
        run: () => openWeb('steam', PAGES.steam.start, f.name),
      });
    if (online.length) out.push(section(t('Online: {n}', { n: online.length })), ...online.map(friendRow));
    if (offline.length) out.push(section(t('Offline: {n}', { n: offline.length })), ...offline.map(friendRow));
    return out;
  }

  function renderList() {
    if (view !== 'list') return;
    rows = [];
    const els = current === 'discord' ? (guild ? channelRows() : discordRows()) : steamRows();
    list.replaceChildren(...els);
    nav.setItems(rows.map((r) => r.el), Math.min(nav.index < 0 ? 0 : nav.index, Math.max(0, rows.length - 1)));
    nav.current?.scrollIntoView({ block: 'nearest' });
  }

  async function openGuild(g) {
    guild = g;
    channels = null;
    loadError = '';
    title.textContent = g.name;
    nav.setItems([]);
    renderHintsFor();
    renderList();
    try {
      channels = await discordTextChannels(g.id);
    } catch (err) {
      loadError = String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
    if (guild === g) renderList();
  }

  async function loadData(fresh = false) {
    if (current === 'discord') {
      await loadDiscord();
      const st = party.state;
      if (st && st.status === 'ready' && !guild) {
        try {
          guilds = await discordGuilds(fresh);
          loadError = '';
        } catch (err) {
          loadError = String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        }
      }
    } else {
      await loadFriends({ refresh: fresh });
    }
    renderList();
  }

  // Discord coming up behind the screen (opened with it, V47): when the
  // connection lands, the list reloads by itself — conversations and
  // servers fill in with no button pressed, and the web page stays
  // usable meanwhile. Status changes just redraw the note. The listener
  // lives only while this screen is open (cleanup removes it).
  let lastDiscordStatus = party.state && party.state.status;
  const offDiscord = on('discord', () => {
    const status = party.state && party.state.status;
    if (status === lastDiscordStatus) return;
    const was = lastDiscordStatus;
    lastDiscordStatus = status;
    if (current !== 'discord' || view !== 'list' || guild) return;
    if (status === 'ready' && was !== 'ready') loadData(true);
    else renderList();
  });

  /* --------------------------- the web page -------------------------- */

  function mount(which, url) {
    if (web) web.remove();
    const w = makePage(which, url);
    web = w;
    box.prepend(w);
    box.classList.add('loading');
    veilText.textContent = t('Loading…');
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => box.classList.remove('loading'), 15000);
    w.addEventListener('dom-ready', () => {
      if (web !== w) return;
      try {
        // Readable on the TV: about 1150 CSS pixels across the box.
        w.setZoomFactor(Math.max(0.75, Math.min(1.3, (box.clientWidth || 1150) / 1150)));
      } catch {}
      clearTimeout(veilTimer);
      veilTimer = setTimeout(() => web === w && box.classList.remove('loading'), 500);
    });
    w.addEventListener('did-fail-load', (e) => {
      if (web !== w || !e.isMainFrame) return;
      clearTimeout(veilTimer);
      veilText.textContent = t('Couldn’t load the page. Check the connection and press triangle to try again.');
    });
  }

  function setTab(id) {
    if (view === 'web') closeWeb();
    if (id === current && !guild) return;
    current = id;
    guild = null;
    channels = null;
    loadError = '';
    title.textContent = t('Friends and Messages');
    sfx.tab();
    tabs.steam.classList.toggle('on', current === 'steam');
    tabs.discord.classList.toggle('on', current === 'discord');
    nav.setItems([]);
    renderHintsFor();
    renderList();
    loadData();
  }

  function refresh() {
    sfx.select();
    if (view === 'web') {
      if (!web) return;
      box.classList.add('loading');
      veilText.textContent = t('Loading…');
      clearTimeout(veilTimer);
      veilTimer = setTimeout(() => box.classList.remove('loading'), 15000);
      try {
        web.loadURL(webUrl || PAGES[current].start).catch(() => {});
      } catch {}
    } else if (guild) openGuild(guild);
    else loadData(true);
  }

  // Square: Enter in the page — how both chats send the message written
  // with the on-screen keyboard.
  function sendEnter() {
    if (!web) return;
    sfx.select();
    try {
      web.focus();
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      web.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    } catch {}
    setTimeout(() => pointer.release(), 120);
  }

  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(veilTimer);
    offDiscord();
    pointer.destroy();
    if (web) web.remove();
    web = null;
    // Leaving the screen closes the Discord the launcher opened with
    // it. Unconditional (the setting only gates opening): the backend
    // no-ops when Discord was already the user's own.
    if (api.discordCloseApp) api.discordCloseApp().catch(() => {});
    if (openCtl === ctl) openCtl = null;
  };
  const finish = () => {
    cleanup();
    ctl.close();
  };

  const ctl = mountOverlay(
    root,
    (action) => {
      if (view === 'web') {
        switch (action) {
          case 'back':
            sfx.back();
            closeWeb();
            break;
          case 'confirm':
            pointer.click();
            break;
          case 'x':
            sendEnter();
            break;
          case 'y':
            refresh();
            break;
          case 'up':
          case 'down':
            pointer.scroll(action === 'up' ? -1 : 1);
            break;
          default:
            sfx.bump();
        }
        return true;
      }
      switch (action) {
        case 'back':
          sfx.back();
          if (guild) {
            guild = null;
            channels = null;
            loadError = '';
            title.textContent = t('Friends and Messages');
            nav.setItems([]);
            renderHintsFor();
            renderList();
          } else finish();
          break;
        case 'l1':
        case 'left':
          setTab('steam');
          break;
        case 'r1':
        case 'right':
          setTab('discord');
          break;
        case 'up':
        case 'down':
          if (nav.move(action === 'up' ? -1 : 1)) {
            sfx.move();
            nav.current?.scrollIntoView({ block: 'nearest' });
          } else sfx.bump();
          break;
        case 'confirm': {
          const r = rows[nav.index];
          if (r && r.run) {
            sfx.select();
            r.run();
          } else sfx.bump();
          break;
        }
        case 'y':
          refresh();
          break;
        default:
          sfx.bump();
      }
      return true;
    },
    { onClose: cleanup, dimApp: true }
  );
  openCtl = ctl;
  sfx.open();
  tabs.steam.classList.toggle('on', current === 'steam');
  tabs.discord.classList.toggle('on', current === 'discord');
  renderHintsFor();
  renderList();
  loadData();
  // Discord opens with the screen (minimized, if installed and not
  // already running) so the native list fills; the state listener above
  // reloads it when the connection lands. No Discord installed, or the
  // option off: nothing happens and the web page works as before.
  if ((!state.settings || state.settings.discordWithSocialScreen !== false) && api.discordOpenApp) {
    api.discordOpenApp().catch(() => {});
  }
  return ctl;
}
