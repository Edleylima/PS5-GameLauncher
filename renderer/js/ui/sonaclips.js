// The 360sona stock clip library (V41): the 100 ready-made animations
// from the project's own table (360sona.com/devs/docs/guides/clips),
// and nothing invented by us. The live runtime only plays the editor's
// 25 clips; the stock library reaches a saved GLB through the SDK
// exporter (sona export --rigged --clips, under our free app id with
// the SDK Licence accepted). Proven limits of that export (V41): at
// most 9 clips per file, the web SDK's glb() only takes the editor
// keys, and a requested clip sometimes does not land — so the backend
// verifies the animations in the file and retries. The action clips
// below ride in a second saved model whose animations play on the
// editor model (same skeleton); every other stock name resolves to
// the editor clip of the same motion, so nothing breaks.
//
// Body variants: nine families have a male and a female clip, a few
// exist for one body only, and four entries are copies of another clip
// (two of them leave the frame) — copies are listed for the export and
// never played.

/** [name, body] — body: 'both' | 'male' | 'female'. The full 100. */
export const STOCK_CLIPS = [
  ['stand_0', 'both'], ['stand_1', 'both'], ['stand_2', 'both'],
  ['clap', 'both'], ['wave', 'both'], ['celebrate', 'both'],
  ['checks_hand_female', 'female'], ['looks_around_female', 'female'],
  ['shifts_weight_female', 'female'], ['fixes_shoe_female', 'female'],
  ['angry_female', 'female'], ['confused_female', 'female'],
  ['laugh_female', 'female'], ['cry_female', 'female'],
  ['shocked_female', 'female'], ['yawn_female', 'female'],
  ['looks_around_male', 'male'], ['stretch_male', 'male'],
  ['shifts_weight_male', 'male'], ['angry_male', 'male'],
  ['confused_male', 'male'], ['laugh_male', 'male'],
  ['cry_male', 'male'], ['shocked_male', 'male'], ['yawn_male', 'male'],
  ['look_down', 'both'], ['look_left', 'both'], ['look_center', 'both'],
  ['look_right', 'both'], ['look_up', 'both'], ['look_down_left', 'both'],
  ['look_down_right', 'both'], ['look_up_left', 'both'],
  ['look_up_right', 'both'], ['sleep', 'both'],
  ['checks_hand_male', 'male'], ['stand_3', 'both'], ['stand_4', 'both'],
  ['stand_5', 'both'], ['stand_6', 'both'], ['stand_7', 'both'],
  ['examine_headwear', 'both'], ['float_up_alt', 'both'],
  ['examine_lower_body', 'both'], ['fist_raise_male_alt', 'male'],
  ['examine_shoes', 'both'], ['fist_pump_male_alt', 'male'],
  ['examine_upper_body', 'both'], ['sleep_alt', 'both'],
  ['spin_left', 'both'], ['spin_right', 'both'], ['raise_arms', 'both'],
  ['fist_raise_male', 'male'], ['fist_pump_male', 'male'],
  ['dance_female', 'female'], ['hop_and_clap_female', 'female'],
  ['jump_turn_right', 'both'], ['jump_turn_left', 'both'],
  ['run_forward', 'both'], ['run_forward_2', 'both'],
  ['step_aside_left', 'both'], ['step_aside_right', 'both'],
  ['jump_squat', 'both'], ['float_spin_celebrate', 'both'],
  ['pick_me', 'both'], ['float_hover', 'both'], ['float_up', 'both'],
  ['float_drop', 'both'], ['run_off', 'both'], ['run_on', 'both'],
  ['run_on_2', 'both'], ['run_on_3', 'both'], ['run_on_4', 'both'],
  ['crouch_to_float', 'both'], ['crouch_cheer', 'both'],
  ['struggle_to_balance', 'both'], ['stumble', 'both'],
  ['crouch_look_around', 'both'], ['baseball_swing', 'both'],
  ['baseball_swing_2', 'both'], ['crawl', 'both'], ['drive', 'both'],
  ['faint', 'both'], ['jump', 'both'], ['jump_climb', 'both'],
  ['kick', 'both'], ['pick_up', 'both'], ['pull', 'both'],
  ['punch', 'both'], ['push', 'both'], ['run_forward_3', 'both'],
  ['side_step_left', 'both'], ['side_step_right', 'both'],
  ['sit', 'both'], ['slap', 'both'], ['slap_2', 'both'],
  ['swim_2', 'both'], ['swim', 'both'], ['walk_forward', 'both'],
  ['stand_gesture', 'both'],
];

/** Copies of another clip: exported with the rest, never played. */
export const STOCK_COPIES = new Set(['float_up_alt', 'fist_raise_male_alt', 'fist_pump_male_alt', 'sleep_alt']);

/** Every stock name, for the SDK export that puts them in the GLB. */
export const STOCK_EXPORT_CLIPS = STOCK_CLIPS.map(([name]) => name);

/**
 * The action clips the native export carries offline (9 is the
 * export's cap; stand_0 is the base every export starts from). All
 * made for both bodies, so no variant choice is needed. The editor
 * model already covers the reactions; these are the motions it lacks.
 */
export const STOCK_ACTION_EXPORT = ['stand_0', 'kick', 'drive', 'punch', 'baseball_swing', 'swim', 'crawl', 'jump', 'sit'];

/**
 * Stock name (or family) -> the editor clip of the same motion, by the
 * display name the live runtime and the saved GLB carry. This is the
 * bridge until a stock export lands; it invents no motion of our own.
 */
export const EDITOR_FALLBACK = {
  wave: 'Hello there!',
  clap: 'Applause',
  celebrate: 'Hooray!',
  raise_arms: 'Yes!',
  fist_raise: 'Yes!',
  fist_pump: 'Yes!',
  pick_me: 'Awww yeah!',
  float_spin_celebrate: 'Check me out!',
  crouch_cheer: 'Hooray!',
  dance: 'Check me out!',
  hop_and_clap: 'Applause',
  laugh: 'Hahaha!',
  angry: 'Grrrrrrrr!',
  cry: '*Tear*',
  yawn: '*Yawn*',
  confused: 'Whuh?',
  shocked: 'Shocked',
  sleep: 'Zzzzzzzzzz',
  looks_around: 'Look around',
  stretch: 'Stretch',
  checks_hand: 'Bling check',
  shifts_weight: '...',
  stand_0: 'Just... standing around',
  stand_1: 'Just... standing around',
  stand_2: 'Just... standing around',
  stand_3: 'Just... standing around',
  stand_4: 'Just... standing around',
  stand_5: 'Just... standing around',
  stand_6: "What's that down there?",
  stand_7: 'Ahhh...',
  stand_gesture: 'Look around',
  look_down: "What's that down there?",
  look_left: 'Look around',
  look_right: 'Look around',
  look_up: 'Look around',
  look_center: 'Just... standing around',
  examine_headwear: 'Bling check',
  examine_upper_body: 'Bling check',
  examine_lower_body: "What's that down there?",
  examine_shoes: 'Stretch',
  fixes_shoe: 'Stretch',
  jump: 'Boing!',
  jump_squat: 'Boing!',
  jump_climb: 'Boing!',
  jump_turn_left: 'Zing!',
  jump_turn_right: 'Zing!',
  crouch_to_float: 'BAM!',
  float_up: 'BAM!',
  float_drop: 'Boing!',
  float_hover: 'Check me out!',
  spin_left: 'Zing!',
  spin_right: 'Zing!',
  run_on: 'Enter stage left',
  run_on_2: 'Enter stage left',
  run_on_3: 'Enter stage left',
  run_on_4: 'Enter stage left',
  run_off: 'Exit stage right',
  stumble: 'Whuh?',
  struggle_to_balance: 'Whuh?',
  faint: 'Shocked',
  kick: 'Yes!',
  drive: 'Look around',
  punch: 'BAM!',
  slap: 'BAM!',
  baseball_swing: 'BAM!',
  baseball_swing_2: 'BAM!',
  crawl: "What's that down there?",
  swim: 'Boing!',
  swim_2: 'Boing!',
  sit: 'Ahhh...',
  walk_forward: 'Enter stage left',
  run_forward: 'Enter stage left',
  run_forward_2: 'Enter stage left',
  run_forward_3: 'Enter stage left',
  push: 'BAM!',
  pull: 'BAM!',
  pick_up: 'Stretch',
  side_step_left: 'Zing!',
  side_step_right: 'Zing!',
  step_aside_left: 'Zing!',
  step_aside_right: 'Zing!',
};

/** The family of a stock name: laugh_male/laugh_female -> laugh. */
export function stockFamily(name) {
  return String(name || '').replace(/_(male|female|alt)$/, '');
}

/** The stock name for this body (1 male, 2 female), family in, name out. */
export function stockForBody(name, body) {
  const fam = stockFamily(name);
  const want = body === 2 ? 'female' : 'male';
  const hit = STOCK_CLIPS.find(([n]) => n === `${fam}_${want}`) || STOCK_CLIPS.find(([n]) => n === fam);
  return hit ? hit[0] : name;
}

/**
 * Resolve a stock name (or family) to an animation the saved model
 * actually carries: the stock clip itself when the export put it
 * there, its body variant, or the editor clip of the same motion.
 * Copies never resolve. Null when the model has none of them.
 */
export function resolveClip(name, available, body = 1) {
  if (!name || !available || !available.length) return null;
  const have = new Set(available);
  const candidates = [name, stockForBody(name, body), stockFamily(name)];
  for (const c of candidates) {
    if (have.has(c) && !STOCK_COPIES.has(c)) return c;
  }
  const editor = EDITOR_FALLBACK[name] || EDITOR_FALLBACK[stockFamily(name)];
  return editor && have.has(editor) ? editor : null;
}

/** The editor display name for a stock name (the live frame's road). */
export function editorNameFor(name) {
  return EDITOR_FALLBACK[name] || EDITOR_FALLBACK[stockFamily(name)] || name;
}

// Pools by moment, stock names only. Body-only entries resolve to the
// variant the avatar's body has, or to their editor twin meanwhile.
export const FUN_STOCK = [
  'kick', 'drive', 'clap', 'celebrate', 'punch', 'baseball_swing',
  'jump', 'spin_left', 'spin_right', 'fist_pump', 'dance',
  'hop_and_clap', 'swim', 'walk_forward', 'run_forward', 'slap',
  'push', 'pull', 'pick_up', 'float_hover', 'pick_me', 'raise_arms',
  'laugh', 'crouch_cheer', 'jump_turn_left', 'side_step_left',
  'side_step_right', 'crawl', 'sit', 'baseball_swing_2', 'slap_2',
];
export const IDLE_STOCK = ['stretch', 'yawn', 'looks_around', 'laugh', 'confused', 'look_down', 'examine_upper_body', 'checks_hand', 'wave', 'shocked', 'clap', 'celebrate'];
export const BORED_STOCK = ['shifts_weight', 'yawn', 'look_down', 'looks_around', 'stand_7', 'confused', 'stretch', 'examine_shoes'];
export const SLEEP_STOCK = ['sleep'];
export const EXPLORE_STOCK = ['looks_around', 'look_down', 'confused', 'shocked', 'stretch', 'wave', 'checks_hand', 'examine_upper_body', 'laugh', 'pick_me'];
export const STORE_STOCK = ['checks_hand', 'pick_me', 'looks_around', 'examine_upper_body', 'clap', 'celebrate', 'laugh', 'wave', 'raise_arms', 'dance'];

/** The Y cycle for this model: stock fun that resolves, no repeats. */
export function funCycle(available, body = 1) {
  const out = [];
  for (const name of FUN_STOCK) {
    const clip = resolveClip(name, available, body);
    if (clip && !out.includes(clip)) out.push(clip);
  }
  return out;
}

/**
 * A shuffle bag (V43): every entry plays once before any repeats, the
 * reshuffle never opens with the clip that just played, and `next`
 * can also avoid one named clip (the last one on screen). This is
 * what stops the same gesture landing three times in a row.
 */
export function makeBag(items, rng = Math.random) {
  const all = [...new Set((items || []).filter(Boolean))];
  let bag = [];
  let last = null;
  const refill = () => {
    bag = [...all];
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    if (bag.length > 1 && bag[0] === last) [bag[0], bag[1]] = [bag[1], bag[0]];
  };
  return {
    next(avoid = null) {
      if (!all.length) return null;
      if (!bag.length) refill();
      let i = bag.findIndex((x) => x !== avoid && x !== last);
      if (i < 0) i = bag.findIndex((x) => x !== avoid);
      if (i < 0) i = 0;
      const [pick] = bag.splice(i, 1);
      last = pick;
      return pick;
    },
    get size() { return all.length; },
  };
}

/**
 * Carryable props with their own animation, performed online through
 * the live frame (wear + play 'Prop'). Ids from the 360sona docs'
 * props page and its wardrobe; the item itself is never saved here —
 * it streams from 360sona for the performance and is gone after.
 */
export const PROP_ITEMS = [
  { id: '00001000-08c0-b2e3-c39f-ec634b4e0824', name: 'Spain Soccer Ball' },
  { id: '00001000-93a6-02f3-ce94-67884d5309cf', name: 'Gravity Hammer' },
  { id: '00001000-f5bb-f2b3-c3ee-4e434c4107f4', name: 'Luke Skywalker Blue Lightsaber' },
  { id: '00001000-c6f4-2253-caa5-9f694d5309cf', name: 'Needler Toy Prop' },
];

/**
 * The animations that belong to the game in focus (V42, varied in
 * V43 so the same one does not repeat: `clip` is the main one, `clips`
 * the themed bag around it. Edley's ask:
 * on FC the main one is football, by itself, no triangle press). Every
 * clip and prop is still the 360sona project's own — `clip` is a stock
 * name for the saved model (offline), `prop` a carryable performed
 * online when the PC has a connection; no connection, the clip plays
 * and nothing errors. First match wins, so the specific games come
 * before the broad kinds. Null for a game with no theme: the fun
 * cycle carries those.
 */
const GAME_THEMES = [
  { id: 'starwars', match: /star wars|jedi|skywalker/, clip: 'punch', clips: ['punch', 'spin_left', 'jump', 'celebrate', 'raise_arms'], prop: 'Luke Skywalker Blue Lightsaber' },
  { id: 'halo', match: /\bhalo\b/, clip: 'punch', clips: ['punch', 'jump', 'spin_right', 'celebrate', 'clap'], prop: 'Gravity Hammer' },
  { id: 'football', match: /\bfc ?\d|fifa|efootball|pes \d|pro evolution|soccer|futebol|football manager|champions league|rocket league/, clip: 'kick', clips: ['kick', 'celebrate', 'clap', 'jump', 'raise_arms', 'hop_and_clap'], prop: 'Spain Soccer Ball' },
  { id: 'racing', match: /forza|gran turismo|\bf1 ?\d|formula|need for speed|\bnfs\b|dirt rally|\bwrc\b|assetto|racing|corrida|mario kart|the crew|grid legends|project cars|beamng|euro truck|american truck/, clip: 'drive', clips: ['drive', 'celebrate', 'raise_arms', 'clap', 'jump'], prop: null },
  { id: 'baseball', match: /mlb|baseball|beisebol/, clip: 'baseball_swing', clips: ['baseball_swing', 'jump', 'celebrate', 'clap'], prop: null },
  { id: 'basketball', match: /nba|basketball|basquete/, clip: 'jump', clips: ['jump', 'celebrate', 'clap', 'spin_left', 'raise_arms'], prop: null },
  { id: 'tennisgolf', match: /tennis|tenis|golf|golfe|\bpga\b/, clip: 'baseball_swing', clips: ['baseball_swing', 'clap', 'celebrate', 'looks_around'], prop: null },
  { id: 'skate', match: /skate|tony hawk|skater/, clip: 'jump', clips: ['jump', 'spin_left', 'spin_right', 'celebrate'], prop: null },
  { id: 'swim', match: /swim|natacao|surf/, clip: 'swim', clips: ['swim', 'jump', 'celebrate', 'clap'], prop: null },
  { id: 'horror', match: /resident evil|silent hill|outlast|amnesia|dead space|alien isolation|horror|terror|five nights|fnaf|phasmophobia/, clip: 'shocked', clips: ['shocked', 'confused', 'look_down', 'crawl', 'looks_around'], prop: null },
  { id: 'fighting', match: /mortal kombat|street fighter|tekken|dragon ball|naruto|smash|fight|boxe|boxing|\bufc\b|\bwwe\b/, clip: 'punch', clips: ['punch', 'jump', 'spin_left', 'slap', 'celebrate'], prop: null },
  { id: 'platformer', match: /mario|sonic|minecraft|roblox|lego|crash|spyro|rayman|astro/, clip: 'jump', clips: ['jump', 'celebrate', 'dance', 'spin_right', 'clap', 'wave'], prop: null },
  { id: 'adventure', match: /zelda|witcher|skyrim|elden|dark souls|god of war|assassin|horizon|ghost of|red dead|uncharted|tomb raider/, clip: 'punch', clips: ['punch', 'spin_left', 'looks_around', 'celebrate', 'raise_arms'], prop: null },
  { id: 'shooter', match: /call of duty|battlefield|counter-strike|valorant|fortnite|apex|doom|wolfenstein|destiny|overwatch|pubg|warzone|rainbow six|gta|grand theft|mafia|cyberpunk|fallout|far cry/, clip: 'punch', clips: ['punch', 'jump', 'spin_right', 'celebrate', 'clap'], prop: null },
];

/** The theme for a game name, or null. Accents and case do not matter. */
export function gameThemeFor(name) {
  const n = String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  if (!n) return null;
  const hit = GAME_THEMES.find((th) => th.match.test(n));
  if (!hit) return null;
  return { id: hit.id, clip: hit.clip, clips: hit.clips || [hit.clip], prop: hit.prop ? PROP_ITEMS.find((p) => p.name === hit.prop) || null : null };
}
