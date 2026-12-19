// Discord voice control over Discord's local RPC pipe (\\.\pipe\discord-ipc-N).
//
// Voice control needs the `rpc` OAuth scopes, which Discord only grants to an
// application's own developers. So the user creates an application in the
// Discord Developer Portal and enters its Application ID + Client Secret
// once; Discord then shows an "Authorize" prompt and we keep the token
// (encrypted with Windows DPAPI via Electron's safeStorage).
//
// Messages: with rpc.notifications.read Discord reports every notification
// (DMs, mentions); with messages.read the launcher can load a channel's
// recent messages and follow new ones. Discord's local RPC has no way to send
// messages, so replying opens the conversation in Discord itself.
//
// Recent conversations (V50): notifications alone never showed a server
// channel the user wrote in himself — his own message raises no
// notification. So recents are kept between runs and fed from every way a
// conversation is touched: a notification, opening the channel here (the
// social screen's web page or the native chat), a new message in a
// remembered channel (MESSAGE_CREATE, subscribed per recent), and the
// channel history Discord hands back when a server's channels or the
// direct chats are listed (his own last message there seeds the list).
//
// The app itself (V47): Friends and Messages can open Discord with the
// screen and close it on the way out (Settings › Social), so the native
// list fills with conversations and servers while nothing stays open
// behind. Ownership is strict: the launcher only ever closes a Discord it
// opened itself, when none was running before. A Discord the user had
// already opened is never touched — not on leaving the screen, not when a
// game starts, not when the launcher quits.

const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
let safeStorage = null;
let shell = null;
try {
  ({ safeStorage, shell } = require('electron'));
} catch {} // plain Node (tests): only credential sealing and openInDiscord need Electron

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const SCOPES = ['rpc', 'rpc.voice.read', 'rpc.voice.write', 'rpc.notifications.read', 'messages.read'];
const MESSAGE_SCOPES = ['rpc.notifications.read', 'messages.read'];
const REDIRECT_URI = 'http://localhost';
const TOKEN_URL = 'https://discord.com/api/oauth2/token';

let nonceSeq = 0;
const nonce = () => `${Date.now().toString(36)}-${++nonceSeq}`;

/* The Discord app's own lifecycle (open with Friends and Messages) ------- */

// Stable first, then the test builds; each installs under its own folder
// in %LOCALAPPDATA% with an Update.exe beside app-<version>\<exe>.
const DISCORD_VARIANTS = [
  { dir: 'Discord', exe: 'Discord.exe' },
  { dir: 'DiscordPTB', exe: 'DiscordPTB.exe' },
  { dir: 'DiscordCanary', exe: 'DiscordCanary.exe' },
];

const runHidden = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') }));
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Image names (lowercase) at the start of a `tasklist /NH` line. */
function runningImages(stdout) {
  const out = new Set();
  for (const line of String(stdout || '').toLowerCase().split(/\r?\n/)) {
    const m = /^\s*(\S+\.exe)(?:\s|$)/.exec(line);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * The installed Discord under %LOCALAPPDATA%, or null. The standard way in
 * is Update.exe --processStart <exe> (it also applies pending updates);
 * the newest app-<version> folder is the fallback when Update.exe is gone.
 */
function findDiscordInstall(base = process.env.LOCALAPPDATA || '') {
  if (!base) return null;
  for (const v of DISCORD_VARIANTS) {
    const dir = path.join(base, v.dir);
    const updateExe = path.join(dir, 'Update.exe');
    if (fs.existsSync(updateExe)) return { ...v, updateExe, appExe: null };
    let apps = [];
    try {
      apps = fs
        .readdirSync(dir)
        .filter((n) => /^app-/i.test(n))
        .sort()
        .reverse();
    } catch {}
    for (const app of apps) {
      const appExe = path.join(dir, app, v.exe);
      if (fs.existsSync(appExe)) return { ...v, updateExe: null, appExe };
    }
  }
  return null;
}

class DiscordBridge {
  constructor({ file, send }) {
    this.file = file;
    this.send = send;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.retryTimer = null;
    this.pushTimer = null;
    // The Discord app this launcher opened for Friends and Messages (its
    // exe name), or null. Only this one is ever closed by the launcher.
    this.ownedApp = null;
    this.appQueue = Promise.resolve(); // open/close of the app, one at a time
    this.appConnectTimer = null;
    // After the launcher closes its own Discord, the pipe retry stays off:
    // nothing polls for a Discord that is meant to be closed (a game is
    // running, or the social screen is gone). Opening the screen again —
    // or connecting by hand in Settings — turns it back on.
    this.suppressRetry = false;
    this.channelSubs = null;
    this.recentSubs = new Set(); // channels followed for MESSAGE_CREATE
    this.creds = this.loadCreds();
    this.state = {
      configured: !!(this.creds.clientId && this.creds.secret),
      clientId: this.creds.clientId || '',
      authorized: !!this.creds.access,
      status: 'idle', // idle | setup | connecting | offline | authorizing | needs-auth | ready | error
      error: null,
      user: null,
      voice: null, // { mute, deaf, input, output }
      messages: false, // Discord allowed message notifications / reading
      // Recent conversations, newest first, kept between runs:
      // { channelId, guildId, guildName, name, icon, last, time, unread }
      conversations: (Array.isArray(this.creds.recents) ? this.creds.recents : [])
        .filter((c) => c && /^\d+$/.test(String(c.channelId || '')))
        .slice(0, 12)
        .map((c) => ({ ...c, unread: 0 })),
      channel: null, // { id, name, guild }
      members: [], // [{ id, name, avatar, mute, deaf, speaking, volume, self }]
    };
    if (!this.state.configured) this.state.status = 'setup';
  }

  /* -------------------------------------------------------------- */
  /* Credentials                                                    */
  /* -------------------------------------------------------------- */

  loadCreds() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  saveCreds() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.creds, null, 2));
    } catch (err) {
      console.error('[discord] failed to save credentials', err);
    }
  }

  seal(text) {
    if (!text) return null;
    if (safeStorage && safeStorage.isEncryptionAvailable()) return { enc: true, v: safeStorage.encryptString(text).toString('base64') };
    return { enc: false, v: Buffer.from(text, 'utf8').toString('base64') };
  }

  open(box) {
    if (!box) return null;
    try {
      const raw = Buffer.from(box.v, 'base64');
      return box.enc ? safeStorage && safeStorage.decryptString(raw) : raw.toString('utf8');
    } catch {
      return null;
    }
  }

  setup({ clientId, secret }) {
    if (clientId !== undefined) {
      const id = String(clientId).trim();
      if (id && !/^\d{15,22}$/.test(id)) throw new Error('The Application ID is the long number on the app’s General Information page.');
      if (id !== this.creds.clientId) {
        this.creds.access = null;
        this.creds.refresh = null;
      }
      this.creds.clientId = id;
    }
    if (secret !== undefined && String(secret).trim()) this.creds.secret = this.seal(String(secret).trim());
    this.saveCreds();
    this.state.configured = !!(this.creds.clientId && this.creds.secret);
    this.state.clientId = this.creds.clientId || '';
    this.state.authorized = !!this.creds.access;
    if (!this.state.configured) this.setStatus('setup');
    else if (this.state.status === 'setup') this.setStatus('idle');
    this.push();
    return this.publicState();
  }

  forget() {
    this.close();
    this.creds = {};
    this.saveCreds();
    Object.assign(this.state, { configured: false, clientId: '', authorized: false, user: null, voice: null, channel: null, members: [], conversations: [], error: null });
    this.setStatus('setup');
    return this.publicState();
  }

  /* -------------------------------------------------------------- */
  /* State                                                          */
  /* -------------------------------------------------------------- */

  publicState() {
    return { ...this.state, members: this.state.members.slice() };
  }

  setStatus(status, error = null) {
    this.state.status = status;
    this.state.error = error;
    this.push();
  }

  push() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.send('discord:state', this.publicState()), 40);
  }

  /* -------------------------------------------------------------- */
  /* Pipe transport                                                 */
  /* -------------------------------------------------------------- */

  write(op, payload) {
    if (!this.sock) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    this.sock.write(Buffer.concat([head, body]));
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (this.buf.length < 8 + len) break;
      const body = this.buf.subarray(8, 8 + len).toString('utf8');
      this.buf = this.buf.subarray(8 + len);
      let msg = null;
      try {
        msg = JSON.parse(body);
      } catch {}
      this.onMessage(op, msg);
    }
  }

  onMessage(op, msg) {
    if (op === OP.PING) return this.write(OP.PONG, msg);
    if (op === OP.CLOSE) {
      const reason = (msg && msg.message) || 'Discord closed the connection';
      this.close();
      this.setStatus('error', /client id|invalid/i.test(reason) ? 'Discord rejected the Application ID. Check it in Settings.' : reason);
      return;
    }
    if (!msg) return;
    if (msg.nonce && this.pending.has(msg.nonce)) {
      const p = this.pending.get(msg.nonce);
      this.pending.delete(msg.nonce);
      clearTimeout(p.timer);
      if (msg.evt === 'ERROR') p.reject(Object.assign(new Error((msg.data && msg.data.message) || 'Discord error'), { code: msg.data && msg.data.code }));
      else p.resolve(msg.data);
      return;
    }
    if (msg.cmd === 'DISPATCH') this.onEvent(msg.evt, msg.data || {});
  }

  request(cmd, args = {}, { evt, timeout = 10000 } = {}) {
    if (!this.sock) return Promise.reject(new Error('Not connected to Discord'));
    return new Promise((resolve, reject) => {
      const n = nonce();
      const timer = setTimeout(() => {
        this.pending.delete(n);
        reject(new Error(`${cmd} timed out`));
      }, timeout);
      this.pending.set(n, { resolve, reject, timer });
      const payload = { cmd, args, nonce: n };
      if (evt) payload.evt = evt;
      this.write(OP.FRAME, payload);
    });
  }

  openPipe() {
    return new Promise((resolve, reject) => {
      let i = 0;
      const tryNext = () => {
        if (i > 9) return reject(new Error('Discord is not running'));
        const sock = net.connect(`\\\\?\\pipe\\discord-ipc-${i++}`);
        sock.once('connect', () => {
          sock.removeAllListeners('error');
          resolve(sock);
        });
        sock.once('error', () => tryNext());
      };
      tryNext();
    });
  }

  close() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.sock) {
      const s = this.sock;
      this.sock = null;
      try {
        s.destroy();
      } catch {}
    }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Disconnected'));
    }
    this.pending.clear();
    this.buf = Buffer.alloc(0);
    this.channelSubs = null;
    this.recentSubs.clear();
  }

  /* -------------------------------------------------------------- */
  /* Connect / authorize                                            */
  /* -------------------------------------------------------------- */

  /** interactive: allowed to show Discord's "Authorize" prompt. */
  async connect({ interactive = false } = {}) {
    if (interactive) this.suppressRetry = false; // connecting by hand re-arms the retry
    if (!this.state.configured) {
      this.setStatus('setup');
      return this.publicState();
    }
    if (this.connecting) return this.connecting;
    this.connecting = this._connect(interactive).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  async _connect(interactive) {
    this.close();
    this.setStatus('connecting');
    let sock;
    try {
      sock = await this.openPipe();
    } catch {
      this.setStatus('offline', 'Discord isn’t running.');
      this.scheduleRetry();
      return this.publicState();
    }
    this.sock = sock;
    sock.on('data', (c) => this.onData(c));
    sock.on('close', () => {
      if (this.sock !== sock) return;
      this.sock = null;
      Object.assign(this.state, { channel: null, members: [] });
      this.setStatus('offline', 'Lost the connection to Discord.');
      this.scheduleRetry();
    });
    sock.on('error', () => {});

    const ready = new Promise((resolve, reject) => {
      this.readyWaiter = { resolve, reject };
      setTimeout(() => reject(new Error('Discord did not answer')), 8000);
    });
    this.write(OP.HANDSHAKE, { v: 1, client_id: this.creds.clientId });
    try {
      const data = await ready;
      if (data && data.user) this.state.user = this.describeUser(data.user);
    } catch (err) {
      if (this.state.status === 'connecting') this.setStatus('error', err.message);
      return this.publicState();
    }

    try {
      await this.authenticate(interactive);
    } catch (err) {
      if (err.needsAuth) this.setStatus('needs-auth', err.message);
      else this.setStatus('error', err.message);
      return this.publicState();
    }

    this.setStatus('ready');
    await this.afterAuth();
    return this.publicState();
  }

  scheduleRetry() {
    clearTimeout(this.retryTimer);
    if (this.suppressRetry || !this.state.configured || !this.creds.access) return;
    this.retryTimer = setTimeout(() => this.connect({ interactive: false }), 15000);
  }

  /** Authorized before messages were supported: Discord has to ask once more. */
  needsMessageScopes() {
    const have = this.creds.scopes || [];
    return !MESSAGE_SCOPES.every((s) => have.includes(s));
  }

  async authenticate(interactive) {
    let token = this.open(this.creds.access);
    if (interactive && this.needsMessageScopes()) token = null;
    if (token && this.creds.expires && Date.now() > this.creds.expires - 60000) token = await this.refreshToken();
    if (token) {
      try {
        await this.request('AUTHENTICATE', { access_token: token });
        return;
      } catch {
        token = await this.refreshToken();
        if (token) {
          try {
            await this.request('AUTHENTICATE', { access_token: token });
            return;
          } catch {}
        }
      }
    }
    if (!interactive) throw Object.assign(new Error('Connect the launcher to Discord in Settings.'), { needsAuth: true });

    this.setStatus('authorizing');
    let code;
    try {
      const res = await this.request('AUTHORIZE', { client_id: this.creds.clientId, scopes: SCOPES }, { timeout: 120000 });
      code = res && res.code;
    } catch (err) {
      throw Object.assign(new Error(/cancel|denied|closed/i.test(err.message) ? 'The request was declined in Discord.' : err.message), { needsAuth: true });
    }
    if (!code) throw Object.assign(new Error('Discord did not return an authorization code.'), { needsAuth: true });
    token = await this.exchange({ grant_type: 'authorization_code', code });
    await this.request('AUTHENTICATE', { access_token: token });
  }

  async exchange(params) {
    const secret = this.open(this.creds.secret);
    if (!secret) throw Object.assign(new Error('Enter the Client Secret in Settings.'), { needsAuth: true });
    const attempt = async (withRedirect) => {
      const body = new URLSearchParams({ client_id: this.creds.clientId, client_secret: secret, ...params });
      if (withRedirect && params.grant_type === 'authorization_code') body.set('redirect_uri', REDIRECT_URI);
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(15000),
      });
      const json = await res.json().catch(() => ({}));
      return { ok: res.ok, json };
    };
    let r = await attempt(true);
    if (!r.ok && params.grant_type === 'authorization_code' && /redirect/i.test(JSON.stringify(r.json))) r = await attempt(false);
    if (!r.ok) {
      const msg = r.json.error_description || r.json.error || 'Discord refused the token request';
      throw Object.assign(new Error(/client/i.test(msg) ? 'Discord rejected the Client Secret. Check it in Settings.' : msg), { needsAuth: true });
    }
    this.creds.access = this.seal(r.json.access_token);
    if (r.json.refresh_token) this.creds.refresh = this.seal(r.json.refresh_token);
    this.creds.expires = Date.now() + (r.json.expires_in || 604800) * 1000;
    if (r.json.scope) this.creds.scopes = String(r.json.scope).split(/\s+/);
    this.saveCreds();
    this.state.authorized = true;
    return r.json.access_token;
  }

  async refreshToken() {
    const refresh = this.open(this.creds.refresh);
    if (!refresh) return null;
    try {
      return await this.exchange({ grant_type: 'refresh_token', refresh_token: refresh });
    } catch {
      return null;
    }
  }

  disconnect() {
    clearTimeout(this.retryTimer);
    this.close();
    Object.assign(this.state, { channel: null, members: [], voice: null });
    this.setStatus('idle');
    return this.publicState();
  }

  /* -------------------------------------------------------------- */
  /* Voice state                                                    */
  /* -------------------------------------------------------------- */

  async afterAuth() {
    for (const evt of ['VOICE_SETTINGS_UPDATE', 'VOICE_CHANNEL_SELECT', 'VOICE_CONNECTION_STATUS']) {
      this.request('SUBSCRIBE', {}, { evt }).catch(() => {});
    }
    this.state.messages = false;
    this.request('SUBSCRIBE', {}, { evt: 'NOTIFICATION_CREATE' })
      .then(() => {
        this.state.messages = true;
        this.subscribeRecents();
        this.push();
      })
      .catch(() => {
        this.state.messages = false;
        this.push();
      });
    try {
      this.applyVoiceSettings(await this.request('GET_VOICE_SETTINGS'));
    } catch {}
    await this.loadChannel();
  }

  applyVoiceSettings(v) {
    if (!v) return;
    this.state.voice = {
      mute: !!v.mute,
      deaf: !!v.deaf,
      input: v.input ? Math.round(v.input.volume) : 100,
      output: v.output ? Math.round(v.output.volume) : 100,
    };
    this.push();
  }

  async loadChannel() {
    let ch = null;
    try {
      ch = await this.request('GET_SELECTED_VOICE_CHANNEL');
    } catch {}
    await this.switchChannelSubs(ch ? ch.id : null);
    if (!ch) {
      Object.assign(this.state, { channel: null, members: [] });
      this.push();
      return;
    }
    let guild = null;
    if (ch.guild_id) {
      try {
        const g = await this.request('GET_GUILD', { guild_id: ch.guild_id, timeout: 5 });
        guild = g && g.name;
      } catch {}
    }
    this.state.channel = { id: ch.id, name: ch.name || 'Voice channel', guild, dm: !ch.guild_id };
    if (!ch.guild_id) {
      const known = (this.creds.dms || []).find((d) => d.id === ch.id);
      this.rememberDm(ch.id, (known && known.name) || ch.name || 'Direct call', known && known.icon);
    }
    this.state.members = (ch.voice_states || []).map((vs) => this.describeMember(vs));
    this.push();
  }

  async switchChannelSubs(channelId) {
    const evts = ['VOICE_STATE_CREATE', 'VOICE_STATE_UPDATE', 'VOICE_STATE_DELETE', 'SPEAKING_START', 'SPEAKING_STOP'];
    if (this.channelSubs && this.channelSubs !== channelId) {
      const old = this.channelSubs;
      for (const evt of evts) this.request('UNSUBSCRIBE', { channel_id: old }, { evt }).catch(() => {});
    }
    if (channelId && this.channelSubs !== channelId) {
      for (const evt of evts) this.request('SUBSCRIBE', { channel_id: channelId }, { evt }).catch(() => {});
    }
    this.channelSubs = channelId;
  }

  describeUser(u) {
    if (!u) return null;
    return {
      id: u.id,
      name: u.global_name || u.username,
      avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=96` : null,
    };
  }

  describeMember(vs) {
    const u = this.describeUser(vs.user) || { id: '?', name: 'Unknown', avatar: null };
    const s = vs.voice_state || {};
    const prev = this.state.members.find((m) => m.id === u.id);
    return {
      ...u,
      name: vs.nick || u.name,
      mute: !!(s.self_mute || s.mute || vs.mute),
      deaf: !!(s.self_deaf || s.deaf),
      volume: vs.volume != null ? Math.round(vs.volume) : 100,
      speaking: prev ? prev.speaking : false,
      self: !!(this.state.user && this.state.user.id === u.id),
    };
  }

  onEvent(evt, data) {
    switch (evt) {
      case 'READY':
        if (this.readyWaiter) this.readyWaiter.resolve(data);
        this.readyWaiter = null;
        break;
      case 'ERROR':
        if (this.readyWaiter) this.readyWaiter.reject(new Error(data.message || 'Discord error'));
        this.readyWaiter = null;
        break;
      case 'VOICE_SETTINGS_UPDATE':
        this.applyVoiceSettings(data);
        break;
      case 'VOICE_CHANNEL_SELECT':
        this.loadChannel();
        break;
      case 'VOICE_STATE_CREATE':
      case 'VOICE_STATE_UPDATE': {
        const m = this.describeMember(data);
        const i = this.state.members.findIndex((x) => x.id === m.id);
        if (i >= 0) this.state.members[i] = m;
        else this.state.members.push(m);
        this.push();
        break;
      }
      case 'VOICE_STATE_DELETE': {
        const id = data.user && data.user.id;
        this.state.members = this.state.members.filter((x) => x.id !== id);
        if (this.state.user && id === this.state.user.id) this.state.channel = null;
        this.push();
        break;
      }
      case 'NOTIFICATION_CREATE':
        this.onNotification(data);
        break;
      case 'MESSAGE_CREATE': {
        if (!data.channel_id || !data.message) break;
        const message = this.describeMessage(data.message);
        if (data.channel_id === this.chatChannel) this.send('discord:chat', { channelId: data.channel_id, message });
        // A new message in a remembered channel — his own included, which
        // is the one no notification ever reports — keeps it on top.
        const known = this.state.conversations.find((c) => c.channelId === data.channel_id);
        if (known || message.self) {
          this.rememberRecent({
            channelId: data.channel_id,
            guildId: (known && known.guildId) || data.guild_id || data.message.guild_id || null,
            guildName: known && known.guildName,
            name: known && known.name,
            icon: known && known.icon,
            last: message.self || !(known && known.guildId) ? message.content : `${message.author}: ${message.content}`,
            time: message.time,
            unread: message.self || data.channel_id === this.chatChannel ? 0 : undefined,
          });
        }
        break;
      }
      case 'SPEAKING_START':
      case 'SPEAKING_STOP': {
        const m = this.state.members.find((x) => x.id === data.user_id);
        if (m) {
          m.speaking = evt === 'SPEAKING_START';
          this.push();
        }
        break;
      }
    }
  }

  /* -------------------------------------------------------------- */
  /* Messages                                                       */
  /* -------------------------------------------------------------- */

  avatarUrl(u) {
    if (!u || !u.id) return null;
    return u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null;
  }

  describeMessage(m) {
    const a = m.author || {};
    const att = (m.attachments || []).length;
    const emb = (m.embeds || []).length;
    let content = String(m.content || '');
    if (!content && att) content = att === 1 ? '[attachment]' : `[${att} attachments]`;
    else if (!content && emb) content = '[embed]';
    return {
      id: m.id,
      author: a.global_name || a.nick || m.nick || a.username || 'Unknown',
      authorId: a.id || null,
      avatar: this.avatarUrl(a),
      self: !!(this.state.user && a.id === this.state.user.id),
      content,
      time: m.timestamp ? Date.parse(m.timestamp) : Date.now(),
    };
  }

  /**
   * One recent conversation, newest first, kept between runs. Fields the
   * caller does not know keep their previous value. `seed` is history
   * Discord handed back (his own last message in a channel): it only
   * lands when it is newer than what is already remembered, so listing
   * a server never shuffles the list. Unread is the caller's call:
   * undefined keeps the count, a number replaces it.
   */
  rememberRecent(entry, { seed = false } = {}) {
    const channelId = String((entry && entry.channelId) || '');
    if (!/^\d+$/.test(channelId)) return;
    const prev = this.state.conversations.find((c) => c.channelId === channelId);
    const time = Number(entry.time) || Date.now();
    if (seed && prev && prev.time >= time) return;
    const guildId = entry.guildId && /^\d+$/.test(String(entry.guildId)) ? String(entry.guildId) : prev ? prev.guildId || null : null;
    const next = {
      channelId,
      guildId,
      guildName: entry.guildName || (prev && prev.guildName) || null,
      name: entry.name || (prev && prev.name) || 'Discord',
      icon: entry.icon || (prev && prev.icon) || null,
      last: entry.last != null ? entry.last : (prev && prev.last) || '',
      time,
      unread: entry.unread != null ? entry.unread : prev ? prev.unread || 0 : 0,
    };
    this.state.conversations = [next, ...this.state.conversations.filter((c) => c.channelId !== channelId)]
      .sort((a, b) => b.time - a.time)
      .slice(0, 12);
    this.creds.recents = this.state.conversations.map((c) => ({ ...c, unread: 0 }));
    clearTimeout(this.recentSaveTimer);
    this.recentSaveTimer = setTimeout(() => this.saveCreds(), 1000);
    this.subscribeRecents();
    this.push();
  }

  /** Follow new messages in every remembered channel (at most 12). */
  subscribeRecents() {
    if (this.state.status !== 'ready' || !this.sock) return;
    for (const c of this.state.conversations) {
      if (this.recentSubs.has(c.channelId)) continue;
      this.recentSubs.add(c.channelId);
      this.request('SUBSCRIBE', { channel_id: c.channelId }, { evt: 'MESSAGE_CREATE' }).catch(() => this.recentSubs.delete(c.channelId));
    }
  }

  /** A server's name/icon from the last guilds() listing, when known. */
  guildInfo(guildId) {
    const g = this.voiceCache && this.voiceCache.guilds.find((x) => String(x.id) === String(guildId));
    return g ? { guildName: g.name, icon: g.icon || null } : {};
  }

  /**
   * The social screen opened this conversation (its web page): that is
   * the user going there to read and write, so it becomes the newest
   * recent — the fix for a group channel he wrote in never showing up.
   */
  rememberChannel(data = {}) {
    const channelId = String(data.channelId || '');
    if (!/^\d+$/.test(channelId)) return this.publicState();
    this.rememberRecent({
      channelId,
      guildId: data.guildId || null,
      guildName: typeof data.guildName === 'string' ? data.guildName.slice(0, 120) : null,
      name: typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 120) : null,
      icon: typeof data.icon === 'string' && /^https:\/\//.test(data.icon) ? data.icon : null,
      time: Date.now(),
      unread: 0,
    });
    return this.publicState();
  }

  onNotification(d) {
    const channelId = d.channel_id;
    if (!channelId) return;
    const msg = d.message ? this.describeMessage(d.message) : null;
    if (msg && msg.self) return;
    const guildId = d.guild_id || (d.message && d.message.guild_id) || null;
    const name = d.title || (msg && msg.author) || 'Discord';
    const icon = d.icon_url || (msg && msg.avatar) || null;
    const prev = this.state.conversations.find((c) => c.channelId === channelId);
    this.rememberRecent({
      channelId,
      guildId,
      // A mention's title would overwrite the known "# channel" name.
      name: guildId && prev ? prev.name : name,
      ...(guildId ? this.guildInfo(guildId) : {}),
      icon,
      last: d.body || (msg && msg.content) || '',
      time: Date.now(),
      unread: (prev ? prev.unread || 0 : 0) + 1,
    });
    if (!guildId) this.rememberDm(channelId, name, icon);
    this.send('discord:message', { channelId, title: name, body: d.body || (msg && msg.content) || '', icon });
  }

  /** Recent messages of a channel; new ones follow as discord:chat events. */
  async openChat(channelId) {
    const id = String(channelId || '');
    if (!/^\d+$/.test(id)) throw new Error('Unknown conversation');
    if (this.chatChannel && this.chatChannel !== id && !this.state.conversations.some((c) => c.channelId === this.chatChannel))
      this.request('UNSUBSCRIBE', { channel_id: this.chatChannel }, { evt: 'MESSAGE_CREATE' }).catch(() => {});
    this.chatChannel = id;
    const ch = await this.request('GET_CHANNEL', { channel_id: id });
    this.request('SUBSCRIBE', { channel_id: id }, { evt: 'MESSAGE_CREATE' }).catch(() => {});
    const conv = this.state.conversations.find((c) => c.channelId === id);
    const messages = (ch.messages || []).map((m) => this.describeMessage(m)).sort((a, b) => a.time - b.time);
    this.rememberRecent({
      channelId: id,
      guildId: ch.guild_id || null,
      ...(ch.guild_id ? this.guildInfo(ch.guild_id) : {}),
      name: ch.guild_id && ch.name ? `# ${ch.name}` : (conv && conv.name) || ch.name || null,
      last: messages.length ? messages[messages.length - 1].content : undefined,
      time: Date.now(),
      unread: 0,
    });
    return { channelId: id, guildId: ch.guild_id || null, name: ch.name || (conv && conv.name) || 'Discord', messages };
  }

  closeChat() {
    // A remembered channel stays followed for recents; only a chat that
    // is not one is unsubscribed.
    if (this.chatChannel && !this.state.conversations.some((c) => c.channelId === this.chatChannel))
      this.request('UNSUBSCRIBE', { channel_id: this.chatChannel }, { evt: 'MESSAGE_CREATE' }).catch(() => {});
    this.chatChannel = null;
  }

  /** Open the conversation in Discord (where replies are written). */
  openInDiscord(channelId, guildId) {
    const id = String(channelId || '');
    if (!/^\d+$/.test(id)) return false;
    const g = guildId && /^\d+$/.test(String(guildId)) ? String(guildId) : '@me';
    if (shell) shell.openExternal(`discord://-/channels/${g}/${id}`);
    return true;
  }

  /* -------------------------------------------------------------- */
  /* Commands                                                       */
  /* -------------------------------------------------------------- */

  async command(name, value, extra) {
    if (this.state.status !== 'ready') throw new Error('Not connected to Discord');
    switch (name) {
      case 'mute':
        return this.applyVoiceSettings(await this.request('SET_VOICE_SETTINGS', { mute: !!value }));
      case 'deaf':
        return this.applyVoiceSettings(await this.request('SET_VOICE_SETTINGS', { deaf: !!value }));
      case 'input':
        return this.applyVoiceSettings(await this.request('SET_VOICE_SETTINGS', { input: { volume: Math.max(0, Math.min(100, Number(value))) } }));
      case 'output':
        return this.applyVoiceSettings(await this.request('SET_VOICE_SETTINGS', { output: { volume: Math.max(0, Math.min(200, Number(value))) } }));
      case 'leave':
        await this.request('SELECT_VOICE_CHANNEL', { channel_id: null, force: true });
        Object.assign(this.state, { channel: null, members: [] });
        await this.switchChannelSubs(null);
        this.push();
        return true;
      case 'userVolume': {
        const res = await this.request('SET_USER_VOICE_SETTINGS', { user_id: String(extra), volume: Math.max(0, Math.min(200, Number(value))) });
        const m = this.state.members.find((x) => x.id === String(extra));
        if (m && res) m.volume = Math.round(res.volume != null ? res.volume : value);
        this.push();
        return true;
      }
      case 'userMute': {
        await this.request('SET_USER_VOICE_SETTINGS', { user_id: String(extra), mute: !!value });
        return true;
      }
      case 'join': {
        // A server's voice channel, or a direct (group) chat's call: the Discord client joins it.
        const id = String(value || '');
        if (!/^\d+$/.test(id)) throw new Error('Unknown voice chat');
        await this.request('SELECT_VOICE_CHANNEL', { channel_id: id, force: true, navigate: false }, { timeout: 15000 });
        this.voiceCache = null;
        await this.loadChannel();
        return true;
      }
    }
    throw new Error(`Unknown command ${name}`);
  }

  /* -------------------------------------------------------------- */
  /* Voice chats to join (the Game Base's Discord tab)              */
  /* -------------------------------------------------------------- */

  /** People in a voice channel, from its voice states. */
  voiceMembers(states) {
    return (states || []).map((vs) => {
      const u = this.describeUser(vs.user) || { id: '?', name: 'Unknown', avatar: null };
      return { ...u, name: vs.nick || u.name };
    });
  }

  /** A server's voice (and stage) channels with who is in each. */
  async voiceChannels(guildId) {
    const id = String(guildId || '');
    if (!/^\d+$/.test(id)) throw new Error('Unknown server');
    const res = await this.request('GET_CHANNELS', { guild_id: id });
    const list = ((res && res.channels) || []).filter((c) => c.type === 2 || c.type === 13);
    const out = [];
    for (const c of list) {
      let ch = null;
      try {
        ch = await this.request('GET_CHANNEL', { channel_id: c.id }, { timeout: 5000 });
      } catch {}
      out.push({ id: c.id, name: c.name || (ch && ch.name) || 'Voice', stage: c.type === 13, position: ch && ch.position != null ? ch.position : out.length, members: this.voiceMembers(ch && ch.voice_states) });
    }
    return out.sort((a, b) => a.position - b.position);
  }

  /** A server's text (and announcement) channels, in the server's order. */
  async textChannels(guildId) {
    const id = String(guildId || '');
    if (!/^\d+$/.test(id)) throw new Error('Unknown server');
    const res = await this.request('GET_CHANNELS', { guild_id: id });
    const list = ((res && res.channels) || []).filter((c) => c.type === 0 || c.type === 5);
    const out = [];
    for (const c of list) {
      let ch = null;
      try {
        ch = await this.request('GET_CHANNEL', { channel_id: c.id }, { timeout: 5000 });
      } catch {}
      const name = c.name || (ch && ch.name) || 'Channel';
      // The history Discord hands back with the channel: his own last
      // message there seeds Recent Conversations, so a group he wrote
      // in before this version shows up once its server is listed.
      const mine = ((ch && ch.messages) || []).map((m) => this.describeMessage(m)).filter((m) => m.self).sort((a, b) => b.time - a.time)[0];
      if (mine)
        this.rememberRecent(
          { channelId: c.id, guildId: id, ...this.guildInfo(id), name: `# ${name}`, last: mine.content, time: mine.time },
          { seed: true }
        );
      out.push({
        id: c.id,
        name,
        topic: (ch && ch.topic) || '',
        announcement: c.type === 5,
        position: ch && ch.position != null ? ch.position : out.length,
      });
    }
    return out.sort((a, b) => a.position - b.position);
  }

  /**
   * The servers, with who is in voice on each (the avatars on their rows).
   * Looked up a few servers at a time and kept for 20 seconds.
   */
  async guilds({ fresh = false } = {}) {
    if (this.state.status !== 'ready') throw new Error('Not connected to Discord');
    if (!fresh && this.voiceCache && Date.now() - this.voiceCache.at < 20000) return this.voiceCache.guilds;
    const res = await this.request('GET_GUILDS');
    const guilds = ((res && res.guilds) || []).map((g) => ({ id: g.id, name: g.name, icon: g.icon_url || null, voice: [] }));
    let next = 0;
    const worker = async () => {
      while (next < guilds.length) {
        const g = guilds[next++];
        try {
          g.voice = (await this.voiceChannels(g.id)).flatMap((c) => c.members);
        } catch {}
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    this.voiceCache = { at: Date.now(), guilds };
    return guilds;
  }

  /**
   * Direct (and group) chats to call: Discord has no list of them for the
   * launcher, so these are the ones it has seen (messages, calls), kept
   * between runs. Each says who is in its call right now.
   */
  async directChats() {
    if (this.state.status !== 'ready') throw new Error('Not connected to Discord');
    const seen = new Map();
    for (const d of this.creds.dms || []) seen.set(d.id, d);
    for (const c of this.state.conversations) if (!c.guildId && !seen.has(c.channelId)) seen.set(c.channelId, { id: c.channelId, name: c.name, icon: c.icon, maybe: true });
    if (this.state.channel && this.state.channel.dm && !seen.has(this.state.channel.id)) seen.set(this.state.channel.id, { id: this.state.channel.id, name: this.state.channel.name, icon: null });
    const out = [];
    for (const d of [...seen.values()].slice(0, 16)) {
      let ch = null;
      try {
        ch = await this.request('GET_CHANNEL', { channel_id: d.id }, { timeout: 5000 });
      } catch {
        continue;
      }
      if (!ch || (ch.type !== 1 && ch.type !== 3)) continue; // a server channel (a mention), not a direct chat
      if (d.maybe) this.rememberDm(d.id, d.name, d.icon);
      const latest = (ch.messages || []).map((m) => this.describeMessage(m)).sort((a, b) => b.time - a.time)[0];
      if (latest)
        this.rememberRecent(
          { channelId: d.id, name: d.name || ch.name || null, icon: d.icon || null, last: latest.content, time: latest.time },
          { seed: true }
        );
      out.push({ id: d.id, name: d.name || ch.name || 'Direct chat', icon: d.icon || null, group: ch.type === 3, members: this.voiceMembers(ch.voice_states) });
    }
    return out;
  }

  /** Keep a direct chat for "Direct Voice Chats" (the newest 20). */
  rememberDm(id, name, icon) {
    const list = (this.creds.dms || []).filter((d) => d.id !== id);
    list.unshift({ id, name, icon: icon || null });
    this.creds.dms = list.slice(0, 20);
    clearTimeout(this.dmSaveTimer);
    this.dmSaveTimer = setTimeout(() => this.saveCreds(), 1000);
  }

  /* -------------------------------------------------------------- */
  /* The Discord app itself: open/close with Friends and Messages   */
  /* -------------------------------------------------------------- */

  /** Open and close of the app never race each other (enter, leave, game). */
  enqueueApp(fn) {
    const run = this.appQueue.then(fn, fn);
    this.appQueue = run.catch(() => {});
    return run;
  }

  /** Running image names, or null when tasklist itself failed. */
  async appRunningImages() {
    const { ok, stdout } = await runHidden('tasklist', ['/NH']);
    return ok ? runningImages(stdout) : null;
  }

  /**
   * Friends and Messages opened: bring Discord up with it, minimized to
   * the tray so it never steals the TV. Only when it is installed and not
   * already running — a Discord that was already open stays the user's,
   * and this launcher will never close it. Without Discord installed
   * this is a quiet no-op and the screen works on the web as before.
   */
  openApp() {
    return this.enqueueApp(async () => {
      this.suppressRetry = false;
      if (this.ownedApp) {
        // Ours from before (a close that failed, or re-entering): keep it,
        // and make sure the connection is on its way up.
        this.scheduleAppConnect();
        return { installed: true, running: true, started: false, owned: true };
      }
      if (process.platform !== 'win32') return { installed: false, running: false, started: false, owned: false };
      const install = findDiscordInstall();
      if (!install) return { installed: false, running: false, started: false, owned: false };
      const running = await this.appRunningImages();
      // Can't tell whether Discord is already open: don't open a second
      // claim on it. The web page still works.
      if (!running) return { installed: true, running: false, started: false, owned: false };
      if (DISCORD_VARIANTS.some((v) => running.has(v.exe.toLowerCase()))) {
        return { installed: true, running: true, started: false, owned: false };
      }
      try {
        const [file, args] = install.updateExe
          ? [install.updateExe, ['--processStart', install.exe, '--process-start-args', '--start-minimized']]
          : [install.appExe, ['--start-minimized']];
        const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => {
          if (this.ownedApp === install.exe) this.ownedApp = null;
        });
        child.unref();
      } catch {
        return { installed: true, running: false, started: false, owned: false };
      }
      // None was running a moment ago and Discord is single-instance, so
      // the instance coming up is the one we just asked for: ours to close.
      this.ownedApp = install.exe;
      this.scheduleAppConnect();
      return { installed: true, running: true, started: true, owned: true };
    });
  }

  /**
   * While our Discord is still coming up, knock on its pipe every couple
   * of seconds (half a minute at most) so the native list fills by
   * itself. Only with a saved authorization: the first-time setup and
   * its Authorize prompt belong to Settings, never to a minimized app.
   * Stops the moment it connects, needs authorization, or is closed.
   */
  scheduleAppConnect(attempt = 0) {
    clearTimeout(this.appConnectTimer);
    if (!this.ownedApp || this.state.status === 'ready' || !this.state.configured || !this.creds.access) return;
    this.appConnectTimer = setTimeout(async () => {
      if (!this.ownedApp || this.state.status === 'ready') return;
      await this.connect({ interactive: false }).catch(() => {});
      if (this.state.status === 'offline' && attempt < 14) this.scheduleAppConnect(attempt + 1);
    }, attempt === 0 ? 1200 : 2000);
  }

  /**
   * Close the Discord this launcher opened — leaving Friends and
   * Messages, a game starting, or the launcher quitting. A Discord the
   * user opened themselves (ownedApp is null) is never touched.
   * Closing Discord's window only hides it in the tray, so after a
   * graceful ask the process is forced down and checked gone; if it
   * somehow survives, ownership is kept so the next trigger tries again.
   */
  closeOwnedApp() {
    return this.enqueueApp(async () => {
      const exe = this.ownedApp;
      if (!exe) return { closed: false, owned: false };
      clearTimeout(this.appConnectTimer);
      // Set before the kill: the pipe dropping must not re-arm the retry.
      this.suppressRetry = true;
      clearTimeout(this.retryTimer);
      const gone = async () => {
        const running = await this.appRunningImages();
        return running ? !running.has(exe.toLowerCase()) : null;
      };
      if ((await gone()) === true) {
        this.ownedApp = null;
        return { closed: true, owned: false };
      }
      await runHidden('taskkill', ['/IM', exe]);
      await sleep(1200);
      let still = await gone();
      if (still !== true) {
        const { ok } = await runHidden('taskkill', ['/F', '/T', '/IM', exe]);
        await sleep(400);
        still = await gone();
        if (still === null && ok) still = true; // forced down; tasklist just can't confirm
      }
      if (still === true) this.ownedApp = null;
      return { closed: still === true, owned: !!this.ownedApp };
    });
  }

  /** Called once at startup: reconnect silently if we were authorized before. */
  start() {
    if (this.state.configured && this.creds.access) setTimeout(() => this.connect({ interactive: false }), 2500);
  }
}

module.exports = { DiscordBridge, REDIRECT_URI, DISCORD_VARIANTS, findDiscordInstall, runningImages };
