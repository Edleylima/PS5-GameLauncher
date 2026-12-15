// Launcher updates from OUR fork's GitHub Releases (Edleylima/PS5-GameLauncher;
// Settings › System › Software
// Update). The newest published release (pre-releases too, no drafts) is
// compared with this version; its "…Setup….exe" is downloaded, checked
// against the SHA-512 that electron-builder writes into latest.yml (uploaded
// with the release), and run silently once the launcher has closed:
//   Setup.exe /S --updated --force-run
// /S installs without pages over the existing installation (same folder,
// settings and library kept), --updated skips the "Extras" page
// (build/installer.nsh) and --force-run starts the launcher again.
// A copy unpacked from the zip has no installer to run: it only learns of the
// update and opens the download page.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, shell } = require('electron');

const REPO = 'Edleylima/PS5-GameLauncher';
const RELEASES = `https://api.github.com/repos/${REPO}/releases?per_page=10`;
const PAGE = `https://github.com/${REPO}/releases/latest`;

/** "v1.2.0-beta" -> [1, 2, 0, "beta"]; null when it isn't a version. */
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0), m[4] || ''] : null;
}

/** Semver order: 1.1.0 > 1.1.0-beta > 1.0.0. */
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  if (x[3] === y[3]) return 0;
  if (!x[3]) return 1;
  if (!y[3]) return -1;
  return x[3].localeCompare(y[3], undefined, { numeric: true });
}

/** Notes that say nothing: empty, or the workflow's old generic fallback. */
function genericNotes(notes) {
  const t = String(notes || '').trim();
  return !t || /^versão v\d+ do nosso launcher\.?$/i.test(t);
}

/** The releaseNotes block embedded in latest.yml, as markdown; null when absent. */
function ymlReleaseNotes(yml) {
  const lines = [];
  let inside = false;
  for (const line of String(yml || '').replace(/\r/g, '').split('\n')) {
    if (!inside) {
      inside = line.startsWith('releaseNotes:');
      continue;
    }
    if (line.startsWith('  ')) lines.push(line.slice(2));
    else if (!line) lines.push('');
    else break;
  }
  const notes = lines.join('\n').trim();
  return notes || null;
}

/** Markdown of the release notes as plain lines for the UI. */
function plainNotes(md) {
  return String(md || '')
    .replace(/\r/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .trim();
}

function displayVersion(v) {
  const m = /^v?2\.(\d+)\.0$/i.exec(String(v || '').trim());
  return m ? 'V' + Number(m[1]) : String(v || '');
}

class Updater {
  constructor({ send, settings, isPlaying }) {
    this.send = send;
    this.settings = settings;
    this.isPlaying = isPlaying || (() => false);
    this.timer = null;
    this.busy = null;
    this.state = {
      current: app.getVersion(),
      currentDisplay: displayVersion(app.getVersion()),
      installable: this.installable(),
      status: 'idle', // idle | checking | none | available | downloading | ready | installing | error
      latest: null, // { version, tag, name, notes, url, size, published, asset }
      progress: 0,
      checked: 0,
      error: null,
    };
  }

  /** Installed with the setup (it left its uninstaller next to the launcher), not run from the zip. */
  installable() {
    if (!app.isPackaged) return false;
    const dir = path.dirname(process.execPath);
    try {
      if (fs.readdirSync(dir).some((f) => /^Uninstall .*\.exe$/i.test(f))) return true;
      const probe = path.join(dir, '.update-check');
      fs.writeFileSync(probe, '');
      fs.rmSync(probe, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  publicState() {
    return { ...this.state };
  }

  set(patch) {
    Object.assign(this.state, patch);
    this.send('update:state', this.publicState());
  }

  /** One light check shortly after startup when enabled (never in a game, never on a timer). */
  start() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      if (this.settings.data.autoUpdateCheck !== false && !this.isPlaying() && this.state.status !== 'downloading' && this.state.status !== 'ready') {
        await this.check().catch(() => {});
        const l = this.state.latest;
        if (this.state.status === 'available' && l) {
          this.send('notify', { title: 'Update available', body: `PS5 Game Launcher ${displayVersion(l.version)}`, icon: 'download', kind: 'system', template: 'A' });
        }
      }
    }, 15000);
  }

  stop() {
    clearTimeout(this.timer);
  }

  async fetchJson(url) {
    const res = await fetch(url, { headers: { 'User-Agent': 'PS5GameLauncher', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (res.status === 403 || res.status === 429) throw new Error('GitHub asked to wait a moment. Try again later.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    return res.json();
  }

  /** Is there a newer release than this version? */
  check() {
    if (this.isPlaying()) {
      this.set({ status: 'error', error: 'Close the game first: updates never run while a game is running.' });
      return Promise.resolve(this.publicState());
    }
    if (this.busy) return this.busy;
    this.busy = (async () => {
      this.set({ status: 'checking', error: null });
      try {
        const list = await this.fetchJson(RELEASES);
        const releases = (Array.isArray(list) ? list : []).filter((r) => !r.draft && parseVersion(r.tag_name));
        releases.sort((a, b) => compareVersions(b.tag_name, a.tag_name));
        const r = releases[0];
        if (!r || compareVersions(r.tag_name, this.state.current) <= 0) {
          this.set({ status: 'none', latest: null, checked: Date.now() });
          return this.publicState();
        }
        const asset = (r.assets || []).find((a) => /win.*\.zip$/i.test(a.name)) || (r.assets || []).find((a) => /setup.*\.exe$/i.test(a.name));
        const yml = (r.assets || []).find((a) => /^latest\.yml$/i.test(a.name));
        // What's New must say what changed: when the release body is empty
        // or generic, the notes generated with the build ride in latest.yml.
        let notes = plainNotes(r.body);
        if (genericNotes(notes) && yml) {
          try {
            const res = await fetch(yml.browser_download_url, { signal: AbortSignal.timeout(15000) });
            if (res.ok) {
              const real = ymlReleaseNotes(await res.text());
              if (real) notes = plainNotes(real);
            }
          } catch {}
        }
        this.set({
          status: 'available',
          checked: Date.now(),
          latest: {
            version: String(r.tag_name).replace(/^v/, ''),
            display: displayVersion(r.tag_name),
            tag: r.tag_name,
            name: r.name || r.tag_name,
            notes,
            url: r.html_url || PAGE,
            published: r.published_at,
            size: asset ? asset.size : 0,
            asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size } : null,
            yml: yml ? yml.browser_download_url : null,
          },
        });
      } catch (err) {
        const msg = err && err.name === 'TimeoutError' ? 'GitHub can’t be reached. Check the internet connection.' : String((err && err.message) || err);
        this.set({ status: 'error', error: /fetch failed/i.test(msg) ? 'GitHub can’t be reached. Check the internet connection.' : msg });
      } finally {
        this.busy = null;
      }
      return this.publicState();
    })();
    return this.busy;
  }

  /** The SHA-512 (base64) latest.yml gives for the setup, if the release has it. */
  async expectedHash(l) {
    if (!l.yml) return null;
    try {
      const res = await fetch(l.yml, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) return null;
      const text = await res.text();
      const name = l.asset.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // The entry under files: whose url is this setup, else the top-level sha512.
      const entry = new RegExp(`url:\\s*${name}\\s*\\n\\s*sha512:\\s*(\\S+)`).exec(text);
      const top = /^sha512:\s*(\S+)/m.exec(text);
      return (entry && entry[1]) || (top && top[1]) || null;
    } catch {
      return null;
    }
  }

  /** Download the setup (with progress) and check it. */
  async download() {
    if (this.isPlaying()) {
      this.set({ status: 'error', error: 'Close the game first: updates never run while a game is running.' });
      return this.publicState();
    }
    const l = this.state.latest;
    if (!l) throw new Error('Check for updates first.');
    if (!this.state.installable || !l.asset) {
      shell.openExternal(l.url || PAGE);
      return this.publicState();
    }
    if (this.state.status === 'downloading' || this.state.status === 'ready') return this.publicState();
    const dir = path.join(app.getPath('temp'), 'PS5GameLauncher-update');
    const file = path.join(dir, l.asset.name);
    this.set({ status: 'downloading', progress: 0, error: null });
    try {
      fs.mkdirSync(dir, { recursive: true });
      const res = await fetch(l.asset.url);
      if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
      const total = Number(res.headers.get('content-length')) || l.asset.size || 0;
      const hash = crypto.createHash('sha512');
      const out = fs.createWriteStream(file);
      let done = 0;
      let shown = 0;
      for await (const chunk of res.body) {
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        done += chunk.length;
        const p = total ? done / total : 0;
        if (p - shown >= 0.01) {
          shown = p;
          this.set({ progress: p });
        }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
      const want = await this.expectedHash(l);
      if (!want) {
        fs.rmSync(file, { force: true });
        throw new Error('The release has no checksum (latest.yml), so the update was not installed.');
      }
      if (hash.digest('base64') !== want) {
        fs.rmSync(file, { force: true });
        throw new Error('The download doesn’t match the release (its checksum differs). Try again.');
      }
      if (/\.zip$/i.test(file)) {
        const to = path.join(dir, 'portable');
        fs.rmSync(to, { recursive: true, force: true });
        fs.mkdirSync(to, { recursive: true });
        const { execFileSync } = require('child_process');
        const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
        execFileSync(tar, ['-xf', file, '-C', to], { windowsHide: true });
        if (!fs.existsSync(path.join(to, 'PS5 Game Launcher.exe'))) throw new Error('The update couldn’t be unpacked. Try again.');
        fs.rmSync(file, { force: true });
        this.file = to;
      } else {
        this.file = file;
      }
      this.set({ status: 'ready', progress: 1, verified: true });
    } catch (err) {
      this.set({ status: 'error', error: String((err && err.message) || err) });
    }
    return this.publicState();
  }

  /**
   * Close the launcher and install: a hidden PowerShell waits for the launcher
   * and its helper to exit (the helper's files are being replaced), then runs
   * the setup silently, which starts the new launcher at the end.
   */
  install(quit) {
    if (this.isPlaying()) throw new Error('Close the game first: updates never run while a game is running.');
    if (this.state.status !== 'ready' || !this.file || !fs.existsSync(this.file)) throw new Error('Download the update first.');
    this.set({ status: 'installing' });
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const lines = [
      `Wait-Process -Id ${process.pid} -Timeout 60 -ErrorAction SilentlyContinue`,
      `Wait-Process -Name syshelper -Timeout 15 -ErrorAction SilentlyContinue`,
      `Start-Sleep -Milliseconds 500`,
    ];
    if (fs.statSync(this.file).isDirectory()) {
      const dir = path.dirname(process.execPath);
      const backup = path.join(app.getPath('temp'), 'PS5GameLauncher-update', 'backup');
      const keep = '/XD ps5assets artwork avatars soundpacks captures';
      lines.push(`if (Test-Path -LiteralPath ${q(backup)}) { Remove-Item -LiteralPath ${q(backup)} -Recurse -Force -ErrorAction SilentlyContinue }`);
      lines.push(`robocopy ${q(dir)} ${q(backup)} /E /R:5 /W:1 /NFL /NDL /NJH /NJS /NP ${keep} | Out-Null`);
      lines.push(`robocopy ${q(this.file)} ${q(dir)} /E /R:20 /W:1 /NFL /NDL /NJH /NJS /NP ${keep} | Out-Null`);
      lines.push(`if ($LASTEXITCODE -ge 8 -or -not (Test-Path -LiteralPath ${q(path.join(dir, 'PS5 Game Launcher.exe'))})) { robocopy ${q(backup)} ${q(dir)} /E /R:20 /W:1 /NFL /NDL /NJH /NJS /NP ${keep} | Out-Null }`);
      lines.push(`Start-Process -FilePath ${q(path.join(dir, 'PS5 Game Launcher.exe'))} -WorkingDirectory ${q(dir)}`);
    } else {
      lines.push(`Start-Process -FilePath ${q(this.file)} -ArgumentList '/S','--updated','--force-run'`);
    }
    const script = lines.join('; ');
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    setTimeout(quit, 300);
    return true;
  }
}

module.exports = { Updater, compareVersions, parseVersion, displayVersion, genericNotes, ymlReleaseNotes, plainNotes };
