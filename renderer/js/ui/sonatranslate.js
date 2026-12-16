// Portuguese names for the avatar wardrobe (V39).
//
// 360sona's live wardrobe answers with the items' original English names.
// The offline catalogue has pt-BR marketplace names for many items, but it
// only comes with an SDK download/app id; the live editor has no language
// call. So the editor translates here instead:
//   1. a local dictionary for the generic part of a name (the piece, its
//      colour, material and style), reordered the Portuguese way —
//      "Black leather jacket" becomes "Jaqueta de couro preta";
//   2. proper names (games, brands, characters, quoted titles) stay as
//      they are, because they are names, not English to translate;
//   3. a name whose descriptive part the dictionary cannot finish is
//      translated online in one batch (the same public endpoint the game
//      news uses; only the item name is sent) and cached on this PC, so
//      the next time — online or off — it shows in Portuguese at once.

const CACHE_KEY = 'avatarItemNamesPt.v1';
const CACHE_MAX = 4000;

// The piece itself: English phrase -> [Portuguese, gender f/m for colours].
const NOUNS = [
  ['sunglasses', 'óculos de sol', 'm', true],
  ['sun glasses', 'óculos de sol', 'm', true],
  ['goggles', 'óculos de proteção', 'm', true],
  ['glasses', 'óculos', 'm', true],
  ['shades', 'óculos escuros', 'm', true],
  ['blindfold', 'venda nos olhos', 'f'],
  ['eye patch', 'tapa-olho', 'm'],
  ['eyepatch', 'tapa-olho', 'm'],
  ['monocle', 'monóculo', 'm'],
  ['mask', 'máscara', 'f'],
  ['t-shirt', 'camiseta', 'f'],
  ['tee-shirt', 'camiseta', 'f'],
  ['tee shirt', 'camiseta', 'f'],
  ['tank top', 'regata', 'f'],
  ['hoodie', 'moletom com capuz', 'm'],
  ['sweatshirt', 'moletom', 'm'],
  ['sweater', 'suéter', 'm'],
  ['jacket', 'jaqueta', 'f'],
  ['coat', 'casaco', 'm'],
  ['parka', 'parka', 'f'],
  ['jersey', 'camisa de time', 'f'],
  ['polo shirt', 'camisa polo', 'f'],
  ['shirt', 'camisa', 'f'],
  ['blouse', 'blusa', 'f'],
  ['dress', 'vestido', 'm'],
  ['skirt', 'saia', 'f'],
  ['tee', 'camiseta', 'f'],
  ['top', 'blusa', 'f'],
  ['trousers', 'calça', 'f'],
  ['pants', 'calça', 'f'],
  ['jeans', 'calça jeans', 'f'],
  ['shorts', 'bermuda', 'f'],
  ['leggings', 'legging', 'f'],
  ['sneakers', 'tênis', 'm', true],
  ['trainers', 'tênis', 'm', true],
  ['shoes', 'sapatos', 'm', true],
  ['boots', 'botas', 'f', true],
  ['sandals', 'sandálias', 'f', true],
  ['heels', 'sapatos de salto', 'm', true],
  ['slippers', 'chinelos', 'm', true],
  ['baseball cap', 'boné', 'm'],
  ['cap', 'boné', 'm'],
  ['hat', 'chapéu', 'm'],
  ['helmet', 'capacete', 'm'],
  ['hood', 'capuz', 'm'],
  ['beanie', 'gorro', 'm'],
  ['headband', 'faixa de cabeça', 'f'],
  ['crown', 'coroa', 'f'],
  ['gloves', 'luvas', 'f', true],
  ['wristwatch', 'relógio de pulso', 'm'],
  ['watch', 'relógio', 'm'],
  ['bracelet', 'pulseira', 'f'],
  ['earrings', 'brincos', 'm', true],
  ['earring', 'brinco', 'm'],
  ['ring', 'anel', 'm'],
  ['necklace', 'colar', 'm'],
  ['beard', 'barba', 'f'],
  ['moustache', 'bigode', 'm'],
  ['mustache', 'bigode', 'm'],
  ['hair', 'cabelo', 'm'],
  ['wig', 'peruca', 'f'],
  ['costume', 'fantasia', 'f'],
  ['outfit', 'roupa', 'f'],
  ['suit', 'terno', 'm'],
  ['armour', 'armadura', 'f'],
  ['armor', 'armadura', 'f'],
  ['breastplate', 'peitoral', 'm'],
  ['backpack', 'mochila', 'f'],
  ['bag', 'bolsa', 'f'],
  ['sword', 'espada', 'f'],
  ['shield', 'escudo', 'm'],
  ['guitar', 'guitarra', 'f'],
  ['lightsaber', 'sabre de luz', 'm'],
  ['umbrella', 'guarda-chuva', 'm'],
  ['balloon', 'balão', 'm'],
  ['pet', 'mascote', 'm'],
  ['eyes', 'olhos', 'm', true],
  ['eyebrows', 'sobrancelhas', 'f', true],
  ['mouth', 'boca', 'f'],
  ['nose', 'nariz', 'm'],
  ['chin', 'queixo', 'm'],
  ['ears', 'orelhas', 'f', true],
];

// Descriptors: colour/material/style words around the piece. Values are
// [masculine, feminine] when they agree with the piece, else one string.
const WORDS = {
  black: ['preto', 'preta'], white: ['branco', 'branca'], red: ['vermelho', 'vermelha'],
  blue: ['azul', 'azul'], green: ['verde', 'verde'], yellow: ['amarelo', 'amarela'],
  orange: ['laranja', 'laranja'], purple: ['roxo', 'roxa'], pink: ['rosa', 'rosa'],
  brown: ['marrom', 'marrom'], grey: ['cinza', 'cinza'], gray: ['cinza', 'cinza'],
  gold: ['dourado', 'dourada'], golden: ['dourado', 'dourada'], silver: ['prateado', 'prateada'],
  bronze: ['bronze', 'bronze'], copper: ['cobre', 'cobre'], beige: ['bege', 'bege'],
  cream: ['creme', 'creme'], navy: ['azul-marinho', 'azul-marinho'], teal: ['verde-azulado', 'verde-azulada'],
  turquoise: ['turquesa', 'turquesa'], violet: ['violeta', 'violeta'], crimson: ['carmesim', 'carmesim'],
  scarlet: ['escarlate', 'escarlate'], olive: ['verde-oliva', 'verde-oliva'], khaki: ['caqui', 'caqui'],
  tan: ['castanho-claro', 'castanha-clara'], blonde: ['loiro', 'loira'], blond: ['loiro', 'loira'],
  dark: ['escuro', 'escura'], light: ['claro', 'clara'], bright: ['vivo', 'viva'],
  neon: 'néon', metallic: ['metálico', 'metálica'], metal: 'de metal', carbon: 'de carbono',
  leather: 'de couro', denim: 'jeans', wool: 'de lã', cotton: 'de algodão', silk: 'de seda',
  velvet: 'de veludo', fur: 'de pele', wooden: 'de madeira', wood: 'de madeira',
  plastic: 'de plástico', rubber: 'de borracha', vinyl: 'de vinil', camo: 'camuflado',
  camouflage: 'camuflado', striped: ['listrado', 'listrada'], stripes: 'de listras',
  checked: ['xadrez', 'xadrez'], plaid: ['xadrez', 'xadrez'], floral: 'floral',
  long: ['longo', 'longa'], short: ['curto', 'curta'], sleeveless: 'sem mangas',
  sleeve: 'de manga', sleeves: 'de mangas', hooded: ['com capuz', 'com capuz'],
  zip: 'com zíper', 'full-zip': 'com zíper inteiro', button: 'de botão', buttons: 'de botões',
  vintage: 'vintage', retro: 'retrô', classic: ['clássico', 'clássica'],
  sport: 'esportivo', sports: 'esportivo', formal: 'social', casual: 'casual',
  male: ['masculino', 'masculina'], female: ['feminino', 'feminina'],
  men: ['masculino', 'masculina'], women: ['feminino', 'feminina'],
  man: ['masculino', 'masculina'], woman: ['feminino', 'feminina'],
  boy: 'de menino', girl: 'de menina', kids: 'infantil', child: 'infantil',
  left: ['esquerdo', 'esquerda'], right: ['direito', 'direita'],
  big: 'grande', small: 'pequeno', mini: 'mini', giant: 'gigante',
  round: ['redondo', 'redonda'], square: ['quadrado', 'quadrada'],
  aviator: 'aviador', pilot: 'de piloto', shutter: 'de veneziana', retro2: 'retrô',
  professional: 'profissional', studious: 'de estudante',
  woven: ['trançado', 'trançada'], straw: 'de palha', quilted: ['acolchoado', 'acolchoada'],
  surfer: 'de surfista', hippy: 'hippie', hippie: 'hippie', punk: 'punk', goth: 'gótico', emo: 'emo', ranch: 'de rancho', infinity: 'infinito',
  art: 'de arte', house: 'da casa', jam: 'de geleia', jar: 'de pote',
  tortoise: 'tartaruga', shell: 'casco', carbon2: 'carbono',
  spring: 'de primavera', summer: 'de verão', winter: 'de inverno', autumn: 'de outono', fall: 'de outono',
  christmas: 'de Natal', halloween: 'de Halloween', party: 'de festa', dance: 'de dança',
  racing: 'de corrida', biker: 'de motoqueiro', military: 'militar', army: 'do exército',
  police: 'da polícia', firefighter: 'de bombeiro', doctor: 'de médico', nurse: 'de enfermeira',
  pirate: 'de pirata', cowboy: 'de caubói', ninja: 'ninja', knight: 'de cavaleiro',
  king: 'de rei', queen: 'de rainha', prince: 'de príncipe', princess: 'de princesa',
  superhero: 'de super-herói', hero: 'de herói', villain: 'de vilão',
  robot: 'de robô', alien: 'alienígena', monster: 'de monstro', zombie: 'zumbi',
  skeleton: 'de esqueleto', skull: 'de caveira', dragon: 'de dragão', unicorn: 'de unicórnio',
  cat: 'de gato', dog: 'de cachorro', bear: 'de urso', rabbit: 'de coelho', bunny: 'de coelhinho',
  star: 'de estrela', moon: 'da lua', sun: 'do sol', heart: 'de coração', flower: 'de flor',
  fire: 'de fogo', ice: 'de gelo', snow: 'de neve', rainbow: 'arco-íris',
  logo: 'com logotipo', team: 'do time', home: 'de casa', away: 'de visitante',
  replica: 'réplica', authentic: ['autêntico', 'autêntica'], official: 'oficial',
  limited: ['limitado', 'limitada'], edition: 'edição', special: 'especial',
  deluxe: 'de luxo', premium: 'premium', exclusive: ['exclusivo', 'exclusiva'],
  rare: ['raro', 'rara'], epic: ['épico', 'épica'], legendary: ['lendário', 'lendária'],
  awesome: 'incrível', cool: 'legal', crazy: ['maluco', 'maluca'], funny: ['engraçado', 'engraçada'],
  ugly: ['feio', 'feia'], pretty: ['bonito', 'bonita'], beautiful: ['bonito', 'bonita'],
  new: ['novo', 'nova'], old: ['velho', 'velha'], young: 'jovem',
  first: ['primeiro', 'primeira'], second: ['segundo', 'segunda'], third: ['terceiro', 'terceira'],
  world: 'mundo',
  of: 'de', the: '', and: 'e', with: 'com', for: 'para', in: 'em', on: 'em',
  a: '', an: '', my: ['meu', 'minha'], your: ['teu', 'tua'],
};

const PHRASES = [
  ['full-zip', 'com zíper inteiro'],
  ['long sleeve', 'de manga longa'],
  ['short sleeve', 'de manga curta'],
  ['long-sleeve', 'de manga longa'],
  ['short-sleeve', 'de manga curta'],
  ['art house', 'de arte'],
  ['jam jar', 'de pote de geleia'],
  ['tortoise shell', 'casco de tartaruga'],
  ['metallic carbon', 'de carbono metálico'],
  ['shades of infinity', 'óculos escuros do infinito'],
  ['fur trim', 'acabamento de pele'],
];

function agree(value, gender, plural = false) {
  let out = Array.isArray(value) ? (gender === 'f' ? value[1] : value[0]) : value;
  if (plural && Array.isArray(value)) {
    if (out === 'azul') out = 'azuis';
    else if (/[oa]$/.test(out)) out += 's';
    else if (/e$/.test(out)) out += 's';
  }
  return out;
}

function translateWords(text, gender, plural = false) {
  let out = ` ${text} `;
  for (const [en, pt] of PHRASES) {
    out = out.replace(new RegExp(`\\b${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ` ${pt} `);
  }
  return out
    .split(/(\s+|[-/()])/g)
    .map((tok) => {
      const key = tok.toLowerCase().replace(/['’]s$/, '');
      if (Object.hasOwn(WORDS, key)) return agree(WORDS[key], gender, plural);
      return tok.replace(/['’]s$/, '');
    })
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.)])/g, '$1')
    .replace(/([(])\s+/g, '$1')
    .trim();
}

function descriptive0(before, beforePt) { return beforePt && beforePt.toLowerCase() !== before.toLowerCase(); }
function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * One item name in Portuguese, from the local dictionary alone.
 * "Metallic carbon shades" -> "Óculos escuros de carbono metálico";
 * "Pyromancer Goggles" -> "Óculos de proteção Pyromancer" (the proper
 * name stays). A name with no generic piece in it is returned as it is.
 */
export function translateAvatarItemName(name, lang = 'pt') {
  const original = String(name || '').trim();
  if (!original || lang !== 'pt') return original;
  const lower = ` ${original.toLowerCase()} `;
  let best = null;
  for (const [en, pt, gender, plural] of NOUNS) {
    const at = lower.indexOf(` ${en} `) >= 0 ? lower.indexOf(` ${en} `) : lower.indexOf(` ${en}s `);
    const idx = lower.search(new RegExp(`\\b${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`));
    if (idx < 0) continue;
    const len = en.length;
    if (!best || len > best.len || (len === best.len && idx < best.idx)) best = { en, pt, gender, plural: !!plural, idx: idx - 1, len };
  }
  if (!best) return capitalize(translateWords(original, 'm'));
  const before = original.slice(0, best.idx).trim().replace(/^(\d{2})['’]s$/, 'anos $1');
  const after = original.slice(best.idx + best.len).replace(/^s\b/i, '').trim();
  const beforePt = translateWords(before, best.gender, best.plural);
  const afterPt = translateWords(after, best.gender, best.plural);
  // A short descriptive run before the piece reads after it in Portuguese;
  // a longer run is a proper name/title and stays in front of the piece
  // only when nothing descriptive was translated out of it.
  const beforeWords = before ? before.split(/\s+/).length : 0;
  const proper = before.split(/\s+/).filter((w) => /^[A-ZÀ-Þ]/.test(w) && !Object.hasOwn(WORDS, w.toLowerCase().replace(/['’]s$/, ''))).map((w) => w.replace(/['’]s$/, ''));
  const beforeOrdered = proper.length && descriptive0(before, beforePt) ? [...proper, ...beforePt.split(/\s+/).filter((w) => !proper.includes(w))].join(' ') : beforePt;
  const descriptive = beforePt && beforePt.toLowerCase() !== before.toLowerCase();
  let out;
  if (before) out = `${best.pt} ${beforeOrdered}`;
  else out = best.pt;
  if (afterPt) out = `${out} ${afterPt}`;
  return capitalize(out.replace(/\s+/g, ' ').replace(/\bde infinito\b/g, 'do infinito').replace(/\bde mundo\b/g, 'do mundo').trim());
}

/** Whether the dictionary left descriptive English behind in this name. */
export function avatarNameNeedsTranslation(name, lang = 'pt') {
  if (lang !== 'pt') return false;
  const original = String(name || '');
  let rest = ` ${original.toLowerCase()} `;
  for (const [en] of PHRASES) rest = rest.replace(new RegExp(`\\b${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`, 'g'), ' ');
  for (const [en] of NOUNS) rest = rest.replace(new RegExp(`\\b${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`, 'g'), ' ');
  const tokens = rest.replace(/\b\d+['’]s\b/g, ' ').match(/[a-z][a-z'-]*/g) || [];
  return tokens.some((tok) => {
    const key = tok.replace(/['’]s$/, '');
    if (Object.hasOwn(WORDS, key)) return false;
    // Capitalised in the original: a proper name, kept as it is.
    const cap = new RegExp(`\\b${tok.charAt(0).toUpperCase()}${tok.slice(1)}\\b`);
    return !cap.test(original);
  });
}

function loadCache() {
  try {
    const raw = typeof localStorage !== 'undefined' && localStorage.getItem(CACHE_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

function saveCache(cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete cache[k];
    if (typeof localStorage !== 'undefined') localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

/**
 * Portuguese names for a page of wardrobe items: dictionary and cache at
 * once, then one online batch for whatever descriptive English is left.
 * Resolves to a Map name -> Portuguese name. Never rejects: offline or a
 * failed batch just keeps the dictionary names.
 */
export async function translateAvatarItemNames(names, lang = 'pt', fetchImpl = typeof fetch !== 'undefined' ? fetch : null) {
  const out = new Map();
  const unique = [...new Set((names || []).map((n) => String(n || '').trim()).filter(Boolean))];
  if (lang !== 'pt') {
    for (const n of unique) out.set(n, n);
    return out;
  }
  const cache = loadCache();
  const pending = [];
  for (const n of unique) {
    if (cache[n]) out.set(n, cache[n]);
    else {
      out.set(n, translateAvatarItemName(n, lang));
      if (avatarNameNeedsTranslation(n, lang)) pending.push(n);
    }
  }
  if (!pending.length || !fetchImpl) return out;
  try {
    const joined = pending.join('\n@@@\n');
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt-BR&dt=t&q=${encodeURIComponent(joined)}`;
    const res = await fetchImpl(url);
    if (!res || !res.ok) return out;
    const data = await res.json();
    const text = (Array.isArray(data && data[0]) ? data[0] : []).map((seg) => (Array.isArray(seg) ? seg[0] || '' : '')).join('');
    const parts = text.split(/\n@@@\n|@@@/g).map((s) => s.trim());
    if (parts.length !== pending.length) return out;
    let changed = false;
    pending.forEach((n, i) => {
      const pt = capitalize(parts[i]);
      if (pt && pt.toLowerCase() !== n.toLowerCase()) {
        out.set(n, pt);
        cache[n] = pt;
        changed = true;
      }
    });
    if (changed) saveCache(cache);
  } catch {}
  return out;
}
