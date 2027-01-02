// Epic Games downloads: installs and updates under way in the Epic Games
// Launcher (the new one, %LOCALAPPDATA%\com.epicgames.eglv2), for the
// Downloads screen, the game hub and the tiles' progress bars. Everything is
// read from the launcher's own log (the newest logs\EpicGamesLauncher_*.log);
// nothing is sent to Epic and its auth folder isn't read.
//
//  - "ProductState transition ... new_state=X ... app_id=ns:item:appName":
//    Queued, Installing / Updating (downloading), Paused / CanResumeInstall,
//    CanLaunch (done).
//  - "(Install|Update) prepared, requesting the first chunk ... bytes=N": how
//    much this download fetches.
//  - "event Download.Started / Paused / Ended ... attempt_id=.. bytes_transferred=N".
//
// The launcher doesn't log a running byte count. The exact numbers come
// from its own loopback Install API (api.json in the same folder names the
// port; GET /operations reports downloadedBytes/downloadSize per running
// operation — the same numbers its Downloads screen shows). The machine
// secret from api.json is only ever sent back to 127.0.0.1 and never
// logged. If the API doesn't answer (an older launcher), progress falls
// back to EpicGamesLauncher.exe's I/O counters (the helper's procIo, summed
// over every process with that name, read about once a second while
// something downloads), as for Steam.
// (Port: src-tauri/src/epicdownloads.rs.)

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const BUSY_POLL = 500; // twice a second while downloading, like Steam's screen refresh
const IDLE_POLL = 5000;
const FIRST_READ = 32 * 1024 * 1024; // at most this much of a log is read when we start looking at it
const PROCESS = 'epicgameslauncher'; // lower case, no .exe, as the monitor and procIo name it

const base = () => path.join(process.env.LOCALAPPDATA || '', 'com.epicgames.eglv2');

/** The launcher's product state -> our status (null: nothing to show). */
function statusOf(state) {
  switch (state) {
    case 'Queued':
    case 'WaitingForDiskSpace':
      return 'queued';
    case 'Installing':
    case 'Updating':
    case 'Downloading':
      return 'downloading';
    case 'Verifying':
    case 'Repairing':
    case 'Moving':
      return 'installing';
    case 'Paused':
    case 'CanResumeInstall':
    case 'CanResumeUpdate':
      return 'paused';
    default:
      return null;
  }
}

/** "2026-12-05T20:19:51.676053Z" (UTC) -> ms since 1970. */
function utcMs(line) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?/.exec(line);
  if (!m) return Date.now();
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? +m[7].padEnd(3, '0') : 0);
}

function fields(line) {
  const out = {};
  for (const m of line.matchAll(/\b([a-z_]+)=("[^"]*"|\S+)/g)) out[m[1]] = m[2].startsWith('"') && m[2].endsWith('"') ? m[2].slice(1, -1) : m[2];
  return out;
}

// Store units: Epic labels binary GiB as GB (V64), so divide by 1024.
function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

/** Written ("Gravados") bytes + total from an operation's progress,
 *  any nesting/spelling (mirror of epicdownloads.rs written_of).
 *  Absent stays 0: Gravados is omitted, never invented. */
function writtenOf(progress) {
  let written = 0;
  let writeTotal = 0;
  const norm = (k) => k.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 6) return;
    for (const [k, val] of Object.entries(v)) {
      const n = Number(val);
      if (n > 0) {
        const key = norm(k);
        if (['writtenbytes','byteswritten','written','stagedbytes','bytesstaged','committedbytes','bytescommitted','uncompressedbytes','bytesuncompressed','installedbytes','bytesinstalled','diskbytes','bytesondisk','writtenamount','amountwritten'].includes(key)) written = Math.max(written, n);
        if (['installsize','writtensize','writesize','stagedsize','totalwrittenbytes','commitsize','installedsize','uncompressedsize','buildsize','totalbuildsize','totalsizeondisk','writtentotal','totalwritten'].includes(key)) writeTotal = Math.max(writeTotal, n);
      }
      walk(val, depth + 1);
    }
  };
  walk(progress, 0);
  return { written, writeTotal };
}

class EpicDownloads {
  /**
   * @param {object} o
   * @param {import('./library').Library} o.library
   * @param {{ request(cmd: string, args?: object, timeout?: number): Promise<any>, available(): boolean }} o.system
   * @param {{ procNames?: Map<string, number[]> }} o.monitor
   * @param {(channel: string, payload: any) => void} o.send
   * @param {() => object} o.state the whole downloads state (Steam's and these)
   * @param {() => void} [o.installed] a game finished installing (the library looks again)
   */
  constructor({ library, system, monitor, send, state, installed }) {
    Object.assign(this, { library, system, monitor, send, state, installed });
    this.log = null;
    this.pos = 0;
    this.products = new Map(); // app key -> { state, total, install, preparedAt, attempt, since }
    this.attempts = new Map(); // attempt id -> { key, bytes }: Paused / Ended events of this log
    this.io = null; // { t, pid, other } summed over every EpicGamesLauncher process
    this.ioPids = new Map(); // pid -> last counters seen
    this.ioVirtual = null; // { other, write, read } monotonic totals across pids
    this.samples = [];
    this.speed = 0;
    this.writeSpeed = 0; // Epic's own disk-write rate, for the Downloads screen's Escrever line
    this.ops = new Map(); // app key -> { done, total, state, at } from the Install API
    this.opSamples = new Map(); // app key -> [{ t, done }] for the speed
    this.live = new Map(); // app key -> { done, other, pid, total, last }
    this.notified = new Map(); // appid -> { status, gameId, name, install }
    this.lastSig = '';
    this.timer = null;
    this.stopped = false;
  }

  available() {
    try {
      return fs.statSync(path.join(base(), 'logs')).isDirectory();
    } catch {
      return false;
    }
  }

  start() {
    if (!this.available()) return;
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      let busy = false;
      try {
        await this.readLog();
        busy = this.running() && [...this.products.values()].some((p) => ['downloading', 'installing', 'queued'].includes(statusOf(p.state)));
        // The exact numbers also while paused, so the row never goes stale.
        if (this.running() && [...this.products.values()].some((p) => statusOf(p.state))) await this.sampleOperations();
        if (busy) await this.sampleIo();
        else {
          this.samples = [];
          this.speed = 0;
          this.writeSpeed = 0;
        }
        this.announce();
        this.publish();
      } catch (err) {
        console.warn('[epic downloads]', err);
      }
      if (!this.stopped) this.timer = setTimeout(tick, busy ? BUSY_POLL : IDLE_POLL);
    };
    tick();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  running() {
    const names = this.monitor.procNames;
    return names ? names.has(PROCESS) : false;
  }

  /* ---------------------------------------------------------------- */
  /* The log                                                           */
  /* ---------------------------------------------------------------- */

  async newestLog() {
    const dir = path.join(base(), 'logs');
    let best = null;
    for (const name of await fsp.readdir(dir).catch(() => [])) {
      const n = name.toLowerCase();
      if (!n.startsWith('epicgameslauncher') || !n.endsWith('.log')) continue;
      const st = await fsp.stat(path.join(dir, name)).catch(() => null);
      if (st && (!best || st.mtimeMs > best.mtime)) best = { file: path.join(dir, name), mtime: st.mtimeMs };
    }
    return best && best.file;
  }

  /** Reads what the launcher wrote since the last look (a new log: its last FIRST_READ bytes). */
  async readLog() {
    const file = await this.newestLog();
    if (!file) return;
    const st = await fsp.stat(file).catch(() => null);
    if (!st) return;
    const len = st.size;
    if (this.log !== file || len < this.pos) {
      // The launcher started again (a new log): what the old one said is over.
      this.log = file;
      this.pos = Math.max(0, len - FIRST_READ);
      this.products.clear();
      this.attempts.clear();
      this.live.clear();
    }
    if (len <= this.pos) return;
    const fh = await fsp.open(file, 'r').catch(() => null);
    if (!fh) return;
    try {
      const buf = Buffer.alloc(len - this.pos);
      const { bytesRead } = await fh.read(buf, 0, buf.length, this.pos);
      // Whole lines only: the rest is read next time.
      const end = buf.subarray(0, bytesRead).lastIndexOf(10);
      if (end < 0) return;
      this.pos += end + 1;
      for (const line of buf.subarray(0, end).toString('utf8').split(/\r?\n/)) this.parseLine(line);
    } finally {
      await fh.close().catch(() => {});
    }
  }

  parseLine(line) {
    const state = line.includes('category=Library.ProductStateChanged');
    const prepared = line.includes('category=Download.InstallPrepared') || line.includes('category=Download.UpdatePrepared');
    const event = line.includes('category=Download.Started') || line.includes('category=Download.Paused') || line.includes('category=Download.Ended');
    if (!state && !prepared && !event) return;
    const at = utcMs(line);
    const f = fields(line);
    if (state) {
      if (!f.app_id || !f.new_state) return;
      let p = this.products.get(f.app_id);
      if (!p || !statusOf(p.state)) {
        // Something new starts: forget the last download's numbers.
        p = { state: '', total: 0, install: false, preparedAt: 0, attempt: '', since: at };
        this.products.set(f.app_id, p);
      }
      p.state = f.new_state;
      if (!statusOf(p.state)) {
        p.total = 0;
        p.attempt = '';
      }
    } else if (prepared) {
      if (!f.app_id) return;
      const p = this.product(f.app_id);
      p.total = Number(f.bytes) || 0;
      p.install = line.includes('category=Download.InstallPrepared');
      p.preparedAt = at;
      this.live.delete(f.app_id);
    } else {
      if (!f.namespace_id || !f.item_id || !f.app_name || !f.attempt_id) return;
      const key = `${f.namespace_id}:${f.item_id}:${f.app_name}`;
      if (line.includes('category=Download.Started')) this.product(key).attempt = f.attempt_id;
      else {
        const a = this.attempts.get(f.attempt_id) || { key, bytes: 0 };
        a.bytes = Math.max(a.bytes, Number(f.bytes_transferred) || 0);
        this.attempts.set(f.attempt_id, a);
      }
    }
  }

  product(key) {
    let p = this.products.get(key);
    if (!p) {
      p = { state: '', total: 0, install: false, preparedAt: 0, attempt: '', since: Date.now() };
      this.products.set(key, p);
    }
    return p;
  }

  /* ---------------------------------------------------------------- */
  /* Progress                                                          */
  /* ---------------------------------------------------------------- */

  /**
   * The exact progress from the launcher's loopback Install API: the same
   * downloadedBytes/downloadSize its Downloads screen shows. Only ever
   * talks to 127.0.0.1; the machine secret from api.json goes in the
   * header the API asks for and nowhere else.
   */
  async sampleOperations() {
    try {
      const api = JSON.parse(await fsp.readFile(path.join(base(), 'api.json'), 'utf8'));
      const port = Number(api.port);
      if (!port || !api.machineSecret) return;
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/installation/operations`, {
        headers: { 'x-epic-machine-secret': String(api.machineSecret) },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return;
      const data = await res.json();
      const now = Date.now();
      const seen = new Set();
      for (const bucket of ['running', 'queued', 'suspended']) {
        for (const op of data[bucket] || []) {
          const actions = (op.request && op.request.body && op.request.body.actions) || op.actions || [];
          const stats = (op.progress && op.progress.bpsOngoingStats) || {};
          for (const a of actions) {
            if (!a || !a.sandboxId) continue;
            // The log keys a product "namespace:item:appName". The
            // launcher's own operations may omit itemId and artifactId
            // may be a hash, so requiring itemId silently dropped every
            // operation and the screen fell back to the I/O estimate
            // (95 MB shown for a 14.6 GB download on the TV, V51). Match
            // what is there, else the only active product in that
            // namespace, else the only active product at all.
            const active = [...this.products.keys()].filter((k) => statusOf(this.products.get(k).state));
            let key = active.find((k) => {
              const [ns, item, app] = k.split(':');
              return ns === a.sandboxId && ((a.itemId && item === a.itemId) || (a.artifactId && app === a.artifactId));
            });
            if (!key) {
              const inNs = active.filter((k) => k.split(':')[0] === a.sandboxId);
              if (inNs.length === 1) key = inNs[0];
              else if (active.length === 1) key = active[0];
            }
            if (!key || seen.has(key)) continue;
            seen.add(key);
            const done = Number(stats.downloadedBytes) || 0;
            // Written bytes, only when the service reports them (Epic's
            // screen shows Gravado next to Baixado); absent stays 0 and
            // the screen hides the line instead of inventing a number.
            const { written, writeTotal } = writtenOf(op.progress);
            this.ops.set(key, { id: String(op.id || ''), done, total: Number(stats.downloadSize) || 0, written, writeTotal, state: String(stats.state || ''), bucket, at: now });
            const samples = (this.opSamples.get(key) || []).filter((x) => now - x.t <= 30000);
            if (!samples.length || samples[samples.length - 1].done !== done) samples.push({ t: now, done });
            this.opSamples.set(key, samples);
          }
        }
      }
      for (const key of [...this.ops.keys()]) {
        if (!seen.has(key) && now - this.ops.get(key).at > 15000) {
          this.ops.delete(key);
          this.opSamples.delete(key);
        }
      }
    } catch {}
  }

  /** Speed from the Install API's own byte count over the last few seconds. */
  opSpeed(key) {
    const samples = this.opSamples.get(key) || [];
    const now = Date.now();
    let recent = samples.filter((x) => now - x.t <= 3000);
    // Sparse samples (the API answering slowly): anchor on the newest
    // older one instead of reporting no speed at all.
    if (recent.length < 2 && samples.length >= 2) recent = samples.slice(-2);
    if (recent.length < 2) return 0;
    const first = recent[0];
    const last = recent[recent.length - 1];
    if (last.t - first.t < 900 || last.done < first.done) return 0;
    return (last.done - first.done) / ((last.t - first.t) / 1000);
  }

  async sampleIo() {
    if (!this.system.available()) return;
    try {
      const list = await this.system.request('procIo', { name: PROCESS }, 3000);
      if (!list || !list.length) return;
      // Sum every EpicGamesLauncher process: picking the one with the
      // biggest counter can land on an idle window while another process
      // does the downloading, and the numbers crawl (95 MB shown for a
      // 14.6 GB download, 2026-12-19). A virtual counter adds each pid's
      // growth, so a process starting or exiting never jumps it backwards.
      if (!this.ioVirtual) {
        this.ioVirtual = { other: 0, write: 0, read: 0 };
        for (const p of list) {
          this.ioPids.set(p.pid, { other: Number(p.other) || 0, write: Number(p.write) || 0, read: Number(p.read) || 0 });
          this.ioVirtual.other += Number(p.other) || 0;
          this.ioVirtual.write += Number(p.write) || 0;
          this.ioVirtual.read += Number(p.read) || 0;
        }
      } else {
        const alive = new Set();
        for (const p of list) {
          alive.add(p.pid);
          const cur = { other: Number(p.other) || 0, write: Number(p.write) || 0, read: Number(p.read) || 0 };
          const was = this.ioPids.get(p.pid);
          if (was) {
            this.ioVirtual.other += Math.max(0, cur.other - was.other);
            this.ioVirtual.write += Math.max(0, cur.write - was.write);
            this.ioVirtual.read += Math.max(0, cur.read - was.read);
          }
          this.ioPids.set(p.pid, cur);
        }
        for (const pid of [...this.ioPids.keys()]) if (!alive.has(pid)) this.ioPids.delete(pid);
      }
      // Fallback only: "other" barely moved on the TV while Epic wrote
      // to disk, so follow whichever counter grows more.
      const now = { t: Date.now(), pid: 1, other: Math.max(this.ioVirtual.other, this.ioVirtual.write), write: this.ioVirtual.write, read: this.ioVirtual.read };
      this.samples = this.samples.filter((x) => now.t - x.t <= 30000);
      this.samples.push(now);
      const first = this.samples.find((x) => now.t - x.t <= 2500);
      if (first && now.t - first.t >= 900) {
        this.speed = Math.max(0, (now.other - first.other) / ((now.t - first.t) / 1000));
        this.writeSpeed = Math.max(0, (now.write - first.write) / ((now.t - first.t) / 1000));
      }
      this.io = now;
    } catch {}
  }

  /**
   * The launcher's traffic counter when a download was prepared: from the
   * samples taken around then, or (it started before we looked) everything
   * but what the session's other downloads fetched.
   */
  anchor(key, p, io) {
    const same = this.samples.filter((x) => x.pid === io.pid);
    const before = same.filter((x) => x.t <= p.preparedAt).pop();
    const after = same.find((x) => x.t >= p.preparedAt);
    if (before && after && after.t - before.t <= 10000) {
      const k = after.t > before.t ? (p.preparedAt - before.t) / (after.t - before.t) : 0;
      return { done: 0, other: before.other + (after.other - before.other) * k, pid: io.pid, total: p.total, last: 0 };
    }
    let others = 0;
    for (const [id, a] of this.attempts) if (id !== p.attempt || a.key !== key) others += a.bytes;
    const done = Math.min(Math.max(0, io.other - others), p.total * 0.98);
    return { done, other: io.other, pid: io.pid, total: p.total, last: done };
  }

  /** Epic games being installed or updated, shaped like SteamDownloads' items. */
  items() {
    if (!this.log || ![...this.products.values()].some((p) => statusOf(p.state))) return [];
    const games = this.library.games;
    const running = this.running();
    const out = [];
    let taken = false; // the traffic goes to one download (the launcher fetches one at a time)
    const keys = [...this.products.keys()].sort((a, b) => this.products.get(b).preparedAt - this.products.get(a).preparedAt);
    for (const key of keys) {
      const p = this.products.get(key);
      let status = statusOf(p.state);
      if (!status) {
        this.live.delete(key);
        continue;
      }
      const appName = key.split(':').pop();
      // Add-ons and other parts of a game have no tile of their own.
      const game = games.find((g) => g.id === `epic-${appName}`);
      if (!game) continue;
      if (!running && status !== 'paused') status = 'paused'; // the launcher closed in the middle: it picks up again when it starts
      let done = 0;
      let bps = 0;
      let phase = '';
      let total = p.total;
      // The Install API's own numbers win over every estimate: they are
      // what the Epic Downloads screen itself shows.
      const op = this.ops.get(key);
      const opFresh = op && Date.now() - op.at < 10000 && (op.total > 0 || op.done > 0);
      if (opFresh) {
        total = op.total || total;
        done = Math.min(op.done, total || op.done);
        if (status === 'downloading') bps = this.opSpeed(key);
        if (status === 'downloading' && total > 0 && done >= total) {
          status = 'installing';
          phase = 'committing';
          bps = 0;
        }
        taken = true;
      }
      if (status === 'downloading' && !total) phase = 'preparing';
      const io = this.io && Date.now() - this.io.t < 10000 ? this.io : null;
      if (!opFresh && status === 'downloading' && p.total > 0 && !taken && io) {
        const l = this.live.get(key);
        if (!l || l.pid !== io.pid || l.total !== p.total) this.live.set(key, this.anchor(key, p, io));
        const lv = this.live.get(key);
        taken = true;
        done = Math.max(0, lv.done + io.other - lv.other);
        bps = this.speed;
        if (done >= p.total) {
          // Everything is in: the launcher puts the files together.
          status = 'installing';
          phase = 'committing';
          bps = 0;
        }
        done = Math.min(done, p.total);
        lv.last = done;
      } else if (!opFresh) {
        // Paused or queued again: where it got to.
        const lv = this.live.get(key);
        if (lv && lv.total === p.total) done = Math.min(lv.last, p.total);
      }
      out.push({
        appid: `epic:${appName}`,
        source: 'epic',
        gameId: game.id,
        name: game.name,
        status,
        phase,
        install: p.install || game.installed === false,
        total,
        done,
        stageTotal: opFresh ? op.writeTotal || 0 : 0,
        staged: opFresh ? Math.min(op.written || 0, op.writeTotal || op.written || 0) : 0,
        speed: Math.round(bps),
        writeSpeed: status === 'downloading' || status === 'installing' ? Math.round(this.writeSpeed || 0) : 0,
        eta: bps > 0 && total > done ? Math.round((total - done) / bps) : null,
        error: '',
        scheduled: 0,
        launcherRunning: running,
        // The Install API named this download's operation, so Cancel
        // here can stop it there (progress preserved, resumable).
        epicOp: !!(op && op.id),
        since: p.preparedAt || p.since,
      });
    }
    return out;
  }

  /**
   * Cancel this game's download through Epic's loopback Install API
   * (DELETE /operations/{id}; progress is preserved, so it can resume
   * later). There is no pause/suspend route in that API — pausing an
   * Epic download still happens in Epic itself.
   */
  async cancel(appName) {
    const key = [...this.ops.keys()].find((k) => k.split(':').pop() === appName);
    const op = key && this.ops.get(key);
    if (!op || !op.id) throw new Error('Epic did not name this download, so it can only be cancelled in Epic.');
    const api = JSON.parse(await fsp.readFile(path.join(base(), 'api.json'), 'utf8'));
    const port = Number(api.port);
    if (!port || !api.machineSecret) throw new Error('Epic did not name this download, so it can only be cancelled in Epic.');
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/installation/operations/${encodeURIComponent(op.id)}`, {
      method: 'DELETE',
      headers: { 'x-epic-machine-secret': String(api.machineSecret) },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error('Epic did not cancel this download.');
    this.ops.delete(key);
    this.opSamples.delete(key);
  }

  /* ---------------------------------------------------------------- */
  /* Telling the interface                                             */
  /* ---------------------------------------------------------------- */

  publish() {
    const list = this.items();
    const busy = list.some((i) => i.status === 'downloading' || i.status === 'installing');
    const sig = JSON.stringify(list.map((i) => [i.appid, i.status, i.phase, i.total, i.launcherRunning, busy ? Math.round(i.done / 1e5) : i.done, Math.round((i.staged || 0) / 1e5), Math.round((i.speed || 0) / 1e5), Math.round((i.writeSpeed || 0) / 1e5)]));
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.send('downloads:state', this.state());
  }

  notify(n) {
    this.send('notify', { icon: 'download', kind: 'downloads', ...n });
  }

  /** "Downloading" when one starts, "Download complete" / "Update complete" when the launcher says it can be played. */
  announce() {
    const list = this.items();
    for (const [appid, was] of this.notified) {
      if (list.some((i) => i.appid === appid)) continue;
      this.notified.delete(appid);
      const appName = appid.replace(/^epic:/, '');
      const finished = [...this.products].some(([k, p]) => k.split(':').pop() === appName && (p.state === 'CanLaunch' || p.state === 'Running'));
      if (!finished) continue;
      this.notify({ title: was.install ? 'Download complete' : 'Update complete', body: was.name, gameId: was.gameId });
      if (was.install && this.installed) this.installed();
    }
    for (const i of list) {
      const was = this.notified.get(i.appid);
      if (was && was.status === i.status) continue;
      this.notified.set(i.appid, { status: i.status, gameId: i.gameId, name: i.name, install: i.install });
      const busy = (x) => x === 'downloading' || x === 'installing';
      if (busy(i.status) && !(was && (busy(was.status) || was.status === 'paused'))) {
        this.notify({ title: i.install ? 'Downloading' : 'Downloading update', body: i.total ? `${i.name} · ${fmtBytes(i.total)}` : i.name, gameId: i.gameId, silent: !was });
      }
    }
  }
}

module.exports = { EpicDownloads, utcMs, statusOf, writtenOf };
