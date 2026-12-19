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


function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/** What the install script left behind: a failed swap says why on screen. */
function readInstallError(current) {
  try {
    const dir = path.join(app.getPath('temp'), 'PS5GameLauncher-update');
    const r = JSON.parse(fs.readFileSync(path.join(dir, 'install-result.json'), 'utf8'));
    if (r.ok !== false || compareVersions(r.version, current) <= 0) return null;
    return { version: r.version, display: displayVersion(r.version), reason: r.reason || 'unknown', log: r.log || path.join(dir, 'install.log') };
  } catch {
    return null;
  }
}

/**
 * The portable swap (mirror of src-tauri/src/updater.rs): the old files are
 * renamed aside while the old launcher keeps running (Windows allows
 * renaming a running exe/DLL), the new files are copied into place and
 * hash-verified, and only then does the old launcher close. Closing first
 * is what made the shell (AnyFSE / Xbox mode) relaunch the home app into
 * the middle of the swap and lock it. Backup verified by hash, user
 * folders excluded, failure leaves install-result.json with the reason and
 * the still-running old launcher shows it. Never silent.
 */
function portableScript({ src, dst, version, pid, work }) {
  const q = psQuote;
  return `
$src = ${q(src)}
$dst = ${q(dst)}
$backup = ${q(path.join(work, 'backup'))}
$resultPath = ${q(path.join(work, 'install-result.json'))}
$logPath = ${q(path.join(work, 'install.log'))}
$version = ${q(version)}
$pidOld = ${pid}
$exePath = Join-Path $dst 'PS5 Game Launcher.exe'
$helperPath = Join-Path $dst 'syshelper.exe'
$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$excludeDirs = @('ps5assets', 'artwork', 'avatars', 'soundpacks', 'captures')
function Write-Result($ok, $reason) {
  @{ ok = [bool]$ok; version = $version; reason = $reason; log = $logPath; at = (Get-Date).ToString('o') } |
    ConvertTo-Json | Set-Content -LiteralPath $resultPath -Encoding UTF8
}
function File-Hash($path) {
  if (Test-Path -LiteralPath $path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash } else { '' }
}
function Start-Launcher {
  Start-Process -FilePath $exePath -WorkingDirectory $dst
}
function Test-Excluded($rel) {
  foreach ($seg in ($rel -split '\\')) { if ($excludeDirs -contains $seg) { return $true } }
  return $false
}
function Move-WithRetry($from, $to) {
  for ($i = 0; $i -lt 10; $i++) {
    try { Move-Item -LiteralPath $from -Destination $to -Force -ErrorAction Stop; return $true }
    catch { Start-Sleep -Milliseconds 300 }
  }
  return $false
}
# Leftovers from an earlier update: old program files renamed aside.
Get-ChildItem -LiteralPath $dst -Recurse -File -Filter '*.old-*' -ErrorAction SilentlyContinue |
  Remove-Item -Force -ErrorAction SilentlyContinue
$oldHash = File-Hash $exePath
$newHash = File-Hash (Join-Path $src 'PS5 Game Launcher.exe')
if (-not $newHash) { Write-Result $false 'mismatch'; return }
# Backup first, verified by hash, while the old launcher keeps running
# (copying a running exe is fine). If this fails nothing was touched.
if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
robocopy $dst $backup /E /IS /IT /R:1 /W:1 /NJH /NJS /NP /XF *.old-* /XD ps5assets artwork avatars soundpacks captures | Out-Host
if ($LASTEXITCODE -ge 8 -or (File-Hash (Join-Path $backup 'PS5 Game Launcher.exe')) -ne $oldHash) {
  Write-Result $false 'backup'; return
}
# The swap, with the old launcher STILL RUNNING. Windows lets a running
# exe/DLL be renamed, so each old file is renamed aside (.old-<stamp>) and
# the new one copied into its place and hash-checked. The home app never
# exits during the swap, so the shell (AnyFSE / Xbox mode) never relaunches
# it into the middle and locks the files: there is nothing to relaunch.
$placed = @()
$failed = $false
$files = Get-ChildItem -LiteralPath $src -Recurse -File | Where-Object {
  -not (Test-Excluded $_.FullName.Substring($src.Length).TrimStart('\'))
}
foreach ($f in $files) {
  $rel = $f.FullName.Substring($src.Length).TrimStart('\')
  $target = Join-Path $dst $rel
  $parent = Split-Path $target -Parent
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force -ErrorAction SilentlyContinue | Out-Null
  }
  if ((Test-Path -LiteralPath $target) -and (File-Hash $target) -eq (File-Hash $f.FullName)) { continue }
  $old = $null
  if (Test-Path -LiteralPath $target) {
    $old = "$target.old-$stamp"
    if (-not (Move-WithRetry $target $old)) { $failed = $true; break }
  }
  $placed += @{ target = $target; old = $old }
  $copied = $false
  for ($i = 0; $i -lt 10 -and -not $copied; $i++) {
    try { Copy-Item -LiteralPath $f.FullName -Destination $target -Force -ErrorAction Stop; $copied = $true }
    catch { Start-Sleep -Milliseconds 300 }
  }
  if (-not $copied -or (File-Hash $target) -ne (File-Hash $f.FullName)) { $failed = $true; break }
}
if (-not $failed) {
  $failed = (File-Hash $exePath) -ne $newHash -or
    (File-Hash $helperPath) -ne (File-Hash (Join-Path $src 'syshelper.exe'))
}
if ($failed) {
  # Put everything back the same way (renames work while it runs). The old
  # launcher never closed, so it reads the result and shows the reason.
  for ($i = $placed.Count - 1; $i -ge 0; $i--) {
    $p = $placed[$i]
    Remove-Item -LiteralPath $p.target -Force -ErrorAction SilentlyContinue
    if ($p.old) { [void](Move-WithRetry $p.old $p.target) }
  }
  Write-Result $false 'locked'
  return
}
Write-Result $true ''
# Only now does the old launcher close, gracefully first. The new exe is
# already in place, so if the shell relaunches the home app it relaunches
# the NEW version; the single-instance guard sorts out who stays.
$p = Get-Process -Id $pidOld -ErrorAction SilentlyContinue
if ($p) {
  try { [void]$p.CloseMainWindow() } catch {}
  Wait-Process -Id $pidOld -Timeout 15 -ErrorAction SilentlyContinue
}
Stop-Process -Id $pidOld -Force -ErrorAction SilentlyContinue
# Any other copy still running the renamed old files goes too (never a copy
# running the new exe/helper paths: that is the new version already up).
Get-Process -ErrorAction SilentlyContinue |
  Where-Object { try { $_.Path -like "$exePath.old-*" -or $_.Path -like "$helperPath.old-*" } catch { $false } } |
  Stop-Process -Force -ErrorAction SilentlyContinue
Start-Launcher
Remove-Item -LiteralPath (Join-Path $dst 'libVIIPER-licenses.txt'), (Join-Path $dst 'Concentus-license.txt'), (Join-Path $dst 'icon.ico') -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 10; $i++) {
  $left = @(Get-ChildItem -LiteralPath $dst -Recurse -File -Filter '*.old-*' -ErrorAction SilentlyContinue)
  if ($left.Count -eq 0) { break }
  $left | Remove-Item -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
}
`;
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
      installError: readInstallError(app.getVersion()),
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

  /**
   * Light checks while the launcher is open (Edley's pick: every 90
   * seconds, so a version we just published shows up without restarting).
   * Never while a game runs, never once an update is already waiting.
   * 90s is 40 asks/hour, under GitHub's 60/hour unauthenticated limit;
   * if that limit is hit anyway (shared IP), the check backs off to
   * 10 minutes and says nothing ugly.
   */
  start() {
    if (this.state.installError) {
      setTimeout(() => this.send('notify', { title: 'Update failed', body: 'PS5 Game Launcher could not be installed. See Settings › System › Software Update.', icon: 'download', kind: 'system', template: 'A' }), 2500);
    }
    clearTimeout(this.timer);
    const tick = async () => {
      let wait = 90000;
      if (this.settings.data.autoUpdateCheck !== false && !this.isPlaying() && !['downloading', 'ready', 'available', 'checking'].includes(this.state.status)) {
        await this.check().catch(() => {});
        const l = this.state.latest;
        if (this.state.status === 'available' && l) {
          this.send('notify', { title: 'Update available', body: `PS5 Game Launcher ${displayVersion(l.version)}`, icon: 'download', kind: 'system', template: 'A' });
        } else if (this.state.status === 'error' && /asked to wait/i.test(this.state.error || '')) {
          this.set({ status: 'none', error: null, checked: Date.now() });
          wait = 600000;
        }
      }
      clearTimeout(this.timer);
      this.timer = setTimeout(tick, wait);
    };
    this.timer = setTimeout(tick, 15000);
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
   * Install via a hidden PowerShell. Portable: it swaps the files by
   * renaming the old ones aside while this launcher keeps running (so the
   * shell never relaunches the home app mid-swap), then closes this
   * launcher and starts the new one; this launcher only watches
   * install-result.json and shows the reason if the swap fails. Setup: it
   * waits for the launcher and its helper to exit, then runs silently.
   */
  install(quit) {
    if (this.isPlaying()) throw new Error('Close the game first: updates never run while a game is running.');
    if (this.state.status !== 'ready' || !this.file || !fs.existsSync(this.file)) throw new Error('Download the update first.');
    const version = (this.state.latest && this.state.latest.version) || '';
    this.set({ status: 'installing', installError: null });
    const work = path.join(app.getPath('temp'), 'PS5GameLauncher-update');
    fs.mkdirSync(work, { recursive: true });
    fs.rmSync(path.join(work, 'install-result.json'), { force: true });
    const portable = fs.statSync(this.file).isDirectory();
    const script = portable
      ? portableScript({ src: this.file, dst: path.dirname(process.execPath), version, pid: process.pid, work })
      : [
          `Wait-Process -Id ${process.pid} -Timeout 60 -ErrorAction SilentlyContinue`,
          `Wait-Process -Name syshelper -Timeout 15 -ErrorAction SilentlyContinue`,
          `Start-Sleep -Milliseconds 500`,
          `Start-Process -FilePath ${psQuote(this.file)} -ArgumentList '/S','--updated','--force-run'`,
        ].join('\r\n');
    const ps1 = path.join(work, 'install.ps1');
    const log = path.join(work, 'install.log');
    const body = `Start-Transcript -Path ${psQuote(log)} -Force | Out-Null\r\ntry {\r\n${script}\r\n} finally { Stop-Transcript | Out-Null }\r\n`;
    fs.writeFileSync(ps1, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]));
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    if (!portable) {
      setTimeout(quit, 300);
      return true;
    }
    // Portable: do NOT quit first — quitting is what makes the shell
    // relaunch the home app into the swap. The script renames the old files
    // aside under this running launcher, verifies the new ones, then closes
    // this launcher and starts the new one. Watch its result: a failure is
    // shown here (status back to ready, so it can be tried again), and if
    // the swap succeeded but this copy is still alive a minute later, quit
    // so the new version (already in place) can start.
    let ticks = 0;
    let okFor = 0;
    const watch = setInterval(() => {
      ticks += 1;
      let result = null;
      try {
        result = JSON.parse(fs.readFileSync(path.join(work, 'install-result.json'), 'utf8'));
      } catch {}
      if (result && result.ok === false) {
        clearInterval(watch);
        this.set({ status: 'ready', installError: readInstallError(this.state.current) });
        this.send('notify', { title: 'Update failed', body: 'PS5 Game Launcher could not be installed. See Settings › System › Software Update.', icon: 'download', kind: 'system', template: 'A' });
      } else if (result && result.ok === true) {
        okFor += 1;
        if (okFor >= 60) {
          clearInterval(watch);
          quit();
        }
      } else if (ticks >= 900) {
        clearInterval(watch);
        this.set({
          status: 'ready',
          installError: { version, display: displayVersion(version), reason: 'timeout', log: path.join(work, 'install.log') },
        });
      }
    }, 1000);
    return true;
  }
}

module.exports = { Updater, compareVersions, parseVersion, displayVersion, genericNotes, ymlReleaseNotes, plainNotes, portableScript };
