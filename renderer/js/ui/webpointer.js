// A pointer for a web page shown in the launcher (the setup's SteamGridDB
// <webview>), for the controller: the right stick moves it, cross clicks
// where it is, up and down (or pushing it against the top or bottom edge)
// scroll, and a text field it clicks gets the on-screen keyboard, whose text
// is then typed into the page.

import { h, clamp, replayClass, sleep } from '../util.js';
import { rightStick } from '../input.js';
import { sfx } from '../sound.js';
import { t } from '../i18n.js';

const DEAD = 0.15; // stick travel ignored around the middle
const WHEEL = 120; // one notch of a mouse wheel

export class WebPointer {
  /**
   * @param {HTMLElement} box   what the page fills (the pointer is drawn in it)
   * @param {{ getWeb: () => any, onWake: () => void }} opts
   *   getWeb: the <webview> now (it can be replaced); onWake: the stick was
   *   pushed while the pointer was away (show it, the caller's focus moves to it)
   */
  constructor(box, { getWeb, onWake, speed = 0.45 }) {
    this.box = box;
    this.getWeb = getWeb;
    this.onWake = onWake;
    // Page widths a second at full tilt. The old fixed 1.05 crossed the
    // whole page in about a second and was hard to aim with on the TV.
    this.speed = speed;
    this.el = h('div', { class: 'wp-cursor' });
    box.append(this.el);
    this.x = null;
    this.y = null;
    this.on = false;
    this.last = 0;
    this.wheelAcc = 0;
    this.vx = 0; // smoothed velocity, px/s: the pointer eases in and out
    this.vy = 0;
    this.typing = false;
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.el.remove();
  }

  show() {
    this.on = true;
    this.box.classList.add('pointing');
    if (!this.box.clientWidth) {
      // Shown before the box is laid out (the screen is still being
      // mounted): centre it on the first frame that has a size,
      // instead of parking it in the top-left corner.
      this.x = null;
      this.y = null;
      return;
    }
    if (this.x === null) {
      this.x = this.box.clientWidth / 2;
      this.y = this.box.clientHeight / 2;
    }
    // Never parked outside the page (a resize, a smaller box): the
    // pointer is always on show while its screen is.
    this.x = clamp(this.x, 2, Math.max(2, this.box.clientWidth - 3));
    this.y = clamp(this.y, 2, Math.max(2, this.box.clientHeight - 3));
    this.place();
    this.hover();
  }

  hide() {
    this.on = false;
    this.box.classList.remove('pointing');
  }

  place() {
    this.el.style.transform = `translate(${this.x.toFixed(1)}px, ${this.y.toFixed(1)}px)`;
  }

  /** Where the pointer is, in the page view (which fills the box). */
  at() {
    return {
      x: Math.round(this.x ?? this.box.clientWidth / 2),
      y: Math.round(this.y ?? this.box.clientHeight / 2),
    };
  }

  send(ev) {
    const web = this.getWeb();
    if (!web || !web.isConnected) return false;
    try {
      web.sendInputEvent(ev);
      return true;
    } catch {
      return false;
    }
  }

  hover() {
    this.send({ type: 'mouseMove', ...this.at() });
  }

  loop(now) {
    if (this.dead || !this.box.isConnected) return;
    if (!document.hidden && !document.body.classList.contains('asleep')) {
      if (this.on && this.x === null && this.box.clientWidth) this.show();
      // Keep the in-page pointer synced where the launcher thinks it
      // is, even across a navigation the stick never moved during:
      // the new document's pointer starts at its centre and this
      // mouse-move puts it back under the launcher's pointer.
      if (this.on && this.x !== null && !this.typing && now - (this.lastHover || 0) > 600) {
        this.lastHover = now;
        this.hover();
      }
      const dt = Math.min(0.05, (now - (this.last || now)) / 1000);
      this.last = now;
      const { x, y } = rightStick();
      const mag = Math.hypot(x, y);
      if (mag <= DEAD) {
        this.vx = 0;
        this.vy = 0;
      }
      if (mag > DEAD && !this.typing) {
        // Not while the on-screen keyboard (or anything else) is up over the page.
        // (The overlay the page itself is in doesn't count: a sign-in page, ui/weblogin.js.)
        const host = this.box.closest('#overlays > .overlay');
        const covered = [...document.querySelectorAll('#overlays > .overlay:not(.setup):not(.closing)')].some(
          (o) => o !== host && !(host && host.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_PRECEDING)
        );
        if (!covered) {
          if (!this.on) this.onWake();
          if (this.on) {
            // Slow near the middle for aiming, this.speed page widths a
            // second at full tilt (Settings › Social for the chat pages),
            // eased in and out so it glides instead of jumping, and kept
            // just inside the page so it never vanishes at an edge.
            const k = Math.pow(Math.min(1, (mag - DEAD) / (1 - DEAD)), 1.6);
            const speed = k * this.box.clientWidth * this.speed;
            const w = this.box.clientWidth;
            const hgt = this.box.clientHeight;
            const ease = 1 - Math.exp(-dt * 14);
            this.vx += ((x / mag) * speed - this.vx) * ease;
            this.vy += ((y / mag) * speed - this.vy) * ease;
            this.x = clamp(this.x + this.vx * dt, 2, Math.max(2, w - 3));
            this.y = clamp(this.y + this.vy * dt, 2, Math.max(2, hgt - 3));
            this.place();
            this.hover();
            // Held against the top or bottom edge: the page scrolls that way.
            const edge = (this.y <= 3 && y < -0.4) || (this.y >= hgt - 4 && y > 0.4) ? y : 0;
            if (edge) {
              this.wheelAcc += edge * 1400 * dt;
              if (Math.abs(this.wheelAcc) >= 40) {
                this.wheel(this.wheelAcc);
                this.wheelAcc = 0;
              }
            } else this.wheelAcc = 0;
          }
        }
      }
    }
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Scroll the page under the pointer by px (down when positive). */
  wheel(px) {
    // A wheel turned towards you (down the page) is a negative delta here.
    this.send({ type: 'mouseWheel', ...this.at(), deltaX: 0, deltaY: -Math.round(px), canScroll: true });
  }

  scroll(dir) {
    this.wheel(dir * WHEEL * 2.5);
  }

  scrollX(dir) {
    this.send({ type: 'mouseWheel', ...this.at(), deltaX: -dir * WHEEL * 2.5, deltaY: 0, canScroll: true });
  }

  /** Cross: a click where the pointer is; a text field gets the keyboard. */
  async click() {
    const web = this.getWeb();
    if (!web) return;
    if (!this.on) this.show();
    const p = this.at();
    try {
      web.focus();
    } catch {}
    this.send({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
    this.send({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
    replayClass(this.el, 'press');
    sfx.select();
    await sleep(200);
    if (this.dead) return;
    if (!(await this.typeIfField())) {
      this.release();
      // A click that navigates (a search result, a video) can hand
      // the window focus to the new page after this first release;
      // take it back again as the navigation lands, or the right
      // stick scrolls the page instead of moving the pointer.
      for (const ms of [500, 1200]) {
        setTimeout(() => {
          if (!this.dead && this.on && !this.typing) {
            this.release();
            this.hover();
          }
        }, ms);
      }
    }
  }

  /**
   * The launcher takes the focus back from the page (the controller and keys
   * are its own). Unconditional: the page can hold the window focus even
   * after something of the launcher's took activeElement, and only blurring
   * the page hands that focus back. Resolves once it has (the page is a
   * WebView2 of its own, bridge.js), so a caller opening something of the
   * launcher's over the page can wait for it.
   */
  release() {
    const web = this.getWeb();
    if (!web) return;
    try {
      return Promise.resolve(web.blur()).catch(() => {});
    } catch {}
  }

  /** The page's focused element, if it takes text: open the keyboard for it (true if it did). */
  async typeIfField() {
    const web = this.getWeb();
    if (!web || this.typing) return false;
    let field = null;
    try {
      field = await web.executeJavaScript(`(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const type = (el.type || '').toLowerCase();
        const text = el.isContentEditable || el.tagName === 'TEXTAREA' ||
          (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color', 'hidden'].includes(type));
        if (!text || el.disabled || el.readOnly) return null;
        const r = el.getBoundingClientRect();
        const label = (el.getAttribute('aria-label') || el.placeholder || (el.labels && el.labels[0] && el.labels[0].textContent) || '').trim();
        return { password: type === 'password', value: el.isContentEditable ? el.textContent : el.value, label: label.slice(0, 60), rect: [r.left, r.top, r.width, r.height] };
      })()`);
    } catch {}
    if (!field || this.dead) return false;
    // Where the field is on screen, for the keyboard to go next to it.
    let zoom = 1;
    try {
      zoom = web.getZoomFactor() || 1;
    } catch {}
    const wr = web.getBoundingClientRect();
    const [fx, fy, fw, fh] = field.rect;
    const left = wr.left + fx * zoom;
    const top = wr.top + fy * zoom;
    const anchor = { left, top, width: fw * zoom, height: fh * zoom, right: left + fw * zoom, bottom: top + fh * zoom };
    this.typing = true;
    try {
      // Hand the window focus back to the launcher before the keyboard
      // opens, and wait for it: the click focused the page (click()), and
      // the keyboard's input taking activeElement while the page still
      // held the window focus left the controller reading as unfocused
      // (input.js) — the keyboard showed, but the pad did nothing in it
      // until a mouse click gave the launcher its focus back. The field
      // stays the page's own active element, so the text still lands in it.
      await this.release();
      const { textDialog } = await import('./dialogs.js');
      const v = await textDialog({ title: field.label || t('Text'), value: field.password ? '' : field.value || '', secret: field.password, anchor });
      if (v === null || this.dead || !web.isConnected) return true;
      // Replace what the field holds, as typing would (the page sees the keystrokes' input events).
      await web.executeJavaScript(`(() => {
        const el = document.activeElement;
        if (!el) return;
        if (el.select) el.select();
        else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      })()`);
      web.focus();
      if (v) await web.insertText(v);
      else await web.executeJavaScript(`document.execCommand('delete')`);
    } catch {
    } finally {
      this.typing = false;
      this.release();
    }
    return true;
  }
}
