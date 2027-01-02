// Run with Node 22.7+ using node --test tests/renderer.test.mjs.
// No launcher, controllers, artwork or desktop session required.
import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = new EventTarget();
window.api = { on() {} };
globalThis.document = Object.assign(new EventTarget(), {
  hasFocus: () => true,
  body: { dataset: {}, classList: { add() {} } },
});
globalThis.location = { href: 'http://app.localhost/ui/index.html' };
Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8 });

test('a held stick or button does not activate Home when the game loses focus', async () => {
  const frames = [];
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  const pad = (index) => ({ index, connected: true, axes: [0, 0], buttons: [{ pressed: false }] });
  const pads = [pad(0), pad(1)];
  navigator.getGamepads = () => pads;
  const input = await import('../renderer/js/input.js');
  const actions = [];
  input.setHandler((action) => actions.push(action));
  input.useGamepadApi();
  function frame(time) {
    assert.equal(frames.length, 1, 'one polling loop');
    frames.shift()(time);
  }
  frame(0);
  pads[0].axes[0] = 1;
  frame(10);
  frame(380);
  assert.deepEqual(actions, ['right', 'right']);

  // WebView2 can stop animation frames immediately on minimize. No poll
  // observes the intermediate unfocused state in this case.
  window.dispatchEvent(new Event('blur'));
  pads[1].buttons[0].pressed = true;
  window.dispatchEvent(new Event('focus'));
  frame(2000);
  frame(2500);
  assert.equal(actions.length, 2);
  pads[0].axes[0] = 0;
  pads[1].buttons[0].pressed = false;
  frame(2600);
  pads[0].axes[1] = -1;
  pads[1].buttons[0].pressed = true;
  frame(2700);
  frame(2800);
  assert.deepEqual(actions, ['right', 'right', 'up', 'confirm']);
  pads.length = 0;
  frame(2900);
  assert.equal(frames.length, 0, 'idle after disconnect');
});

globalThis.OffscreenCanvas = class {};
const pool = [];
globalThis.Worker = class {
  constructor() { pool.push(this); }
  postMessage(msg) { this.msg = msg; }
  terminate() { this.stopped = true; }
  finish() { this.onmessage({ data: { id: this.msg.id } }); }
};

test('worker failure releases queued and in-flight requests so callers can fall back', async () => {
  const { preparePicture, picturesSupported } = await import('../renderer/js/ui/pictures.js');
  const requests = [1, 2, 3].map((n) => preparePicture('tile' + n, { cover: [64, 64] }));
  assert.equal(pool.length, 2);
  pool[0].onerror();
  assert.deepEqual(await Promise.all(requests), [null, null, null]);
  assert.ok(pool.every((w) => w.stopped));
  assert.equal(picturesSupported(), false);
  assert.equal(await preparePicture('next'), null);
});

test('a new hero takes priority and an obsolete one is skipped', async () => {
  const { preparePicture } = await import('../renderer/js/ui/pictures.js?priority');
  const a = preparePicture('first');
  const b = preparePicture('second');
  const tile = preparePicture('tile');
  let selected = 'old';
  const old = preparePicture('old', { width: 1200, wanted: () => selected === 'old' });
  selected = 'new';
  const latest = preparePicture('new', { width: 1200 });
  const [left, right] = pool.slice(-2);
  left.finish();
  assert.ok(left.msg.url.endsWith('/new'));
  right.finish();
  assert.ok(right.msg.url.endsWith('/tile'));
  assert.equal(await old, 'skipped');
  left.finish();
  right.finish();
  await Promise.all([a, b, tile, latest]);
  left.onerror(); // dispose the idle pool
});

test('resize keeps a cover visible until its new bitmap is ready', async () => {
  const { fillPicture } = await import('../renderer/js/ui/pictures.js?resize');
  let observed;
  let notify;
  globalThis.ResizeObserver = class {
    constructor(fn) { notify = fn; }
    observe(target) { observed = target; }
    unobserve() { observed = null; }
  };
  const canvas = {
    isConnected: true,
    getContext: () => ({ transferFromImageBitmap(bmp) { canvas.image = bmp; } }),
  };
  document.querySelectorAll = () => [canvas];
  const size = (width) => {
    assert.equal(observed, canvas);
    notify([{ target: canvas, contentRect: { width, height: width } }]);
  };
  const paint = async (worker, width) => {
    assert.deepEqual(worker.msg.cover, [width, width]);
    worker.onmessage({ data: { id: worker.msg.id, bmp: { width, height: width } } });
    await Promise.resolve();
    assert.equal(canvas.image.width, width);
    assert.equal(observed, null);
  };
  fillPicture(canvas, 'cover');
  size(150);
  const worker = pool.at(-1);
  await paint(worker, 150);
  window.dispatchEvent(new Event('resize'));
  await new Promise((resolve) => setTimeout(resolve, 300));
  size(240);
  assert.equal(canvas.image.width, 150);
  await paint(worker, 240);
  worker.onerror();
});

test('worker creation failure also resolves the first request', async () => {
  const { preparePicture, picturesSupported } = await import('../renderer/js/ui/pictures.js?unavailable');
  globalThis.Worker = class { constructor() { throw new Error('Unavailable'); } };
  assert.equal(await preparePicture('tile'), null);
  assert.equal(picturesSupported(), false);
});

function stubViews() {
  globalThis.Element = globalThis.Node = class {
    style = { setProperty() {} };
    classList = { add() {}, remove() {}, toggle() {} };
    append() {}
    remove() { this.removed = true; }
    querySelectorAll() { return []; }
  };
  document.getElementById = document.createElement = () => new Node();
  globalThis.ResizeObserver = globalThis.IntersectionObserver = class {};
}

test('scrolling a thousand games bounds cover count and revisiting rebuilds evicted rows', async () => {
  stubViews();
  const { LibraryView } = await import('../renderer/js/views/library.js');
  const games = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), name: 'Local ' + i }));
  const library = Object.assign(Object.create(LibraryView.prototype), {
    games,
    gridWrap: { clientHeight: 600 },
    tileEls: games.map(() => ({ querySelector: () => ({ prepend() {} }) })),
    artwork: new Map(),
  });
  library.loadArtworkNearRow(0, 200);
  const first = library.artwork.get(0);
  for (let row = 1; row < 200; row++) {
    library.loadArtworkNearRow(row, 200);
    assert.ok(library.artwork.has(row * 5), 'focused row has covers');
    assert.ok(library.artwork.size <= 45, 'at most nine rows during forward scroll');
  }
  assert.ok(first.removed);
  assert.ok(library.artwork.has(999));
  library.loadArtworkNearRow(0, 200);
  assert.ok(library.artwork.has(0));
  assert.notEqual(library.artwork.get(0), first);
  library.dropArtwork();
  assert.equal(library.artwork.size, 0);
});

test('an early exit dismisses Starting and allows a retry that resumes an existing game', async (t) => {
  stubViews();
  globalThis.requestAnimationFrame = (fn) => fn();
  document.body.classList.contains = (name) => name === 'reduce-motion';
  const { launchGame } = await import('../renderer/js/ui/gameactions.js');
  const { overlayCount } = await import('../renderer/js/ui/overlay.js');
  const { api, emit, state } = await import('../renderer/js/state.js');
  const { sfx } = await import('../renderer/js/sound.js');
  t.mock.method(sfx, 'launch', () => {});
  const game = { id: 'local', name: 'Local' };
  const watchers = new Set();
  t.mock.method(api, 'on', (event, fn) => {
    if (event === 'game:started') watchers.add(fn);
    return () => watchers.delete(fn);
  });
  let launches = 0;
  api.launch = async (id) => {
    if (++launches !== 2) {
      emit('game-exited', { id });
      return {};
    }
    return { continued: true };
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const launch = launchGame(game);
  await launchGame(game);
  assert.equal(overlayCount(), 1);
  assert.equal(watchers.size, 1);
  t.mock.timers.tick(650);
  await Promise.resolve();
  assert.equal(launches, 1);
  assert.equal(overlayCount(), 1);
  t.mock.timers.tick(1000);
  await launch;
  assert.equal(overlayCount(), 0);
  assert.equal(watchers.size, 0);
  const retry = launchGame(game);
  t.mock.timers.tick(650);
  await retry;
  assert.equal(launches, 2);
  assert.equal(overlayCount(), 0);
  assert.equal(watchers.size, 0);

  // A bootstrap process can exit while the actual game is taking over.
  const handoff = launchGame(game);
  t.mock.timers.tick(650);
  await Promise.resolve();
  state.running.add(game.id);
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.equal(overlayCount(), 1);
  for (const started of watchers) started({ id: game.id });
  await handoff;
  state.running.delete(game.id);
  assert.equal(overlayCount(), 0);
  assert.equal(watchers.size, 0);
});

test('home can show uninstalled games and batch shortcuts live in Apps', async () => {
  const { state, homeGames, gamesIn, isAppEntry } = await import('../renderer/js/state.js');
  const games = [
    { id: 'installed', name: 'Installed', category: 'game', installed: true, lastPlayed: 10 },
    { id: 'owned', name: 'Owned', category: 'game', installed: false, lastPlayed: 30 },
    { id: 'close', name: 'Fechar Lojas', category: 'game', source: 'folder', launch: { type: 'shell', target: 'C:\\Atalhos\\Fechar Lojas.bat' }, lastPlayed: 40 },
    { id: 'tool', name: 'Tool', category: 'game', source: 'folder', launch: { type: 'exe', target: 'C:\\Tools\\tool.exe' }, appTab: true, lastPlayed: 20 },
    { id: 'movie', name: 'Movie', category: 'media', installed: true, lastPlayed: 50 },
  ];
  state.games = games;
  state.settings = { homeSort: 'recent', homeCount: 2, homeUninstalled: true };
  assert.deepEqual(homeGames('game').map((g) => g.id), ['owned', 'installed']);
  assert.deepEqual(gamesIn('app').map((g) => g.id), ['close', 'tool']);
  assert.equal(isAppEntry({ ...games[2], appTab: false }), false);
  state.settings.homeUninstalled = false;
  assert.deepEqual(homeGames('game').map((g) => g.id), ['installed']);
  // Pinned to Home: an uninstalled game shows even with uninstalled hidden,
  // and keeps its slot when the Home count would trim it away.
  games[1].homePin = true;
  assert.deepEqual(homeGames('game').map((g) => g.id), ['owned', 'installed']);
  state.settings = { homeSort: 'recent', homeCount: 1, homeUninstalled: false };
  games[0].lastPlayed = 99;
  assert.deepEqual(homeGames('game').map((g) => g.id), ['owned']);
  games[1].homePin = false;
  assert.deepEqual(homeGames('game').map((g) => g.id), ['installed']);
});

test('favorites come first on Home, then recently played', async () => {
  const { state, homeGames, sortGames } = await import('../renderer/js/state.js');
  const games = [
    { id: 'recent', name: 'Recent', category: 'game', installed: true, lastPlayed: 100 },
    { id: 'fav-old', name: 'Favorite Old', category: 'game', installed: true, favorite: true, lastPlayed: 10 },
    { id: 'fav-new', name: 'Favorite New', category: 'game', installed: true, favorite: true, lastPlayed: 50 },
    { id: 'plain', name: 'Plain', category: 'game', installed: true, lastPlayed: 90 },
  ];
  assert.deepEqual(sortGames(games, 'favorites').map((g) => g.id), ['fav-new', 'fav-old', 'recent', 'plain']);
  state.games = games;
  state.settings = { homeSort: 'favorites', homeCount: 3, homeUninstalled: false };
  assert.deepEqual(homeGames('game').map((g) => g.id), ['fav-new', 'fav-old', 'recent']);
});

test('close-unused-stores keeps the game store, local shortcuts keep Steam and EA', async () => {
  const { storesToKeepForGame, downloadProtectedStores } = await import('../renderer/js/ui/gameactions.js');
  assert.deepEqual(storesToKeepForGame({ source: 'steam' }), ['steam']);
  assert.deepEqual(storesToKeepForGame({ source: 'epic' }), ['epic']);
  assert.deepEqual(storesToKeepForGame({ source: 'ubisoft' }), ['ubisoft']);
  assert.deepEqual(storesToKeepForGame({ source: 'ea' }), ['ea']);
  assert.deepEqual(storesToKeepForGame({ source: 'xbox' }), ['ea']);
  // The FC 26 .bat (folder shortcut that starts the EA App) and any other
  // local/unknown entry: Steam and EA stay, Epic and Ubisoft can close.
  assert.deepEqual(storesToKeepForGame({ source: 'folder', launch: { type: 'shell', target: 'C:\\Atalhos\\Abrir FC26 com Mod.bat' } }), ['steam', 'ea']);
  assert.deepEqual(storesToKeepForGame({ source: 'manual', launch: { type: 'exe', target: 'D:\\Jogos\\game.exe' } }), ['steam', 'ea']);
  assert.deepEqual(storesToKeepForGame(null), ['steam', 'ea']);
  // Only downloads known to be active protect their store.
  assert.deepEqual(downloadProtectedStores([
    { source: 'epic', status: 'downloading' },
    { status: 'queued' },
    { source: 'epic', status: 'paused' },
    { status: 'available' },
    { status: 'error' },
  ]).sort(), ['epic', 'steam']);
  assert.deepEqual(downloadProtectedStores([]), []);
});

test('hero art quality: High/Original stream Steam 2x with local fallback, Low/Medium stay local', async () => {
  window.appUrl = (u) => u;
  const { heroArt } = await import('../renderer/js/state.js');
  const game = { id: 'steam-3405690', steamAppId: 3405690, art: { hero: 'hero.jpg' }, artVersion: 3 };
  for (const q of ['high', 'original']) {
    const a = heroArt(game, q);
    assert.equal(a.url, 'https://cdn.cloudflare.steamstatic.com/steam/apps/3405690/library_hero_2x.jpg');
    assert.match(a.fallback, /app:\/\/art\/steam-3405690\/hero\.jpg/);
  }
  for (const q of ['low', 'medium', undefined]) {
    const a = heroArt(game, q);
    assert.match(a.url, /app:\/\/art\/steam-3405690\/hero\.jpg/);
    assert.equal(a.fallback, null);
  }
  // Custom artwork the user picked always wins, even on High.
  const custom = { ...game, customArt: { hero: true } };
  assert.match(heroArt(custom, 'high').url, /app:\/\/art\//);
  // No Steam appid (Epic-only, folder shortcut): local copy, no fallback.
  const epic = { id: 'epic-abc', source: 'epic', art: { hero: 'hero.png' } };
  assert.match(heroArt(epic, 'original').url, /app:\/\/art\/epic-abc\/hero\.png/);
  assert.equal(heroArt(epic, 'original').fallback, null);
  assert.deepEqual(heroArt(null, 'high'), { url: null, fallback: null });
});

test('twenty-one game themes, each with art, light and effect', async () => {
  const { APPEARANCES } = await import('../renderer/js/appearance.js');
  const games = APPEARANCES.filter((a) => a.game);
  assert.equal(games.length, 21);
  assert.equal(new Set(games.map((a) => a.value)).size, 21);
  assert.deepEqual(games.map((a) => a.light).sort((x, y) => x - y),
    Array.from({ length: 21 }, (_, i) => i + 5));
  for (const g of games) {
    assert.ok(g.art && g.artHigh && g.effect, g.value);
    assert.ok(Array.isArray(g.effectColors) && g.effectColors.length >= 4, g.value);
  }
  assert.ok(games.some((a) => a.value === 'game-tlou' && a.effect === 'spores'));
  assert.ok(games.some((a) => a.value === 'game-starfield' && a.effect === 'stars'));
  const horizon = games.find((a) => a.value === 'game-horizon');
  assert.ok(horizon && horizon.effect === 'waves2');
  assert.match(horizon.artHigh, /gmedia\.playstation\.com.*wid=3840/);
});

test('automatic effect follows the selected game (appid, then exact name)', async () => {
  const { gameThemeForGame, normalizeGameName } = await import('../renderer/js/appearance.js');
  // By Steam appid, whatever the library calls it.
  assert.equal(gameThemeForGame({ name: 'Whatever', steamAppId: 2322010 }).effect, 'snow');
  assert.equal(gameThemeForGame({ name: 'Whatever', steamAppId: '3405690' }).effect, 'confetti');
  assert.equal(gameThemeForGame({ name: 'Whatever', steamAppId: 2420110 }).value, 'game-horizon');
  // By exact normalized name/alias (Epic/Ubisoft copies, shortcuts).
  assert.equal(gameThemeForGame({ name: 'God of War Ragnarök' }).effect, 'snow');
  assert.equal(gameThemeForGame({ name: "Tom Clancy's Ghost Recon Breakpoint" }).effect, 'rain');
  assert.equal(gameThemeForGame({ name: 'Grand Theft Auto V' }).effect, 'leaves');
  assert.equal(gameThemeForGame({ name: 'Minecraft' }).effect, 'pixels');
  assert.equal(gameThemeForGame({ name: 'Ghost of Tsushima: Director’s Cut' }).value, 'game-tsushima');
  assert.equal(gameThemeForGame({ name: 'Horizon Forbidden West Complete Edition' }).effect, 'waves2');
  // Unknown games and non-games fall back to the active theme (null here).
  assert.equal(gameThemeForGame({ name: 'Limbo', steamAppId: 48000 }), null);
  assert.equal(gameThemeForGame({ name: 'God of War' }), null);
  assert.equal(gameThemeForGame(null), null);
  assert.equal(normalizeGameName('  Marvel’s Spider-Man:  Remastered '), 'marvel s spider man remastered');
});

test('unknown games get their own automatic effect, dark ones graphite', async () => {
  const { APPEARANCES, derivedGameEffect } = await import('../renderer/js/appearance.js');
  // Limbo's near-black art: graphite waves, never the active theme's petals.
  const limbo = derivedGameEffect({ name: 'Limbo', steamAppId: 48000 });
  assert.equal(limbo.effect, 'ps3');
  assert.equal(limbo.dark, true);
  const lum = (c) => c.split(',').reduce((a, v) => a + Number(v), 0) / 3;
  assert.ok(limbo.effectColors.every((c) => lum(c) < 130));
  assert.equal(derivedGameEffect({ name: 'Wreckfest' }).effect, 'embers');
  // Stable per game, and spread out: neighbours don't all share one effect.
  const names = ['Hades', 'Celeste', 'Portal 2', 'Half-Life 2', 'Stardew Valley', 'Terraria', 'Cuphead', 'Doom Eternal', 'Control', 'Inside'];
  const effects = names.map((name) => derivedGameEffect({ name }).effect);
  assert.deepEqual(names.map((name) => derivedGameEffect({ name }).effect), effects);
  assert.ok(new Set(effects).size >= 6, effects.join(','));
  assert.equal(derivedGameEffect(null), null);
  assert.equal(derivedGameEffect({ name: '' }), null);
  // The 21 game themes no longer pile onto a few effects.
  const counts = {};
  for (const a of APPEARANCES.filter((x) => x.game)) counts[a.effect] = (counts[a.effect] || 0) + 1;
  assert.ok(Math.max(...Object.values(counts)) <= 2, JSON.stringify(counts));
});

test('L1/R1 step through Games, Apps, Media one tab at a time', async () => {
  const { HOME_TABS, adjacentHomeTab } = await import('../renderer/js/state.js');
  assert.deepEqual(HOME_TABS, ['game', 'apps', 'media']);
  // R1 from Games lands on Apps, not Media; L1 walks back the same way.
  assert.equal(adjacentHomeTab('game', 1), 'apps');
  assert.equal(adjacentHomeTab('apps', 1), 'media');
  assert.equal(adjacentHomeTab('media', -1), 'apps');
  assert.equal(adjacentHomeTab('apps', -1), 'game');
  // The ends stop instead of wrapping.
  assert.equal(adjacentHomeTab('game', -1), 'game');
  assert.equal(adjacentHomeTab('media', 1), 'media');
});

test('explore widgets scroll fully into view, last column included', async () => {
  const { scrollXToReveal } = await import('../renderer/js/util.js');
  // The real geometry, in rem: 192-wide stage, grid inset 17.4, columns
  // 50.4 wide with 2.4 gaps. The last column starts at 175.8 and ends at
  // 226.2, so it needs a 43.8 scroll to end 9.6 (5% overscan) from the edge.
  const col = (i, current = 0) =>
    scrollXToReveal({ viewportWidth: 192, left: 17.4 + i * 52.8, width: 50.4, current, leftMargin: 17.4, rightMargin: 192 * 0.05 });
  assert.equal(col(0), 0);
  assert.equal(col(1), 0);
  assert.equal(col(2), 0);
  assert.ok(Math.abs(col(3) - 43.8) < 1e-9, col(3));
  // The added fifth column (This PC) ends at 279, so it scrolls 96.6.
  assert.ok(Math.abs(col(4) - 96.6) < 1e-9, col(4));
  // Coming back left: columns already fully visible keep the scroll, the
  // first column returns to the start.
  assert.ok(Math.abs(col(2, 43.8) - 43.8) < 1e-9);
  assert.equal(col(0, 43.8), 0);
});

test('theme icons and background motion defaults', async () => {
  const { readFile } = await import('node:fs/promises');
  const defaults = JSON.parse(await readFile(new URL('../src-tauri/src/default_settings.json', import.meta.url), 'utf8'));
  assert.equal(defaults.themeIcons, true);
  assert.equal(defaults.backgroundMotion, 'slow');
  assert.equal(defaults.startupScreen, true);
});

test('What\'s New keeps 60 big non-indie deals in Steam order', async () => {
  const { orderNewsItems, NEWS_LIMIT } = await import('../renderer/js/ui/explore.js');
  const deal = (appid, extra = {}) => ({ appid, name: 'Game ' + appid, tags: [19], review: { count: 50000, percent: 85 }, ...extra });
  const items = [
    deal(1),
    deal(2, { tags: [492, 19] }), // indie: out
    deal(3, { review: { count: 120, percent: 90 } }), // obscure: out
    deal(4, { review: { count: 90000, percent: 55 } }), // poorly reviewed: out
    deal(1), // duplicate: out
    ...Array.from({ length: 80 }, (_, i) => deal(100 + i)),
  ];
  const kept = orderNewsItems(items);
  assert.equal(NEWS_LIMIT, 60);
  assert.equal(kept.length, 60);
  assert.deepEqual(kept.slice(0, 3).map((it) => it.appid), [1, 100, 101]);
});

test('download info line carries %, size, speed and time left', async () => {
  const { infoLine } = await import('../renderer/js/ui/downloads.js');
  const d = { status: 'downloading', total: 150_000_000_000, done: 63_000_000_000, speed: 10625000, eta: 8820 };
  const line = infoLine(d);
  assert.match(line, /^42% · /);
  assert.match(line, /63,0 GB\/150,0 GB/);
  assert.match(line, /10,6 MB\/s/);
  assert.match(line, /2 h 27 min/);
  // Parts a source doesn't report are left out, not shown as zeroes.
  assert.equal(infoLine({ status: 'queued', total: 0, done: 0, speed: 0, eta: null }), '');
  assert.equal(infoLine(null), '');
});

test('quick-menu shortcuts reorder with L1/R1, anchors stay put', async () => {
  const { applyQuickOrder, quickOrderIds, moveQuickItem } = await import('../renderer/js/ui/quickorder.js');
  const items = ['home', 'library', 'notifications', 'settings', 'appearance', 'closestores', 'power'].map((id) => ({ id }));
  // No saved order: canonical. Saved order: movable ones follow it, new ones after.
  assert.deepEqual(applyQuickOrder(items, []).map((i) => i.id), items.map((i) => i.id));
  assert.deepEqual(
    applyQuickOrder(items, ['appearance', 'library']).map((i) => i.id),
    ['home', 'appearance', 'library', 'notifications', 'settings', 'closestores', 'power']
  );
  // Sliding Appearance left twice, then it stops at Home; Power never moves.
  let cur = items;
  cur = moveQuickItem(cur, 4, -1);
  cur = moveQuickItem(cur, 3, -1);
  cur = moveQuickItem(cur, 2, -1);
  assert.deepEqual(cur.map((i) => i.id), ['home', 'appearance', 'library', 'notifications', 'settings', 'closestores', 'power']);
  assert.equal(moveQuickItem(cur, 1, -1), null);
  assert.equal(moveQuickItem(cur, 0, 1), null);
  assert.equal(moveQuickItem(cur, 5, 1), null);
  assert.equal(moveQuickItem(cur, 6, -1), null);
  assert.deepEqual(quickOrderIds(cur), ['appearance', 'library', 'notifications', 'settings', 'closestores']);
});

test('each store tile has its own mark, and This PC ticks every second', async () => {
  const { icon } = await import('../renderer/js/icons.js');
  const marks = ['storeSteam', 'storeEpic', 'storeXbox', 'storeUbisoft', 'storeEa'].map((name) => icon(name, 'store-glyph'));
  // Five different drawings, none of them the generic shopping bag, and
  // none fallen back to the info icon for a missing name.
  assert.equal(new Set(marks).size, marks.length);
  for (const mark of marks) {
    assert.match(mark, /store-glyph/);
    assert.notEqual(mark, icon('bag', 'store-glyph'));
    assert.notEqual(mark, icon('no-such-icon', 'store-glyph'));
  }
  const { PC_LIVE_MS } = await import('../renderer/js/ui/explore.js');
  assert.ok(PC_LIVE_MS <= 1000, PC_LIVE_MS);
});

test('a custom Home background stands in for the theme art, default when removed', async () => {
  const { state } = await import('../renderer/js/state.js');
  const { customBackground, customBackgroundArt } = await import('../renderer/js/appearance.js');
  state.settings = { appearance: 'game-gta', customBackground: { url: 'app://art/theme-background/abc.jpg', name: 'abc.jpg', source: 'file' } };
  assert.equal(customBackgroundArt(), 'app://art/theme-background/abc.jpg');
  assert.equal(customBackground().name, 'abc.jpg');
  // Back to Default (null), and a malformed saved value, both mean theme art.
  state.settings.customBackground = null;
  assert.equal(customBackgroundArt(), null);
  state.settings.customBackground = { name: 'no url' };
  assert.equal(customBackground(), null);
  state.settings = {};
});

test('background fit is normalized with cover as the safe default', async () => {
  const { backgroundFit } = await import('../renderer/js/appearance.js');
  assert.deepEqual(backgroundFit(null), { fit: 'cover', zoom: 1, posX: 50, posY: 30 });
  assert.deepEqual(backgroundFit({ fit: 'contain', zoom: 1.5, posX: 20, posY: 80 }),
    { fit: 'contain', zoom: 1.5, posX: 20, posY: 80 });
  assert.deepEqual(backgroundFit({ fit: 'wide', zoom: 9, posX: -5, posY: 400 }),
    { fit: 'cover', zoom: 2, posX: 0, posY: 100 });
});

test('controller battery summary never invents a level for Xbox emulation', async () => {
  const { batterySummary, modelName, showControllerBattery } = await import('../renderer/js/dualsense.js');
  // A DualShock 4 read over HID (also behind DS4Windows) reports its level.
  const ds4 = { model: 'dualshock4', battery: 80, power: 'discharging', connection: 'bluetooth' };
  assert.equal(modelName(ds4), 'DualShock 4 Wireless Controller');
  assert.deepEqual(batterySummary([ds4]), { kind: 'level', pad: ds4 });
  // DS4Windows' virtual Xbox pad alone: connected, no level to show.
  const virtual = { model: 'xbox', name: 'Xbox 360 Controller', battery: null, power: 'notReported' };
  assert.deepEqual(batterySummary([virtual]), { kind: 'notReported', pad: virtual });
  // Both visible: the real pad's level wins over the virtual pad's silence.
  assert.deepEqual(batterySummary([virtual, ds4]), { kind: 'level', pad: ds4 });
  assert.deepEqual(batterySummary([]), { kind: 'none', pad: null });
  assert.equal(batterySummary([{ model: 'dualshock4', battery: null, power: 'unknown' }]).kind, 'unknown');
  // The Accessories toggle: on by default, only an explicit off hides it.
  const { state } = await import('../renderer/js/state.js');
  state.settings = {};
  assert.equal(showControllerBattery(), true);
  state.settings = { showControllerBattery: false };
  assert.equal(showControllerBattery(), false);
  state.settings = { showControllerBattery: true };
  assert.equal(showControllerBattery(), true);
  state.settings = {};
});

test('Apps-tab tools run beside games without counting as games', async () => {
  const { state, setRunning, currentGame, playtimeOf, isRunningEntry } = await import('../renderer/js/state.js');
  const ds4 = { id: 'ds4', name: 'DS4Windows', category: 'app', appTab: true, playtime: 999, lastPlayed: 50 };
  const msi = { id: 'msi', name: 'MSI Afterburner', source: 'folder', launch: { type: 'exe', target: 'C:\\MSI\\MSIAfterburner.exe' }, appTab: true, playtime: 500 };
  const game = { id: 'fc26', name: 'EA SPORTS FC 26', category: 'game', playtime: 120 };
  state.games = [ds4, msi, game];
  // Backend marks apps; even without the mark the library entry classifies.
  setRunning([
    { id: 'ds4', since: 300, app: true },
    { id: 'msi', since: 200 },
    { id: 'fc26', since: 100, app: false },
  ]);
  assert.deepEqual([...state.running], ['fc26']);
  assert.deepEqual([...state.runningApps].sort(), ['ds4', 'msi']);
  assert.equal(currentGame().id, 'fc26');
  assert.equal(isRunningEntry(ds4), true);
  assert.equal(playtimeOf(ds4), 0);
  assert.equal(playtimeOf(msi), 0);
  assert.equal(playtimeOf(game), 120);
  // Only tools running: no game, so theme music / sleep / pause stay off.
  setRunning([{ id: 'ds4', since: 300, app: true }]);
  assert.equal(state.running.size, 0);
  assert.equal(currentGame(), null);
  setRunning([]);
});

test('trailers are https-only and highlight first', async () => {
  const { playableMovies } = await import('../renderer/js/ui/gamevideo.js');
  const movies = playableMovies([
    { name: 'Gameplay', mp4: 'https://cdn.example/480.mp4' },
    { name: 'Launch Trailer', highlight: true, webm: 'https://cdn.example/max.webm', thumbnail: 'https://cdn.example/t.jpg' },
    { name: 'Modern HLS', hls: 'https://video.steamstatic.com/store_trailers/1/hls_264_master.m3u8', dash: 'https://video.steamstatic.com/store_trailers/1/dash.mpd' },
    { name: 'Bad', mp4: 'javascript:alert(1)' },
    { name: 'Empty' },
  ]);
  assert.deepEqual(movies.map((m) => m.name), ['Launch Trailer', 'Gameplay', 'Modern HLS']);
});

test('V23 defaults: game news and trailers on', async () => {
  const { readFile } = await import('node:fs/promises');
  const defaults = JSON.parse(await readFile(new URL('../src-tauri/src/default_settings.json', import.meta.url), 'utf8'));
  assert.equal(defaults.exploreGameNews, true);
  assert.equal(defaults.gameTrailers, true);
});

test('V24 Explore order: recent before controller, custom order saved and moved', async () => {
  const { EXPLORE_DEFAULT_ORDER, applyExploreOrder, moveExploreWidget } = await import('../renderer/js/ui/explore.js');
  assert.ok(EXPLORE_DEFAULT_ORDER.indexOf('recent') < EXPLORE_DEFAULT_ORDER.indexOf('pad'));
  const widgets = EXPLORE_DEFAULT_ORDER.map((id) => ({ id }));
  assert.deepEqual(applyExploreOrder(widgets, []).map((w) => w.id), EXPLORE_DEFAULT_ORDER);
  const custom = applyExploreOrder(widgets, ['pad', 'news', 'unknown']);
  assert.deepEqual(custom.slice(0, 2).map((w) => w.id), ['pad', 'news']);
  assert.equal(custom.length, widgets.length, 'unknown saved ids never drop a card');
  const moved = moveExploreWidget(widgets, 2, 1);
  assert.equal(moved[2].id, EXPLORE_DEFAULT_ORDER[3]);
  assert.equal(moved[3].id, EXPLORE_DEFAULT_ORDER[2]);
  assert.equal(moveExploreWidget(widgets, 0, -1), null);
  assert.equal(moveExploreWidget(widgets, widgets.length - 1, 1), null);
  const { readFile } = await import('node:fs/promises');
  const defaults = JSON.parse(await readFile(new URL('../src-tauri/src/default_settings.json', import.meta.url), 'utf8'));
  assert.deepEqual(defaults.exploreOrder, []);
});

test('V24 Steam trailer matching by exact title and HLS variant choice', async () => {
  const { normalizeTitle, pickSteamMatch, parseHlsMaster, pickHlsVariant, parseHlsPlaylist } = await import('../renderer/js/ui/gamevideo.js');
  assert.equal(normalizeTitle('Forza Horizon 5: Premium Edition'), 'forza horizon 5');
  const items = [
    { appid: 1, name: 'Minecraft Dungeons', type: 0 },
    { appid: 2, name: 'Minecraft', type: 0 },
    { appid: 3, name: 'Forza Horizon 5', type: 0 },
  ];
  assert.equal(pickSteamMatch(items, 'Minecraft').appid, 2);
  assert.equal(pickSteamMatch(items, 'Forza Horizon 5 Deluxe Edition').appid, 3);
  assert.equal(pickSteamMatch(items, 'Totally Different Game'), null);
  const master = parseHlsMaster([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2",AUDIO="aac"',
    'video1080.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.640029,mp4a.40.2",AUDIO="aac"',
    'video720.m3u8',
  ].join('\n'), 'https://video.steamstatic.com/store_trailers/9/hls_264_master.m3u8');
  const picked = pickHlsVariant(master);
  assert.equal(picked.height, 720);
  assert.match(picked.uri, /video720\.m3u8$/);
  assert.match(master.audioUri, /audio\.m3u8$/);
  const playlist = parseHlsPlaylist([
    '#EXTM3U', '#EXT-X-MAP:URI="init.m4s"', '#EXTINF:3.0,', 'chunk0.m4s', '#EXTINF:3.0,', 'chunk1.m4s', '#EXT-X-ENDLIST',
  ].join('\n'), picked.uri);
  assert.match(playlist.initUri, /init\.m4s$/);
  assert.equal(playlist.segments.length, 2);
  assert.equal(playlist.duration, 6);
});

test('V25 our version numbering is shown, never the original 2.0.1', async () => {
  const { displayVersion } = await import('../renderer/js/util.js');
  assert.equal(displayVersion('2.25.0'), 'V25');
  assert.equal(displayVersion('v2.26.0'), 'V26');
  assert.equal(displayVersion('2.24.0'), 'V24');
  assert.equal(displayVersion('V25'), 'V25');
  // From internal 2.69.0 the shown name gains the dot (2026-12-31);
  // already-published versions keep the name they shipped with.
  assert.equal(displayVersion('2.68.0'), 'V68');
  assert.equal(displayVersion('2.69.0'), 'V6.9');
  assert.equal(displayVersion('2.70.0'), 'V7.0');
  assert.equal(displayVersion('2.71.0'), 'V7.1');
});

test('V27 update notes are generated from patchnotes, never generic', async () => {
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  const notes = releaseNotes('2.27.0');
  assert.match(notes, /Novidades da V27/);
  assert.match(notes, /Novidades de verdade na atualização/);
  assert.doesNotMatch(notes, /Versão V27 do nosso launcher\./);
  // Every published version since self-update has notes to generate from.
  for (const v of ['2.25.0', '2.26.0', '2.27.0']) assert.ok(releaseNotes(v), v);
  assert.match(notes, /Aplicativo abre como aplicativo/);
});

test('V27 Apps-tab tools open without the game-window error', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../renderer/js/ui/gameactions.js', import.meta.url), 'utf8');
  // Both entry points route apps away from the game launch/continue path.
  assert.match(src, /export async function launchGame[\s\S]*?if \(isAppEntry\(game\)\) return openApp\(game\);/);
  assert.match(src, /export async function continueGame[\s\S]*?if \(isAppEntry\(game\)\) return openApp\(game\);/);
  // The app path itself never raises the game-window toast.
  const openApp = src.slice(src.indexOf('export async function openApp'), src.indexOf('export async function continueGame'));
  assert.doesNotMatch(openApp, /Can't switch to the game window/);
  assert.match(openApp, /Can't open \{name\}/);
});

test('V28 update install is verified and failure is reported, never silent', async () => {
  const { readFile } = await import('node:fs/promises');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  const notes = releaseNotes('2.28.0');
  assert.match(notes, /Novidades da V28/);
  assert.match(notes, /A instalação é conferida/);
  assert.match(notes, /Se falhar, ele diz o motivo/);
  for (const v of ['2.25.0', '2.26.0', '2.27.0', '2.28.0']) assert.ok(releaseNotes(v), v);
  const rust = await readFile(new URL('../src-tauri/src/updater.rs', import.meta.url), 'utf8');
  const legacy = await readFile(new URL('../main/updater.js', import.meta.url), 'utf8');
  for (const src of [rust, legacy]) {
    assert.match(src, /Get-FileHash/);
    assert.match(src, /install-result\.json/);
    assert.match(src, /'locked'/);
    assert.match(src, /installError/);
  }
  const settings = await readFile(new URL('../renderer/js/views/settingsSchema.js', import.meta.url), 'utf8');
  assert.match(settings, /Update \{v\} didn’t install/);
});

test('V29 update swaps by renaming aside, never closing first (AnyFSE/Xbox mode)', async () => {
  const { readFile } = await import('node:fs/promises');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  const notes = releaseNotes('2.29.0');
  assert.match(notes, /Novidades da V29/);
  assert.match(notes, /Atualiza sem sair do modo Xbox/);
  for (const v of ['2.25.0', '2.26.0', '2.27.0', '2.28.0', '2.29.0']) assert.ok(releaseNotes(v), v);
  const rust = await readFile(new URL('../src-tauri/src/updater.rs', import.meta.url), 'utf8');
  const legacy = await readFile(new URL('../main/updater.js', import.meta.url), 'utf8');
  for (const src of [rust, legacy]) {
    // Old files renamed aside while the old launcher still runs; the new
    // exe is in place before the old one is closed gracefully.
    assert.match(src, /\.old-\$stamp/);
    assert.match(src, /Move-Item/);
    assert.match(src, /CloseMainWindow/);
    assert.doesNotMatch(src, /Stop-Targets/);
    // User folders stay excluded from backup and swap alike.
    assert.match(src, /ps5assets.*artwork.*avatars.*soundpacks.*captures/);
  }
  const settings = await readFile(new URL('../renderer/js/views/settingsSchema.js', import.meta.url), 'utf8');
  assert.match(settings, /without leaving Xbox mode/);
});

test('V30 press-PS screen answers to the PS/Guide button only', async () => {
  const { readFile } = await import('node:fs/promises');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  const notes = releaseNotes('2.30.0');
  assert.match(notes, /Novidades da V30/);
  assert.match(notes, /Só o botão PS/);
  assert.match(notes, /Reiniciar o launcher/);
  for (const v of ['2.25.0', '2.26.0', '2.27.0', '2.28.0', '2.29.0', '2.30.0']) assert.ok(releaseNotes(v), v);
  const boot = await readFile(new URL('../renderer/js/views/boot.js', import.meta.url), 'utf8');
  // Guide advances; controller confirm does not; keyboard Enter stays as
  // the no-controller way through.
  assert.match(boot, /action === 'guide' \|\| \(action === 'confirm' && info && info\.source === 'keyboard'\)/);
  assert.doesNotMatch(boot, /action === 'guide' \|\| action === 'confirm'/);
  assert.ok((boot.match(/if \(pressAccepted\(action, info\)\) resolve\(\);/g) || []).length >= 3);
});

test('V30 power menu can restart the launcher itself', async () => {
  const { readFile } = await import('node:fs/promises');
  const power = await readFile(new URL('../renderer/js/power.js', import.meta.url), 'utf8');
  assert.match(power, /id: 'restart-launcher'/);
  assert.match(power, /label: 'Restart Launcher'/);
  assert.match(power, /windowAction\('restart'\)/);
  const ipc = await readFile(new URL('../src-tauri/src/ipc.rs', import.meta.url), 'utf8');
  assert.match(ipc, /"restart" => restart_launcher\(&app\)/);
  assert.match(ipc, /Wait-Process -Id/);
  assert.match(ipc, /current_exe/);
  const legacy = await readFile(new URL('../main/main.js', import.meta.url), 'utf8');
  assert.match(legacy, /app\.relaunch\(\{ args: \[.*--restart-focus/); assert.match(legacy, /app\.exit\(0\)/);
});

test('V31 not-installed games get the settings that make sense before downloading', async () => {
  const { readFile } = await import('node:fs/promises');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  const notes = releaseNotes('2.31.0');
  assert.match(notes, /Novidades da V31/);
  assert.match(notes, /Configurar antes de baixar/);
  for (const v of ['2.25.0', '2.26.0', '2.27.0', '2.28.0', '2.29.0', '2.30.0', '2.31.0']) assert.ok(releaseNotes(v), v);
  const actions = await readFile(new URL('../renderer/js/ui/gameactions.js', import.meta.url), 'utf8');
  const notInstalled = actions.slice(actions.indexOf('async function notInstalledOptions'), actions.indexOf('async function manageGame'));
  // Theme music, pause in menus and the controller choice can be set
  // before downloading and are saved on the library entry.
  assert.match(notInstalled, /themeMusicItem\(game, anchor\)/);
  assert.match(notInstalled, /pauseInMenusItem\(game, anchor\)/);
  assert.match(notInstalled, /controllerItem\(game, anchor\)/);
  // How the game starts is no use before it is on the PC: no Launch
  // Method (and no closing/deleting) for a game that is not installed.
  assert.doesNotMatch(notInstalled, /launchMethodItem\(/);
  assert.doesNotMatch(notInstalled, /Close Game/);
  const installed = actions.slice(actions.indexOf('async function gameOptionsMenu'), actions.indexOf('async function notInstalledOptions'));
  assert.match(installed, /launchMethodItem\(game, anchor\)/);
  assert.match(installed, /themeMusicItem\(game, anchor\)/);
  assert.match(installed, /pauseInMenusItem\(game, anchor\)/);
});

test('V31 SteamGridDB background search finds the main game and Steam art is an option', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  const sgdb = createRequire(import.meta.url)('../main/sgdb.js');
  // "gta 5" expands to the real title, roman numeral included.
  assert.ok(sgdb.searchTerms('gta 5').includes('grand theft auto v'));
  const ranked = sgdb.rankResults([
    { id: 1, name: 'GTA: Underground' },
    { id: 2, name: 'GTA IV: San Andreas (Mod)' },
    { id: 3, name: 'Grand Theft Auto V', verified: true },
  ], 'gta 5');
  assert.equal(ranked[0].name, 'Grand Theft Auto V');
  assert.equal(ranked.at(-1).name, 'GTA IV: San Andreas (Mod)');
  // The Rust backend mirrors the expansion and ranking.
  const rust = await readFile(new URL('../src-tauri/src/sgdb.rs', import.meta.url), 'utf8');
  assert.match(rust, /fn search_terms/);
  assert.match(rust, /grand theft auto/);
  assert.match(rust, /take\(30\)/);
  // Official Steam art sits beside SteamGridDB in the background menu,
  // and only the chosen picture downloads (host builds the URLs).
  const bg = await readFile(new URL('../renderer/js/ui/themebackground.js', import.meta.url), 'utf8');
  assert.match(bg, /Official Steam Art…/);
  assert.match(bg, /backgroundFromSteam/);
  const ipc = await readFile(new URL('../src-tauri/src/ipc.rs', import.meta.url), 'utf8');
  assert.match(ipc, /"background:fromSteam"/);
  assert.match(ipc, /library_hero_2x\.jpg/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.31.0'), /Achar um fundo que presta/);
});

test('V31 PS5 Effect is a manual effect over any theme or background', async () => {
  const { readFile } = await import('node:fs/promises');
  const schema = await readFile(new URL('../renderer/js/views/settingsSchema.js', import.meta.url), 'utf8');
  assert.match(schema, /\{ value: 'ps5fx', label: 'PS5 Effect' \}/);
  const fx = await readFile(new URL('../renderer/js/ui/themefx.js', import.meta.url), 'utf8');
  // The console's own particles (login preset, no light of their own, so
  // the theme/background underneath stays), paused asleep like the rest.
  assert.match(fx, /new Ps5Particles\(el, 'bottom'\)/);
  assert.match(fx, /next === 'ps5fx'/);
  assert.match(fx, /syncPs5Fx\(false\)/);
  // Effect Colour tints it; Automatic keeps the golden/blue original.
  assert.match(fx, /setTint\(shades/);
  const particles = await readFile(new URL('../renderer/js/ui/ps5particles.js', import.meta.url), 'utf8');
  assert.match(particles, /uniform vec4 uTint/);
  assert.match(particles, /tint\.a > 0\.0/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.31.0'), /O Efeito PS5, em qualquer lugar/);
});

test('V31 Performance Mode frees the processor and puts everything back', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  const { performancePart, performanceProtectedStores } = await import('../renderer/js/ui/gameactions.js');
  // Off by default; parts default on once the mode is on.
  assert.equal(performancePart({}, 'performanceCloseStores'), false);
  assert.equal(performancePart({ performanceMode: true }, 'performanceCloseStores'), true);
  assert.equal(performancePart({ performanceMode: true, performanceCloseStores: false }, 'performanceCloseStores'), false);
  const items = [
    { source: 'steam', status: 'downloading' },
    { source: 'epic', status: 'downloading' },
  ];
  // Epic cannot be paused from outside: it stays protected either way.
  // Steam is only unprotected once its downloads really paused.
  assert.deepEqual(performanceProtectedStores(items, null).sort(), ['epic', 'steam']);
  assert.deepEqual(performanceProtectedStores(items, { pausedSteamDownloads: true }), ['epic']);
  // Settings and defaults, both backends.
  const schema = await readFile(new URL('../renderer/js/views/settingsSchema.js', import.meta.url), 'utf8');
  assert.match(schema, /onOff\('performanceMode', 'Performance Mode'/);
  assert.match(schema, /performanceCloseStores/);
  assert.match(schema, /performancePauseDownloads/);
  assert.match(schema, /performanceHighPriority/);
  assert.match(schema, /performancePowerPlan/);
  const defaults = JSON.parse(await readFile(new URL('../src-tauri/src/default_settings.json', import.meta.url), 'utf8'));
  assert.equal(defaults.performanceMode, false);
  assert.equal(defaults.performancePreviousPowerPlan, null);
  const legacyMain = await readFile(new URL('../main/main.js', import.meta.url), 'utf8');
  assert.match(legacyMain, /performanceMode: false/);
  assert.match(legacyMain, /'performance:prepare'/);
  assert.match(legacyMain, /'stores:closeUnused'/);
  // Power plan GUID parsing works in any Windows language.
  const perf = createRequire(import.meta.url)('../main/performance.js');
  assert.equal(perf.parseActiveScheme('GUID do Esquema de Energia: 8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C  (Alto desempenho)'), perf.HIGH_PERFORMANCE);
  assert.equal(perf.parseActiveScheme('no guid'), null);
  assert.ok(perf.validGuid(perf.HIGH_PERFORMANCE));
  assert.equal(perf.validGuid('not-a-guid'), false);
  // Rust mirror: prepare, priority, power restore, anti-cheat left alone.
  const rust = await readFile(new URL('../src-tauri/src/performance.rs', import.meta.url), 'utf8');
  assert.match(rust, /8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c/);
  assert.match(rust, /has_anti_cheat/);
  assert.match(rust, /performancePreviousPowerPlan/);
  assert.match(rust, /pause_active/);
  const ipc = await readFile(new URL('../src-tauri/src/ipc.rs', import.meta.url), 'utf8');
  assert.match(ipc, /"performance:prepare"/);
  // The helper knows high priority and restores the original afterwards.
  const helper = await readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');
  assert.match(helper, /HIGH_PRIORITY = 0x80/);
  assert.match(helper, /"high"/);
  // Steam batch pause exists on both backends; Epic is never promised.
  const steamRust = await readFile(new URL('../src-tauri/src/steamdownloads.rs', import.meta.url), 'utf8');
  assert.match(steamRust, /pub async fn pause_active/);
  const steamLegacy = await readFile(new URL('../main/steamdownloads.js', import.meta.url), 'utf8');
  assert.match(steamLegacy, /pauseActive\(excludeAppid\)/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.31.0'), /Modo desempenho, se tu quiser/);
});

test('V32 PS5 Effect on Automatic follows the selected game colours', async () => {
  const { readFile } = await import('node:fs/promises');
  const fx = await readFile(new URL('../renderer/js/ui/themefx.js', import.meta.url), 'utf8');
  // ps5fx is a console effect: effectTheme follows the selected game.
  assert.match(fx, /'sonar', 'ps5fx'\]/);
  // Automatic tints in the game/theme palette; a hand-picked colour wins;
  // no palette at all keeps the console's golden/blue (null tint).
  assert.match(fx, /syncPs5Fx\(true, t && t\.effectColors\)/);
  assert.match(fx, /EFFECT_COLORS\[state\.settings\?\.themeEffectColor\] \|\| autoColors/);
  const particles = await readFile(new URL('../renderer/js/ui/ps5particles.js', import.meta.url), 'utf8');
  assert.match(particles, /uniform vec4 uTint\[4\]/);
  assert.match(particles, /uTint\[vId % 4\]/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.32.0'), /O Efeito PS5 segue o jogo/);
});

test('V33 game news translated, quick menu never open frozen', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  // News: ISteamNews has no language parameter, so both backends translate
  // title+summary and drop what cannot be translated.
  const steam = createRequire(import.meta.url)('../main/steamstore.js');
  assert.equal(steam.NEWS_TARGETS.brazilian, 'pt');
  assert.equal(steam.NEWS_TARGETS.english, undefined);
  assert.ok(steam.looksLocalised('Nova atualização do jogo já está disponível', 'pt'));
  assert.ok(!steam.looksLocalised('New update is now live for the game', 'pt'));
  const steamJs = await readFile(new URL('../main/steamstore.js', import.meta.url), 'utf8');
  assert.match(steamJs, /translate\.googleapis\.com\/translate_a\/single\?client=gtx&sl=auto&tl=/);
  assert.match(steamJs, /joined\.split\('@@@ITEM@@@'\)/);
  const steamRs = await readFile(new URL('../src-tauri/src/steamstore.rs', import.meta.url), 'utf8');
  assert.match(steamRs, /"brazilian" => Some\("pt"\)/);
  assert.match(steamRs, /translate_news\(&joined_text, target\)/);
  // Pad forwarding: sequenced, applied at once in the helper (never queued
  // behind suspend/focus), a late "off" cannot kill an open menu's pad.
  const helper = await readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');
  assert.match(helper, /case "padForward": return Pad\.SetForward\(Bool\(req, "value"\), Long\(req, "seq"\)\);/);
  assert.doesNotMatch(helper, /"padForward", "captureButton"/);
  assert.match(helper, /if \(seq != 0 && seq < forwardSeq\) return Forward;/);
  const systemRs = await readFile(new URL('../src-tauri/src/system.rs', import.meta.url), 'utf8');
  assert.match(systemRs, /"padForward", json!\(\{ "value": value, "seq": seq \}\)/);
  const systemJs = await readFile(new URL('../main/system.js', import.meta.url), 'utf8');
  assert.match(systemJs, /seq: this\.forwardSeq/);
  // Watchdog: page acks overlay:open; host wakes once, then closes instead
  // of leaving a frozen menu up. Refreeze on close is untouched.
  const page = await readFile(new URL('../renderer/js/overlay.js', import.meta.url), 'utf8');
  assert.match(page, /api\.overlayOpened\(\)/);
  const overlayRs = await readFile(new URL('../src-tauri/src/overlay.rs', import.meta.url), 'utf8');
  assert.match(overlayRs, /pageAsleep/);
  assert.match(overlayRs, /hide_now_reason\(&app, .*?"page-dead"\)\.await;/);
  assert.match(overlayRs, /games::refreeze_after_menu\(app\);/);
  const overlayJs = await readFile(new URL('../main/overlay.js', import.meta.url), 'utf8');
  assert.match(overlayJs, /this\.opened/);
  assert.match(overlayJs, /watchdog\(0\)/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.33.0'), /Notícias dos jogos no teu idioma/);
  assert.match(releaseNotes('2.33.0'), /O menu rápido responde de novo/);
});

test('V34: quick menu cannot trap the pad invisible', async () => {
  const { readFile } = await import('node:fs/promises');
  const overlayRs = await readFile(new URL('../src-tauri/src/overlay.rs', import.meta.url), 'utf8');
  // Window shown and page awake before the open event is sent.
  const shown = overlayRs.indexOf('winapi::show_topmost_at(hwnd, rect);');
  const sent = overlayRs.indexOf('send_to(app, LABEL, "overlay:open", info);');
  assert.ok(shown > 0 && sent > shown);
  assert.match(overlayRs, /pub fn stuck/);
  assert.match(overlayRs, /let restore_focus = restore_focus && !over_launcher && !foreign_front && !to_launcher;/);
  const controllerRs = await readFile(new URL('../src-tauri/src/controller.rs', import.meta.url), 'utf8');
  assert.match(controllerRs, /overlay::stuck\(app\)/);
  assert.match(controllerRs, /on_guide_fresh/);
  const overlayJs = await readFile(new URL('../main/overlay.js', import.meta.url), 'utf8');
  assert.match(overlayJs, /stuck\(\)/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.34.0'), /O menu rápido abre de novo, em qualquer lugar/);
});

test('V35: tap for our menu, hold for Xbox, pad reaches the menu', async () => {
  const { readFile } = await import('node:fs/promises');
  const helper = await readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');
  // Guide fires on release of a short tap only; holding is Xbox's, and the
  // same tap from the real pad + DS4Windows' virtual pad reports once.
  assert.match(helper, /GuideTapMs = 400/);
  assert.match(helper, /now - since <= GuideTapMs && now - lastGuideEmit > 700/);
  assert.doesNotMatch(helper, /if \(bit == GUIDE\) Emit\("guide"/);
  // padForward lands at once on the reader thread, never queued on the pool.
  assert.match(helper, /cmd == "padForward"\)\s*\{\s*\/\/ Applied on the reader thread/);
  const overlayRs = await readFile(new URL('../src-tauri/src/overlay.rs', import.meta.url), 'utf8');
  // Forwarding on before the open event, re-asserted while the menu is up,
  // and switching to the launcher closes quietly without returning to game.
  const fwd = overlayRs.indexOf('set_pad_forward(true)');
  const sent = overlayRs.indexOf('send_to(app, LABEL, "overlay:open", info);');
  assert.ok(fwd > 0 && sent > fwd);
  assert.match(overlayRs, /over_launcher\.store\(true/);
  assert.match(overlayRs, /for attempt in 0\.\.3/);
  const overlayJs = await readFile(new URL('../main/overlay.js', import.meta.url), 'utf8');
  assert.match(overlayJs, /overLauncher/);
  assert.match(overlayJs, /attempt < 2/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.35.0'), /Toque pro nosso menu, segurar pro Xbox/);
});

test('V36: controller reaches the quick menu by two roads, launcher refocuses', async () => {
  const { readFile } = await import('node:fs/promises');
  const helper = await readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');
  // Buttons are always reported, like the guide button: navigation no
  // longer depends on the Forward flag flipping in time (the menu showed,
  // keyboard moved, controller never did). Only the stick stays gated.
  assert.doesNotMatch(helper, /if \(forward\)\s*\{[^}]*Emit\(outbox, "pad"/);
  assert.match(helper, /Emit\(outbox, "pad", Names\[i\], false\);/);
  assert.match(helper, /public static void Stick\(string src, double x, double y\)\s*\{\s*if \(!Forward\) return;/);
  // Events are written to stdout after Gate is released, so one slow pipe
  // cannot freeze every controller thread behind the lock.
  assert.match(helper, /Flush\(outbox\);/);
  assert.doesNotMatch(helper, /static void Emit\(string evt/);
  // The menu page reads the controller itself while focused (unless the
  // passthrough is really enabled — the setting alone never decides, see
  // the Block Controller test below), and the same press by both roads
  // moves it once.
  const page = await readFile(new URL('../renderer/js/overlay.js', import.meta.url), 'utf8');
  assert.match(page, /overlayPadRoad\(!!state\.settings\.controllerPassthrough, state\.passthrough\)/);
  assert.match(page, /if \(road === 'gamepad'\) useGamepadApi\(\);/);
  assert.doesNotMatch(page, /if \(!state\.settings\.controllerPassthrough\) useGamepadApi\(\);/);
  assert.match(page, /meta\.source === 'gamepad'\) return;/);
  const input = await readFile(new URL('../renderer/js/input.js', import.meta.url), 'utf8');
  assert.match(input, /samePressTwice\(action, source, 300\)/);
  assert.match(input, /fire\(action, 'helper'\)/);
  // Coming back to the launcher with a game open: focus reconciled every
  // foreground change, page input focus restored, awake re-sent.
  const gamesRs = await readFile(new URL('../src-tauri/src/games.rs', import.meta.url), 'utf8');
  assert.match(gamesRs, /crate::webview2::focus_page\(&w\);/);
  assert.match(gamesRs, /send_to\(app, "main", "app:sleep", false\);/);
  const overlayRs = await readFile(new URL('../src-tauri/src/overlay.rs', import.meta.url), 'utf8');
  assert.match(overlayRs, /send_to\(app, LABEL, "app:sleep", false\);/);
  const mainJs = await readFile(new URL('../main/main.js', import.meta.url), 'utf8');
  assert.match(mainJs, /win\.webContents\.focus\(\);/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.36.0'), /O controle mexe no menu rápido de novo/);
});

test('V37: back to game, cards pass by themselves, real CPU clock', async () => {
  const { readFile } = await import('node:fs/promises');
  // Back to Game leads the running game's panel; over the game it only
  // closes the menu, from Home it closes then brings the game forward.
  const qm = await readFile(new URL('../renderer/js/views/quickmenu.js', import.meta.url), 'utf8');
  const back = qm.indexOf("label: 'Back to Game'");
  const details = qm.indexOf("label: 'Game Details'");
  const close = qm.indexOf("label: 'Close Game', danger: true, run: () => this.closeGame(g)");
  assert.ok(back > 0 && back < details && details < close);
  assert.match(qm, /backToGame\(g\) \{\s+if \(!g \|\| isAppEntry\(g\)\) return;\s+this\.close\(\);\s+if \(!this\.overlay\) continueGame\(g\);/);
  // The three carousel cards advance on staggered clocks, only while
  // Explore is in front with no game running; manual L1/R1 holds a card.
  const { autoCardsAllowed, AUTO_CARD_MS, AUTO_CARD_HOLD_MS } = await import('../renderer/js/ui/explore.js');
  const base = { setting: true, reduceMotion: false, asleep: false, hidden: false, running: false, customizing: false, overlay: false };
  assert.equal(autoCardsAllowed(base), true);
  for (const k of ['reduceMotion', 'asleep', 'hidden', 'running', 'customizing', 'overlay']) {
    assert.equal(autoCardsAllowed({ ...base, [k]: true }), false, k);
  }
  assert.equal(autoCardsAllowed({ ...base, setting: false }), false);
  assert.deepEqual(Object.keys(AUTO_CARD_MS), ['news', 'gamenews', 'activity']);
  assert.ok(AUTO_CARD_HOLD_MS > AUTO_CARD_MS.activity);
  const explore = await readFile(new URL('../renderer/js/ui/explore.js', import.meta.url), 'utf8');
  assert.match(explore, /switchNews\(1, \{ auto: true \}\)/);
  assert.match(explore, /this\.holdAuto\('news'\)/);
  assert.match(explore, /data-pc-sub="cpufreq"/);
  // The real clock comes from Windows' processor-performance counter,
  // in the live tick as well as the full read; never invented.
  const pcinfo = await readFile(new URL('../src-tauri/src/pcinfo.rs', import.meta.url), 'utf8');
  assert.match(pcinfo, /% Processor Performance/);
  assert.equal((pcinfo.match(/"cpuMhzNow": cpu_mhz_now\(s\.cpu_mhz\)/g) || []).length, 2);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.37.0'), /Voltar ao jogo no menu rápido/);
  assert.match(releaseNotes('2.37.0'), /Os cartões passam sozinhos/);
});

test('V37: holding PS is Xbox alone, on every road', async () => {
  const { isGuideTap, GUIDE_TAP_MS } = await import('../renderer/js/input.js');
  assert.equal(GUIDE_TAP_MS, 400);
  assert.equal(isGuideTap(1000, 1000 + GUIDE_TAP_MS), true);
  assert.equal(isGuideTap(1000, 1000 + GUIDE_TAP_MS + 1), false);
  assert.equal(isGuideTap(undefined, 1000), false);
  const { readFile } = await import('node:fs/promises');
  const input = await readFile(new URL('../renderer/js/input.js', import.meta.url), 'utf8');
  // The browser road records the press and only fires on a tap release;
  // it never fires Guide on the press itself.
  assert.match(input, /if \(a === 'guide'\) guideSince\.set\(pad\.index, now\);/);
  assert.match(input, /if \(isGuideTap\(since, now\)\) fire\('guide', 'gamepad'\);/);
  assert.match(input, /else fire\(a, 'gamepad'\);/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.37.0'), /Segurar o PS é só do Xbox/);
});

test('V38: temperatures replace the system line in This PC', async () => {
  const { readFile } = await import('node:fs/promises');
  const explore = await readFile(new URL('../renderer/js/ui/explore.js', import.meta.url), 'utf8');
  // The Windows-version row is gone; a temperatures row stands there,
  // updated in place by the live tick.
  assert.doesNotMatch(explore, /pc\.osName/);
  assert.match(explore, /label: t\('Temperatures'\)/);
  assert.match(explore, /data-pc-sub="temps"/);
  assert.match(explore, /pcTempsText\(pc\)/);
  // Only really-read numbers: CPU first, from MSI Afterburner's
  // shared memory (read-only, stale mappings rejected), GPU from
  // AMD's driver library, board from the thermal-zone counter, all
  // in the live tick and the full read; with Afterburner closed the
  // card says to open it instead of inventing a CPU number.
  const pcinfo = await readFile(new URL('../src-tauri/src/pcinfo.rs', import.meta.url), 'utf8');
  assert.match(pcinfo, /MAHMSharedMemory/);
  assert.match(pcinfo, /OpenFileMappingW/);
  assert.match(pcinfo, /cpu temperature/);
  assert.match(pcinfo, /atiadlxx\.dll/);
  assert.match(pcinfo, /ADL2_Overdrive5_Temperature_Get/);
  assert.match(pcinfo, /Thermal Zone Information/);
  assert.equal((pcinfo.match(/"cpuTempC": cpu_temp_c,/g) || []).length, 2);
  assert.equal((pcinfo.match(/"gpuTempC": gpu_temp_c\(\)/g) || []).length, 2);
  assert.equal((pcinfo.match(/"boardTempC": board_temp_c\(\)/g) || []).length, 2);
  assert.match(explore, /CPU \{c\} °C/);
  assert.match(explore, /CPU: open MSI Afterburner/);
  assert.doesNotMatch(explore, /Windows does not report it/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.38.0'), /Temperaturas no Este computador/);
});

test('V39: the avatar shows only when on, awake, visible and on Home/welcome', async () => {
  const { isManifest, avatarShouldShow, SONA_CREDIT, SONA_SECTIONS } = await import('../renderer/js/ui/sona.js');
  const good = Buffer.alloc(1000, 7).toString('base64');
  assert.equal(isManifest(good), true);
  assert.equal(isManifest(Buffer.alloc(999).toString('base64')), false);
  assert.equal(isManifest('not a manifest'), false);
  assert.equal(isManifest(null), false);
  const base = { enabled: true, asleep: false, hidden: false, home: true, welcome: false };
  assert.equal(avatarShouldShow(base), true);
  assert.equal(avatarShouldShow({ ...base, enabled: false }), false);
  assert.equal(avatarShouldShow({ ...base, asleep: true }), false);
  assert.equal(avatarShouldShow({ ...base, hidden: true }), false);
  assert.equal(avatarShouldShow({ ...base, home: false }), false);
  assert.equal(avatarShouldShow({ ...base, home: false, welcome: true }), true);
  // Avatar on Start-Up off: no flash on the welcome screen, Home unaffected.
  assert.equal(avatarShouldShow({ ...base, home: false, welcome: true, onBoot: false }), false);
  assert.equal(avatarShouldShow({ ...base, onBoot: false }), true);
  // Where he appears: main/Steam/Epic by default, every tab if chosen.
  assert.equal(avatarShouldShow({ ...base, context: 'store' }), true);
  assert.equal(avatarShouldShow({ ...base, context: 'epicstore' }), true);
  assert.equal(avatarShouldShow({ ...base, context: 'game' }), false);
  assert.equal(avatarShouldShow({ ...base, context: 'game', where: 'all' }), true);
  assert.equal(SONA_CREDIT, 'Powered by 360sona');
  for (const id of ['hair', 'shirt', 'trousers', 'shoes', 'headwear', 'glasses', 'gloves', 'carryable']) {
    assert.ok(SONA_SECTIONS.some((s) => s.id === id), id);
  }
  const { pickClips } = await import('../renderer/js/ui/sonaoffline.js');
  assert.deepEqual(pickClips(['Hello there!', 'Just... standing around']), {
    idle: 'Just... standing around',
    wave: 'Hello there!',
    fun: [],
    celebrate: null,
  });
  const all = pickClips(['Hello there!', 'Applause', 'Hooray!', 'Just... standing around', 'Boing!']);
  assert.deepEqual(all.fun, ['Applause', 'Hooray!', 'Boing!']);
  assert.equal(all.celebrate, 'Hooray!');
});

test('V42: the avatar main animation matches the game in focus', async () => {
  const { gameThemeFor } = await import('../renderer/js/ui/sonaclips.js');
  // FC is football, with the ball prop online and kick offline.
  assert.equal(gameThemeFor('EA SPORTS FC 26').id, 'football');
  assert.equal(gameThemeFor('EA SPORTS FC 26').clip, 'kick');
  assert.equal(gameThemeFor('EA SPORTS FC 26').prop.name, 'Spain Soccer Ball');
  assert.equal(gameThemeFor('Forza Horizon 5').clip, 'drive');
  assert.equal(gameThemeFor('STAR WARS Jedi: Survivor').prop.name, 'Luke Skywalker Blue Lightsaber');
  assert.equal(gameThemeFor('Mortal Kombat 1').clip, 'punch');
  assert.equal(gameThemeFor('Resident Evil 4').clip, 'shocked');
  assert.equal(gameThemeFor('Some Quiet Indie'), null);
  assert.equal(gameThemeFor(''), null);
  assert.equal(gameThemeFor(null), null);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.42.0'), /Animações sozinhas, combinando com o jogo/);
  assert.match(releaseNotes('2.42.0'), /Bordas grandes, nada corta/);
  assert.match(releaseNotes('2.42.0'), /Editor abre direto na prévia/);
  assert.match(releaseNotes('2.42.0'), /O jogo congela atrás do menu rápido/);
  // Freeze on the quick menu: on by default, in Settings › Games, and
  // the backend road skips the network check only for the menu.
  const { readFile } = await import('node:fs/promises');
  const defaults = JSON.parse(await readFile(new URL('../src-tauri/src/default_settings.json', import.meta.url), 'utf8'));
  assert.equal(defaults.freezeGameOnQuickMenu, true);
  const gamesRs = await readFile(new URL('../src-tauri/src/games.rs', import.meta.url), 'utf8');
  assert.match(gamesRs, /freezeGameOnQuickMenu/);
  assert.match(gamesRs, /freeze_menu = menu_open/);
  const schema = await readFile(new URL('../renderer/js/views/settingsSchema.js', import.meta.url), 'utf8');
  assert.match(schema, /freezeGameOnQuickMenu', 'Freeze the Game When the Quick Menu Opens'/);
});

test('V43: varied animations, stable size, news batches, big shop icons', async () => {
  const clips = await import('../renderer/js/ui/sonaclips.js');
  const { gameThemeFor, makeBag, resolveClip, IDLE_STOCK, EXPLORE_STOCK, STORE_STOCK } = clips;
  // Shuffle bag: everything plays before anything repeats, and never
  // the same clip twice in a row, across reshuffles too.
  const bag = makeBag(['a', 'b', 'c', 'd', 'e']);
  const seq = Array.from({ length: 200 }, () => bag.next());
  for (let i = 1; i < seq.length; i++) assert.notEqual(seq[i], seq[i - 1]);
  assert.deepEqual([...new Set(seq.slice(0, 5))].sort(), ['a', 'b', 'c', 'd', 'e']);
  // Quiet-screen pools resolve to many distinct editor clips.
  const editor25 = ['Hello there!', 'Applause', 'Hooray!', 'Yes!', 'Awww yeah!', 'Check me out!', 'Hahaha!', 'Grrrrrrrr!', '*Tear*', '*Yawn*', 'Whuh?', 'Shocked', 'Zzzzzzzzzz', 'Look around', 'Stretch', 'Bling check', '...', 'Just... standing around', "What's that down there?", 'Ahhh...', 'Boing!', 'Zing!', 'BAM!', 'Enter stage left', 'Exit stage right'];
  for (const pool of [IDLE_STOCK, EXPLORE_STOCK, STORE_STOCK]) {
    const distinct = new Set(pool.map((n) => resolveClip(n, editor25, 1)).filter(Boolean));
    assert.ok(distinct.size >= 8, `pool too small: ${distinct.size}`);
  }
  // Every theme has a varied bag and resolves offline with only the
  // editor clips — no theme is ever silent or a single repeat.
  for (const name of ['EA SPORTS FC 26', 'Forza Horizon 5', 'Resident Evil 4', 'Minecraft', 'God of War', 'Call of Duty', 'STAR WARS Jedi: Survivor', 'Mortal Kombat 1']) {
    const theme = gameThemeFor(name);
    assert.ok(theme.clips.length >= 4, name);
    for (const c of theme.clips) assert.ok(resolveClip(c, editor25, 1), `${name}:${c}`);
  }
  assert.equal(gameThemeFor('Minecraft').id, 'platformer');
  assert.equal(gameThemeFor('God of War').id, 'adventure');
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // Size never changes: no jump zoom, prop stage scaled to match.
  const offline = await read('renderer/js/ui/sonaoffline.js');
  assert.doesNotMatch(offline, /JUMPY_CLIPS|zoomTarget = Math\.max/);
  const host = await read('renderer/js/ui/sonahost.js');
  assert.match(host, /transform:scale\(0\.62\)/);
  assert.doesNotMatch(host, /propPerformance\(true\)/);
  // News: sequential batches + real refresh, both backends.
  const steamRs = await read('src-tauri/src/steamstore.rs');
  assert.match(steamRs, /items\.chunks\(4\)/);
  assert.match(steamRs, /refresh_lang\(l\)/);
  const steamJs = await read('main/steamstore.js');
  assert.match(steamJs, /i \+= 4/);
  assert.match(steamJs, /l = refreshLang\(l\);\r?\n  const top = await query/);
  const explore = await read('renderer/js/ui/explore.js');
  assert.match(explore, /force \? `\$\{lang\}!refresh` : lang/);
  // Editor: live figure shows the clothes at once; icons are big.
  const editor = await read('renderer/js/ui/sonaeditor.js');
  assert.match(editor, /showLiveForNewLook/); // V45: dressing exports nothing (the freeze)
  const css = await read('renderer/css/avatar.css');
  assert.match(css, /\.sona-ed-item img \{ width: 6\.4rem; height: 6\.4rem;/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.43.0'), /Mais animações, sem repetir/);
  assert.match(releaseNotes('2.43.0'), /Mesmo tamanho, sempre/);
  assert.match(releaseNotes('2.43.0'), /Roupa aparece na hora, maior na loja/);
  assert.match(releaseNotes('2.43.0'), /Notícias dos jogos carregam de novo/);
});

test('V39: running apps stand in the quick menu, outside the saved order', async () => {
  const { runningAppEntries } = await import('../renderer/js/views/quickmenu.js');
  const games = [{ id: 'ds4', name: 'DS4Windows' }, { id: 'msi', name: 'MSI Afterburner' }, { id: 'g', name: 'Game' }];
  const entries = runningAppEntries(games, new Set(['msi', 'ds4']), { ds4: 10, msi: 5 });
  assert.deepEqual(entries.map((g) => g.id), ['msi', 'ds4']);
  const { applyQuickOrder, quickOrderIds } = await import('../renderer/js/ui/quickorder.js');
  const items = [{ id: 'home' }, { id: 'game' }, { id: 'app:ds4' }, { id: 'library' }, { id: 'power' }];
  assert.deepEqual(applyQuickOrder(items, ['library']).map((i) => i.id), ['home', 'game', 'app:ds4', 'library', 'power']);
  assert.deepEqual(quickOrderIds(items), ['library']);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.39.0'), /Teu avatar, em pé na tela inicial/);
  assert.match(releaseNotes('2.39.0'), /Apps no menu rápido/);
  assert.match(releaseNotes('2.39.0'), /Gira e brinca com ele/);
  assert.match(releaseNotes('2.39.0'), /Nomes do guarda-roupa em português/);
});

test('V40: running apps sit in one tray, anchored outside Customize', async () => {
  const { applyQuickOrder, quickOrderIds, moveQuickItem, isAnchored } = await import('../renderer/js/ui/quickorder.js');
  const items = ['home', 'game', 'apptray', 'library', 'notifications', 'power'].map((id) => ({ id }));
  // The tray stands after the game whatever the saved order says (even a
  // stale order naming it or a V39 per-app icon), and is never saved.
  assert.deepEqual(
    applyQuickOrder(items, ['notifications', 'apptray', 'app:ds4', 'library']).map((i) => i.id),
    ['home', 'game', 'apptray', 'notifications', 'library', 'power']
  );
  assert.deepEqual(quickOrderIds(items), ['library', 'notifications']);
  assert.equal(isAnchored('apptray'), true);
  assert.equal(moveQuickItem(items, 2, -1), null);
  assert.equal(moveQuickItem(items, 2, 1), null);
  assert.equal(moveQuickItem(items, 3, -1), null);
  // No apps running: no tray item at all, the bar is as it was.
  const noApps = items.filter((i) => i.id !== 'apptray');
  assert.deepEqual(applyQuickOrder(noApps, []).map((i) => i.id), ['home', 'game', 'library', 'notifications', 'power']);
  // The bar gets the single tray, not one icon per app; picking an app in
  // it still goes through openApp (never a close/pause path).
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../renderer/js/views/quickmenu.js', import.meta.url), 'utf8');
  assert.match(src, /id: 'apptray', icon: 'chevronUp', label: 'Running Apps'/);
  assert.doesNotMatch(src, /id: `app:/);
  assert.match(src, /appTrayPanel\(\) \{[\s\S]*?openApp\(a\)/);
});

test('V40: Close Stores names only the stores that were really open', async () => {
  const { openStoreLabels, storeListText } = await import('../renderer/js/views/quickmenu.js');
  // Canonical order, duplicates and unknown names dropped.
  assert.deepEqual(openStoreLabels(['ea', 'steam', 'ea', 'xbox']), ['Steam', 'EA App']);
  assert.deepEqual(openStoreLabels([]), []);
  assert.deepEqual(openStoreLabels(null), []);
  assert.equal(storeListText(['steam', 'epic', 'ea'], 'en'), 'Steam, Epic Games, and EA App');
  assert.equal(storeListText(['ea', 'steam'], 'pt'), 'Steam e EA App');
  assert.equal(storeListText([], 'pt'), '');
  // The Electron backend reads wasOpen from one tasklist snapshot; a
  // helper alone (EpicWebHelper) still means its store was open.
  const { createRequire } = await import('node:module');
  const { wasOpenFromTasklist } = createRequire(import.meta.url)('../main/stores.js');
  const list = [
    'steam.exe                     1234 Console                    1    100.000 K',
    'EpicWebHelper.exe             2345 Console                    1     50.000 K',
    'explorer.exe                  3456 Console                    1     80.000 K',
  ].join('\n');
  assert.deepEqual(wasOpenFromTasklist(list, ['steam', 'epic', 'ubisoft', 'ea']), ['steam', 'epic']);
  assert.deepEqual(wasOpenFromTasklist(list, ['ubisoft', 'ea']), []);
  assert.deepEqual(wasOpenFromTasklist('', ['steam', 'epic', 'ubisoft', 'ea']), []);
  // A lookalike image name is not the store.
  assert.deepEqual(wasOpenFromTasklist('notsteam.exe  1 Console  1  1 K', ['steam']), []);
  // The Rust backend reports the same wasOpen field.
  const { readFile } = await import('node:fs/promises');
  const rust = await readFile(new URL('../src-tauri/src/stores.rs', import.meta.url), 'utf8');
  assert.match(rust, /"wasOpen": was_open/);
  assert.match(rust, /fn store_was_open/);
});

test('V39: wardrobe item names come out in Portuguese', async () => {
  const { translateAvatarItemName, avatarNameNeedsTranslation, translateAvatarItemNames } = await import('../renderer/js/ui/sonatranslate.js');
  assert.equal(translateAvatarItemName('Pyromancer Goggles'), 'Óculos de proteção Pyromancer');
  assert.equal(translateAvatarItemName('Shutter Shades'), 'Óculos escuros de veneziana');
  assert.equal(translateAvatarItemName('Shades of Infinity'), 'Óculos escuros do infinito');
  assert.equal(translateAvatarItemName('Vinyl Glasses'), 'Óculos de vinil');
  assert.equal(translateAvatarItemName('Male Adventures Sunglasses'), 'Óculos de sol Adventures masculinos');
  assert.equal(translateAvatarItemName('Black leather jacket'), 'Jaqueta preta de couro');
  assert.equal(translateAvatarItemName('Woven straw hat'), 'Chapéu trançado de palha');
  assert.equal(translateAvatarItemName('Quilted parka with fur trim'), 'Parka acolchoada com acabamento de pele');
  assert.equal(translateAvatarItemName("Theresa's Blindfold"), 'Venda nos olhos Theresa');
  assert.equal(translateAvatarItemName('Black leather jacket', 'en'), 'Black leather jacket');
  assert.equal(avatarNameNeedsTranslation('Black leather jacket'), false);
  assert.equal(avatarNameNeedsTranslation('Pyromancer Goggles'), false);
  assert.equal(avatarNameNeedsTranslation('woven straw hat'), false);
  assert.equal(avatarNameNeedsTranslation('flibberty hat'), true);
  // Offline: dictionary names, no rejection.
  const offline = await translateAvatarItemNames(['flibberty hat', 'Black leather jacket'], 'pt', null);
  assert.equal(offline.get('Black leather jacket'), 'Jaqueta preta de couro');
  // Online batch: only the leftover name is sent, answer swapped in.
  let sent = '';
  const fakeFetch = async (url) => {
    sent = decodeURIComponent(url.split('&q=')[1]);
    return { ok: true, json: async () => [[['Chapéu maluco', sent]]] };
  };
  const online = await translateAvatarItemNames(['flibberty hat'], 'pt', fakeFetch);
  assert.equal(sent, 'flibberty hat');
  assert.equal(online.get('flibberty hat'), 'Chapéu maluco');
});

test('V40: editor tabs group every section once, beards only on the male body', async () => {
  const { SONA_TABS, SONA_SECTIONS, sectionsForTab, tabForSection, itemFitsBody, wardrobeGender } = await import('../renderer/js/ui/sona.js');
  assert.deepEqual(SONA_TABS.map((tb) => tb.id), ['clothes', 'face', 'body']);
  const grouped = SONA_TABS.flatMap((tb) => tb.sections);
  assert.deepEqual([...grouped].sort(), SONA_SECTIONS.map((s) => s.id).sort());
  assert.equal(tabForSection('shirt'), 'clothes');
  assert.equal(tabForSection('eyes'), 'face');
  assert.ok(sectionsForTab('face', 1).some((s) => s.id === 'facialHair'));
  assert.ok(!sectionsForTab('face', 2).some((s) => s.id === 'facialHair'));
  assert.equal(wardrobeGender(1), 'male');
  assert.equal(wardrobeGender(2), 'female');
  // Only the chosen body plus unisex; unlabelled items are kept, not guessed away.
  assert.equal(itemFitsBody({ gender: 'female' }, 1), false);
  assert.equal(itemFitsBody({ gender: 'female' }, 2), true);
  assert.equal(itemFitsBody({ gender: 'both' }, 1), true);
  assert.equal(itemFitsBody({ gender: 2 }, 1), false);
  assert.equal(itemFitsBody({}, 2), true);
  assert.equal(itemFitsBody({ gender: null }, 1), true);
});

test('V40: live gestures send play {clip: key}, resolving names via clips()', async () => {
  const { readFile } = await import('node:fs/promises');
  const host = await readFile(new URL('../renderer/js/ui/sonahost.js', import.meta.url), 'utf8');
  const editor = await readFile(new URL('../renderer/js/ui/sonaeditor.js', import.meta.url), 'utf8');
  const sona = await readFile(new URL('../renderer/js/ui/sona.js', import.meta.url), 'utf8');
  // The V39 bug: { key: 'Hello there!' } did nothing on the figure.
  assert.doesNotMatch(host + editor, /call\('play', \{ key:/);
  assert.match(sona, /call\('play', \{ clip \}\)/);
  assert.match(host, /live\.play\('Hello there!'\)/);
  assert.match(editor, /frame\.play\(/);
});

test('V41: spin preview back, no halo light, one editor step per press, head never cuts', async () => {
  const { readFile } = await import('node:fs/promises');
  const editor = await readFile(new URL('../renderer/js/ui/sonaeditor.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../renderer/css/avatar.css', import.meta.url), 'utf8');
  const offline = await readFile(new URL('../renderer/js/ui/sonaoffline.js', import.meta.url), 'utf8');
  assert.doesNotMatch(editor + css, /sona-preview/);
  assert.doesNotMatch(editor, /dy \* 6/);
  assert.match(editor, /meta && meta\.repeat/);
  assert.doesNotMatch(offline, /HemisphereLight|DirectionalLight/);
  assert.match(offline, /AmbientLight\(0xffffff, 0\.85\)/);
  // Unlit baked textures run warm/washed on his side and back: neutral
  // tone mapping and a cool tint keep the colour faithful at any angle.
  assert.match(offline, /NeutralToneMapping/);
  assert.match(offline, /0xdfe7f4/);
  assert.match(offline, /sonaLum/);
  // Back near the V39 spot Edley liked, a touch higher so the name and
  // hint pills clear the hub information below. V42: the drawing box
  // borders are big on every side (64x60rem, same centre and bottom)
  // and the camera fits the whole box, so a big animation — a
  // lightsaber swung wide — never cuts at an invisible edge.
  assert.match(css, /\.sona-host \{[^}]*top: 19rem/);
  assert.match(css, /\.sona-host \{[^}]*width: 64rem/);
  assert.match(css, /\.sona-host \{[^}]*height: 60rem/);
  assert.match(offline, /fitW/);
});

test('V40: direct avatar commands on Home, no mode to enter', async () => {
  const { readFile } = await import('node:fs/promises');
  const host = await readFile(new URL('../renderer/js/ui/sonahost.js', import.meta.url), 'utf8');
  const home = await readFile(new URL('../renderer/js/views/home.js', import.meta.url), 'utf8');
  // LT/RT spin, X waves, Y plays, straight away; everything else falls
  // through so Home navigation is untouched. No interact mode remains.
  assert.doesNotMatch(host, /enterInteract|interacting/);
  assert.match(host, /action === 'l2' \|\| action === 'r2'/);
  assert.match(host, /action === 'x'[\s\S]{0,40}this\.wave\(\)/);
  assert.match(host, /action === 'y'[\s\S]{0,40}this\.playFun\(\)/);
  assert.match(host, /ensureModel\(\)/);
  assert.match(home, /this\.sona\.handleAction\(action\)/);
});

test('V40: file explorer manages files, system folders protected, delete is permanent', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const fb = await read('../renderer/js/ui/filebrowser.js');
  // The protection tiers, run for real from the shipped source.
  const fn = fb.match(/export function classifyPath[\s\S]*?\r?\n\}\r?\n/)[0].replace('export ', '');
  const classifyPath = new Function(`${fn}; return classifyPath;`)();
  const dataDir = 'C:\\Users\\Edley\\AppData\\Roaming\\PS5 Game Launcher';
  assert.equal(classifyPath('C:\\'), 'refuse');
  assert.equal(classifyPath('C:\\Windows'), 'refuse');
  assert.equal(classifyPath('C:\\Windows\\System32\\kernel32.dll'), 'refuse');
  assert.equal(classifyPath('C:\\Windows\\Temp\\old.log'), 'warn');
  assert.equal(classifyPath('C:\\Program Files'), 'refuse');
  assert.equal(classifyPath('C:\\Program Files\\Some App\\app.exe'), 'warn');
  assert.equal(classifyPath('C:\\Users\\Edley'), 'refuse');
  assert.equal(classifyPath('C:\\Users\\Edley\\Downloads\\game.zip'), 'free');
  assert.equal(classifyPath('D:\\Games\\FC 26'), 'free');
  assert.equal(classifyPath(`${dataDir}\\settings.json`, { dataDir }), 'refuse');
  // Destinations: a drive root or the profile is fine, System32 and the data folder never are.
  assert.equal(classifyPath('D:\\', { dest: true }), 'free');
  assert.equal(classifyPath('C:\\Users\\Edley', { dest: true }), 'free');
  assert.equal(classifyPath('C:\\Windows\\System32', { dest: true }), 'refuse');
  assert.equal(classifyPath(dataDir, { dest: true, dataDir }), 'refuse');
  // Manage mode: item menu with move/delete, confirmation with the folder's
  // item count, destination picked in the browser itself.
  assert.match(fb, /mode: 'manage'/);
  assert.match(fb, /label: 'Move to…'/);
  // Copy, Cut and Paste here, like Windows: marking does nothing until the
  // paste, a cut is spent only once it lands, a copy stays marked.
  assert.match(fb, /label: 'Copy', icon: 'copy'/);
  assert.match(fb, /label: 'Cut', icon: 'scissors'/);
  assert.match(fb, /label: 'Paste here'/);
  assert.match(fb, /if \(item\.cut\) clip = null;/);
  assert.match(fb, /api\.fsCopy\(item\.path, destDir/);
  // Back climbs one folder at a time and only closes at the top.
  assert.match(fb, /action === 'back'[\s\S]*?if \(dir\) up\(\);[\s\S]*?finish\(null\)/);
  assert.match(fb, /label: 'Delete', icon: 'trash'/);
  assert.match(fb, /api\.fsCount\(el\._path\)/);
  assert.match(fb, /confirmDialog\(\{[\s\S]*?danger: true/);
  assert.match(fb, /browseFiles\(\{ title: t\('Move \{name\} to…'[\s\S]*?mode: 'folder'/);
  assert.match(fb, /confirmedSystem/);
  // Settings › Storage › Files opens it.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /label: 'Files',[\s\S]*?label: 'File Explorer',[\s\S]*?openFileManager\(\)/);
  // Both backends: same routes, Recycle Bin, cross-drive move, protection enforced there too.
  for (const p of ['../renderer/js/bridge.js', '../main/preload.js']) {
    const src = await read(p);
    assert.match(src, /fsMove/);
    assert.match(src, /fsCopy/);
    assert.match(src, /fsDelete/);
    assert.match(src, /fsCount/);
  }
  const ipc = await read('../src-tauri/src/ipc.rs');
  assert.match(ipc, /"fs:move"/);
  assert.match(ipc, /"fs:copy"/);
  assert.match(ipc, /"fs:delete"/);
  assert.match(ipc, /"fs:count"/);
  const rust = await read('../src-tauri/src/files.rs');
  assert.match(rust, /SHFileOperationW/);
  assert.match(rust, /FOF_ALLOWUNDO/);
  assert.match(rust, /FOF_WANTNUKEWARNING/);
  assert.match(rust, /raw_os_error\(\) == Some\(17\)/);
  assert.match(rust, /confirmedSystem/);
  const electron = await read('../main/main.js');
  assert.match(electron, /shell\.trashItem/);
  assert.match(electron, /err\.code !== 'EXDEV'/);
  assert.match(electron, /confirmedSystem/);
  // The new words exist in Portuguese.
  const pt = await read('../renderer/js/locales/pt.js');
  assert.match(pt, /"File Explorer": "Explorador de Arquivos"/);
  assert.match(pt, /"Move to…": "Mover para…"/);
  assert.match(pt, /"Delete Anyway": "Excluir mesmo assim"/);
});

test('V40: a games folder (D:\\Jogos style) scans one game per sub-folder', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = (await import('node:path')).default;
  const { createRequire } = await import('node:module');
  const scanner = createRequire(import.meta.url)('../main/scanner.js');
  const root = await mkdtemp(path.join(tmpdir(), 'jogos-'));
  try {
    const put = async (rel, size = 10) => {
      const file = path.join(root, rel);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, Buffer.alloc(size));
    };
    await put('Jogo Um/Jogo Um.exe', 4096); // main exe, named after the folder
    await put('Jogo Um/unins000.exe'); // ignored
    await put('Jogo Um/_CommonRedist/vcredist.exe'); // ignored
    await put('Jogo Dois/Binaries/Win64/JogoDois-Win64-Shipping.exe', 4096); // two levels in
    await put('Jogo Dois/Jogo Dois.bat'); // launcher named after the game wins
    await put('Jogo Tres/Jogar.bat'); // only a .bat: joins through it
    await put('Jogo Tres/uninstall.bat'); // ignored, not a second entry
    await put('Jogo Quatro/game.exe', 4096);
    await put('Jogo Quatro/qualquer.bat'); // stray .bat: the .exe wins
    await put('_CommonRedist/DirectX/DXSETUP.exe'); // redist folder: not a game
    await put('Solto.exe', 4096); // loose program in the folder itself
    await put('Fechar Lojas.bat'); // loose batch shortcut (Apps tab material)

    const games = await scanner.scanFolder(root);
    const byName = new Map(games.map((g) => [g.name, g]));
    assert.deepEqual([...byName.keys()].sort(), ['Fechar Lojas', 'Jogo Dois', 'Jogo Quatro', 'Jogo Tres', 'Jogo Um', 'Solto']);
    assert.equal(byName.get('Jogo Um').launch.type, 'exe');
    assert.match(byName.get('Jogo Um').launch.target, /Jogo Um\.exe$/);
    assert.equal(byName.get('Jogo Um').installDir, path.join(root, 'Jogo Um'));
    assert.equal(byName.get('Jogo Dois').launch.type, 'shell');
    assert.match(byName.get('Jogo Dois').launch.target, /Jogo Dois\.bat$/);
    assert.match(byName.get('Jogo Dois').exe, /Shipping\.exe$/); // kept for icon/monitor
    assert.match(byName.get('Jogo Tres').launch.target, /Jogar\.bat$/);
    assert.equal(byName.get('Jogo Tres').exe, null);
    assert.match(byName.get('Jogo Quatro').launch.target, /game\.exe$/);
    for (const g of games) assert.equal(g.folder, root);
    // Stable ids: rescanning the same folder finds the same games.
    const again = await scanner.scanFolder(root);
    assert.deepEqual(again.map((g) => g.id).sort(), games.map((g) => g.id).sort());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('V40: folder games never duplicate a store/manual entry or each other', async () => {
  const { createRequire } = await import('node:module');
  const { Library } = createRequire(import.meta.url)('../main/library.js');
  const store = { data: { games: [], excluded: [] }, saveSoon() {}, saveNow() {} };
  const settings = { data: { folders: ['D:\\Jogos', 'D:\\Jogos\\Jogo Um'], scanEpic: true }, saveNow() {} };
  const lib = new Library({ store, settings, artDir: '/nonexistent-art', send() {} });
  lib.deleteArt = () => {};
  const exe = 'D:\\Jogos\\Jogo Um\\Jogo Um.exe';
  // Already in the library by hand, plus a store game whose exe is on disk.
  store.data.games.push(
    { id: 'manual-1', name: 'Jogo Um', source: 'manual', exe, launch: { type: 'exe', target: exe, args: '' } },
    { id: 'epic-x', name: 'Jogo Epic', source: 'epic', exe: 'D:\\Jogos\\Jogo Epic\\epic.exe', launch: { type: 'uri', target: 'com.epicgames.launcher://apps/x' } }
  );
  const found = [
    { id: 'epic-x', name: 'Jogo Epic', source: 'epic', exe: 'D:\\Jogos\\Jogo Epic\\epic.exe', launch: { type: 'uri', target: 'com.epicgames.launcher://apps/x' } },
    // From D:\Jogos (sub-folder) and from D:\Jogos\Jogo Um (loose exe): both
    // are the manual entry's program, so neither joins again.
    { id: 'dir-a', name: 'Jogo Um', source: 'folder', folder: 'D:\\Jogos', exe, installDir: 'D:\\Jogos\\Jogo Um', launch: { type: 'exe', target: exe, args: '' } },
    { id: 'exe-b', name: 'Jogo Um', source: 'folder', folder: 'D:\\Jogos\\Jogo Um', exe, launch: { type: 'exe', target: exe, args: '' } },
    { id: 'dir-c', name: 'Jogo Epic', source: 'folder', folder: 'D:\\Jogos', exe: 'D:\\Jogos\\Jogo Epic\\epic.exe', installDir: 'D:\\Jogos\\Jogo Epic', launch: { type: 'exe', target: 'D:\\Jogos\\Jogo Epic\\epic.exe', args: '' } },
    { id: 'dir-d', name: 'Jogo Novo', source: 'folder', folder: 'D:\\Jogos', exe: 'D:\\Jogos\\Jogo Novo\\novo.exe', installDir: 'D:\\Jogos\\Jogo Novo', launch: { type: 'exe', target: 'D:\\Jogos\\Jogo Novo\\novo.exe', args: '' } },
  ];
  const added = lib.merge(found);
  assert.deepEqual(added.map((g) => g.id), ['dir-d']);
  assert.deepEqual(store.data.games.map((g) => g.id).sort(), ['dir-d', 'epic-x', 'manual-1']);
  // Removing the folder from settings drops its games on the next scan,
  // and only its games (no file is touched by merge).
  settings.data.folders = [];
  lib.merge(found.filter((g) => g.source !== 'folder'));
  assert.deepEqual(store.data.games.map((g) => g.id).sort(), ['epic-x', 'manual-1']);
});

test('V40: suggested game folders and bat-launched folder games stay games', async () => {
  const { suggestedGameFolders, isAppEntry } = await import('../renderer/js/state.js');
  assert.deepEqual(suggestedGameFolders([]), ['D:\\Jogos', 'C:\\Jogos']);
  assert.deepEqual(suggestedGameFolders(['d:\\jogos\\']), ['C:\\Jogos']);
  assert.deepEqual(suggestedGameFolders(['D:\\Jogos', 'C:\\JOGOS']), []);
  // A sub-folder game started by its .bat is a game; a loose .bat shortcut
  // from a shortcuts folder still lives in Apps.
  assert.equal(isAppEntry({ source: 'folder', installDir: 'D:\\Jogos\\Jogo Tres', launch: { type: 'shell', target: 'D:\\Jogos\\Jogo Tres\\Jogar.bat' } }), false);
  assert.equal(isAppEntry({ source: 'folder', launch: { type: 'shell', target: 'C:\\Atalhos\\Fechar Lojas.bat' } }), true);
  // Settings offers the suggestions in one click and scans folders too.
  const { readFile } = await import('node:fs/promises');
  const schema = await readFile(new URL('../renderer/js/views/settingsSchema.js', import.meta.url), 'utf8');
  assert.match(schema, /label: 'Game Folders',\s*onEnter: \(\) => loadSuggestedFolders\(\)/);
  assert.match(schema, /suggestedGameFolders\(state\.settings\.folders\)/);
  assert.match(schema, /api\.fsKind\(p\)/);
  assert.match(schema, /api\.addFolder\(p\)/);
  const pt = await readFile(new URL('../renderer/js/locales/pt.js', import.meta.url), 'utf8');
  assert.match(pt, /"Suggested folders": "Pastas sugeridas"/);
  assert.match(pt, /"Add \{folder\}": "Adicionar \{folder\}"/);
});

test('V40: emergency return — hold L1 + R1 + Options for two seconds', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // The helper detects the combo globally (HID/XInput), so a game holding
  // the foreground cannot block it; holding on does not fire twice, and
  // the same pad arriving twice (real + DS4Windows virtual) reports once.
  const helper = await read('../main/native/syshelper.cs');
  assert.match(helper, /const int EmergencyMask = L1 \| R1 \| OPTIONS;/);
  assert.match(helper, /const long EmergencyHoldMs = 2000;/);
  assert.match(helper, /EmergencySince\[src\] = Now\(\);/);
  assert.match(helper, /EmergencyFired\.Add\(src\);/);
  assert.match(helper, /now - lastEmergencyEmit <= 5000/);
  assert.match(helper, /Emit\(outbox, "emergency", null, false\);/);
  // Noticed on the loop tick even with no button reports and no repeats.
  assert.match(helper, /EmergencyCheck\(outbox\);\s*\n\s*if \(NextRepeat\.Count > 0\)/);
  // Both hosts skip the overlay and bring the launcher window itself
  // forward, retrying the focus claim; the game is never closed.
  const controllerRs = await read('../src-tauri/src/controller.rs');
  assert.match(controllerRs, /"emergency" => on_emergency\(app\),/);
  assert.match(controllerRs, /overlay::hide_now_reason\(&app, false, "emergency"\)\.await;/);
  assert.match(controllerRs, /games::show_launcher\(&app, None\)\.await;/);
  const mainJs = await read('../main/main.js');
  assert.match(mainJs, /system\.on\('emergency', onEmergency\);/);
  assert.match(mainJs, /overlay\.hideNow\(\{ restoreFocus: false \}\)/);
  assert.match(mainJs, /await showLauncher\(\);/);
  // The sequence is written down where he can find it, in Portuguese.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /label: 'Emergency Return to the Launcher', value: 'Hold L1 \+ R1 \+ Options for 2 seconds'/);
  const guide = await read('../renderer/js/views/guide.js');
  assert.match(guide, /Hold L1, R1 and Options together for two seconds/);
  const pt = await read('../renderer/js/locales/pt.js');
  assert.match(pt, /"Emergency Return to the Launcher": "Voltar pro launcher numa emergência"/);
  assert.match(pt, /"Hold L1 \+ R1 \+ Options for 2 seconds": "Segura L1 \+ R1 \+ Options por 2 segundos"/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.40.0'), /Voltar pro launcher numa emergência/);
});

test('V40: emergency force-close — hold L1 + R1 + Share for three seconds', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // The helper detects the harder combo the same global way: three
  // seconds, latched until let go, one report for the same pad twice.
  const helper = await read('../main/native/syshelper.cs');
  assert.match(helper, /const int EmergencyKillMask = L1 \| R1 \| SELECT;/);
  assert.match(helper, /const long EmergencyKillHoldMs = 3000;/);
  assert.match(helper, /EmergencyKillSince\[src\] = Now\(\);/);
  assert.match(helper, /EmergencyKillFired\.Add\(src\);/);
  assert.match(helper, /now - lastEmergencyKillEmit <= 5000/);
  assert.match(helper, /Emit\(outbox, "emergencyKill", null, false\);/);
  // Share with a shoulder already down is the combo forming, not capture.
  assert.match(helper, /bit == SELECT && src\.StartsWith\("h"\) && \(mask & \(L1 \| R1\)\) == 0/);
  // Both hosts force-close only the current game (never an app), drop any
  // stuck quick menu and bring the launcher forward.
  const controllerRs = await read('../src-tauri/src/controller.rs');
  assert.match(controllerRs, /"emergencyKill" => on_emergency_kill\(app\),/);
  assert.match(controllerRs, /monitor\.current\(\)/);
  assert.match(controllerRs, /games::force_close\(&app, &id\)\.await;/);
  const gamesRs = await read('../src-tauri/src/games.rs');
  assert.match(gamesRs, /pub async fn force_close/);
  assert.match(gamesRs, /if l\.monitor\.is_app\(id\) \{\s*\n\s*return false;/);
  const monitorRs = await read('../src-tauri/src/monitor.rs');
  assert.match(monitorRs, /pub async fn force_close/);
  assert.match(monitorRs, /"taskkill"\)\.args\(\["\/PID", &p, "\/T", "\/F"\]\)/);
  const mainJs = await read('../main/main.js');
  assert.match(mainJs, /system\.on\('emergencyKill', onEmergencyKill\);/);
  assert.match(mainJs, /monitor\.forceClose\(cur\.id\)/);
  const monitorJs = await read('../main/gamemonitor.js');
  assert.match(monitorJs, /async forceClose\(id\)/);
  // current() never returns an app, in either host.
  assert.match(monitorRs, /filter\(\|\(id, _\)\| st\.index\.get\(id\)\.is_some_and\(\|e\| !e\.app\)\)/);
  assert.match(monitorJs, /filter\(\(r\) => !r\.app\)/);
  // Written down beside the first sequence, warning about unsaved
  // progress, in Portuguese; release notes say it too.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.equal((schema.match(/label: 'Emergency Force-Close', value: 'Hold L1 \+ R1 \+ Share for 3 seconds'/g) || []).length, 2);
  const guide = await read('../renderer/js/views/guide.js');
  assert.match(guide, /Hold L1, R1 and Share together for three seconds/);
  const pt = await read('../renderer/js/locales/pt.js');
  assert.match(pt, /"Emergency Force-Close": "Fechar o jogo à força numa emergência"/);
  assert.match(pt, /"Hold L1 \+ R1 \+ Share for 3 seconds": "Segura L1 \+ R1 \+ Share por 3 segundos"/);
  assert.match(pt, /Progresso não salvo é perdido/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.40.0'), /Fechar o jogo à força numa emergência/);
  assert.match(releaseNotes('2.40.0'), /L1, R1 e Share juntos por três segundos/);
});

test('V41: avatar reacts on quiet screens only, editor search/spin, stores retry, settings regrouped', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // No per-game reactions or props (Edley rejected them): the offline
  // figure, its host and Home carry none of that machinery, while the
  // quiet-screen reactions (idle/bored/sleep/explore/store) stay.
  const offline = await read('../renderer/js/ui/sonaoffline.js');
  const host = await read('../renderer/js/ui/sonahost.js');
  const home = await read('../renderer/js/views/home.js');
  for (const src of [offline, host, home]) assert.doesNotMatch(src, /gameReactionKind|REACTION_CLIPS|setReaction|buildProp|updateProp|setGame\(/);
  assert.match(offline, /IDLE_STOCK, BORED_STOCK, SLEEP_STOCK, EXPLORE_STOCK, STORE_STOCK/);
  // Only the project's own animations: the 100 stock clips by name,
  // copies never played, body variants resolved, and real props
  // performed online through the live frame (wear + 'Prop'), falling
  // back to a stock gesture with no connection.
  const clips = await read('../renderer/js/ui/sonaclips.js');
  const { STOCK_CLIPS, STOCK_COPIES, STOCK_ACTION_EXPORT, resolveClip, funCycle } = await import('../renderer/js/ui/sonaclips.js');
  assert.equal(STOCK_CLIPS.length, 100);
  assert.equal(new Set(STOCK_CLIPS.map(([n]) => n)).size, 100);
  assert.equal(resolveClip('kick', ['kick', 'drive'], 1), 'kick');
  assert.equal(resolveClip('drive', ['kick', 'drive'], 1), 'drive');
  assert.equal(resolveClip('laugh', ['laugh_female'], 2), 'laugh_female');
  assert.equal(resolveClip('sleep_alt', ['sleep_alt', 'sleep'], 1), 'sleep');
  for (const copy of STOCK_COPIES) assert.notEqual(resolveClip(copy, [copy], 1), copy);
  assert.ok(funCycle(['kick', 'drive', 'clap'], 1).includes('kick'));
  assert.match(clips, /PROP_ITEMS/);
  // Stock action export: 9 clips is the native export's cap, all for
  // both bodies, kick/drive included; the backend verifies the file
  // and the offline figure merges those animations onto his model.
  assert.equal(STOCK_ACTION_EXPORT.length, 9);
  assert.ok(STOCK_ACTION_EXPORT.includes('kick') && STOCK_ACTION_EXPORT.includes('drive'));
  for (const name of STOCK_ACTION_EXPORT) assert.equal(STOCK_CLIPS.find(([n]) => n === name)[1], 'both');
  assert.match(host, /ensureStockModel/);
  assert.match(offline, /stockUrl/);
  assert.match(host, /propPerformance/);
  assert.match(host, /frame\.play\('Prop'\)/);
  assert.match(host, /navigator\.onLine === false/);
  assert.match(host, /this\.yPresses % 5 === 0/);
  assert.match(host, /reactionsOn\(\)/);
  const editor = await read('../renderer/js/ui/sonaeditor.js');
  assert.match(editor, /sonaQueryMatches/);
  assert.match(editor, /SONA_QUICK_FILTERS/);
  const store = await read('../renderer/js/views/store.js');
  assert.match(store, /label: 'Refresh Store'/);
  assert.doesNotMatch(store, /Can't reach the (Steam|Epic)[^']*\{e\}/);
  const explore = await read('../renderer/js/ui/explore.js');
  assert.match(explore, /notesSeen !== v/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /id: 'appearance'/);
  assert.match(schema, /id: 'games'/);
  assert.match(schema, /onOff\('avatarReactions', 'Avatar Reactions'/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.41.0'), /Novidades da V41/);
  assert.match(releaseNotes('2.41.0'), /Vivo nas telas sem jogo/);
  assert.doesNotMatch(releaseNotes('2.41.0'), /Ele reage ao jogo|revólver no Red Dead/);
  assert.match(releaseNotes('2.41.0'), /embaixadinha com uma bola/);
  assert.doesNotMatch(releaseNotes('2.41.0'), /He Reacts|Settings in the Right/);
});

test('V58/V64: Xbox interface mode removed, PS5 only; Wi-Fi back in V64', async () => {
  const { readFile, access } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const gone = async (p) => assert.rejects(access(new URL(p, import.meta.url)), p);
  // The mode's own files are deleted, not just unlinked.
  await gone('../renderer/js/ui/xboxmode.js');
  await gone('../renderer/css/xbox.css');
  assert.doesNotMatch(await read('../renderer/index.html'), /xbox\.css/);
  assert.doesNotMatch(await read('../renderer/overlay.html'), /xbox\.css/);
  // No dead references: nothing imports the mode or branches on it.
  for (const f of ['../renderer/js/app.js', '../renderer/js/appearance.js', '../renderer/js/background.js',
    '../renderer/js/sound.js', '../renderer/js/ui/themefx.js', '../renderer/js/views/boot.js',
    '../renderer/js/views/home.js', '../renderer/js/views/library.js', '../renderer/js/views/quickmenu.js',
    '../renderer/js/views/settingsSchema.js']) {
    const src = await read(f);
    assert.doesNotMatch(src, /xboxmode|isXboxMode|interfaceMode|xboxEffect|xboxAccent|setXboxPalette|xboxSounds/, f);
  }
  // Settings offers no interface choice; defaults carry none of the keys.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.doesNotMatch(schema, /key: 'interfaceMode'|key: 'xboxEffect'|key: 'xboxAccent'/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal('interfaceMode' in defaults, false);
  assert.equal('xboxEffect' in defaults, false);
  assert.equal('xboxAccent' in defaults, false);
  // Migration: a saved interfaceMode: 'xbox' is dropped on load in both
  // backends (PS5 is the only interface; library/avatar/other settings
  // untouched). V64 brought Wi-Fi back at his request, so the dead-id
  // strip is gone too — it would erase the new card's order every boot.
  const main = await read('../main/main.js');
  assert.match(main, /for \(const k of \['interfaceMode', 'xboxEffect', 'xboxAccent'\]\)/);
  assert.match(main, /delete settings\.data\[k\]/);
  assert.doesNotMatch(main, /filter\(\(id\) => id !== 'wifi'\)/);
  const rust = await read('../src-tauri/src/main.rs');
  assert.match(rust, /for k in \["interfaceMode", "xboxEffect", "xboxAccent"\]/);
  assert.match(rust, /obj\.remove\(k\)/);
  assert.doesNotMatch(rust, /retain\(\|id\| id\.as_str\(\) != Some\("wifi"\)\)/);
  // Wi-Fi is back end to end (V64): panel, bridge, both IPCs, helper —
  // through wlanapi, never the WinRT route that found no networks.
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /wifiPanel/);
  assert.match(quick, /id: 'wifi'/);
  assert.match(await read('../renderer/js/bridge.js'), /wifiScan/);
  assert.match(await read('../main/preload.js'), /wifiScan/);
  assert.match(await read('../main/system.js'), /wifiScan\(/);
  assert.match(main, /wifi:scan/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /"wifi:scan"/);
  const helper = await read('../main/native/syshelper.cs');
  assert.match(helper, /static class Wifi/);
  assert.match(helper, /wlanapi\.dll/);
  assert.doesNotMatch(helper, /Windows\.Devices\.WiFi/);
  // The Xbox library/account and Xbox-controller prompts are NOT the
  // interface mode and stay.
  assert.match(await read('../renderer/js/xbox.js'), /xboxState/);
  assert.match(await read('../renderer/js/ui/glyphs.js'), /style !== 'xbox'/);
  // Dead Portuguese strings went with their surfaces; the V44/V57
  // patch-note history stays readable.
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Xbox Background Effect'], undefined);
  assert.equal(pt['My Games and Apps'], undefined);
  assert.ok(pt['Wi-Fi']); // V64: the surface and its Portuguese are back
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.44.0'), /Novidades da V44/);
  assert.match(releaseNotes('2.44.0'), /Modo Xbox/);
  // V43 never published, so its fixes and notes ride in V44.
  assert.match(releaseNotes('2.44.0'), /Notícias dos jogos carregam de novo/);
  assert.match(releaseNotes('2.44.0'), /Roupa aparece na hora, maior na loja/);
});

test('V44: close an app from Running Apps, with confirmation', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /apps\.flatMap/);
  assert.match(quick, /label: t\('Close \{name\}', \{ name: a\.name \}\)/);
  assert.match(quick, /async closeApp\(a\)/);
  assert.match(quick, /confirmLabel: 'Close App'/);
  assert.match(quick, /panelIs\('apptray'\) && row && row\.type === 'app'/);
  // Backend routes Apps-tab entries to a plain app close in both builds.
  assert.match(await read('../src-tauri/src/games.rs'), /if l\.monitor\.is_app\(id\) \{\s*return monitor::close/);
  assert.match(await read('../main/main.js'), /if \(monitor\.isApp\(id\)\) return monitor\.close\(id\)/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Close App'], 'Fechar aplicativo');
  assert.equal(pt['Close {name}'], 'Fechar {name}');
});

test('V45: social screen, fetch on open, dressing never exports', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Social screen exists, linked, controller tabs; behind it is each
  // service's web version, destroyed on tab switch and on leaving.
  const social = await read('../renderer/js/ui/social.js');
  assert.match(social, /openSocial/);
  assert.match(social, /persist:discordchat/);
  assert.match(social, /persist:steamchat/);
  assert.match(social, /discord\.com\/app/);
  assert.match(social, /steamcommunity\.com\/chat/);
  assert.match(social, /web\.remove\(\)/);
  assert.match(social, /clearSocialSession/);
  // The web pages are allowlisted in both backends, with sign-out.
  assert.match(await read('../src-tauri/src/webview.rs'), /persist:discordchat/);
  assert.match(await read('../src-tauri/src/webview.rs'), /ClearBrowsingDataAll/);
  assert.match(await read('../main/main.js'), /persist:steamchat/);
  assert.match(await read('../main/main.js'), /web:clearSession/);
  // Settings › Social organizes it: start tab + sign out of each.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /label: 'Social'/);
  assert.match(schema, /socialStartTab/);
  assert.match(schema, /Sign Out of Discord Web/);
  assert.match(await read('../src-tauri/src/default_settings.json'), /"socialStartTab": "discord"/);
  assert.match(await read('../renderer/index.html'), /css\/social\.css/);
  // Entries: Home top icon + Explore card.
  assert.match(await read('../renderer/js/views/home.js'), /openSocial/);
  assert.match(await read('../renderer/js/ui/explore.js'), /openSocial/);
  // Discord text channels in both backends + bridge.
  assert.match(await read('../main/discord.js'), /textChannels\(guildId\)/);
  assert.match(await read('../src-tauri/src/discord.rs'), /text_channels/);
  assert.match(await read('../renderer/js/bridge.js'), /discordTextChannels/);
  // No background Steam polling left in either backend.
  assert.doesNotMatch(await read('../main/steamfriends.js'), /BACKGROUND/);
  assert.doesNotMatch(await read('../src-tauri/src/steamfriends.rs'), /BACKGROUND/);
  // Dressing never auto-exports the spin preview (the freeze).
  const editor = await read('../renderer/js/ui/sonaeditor.js');
  assert.doesNotMatch(editor, /scheduleSpinRefresh/);
  assert.match(editor, /showLiveForNewLook/);
  // Portuguese + release notes.
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Friends and Messages'], 'Amigos e mensagens');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.45.0'), /Novidades da V45/);
  assert.match(releaseNotes('2.45.0'), /Vestir não trava mais a animação/);
});

test('V46: native social list first, web only in the conversation, slower pointer', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const social = await read('../renderer/js/ui/social.js');
  // Native list first (friends/presence, conversations, servers/channels),
  // easy on the pad; the web page opens only for the chosen conversation
  // and is destroyed on the way back.
  assert.match(social, /friendsList\(\)/);
  assert.match(social, /presenceText\(f\)/);
  assert.match(social, /conversations\(\)/);
  assert.match(social, /discordGuilds\(fresh\)/);
  assert.match(social, /discordTextChannels\(g\.id\)/);
  assert.match(social, /discord\.com\/channels\/\$\{c\.guildId \|\| '@me'\}\//);
  assert.match(social, /discord\.com\/channels\/\$\{guild\.id\}\//);
  assert.match(social, /function closeWeb\(\)/);
  assert.match(social, /view = 'list'/);
  // Pointer speed: slower than the old fixed 1.05 widths a second, with a
  // setting organized in Settings › Social and defaults in both backends.
  assert.match(social, /POINTER_SPEEDS = \{ slow: 0\.28, normal: 0\.45, fast: 0\.75 \}/);
  assert.match(social, /socialPointerSpeed/);
  const pointer = await read('../renderer/js/ui/webpointer.js');
  assert.doesNotMatch(pointer, /clientWidth \* 1\.05/);
  assert.match(pointer, /this\.speed/);
  // The keyboard over a conversation opens with the pad already working
  // in it: the page's window focus is handed back to the launcher (and
  // waited for) before the keyboard dialog opens, or the controller
  // reads as unfocused there and only a mouse click revives it.
  assert.match(pointer, /await this\.release\(\);\r?\n\s*const \{ textDialog \}/);
  assert.match(await read('../renderer/js/bridge.js'), /return webCall\('focus', \{ id, on: false \}\)/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /key: 'socialPointerSpeed'/);
  assert.match(schema, /Pointer Speed in Conversations/);
  assert.match(await read('../src-tauri/src/default_settings.json'), /"socialPointerSpeed": "normal"/);
  assert.match(await read('../main/main.js'), /socialPointerSpeed: 'normal'/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Pointer Speed in Conversations'], 'Velocidade do ponteiro nas conversas');
  assert.equal(pt['Open Discord on the Web'], 'Abrir o Discord na web');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.46.0'), /Novidades da V46/);
  assert.match(releaseNotes('2.46.0'), /Um ponteiro que dá pra mirar/);
  assert.match(releaseNotes('2.46.0'), /A Steam minimiza quando o jogo abre/);
  assert.match(releaseNotes('2.46.0'), /O Mod Manager aparece nos Apps rodando/);
  assert.match(releaseNotes('2.47.0'), /Novidades da V47/);
  assert.match(releaseNotes('2.47.0'), /O teclado abre pronto pra digitar/);
  assert.match(releaseNotes('2.47.0'), /Notícias dos jogos nunca mais vazias/);
  assert.doesNotMatch(releaseNotes('2.47.0'), /Avatar na seleção de perfil/);
  // One start-up switch only: Avatar on Start-Up already gates the
  // profile select (welcome) screen, so no second toggle exists.
  assert.match(schema, /onOff\('avatarOnBoot', 'Avatar on Start-Up'/);
  assert.doesNotMatch(schema, /avatarOnProfileSelect/);
  assert.match(await read('../src-tauri/src/default_settings.json'), /"avatarOnBoot": true/);
  assert.doesNotMatch(await read('../src-tauri/src/default_settings.json'), /avatarOnProfileSelect/);
  assert.match(await read('../main/main.js'), /avatarOnBoot: true/);
  assert.doesNotMatch(await read('../main/main.js'), /avatarOnProfileSelect/);
  assert.match(await read('../renderer/js/ui/sona.js'), /\(welcome && onBoot\)\)/);
  assert.equal(pt['Avatar on Start-Up'], 'Avatar na inicialização');
  // Steam minimizes (never closes) when a game starts, with a setting in
  // Games › Game Launch and defaults in both backends.
  assert.match(schema, /onOff\('minimizeSteamOnGameStart'/);
  assert.match(await read('../src-tauri/src/default_settings.json'), /"minimizeSteamOnGameStart": true/);
  assert.match(await read('../main/main.js'), /minimizeSteamOnGameStart: true/);
  assert.match(await read('../src-tauri/src/steamdownloads.rs'), /pub async fn minimize_steam/);
  assert.match(await read('../src-tauri/src/steamdownloads.rs'), /"action": "minimize"/);
  assert.match(await read('../main/steamdownloads.js'), /async minimizeSteam\(\)/);
  assert.equal(pt['Minimize Steam When a Game Starts'], 'Minimizar a Steam quando um jogo abre');
  // A tool a .bat shortcut starts (FIFA Mod Manager) is indexed from the
  // batch text in both backends; store/taskkill lines claim nothing.
  const { batStartedExes } = (await import('../main/gamemonitor.js')).default;
  assert.deepEqual(
    batStartedExes('@echo off\r\nstart "" "C:\\Steam\\steam.exe" -silent\r\ncd /d "D:\\Mods"\r\nstart "" "FIFA Mod Manager.exe"\r\ntaskkill /IM steam.exe /F\r\n', 'C:\\Atalhos'),
    ['fifa mod manager']
  );
  assert.deepEqual(batStartedExes('taskkill /IM steam.exe /F\n', 'C:\\Atalhos'), []);
  assert.match(await read('../src-tauri/src/monitor.rs'), /fn bat_started_exes/);
  assert.match(await read('../src-tauri/src/monitor.rs'), /bat_started_programs_are_indexed/);
});

test('V47: Discord opens and closes with the social screen, only the one we opened', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Setting organized in Settings › Social, default on in both backends.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /onOff\('discordWithSocialScreen', 'Open and Close Discord With the Social Screen'/);
  assert.match(await read('../src-tauri/src/default_settings.json'), /"discordWithSocialScreen": true/);
  assert.match(await read('../main/main.js'), /discordWithSocialScreen: true/);
  // Entering the screen opens it (gated by the setting); leaving closes
  // it unconditionally — the backend no-ops for the user's own Discord.
  const social = await read('../renderer/js/ui/social.js');
  assert.match(social, /state\.settings\.discordWithSocialScreen !== false\) && api\.discordOpenApp/);
  assert.match(social, /api\.discordCloseApp\(\)\.catch/);
  // The list reloads by itself when the connection lands.
  assert.match(social, /on\('discord', \(\) => \{/);
  assert.match(social, /status === 'ready' && was !== 'ready'\) loadData\(true\)/);
  assert.match(social, /offDiscord\(\);/);
  // Both bridges carry the two calls.
  assert.match(await read('../renderer/js/bridge.js'), /discordOpenApp: 'discord:openApp'/);
  assert.match(await read('../renderer/js/bridge.js'), /discordCloseApp: 'discord:closeApp'/);
  assert.match(await read('../main/preload.js'), /discordOpenApp: invoke\('discord:openApp'\)/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /"discord:openApp" => Ok\(discord::open_app\(&app\)\.await\)/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /"discord:closeApp" => Ok\(discord::close_owned_app\(&app\)\.await\)/);
  // Electron backend: standard install detection, minimized start,
  // strict ownership (already running = never ours, never closed),
  // forced down past the tray, retry suppressed after our close.
  const mainDiscord = await read('../main/discord.js');
  assert.match(mainDiscord, /'--processStart', install\.exe, '--process-start-args', '--start-minimized'/);
  assert.match(mainDiscord, /DISCORD_VARIANTS\.some\(\(v\) => running\.has\(v\.exe\.toLowerCase\(\)\)\)/);
  assert.match(mainDiscord, /this\.ownedApp = install\.exe;/);
  assert.match(mainDiscord, /const exe = this\.ownedApp;\r?\n\s*if \(!exe\) return \{ closed: false, owned: false \};/);
  assert.match(mainDiscord, /runHidden\('taskkill', \['\/F', '\/T', '\/IM', exe\]\)/);
  assert.match(mainDiscord, /if \(this\.suppressRetry \|\| !this\.state\.configured/);
  assert.match(mainDiscord, /scheduleAppConnect\(attempt \+ 1\)/);
  // A game starting closes ours in both backends, beside Steam minimizing.
  assert.match(await read('../main/main.js'), /if \(started\) discord\.closeOwnedApp\(\)/);
  assert.match(await read('../src-tauri/src/games.rs'), /discord::close_owned_app\(&app\)\.await/);
  // Rust backend mirrors it.
  const rustDiscord = await read('../src-tauri/src/discord.rs');
  assert.match(rustDiscord, /"--processStart", install\.exe, "--process-start-args", "--start-minimized"/);
  assert.match(rustDiscord, /owned_app: Mutex<Option<&'static str>>/);
  assert.match(rustDiscord, /run_hidden\("taskkill", &\["\/F", "\/T", "\/IM", exe\]\)/);
  assert.match(rustDiscord, /suppress_retry/);
  assert.match(rustDiscord, /fn find_discord_install\(\)/);
  // Pure helpers: tasklist parsing never mistakes a lookalike, and the
  // install lookup finds Update.exe / the newest app folder, or nothing.
  const { findDiscordInstall, runningImages } = (await import('../main/discord.js')).default;
  const images = runningImages('Discord.exe  1234 Console\r\nnotdiscord.exe  99 Console\r\n');
  assert.equal(images.has('discord.exe'), true);
  assert.equal(runningImages('INFO: No tasks are running\r\n').has('discord.exe'), false);
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(`${tmpdir()}/discord-install-`);
  assert.equal(findDiscordInstall(base), null);
  await mkdir(`${base}/Discord/app-1.0.9000`, { recursive: true });
  await mkdir(`${base}/Discord/app-1.0.9010`, { recursive: true });
  await writeFile(`${base}/Discord/app-1.0.9000/Discord.exe`, '');
  await writeFile(`${base}/Discord/app-1.0.9010/Discord.exe`, '');
  assert.match(findDiscordInstall(base).appExe, /app-1\.0\.9010/);
  await writeFile(`${base}/Discord/Update.exe`, '');
  assert.match(findDiscordInstall(base).updateExe, /Update\.exe$/);
  // Portuguese text and the V47 notes carry the item.
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Open and Close Discord With the Social Screen'], 'Abrir e fechar o Discord com a tela social');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.47.0'), /O Discord abre e fecha com a tela/);
  // Steam side of the same screen: with the one-time key saved the list
  // fills on open (fetched then, no Steam open behind, no polling);
  // without it the tab offers a row straight to the key setting, and
  // the setup note says all of that in Portuguese.
  assert.match(social, /Set Up Steam Friends/);
  assert.match(social, /openSettings\('Steam Friends'\)/);
  assert.doesNotMatch(social, /void openSettings/);
  assert.match(schema, /One-time setup so your Steam friends fill the list/);
  assert.equal(pt['Set Up Steam Friends'], 'Configurar amigos da Steam');
  assert.match(releaseNotes('2.47.0'), /Amigos da Steam preenchem a lista, sem Steam aberta atrás/);
});

test('game news survives a translation rate limit instead of going empty', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // The free translation endpoint rate-limits by IP (429), possibly before
  // the launcher asks once (shared/CGNAT address). Both backends: a 429
  // starts a cooldown with no quick retry, a failed batch keeps its items
  // flagged untranslated, the last good set is held, and a refresh never
  // drops cached translations.
  const steamJs = await read('main/steamstore.js');
  assert.match(steamJs, /err\.status === 429/);
  assert.match(steamJs, /translateBlockedUntil = Date\.now\(\) \+ TRANSLATE_COOLDOWN_MS/);
  assert.match(steamJs, /untranslated: true/);
  assert.match(steamJs, /lastGoodNews = \{ lang: lang\(l\), items: out \}/);
  assert.match(steamJs, /!k\.startsWith\(TRANSLATE_PREFIX\)/);
  assert.doesNotMatch(steamJs, /items = translated;/);
  const steamRs = await read('src-tauri/src/steamstore.rs');
  assert.match(steamRs, /TRANSLATE_BLOCKED_UNTIL/);
  assert.match(steamRs, /item\["untranslated"\] = json!\(true\)/);
  assert.match(steamRs, /LAST_GOOD_NEWS/);
  assert.match(steamRs, /retain\(\|k, _\| k\.starts_with\("https:\/\/translate\.googleapis\.com\/"\)\)/);
  assert.doesNotMatch(steamRs, /items = translated;/);
  // The card never blanks on an empty answer, retries untranslated news
  // on the next visit, and the dialog says when news is untranslated.
  const explore = await read('renderer/js/ui/explore.js');
  assert.match(explore, /if \(fresh\.length\) this\.gameNewsItems = fresh;/);
  assert.match(explore, /fresh\.some\(\(n\) => n\.untranslated\)\) this\.gameNewsAt = 0;/);
  assert.match(explore, /Translation is unavailable right now/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.match(pt['Translation is unavailable right now, so this news is shown as the publisher wrote it.'], /tradução não está disponível/);
});

test('V47: returning to a running app verifies the front and steps aside', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // Going Home from the quick menu and then picking the app in Running
  // Apps did nothing: one blind focus try, never verified, and the
  // launcher's full-screen window stayed in front. Both backends now
  // retry, verify the app is really foreground, try its folders'
  // windows, and minimize the launcher out of the way.
  const gamesRs = await read('src-tauri/src/games.rs');
  assert.match(gamesRs, /fn step_aside_for_app/);
  // V64: one success predicate (family, visible, not iconic/cloaked)
  // and a re-check after stepping aside — never a black screen.
  assert.match(gamesRs, /fn continue_success/);
  assert.match(gamesRs, /verify_after_step_aside/);
  const mainJs = await read('main/main.js');
  assert.match(mainJs, /const stepAside = \(\) =>/);
  assert.match(mainJs, /fg\.pid === r\.pid/);
  assert.match(mainJs, /win\.setAlwaysOnTop\(false\)/);
  // A return that really fails says so in Portuguese instead of the
  // press doing nothing; tray tools stay silent when they open.
  const actions = await read('renderer/js/ui/gameactions.js');
  assert.match(actions, /Couldn't go back to \{name\}/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt["Couldn't go back to {name}"], 'Não foi possível voltar para {name}');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.47.0'), /Voltar pro app, de verdade/);
});

test('V48: junction folders open as their real folder, AppData is a place', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // C:\Arquivos de Programas is a localized Windows junction: listing
  // through it is denied ("This folder can't be opened"). Both backends
  // resolve a junction to its real folder, entries carry that real
  // path, and the renderer opens it. AppData joins the places list so
  // Discord (AppData\Local) can be reached and added.
  const filesRs = await read('src-tauri/src/files.rs');
  assert.match(filesRs, /fn canonical_dir/);
  assert.match(filesRs, /real_path = canonical_dir/);
  assert.match(filesRs, /label": "AppData"/);
  const filesJs = await read('main/files.js');
  assert.match(filesJs, /fsp\.realpath\(dir\)/);
  assert.match(filesJs, /label: 'AppData'/);
  const browser = await read('renderer/js/ui/filebrowser.js');
  assert.match(browser, /e\.path \|\| join\(dir, e\.name\)/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.48.0'), /Arquivos de Programas abre agora/);
  assert.match(releaseNotes('2.48.0'), /AppData na lista de lugares/);
});

test('V49: update check every 90s, paused in game, quiet rate-limit backoff', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  const js = await read('main/updater.js');
  assert.match(js, /let wait = 90000/);
  assert.match(js, /wait = 600000/);
  assert.match(js, /!this\.isPlaying\(\)/);
  const rs = await read('src-tauri/src/updater.rs');
  assert.match(rs, /let mut wait_ms = 90000u64/);
  assert.match(rs, /wait_ms = 600000/);
  assert.match(rs, /!game_running\(&app\)/);
  const schema = await read('renderer/js/views/settingsSchema.js');
  assert.match(schema, /Every 90 seconds while the launcher is open/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.49.0'), /Versão nova aparece sozinha/);
});

test('V50: channels he talks in appear in Recent Conversations', async () => {
  const { readFile, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // He wrote in a group and it never showed in recents: that list was
  // fed by notifications alone, and his own message raises none. Now
  // opening a channel here remembers it, new messages in a remembered
  // channel keep it on top, recents persist between runs, and listing
  // a server seeds them from his own last message in its channels —
  // in both backends, with the IPC wired through.
  const { DiscordBridge } = (await import('../main/discord.js')).default;
  const dir = await mkdtemp(join(tmpdir(), 'discord-recents-'));
  const file = join(dir, 'discord.json');
  const bridge = new DiscordBridge({ file, send: () => {} });
  bridge.rememberChannel({ channelId: '710000000000000002', guildId: '700000000000000001', guildName: 'Gurilha', name: '# geral', icon: 'https://cdn.example/icon.png' });
  assert.equal(bridge.state.conversations.length, 1);
  assert.equal(bridge.state.conversations[0].guildName, 'Gurilha');
  // His own new message in that channel keeps it recent, unread cleared.
  bridge.state.user = { id: '800000000000000001', name: 'Edley', avatar: null };
  bridge.onEvent('MESSAGE_CREATE', {
    channel_id: '710000000000000002',
    message: { id: '1', author: { id: '800000000000000001', username: 'edley' }, content: 'fala pessoal', timestamp: new Date().toISOString() },
  });
  assert.equal(bridge.state.conversations[0].last, 'fala pessoal');
  assert.equal(bridge.state.conversations[0].unread, 0);
  // Seeding from older history never shuffles a newer recent.
  bridge.rememberRecent({ channelId: '710000000000000002', guildId: '700000000000000001', name: '# geral', last: 'antiga', time: Date.now() - 86400000 }, { seed: true });
  assert.equal(bridge.state.conversations[0].last, 'fala pessoal');
  // Kept between runs.
  bridge.saveCreds();
  const again = new DiscordBridge({ file, send: () => {} });
  assert.equal(again.state.conversations[0].name, '# geral');
  assert.equal(again.state.conversations[0].guildId, '700000000000000001');
  const rs = await read('src-tauri/src/discord.rs');
  assert.match(rs, /fn remember_recent/);
  assert.match(rs, /pub fn remember_channel/);
  assert.match(rs, /fn subscribe_recents/);
  assert.match(rs, /creds\["recents"\]/);
  const social = await read('renderer/js/ui/social.js');
  assert.match(social, /rememberDiscordChannel\(\{ channelId: c\.id, guildId: guild\.id/);
  assert.match(social, /channels\/\$\{c\.guildId \|\| '@me'\}\/\$\{c\.channelId\}/);
  assert.match(await read('renderer/js/bridge.js'), /discordRememberChannel: 'discord:rememberChannel'/);
  assert.match(await read('src-tauri/src/ipc.rs'), /"discord:rememberChannel" => Ok\(discord::remember_channel/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.50.0'), /Novidades da V50/);
  assert.match(releaseNotes('2.50.0'), /Os canais onde tu conversa aparecem nas recentes/);
});

test('V50: game news asks thirty big games so today shows up', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // The card only had news from yesterday backwards: it asked just the
  // twelve best-selling games in the region, and on a quiet Saturday
  // none of them had posted today (verified live against Steam with
  // the BR pool). Both backends now take thirty candidates from the
  // top hundred sellers and still pick the newest twelve by date.
  const steamJs = await read('main/steamstore.js');
  assert.match(steamJs, /if \(out\.length >= 30\) break;/);
  assert.match(steamJs, /query\(\{ start: 0, count: 100, sort: 10 \}, l\)/);
  const steamRs = await read('src-tauri/src/steamstore.rs');
  assert.match(steamRs, /if out\.len\(\) >= 30 \{/);
  assert.match(steamRs, /"count": 100, "sort": 10/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.50.0'), /Notícias dos jogos de hoje, não só de ontem/);
});

test('V50: Steam minimize keeps trying through a slow game launch', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  // Steam stayed open in front of FC 26 (photo, 2026-12-19): two passes
  // inside 2.5s were over before a slow launch brought its window back.
  // Both backends now spread five passes over twenty seconds, bounded,
  // and the helper falls back to the window's own SC_MINIMIZE when
  // ShowWindow does not iconify it. Minimized, never closed.
  assert.match(await read('main/steamdownloads.js'), /\[0, 2500, 3500, 6000, 8000\]/);
  assert.match(await read('src-tauri/src/steamdownloads.rs'), /\[0, 2500, 3500, 6000, 8000\]/);
  const helper = await read('main/native/syshelper.cs');
  assert.match(helper, /SC_MINIMIZE/);
  assert.match(helper, /if \(!IsIconic\(h\)\)/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.50.0'), /A Steam minimiza de verdade quando o jogo abre/);
});

test('V51: download numbers match the store, Epic and Steam', async () => {
  const { readFile, mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createRequire } = await import('node:module');
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  const require = createRequire(import.meta.url);
  // Photo, 2026-12-19: the launcher showed Marvel's Midnight Suns at 0%,
  // 95 MB/53 GB, 78h16 left, 1.6 Mb/s while Epic showed 27%, 14.6/53.2 GB,
  // 20min34 left at 34.5 MB/s. Progress was estimated from one Epic
  // process's "other" I/O counter, and the download was not in the
  // process picked. Epic's numbers now come from its loopback Install
  // API (the same bytes its Downloads screen shows); Steam's counters
  // are summed over every steam.exe and cross-checked against the rate
  // Steam itself logs; speed shows in MB/s like both stores.
  const { EpicDownloads } = require('../main/epicdownloads.js');
  const now = Date.now();
  const epic = new EpicDownloads({
    library: { games: [{ id: 'epic-MarvelMidnightSuns', name: "Marvel's Midnight Suns", installed: false }] },
    system: { available: () => false, request: async () => [] },
    monitor: { procNames: new Map([['epicgameslauncher', [1]]]) },
    send: () => {},
    state: () => ({}),
  });
  epic.log = 'log';
  epic.products.set('ns1:item1:MarvelMidnightSuns', { state: 'Installing', total: 53_200_000_000, install: true, preparedAt: now, attempt: '', since: now });
  // The crawling counter estimate, still present as the fallback.
  epic.io = { t: now, pid: 1, other: 95_000_000 };
  epic.speed = 200_000;
  // The store's own numbers.
  epic.ops.set('ns1:item1:MarvelMidnightSuns', { done: 14_600_000_000, total: 53_200_000_000, state: 'Downloading', bucket: 'running', at: now });
  epic.opSamples.set('ns1:item1:MarvelMidnightSuns', [
    { t: now - 4000, done: 14_600_000_000 - 34_500_000 * 4 },
    { t: now, done: 14_600_000_000 },
  ]);
  const [item] = epic.items();
  assert.equal(item.done, 14_600_000_000);
  assert.equal(item.total, 53_200_000_000);
  assert.equal(item.speed, 34_500_000);
  assert.ok(Math.abs(item.eta - 1119) <= 2, `eta ${item.eta}`);
  // The Install API is read from api.json and only ever asked on loopback,
  // with the machine secret in its header and nowhere else.
  const dir = await mkdtemp(join(tmpdir(), 'epic-api-'));
  await mkdir(join(dir, 'com.epicgames.eglv2'), { recursive: true });
  await writeFile(join(dir, 'com.epicgames.eglv2', 'api.json'), JSON.stringify({ version: '1', machineSecret: 'f'.repeat(64), port: 45678 }));
  const oldLocal = process.env.LOCALAPPDATA;
  const oldFetch = globalThis.fetch;
  let asked = null;
  process.env.LOCALAPPDATA = dir;
  globalThis.fetch = async (url, opts) => {
    asked = { url, header: opts.headers['x-epic-machine-secret'] };
    return {
      ok: true,
      json: async () => ({
        running: [{
          request: { body: { actions: [{ type: 'InstallOrUpdate', sandboxId: 'ns1', itemId: 'item1', artifactId: 'a'.repeat(32) }] } },
          progress: { bpsOngoingStats: { state: 'Downloading', updateProgress: 0.27, downloadSize: 53_200_000_000, downloadedBytes: 15_000_000_000 } },
        }],
        queued: [],
        suspended: [],
      }),
    };
  };
  try {
    await epic.sampleOperations();
  } finally {
    globalThis.fetch = oldFetch;
    if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocal;
  }
  assert.equal(asked.url, 'http://127.0.0.1:45678/api/v1/installation/operations');
  assert.equal(asked.header, 'f'.repeat(64));
  assert.equal(epic.ops.get('ns1:item1:MarvelMidnightSuns').done, 15_000_000_000);
  // Counters sum every process with the name: growth in the second
  // process counts even when the first is the biggest and idle.
  const lists = [
    [{ pid: 10, other: 9_000_000_000, write: 0, read: 0 }, { pid: 11, other: 100, write: 0, read: 0 }],
    [{ pid: 10, other: 9_000_000_000, write: 0, read: 0 }, { pid: 11, other: 100 + 34_500_000, write: 0, read: 0 }],
  ];
  epic.system = { available: () => true, request: async () => lists.shift() };
  await epic.sampleIo();
  const before = epic.io.other;
  await epic.sampleIo();
  assert.equal(epic.io.other - before, 34_500_000);
  // Steam: same summing, and counters crawling far under the rate Steam
  // logs hand the speed and the count over to Steam's own rate.
  // steamdownloads.js reaches for Electron's shell at load; stub it here.
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (name, ...rest) {
    if (name === 'electron') return { shell: { openExternal: async () => {} } };
    return load.call(this, name, ...rest);
  };
  let SteamDownloads;
  try {
    ({ SteamDownloads } = require('../main/steamdownloads.js'));
  } finally {
    Module._load = load;
  }
  const steamLists = [
    [{ pid: 20, other: 5_000_000_000, write: 0, read: 0 }, { pid: 21, other: 0, write: 0, read: 0 }],
    [{ pid: 20, other: 5_000_000_000, write: 0, read: 0 }, { pid: 21, other: 20_000_000, write: 0, read: 0 }],
  ];
  const steam = new SteamDownloads({
    library: { games: [{ id: 'steam-123', name: 'Game', source: 'steam', steamAppId: '123' }] },
    system: { available: () => true, request: async () => steamLists.shift() || steamLists[0] },
    monitor: { procNames: new Map([['steam', [20]]]) },
    settings: { data: {} },
    send: () => {},
  });
  await steam.sampleIo();
  const steamBefore = steam.io.other;
  await steam.sampleIo();
  assert.equal(steam.io.other - steamBefore, 20_000_000);
  const t0 = Date.now();
  steam.apps.set('123', { appid: '123', name: 'Game', flags: 2 | 256 | 1024, toDownload: 40_000_000_000, downloaded: 13_000_000_000, toStage: 0, staged: 0, result: 0, mtime: t0 });
  steam.logs.set('123', {
    state: new Set(), update: new Set(['Running Update', 'Downloading']), steps: new Set(['Downloading']), at: t0,
    started: { done: 10_000_000_000, total: 40_000_000_000, staged: 0, stageTotal: 0, at: t0 - 100_000 },
  });
  steam.rate = { bps: 30_000_000, at: t0 };
  steam.io = { t: t0, pid: 1, other: steam.io.other, write: 0, read: 0 };
  steam.ioSpeed = 200_000; // the crawling counter
  const [sItem] = steam.items();
  assert.equal(sItem.status, 'downloading');
  assert.equal(sItem.speed, 30_000_000);
  assert.equal(sItem.done, 13_000_000_000); // exact manifest count, never estimated ahead (2026-12-25)
  // Both Rust backends carry the same fixes, and speed is MB/s.
  const epicRs = await read('src-tauri/src/epicdownloads.rs');
  assert.match(epicRs, /api\.json/);
  assert.match(epicRs, /x-epic-machine-secret/);
  assert.match(epicRs, /downloadedBytes/);
  assert.match(epicRs, /io_virtual/);
  const steamRs = await read('src-tauri/src/steamdownloads.rs');
  assert.match(steamRs, /io_virtual/);
  assert.match(steamRs, /log_rate \* 0\.65/);
  const { fmtSpeed, fmtDownloadBytes, infoLine } = await import('../renderer/js/ui/downloads.js');
  assert.equal(fmtSpeed(34_500_000), '34,5 MB/s');
  // Sizes in the binary GB both stores count (V64: his LEGO photos —
  // Epic 12,4/37,0, launcher decimal read 13,5/39,7, exactly 2^30/1e9).
  assert.equal(fmtDownloadBytes(37 * 1024 ** 3, 'epic'), '37,0 GB');
  assert.equal(fmtDownloadBytes(12.4 * 1024 ** 3, 'epic'), '12,4 GB');
  assert.equal(fmtDownloadBytes(37 * 1024 ** 3, 'steam'), '37,0 GB');
  assert.match(infoLine({ source: 'epic', status: 'downloading', total: 37 * 1024 ** 3, done: 12.4 * 1024 ** 3, speed: 34_500_000, eta: 1119 }), /^33% · 12,4 GB\/37,0 GB · 34,5 MB\/s/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.51.0'), /Novidades da V51/);
  assert.match(releaseNotes('2.51.0'), /Números de download batendo com a loja/);
});

test('epic games uninstall from the launcher only with a matching Epic record and a safe folder', async () => {
  const { createRequire } = await import('node:module');
  const { planEpicUninstall, filterInstallations, epicRunningFromTasklist, epicBusyItem } = createRequire(import.meta.url)('../main/epicuninstall.js');
  document.getElementById = document.getElementById || (() => null);
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  const { offersDelete } = await import('../renderer/js/views/storage.js');
  // The menu offers it for an installed Epic game (both interface modes share
  // the menu), never for one that isn't installed.
  assert.equal(offersDelete({ source: 'epic', installed: true }), true);
  assert.equal(offersDelete({ source: 'epic', installed: false }), false);

  const guard = ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData', 'C:\\Users\\Edley', 'D:\\Games'];
  const insideGuard = ['C:\\Windows', 'C:\\ProgramData', 'C:\\Users\\Edley\\Documents', 'C:\\Users\\Edley\\AppData'];
  const game = { id: 'epic-GameApp', name: 'Jogo', source: 'epic', installDir: 'D:\\Epic Games\\Jogo', launch: { type: 'uri', target: 'com.epicgames.launcher://apps/ns%3Aitem1%3AGameApp?action=launch' } };
  const manifest = (loc, extra = {}) => ({ file: 'C:\\ProgramData\\Epic\\Manifests\\a.item', appName: 'GameApp', mainGameAppName: '', installLocation: loc, ...extra });
  const plan = (over = {}) => planEpicUninstall({ game, manifests: [], v2: [], guard, insideGuard, others: [], ...over });

  // A matching classic manifest: the folder and the manifest go together.
  const ok = plan({ manifests: [manifest('d:\\epic games\\jogo\\')] });
  assert.equal(ok.ok, true);
  assert.equal(ok.root, 'D:\\Epic Games\\Jogo');
  assert.deepEqual(ok.manifestFiles, ['C:\\ProgramData\\Epic\\Manifests\\a.item']);
  // The new launcher's entry alone is proof too; its line is filtered out
  // and every other line (header included) stays verbatim.
  const v2 = [{ installationId: 'inst1', artifactId: 'GameApp', dir: 'D:\\Epic Games\\Jogo', complete: true, parentInstallationId: '' }];
  assert.deepEqual(plan({ v2 }).v2Ids, ['inst1']);
  const filtered = filterInstallations('{"header":1}\n{"installationId":"inst1"}\nnot json\n{"installationId":"keep"}\n', ['inst1']);
  assert.equal(filtered.removed, 1);
  assert.match(filtered.text, /header/);
  assert.match(filtered.text, /not json/);
  assert.match(filtered.text, /keep/);
  assert.doesNotMatch(filtered.text, /inst1/);
  // Legendary's own install record is proof when it names the same folder,
  // whoever starts the game now.
  assert.equal(plan({ legendaryPath: 'D:\\Epic Games\\Jogo' }).ok, true);
  assert.equal(plan({ legendaryPath: 'D:\\Epic Games\\Jogo' }).legendary, true);
  assert.equal(plan({ legendaryPath: 'E:\\Outro\\Jogo' }).reason, 'epic-mismatch');
  // A record under an edition alias naming this folder and this exact game,
  // and a new-launcher entry naming the catalog item, are proof too.
  const alias = manifest(game.installDir, { file: 'alias.item', appName: 'GameAppEdition', displayName: 'Jogo', categories: ['games'] });
  assert.equal(plan({ manifests: [alias] }).ok, true);
  const v2Item = [{ installationId: 'inst2', artifactId: 'hash-xyz', itemId: 'item1', dir: game.installDir, complete: true, parentInstallationId: '' }];
  assert.deepEqual(plan({ v2: v2Item }).v2Ids, ['inst2']);

  // No record at all, but the folder is clearly the game's own: only the
  // folder goes, as an orphan. A folder that could be anything refuses.
  assert.equal(plan().ok, true);
  assert.equal(plan().orphan, true);
  assert.deepEqual(plan().manifestFiles, []);
  assert.equal(plan({ game: { ...game, name: 'Outro Jogo', installDir: 'D:\\Pasta\\Coisa' } }).reason, 'epic-no-manifest');
  // Refusals, never forced: a record naming another folder, the library
  // folder itself, a drive root, where saves live, a shared folder.
  assert.equal(plan({ manifests: [manifest('E:\\Outro\\Jogo')] }).reason, 'epic-mismatch');
  for (const dir of ['D:\\Epic Games', 'D:\\', 'C:\\Users\\Edley\\Documents\\Jogo', 'C:\\Users\\Edley\\AppData\\Local\\Jogo', 'C:\\Program Files', 'relative\\Jogo']) {
    const g = { ...game, installDir: dir };
    assert.equal(plan({ game: g, manifests: [manifest(dir)] }).reason, 'epic-path', dir);
  }
  assert.equal(plan({ manifests: [manifest(game.installDir)], others: ['D:\\Epic Games\\Jogo\\Outro\\jogo.exe'] }).reason, 'shared');
  assert.equal(plan({ manifests: [manifest(game.installDir)], others: ['D:\\Epic Games\\Jogo'] }).reason, 'shared');
  // A DLC record inside the folder goes with it; a DLC folder outside is
  // only taken when it passes the same checks.
  const dlcInside = manifest('D:\\Epic Games\\Jogo\\DLC', { file: 'dlc.item', appName: 'GameDlc', mainGameAppName: 'GameApp' });
  const withDlc = plan({ manifests: [manifest(game.installDir), dlcInside] });
  assert.equal(withDlc.ok, true);
  assert.deepEqual(withDlc.extraRoots, []);
  assert.deepEqual(withDlc.manifestFiles.length, 2);
  const dlcOutside = manifest('D:\\Epic Games\\JogoDLC', { file: 'dlc.item', appName: 'GameDlc', mainGameAppName: 'GameApp' });
  assert.deepEqual(plan({ manifests: [manifest(game.installDir), dlcOutside] }).extraRoots, ['D:\\Epic Games\\JogoDLC']);
  const dlcUnsafe = manifest('C:\\Users\\Edley\\Documents', { file: 'dlc.item', appName: 'GameDlc', mainGameAppName: 'GameApp' });
  assert.equal(plan({ manifests: [manifest(game.installDir), dlcUnsafe] }).reason, 'epic-path');

  // Epic open, and a download of the game under way, are both detected.
  assert.equal(epicRunningFromTasklist('EpicGamesLauncher.exe 123 Console\n'), true);
  assert.equal(epicRunningFromTasklist('notepicgameslauncher.exe 123 Console\n'), false);
  assert.ok(epicBusyItem([{ gameId: game.id, status: 'downloading' }], game.id));
  assert.ok(epicBusyItem([{ gameId: game.id, status: 'paused' }], game.id));
  assert.equal(epicBusyItem([{ gameId: game.id, status: 'available' }], game.id), undefined);
});

test('V52: free-game countdown, fuller stores, Epic numbers, pt notes', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const store = await read('../renderer/js/views/store.js');
  // Countdown helpers and free beating Coming Soon.
  assert.match(store, /export function countdownText/);
  assert.match(store, /export function freeCountdownText/);
  assert.match(store, /data-free-/);
  // Fuller rows both stores.
  assert.match(store, /Big Discounts/);
  assert.match(store, /'Coming Soon', 'upcoming'/);
  assert.match(store, /More Deals/);
  assert.match(store, /1695/);
  // Backend contract.
  const epic = await read('../src-tauri/src/epicstore.rs');
  assert.match(epic, /freeUntil/);
  assert.match(epic, /"upcoming"/);
  assert.match(epic, /Epic Dev Test Account/);
  // Epic download matching no longer requires itemId (the V51 TV miss).
  const dl = await read('../src-tauri/src/epicdownloads.rs');
  assert.doesNotMatch(dl, /Some\(item\)\) = \(a\["sandboxId"\]/);
  const dljs = await read('../main/epicdownloads.js');
  assert.doesNotMatch(dljs, /!a\.sandboxId \|\| !a\.itemId/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.52.0'), /Novidades da V52/);
  assert.match(releaseNotes('2.52.0'), /cronômetro/);
  assert.match(releaseNotes('2.52.0'), /Desinstalar jogos da Epic/);
  assert.doesNotMatch(releaseNotes('2.52.0'), /The Free Game|Fuller Stores|Uninstall Epic/);
});

test('V53: duplicate installs never block each other, local folders delete', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { sameInstall, duplicateGames, distinctOtherPaths, planPcUninstall } = req('../main/storageplan.js');
  const { planEpicUninstall } = req('../main/epicuninstall.js');
  const guard = ['C:\\Windows', 'C:\\Program Files', 'C:\\Users\\Edley', 'D:\\Jogos'];
  const insideGuard = ['C:\\Windows', 'C:\\ProgramData', 'C:\\Users\\Edley\\Documents', 'C:\\Users\\Edley\\AppData'];
  // The two Limbos from the TV photo: PC + Epic, one install.
  const limboPc = { id: 'dir-limbo', name: 'Limbo', source: 'folder', installDir: 'D:\\Epic Games\\Limbo', exe: 'D:\\Epic Games\\Limbo\\Limbo.exe' };
  const limboEpic = { id: 'epic-Limbo', name: 'Limbo', source: 'epic', installDir: 'D:\\Epic Games\\Limbo', exe: 'D:\\Epic Games\\Limbo\\Limbo.exe', launch: { type: 'uri' } };
  const games = [limboPc, limboEpic];
  assert.equal(sameInstall(limboPc, limboEpic), true);
  assert.deepEqual(duplicateGames(limboPc, games).map((g) => g.id), ['epic-Limbo']);
  assert.deepEqual(duplicateGames(limboEpic, games).map((g) => g.id), ['dir-limbo']);
  assert.deepEqual(distinctOtherPaths(limboEpic, games), []);
  const limboPlan = planEpicUninstall({
    game: limboEpic,
    manifests: [{ file: 'a.item', appName: 'Limbo', mainGameAppName: '', installLocation: 'D:\\Epic Games\\Limbo', displayName: 'Limbo', categories: ['games'] }],
    v2: [],
    guard,
    insideGuard,
    others: distinctOtherPaths(limboEpic, games),
  });
  assert.equal(limboPlan.ok, true);
  // God of War (local/pirated, abbreviated folder inside the games folder).
  const gow = { id: 'manual-gow', name: 'God of War Ragnarok', source: 'manual', exe: 'D:\\Jogos\\GoWR\\GoWR.exe', launch: { type: 'exe', target: 'D:\\Jogos\\GoWR\\GoWR.exe' } };
  const gowPlan = planPcUninstall({ game: gow, games: [gow], guard, insideGuard: ['C:\\Windows', 'C:\\ProgramData'] });
  assert.equal(gowPlan.ok, true);
  assert.equal(gowPlan.root, 'D:\\Jogos\\GoWR');
  // A broader named folder holding a different game is skipped for the
  // narrower own folder instead of refusing.
  const nested = { id: 'manual-gow2', name: 'God of War Ragnarok', source: 'manual', exe: 'D:\\God of War\\God of War Ragnarok\\GoWR.exe', launch: { type: 'exe', target: 'D:\\God of War\\God of War Ragnarok\\GoWR.exe' } };
  const other = { id: 'manual-gow2018', name: 'God of War', source: 'manual', installDir: 'D:\\God of War\\God of War 2018', exe: 'D:\\God of War\\God of War 2018\\GoW.exe' };
  const nestedPlan = planPcUninstall({ game: nested, games: [nested, other], guard, insideGuard: [] });
  assert.equal(nestedPlan.ok, true);
  assert.equal(nestedPlan.root, 'D:\\God of War\\God of War Ragnarok');
  // Midnight Suns duplicated as PC + Epic: the PC entry's folder is the
  // Epic install, so neither is "folder not clear" / "shared".
  const msPc = { id: 'dir-ms', name: 'midnightsuns', source: 'folder', installDir: 'D:\\Epic Games\\midnightsuns', exe: 'D:\\Epic Games\\midnightsuns\\MidnightSuns.exe' };
  const msEpic = { id: 'epic-MidnightSuns', name: "Marvel's Midnight Suns", source: 'epic', installDir: 'D:\\Epic Games\\midnightsuns', exe: 'D:\\Epic Games\\midnightsuns\\MidnightSuns.exe', launch: { type: 'uri' } };
  assert.equal(sameInstall(msPc, msEpic), true);
  assert.deepEqual(distinctOtherPaths(msEpic, [msPc, msEpic]), []);
  // Hot Wheels: Epic entry, no record found, folder clearly its own.
  const hw = { id: 'epic-HotWheels', name: 'HOT WHEELS UNLEASHED', source: 'epic', installDir: 'D:\\Epic Games\\HOTWHEELSUNLEASHED', exe: 'D:\\Epic Games\\HOTWHEELSUNLEASHED\\HotWheels.exe', launch: { type: 'uri' } };
  const hwPlan = planEpicUninstall({ game: hw, manifests: [], v2: [], guard, insideGuard, others: [] });
  assert.equal(hwPlan.ok, true);
  assert.equal(hwPlan.orphan, true);
  // An emulator shared by ROMs is never one game's folder.
  const rom = { id: 'manual-rom', name: 'Jogo PS2', source: 'manual', exe: 'D:\\Emuladores\\PCSX2\\pcsx2.exe', launch: { type: 'exe', target: 'D:\\Emuladores\\PCSX2\\pcsx2.exe', args: '"D:\\ROMs\\jogo.iso"' } };
  const rom2 = { id: 'manual-rom2', name: 'Outro PS2', source: 'manual', exe: 'D:\\Emuladores\\PCSX2\\pcsx2.exe', launch: { type: 'exe', target: 'D:\\Emuladores\\PCSX2\\pcsx2.exe', args: '"D:\\ROMs\\outro.iso"' } };
  assert.equal(planPcUninstall({ game: rom, games: [rom, rom2], guard, insideGuard: [] }).reason, 'shared');
  // Both backends carry the duplicate routing and the orphan path.
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const storageRs = await read('../src-tauri/src/storage.rs');
  assert.match(storageRs, /fn same_install/);
  assert.match(storageRs, /fn plan_pc_uninstall/);
  assert.match(storageRs, /orphan: true/);
  assert.match(storageRs, /import-scan/);
  const storageJs = await read('../main/storage.js');
  assert.match(storageJs, /duplicateGames/);
  assert.match(storageJs, /deleteKind/);
  const view = await read('../renderer/js/views/storage.js');
  assert.match(view, /g\.orphan/);
  assert.match(view, /uniqueInstalls/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.53.0'), /Novidades da V53/);
  assert.match(releaseNotes('2.53.0'), /Limbo/);
  assert.doesNotMatch(releaseNotes('2.53.0'), /Duplicate Entries|Local Games Delete/);
});

test('V53: trailer volume on up/down, kept in settings', async () => {
  const { trailerVolumeStep } = await import('../renderer/js/ui/gamevideo.js');
  assert.equal(trailerVolumeStep(100, 10), 100);
  assert.equal(trailerVolumeStep(100, -10), 90);
  assert.equal(trailerVolumeStep(0, -10), 0);
  assert.equal(trailerVolumeStep(undefined, 0), 100);
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const gv = await read('../renderer/js/ui/gamevideo.js');
  assert.match(gv, /action === 'up'\) adjustVolume\(10\)/);
  assert.match(gv, /action === 'down'\) adjustVolume\(-10\)/);
  assert.match(gv, /action === 'left'\) nav\.move\(-1\)/);
  assert.match(gv, /video\.volume = volume \/ 100/);
  assert.match(gv, /setSetting\('trailerVolume', volume\)/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal(defaults.trailerVolume, 100);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /key: 'trailerVolume', label: 'Trailer Volume'/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.53.0'), /Volume do trailer na seta pra cima e pra baixo/);
});

test('V53: take off Home Screen keeps the collection, Hide Game goes to Hidden', async () => {
  const { state, homeGames } = await import('../renderer/js/state.js');
  const { LibraryView } = await import('../renderer/js/views/library.js');
  const keep = state.games;
  const keepSettings = state.settings;
  try {
    state.settings = { ...keepSettings, homeCount: 12, homeSort: 'name' };
    state.games = [
      { id: 'normal', name: 'Normal', category: 'game', source: 'pc', installed: true },
      { id: 'off', name: 'Off Home', category: 'game', source: 'epic', installed: true, offHome: true },
      { id: 'hid', name: 'Hidden One', category: 'game', source: 'pc', installed: true, hidden: true, favorite: true },
    ];
    assert.deepEqual(homeGames('game').map((g) => g.id), ['normal']);
    const lib = Object.create(LibraryView.prototype);
    lib.sort = 'name'; lib.source = 'all'; lib.installFilter = 'all';
    assert.deepEqual(lib.list('game').map((g) => g.id), ['normal', 'off']);
    assert.deepEqual(lib.list('hidden').map((g) => g.id), ['hid']);
    assert.deepEqual(lib.list('favorites').map((g) => g.id), []);
  } finally {
    state.games = keep;
    state.settings = keepSettings;
  }
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const actions = await read('../renderer/js/ui/gameactions.js');
  assert.match(actions, /'Take off Home Screen'/);
  assert.match(actions, /'Hide Game'/);
  assert.match(actions, /offHome: true, homePin: false/);
  assert.match(actions, /homePin: true, hidden: false, offHome: false/);
  assert.match(await read('../main/library.js'), /'hidden', 'offHome', 'homePin'/);
  assert.match(await read('../src-tauri/src/library.rs'), /"hidden", "offHome", "homePin"/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.53.0'), /Tirar da tela inicial, sem ocultar/);
});

test('V53: quick menu Sound puts Volume and Mute on top', async () => {
  const { readFile } = await import('node:fs/promises');
  const qm = await readFile(new URL('../renderer/js/views/quickmenu.js', import.meta.url), 'utf8');
  const panel = qm.slice(qm.indexOf('soundPanel()'));
  const order = ["label: 'Volume'", "label: 'Mute'", "label: 'Output Device'", "label: 'Input Device'", "label: 'Sound Effects'", "label: 'Interface Volume'"];
  const at = order.map((x) => panel.indexOf(x));
  assert.ok(at.every((v) => v >= 0), at.join(','));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.53.0'), /Volume e Silenciar no topo do Som/);
});

test('V54: Downloads screen like Epic, top-bar button while downloading', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Epic written bytes + write speed ride along only when reported.
  const { EpicDownloads } = require('../main/epicdownloads.js');
  const now = Date.now();
  const epic = new EpicDownloads({
    library: { games: [{ id: 'epic-PUBG', name: 'PUBG: BATTLEGROUNDS', installed: false }] },
    system: { available: () => false, request: async () => [] },
    monitor: { procNames: new Map([['epicgameslauncher', [1]]]) },
    send: () => {},
    state: () => ({}),
  });
  epic.log = 'log';
  epic.products.set('ns:item:PUBG', { state: 'Installing', total: 51_100_000_000, install: true, preparedAt: now, attempt: '', since: now });
  epic.writeSpeed = 15_900_000;
  epic.ops.set('ns:item:PUBG', { done: 1_100_000_000, total: 51_100_000_000, written: 1_300_000_000, writeTotal: 57_200_000_000, state: 'Downloading', bucket: 'running', at: now });
  const [item] = epic.items();
  assert.equal(item.staged, 1_300_000_000);
  assert.equal(item.stageTotal, 57_200_000_000);
  assert.equal(item.writeSpeed, 15_900_000);
  // No written bytes reported: zeroes, so the screen hides the line.
  epic.ops.set('ns:item:PUBG', { done: 1_100_000_000, total: 51_100_000_000, state: 'Downloading', bucket: 'running', at: now });
  assert.equal(epic.items()[0].stageTotal, 0);
  // Both backends carry writeSpeed; Rust mirrors the written bytes.
  for (const f of ['../main/steamdownloads.js', '../src-tauri/src/steamdownloads.rs', '../src-tauri/src/epicdownloads.rs']) {
    assert.match(await read(f), /writeSpeed/, f);
  }
  assert.match(await read('../src-tauri/src/epicdownloads.rs'), /written_of/);
  // The screen: big card, round buttons, graph, queue, drives.
  const view = await read('../renderer/js/views/downloads.js');
  // The speed graph is Epic's wave: smooth filled curves following
  // Baixar/Escrever, sampled even while the screen is closed so the
  // wave is already there when it opens (Edley, 2026-12-20).
  for (const needle of ['sampleHistory', 'bezierCurveTo', 'dl-card-cover']) {
    assert.ok(view.includes(needle), needle);
  }
  for (const needle of ['dl-card', 'dl-round', 'dl-graph', 'dl-queue-title', 'paintStorage', "t('Download complete')", "t('Written to disk')", "t('Write')", 'In Queue']) {
    assert.ok(view.includes(needle), needle);
  }
  // Top-bar button: only while downloading, gone when it finishes,
  // opens the Downloads screen on that game.
  const home = await read('../renderer/js/views/home.js');
  assert.match(home, /updateDownloadsBtn\(\)/);
  assert.match(home, /\['downloading', 'installing', 'starting', 'queued'\]/);
  assert.match(home, /btn\.hidden = !shown/);
  assert.match(home, /router\.open\('downloads'/);
  // PUBG on the TV (2026-12-25): launcher showed 44,5/47,3 GB while
  // Steam showed 43,0/47,3 — the I/O estimate ran ahead and the
  // never-backwards lock kept it there. The GB shown are now Steam's
  // exact manifest counters, whatever the process counters say.
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (name, ...rest) {
    if (name === 'electron') return { shell: { openExternal: async () => {} } };
    return load.call(this, name, ...rest);
  };
  let SteamDownloads;
  try {
    ({ SteamDownloads } = require('../main/steamdownloads.js'));
  } finally {
    Module._load = load;
  }
  const t0 = Date.now();
  const steam = new SteamDownloads({
    library: { games: [] },
    system: { available: () => true, request: async () => [] },
    monitor: { procNames: new Map([['steam', [1]]]) },
    settings: { data: {} },
    send: () => {},
  });
  steam.apps.set('578080', { appid: '578080', name: 'PUBG', flags: 2 | 256 | 1024, toDownload: Math.round(47.3 * 1024 ** 3), downloaded: Math.round(43.0 * 1024 ** 3), toStage: Math.round(49.3 * 1024 ** 3), staged: Math.round(42.9 * 1024 ** 3), result: 0, mtime: t0 });
  steam.logs.set('578080', {
    state: new Set(), update: new Set(['Running Update', 'Downloading']), steps: new Set(['Downloading']), at: t0,
    started: { done: 0, total: Math.round(47.3 * 1024 ** 3), staged: 0, stageTotal: 0, at: t0 - 350_000 },
  });
  steam.live.set('578080', { done: Math.round(44.5 * 1024 ** 3), staged: Math.round(44.2 * 1024 ** 3), other: 0, write: 0, pid: 1, t: t0 - 350_000 });
  steam.rate = { bps: 29_300_000, at: t0 };
  steam.io = { t: t0, pid: 1, other: 5_500_000_000, write: 0, read: 0 };
  steam.ioSpeed = 15_600_000;
  steam.ioWriteSpeed = 1_600_000;
  let [pubg] = steam.items();
  assert.equal(pubg.done, Math.round(43.0 * 1024 ** 3));
  assert.equal(pubg.staged, Math.round(42.9 * 1024 ** 3));
  // Units match each store side by side: Steam and Epic both count
  // binary GB (V64); the Electron Steam item carries its source too.
  assert.equal(pubg.source, 'steam');
  const dlUi = await read('../renderer/js/ui/downloads.js');
  assert.match(dlUi, /source === 'steam' \|\| source === 'epic' \|\| source === 'binary'/);
  assert.match(dlUi, /1024 \*\* 3/);
  assert.equal((51_100_000_000 / 1024 ** 3).toFixed(1), '47.6');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.54.0'), /Novidades da V54/);
  assert.match(releaseNotes('2.54.0'), /Tela de downloads igual à da Epic/);
  assert.match(releaseNotes('2.54.0'), /Botão de downloads lá em cima/);
  assert.match(releaseNotes('2.54.0'), /Número do download para de pular/);
  assert.doesNotMatch(releaseNotes('2.54.0'), /Downloads Screen|Downloads Button|Download Numbers/);
});

test('V55: resuming a paused Steam download clears the paused mark; less delay', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const steamJs = await read('../main/steamdownloads.js');
  const steamRs = await read('../src-tauri/src/steamdownloads.rs');
  const epicJs = await read('../main/epicdownloads.js');
  const epicRs = await read('../src-tauri/src/epicdownloads.rs');
  // PUBG on the TV (2026-12-20): pause here paused in Steam, resume
  // here restarted Steam and stayed paused at 81%, then the toast
  // "Steam didn't start the update" with an English body. Resume must
  // clear Update Paused (512), the mirror of pause setting it, in both
  // backends, and a paused game must not take the validate shortcut.
  assert.match(steamJs, /\(Number\(m\[2\]\) & ~S\.updatePaused\) \| S\.updateRequired \| S\.updateStarted/);
  assert.match(steamRs, /\(old & !UPDATE_PAUSED\) \| UPDATE_REQUIRED \| UPDATE_STARTED/);
  assert.match(steamJs, /a\.onDisk < QUICK_UPDATE_MIN && !\(a\.flags & S\.updatePaused\)/);
  assert.match(steamRs, /a\.on_disk < QUICK_UPDATE_MIN && a\.flags & UPDATE_PAUSED == 0/);
  // The flags arithmetic itself: paused+started+required+installed
  // (512+1024+2+4) resumes to required+started+installed (2+1024+4),
  // the state an install manifest is written in (1026 + installed).
  assert.equal(((512 | 1024 | 2 | 4) & ~512) | 2 | 1024, 1030);
  // The toast body is a template with vars, translated in pt, and the
  // toast + notifications panel fill the vars instead of showing the
  // raw English with the game's name glued on.
  for (const src of [steamJs, steamRs]) {
    assert.match(src, /\{name\} · Open Steam › Downloads to start it\./);
    assert.match(src, /bodyVars/);
  }
  assert.match(await read('../renderer/js/locales/pt.js'), /"\{name\} · Open Steam › Downloads to start it\.": "\{name\} · Abra a Steam › Downloads para começar\."/);
  assert.match(await read('../renderer/js/ui/toast.js'), /t\(sub, subVars\)/);
  assert.match(await read('../renderer/js/views/quickmenu.js'), /t\(n\.body, n\.bodyVars\)/);
  // Less delay (his other report): twice-a-second refresh while a
  // download runs, shorter speed windows, sooner change detection,
  // and speed/staged changes publish instead of waiting for the count.
  for (const src of [steamJs, steamRs]) {
    assert.match(src, /FAST_POLL(?:: u64)? = 1000/);
    assert.match(src, /PUBLISH_MS(?:: u64)? = 500/);
    assert.match(src, /now\.t - x\.t <= 2500/);
  }
  for (const src of [epicJs, epicRs]) {
    assert.match(src, /BUSY_POLL(?:: u64)? = 500/);
    assert.match(src, /now(?:\.t)? - x\.(?:t|0) <= 3000/);
  }
  assert.match(steamJs, /Math\.round\(\(i\.speed \|\| 0\) \/ 1e5\)/);
  assert.match(epicJs, /Math\.round\(\(i\.speed \|\| 0\) \/ 1e5\)/);
  assert.match(await read('../renderer/js/views/downloads.js'), /now - hist\[hist\.length - 1\]\.t >= 450/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.55.0'), /Novidades da V55/);
  assert.match(releaseNotes('2.55.0'), /Retomar download da Steam funciona/);
  assert.match(releaseNotes('2.55.0'), /Números de download com menos atraso/);
  assert.doesNotMatch(releaseNotes('2.55.0'), /Resuming a Steam|Download Numbers With/);
});

test('V56: resuming a paused fresh install takes the restart route, not validate', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const steamJs = await read('../main/steamdownloads.js');
  const steamRs = await read('../src-tauri/src/steamdownloads.rs');
  // PUBG on the TV again (2026-12-20, V55): Steam closed, resume here
  // started Steam, stayed "Pausado 81%", toast in Portuguese now. The
  // V55 paused-mark clearing never ran: PUBG is a fresh install, and
  // a game still installing has no FullyInstalled mark (1026 while
  // downloading, 1538 paused), so updateByRestart's installed gate
  // refused and update() fell back to steam://validate, which does
  // nothing for a paused install. The gate now also lets an install
  // or update already started/paused through, in both backends.
  assert.match(steamJs, /!\(a\.flags & S\.installed\) && !\(a\.flags & \(S\.updatePaused \| S\.updateStarted\)\)/);
  assert.match(steamRs, /a\.flags & INSTALLED == 0 && a\.flags & \(UPDATE_PAUSED \| UPDATE_STARTED\) == 0/);
  assert.doesNotMatch(steamJs, /if \(!a \|\| !\(a\.flags & S\.installed\)/);
  assert.doesNotMatch(steamRs, /if a\.flags & INSTALLED == 0 \|\|/);
  // The flags arithmetic for the paused install: 1538 resumes to
  // 1026, the state Steam downloads an install from.
  assert.equal(((1026 | 512) & ~512) | 2 | 1024, 1026);
  // After Steam starts, an install under way is told to carry on now
  // (steam://install, the installTo nudge), not left to the schedule.
  for (const src of [steamJs, steamRs]) {
    assert.match(src, /steam:\/\/install\/\$?\{appid\}/);
  }
  // And the button recognises a download already under way: it says
  // Resume Download (never Download as if from zero) on the game
  // page, in Options, in the store and on the Downloads screen, and
  // opening the game resumes instead of reinstalling.
  const dlUi = await read('../renderer/js/ui/downloads.js');
  assert.match(dlUi, /export const resumable = \(d\) => !!d && \(d\.status === 'paused'/);
  for (const f of ['../renderer/js/ui/gamehub.js', '../renderer/js/ui/gameactions.js', '../renderer/js/views/store.js', '../renderer/js/views/downloads.js']) {
    assert.match(await read(f), /'Resume Download'/, f);
  }
  assert.match(await read('../renderer/js/ui/gameactions.js'), /resumable\(downloadFor\(game\)\) \? startUpdate\(game\) : startInstall\(game\)/);
  assert.match(await read('../renderer/js/locales/pt.js'), /"Resume Download": "Retomar download"/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.56.0'), /Novidades da V56/);
  // Epic too (Edley asked whether all of this serves Epic): Resume
  // Download sends Epic's own action=install link for that game, which
  // starts Epic if closed and resumes the paused download where it
  // stopped — not just opening Epic's window. Installed Epic games
  // carry epicInstall now, in both scanners.
  assert.match(dlUi, /game\.epicInstall/);
  assert.match(dlUi, /api\.openExternal\(uri\)/);
  assert.match(await read('../main/scanner.js'), /epicInstall: epicInstallUri\(namespace, itemId, appName\)/);
  assert.match(await read('../src-tauri/src/scanner.rs'), /"epicInstall": epic_install_uri\(e\.namespace, e\.item_id, e\.app_name\)/);
  // Cancelling an Epic download goes through Epic's loopback Install
  // API (DELETE /operations/{id}, progress preserved) in both
  // backends; pausing has no route there and opens Epic instead.
  const epicDlJs = await read('../main/epicdownloads.js');
  const epicDlRs = await read('../src-tauri/src/epicdownloads.rs');
  assert.match(epicDlJs, /method: 'DELETE'/);
  assert.match(epicDlRs, /\.delete\(&url\)/);
  assert.match(epicDlJs, /epicOp/);
  assert.match(epicDlRs, /"epicOp"/);
  assert.match(await read('../renderer/js/views/downloads.js'), /epicLauncherOf\(d\) && \(e\.action === 'pause' \|\| !d\.epicOp\)/);
  assert.match(releaseNotes('2.56.0'), /Retomar download da Epic também funciona/);
  assert.match(releaseNotes('2.56.0'), /Retomar instalação pausada da Steam funciona/);
  assert.doesNotMatch(releaseNotes('2.56.0'), /Resuming a Paused|still installing/);
});

test('V57: controllers, exact GB, download button, pause while playing, storage center', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /Turn Off Controller/);
  assert.match(quick, /Restart Controller/);
  assert.match(quick, /loadBluetooth\(\)/);
  const helper = await read('../main/native/syshelper.cs');
  assert.match(helper, /IOCTL_BTH_DISCONNECT_DEVICE|0x41000C/);
  assert.match(helper, /BluetoothSetServiceState/);
  const hub = await read('../renderer/js/ui/gamehub.js');
  assert.match(hub, /active-paused/);
  assert.match(hub, /openView\('downloads'\)/);
  const steamRs = await read('../src-tauri/src/steamdownloads.rs');
  assert.match(steamRs, /done = a\.downloaded;/);
  const perf = await read('../src-tauri/src/performance.rs');
  assert.match(perf, /pauseDownloadsWhilePlaying/);
  assert.match(perf, /downloadsResumedAfterGame/);
  const storage = await read('../renderer/js/views/storage.js');
  assert.match(storage, /Not Opened in 3\+ Months/);
  assert.match(storage, /staleText/);
  const pt = await read('../renderer/js/locales/pt.js');
  for (const needle of ['Desligar controle', 'Reiniciar controle', 'Pausar downloads ao jogar', 'Não abertos há 3+ meses']) {
    assert.ok(pt.includes(needle), needle);
  }
  // Restart focus: the claim keeps handing the page its focus past boot,
  // and the page asks for it back if the host says we are in front.
  const gamesRs = await read('../src-tauri/src/games.rs');
  assert.match(gamesRs, /something else took the foreground on purpose/);
  const input = await read('../renderer/js/input.js');
  assert.match(input, /lastFocusAsk/);
  assert.match(input, /state\.window\.focused === true/);
});

test('web screens: pointer always on show, every button named and working', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // The pointer is visible on the media/browser box (it was missing
  // there, so YouTube/YT Music/Browser showed no pointer at all), big
  // and high-contrast with a centre dot, above the page.
  const socialCss = await read('../renderer/css/social.css');
  assert.match(socialCss, /\.media-web-box\.pointing \.wp-cursor \{ opacity: 1; \}/);
  assert.match(socialCss, /\.media-hints\.hints/);
  const setupCss = await read('../renderer/css/setup.css');
  assert.match(setupCss, /\.wp-cursor::after/);
  assert.match(setupCss, /width: 4\.2rem/);
  // The in-page copy (the native page sits over the launcher's own
  // drawing) matches, and is put back if the page wipes it.
  const bridge = await read('../renderer/js/bridge.js');
  assert.match(bridge, /__ps5Pointer/);
  assert.match(bridge, /_cursorAtMs/);
  assert.match(bridge, /stale/);
  // Smooth, eased movement that never parks outside the page.
  const pointer = await read('../renderer/js/ui/webpointer.js');
  assert.match(pointer, /this\.vx \+=/);
  assert.match(pointer, /clamp\(this\.x, 2,/);
  assert.match(pointer, /scrollX\(dir\)/);
  // Shown before layout, it centres on the first sized frame instead
  // of parking in the top-left corner.
  assert.match(pointer, /this\.x === null && this\.box\.clientWidth\) this\.show\(\)/);
  // One shared command set, drawn complete in both hint bars.
  const controls = await read('../renderer/js/ui/webcontrols.js');
  for (const hint of ['Move pointer', 'Click', 'Navigate', 'Play / Pause', 'Search', 'Scroll', '−10s / +10s', 'Open (Enter)', 'Reload', 'Address', 'Previous / next page', 'Zoom', 'Enter', 'Back · hold to close']) {
    assert.ok(controls.includes(`'${hint}'`), hint);
  }
  assert.match(controls, /trackHistory/);
  assert.match(controls, /history\.back\(\)/);
  assert.match(controls, /mediaToggle/);
  assert.match(controls, /mediaSeek/);
  const media = await read('../renderer/js/ui/mediaweb.js');
  assert.match(media, /renderHints\(hints, MEDIA_HINTS\)/);
  assert.match(media, /pointer\.show\(\);/);
  assert.match(media, /ARROWS\[action\]/);
  assert.match(media, /action === 'x'[\s\S]*mediaToggle/);
  assert.match(media, /action === 'y'[\s\S]*keyboard\(\)/);
  assert.match(media, /mediaSeek\(web, action === 'l2' \? -10 : 10\)/);
  assert.match(media, /if \(!history\.back\(\)\) close\(\)/);
  assert.match(media, /web\.remove\(\); \/\/ the page is destroyed/);
  const browser = await read('../renderer/js/ui/browserweb.js');
  assert.match(browser, /renderHints\(hints, BROWSER_HINTS\)/);
  assert.match(browser, /pointer\.show\(\);/);
  // Cross always clicks where the pointer is: no bar-focus guessing.
  assert.doesNotMatch(browser, /pointer\.y < 40/);
  assert.doesNotMatch(browser, /FocusList/);
  assert.match(browser, /action === 'confirm'\) pointer\.click\(\)/);
  assert.match(browser, /pageReload\(web\)/);
  assert.match(browser, /setZoom\(zoom \+ 0\.1\)/);
  assert.match(browser, /history\.forward\(\)/);
  assert.match(browser, /browser-url/);
  // The pad's keys reach the page through a closed list in the backend.
  const webviewRs = await read('../src-tauri/src/webview.rs');
  assert.match(webviewRs, /fn key_event/);
  for (const key of ['"ArrowUp"', '"ArrowDown"', '"ArrowLeft"', '"ArrowRight"', '"Space"', '"Enter"']) {
    assert.ok(webviewRs.includes(key), key);
  }
  // Social/setup keep the same pointer (no forked behaviour).
  assert.match(await read('../renderer/js/ui/social.js'), /new WebPointer/);
  assert.match(await read('../renderer/js/views/setup.js'), /new WebPointer/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Move pointer'], 'Mover ponteiro');
  assert.equal(pt['Navigate'], 'Navegar');
  assert.equal(pt['Previous / next page'], 'Página anterior / seguinte');
  assert.equal(pt['Open (Enter)'], 'Abrir (Enter)');
});

test('V59: pointer survives entering a site on browser, YouTube and YT Music', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Installed in every guest document before the page's scripts, built
  // with createElement only: innerHTML throws under Trusted Types
  // (Google/YouTube), which made the pointer vanish inside a site.
  const webviewRs = await read('../src-tauri/src/webview.rs');
  assert.match(webviewRs, /AddScriptToExecuteOnDocumentCreated/);
  assert.match(webviewRs, /POINTER_SCRIPT/);
  assert.match(webviewRs, /MutationObserver\(ensure\)/);
  assert.match(webviewRs, /did-finish-load/);
  const bridge = await read('../renderer/js/bridge.js');
  assert.doesNotMatch(bridge, /s\.innerHTML/);
  assert.match(bridge, /p\.set\(/);
  // Navigation hands the focus back to the launcher while a pointer
  // screen is up, and the pad stays read even if the guest grabbed it:
  // the right stick moves the pointer, never scrolls the page.
  assert.match(bridge, /did-start-navigation[\s\S]*classList\.contains\('pointing'\)[\s\S]*el\.blur\(\)/);
  const input = await read('../renderer/js/input.js');
  assert.match(input, /webPointing/);
  assert.match(input, /\.pointing > \.wp-cursor/);
  // The pointer re-syncs across a navigation the stick never moved in,
  // and a navigating click takes the focus back as the page lands.
  const pointer = await read('../renderer/js/ui/webpointer.js');
  assert.match(pointer, /lastHover/);
  assert.match(pointer, /\[500, 1200\]/);
  // All three screens share the same pointer code.
  for (const f of ['../renderer/js/ui/browserweb.js', '../renderer/js/ui/mediaweb.js']) {
    assert.match(await read(f), /new WebPointer/);
  }
  assert.match(await read('../renderer/js/ui/mediaweb.js'), /youtube: \{/);
  assert.match(await read('../renderer/js/ui/mediaweb.js'), /ytmusic: \{/);
});

test('V59: Steam GB interpolates between manifest writes, cards wear their marks', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const steam = await read('../src-tauri/src/steamdownloads.rs');
  // Calibrated by Steam's own rate between manifest writes, shaved so
  // it tracks the live count without passing it (manifest-only lagged
  // 43.9 vs Steam's 45.3 GB; I/O estimating ran ahead before that).
  assert.match(steam, /manifest_rate/);
  assert.match(steam, /rate_dl \* age \* 0\.97/);
  assert.match(steam, /let eta = \{/);
  assert.match(steam, /dl\.max\(st\)/);
  const icons = await read('../renderer/js/icons.js');
  for (const name of ['qmYoutube', 'qmYtMusic', 'qmBrowser']) assert.ok(icons.includes(name), name);
  // Edley, 2026-12-25: same marks, but in the other buttons' colour —
  // currentColor like the rest of the bar, no brand red/blue left.
  const marks = icons.slice(icons.indexOf('qmYoutube:'), icons.indexOf('qmUser:'));
  assert.ok(!/#ff0033|#1a73e8|#ea4335|#fbbc04/.test(marks), 'brand colours gone');
  assert.equal((marks.match(/fill="currentColor"/g) || []).length, 5);
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /id: 'youtube', icon: 'qmYoutube'/);
  assert.match(quick, /id: 'ytmusic', icon: 'qmYtMusic'/);
  assert.match(quick, /id: 'browser', icon: 'qmBrowser'/);
});

test('V60: hold circle/B closes web screens, YouTube opens without redirect screen', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const media = await read('../renderer/js/ui/mediaweb.js');
  // YouTube opens on youtube.com itself, not the /tv address that
  // showed "Vamos direcionar você para o youtube.com" first.
  assert.match(media, /start: 'https:\/\/www\.youtube\.com\/',/);
  assert.doesNotMatch(media, /youtube\.com\/tv/);
  // YT Music unchanged.
  assert.match(media, /start: 'https:\/\/music\.youtube\.com\/',/);
  // Hold-to-close on all three screens, tap still backs one page.
  const controls = await read('../renderer/js/ui/webcontrols.js');
  assert.match(controls, /export function holdBack/);
  assert.match(controls, /meta\.repeat/);
  for (const f of ['../renderer/js/ui/mediaweb.js', '../renderer/js/ui/browserweb.js']) {
    const src = await read(f);
    assert.match(src, /holdBack\(\{/);
    assert.match(src, /repeatWhile\('back'/);
    assert.match(src, /backHold\.press\(meta\)/);
  }
  // The helper repeats a held circle/B so the hold reaches the screen.
  const helper = await read('../main/native/syshelper.cs');
  assert.equal((helper.match(/bit == BACK/g) || []).length, 2);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Back · hold to close'], 'Voltar · segurar fecha');
});

test('V60: quick menu Home closes web screens above Home', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const overlay = await read('../renderer/js/ui/overlay.js');
  assert.match(overlay, /export function closeWebOverlays/);
  assert.match(overlay, /if \(o\.webPage\) o\.close\(\)/);
  // YouTube/YT Music, Browser, Social and sign-in pages are web overlays.
  for (const f of ['../renderer/js/ui/mediaweb.js', '../renderer/js/ui/browserweb.js', '../renderer/js/ui/social.js', '../renderer/js/ui/weblogin.js']) {
    assert.match(await read(f), /webPage: true/, f);
  }
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /close\(\); closeWebOverlays\(\); this\.router\.home/);
});

test('V61: FPS limit presets, fine steps and per-game memory', async () => {
  const { FPS_PRESETS, sanitizeFpsLimit, fpsLimitLabel, nextFpsLimit } = await import('../renderer/js/views/quickmenu.js');
  assert.deepEqual(FPS_PRESETS, [0, 30, 45, 60, 90, 120]);
  assert.equal(sanitizeFpsLimit(0), 0);
  assert.equal(sanitizeFpsLimit(5), 10);
  assert.equal(sanitizeFpsLimit(999), 240);
  assert.equal(fpsLimitLabel(0), 'Off');
  assert.equal(fpsLimitLabel(60), '60 FPS');
  // Fine adjustment: off <-> 10, then one by one.
  assert.equal(nextFpsLimit(0, 1), 10);
  assert.equal(nextFpsLimit(10, -1), 0);
  assert.equal(nextFpsLimit(60, 1), 61);
  assert.equal(nextFpsLimit(60, -1), 59);
  assert.equal(nextFpsLimit(240, 1), 240);

  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /\.\.\.this\.fpsRows\(g\)/);
  assert.match(quick, /label: 'Current FPS'/);
  // The current FPS is only read while the game panel is open.
  assert.match(quick, /if \(this\.panelIs\('game'\)\) this\.loadFps\(g\)/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /fpsLimiter', 'FPS Limit in the Quick Menu'/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal(defaults.fpsLimiter, true);
  // Remembered per game, surviving rescans, sanitized in the library.
  const library = await read('../src-tauri/src/library.rs');
  assert.match(library, /"padEmulation", "fpsLimit"/);
  assert.match(library, /sanitize_limit\(&g\["fpsLimit"\]\)/);
  // RTSS route: only the game's own profile, read back after saving.
  const fps = await read('../src-tauri/src/fpslimit.rs');
  assert.match(fps, /FramerateLimit/);
  assert.match(fps, /saved_limit\(&dir, p\) == Some\(limit\)/);
  assert.match(fps, /RTSSSharedMemoryV2/);
  assert.doesNotMatch(fps, /LoadProfile\(""\)|load\)\(""\)/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['FPS Limit'], 'Limite de FPS');
  assert.equal(pt['Current FPS'], 'FPS atual');
  assert.equal(pt['Fine Adjustment'], 'Ajuste fino');
});

test('V61 queue: achievements/stats/net/timer/download/profile', async () => {
  const { profileLevel } = await import('../renderer/js/profilelevel.js');
  assert.equal(profileLevel(0, 0).level, 1);
  assert.equal(profileLevel(600, 0).level, 2);
  assert.ok(profileLevel(6000, 40).level > profileLevel(600, 0).level);
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  assert.match(await read('../src-tauri/src/achievements.rs'), /nothing watches in the background while a game/);
  assert.match(await read('../main/achievements.js'), /nothing watches in the background while a game/);
  assert.match(await read('../src-tauri/src/library.rs'), /last\.max\(now_ms\(\)\)/);
  assert.match(await read('../src-tauri/src/nettest.rs'), /speed\.cloudflare\.com/);
  assert.match(await read('../renderer/js/power.js'), /shutdown-\$\{minutes \* 60\}/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /"shutdown-1800"/);
  assert.match(await read('../renderer/js/ui/toast.js'), /heldDownloads/);
  const explore = await read('../renderer/js/ui/explore.js');
  // The Free Games card was removed at Edley's request: no widget, no
  // setting, no fetch left behind in Explore.
  assert.doesNotMatch(explore, /freegames|exploreFreeGames|loadFreeGames/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal(defaults.exploreFreeGames, undefined);
  assert.equal(defaults.profileLevel, true);
  assert.equal(defaults.notif_downloads, 'notInGame');
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Test Connection'], 'Testar conexão');
  assert.equal(pt['Free Games Card'], undefined);
  assert.equal(pt['Level {n}'], 'Nível {n}');
});

test('V61: three quick-menu styles, Classic by default, customization kept', async () => {
  const { QM_STYLES, sanitizeQuickMenuStyle, splitQuickPanel, applyQuickOrder, quickOrderIds } =
    await import('../renderer/js/ui/quickorder.js');
  assert.deepEqual(QM_STYLES, ['classic', 'panel', 'info']);
  assert.equal(sanitizeQuickMenuStyle(undefined), 'classic');
  assert.equal(sanitizeQuickMenuStyle('panel'), 'panel');
  assert.equal(sanitizeQuickMenuStyle('info'), 'info');
  assert.equal(sanitizeQuickMenuStyle('xbox'), 'classic');

  // All 19 real items with a game and running apps: the frequent row and
  // the grouped bar together are exactly the visible set, nothing lost.
  const ids = ['home', 'game', 'apptray', 'library', 'notifications', 'party', 'search', 'music', 'sound',
    'bluetooth', 'youtube', 'ytmusic', 'browser', 'accessories', 'display', 'settings', 'appearance',
    'closestores', 'power'];
  assert.equal(ids.length, 19);
  const items = ids.map((id) => ({ id }));
  const { frequent, rest } = splitQuickPanel(items);
  assert.deepEqual(frequent.map((i) => i.id), ['home', 'game', 'accessories', 'notifications', 'power']);
  assert.deepEqual([...frequent, ...rest].map((i) => i.id).sort(), [...ids].sort());
  // Without a game the frequent row is the mock's four.
  assert.deepEqual(splitQuickPanel(items.filter((i) => i.id !== 'game')).frequent.map((i) => i.id),
    ['home', 'accessories', 'notifications', 'power']);
  // A hidden non-fixed frequent item (Controllers) stays hidden: the
  // split only sees visible items, so Customize survives a style switch.
  const visible = items.filter((i) => i.id !== 'accessories');
  assert.ok(!splitQuickPanel(visible).frequent.some((i) => i.id === 'accessories'));
  // Saved order is the same list whichever style reads it.
  const order = ['power', 'browser', 'library', 'home'];
  assert.deepEqual(quickOrderIds(applyQuickOrder(items, order)).slice(0, 2), ['browser', 'library']);

  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal(defaults.qmStyle, 'classic');
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /key: 'qmStyle'/);
  assert.match(schema, /label: 'Quick Menu Style'/);
  assert.match(schema, /value: 'classic', label: 'Classic'/);
  assert.match(schema, /value: 'panel', label: 'New Panel'/);
  assert.match(schema, /value: 'info', label: 'New Panel With Information'/);
  const quick = await read('../renderer/js/views/quickmenu.js');
  // No invented menu items in any style.
  assert.doesNotMatch(quick, /id: 'temperatures'|id: 'downloads', icon/);
  assert.match(quick, /Downloads inside/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Quick Menu Style'], 'Estilo do menu rápido');
  assert.equal(pt['Classic'], 'Clássico');
  assert.equal(pt['New Panel'], 'Painel novo');
  assert.equal(pt['New Panel With Information'], 'Painel novo com informações');
});

test('V61: information centre picks only real, current data', async () => {
  const { activeDownloadItems, updateDownloadItems, currentFreeGames, achievementInfoSummary, storageInfoSummary } =
    await import('../renderer/js/ui/quickinfo.js');
  const dls = [
    { appid: '1', name: 'Update waiting', status: 'available', install: false },
    { appid: '2', name: 'Update downloading', status: 'downloading', install: false },
    { appid: '3', name: 'Fresh install', status: 'downloading', install: true },
    { appid: '4', name: 'Paused install', status: 'paused', install: true },
    { appid: '5', name: 'Broken', status: 'error', install: false },
  ];
  assert.deepEqual(updateDownloadItems(dls).map((d) => d.appid), ['1', '2']);
  assert.deepEqual(activeDownloadItems(dls).map((d) => d.appid), ['2', '3', '4']);

  const now = 1_800_000_000_000;
  const free = currentFreeGames([
    { name: 'Real Free', freeNow: true, freeUntil: now + 1000 },
    { name: 'Mystery Game', freeNow: true, mystery: true, freeUntil: now + 1000 },
    { name: 'Next Week', freeNow: false, upcomingFree: true, freeFrom: now + 1000 },
    { name: 'Expired', freeNow: true, freeUntil: now - 1000 },
  ], now);
  assert.deepEqual(free.map((g) => g.name), ['Real Free']);

  const ach = achievementInfoSummary({
    total: 4, unlocked: 2, percent: 50, known: true,
    list: [
      { name: 'First', achieved: true, time: 100 },
      { name: 'Latest', achieved: true, time: 300 },
      { name: 'Secret', achieved: false, hidden: true },
      { name: 'Next visible', achieved: false, hidden: false },
    ],
  });
  assert.equal(ach.recent.name, 'Latest');
  assert.equal(ach.next.name, 'Next visible');

  assert.deepEqual(
    storageInfoSummary({ drives: [{ free: 10, total: 100 }, { free: 5, total: 50 }] }),
    { drives: 2, free: 15, total: 150 }
  );

  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const quick = await read('../renderer/js/views/quickmenu.js');
  // Read on open only; free games view-only. (V7.1: the wishlist card
  // is real now — his own saved games on sale take the News card's
  // place; the News card itself still never claims to be a wishlist.)
  assert.match(quick, /if \(!prewarm && this\.openStyle === 'info'\) this\.loadInfo\(\)/);
  assert.match(quick, /epicStoreQuery\(\{ kind: 'free'/);
  assert.match(quick, /router\.open\('epicstoreapp'/);
  assert.match(quick, /Wishlist on Sale/);
  assert.doesNotMatch(quick, /Steam deal: \{name\}.*[Ww]ishlist/);
  assert.match(quick, /Steam deal: \{name\}/);
  const explore = await read('../renderer/js/ui/explore.js');
  assert.doesNotMatch(explore, /freegames|exploreFreeGames|loadFreeGames/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Information Centre'], 'Central de informações');
  assert.equal(pt['Game Updates'], 'Atualizações de jogos');
  assert.equal(pt['Menu Only'], 'Só no menu');
  assert.equal(pt['Friends Online'], 'Amigos online');
});

test('console system tab: state, desktop, on, restore point, undo — press-only', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const schema = await read('../renderer/js/views/settingsSchema.js');
  // One section inside Settings › System, beside Connection.
  assert.match(schema, /\{ label: 'Console System', items: consoleSystemItems, onEnter: \(\) => loadConsoleSystem\(\) \}/);
  for (const label of ['Console Mode', 'Back to Normal Windows Now', 'Turn Console Mode On',
    'Step by Step', 'Create a Restore Point Now', 'Undo Everything, Back to How It Was', 'Check Again']) {
    assert.ok(schema.includes(`'${label}'`), label);
  }
  // Every option that leaves the launcher or undoes something confirms first.
  assert.equal((schema.match(/runConsoleSystem\('(desktop|install|restore|undo)', \{/g) || []).length, 4);
  const rust = await read('../src-tauri/src/consolesystem.rs');
  // The tab calls the script package, reads its state file, and keeps no
  // watcher: nothing in the background while a game runs.
  assert.match(rust, /nothing watches[\s\S]{0,12}in the background/);
  assert.match(rust, /1-Instalar-Sistema-Console\.ps1/);
  assert.match(rust, /2-Abrir-Area-de-Trabalho\.ps1/);
  assert.match(rust, /3-Desfazer-Tudo\.ps1/);
  assert.match(rust, /estado-antes\.json/);
  // Scripts ship inside the launcher for anyone who downloads it, and the
  // step-by-step is in the tab itself.
  assert.match(rust, /include_str!\("..\/console-system\/1-Instalar-Sistema-Console\.ps1"\)/);
  assert.match(rust, /include_str!\("..\/console-system\/3-Desfazer-Tudo\.ps1"\)/);
  assert.match(schema, /consoleSystemGuide/);
  assert.match(schema, /What does not change/);
  assert.match(schema, /Honest warnings/);
  const install = await read('../src-tauri/console-system/1-Instalar-Sistema-Console.ps1');
  assert.doesNotMatch(install, /Edley|Starlink|Jarvis/);
  assert.match(install, /DiagTrack/);
  const undo = await read('../src-tauri/console-system/3-Desfazer-Tudo.ps1');
  assert.match(undo, /SistemaConsoleEdley/); // first package's state still undoable
  assert.match(rust, /Checkpoint-Computer/);
  assert.doesNotMatch(rust, /loop|sleep|interval/i);
  const ipc = await read('../src-tauri/src/ipc.rs');
  assert.match(ipc, /"console:status"/);
  assert.match(ipc, /"console:run"/);
  // Controller only (V63): no script asks for typing, the run is hidden
  // and waited on, and the result comes back into the tab. The blue
  // window asking to type S and press Enter is gone for every action.
  const desktop = await read('../src-tauri/console-system/2-Abrir-Area-de-Trabalho.ps1');
  for (const script of [install, desktop, undo]) {
    assert.doesNotMatch(script, /Read-Host/);
    assert.match(script, /Escrever-Resultado/);
    assert.match(script, /-WindowStyle', 'Hidden'|param\(/);
  }
  assert.match(install, /sem-ponto/); // restore-point choice stays in the tab
  assert.match(install, /SemPontoNovo/);
  assert.doesNotMatch(schema, /type S|click Yes|script window opens/);
  assert.match(schema, /busyDialog/);
  assert.match(schema, /result\.status === 'sem-ponto'/);
  assert.match(schema, /Continue without a new restore point\?/);
  assert.match(rust, /CREATE_NO_WINDOW/);
  assert.match(rust, /-Resultado/);
  assert.doesNotMatch(rust, /CREATE_NEW_CONSOLE/);
  const dialogs = await read('../renderer/js/ui/dialogs.js');
  assert.match(dialogs, /export function busyDialog/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Console System'], 'Sistema console');
  assert.equal(pt['Back to Normal Windows Now'], 'Voltar pro Windows normal agora');
  assert.equal(pt['Undo Everything, Back to How It Was'], 'Desfazer tudo, voltar como era');
  assert.equal(pt['Create a Restore Point Now'], 'Criar ponto de restauração agora');
  assert.equal(pt['Step by Step'], 'Passo a passo');
  assert.equal(pt['Built into the launcher'], 'Embarcados no launcher');
  assert.equal(pt['Done'], 'Deu certo');
  assert.equal(pt['Continue without a new restore point?'], 'Continuar sem ponto de restauração novo?');
});

test('whats new: skipping versions shows every skipped version, in order', async () => {
  const { notesSince, NOTES } = await import('../renderer/js/patchnotes.js');
  // V60 straight to V62: V61 and V62 together, oldest first, identified.
  const jump = notesSince('2.60.0', '2.62.0');
  assert.deepEqual(jump.versions.map((v) => v.version), ['2.61.0', '2.62.0']);
  assert.equal(jump.from, '2.60.0');
  assert.ok(jump.sections.some((s) => s.version === '2.61.0'));
  assert.ok(jump.sections.some((s) => s.version === '2.62.0'));
  // Version by version: only the new one, nothing already seen repeats.
  const step = notesSince('2.61.0', '2.62.0');
  assert.deepEqual(step.versions.map((v) => v.version), ['2.62.0']);
  assert.equal(notesSince('2.62.0', '2.62.0'), null);
  // A bigger jump keeps the whole chain in order.
  const big = notesSince('2.57.0', '2.62.0');
  assert.deepEqual(big.versions.map((v) => v.version),
    ['2.58.0', '2.59.0', '2.60.0', '2.61.0', '2.62.0']);
  assert.ok(NOTES['2.62.0'].sections[0].items.some(([title]) => title === 'Console System in Settings'));
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Skipped Versions Show Everything'], 'Versão pulada mostra tudo');
  assert.equal(pt['Notes Unavailable Offline'], 'Notas indisponíveis sem internet');
});

test('Block Controller on: menu responds, game behind stays blocked', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // The exact reported case: the option on, the USB/IP driver missing, so
  // the passthrough never enabled — the menu page must read the real
  // controller itself instead of trusting the setting and sitting dead
  // over Hydra/Epic. Really enabled, the helper is the menu's road and
  // the virtual pad stays muted behind it. Off, today's behaviour.
  const { overlayPadRoad } = await import('../renderer/js/input.js');
  assert.equal(overlayPadRoad(true, { enabled: false, viiper: 'nodriver', hidhide: 'ok' }), 'gamepad');
  assert.equal(overlayPadRoad(true, { enabled: false, viiper: 'ok', hidhide: 'missing' }), 'gamepad');
  assert.equal(overlayPadRoad(true, { enabled: false, error: 'boom' }), 'gamepad');
  assert.equal(overlayPadRoad(true, { enabled: true, devices: 1 }), 'helper');
  assert.equal(overlayPadRoad(false, { enabled: true, devices: 1 }), 'gamepad');
  assert.equal(overlayPadRoad(false, null), 'gamepad');
  assert.equal(overlayPadRoad(true, null), 'starting');
  assert.equal(overlayPadRoad(true, { enabled: false, viiper: 'ok', hidhide: 'ok' }), 'starting');
  // The page re-applies the road on state, settings and every open, and
  // asks the real state as the menu opens — toggling the option while
  // the page is loaded cannot strand it either.
  const page = await read('../renderer/js/overlay.js');
  assert.match(page, /function applyPadRoad\(\)/);
  assert.match(page, /api\.on\('passthrough:state', setPassthrough\)/);
  assert.match(page, /api\.passthroughStatus\(\)\.then\(setPassthrough\)/);
  assert.doesNotMatch(page, /if \(!state\.settings\.controllerPassthrough\) useGamepadApi\(\);/);
  // Behind the menu the game/app stays blocked: the virtual controller
  // is muted whenever the menu (or the launcher) is in front, and only
  // a passthrough that really enabled mutes anything.
  const controller = await read('../src-tauri/src/controller.rs');
  assert.match(controller, /let muted = overlay::visible\(app\) \|\| main_active\(app\);/);
  assert.match(controller, /if !l\.controller\.enabled\.load\(Ordering::SeqCst\) \{\s+return;/);
  // The legitimate defences from the earlier focus work stay: same app
  // stealing the foreground back (or swapping its own window) reclaims
  // focus, and a frozen page is healed, then the menu closes by itself
  // handing the controller back — never open and dead.
  const overlay = await read('../src-tauri/src/overlay.rs');
  assert.match(overlay, /same_app/);
  assert.match(overlay, /fg_is_prev_family/); // V64: same app through another of its processes (EpicWebHelper)
  assert.match(overlay, /overlay:ping/);
  assert.match(overlay, /pageHeal/);
  assert.match(overlay, /pageDead/);
  assert.match(page, /overlay:ping/);
  assert.match(page, /state\.asleep = false/);
  // What came out: fighting any window that took the foreground in the
  // first seconds after opening — that stole it back from the Xbox
  // switcher a held PS belongs to, and it was never the cause here.
  assert.doesNotMatch(overlay, /now_ms\(\) - shown < 6000/);
  const bridge = await read('../renderer/js/bridge.js');
  assert.match(bridge, /'overlay:ping'/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Block Controller No Longer Blocks the Menu'], 'Bloquear o controle não bloqueia mais o menu');
  assert.match(pt['With Block Controller in Games While Menus Are Open on, the quick menu could open over an app like Hydra or Epic and not move at all — only open and close on PS. The cause: the menu page trusted the setting alone and never read the controller itself, even when the virtual controller could not start (the USB/IP driver missing, for example), while the launcher page already checked the real state. Now the menu checks it too, every time it opens: passthrough really on, the virtual controller stays quiet behind the menu so the game or app gets nothing, and the menu reads the real controller through the helper; unable to start, the menu reads the controller itself, exactly like the launcher. Either way the menu moves over any app or game. The defences stay: an app that takes the foreground back or swaps its own window gets the menu\'s focus claimed again, a frozen menu page is woken and, if it never answers, the menu closes by itself and hands the controller back. Holding PS stays Xbox, and closing the menu returns control to the app or game.'], /Hydra ou Epic/);
});

test('connection test: fallback servers, partial results, honest error', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const net = await read('../src-tauri/src/nettest.rs');
  // More than one server, tried in order; upload has its own fallback.
  assert.match(net, /speed\.cloudflare\.com/);
  assert.match(net, /proof\.ovh\.net/);
  assert.match(net, /speedtest\.tele2\.net/);
  assert.match(net, /httpbin\.org\/post/);
  // A working link with one dead endpoint no longer fails everything,
  // and a total failure names the kind of error.
  assert.match(net, /timed out/);
  assert.match(net, /name did not resolve/);
  assert.match(net, /Upload could not be measured/);
  assert.doesNotMatch(net, /tokio::spawn|setInterval|sleep\(Duration::from_secs\(60\)/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /Test Server/);
  assert.match(schema, /r\.note/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Test Server'], 'Servidor do teste');
  assert.match(pt['Could not reach any connection test server: the connection timed out. Check the internet and try again.'], /demorou demais/);
});

test('V64: wifi scan-only-on-open, customize per style, Epic family focus', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Customize slices: seeded from the legacy setup, isolated per style.
  const { quickConfigForStyle } = await import('../renderer/js/ui/quickorder.js');
  const legacy = { qmOrder: ['browser', 'accessories', 'library'], qmHidden: ['music', 'home'] };
  assert.deepEqual(quickConfigForStyle(legacy, 'classic').order, ['browser', 'accessories', 'library']);
  assert.deepEqual(quickConfigForStyle(legacy, 'panel').order, ['browser', 'library']); // frequent filtered
  assert.deepEqual(quickConfigForStyle(legacy, 'panel').hidden, ['music']); // fixed never hidden
  const saved = { ...legacy, qmOrderByStyle: { panel: [] }, qmHiddenByStyle: { panel: ['accessories'] } };
  assert.deepEqual(quickConfigForStyle(saved, 'panel').hidden, ['accessories']);
  assert.deepEqual(quickConfigForStyle(saved, 'classic').hidden, ['music']); // Panel hide does not leak
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.deepEqual(defaults.qmOrderByStyle, { classic: null, panel: null, info: null });
  // Wi-Fi: scan only when the tab opens, empty names its reason.
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /id: 'wifi'/);
  assert.match(quick, /onOpen: \(\) => loadWifi\(\)/);
  const sys = await read('../renderer/js/system.js');
  for (const reason of ['location-denied', 'service-stopped', 'no-adapter', 'radio-off', 'scan-timeout', 'no-networks']) {
    assert.match(sys, new RegExp(reason), reason);
  }
  const helper = await read('../main/native/syshelper.cs');
  assert.match(helper, /WlanScan/);
  assert.match(helper, /scan_complete|ScanComplete/i); // waits for the scan, no empty cache
  assert.match(helper, /ERROR_ACCESS_DENIED|AccessDenied|== 5/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /label: 'Wi-Fi', items: wifiItems, onEnter: \(\) => loadWifi\(\)/);
  // Epic focus family + grace + re-verify (menu nem abre / tela preta).
  const overlay = await read('../src-tauri/src/overlay.rs');
  assert.match(overlay, /same_app_family/);
  assert.match(overlay, /elsewhere_grace/);
  const stores = await read('../src-tauri/src/stores.rs');
  assert.match(stores, /epicwebhelper/);
  const games = await read('../src-tauri/src/games.rs');
  assert.match(games, /verify_after_step_aside/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.64.0'), /Novidades da V64/);
  assert.match(releaseNotes('2.64.0'), /Wi-Fi de volta/);
  assert.match(releaseNotes('2.64.0'), /12,4\/37,0 GB/);
  assert.doesNotMatch(releaseNotes('2.64.0'), /Wi-Fi Is Back|Download Sizes Match/);
});

test('V65: PUBG return steps aside and activates; MSI information toggle', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // PUBG, both modes as he corrected them: borderless would not
  // return at all, fullscreen returned without input focus. The
  // game path now steps aside first on failure (like the app path),
  // steps aside at once on success and re-verifies, and hands its
  // foreground rights to the game.
  const games = await read('../src-tauri/src/games.rs');
  const gamePath = games.slice(games.indexOf('resume_now(app).await;'));
  assert.match(gamePath, /allow_foreground_any/);
  assert.match(gamePath, /step_aside_and_verify\(app, &target, &dirs/); // V68: no saw_window gate
  assert.match(gamePath, /step_aside_for_app\(app\);[\s\S]*?verify_after_step_aside/);
  assert.doesNotMatch(gamePath, /onLaunch.*minimize[\s\S]*?sleep\(Duration::from_millis\(300\)\)/);
  const main = await read('../main/main.js');
  assert.match(main, /stepAsideAndVerify/);
  // The helper activates properly: no already-foreground shortcut,
  // attaches to the target thread, SetActiveWindow + SetFocus.
  const helper = await read('../main/native/syshelper.cs');
  assert.doesNotMatch(helper, /if \(fg == h && onto == null && !IsIconic\(h\)\) return true;/);
  assert.match(helper, /attachedTarget/);
  assert.match(helper, /SetActiveWindow\(h\);\s+SetFocus\(h\);/);
  // MSI information: EnableOSD on the game's own RTSS profile,
  // remembered per game, Afterburner-closed named plainly.
  const fps = await read('../src-tauri/src/fpslimit.rs');
  assert.match(fps, /EnableOSD/);
  assert.match(fps, /pub fn set_osd/);
  assert.match(fps, /afterburner_running/);
  assert.match(fps, /saved_osd\(d, "Global"\)/); // inherited state read, never written
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /label: 'MSI Information'/);
  assert.match(quick, /toggleOsd/);
  assert.match(quick, /MSI Afterburner is closed/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /onOff\('msiOsd', 'MSI Information on the Game Screen'/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal(defaults.msiOsd, true);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['MSI Information'], 'Informações do MSI');
  assert.match(pt['MSI Afterburner is closed, no temperatures.'], /fechado/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.65.0'), /Novidades da V65/);
  assert.match(releaseNotes('2.65.0'), /Informações do MSI/);
  assert.doesNotMatch(releaseNotes('2.65.0'), /MSI Information On or Off|Back to the Game, With Focus/);
  // Wi-Fi (his V64 photo): opcode off by one read the 4-byte interface
  // state as the connection struct — garbled name, invented signal,
  // unknown security. Right opcodes, size guard, unreadable name said
  // plainly, Location page openable with the controller.
  assert.match(helper, /OPCODE_RADIO_STATE = 4;/);
  assert.match(helper, /OPCODE_CURRENT_CONNECTION = 7;/);
  assert.match(helper, /dataSize < Marshal\.SizeOf\(typeof\(WLAN_CONNECTION_ATTRIBUTES\)\)/);
  assert.match(helper, /char\.IsControl\(c\)/);
  const system = await read('../renderer/js/system.js');
  assert.match(system, /wifiNameLabel/);
  assert.match(system, /Security not reported by Windows/);
  assert.match(system, /ms-settings:privacy-location/);
  assert.match(quick, /Open Windows Location Settings/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /ms-settings:privacy-location\$/);
  assert.match(main, /ms-settings:privacy-location\$/);
  assert.equal(pt['Open Windows Location Settings'], 'Abrir a Localização do Windows');
  assert.match(releaseNotes('2.65.0'), /Nome do Wi-Fi lido direito/);
});

test('V66: launcher window gets the opening grace in the menu guard', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // His V65 report: opening the quick menu inside a game (which game
  // or mode he did not remember) brought up the launcher home screen,
  // then the menu closed by itself when it recognized the launcher
  // in front — out of the game without pressing Home. The guard's
  // switched-to-launcher branch had no opening grace, unlike foreign
  // windows since V64. Now the launcher window gets the same grace
  // and the guard reclaims the menu focus during it, in both
  // backends, for any game or app, fullscreen or borderless.
  const overlay = await read('../src-tauri/src/overlay.rs');
  const branch = overlay.slice(overlay.indexOf('if fg == games::main_hwnd(&app) as i64'));
  assert.match(branch, /elsewhere_grace\(o\.opened\.load\(Ordering::SeqCst\), opened_age\(o\), now_ms\(\) - o\.shown_at\.load\(Ordering::SeqCst\), held_foreground\)/);
  assert.match(branch, /l\.system\.focus_window\(hwnd\)\.await;/);
  // Settled menu: switching to the launcher still closes quietly.
  assert.match(branch, /over_launcher\.store\(true, Ordering::SeqCst\);\s+hide_now_reason\(&app, false, "switched-to-launcher"\)/);
  const electron = await read('../main/overlay.js');
  const ebranch = electron.slice(electron.indexOf('if (mainHwnd && fgHwnd === mainHwnd)'));
  assert.match(ebranch, /if \(inGrace\(\)\)/);
  assert.match(electron, /!heldForeground && Date\.now\(\) - this\.shownAt < 6000/);
  assert.match(ebranch, /await this\.system\.focusWindow\(hwnd\);/);
  assert.match(ebranch, /this\.overLauncher = true;\s+await this\.hideNow\(\{ restoreFocus: false \}\);/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Quick Menu Stays Over the Game'], 'Menu rápido fica sobre o jogo');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.66.0'), /Novidades da V66/);
  assert.match(releaseNotes('2.66.0'), /Menu rápido fica sobre o jogo/);
  assert.match(releaseNotes('2.66.0'), /Menu rápido conferido de ponta a ponta/);
  // Audit routes fixed in the same version: focus-failed gate before
  // the guard, foreign-front restore, game ending under another app,
  // web screens killed by the menu close, Personalizar leak.
  assert.match(overlay, /if family\.is_none\(\) && !launcher_front && !in_grace/);
  assert.match(overlay, /let restore_focus = restore_focus && !over_launcher && !foreign_front && !to_launcher;/);
  const games = await read('../src-tauri/src/games.rs');
  assert.match(games, /let menu_over_other = overlay_open && overlay::prev_pid\(app\) != 0 && overlay::prev_pid\(app\) != pid;/);
  const overlayPage = await read('../renderer/js/overlay.js');
  assert.match(overlayPage, /if \(!quick\.ctl && overlayCount\(\) === 0\) api\.overlayClosed\(\);/);
  const quickmenu = await read('../renderer/js/views/quickmenu.js');
  assert.doesNotMatch(quickmenu, /qmOrder: order,\s+qmHidden: hidden,/);
  assert.match(quickmenu, /meta\.repeat && \(action === 'confirm' \|\| action === 'back' \|\| action === 'options'\)/);
  assert.doesNotMatch(releaseNotes('2.66.0'), /Quick Menu Stays Over the Game/);
});

test('V67: MSI information opens both doors; Home answers the pad', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // His TV test: option on, nothing on screen in PUBG and INSIDE,
  // while his Ctrl+Alt+acute Afterburner hotkey worked. The hotkey
  // flips RTSS's global visibility flag; the menu only touched the
  // per-game EnableOSD. On now forces the global flag too, in both
  // hooking contexts, verified from the returned flags; off closes
  // only this game's profile.
  const fps = await read('../src-tauri/src/fpslimit.rs');
  assert.match(fps, /const OSD_VISIBLE: u32 = 1;/);
  assert.match(fps, /force_global_visible_64/);
  assert.match(fps, /global_visible_32\(&dir, true\)/);
  assert.match(fps, /SysWOW64\\WindowsPowerShell/);
  assert.match(fps, /RTSSHooks\.dll/);
  assert.match(fps, /WM_RTSS_UPDATESETTINGS|0x8000 \+ 100/);
  assert.match(fps, /"global-failed"/);
  // Never a blind toggle: read first, flip only when off, all-ones
  // AND mask preserving the limiter bit.
  assert.match(fps, /f\(u32::MAX, 0\)/);
  assert.match(fps, /f\(u32::MAX, OSD_VISIBLE\)/);
  // FPS/hooked read from the game's own shared-memory entry, matched
  // by library executable, not only the followed pid (INSIDE photo:
  // "not measuring" with a generic anti-cheat line).
  assert.match(fps, /fn rtss_entries/);
  assert.match(fps, /e\.exe\.eq_ignore_ascii_case\(name\)/);
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.doesNotMatch(quick, /Anti-cheat games may block it/);
  assert.match(quick, /general RTSS switch/);
  assert.match(quick, /Unlock the RTSS Profiles Folder/);
  assert.doesNotMatch(quick, /administrator once/);
  // Profiles folder unlock: Settings button, elevated icacls for his
  // own user only, verified by writing, reversible.
  assert.match(fps, /pub fn profiles/);
  assert.match(fps, /\/grant/);
  assert.match(fps, /\/remove:g/);
  assert.match(fps, /profiles_writable\(&dir, true\)/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /rtssProfilesItems\(\)/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /"rtss:profiles"/);
  // Focus: leaving through the menu to Home with the game open
  // behind landed on a home screen dead to the controller until a
  // click. hide_now now claims the main window's focus after the
  // overlay hides when the destination is the launcher, never
  // fighting a foreign window switched to through Xbox.
  const overlay = await read('../src-tauri/src/overlay.rs');
  assert.match(overlay, /let to_launcher = state\(app\)\.leaving\.load\(Ordering::SeqCst\)/);
  assert.match(overlay, /matches!\(reason, "left" \| "left-done" \| "leave-timeout"\)/);
  assert.match(overlay, /\(over_launcher \|\| to_launcher\) && !foreign_front/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Unlock the RTSS Profiles Folder'], 'Liberar a pasta de perfis do RTSS');
  assert.equal(pt['MSI Information That Really Shows'], 'Informações do MSI que aparecem de verdade');
  assert.equal(pt['Home Answers the Controller Again'], 'A tela inicial responde ao controle de novo');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.67.0'), /Novidades da V67/);
  assert.match(releaseNotes('2.67.0'), /Informações do MSI que aparecem de verdade/);
  assert.match(releaseNotes('2.67.0'), /A tela inicial responde ao controle de novo/);
  assert.match(releaseNotes('2.67.0'), /Apps rodando só expande ao confirmar/);
  assert.match(releaseNotes('2.67.0'), /O Wi-Fi mostra a rede conectada/);
  // Wi-Fi: one denied query no longer aborts the search or throws the
  // connected network away; WinRT reads it without Location consent,
  // bars stay bars, and the warning names the exact switch that is off.
  const helper = await readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');
  assert.match(helper, /ConnectedViaWinRt/);
  assert.match(helper, /GetConnectedSsid/);
  assert.match(helper, /locationDetail/);
  assert.doesNotMatch(helper, /if \(connErr == ERROR_ACCESS_DENIED\)\s*\{\s*res\["reason"\] = "location-denied";\s*return res;/);
  const buildCmd = await readFile(new URL('../main/native/build.cmd', import.meta.url), 'utf8');
  assert.match(buildCmd, /Windows\.Networking\.winmd/);
  const sysJs = await readFile(new URL('../renderer/js/system.js', import.meta.url), 'utf8');
  assert.match(sysJs, /Signal \{n\} of 5 bars/);
  assert.match(sysJs, /detail === 'desktop-off'/);
  assert.doesNotMatch(releaseNotes('2.67.0'), /MSI Information That Really Shows|Home Answers the Controller Again|Running Apps Expands Only on Confirm|Wi-Fi Shows the Connected Network/);
  // Apps rodando: focus only highlights, Confirm expands the tab itself
  // (not the apps in it), Back collapses without closing the menu.
  const qm = await readFile(new URL('../renderer/js/views/quickmenu.js', import.meta.url), 'utf8');
  assert.doesNotMatch(qm, /Up on the tray's chevron opens the tray/);
  assert.match(qm, /Running Apps tab expanded too easily/);
  assert.match(qm, /else if \(this\.panel\) this\.closePanel\(\);\s+else this\.close\(\);/);
});

test('V68: back to game, wifi search again, MSI off, starting screen', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Back to the game: his photo, PUBG running, the window notice, while
  // Xbox switching worked. Step aside runs even without a seen window,
  // success is the verified foreground (not the focus call's return),
  // and windows from the game's own folders count as the game.
  const gamesRs = await read('../src-tauri/src/games.rs');
  assert.match(gamesRs, /async fn step_aside_and_verify/);
  assert.match(gamesRs, /StepAsideOutcome::Failed/);
  const actions = await read('../renderer/js/ui/gameactions.js');
  assert.match(actions, /Hold PS and switch through Xbox/);
  // Wi-Fi: disconnect worked, Search Again found nothing, reconnect
  // meant Xbox mode. The search retries. (V7.0 removed the saved-
  // profile fallback this version added — see the V70 test.)
  const helper = await readFile(new URL('../main/native/syshelper.cs', import.meta.url), 'utf8');
  assert.doesNotMatch(helper, /WlanGetProfileList|savedOnly|ApplySavedFallback/);
  const sysJs = await read('../renderer/js/system.js');
  assert.match(sysJs, /wifiDetectedNetworks/);
  // MSI off in PUBG: off in the option, still drawn, panel saying not
  // hooked. The RTSS entry reading rejected current entry sizes and
  // the choice saved to the followed launcher's profile, not the
  // drawing child's. Entries fit the real mapping now, and on/off
  // write every profile that belongs to the game.
  const fps = await read('../src-tauri/src/fpslimit.rs');
  assert.match(fps, /fn entries_fit/);
  assert.match(fps, /12416/);
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /Off here, but this game profile in RTSS is still on/);
  // Starting screen: opening the menu over it left the game's big
  // logo over the menu panel. The launch layer steps below the menu
  // while the menu exists.
  const css = await read('../renderer/css/overlays.css');
  assert.match(css, /#overlays:has\(> \.qm\) > \.launch-overlay \{\s+z-index: 290;/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Back to the Game Without Xbox'], 'Voltar ao jogo sem o Xbox');
  assert.equal(pt['Wi-Fi Search Finds It Again'], 'Procurar Wi-Fi acha de novo');
  assert.equal(pt['MSI Information Turns Off in Every Game'], 'Informações do MSI desligam em qualquer jogo');
  assert.equal(pt['Menu Clean Over the Starting Screen'], 'Menu limpo sobre a tela de iniciando');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.68.0'), /Novidades da V68/);
  assert.match(releaseNotes('2.68.0'), /Voltar ao jogo sem o Xbox/);
  assert.match(releaseNotes('2.68.0'), /Procurar Wi-Fi acha de novo/);
  assert.match(releaseNotes('2.68.0'), /Informações do MSI desligam em qualquer jogo/);
  assert.match(releaseNotes('2.68.0'), /Menu limpo sobre a tela de iniciando/);
  assert.doesNotMatch(releaseNotes('2.68.0'), /Back to the Game Without Xbox|Wi-Fi Search Finds It Again|MSI Information Turns Off|Menu Clean Over/);
});

test('V69: countdown only on December 31, salvo only due on January 1 once', async () => {
  const { newYearCountdown, newYearSalvoDue, msToNewYearMidnight, reviewYear, yearBaselineDue } =
    await import('../renderer/js/newyear.js');
  const dec31 = new Date(2026, 11, 31, 18, 36, 30);
  const cd = newYearCountdown(dec31);
  assert.equal(cd.nextYear, 2027);
  assert.equal(cd.hours, 5);
  assert.equal(cd.minutes, 23);
  assert.equal(cd.seconds, 30);
  assert.equal(msToNewYearMidnight(dec31), cd.ms);
  // Gone by itself after midnight and absent every other day.
  assert.equal(newYearCountdown(new Date(2027, 0, 1, 0, 0, 1)), null);
  assert.equal(newYearCountdown(new Date(2026, 11, 30, 23, 59)), null);
  assert.equal(newYearCountdown(new Date(2026, 6, 15, 12, 0)), null);
  // Salvo: never early, due all of January 1 (playing at midnight shows
  // it on the return), never late, once per turn.
  assert.equal(newYearSalvoDue(new Date(2026, 11, 31, 23, 59, 59), 2026), 0);
  assert.equal(newYearSalvoDue(new Date(2027, 0, 1, 0, 0, 1), 2026), 2027);
  assert.equal(newYearSalvoDue(new Date(2027, 0, 1, 21, 30), 2026), 2027);
  assert.equal(newYearSalvoDue(new Date(2027, 0, 1, 21, 30), 2027), 0);
  assert.equal(newYearSalvoDue(new Date(2027, 0, 2, 0, 0, 1), 2026), 0);
  // January reviews the year that ended; the baseline is kept once.
  assert.equal(reviewYear(new Date(2027, 0, 5)), 2026);
  assert.equal(reviewYear(new Date(2026, 11, 31)), 2026);
  assert.equal(yearBaselineDue(new Date(2026, 11, 31, 20, 0), null), 2027);
  assert.equal(yearBaselineDue(new Date(2027, 0, 3), null), 2027);
  assert.equal(yearBaselineDue(new Date(2027, 0, 3), { year: 2027 }), null);
  assert.equal(yearBaselineDue(new Date(2027, 5, 3), null), null);
});

test('V69: year review shows only recorded data, deltas only with a baseline', async () => {
  const { yearReview } = await import('../renderer/js/newyear.js');
  const games = [
    { id: 'a', name: 'Game A', playtime: 600, steamPlaytime: 900, addedAt: new Date(2026, 2, 1).getTime(), lastPlayed: new Date(2026, 10, 1).getTime() },
    { id: 'b', name: 'Game B', playtime: 300, addedAt: new Date(2025, 5, 1).getTime(), lastPlayed: new Date(2025, 5, 2).getTime() },
    { id: 'c', name: 'Game C', playtime: 0 },
    { id: 'app', name: 'Some App', app: true, playtime: 9999, addedAt: new Date(2026, 1, 1).getTime() },
    { id: 'hid', name: 'Hidden', hidden: true, playtime: 9999, addedAt: new Date(2026, 1, 1).getTime() },
  ];
  const now = new Date(2026, 11, 31, 20, 0);
  const r = yearReview(games, { unlocked: 47 }, now, null);
  assert.equal(r.year, 2026);
  assert.equal(r.librarySize, 3);
  assert.equal(r.totalMinutes, 1200); // larger of own/Steam counter, apps+hidden out
  assert.equal(r.mostPlayed.name, 'Game A');
  assert.equal(r.mostPlayed.minutes, 900);
  assert.equal(r.achievements, 47);
  assert.equal(r.addedInYear, 1);
  assert.equal(r.addedUnknown, 1);
  assert.equal(r.playedInYear, 1);
  // No baseline: no invented year hours/achievements.
  assert.equal(r.yearMinutes, null);
  assert.equal(r.yearAchievements, null);
  // Nothing read on this PC: achievements absent, not zero.
  assert.equal(yearReview(games, { unlocked: null }, now, null).achievements, null);
  // With the mark from the turn into 2026: the year's own numbers.
  const withBase = yearReview(games, { unlocked: 47 }, now, { year: 2026, minutes: 500, achievements: 40 });
  assert.equal(withBase.yearMinutes, 700);
  assert.equal(withBase.yearAchievements, 7);
  // A baseline for another year never leaks into this review.
  assert.equal(yearReview(games, { unlocked: 47 }, now, { year: 2025, minutes: 1 }).yearMinutes, null);
});

test('V69: New Year theme, golden fireworks and the salvo wiring', async () => {
  const { APPEARANCES } = await import('../renderer/js/appearance.js');
  const theme = APPEARANCES.find((a) => a.value === 'ano-novo');
  assert.ok(theme, 'theme in the list');
  assert.equal(theme.effect, 'fireworks');
  assert.equal(theme.light, 26);
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const fx = await read('../renderer/js/ui/themefx.js');
  assert.match(fx, /drawFireworks/);
  assert.match(fx, /t\.value === 'ano-novo'/); // Automatic keeps the fireworks
  assert.match(fx, /fireworks: \['255,214,110', '244,92,84'/); // hand-pickable, colored since V7.0
  const salvo = await read('../renderer/js/ui/newyearfx.js');
  assert.match(salvo, /newYearSalvoDue/);
  assert.match(salvo, /home-view\.active/); // only over Home
  assert.match(salvo, /on\('sleep'/); // disarmed behind a game
  assert.doesNotMatch(salvo, /setInterval/); // no clock watcher
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /value: 'fireworks', label: 'Colored Fireworks'/);
  assert.match(schema, /onOff\('newYearSalvo'/);
  assert.match(schema, /onOff\('exploreYearReview'/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.equal(defaults.newYearSalvo, true);
  assert.equal(defaults.exploreYearReview, true);
  assert.equal(defaults.newYearSeen, 0);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['New Year'], 'Ano Novo');
  assert.equal(pt['Happy New Year'], 'Feliz Ano Novo');
  assert.equal(pt['Colored Fireworks'], 'Fogos coloridos');
  assert.equal(pt['New Year Fireworks Salvo'], 'Salva de fogos da virada');
});

test('V69: year review card and countdown card surfaces', async () => {
  const { EXPLORE_DEFAULT_ORDER, applyExploreOrder } = await import('../renderer/js/ui/explore.js');
  assert.ok(EXPLORE_DEFAULT_ORDER.includes('yearreview'));
  // A saved order from before V69 never makes the new card vanish.
  const widgets = EXPLORE_DEFAULT_ORDER.map((id) => ({ id }));
  const ordered = applyExploreOrder(widgets, ['news', 'activity', 'pc']);
  assert.ok(ordered.some((w) => w.id === 'yearreview'));
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const explore = await read('../renderer/js/ui/explore.js');
  assert.match(explore, /id: 'yearreview', rs: 2, setting: 'exploreYearReview'/);
  assert.match(explore, /openYearReview\(\)/);
  assert.match(explore, /Hours played \(recorded total\)/); // honest label
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /newYearCountdown\(\)/);
  assert.match(quick, /id: 'countdown', x: 0, y: 2/);
  assert.match(quick, /has-countdown/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Year Review'], 'Retrospectiva do ano');
  assert.equal(pt['New Year Countdown'], 'Contagem pra virada');
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.69.0'), /Novidades da V6\.9/);
  assert.doesNotMatch(releaseNotes('2.69.0'), /Novidades da V69/);
  assert.match(releaseNotes('2.69.0'), /Tema Ano Novo com fogos dourados/);
  assert.match(releaseNotes('2.69.0'), /Retrospectiva do ano no Explorar/);
  assert.doesNotMatch(releaseNotes('2.69.0'), /New Year Theme With|Year Review in Explore/);
});

test('V69: opening recreated from the reference video, own mark, PS only', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const boot = await read('../renderer/js/views/boot.js');
  assert.match(boot, /cb-intro-warning/);
  assert.match(boot, /cb-intro-mark/);
  assert.match(boot, /bootLogoSvg\('cb-intro-logo', 'intro'\)/); // the mark it already had
  assert.match(boot, /introCanvasFx/);
  assert.match(boot, /pressAccepted\(action, info\)/); // only PS/Guide goes on
  assert.doesNotMatch(boot, /cb-press-disc/); // the old white disc is gone
  const css = await read('../renderer/css/boot.css');
  assert.match(css, /\.cb-intro-mark \{[^}]*width: 13rem/); // ring ~7% of 192rem width, second reference video
  assert.match(css, /\.cb-intro-prompt \{[^}]*top: 39%/); // line just above centre, mark below it
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /onOff\('startupScreen', 'Startup Screen', 'The opening every time/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.match(pt['Play with care: if you feel discomfort, stop and rest. Flashing lights can affect sensitive people.'], /Jogue com cuidado/);
  const { releaseNotes } = (await import('../scripts/release-notes.js')).default;
  assert.match(releaseNotes('2.69.0'), /Abertura igual ao vídeo/);
});

test('V70: dark matching opening, no spheres, colored fireworks, wifi in range only', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  // Opening: no orbs anywhere in the direct sequence, dark stage,
  // matching backdrop, black first frame from the page itself.
  const boot = await read('../renderer/js/views/boot.js');
  assert.doesNotMatch(boot, /intro\.orbs|classList\.add\('orbs'\)|cb-beams|cb-flare|cb-float/);
  assert.match(boot, /direct-dark/);
  const css = await read('../renderer/css/boot.css');
  assert.match(css, /\.boot-stage\.direct-dark \.bs-particles/);
  assert.doesNotMatch(css, /#03060c|#0a1a2e/); // no blue wash: the ground is the PS5 theme light
  assert.match(boot, /ps5LightBackground\(\{ className: 'cb-theme-light', entry: 0 \}\)/);
  // Button line in, pair unmoved: same settled size, centre, no drop.
  assert.match(css, /\.cold-boot\.direct\.intro\.press \.cb-intro-mark \{[^}]*transform: scale\(0\.92\)/);
  assert.doesNotMatch(css, /\.cold-boot\.direct\.intro\.press \.cb-intro-mark \{[^}]*top:/);
  assert.doesNotMatch(css, /\.cb-beams|\.cb-flare|\.cb-float|intro\.orbs/);
  // Fluidity (his "meio travado"): still stage, nothing invisible
  // running; backdrop paused until the profile; blurred layers at a
  // quarter of the pixels; dust 30 fps half resolution with sprites;
  // glow pre-drawn, no repainting shadows; hardware acceleration off
  // drops the heavy WebGL layers by itself.
  assert.match(boot, /still: direct && coldBoot/);
  const stage = await read('../renderer/js/ui/bootstage.js');
  assert.match(stage, /this\.particles = still \? null/);
  assert.match(css, /\.cb-backdrop:not\(\.gold\) \.cb-gold/);
  assert.match(css, /animation-play-state: paused/);
  assert.match(css, /\.cb-intro-ps5fx \{[^}]*width: 50%/);
  assert.match(css, /\.cb-theme-light \{[^}]*width: 50%/);
  assert.match(boot, /canvas\.width = Math\.ceil\(w \/ 2\)/);
  assert.match(boot, /1000 \/ 30/);
  assert.match(boot, /bokehSprite/);
  assert.doesNotMatch(css, /settled \.cb-intro-ring \{[^}]*box-shadow: 0 0 1\.6rem/);
  assert.match(boot, /hardwareAcceleration === false/);
  const index = await read('../renderer/index.html');
  assert.match(index, /html,body\{background:#000\}/);
  // Guide during boot never opens the overlay, both backends, and the
  // native side starts in boot state so a restart is covered.
  const controller = await read('../src-tauri/src/controller.rs');
  assert.match(controller, /boot_active: AtomicBool::new\(true\)/);
  assert.match(controller, /boot_active\.load\(Ordering::SeqCst\) \|\| games::launcher_in_front/);
  const main = await read('../main/main.js');
  assert.match(main, /let bootActive = true;/);
  assert.match(main, /if \(bootActive \|\| launcherActive\)/);
  const app = await read('../renderer/js/app.js');
  assert.match(app, /api\.bootState\(false\)/);
  // Colored fireworks: theme, manual effect and salvo share the palette,
  // one colour per burst.
  const { APPEARANCES } = await import('../renderer/js/appearance.js');
  const theme = APPEARANCES.find((a) => a.value === 'ano-novo');
  assert.ok(theme.effectColors.length >= 7);
  const salvo = await read('../renderer/js/ui/newyearfx.js');
  assert.match(salvo, /const COLORS = \['255,214,110', '244,92,84', '92,214,124', '72,200,240', '196,132,246', '248,150,196', '255,255,255'\]/);
  assert.match(salvo, /0\.82 \? r\.c/);
  const fx = await read('../renderer/js/ui/themefx.js');
  assert.match(fx, /0\.82 \? r\.c/);
  // Wi-Fi: only detected in range, grouped best signal, saved ghosts
  // dropped even if an older helper sends them; connect/disconnect kept.
  const { wifiDetectedNetworks } = await import('../renderer/js/system.js');
  const detected = wifiDetectedNetworks({ networks: [
    { ssid: 'Casa', ssidHex: '43617361', signal: 40, security: 'wpa2', saved: true },
    { ssid: 'Casa', ssidHex: '43617361', signal: 85, security: 'wpa2wpa3', saved: false },
    { ssid: 'Longe', ssidHex: '4c6f6e6765', signal: null, security: 'wpa2', saved: true },
    { ssid: 'Vizinho', ssidHex: '56697a', signal: 55, security: 'wpa3', saved: false },
  ] });
  assert.deepEqual(detected.map((n) => [n.ssid, n.signal]), [['Casa', 85], ['Vizinho', 55]]);
  assert.equal(detected[0].security, 'wpa2wpa3'); // strongest reading's real security
  assert.deepEqual(wifiDetectedNetworks({ savedOnly: true, networks: [{ ssid: 'X', signal: 90 }] }), []);
  const helper = await read('../main/native/syshelper.cs');
  assert.doesNotMatch(helper, /savedOnly|ApplySavedFallback|WlanGetProfileList/);
  const sysJs = await read('../renderer/js/system.js');
  assert.doesNotMatch(sysJs, /Saved networks from Windows|t\('Saved'\)/);
  assert.match(sysJs, /api\.wifiConnect/);
  assert.match(sysJs, /api\.wifiDisconnect/);
  const quick = await read('../renderer/js/views/quickmenu.js');
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.doesNotMatch(quick + schema, /Saved by Windows/);
  assert.match(quick, /Open Windows Location Settings/);
  assert.match(schema, /Open Windows Location Settings/);
  // Version naming and accumulated notes: V68, V6.9, V7.0.
  const { releaseNotes, displayVersion } = (await import('../scripts/release-notes.js')).default;
  assert.equal(displayVersion('2.68.0'), 'V68');
  assert.equal(displayVersion('2.69.0'), 'V6.9');
  assert.equal(displayVersion('2.70.0'), 'V7.0');
  assert.match(releaseNotes('2.70.0'), /Novidades da V7\.0/);
  assert.match(releaseNotes('2.70.0'), /sem esferas azuis/);
  assert.match(releaseNotes('2.70.0'), /Fogos coloridos/);
  assert.match(releaseNotes('2.70.0'), /Wi-Fi só mostra redes ao alcance/);
  assert.doesNotMatch(releaseNotes('2.70.0'), /Dark Opening|Colored Fireworks|Wi-Fi Shows Only/);
  const { notesSince } = await import('../renderer/js/patchnotes.js');
  const chain = notesSince('2.67.0', '2.70.0');
  assert.deepEqual(chain.versions.map((v) => v.version), ['2.68.0', '2.69.0', '2.70.0']);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Colored Fireworks'], 'Fogos coloridos');
  assert.equal(pt['Wi-Fi Shows Only Networks in Range'], 'Wi-Fi só mostra redes ao alcance');
  // Explore grid: columns past the sixth keep the fixed card width, so
  // no card is squeezed into a strip (his TV photos).
  const homeCss = await read('../renderer/css/home.css');
  assert.match(homeCss, /\.ex-grid \{[\s\S]*?grid-auto-columns: 50\.4rem;/);
  assert.match(releaseNotes('2.70.0'), /Cartões do Explorar mantêm o tamanho/);
  assert.match(homeCss, /\.explore\.gridmode \.ex-grid/);
  const exploreJs = await read('../renderer/js/ui/explore.js');
  assert.match(exploreJs, /exploreDirection === 'grid'/);
  assert.match(releaseNotes('2.70.0'), /Cartões do Explorar em grade/);
  const storeJs = await read('../renderer/js/views/store.js');
  assert.match(storeJs, /export const cleanDesc/);
  const epicRs = await read('../src-tauri/src/epicstore.rs');
  assert.match(epicRs, /product_content/);
  assert.match(epicRs, /"VaultClosed"/);
  assert.match(releaseNotes('2.70.0'), /Jogo grátis da Epic ganha a página completa/);
  const dlJs = await read('../renderer/js/views/downloads.js');
  assert.doesNotMatch(dlJs, /dl-card-bg/);
  assert.match(dlJs, /In Queue · Waiting for the current download/);
  assert.match(dlJs, /Download Now/);
  assert.match(releaseNotes('2.70.0'), /Tela Downloads, mais parecida com a da Epic/);
  // His TV numbers, approved as-is (2026-12-31): the downloaded count
  // must not move when Gravados is added beside it.
  const { fmtDownloadBytes: fmtDl } = await import('../renderer/js/ui/downloads.js');
  assert.equal(fmtDl(8.0 * 1024 ** 3, 'epic'), '8,0 GB');
  assert.equal(fmtDl(25.8 * 1024 ** 3, 'epic'), '25,8 GB');
  assert.equal(fmtDl(10.7 * 1024 ** 3, 'epic'), '10,7 GB');
  assert.equal(fmtDl(38.1 * 1024 ** 3, 'epic'), '38,1 GB');
});

test('V71: wishlist add/remove/persist shape, alert once, deeper discount, sale end', async () => {
  const { wishlistEntryFrom, applyWishlistPrices, priceCents, wishlistItem } = await import('../renderer/js/ui/wishlist.js');
  const item = { appid: '1238840', name: 'Battlefield 1', art: { capsule: 'c.jpg', header: 'h.jpg', hasCapsule: true }, price: { final: 'R$ 199,00', original: null, discount: 0, finalCents: 19900 } };
  const entry = wishlistEntryFrom(item, 1000);
  assert.equal(entry.store, 'steam');
  assert.equal(entry.addedFinal, 'R$ 199,00');
  assert.equal(entry.addedCents, 19900);
  assert.equal(entry.alertedDiscount, 0);
  // Persisted shape is plain JSON (settings survive restart/update).
  assert.deepEqual(JSON.parse(JSON.stringify(entry)), entry);
  assert.equal(priceCents({ final: 'R$ 1.234,56' }), 123456);
  assert.equal(priceCents({ free: true }), 0);
  // Enters a sale: one alert. Same sale again: no repeat.
  let r = applyWishlistPrices([entry], { 'steam:1238840': { final: 'R$ 9,95', original: 'R$ 199,00', discount: 95, finalCents: 995 } });
  assert.equal(r.alerts.length, 1);
  assert.equal(r.entries[0].lastDiscount, 95);
  r = applyWishlistPrices(r.entries, { 'steam:1238840': { final: 'R$ 9,95', original: 'R$ 199,00', discount: 95, finalCents: 995 } });
  assert.equal(r.alerts.length, 0);
  // Discount grows past the announced one: alerts again.
  r = applyWishlistPrices(r.entries, { 'steam:1238840': { final: 'R$ 4,97', original: 'R$ 199,00', discount: 98, finalCents: 497 } });
  assert.equal(r.alerts.length, 1);
  // Sale ends: announced discount clears, next sale alerts again.
  r = applyWishlistPrices(r.entries, { 'steam:1238840': { final: 'R$ 199,00', original: null, discount: 0, finalCents: 19900 } });
  assert.equal(r.alerts.length, 0);
  assert.equal(r.entries[0].alertedDiscount, 0);
  r = applyWishlistPrices(r.entries, { 'steam:1238840': { final: 'R$ 99,50', original: 'R$ 199,00', discount: 50, finalCents: 9950 } });
  assert.equal(r.alerts.length, 1);
  // Added while already on sale: that sale does not alert.
  const onSale = wishlistEntryFrom({ ...item, price: { final: 'R$ 99,50', original: 'R$ 199,00', discount: 50, finalCents: 9950 } });
  assert.equal(applyWishlistPrices([onSale], { 'steam:1238840': { final: 'R$ 99,50', original: 'R$ 199,00', discount: 50, finalCents: 9950 } }).alerts.length, 0);
  // No answer from the store: entry untouched, no alert.
  assert.equal(applyWishlistPrices([entry], {}).alerts.length, 0);
  // Tile item carries store mark + added price.
  const tile = wishlistItem(r.entries[0]);
  assert.equal(tile.wishlistStore, 'Steam');
  assert.equal(tile.wishlistAddedFinal, 'R$ 199,00');
  assert.equal(tile.price.discount, 50);
});

test('V71: wishlist check never runs in game; store filters and lazy rows wired', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const wish = await read('../renderer/js/ui/wishlist.js');
  assert.match(wish, /state\.running\.size > 0/);
  assert.match(wish, /wishlistAlerts === false/);
  assert.doesNotMatch(wish, /setInterval/);
  const store = await read('../renderer/js/views/store.js');
  // Lazy rows: queued, pumped near focus, no immediate fill in makePage.
  assert.match(store, /queue\(strand, load, refresh = false\)/);
  assert.match(store, /i <= this\.r \+ 2/);
  assert.doesNotMatch(store, /page\.fill\(/);
  // Bigger showcase rows, Coming Soon last.
  for (const row of ['Top Sellers', 'Trending', 'Special Offers', 'Big Discounts', 'Most Played', 'New Releases', 'Free to Play', 'Adventure', 'Open World', 'Racing', 'Horror', 'Strategy', 'Coming Soon']) {
    assert.match(store, new RegExp(`'${row}'`), row);
  }
  // Deals/Browse filters: verified Steam fields only, no invented cap.
  assert.match(store, /review_score_filter/);
  assert.match(store, /categoryids_must_match = \[\{ categoryids: \[28\] \}\]/);
  assert.match(store, /min_discount_percent/);
  assert.doesNotMatch(store, /max_price|price_cap|maxprice/);
  assert.match(store, /key: 'wishlist', label: 'Wishlist'/);
  assert.match(store, /Add to Wishlist/);
  assert.match(store, /Remove from Wishlist/);
  const epic = await read('../src-tauri/src/epicstore.rs');
  assert.match(epic, /priceRange/);
  assert.match(epic, /"currentPrice", "ASC"/);
  assert.match(epic, /"tag": tag\.clone\(\)/);
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /id: 'store'/);
  assert.match(schema, /Wishlist Sale Alerts/);
  const quick = await read('../renderer/js/views/quickmenu.js');
  assert.match(quick, /Wishlist on Sale/);
  assert.match(quick, /checkWishlistPrices\(\)/);
  const home = await read('../renderer/js/views/home.js');
  assert.match(home, /checkWishlistPrices\(\)/);
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  assert.deepEqual(defaults.storeWishlist, []);
  assert.equal(defaults.wishlistAlerts, true);
  // Version naming and notes: V7.1, pt-BR, accumulated chain intact.
  const { releaseNotes, displayVersion } = (await import('../scripts/release-notes.js')).default;
  assert.equal(displayVersion('2.71.0'), 'V7.1');
  assert.match(releaseNotes('2.71.0'), /Novidades da V7\.1/);
  assert.match(releaseNotes('2.71.0'), /Vitrine maior/);
  assert.match(releaseNotes('2.71.0'), /Lista de desejos com aviso de promoção/);
  assert.doesNotMatch(releaseNotes('2.71.0'), /A Bigger Showcase|Wishlist With Sale Alerts/);
  const { notesSince } = await import('../renderer/js/patchnotes.js');
  assert.deepEqual(notesSince('2.68.0', '2.71.0').versions.map((v) => v.version), ['2.69.0', '2.70.0', '2.71.0']);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Add to Wishlist'], 'Adicionar à lista de desejos');
  assert.equal(pt['Wishlist'], 'Lista de desejos');
});

test('V71: players now formatting, pt-BR support, omission on failure', async () => {
  const { fmtPlayers, ptBrSupport, playersNow } = await import('../renderer/js/ui/gameinfo.js');
  assert.equal(fmtPlayers(12345), '12,345'); // en in tests; pt-BR groups with dots
  assert.equal(fmtPlayers(0), '0');
  assert.equal(fmtPlayers(null), null);
  assert.equal(fmtPlayers(-3), null);
  assert.equal(fmtPlayers('x'), null);
  assert.equal(ptBrSupport('English*, Portuguese - Brazil*, Spanish'), 'dubbed');
  assert.equal(ptBrSupport('English, Portuguese - Brazil'), 'text');
  assert.equal(ptBrSupport('English*, Spanish*'), 'absent');
  assert.equal(ptBrSupport(''), null);
  assert.equal(ptBrSupport(null), null);
  // No backend in tests: failure omits, never throws, never invents.
  assert.equal(await playersNow('1238840'), null);
  assert.equal(await playersNow('epic:abc'), null);
  assert.equal(await playersNow(''), null);

  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const info = await read('../renderer/js/ui/gameinfo.js');
  assert.doesNotMatch(info, /setInterval|setTimeout/); // no polling loop
  const store = await read('../renderer/js/views/store.js');
  assert.match(store, /playersNow\(this\.appid\)/);
  assert.match(store, /provider !== 'epic' && this\.players != null/); // Epic omits honestly
  const hub = await read('../renderer/js/ui/gamehub.js');
  assert.match(hub, /playersNow\(g\.steamAppId\)/);
  assert.match(hub, /fillGameInfo/);
  const rs = await read('../src-tauri/src/steamstore.rs');
  assert.match(rs, /GetNumberOfCurrentPlayers/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Players Now'], 'Jogando agora');
  assert.equal(pt['{n} playing now'], '{n} jogando agora');
});

test('V71: paused/queued downloads remembered after restart, finished/cancelled drop, dismissal kept', async () => {
  const { reconcileMemory, noticeFor, pctOf } = await import('../renderer/js/ui/downloadmemory.js');
  const farming = { appid: 'epic:FarmingSimulator22', source: 'epic', gameId: 'epic-fs22', name: 'Farming Simulator 22', status: 'paused', total: 25.8e9, done: 8.0e9, stageTotal: 38.1e9, staged: 10.7e9, since: 100, order: 0 };
  const jurassic = { appid: 'epic:JurassicWorldEvolution2', source: 'epic', gameId: 'epic-jwe2', name: 'Jurassic World Evolution 2', status: 'queued', total: 18e9, done: 0, since: 200, order: 1 };
  const steamPaused = { appid: '578080', source: 'steam', gameId: 'pubg', name: 'PUBG', status: 'paused', total: 40e9, done: 32e9, since: 50, order: 0 };

  // After restart, stores closed/reporting nothing: remembered rows show.
  let r = reconcileMemory([], [farming, jurassic], new Set());
  assert.deepEqual(r.display.map((d) => d.name), ['Jurassic World Evolution 2', 'Farming Simulator 22']); // queued rank before paused
  assert.equal(r.display.find((d) => d.name.startsWith('Farming')).remembered, true);
  assert.equal(pctOf(farming), 31);
  // Queue order remembered in persisted memory.
  assert.deepEqual(r.memory.map((m) => m.order), [0, 1]);

  // Steam paused after restart (manifest row live) wins over memory.
  r = reconcileMemory([{ ...steamPaused, done: 33e9 }], [steamPaused], new Set());
  assert.equal(r.display.length, 1);
  assert.equal(r.display[0].done, 33e9);
  assert.equal(r.display[0].remembered, undefined);

  // Finished (installed, no live row) and cancelled drop off: no ghosts.
  r = reconcileMemory([], [farming, jurassic], new Set(['epic-fs22']));
  assert.deepEqual(r.display.map((d) => d.name), ['Jurassic World Evolution 2']);
  r = reconcileMemory([], [farming, jurassic], new Set(), new Set(['epic:FarmingSimulator22']));
  assert.deepEqual(r.display.map((d) => d.name), ['Jurassic World Evolution 2']);
  assert.equal(r.memory.length, 1);

  // Notice once; dismissal remembered until state changes.
  const n = noticeFor([farming, jurassic], '');
  assert.equal(n.pct, 31);
  assert.equal(noticeFor([farming, jurassic], n.sig), null);
  assert.ok(noticeFor([{ ...farming, done: 12e9 }, jurassic], n.sig)); // percent band changed

  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const epic = await read('../src-tauri/src/epicdownloads.rs');
  assert.match(epic, /Once at start, even with Epic closed/);
  const home = await read('../renderer/js/views/home.js');
  assert.match(home, /checkPausedDownload/);
  const pt = (await import('../renderer/js/locales/pt.js')).default;
  assert.equal(pt['Paused download: {name} — {pct}%'], 'Download pausado: {name} — {pct}%');
});

test('V71: Epic Gravados beside downloaded count (his Jurassic/Farming numbers)', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { writtenOf } = require('../main/epicdownloads.js');
  // Jurassic, his photos 2027-01-01: 4,3/10,3 GB downloaded,
  // Gravados 4,6/10,8 GB — whatever nesting/spelling Epic uses.
  assert.deepEqual(writtenOf({ bpsOngoingStats: { downloadedBytes: 4.3e9, downloadSize: 10.3e9 }, disk: { bytes_written: 4.6e9, install_size: 10.8e9 } }),
    { written: 4.6e9, writeTotal: 10.8e9 });
  // Farming: 8,0/25,8 + Gravados 10,7/38,1.
  assert.deepEqual(writtenOf({ bpsOngoingStats: { downloadedBytes: 8.0e9, downloadSize: 25.8e9, stagedBytes: 10.7e9, totalBuildSize: 38.1e9 } }),
    { written: 10.7e9, writeTotal: 38.1e9 });
  // Not reported: zeroes, line omitted, downloaded never mistaken.
  assert.deepEqual(writtenOf({ bpsOngoingStats: { downloadedBytes: 4.3e9, downloadSize: 10.3e9 } }), { written: 0, writeTotal: 0 });
  const { readFile } = await import('node:fs/promises');
  const view = await readFile(new URL('../renderer/js/views/downloads.js', import.meta.url), 'utf8');
  assert.match(view, /d\.staged > 0/); // Gravados shows with written bytes even without a total
});

test('V71: Explore grade focus walks every card, Downloads selectable', async () => {
  const { gridMoveTarget, EXPLORE_DEFAULT_ORDER } = await import('../renderer/js/ui/explore.js');
  const rs = { news: 2, gamenews: 2, activity: 2, yearreview: 2, pc: 3, friends: 2, downloads: 1, storage: 1, recent: 1, pad: 1, captures: 3 };
  // Same first-fit packing as layout(), grid wraps columns 3 to a band.
  const cols = [];
  const widgets = EXPLORE_DEFAULT_ORDER.map((id) => ({ id, rs: rs[id], cs: 1, shown: true }));
  for (const w of widgets) {
    for (let c = 0; ; c++) {
      cols[c] ||= [false, false, false];
      let placed = false;
      for (let r = 0; r + w.rs <= 3; r++) {
        if (cols[c].slice(r, r + w.rs).some(Boolean)) continue;
        for (let k = r; k < r + w.rs; k++) cols[c][k] = true;
        w.dcol = c % 3; w.drow = Math.floor(c / 3) * 3 + r; placed = true; break;
      }
      if (placed) break;
    }
  }
  const byId = Object.fromEntries(widgets.map((w) => [w.id, w]));
  let cur = byId.news; let stage = 1;
  const go = (dir) => { const hit = gridMoveTarget(widgets, cur, dir, stage, cur.drow); assert.ok(hit, `${dir} from ${cur.id}`); cur = hit.w; stage = hit.stage; return cur.id; };
  // First down lands ON Downloads (the skipped card), confirmable there.
  assert.equal(go('down'), 'downloads');
  assert.equal(stage, 1);
  assert.equal(go('right'), 'storage');
  assert.equal(go('right'), 'recent');
  assert.equal(go('up'), 'activity');
  assert.equal(go('left'), 'gamenews');
  assert.equal(go('left'), 'news');
  // Down through the bottom row, then descend keeping column.
  assert.equal(go('down'), 'downloads');
  assert.equal(go('down'), 'yearreview');
  assert.equal(stage, 2);
  assert.equal(go('right'), 'pc');
  assert.equal(go('right'), 'friends');
  assert.equal(go('left'), 'pc');
  assert.equal(go('left'), 'yearreview');
  assert.equal(go('down'), 'pad');
  assert.equal(go('down'), 'captures');
  // Up walks back step by step, landing on Downloads again.
  assert.equal(go('up'), 'pad');
  assert.equal(go('up'), 'yearreview');
  assert.equal(go('up'), 'downloads');
  assert.equal(stage, 1);
  assert.equal(go('up'), 'news');
  // Every card reachable from news by some walk (BFS over moves).
  const seen = new Set(['news:1']);
  const queue = [[byId.news, 1]];
  while (queue.length) {
    const [w, st] = queue.shift();
    for (const dir of ['up', 'down', 'left', 'right']) {
      const hit = gridMoveTarget(widgets, w, dir, st, w.drow);
      if (!hit) continue;
      const key = `${hit.w.id}:${hit.stage}`;
      if (!seen.has(key)) { seen.add(key); queue.push([hit.w, hit.stage]); }
    }
  }
  for (const id of EXPLORE_DEFAULT_ORDER) assert.ok([...seen].some((k) => k.startsWith(id + ':')), id + ' reachable');
});

test('V71: circled row Downloads/Recent/Windows reachable in his order', async () => {
  const { gridMoveTarget } = await import('../renderer/js/ui/explore.js');
  // His photo order: Downloads | Jogados recentemente | Windows 11 (C:)
  const order = ['news', 'gamenews', 'activity', 'yearreview', 'pc', 'friends', 'downloads', 'recent', 'storage', 'pad', 'captures'];
  const rs = { news: 2, gamenews: 2, activity: 2, yearreview: 2, pc: 3, friends: 2, downloads: 1, recent: 1, storage: 1, pad: 1, captures: 3 };
  const cols = [];
  const widgets = order.map((id) => ({ id, rs: rs[id], cs: 1, shown: true }));
  for (const w of widgets) {
    for (let c = 0; ; c++) {
      cols[c] ||= [false, false, false];
      let placed = false;
      for (let r = 0; r + w.rs <= 3; r++) {
        if (cols[c].slice(r, r + w.rs).some(Boolean)) continue;
        for (let k = r; k < r + w.rs; k++) cols[c][k] = true;
        w.dcol = c % 3; w.drow = Math.floor(c / 3) * 3 + r; placed = true; break;
      }
      if (placed) break;
    }
  }
  const byId = Object.fromEntries(widgets.map((w) => [w.id, w]));
  const go = (from, dir, stage = 1) => gridMoveTarget(widgets, byId[from], dir, stage, byId[from].drow).w.id;
  assert.equal(go('news', 'down'), 'downloads');
  assert.equal(go('gamenews', 'down'), 'recent');
  assert.equal(go('activity', 'down'), 'storage');
  assert.equal(go('downloads', 'right'), 'recent');
  assert.equal(go('recent', 'right'), 'storage');
  assert.equal(go('storage', 'left'), 'recent');
  assert.equal(go('downloads', 'down'), 'yearreview');
  assert.equal(go('recent', 'down'), 'pc');
  assert.equal(go('storage', 'down'), 'friends');
  assert.equal(go('yearreview', 'up', 2), 'downloads');
  assert.equal(go('pc', 'up', 2), 'recent');
  assert.equal(go('friends', 'up', 2), 'storage');
});

test('V71: every Explore card has its own on/off', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const explore = await read('../renderer/js/ui/explore.js');
  const schema = await read('../renderer/js/views/settingsSchema.js');
  const defaults = JSON.parse(await read('../src-tauri/src/default_settings.json'));
  const keys = ['exploreNews','exploreGameNews','exploreMostPlayed','exploreYearReview','explorePc','exploreFriends','exploreDownloads','exploreStorage','exploreRecent','explorePad','exploreCaptures'];
  for (const k of keys) {
    assert.match(explore, new RegExp(`setting: '${k}'`), k + ' widget');
    assert.match(schema, new RegExp(`onOff\\('${k}'`), k + ' settings toggle');
    assert.equal(defaults[k], true, k + ' default on');
  }
  assert.match(explore, /cardToggles/);
  assert.match(explore, /showAllCards/);
  // Focus skips hidden cards in grid moves.
  const { gridMoveTarget } = await import('../renderer/js/ui/explore.js');
  const w = (id, dcol, drow, rs = 1, shown = true) => ({ id, dcol, drow, rs, cs: 1, shown });
  const widgets = [w('news',0,0,2), w('downloads',0,2,1,false), w('yearreview',0,3,2)];
  assert.equal(gridMoveTarget(widgets, widgets[0], 'down', 1, 0).w.id, 'yearreview');
  assert.equal(gridMoveTarget(widgets, widgets[2], 'up', 2, 3).w.id, 'news');
});

test('V71: per-game cover/info refresh rematches corrected name only', async () => {
  const { normalizeGameName, exactNameMatch } = await import('../renderer/js/ui/gameactions.js');
  assert.equal(normalizeGameName('Jurassic World Evolution 2'), 'jurassic world evolution 2');
  assert.equal(exactNameMatch('Jurassic World Evolution 2', [{ name: 'Jurassic World Evolution', appid: 1 }, { name: 'Jurassic World Evolution 2', appid: 2 }]).appid, 2);
  assert.equal(exactNameMatch('JWE2', [{ name: 'Jurassic World Evolution 2', appid: 2 }]), null);
  assert.equal(exactNameMatch('Doom', [{ name: 'Doom', appid: 1 }, { name: 'DOOM', appid: 2 }]), null); // ambiguous -> picker
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const ga = await read('../renderer/js/ui/gameactions.js');
  assert.match(ga, /Find Cover and Information for This Game/);
  assert.match(ga, /refreshGameInfo/);
  assert.match(await read('../src-tauri/src/ipc.rs'), /game:refreshInfo/);
});

test('V71: Telltale Batman variant fuzzy-matches, placeholder pt-BR', async () => {
  const { fuzzyNameMatch } = await import('../renderer/js/ui/gameactions.js');
  const results = [{ name: 'Batman - The Telltale Series', appid: 498240 }, { name: 'Batman: The Enemy Within - The Telltale Series', appid: 675260 }];
  assert.equal(fuzzyNameMatch('Telltale Batman Season 1', results).appid, 498240);
  assert.equal(fuzzyNameMatch('Jurassic World Evolution 2', [{ name: 'Jurassic World Evolution 2', appid: 1244460 }]).appid, 1244460);
  const { readFile } = await import('node:fs/promises');
  const hub = await readFile(new URL('../renderer/js/ui/gamehub.js', import.meta.url), 'utf8');
  assert.doesNotMatch(hub, /No description available yet/);
});

test('V71: Alien Isolation partial match completes art on open', async () => {
  const { fuzzyNameMatch, exactNameMatch } = await import('../renderer/js/ui/gameactions.js');
  assert.equal(exactNameMatch('Alien: Isolation', [{ name: 'Alien: Isolation', appid: 214490 }]).appid, 214490);
  assert.equal(fuzzyNameMatch('Alien Isolation', [{ name: 'Alien: Isolation', appid: 214490 }]).appid, 214490);
  const { readFile } = await import('node:fs/promises');
  const hub = await readFile(new URL('../renderer/js/ui/gamehub.js', import.meta.url), 'utf8');
  assert.match(hub, /completedArt/);
  assert.match(hub, /refreshInfo/);
});

test('V71: profile picture picker shows thumbnails, classics offline, library art', async () => {
  const { profileImageCategories, AVATAR_GLYPHS, isAvatarGlyph } = await import('../renderer/js/ui/profileimages.js');
  const games = [
    { id: 'g1', name: 'Jurassic World Evolution 2', source: 'epic', installed: true, playtime: 10, art: { grid: 'grid.jpg', capsule: 'cap.jpg', hero: 'hero.jpg' } },
    { id: 'g2', name: 'Jurassic World Evolution 2', source: 'steam', installed: true, art: { grid: 'grid.jpg' } },
    { id: 'g3', name: 'Sem Arte', source: 'steam', installed: true, art: {} },
    { id: 'g4', name: 'Oculto', hidden: true, art: { grid: 'grid.jpg' } },
    { id: 'a1', name: 'App', category: 'app', art: { grid: 'grid.jpg' } },
  ];
  const cats = profileImageCategories(games, (g, k) => `app://art/${g.id}/${g.art[k]}`);
  assert.deepEqual(cats.map((c) => c.id), ['characters', 'covers', 'classics']);
  // One tile per game (dedupe by name), thumbnail src present, file kept
  // for the copy into the profile folder.
  assert.equal(cats[0].items.length, 1);
  assert.equal(cats[0].items[0].src, 'app://art/g1/grid.jpg');
  assert.equal(cats[0].items[0].file, 'grid.jpg');
  assert.equal(cats[1].items[0].file, 'cap.jpg');
  // Classics always there (empty library / offline): 8 colours + glyphs.
  const empty = profileImageCategories([], () => null);
  assert.deepEqual(empty.map((c) => c.id), ['classics']);
  assert.equal(empty[0].items.length, 8 + AVATAR_GLYPHS.length);
  assert.equal(isAvatarGlyph('trophy'), true);
  assert.equal(isAvatarGlyph('nope'), false);
});

test('V71: picture pickers visual everywhere, choice persists, missing image falls back', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const picker = await read('../renderer/js/ui/imagepicker.js');
  assert.match(picker, /ip-preview/);
  assert.match(picker, /loading: 'lazy'/);
  assert.match(picker, /action === 'back'/);
  assert.match(picker, /action === 'confirm'/);
  // Profile: settings + welcome open the visual picker, no name-only list.
  const schema = await read('../renderer/js/views/settingsSchema.js');
  assert.match(schema, /openProfilePicturePicker/);
  assert.doesNotMatch(schema, /label: 'Avatar Color'/);
  assert.match(schema, /openWallpaperPicker\('explore'\)/);
  assert.match(schema, /openDesignPicker/);
  const boot = await read('../renderer/js/views/boot.js');
  assert.match(boot, /openProfilePicturePicker\(p\.id\)/);
  assert.doesNotMatch(boot, /Change Color/);
  // Persistence: glyph/image ride settings + profiles list; Home refreshes.
  const profiles = await read('../renderer/js/profiles.js');
  assert.match(profiles, /avatarGlyph/);
  assert.match(profiles, /applyProfilePicture/);
  assert.match(await read('../renderer/js/views/home.js'), /'avatarImage', 'avatarGlyph'/);
  // Copy routes in both backends, plain file name only.
  assert.match(await read('../main/main.js'), /profile:pickArt/);
  assert.match(await read('../main/main.js'), /background:fromArt/);
  const ipc = await read('../src-tauri/src/ipc.rs');
  assert.match(ipc, /"profile:pickArt"/);
  assert.match(ipc, /"background:fromArt"/);
  // Wallpaper: library + Explore categories; Steam art results visual.
  const wp = await read('../renderer/js/ui/wallpaperpicker.js');
  assert.match(wp, /My Games/);
  assert.match(wp, /exploreWallpapers/);
  assert.match(wp, /backgroundFromArt/);
  const tb = await read('../renderer/js/ui/themebackground.js');
  assert.match(tb, /openImagePicker/);
  assert.match(tb, /library_hero\.jpg/);
  assert.match(tb, /Wallpapers From My Games/);
  // File browser: image thumbnails + big preview of the focused file.
  const fb = await read('../renderer/js/ui/filebrowser.js');
  assert.match(fb, /fb-preview/);
  assert.match(fb, /pickingImages/);
  // Missing profile image falls back to initial/glyph under it.
  const av = await read('../renderer/js/ui/avatar.js');
  assert.match(av, /av-img/);
  assert.match(av, /el\.remove\(\)/);
  assert.match(av, /av-glyph/);
});

test('V71: white-box prop animations detected, transparent ones untouched', async () => {
  const { isWhiteBoxSamples, snapshotUrl } = await import('../renderer/js/ui/sona.js');
  const white = [255, 255, 255, 255], clear = [0, 0, 0, 0], dark = [20, 30, 40, 255];
  assert.equal(isWhiteBoxSamples([white, white, white, white, white, white, white, white]), true);
  assert.equal(isWhiteBoxSamples([clear, clear, clear, clear, clear, clear, clear, clear]), false);
  assert.equal(isWhiteBoxSamples([dark, dark, dark, dark, dark, dark, dark, dark]), false);
  assert.equal(isWhiteBoxSamples([white, clear, clear, clear]), false);
  assert.equal(isWhiteBoxSamples([]), false);
  assert.equal(snapshotUrl({ snapshot: 'data:image/png;base64,AA' }), 'data:image/png;base64,AA');
  assert.equal(snapshotUrl({ png: 'data:image/png;base64,BB' }), 'data:image/png;base64,BB');
  assert.equal(snapshotUrl({}), null);
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const host = await read('../renderer/js/ui/sonahost.js');
  assert.match(host, /avatarPropWhiteBox/);
  assert.match(host, /frame\.whiteBox\(\)/);
  assert.match(await read('../renderer/js/ui/sonaoffline.js'), /setClearColor\(0x000000, 0\)/);
});

test('V71: SteamGridDB resolution filter options, counts and matching', async () => {
  const { matchesResolution, resolutionOptions, resolutionLabel } = await import('../renderer/js/ui/sgdbfilter.js');
  const tv = { width: 1920, height: 1080 };
  const items = [
    { width: 3840, height: 1240 }, { width: 3840, height: 1240 },
    { width: 1920, height: 620 }, { width: 1920, height: 1080 },
    { width: 600, height: 900 }, { width: 3840, height: 2160 },
  ];
  assert.equal(matchesResolution(items[0], 'all', tv), true);
  assert.equal(matchesResolution(items[2], 'tv', tv), true); // 1920 wide hero for Full HD TV
  assert.equal(matchesResolution(items[0], 'tv', tv), false);
  assert.equal(matchesResolution(items[3], 'exact:1920x1080', tv), true);
  assert.equal(matchesResolution(items[5], 'exact:3840x2160', tv), true);
  assert.equal(matchesResolution(items[0], 'min:3840', tv), true);
  assert.equal(matchesResolution(items[4], 'min:1920', tv), false);
  const opts = resolutionOptions(items, tv);
  const byId = Object.fromEntries(opts.map((o) => [o.id, o]));
  assert.equal(byId.all.count, 6);
  assert.equal(byId.tv.count, 2);
  assert.equal(byId['exact:3840x1240'].count, 2);
  assert.equal(byId['exact:1920x620'].count, 1);
  assert.equal(byId['min:1920'].count, 5);
  assert.equal(resolutionLabel('tv', tv), 'My TV (1920×1080)');
  const { readFile } = await import('node:fs/promises');
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
  const picker = await read('../renderer/js/ui/steamgriddb.js');
  assert.match(picker, /sgdbResolutionFilter/);
  assert.match(picker, /action === 'y'\) askResolution/);
  assert.match(picker, /No \{filter\} artwork for this game/);
});

test('V71: empty resolution falls back to nearest same-aspect larger, then Todas', async () => {
  const { nearestFallbacks } = await import('../renderer/js/ui/sgdbfilter.js');
  const items = [
    { width: 3840, height: 1240 }, { width: 3840, height: 1240 },
    { width: 1920, height: 620 }, { width: 600, height: 900 },
  ];
  const fb = nearestFallbacks(items, 'exact:1920x1080', { width: 1920, height: 1080 });
  assert.equal(fb[0].id, 'exact:3840x1240'); // larger, closest aspect among larger
  assert.equal(fb[0].count, 2);
  assert.ok(fb.some((f) => f.id === 'exact:1920x620'));
  const { readFile } = await import('node:fs/promises');
  const picker = await readFile(new URL('../renderer/js/ui/steamgriddb.js', import.meta.url), 'utf8');
  assert.match(picker, /No \{filter\} artwork for this game/);
  assert.match(picker, /nearestFallbacks/);
  assert.match(picker, /page < 9/); // counts load pages first
});
