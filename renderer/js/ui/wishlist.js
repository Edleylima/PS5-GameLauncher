// The store wishlist (V7.1): games saved from the Steam / Epic store
// screens, kept in the launcher's own settings so the list survives a
// restart and an update. It is a LOCAL list on purpose: there is no stable
// route to write to the real Steam account wishlist from here, and hidden
// account automation is not something this launcher does. Prices are
// checked only when Home or a store screen opens (throttled, one small
// request per store), never on a timer and never while a game runs, so
// nothing watches prices behind a game.

import { state, api, setSetting, pushNotification } from '../state.js';
import { t, language } from '../i18n.js';

const STEAM_LANG = { de: 'german', fr: 'french', es: 'spanish', pt: 'brazilian', ru: 'russian', vi: 'vietnamese', zh: 'schinese' };

/** Every saved game, both stores, newest first. */
export function wishlistList() {
  const list = state.settings && state.settings.storeWishlist;
  return Array.isArray(list) ? list.filter((e) => e && e.id && e.name) : [];
}

export function wishlistForStore(provider) {
  return wishlistList().filter((e) => e.store === provider);
}

const keyOf = (store, id) => `${store}:${id}`;

/** The wishlist key of a store item (Steam appid / Epic slug). */
export function wishlistKey(item) {
  if (!item) return '';
  return keyOf(item.store === 'epic' ? 'epic' : 'steam', String(item.appid || ''));
}

export function wishlistEntry(item) {
  const key = wishlistKey(item);
  return wishlistList().find((e) => keyOf(e.store, e.id) === key) || null;
}

export const isWishlisted = (item) => !!wishlistEntry(item);

/** Price in cents from a store item: the backend's own figure when it
 * sends one, else the formatted BRL text ("R$ 1.234,56") read back. */
export function priceCents(price) {
  if (!price || price.free) return price && price.free ? 0 : null;
  if (Number.isFinite(price.finalCents)) return price.finalCents;
  const m = /([\d.]+),(\d{2})/.exec(String(price.final || ''));
  if (!m) return null;
  return Number(m[1].replace(/\./g, '')) * 100 + Number(m[2]);
}

const discountOf = (price) => (price && !price.free && price.discount > 0 ? Math.round(price.discount) : 0);

/** One saved entry from a store item, with the price at the moment it was
 * added so the list can show "when you added it" next to today's price. */
export function wishlistEntryFrom(item, now = Date.now()) {
  const epic = item.store === 'epic';
  return {
    store: epic ? 'epic' : 'steam',
    id: String(item.appid || ''),
    name: item.name || '',
    art: {
      capsule: (item.art && item.art.capsule) || null,
      header: (item.art && item.art.header) || null,
      main: (item.art && item.art.main) || null,
      hasCapsule: !!(item.art && item.art.hasCapsule),
    },
    epicNamespace: epic ? item.epicNamespace || '' : '',
    epicId: epic ? item.epicId || '' : '',
    addedAt: now,
    addedFinal: (item.price && item.price.final) || '',
    addedCents: priceCents(item.price),
    lastFinal: (item.price && item.price.final) || '',
    lastOriginal: (item.price && item.price.original) || '',
    lastDiscount: discountOf(item.price),
    lastCents: priceCents(item.price),
    // The discount already announced for this game. Adding a game that is
    // already on sale announces nothing: the sale was there when it was
    // picked. Only a new sale, or a deeper one, alerts.
    alertedDiscount: discountOf(item.price),
  };
}

/** Add or remove a store game. Returns true when it was added. The toast
 * names the list, so it never reads as the library Favorite. */
export function toggleWishlist(item) {
  if (!item || !item.appid) return false;
  const existing = wishlistEntry(item);
  if (existing) {
    setSetting('storeWishlist', wishlistList().filter((e) => e !== existing));
    pushNotification({ title: 'Removed from Wishlist', body: item.name, icon: 'heart', kind: 'store', silent: true });
    return false;
  }
  setSetting('storeWishlist', [wishlistEntryFrom(item), ...wishlistList()]);
  pushNotification({ title: 'Added to Wishlist', body: item.name, icon: 'heart', kind: 'store', silent: true });
  return true;
}

/** A saved entry as a store item again (tile, game page, Options). */
export function wishlistItem(entry) {
  const discount = entry.lastDiscount || 0;
  return {
    appid: entry.id,
    name: entry.name,
    store: entry.store === 'epic' ? 'epic' : undefined,
    epicNamespace: entry.epicNamespace || '',
    epicId: entry.epicId || '',
    art: { ...(entry.art || {}), hasCapsule: !!(entry.art && entry.art.hasCapsule) },
    price: entry.lastFinal
      ? { final: entry.lastFinal, original: discount ? entry.lastOriginal || null : null, discount }
      : entry.lastCents === 0
        ? { free: true }
        : null,
    wishlistAddedFinal: entry.addedFinal || '',
    wishlistStore: entry.store === 'epic' ? 'Epic Games' : 'Steam',
  };
}

/** Saved games currently on sale, deepest discount first (the quick
 * menu's information panel reads this; no fetching there). */
export function wishlistDeals() {
  if (state.settings && state.settings.wishlistAlerts === false) return [];
  return wishlistList()
    .filter((e) => (e.lastDiscount || 0) > 0)
    .sort((a, b) => (b.lastDiscount || 0) - (a.lastDiscount || 0));
}

/**
 * Fold fresh prices into the list. Pure, for tests.
 * `prices` maps wishlist key -> the store item's price object (or null
 * when the store did not answer for that game: the entry is left alone).
 * Returns { entries, alerts } where an alert is a game that entered a
 * sale or whose discount grew past the one already announced. A sale
 * that ended clears the announced discount, so the next sale alerts
 * again; the same sale never alerts twice.
 */
export function applyWishlistPrices(entries, prices) {
  const alerts = [];
  const next = entries.map((entry) => {
    const price = prices[keyOf(entry.store, entry.id)];
    if (price === undefined || price === null) return entry;
    const discount = discountOf(price);
    const updated = {
      ...entry,
      lastFinal: price.final || (price.free ? '' : entry.lastFinal),
      lastOriginal: price.original || '',
      lastDiscount: discount,
      lastCents: priceCents(price),
    };
    if (discount > (entry.alertedDiscount || 0)) {
      updated.alertedDiscount = discount;
      alerts.push(updated);
    } else if (discount === 0) {
      updated.alertedDiscount = 0;
    }
    return updated;
  });
  return { entries: next, alerts };
}

let lastCheck = 0;
let checking = false;

/**
 * Check wishlist prices once, when Home or a store screen opens.
 * Throttled (30 min from Home, 5 min when a store opens), skipped while
 * a game runs or the launcher sleeps, and skipped entirely when the
 * Settings toggle is off or the list is empty: no timer, no watcher,
 * nothing behind a game. Steam answers in one batch; Epic answers one
 * small request per saved Epic game (its page data), only here.
 */
export async function checkWishlistPrices({ force = false } = {}) {
  const now = Date.now();
  if (checking) return [];
  if (state.settings && state.settings.wishlistAlerts === false) return [];
  if (state.asleep || (state.running && state.running.size > 0)) return [];
  if (now - lastCheck < (force ? 5 : 30) * 60 * 1000) return [];
  const entries = wishlistList();
  if (!entries.length) return [];
  checking = true;
  lastCheck = now;
  try {
    const prices = {};
    const steamIds = entries.filter((e) => e.store === 'steam').map((e) => e.id);
    if (steamIds.length && api.storeItems) {
      const r = await api.storeItems(steamIds, STEAM_LANG[language()] || 'english').catch(() => null);
      for (const it of (r && r.items) || []) prices[keyOf('steam', String(it.appid))] = it.price || null;
    }
    for (const e of entries.filter((x) => x.store === 'epic' && x.epicNamespace && x.epicId)) {
      if (state.running && state.running.size > 0) break; // a game started: stop asking
      const d = await api.epicStoreApp(e.epicNamespace, e.epicId).catch(() => null);
      if (d && d.item) prices[keyOf('epic', e.id)] = d.item.price || null;
    }
    if (!Object.keys(prices).length) return [];
    const { entries: next, alerts } = applyWishlistPrices(entries, prices);
    // A game added/removed while the check ran wins over this snapshot.
    const current = wishlistList();
    const merged = current.map((e) => next.find((n) => keyOf(n.store, n.id) === keyOf(e.store, e.id)) || e);
    await setSetting('storeWishlist', merged);
    for (const a of alerts) {
      if (!merged.some((e) => keyOf(e.store, e.id) === keyOf(a.store, a.id))) continue;
      pushNotification({
        title: t('Wishlist game on sale: {name}', { name: a.name }),
        body: t('-{discount}% · {price} on {store}', {
          discount: a.lastDiscount,
          price: a.lastFinal || '',
          store: a.store === 'epic' ? 'Epic Games' : 'Steam',
        }),
        icon: 'heart',
        kind: 'store',
      });
    }
    return alerts;
  } finally {
    checking = false;
  }
}
