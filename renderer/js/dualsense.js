// What connected PlayStation controllers tell about themselves (battery,
// connection, firmware), read by the helper from the controllers it already
// listens to (main/native/syshelper.cs, PadInfo): DualSense and DualShock 4
// over HID — a DualShock 4 behind DS4Windows still tells the helper its
// battery directly, unless DS4Windows' exclusive mode hides the real pad,
// in which case only its virtual Xbox pad is visible and reports no battery
// (power 'notReported', never an invented level). Settings › Accessories
// shows it, Home's top bar and the quick menu's Accessories icon show the
// battery. Xbox controllers that report a battery (GameInput, XboxPads)
// come in the same list, as model 'xbox' with a name, battery and power only.

import { api, state, emit } from './state.js';
import { t } from './i18n.js';

state.dualsense = [];

function apply(pads) {
  state.dualsense = Array.isArray(pads) ? pads : [];
  emit('dualsense');
}

/** Start listening (once per window: the launcher and the in-game overlay). */
export function initDualsense() {
  api.on('dualsense:state', apply);
  api.dualsenseInfo().then(apply).catch(() => {});
}

/** Read everything again from the controllers (firmware and MAC included). */
export function refreshDualsense() {
  return api.dualsenseInfo(true).then(apply).catch(() => {});
}

export function modelName(p) {
  if (p.model === 'xbox') return p.name || 'Wireless Controller';
  if (p.model === 'dualshock4') return 'DualShock 4 Wireless Controller';
  return p.model === 'edge' ? 'DualSense Edge Wireless Controller' : 'DualSense Wireless Controller';
}

/**
 * What can honestly be said about a controller's battery from the pad list:
 * { kind: 'level', pad } when one reports a level, { kind: 'notReported',
 * pad } when a pad is connected but reports none (a virtual Xbox pad from
 * DS4Windows emulation, or a wired one), { kind: 'none' } with no pad.
 */
export function batterySummary(pads = state.dualsense) {
  const list = Array.isArray(pads) ? pads : [];
  const level = list.find((p) => typeof p.battery === 'number' && p.battery >= 0 && p.battery <= 100);
  if (level) return { kind: 'level', pad: level };
  const full = list.find((p) => p.power === 'full');
  if (full) return { kind: 'level', pad: full };
  const unreported = list.find((p) => p.power === 'notReported');
  if (unreported) return { kind: 'notReported', pad: unreported };
  return list.length ? { kind: 'unknown', pad: list[0] } : { kind: 'none', pad: null };
}

/** Settings › Accessories › Controllers: the battery indicator can be
 * turned off entirely (on by default; only an explicit false hides it). */
export function showControllerBattery() {
  return !state.settings || state.settings.showControllerBattery !== false;
}

/** The battery to show on the quick menu icon: the first controller that reports one. */
export function mainBattery() {
  return state.dualsense.find((p) => typeof p.battery === 'number') || null;
}

/** The PS5's battery icon for a controller: its level (empty to 5%, low to 40,
 *  half to 70, then full, as the PS5 sorts them), with the bolt while charging. */
export function batteryIcon(p) {
  const n = typeof p.battery === 'number' && p.battery >= 0 && p.battery <= 100 ? p.battery : null;
  const level = n === null ? null : n <= 5 ? 'Empty' : n <= 40 ? 'Low' : n <= 70 ? 'Half' : 'Full';
  return p.power === 'full' ? 'batteryCharged'
    : p.power === 'charging' ? (level === null ? 'batteryCharging' : level === 'Full' ? 'batteryCharged' : `batteryCharging${level}`)
      : level === null ? 'batteryUnknown'
        : `battery${level}`;
}

const POWER = {
  discharging: 'Discharging',
  charging: 'Charging',
  full: 'Fully Charged',
  voltage: 'Battery Voltage Problem',
  temperature: 'Battery Temperature Problem',
  error: 'Charging Error',
  unknown: 'Unknown',
  // An Xbox / XInput pad that tells Windows it's wired (on a cable, or a dongle in Xbox 360 mode).
  notReported: 'Battery Not Reported',
};

export function powerLabel(p) {
  return POWER[p.power] || 'Unknown';
}

export function batteryText(p) {
  if (typeof p.battery !== 'number') return t(p.power === 'notReported' ? 'Not Reported' : 'Unknown');
  // XInput only knows 4 levels.
  if (p.approx) return t(p.battery <= 5 ? 'Empty' : p.battery <= 30 ? 'Low' : p.battery <= 60 ? 'Medium' : 'Full');
  return `${p.battery}%`;
}

export function connectionLabel(p) {
  return p.connection === 'usb' ? 'USB' : p.connection === 'wireless' ? 'Wireless' : p.connection === 'xinput' ? 'XInput' : 'Bluetooth';
}
