// The power options, as the PS5's Power menu (its control centre): rest mode
// first, then turn off, then restart, each with a line on what it does (shown
// under the focused one). For a PC: sleep, turn off and restart, then the
// launcher's own two. The quick menu's Power panel and the welcome screen's
// power button both use them.
//
// Like the PS5, sleep goes at once. Turning off and restarting ask first:
// unlike a PS5, a PC can have unsaved work open in other apps.

import { api, state, setSetting, pushNotification } from './state.js';
import { confirmDialog, optionsMenu } from './ui/dialogs.js';
import { sfx } from './sound.js';

const ask = (title, message, label, fn, quietYes = false) => async () => {
  if (await confirmDialog({ title, message, confirmLabel: label, danger: true, quietYes })) fn();
};

/** Leaving the launcher: the PS5's log-out sound (its body, ~1.5 s), then the window closes. */
export async function exitLauncher() {
  sfx.logOut();
  await new Promise((r) => setTimeout(r, 1500));
  await api.windowAction('close');
}

/**
 * The PC waking up with the launcher on screen (from sleep, as the PS5 from
 * rest mode): fn runs. Seen as the clock jumping ahead between two ticks
 * while the window was showing (nothing runs while the PC sleeps).
 */
export function watchWake(fn) {
  const TICK = 2000;
  let last = Date.now();
  let shown = document.visibilityState === 'visible';
  setInterval(() => {
    const now = Date.now();
    const visible = document.visibilityState === 'visible';
    if (shown && visible && now - last > 30000) fn();
    last = now;
    shown = visible;
  }, TICK);
}

/** Asks first, as both Exit Launcher entries do. */
export const askExit = ask('Exit the launcher?', '', 'Exit', exitLauncher, true);

/** Restarting the launcher itself: same folder, same version, PC untouched. */
export async function restartLauncher() {
  sfx.logOut();
  await new Promise((r) => setTimeout(r, 1500));
  await api.windowAction('restart');
}

/**
 * Sleep timer (V61): Windows counts down and warns before turning off, so
 * the launcher watches nothing — it works with a game open and even if the
 * launcher closes. The deadline in settings is only for showing what is left.
 */
export function shutdownTimerLeft() {
  const until = Number(state.settings.shutdownTimerUntil) || 0;
  return until > Date.now() ? Math.ceil((until - Date.now()) / 60000) : 0;
}
export async function setShutdownTimer(minutes) {
  if (!minutes) {
    await api.power('shutdown-cancel');
    await setSetting('shutdownTimerUntil', 0);
    pushNotification({ title: 'Shutdown timer cancelled', icon: 'powerOff', kind: 'system' });
    return;
  }
  await api.power(`shutdown-${minutes * 60}`);
  await setSetting('shutdownTimerUntil', Date.now() + minutes * 60000);
  pushNotification({
    title: 'Shutdown timer set',
    body: 'The PC turns off in {n} minutes. Windows warns before it does.',
    bodyVars: { n: minutes },
    icon: 'powerOff',
    kind: 'system',
  });
}
async function askShutdownTimer(close) {
  const left = shutdownTimerLeft();
  const pick = await optionsMenu({
    title: 'Turn Off Later',
    items: [
      { label: 'In 30 minutes', icon: 'clock', run: () => 30 },
      { label: 'In 60 minutes', icon: 'clock', run: () => 60 },
      ...(left ? [{ label: 'Cancel the timer', icon: 'close', run: () => 0 }] : []),
    ],
  });
  const minutes = pick && pick.run ? pick.run() : null;
  if (minutes === null || minutes === undefined) return;
  if (minutes && !(await confirmDialog({
    title: 'Turn off the PC later?',
    message: 'Windows turns the PC off when the time ends and warns before it does. Unsaved work in other apps will be lost.',
    confirmLabel: 'Set Timer',
    danger: true,
  }))) return;
  close();
  setShutdownTimer(minutes);
}

export const askRestartLauncher = ask('Restart the launcher?', 'It closes and opens again right away. The PC and Xbox mode stay as they are.', 'Restart', restartLauncher, true);

/** The options: { id, label, desc, icon, run }. `close` runs first for the quick menu's own close. */
export function powerOptions({ close = () => {} } = {}) {
  return [
    {
      id: 'sleep',
      icon: 'rest',
      label: 'Enter Sleep Mode',
      desc: 'Pause your games and apps, and pick up where you left off. Don’t unplug the power cord while your PC is asleep.',
      run: () => (close(), api.power('sleep')),
    },
    {
      id: 'shutdown',
      icon: 'powerOff',
      label: 'Turn Off PC',
      desc: 'Close all games and apps, and turn off your PC. Select this before unplugging the power cord.',
      run: ask('Turn off the PC?', 'Unsaved work in other apps will be lost.', 'Turn Off', () => api.power('shutdown')),
    },
    {
      id: 'shutdown-timer',
      icon: 'clock',
      label: shutdownTimerLeft() ? 'Cancel Shutdown Timer' : 'Turn Off Later',
      desc: shutdownTimerLeft()
        ? 'A shutdown timer is set. Select to change or cancel it.'
        : 'Turn the PC off in 30 or 60 minutes, like a TV sleep timer. Windows warns before it does.',
      run: () => askShutdownTimer(close),
    },
    {
      id: 'restart',
      icon: 'restart',
      label: 'Restart PC',
      desc: 'Close all games and apps, and restart your PC.',
      run: ask('Restart the PC?', 'Unsaved work in other apps will be lost.', 'Restart', () => api.power('restart')),
    },
    {
      id: 'exit',
      icon: 'exit',
      label: 'Exit Launcher',
      desc: 'Close the launcher and go back to the Windows desktop.',
      run: askExit,
    },
    {
      id: 'restart-launcher',
      icon: 'restart',
      label: 'Restart Launcher',
      desc: 'Close the launcher and open it again, without restarting the PC or leaving Xbox mode.',
      run: askRestartLauncher,
    },
    {
      id: 'minimize',
      icon: 'minimize',
      label: 'Minimize Launcher',
      desc: 'Go to the Windows desktop. The launcher keeps running in the background.',
      run: () => (close(), api.windowAction('minimize')),
    },
  ];
}
