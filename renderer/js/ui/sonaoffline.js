// The saved avatar, drawn from its own GLB model on this PC — no internet.
// The model is exported once from the 360sona editor (ui/sona.js) and kept
// in the data folder's avatars/; Home and the welcome screen show this
// copy, so the figure is there with the connection down and costs nothing
// while a game runs (the host is destroyed, not hidden). Three.js is
// vendored (js/vendor/, MIT) and only loaded when an avatar is shown.

import { resolveClip, funCycle, makeBag, IDLE_STOCK } from './sonaclips.js';

let threePromise = null;
function loadThree() {
  if (!threePromise) {
    threePromise = Promise.all([import('../vendor/three.module.min.js'), import('../vendor/GLTFLoader.js')]).then(([THREE, { GLTFLoader }]) => ({ THREE, GLTFLoader }));
  }
  return threePromise;
}

// Every gesture is a 360sona clip: the stock library's 100 by name
// (ui/sonaclips.js), resolving to the editor clip of the same motion
// while the saved model carries only the editor's 25. Nothing here is
// a motion of ours. Re-exported for the host's pools.
export { IDLE_STOCK, BORED_STOCK, SLEEP_STOCK, EXPLORE_STOCK, STORE_STOCK } from './sonaclips.js';

/** The clips to idle, wave and play with, from whatever the model carries. */
export function pickClips(names, body = 1) {
  const find = (...words) => names.find((n) => words.some((w) => n.toLowerCase().includes(w))) || null;
  return {
    idle: resolveClip('stand_5', names, body) || find('standing around', 'idle') || names[0] || null,
    wave: resolveClip('wave', names, body),
    fun: funCycle(names, body),
    celebrate: resolveClip('celebrate', names, body) || resolveClip('clap', names, body),
  };
}

export class OfflineAvatar {
  constructor(host) {
    this.host = host;
    this.destroyed = false;
    this.turn = 0;
  }

  async show(url, { wave = false, stockUrl = null, fit = 'wide' } = {}) {
    const { THREE, GLTFLoader } = await loadThree();
    if (this.destroyed) return false;
    const gltf = await new GLTFLoader().loadAsync(url);
    // The stock action model (kick, drive, punch…): a second export of
    // the same avatar whose animations play on this figure — same
    // skeleton and bone names, so the clips land as they are. Only the
    // animations are taken; the figure on screen stays the editor
    // model with its reactions. A missing or broken stock file just
    // leaves the editor clips, nothing breaks.
    if (stockUrl) {
      try {
        const stock = await new GLTFLoader().loadAsync(stockUrl);
        const have = new Set(gltf.animations.map((a) => a.name));
        for (const a of stock.animations || []) if (!have.has(a.name)) gltf.animations.push(a);
      } catch {}
    }
    if (this.destroyed) return false;
    if (this.destroyed) return false;
    const w = this.host.clientWidth || 320;
    const h = this.host.clientHeight || 480;
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0); // transparent: Home shows through, never a box
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h);
    // The exported figure is unlit (KHR_materials_unlit): its shading is
    // baked into the textures, and the bake runs warm and washed on his
    // side and back while the front looks right. Neutral tone mapping
    // with a touch less exposure, plus a cool-neutral material tint,
    // pulls the yellow out at every angle without any light of ours —
    // no halo, nothing behind him.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.88;
    this.renderer.domElement.style.cssText = 'width:100%;height:100%;display:block';
    this.host.append(this.renderer.domElement);
    this.scene = new THREE.Scene();
    // The editor's own lighting is baked into the textures, so the figure
    // needs almost nothing from us: one soft, neutral ambient and no key
    // light at all. The old hemisphere + directional pair blew the figure
    // out and read as a halo of light around his back on the TV (V40).
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    this.model = gltf.scene;
    this.model.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        if (m.color) m.color.set(0xdfe7f4);
        // The bake does not just desaturate his side and back, it mixes
        // them toward a warm white: measured on an exported model, a
        // back texel is about 20% of the garment's real colour plus 80%
        // of that white (a red cap, brown trousers, dark hair and a navy
        // stripe all land on the same pale warm grey), while texels
        // facing the editor's camera keep their colour. Saturation
        // cannot undo that — grey has no hue left to lift — so the
        // shader subtracts the wash back out. How washed a texel is
        // follows its bind-pose normal (the direction it faced when the
        // bake was made), not where it sits: the whole back and sides
        // correct evenly, edge to edge, and the front Edley already
        // likes (normal z past ~0.36) is left exactly as it was. No
        // light of ours is involved, so there is no halo either.
        m.customProgramCacheKey = () => 'sona-colour';
        m.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vSonaN;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSonaN = normal;');
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vSonaN;')
            .replace(
              '#include <map_fragment>',
              `#include <map_fragment>
               vec3 sonaN = normalize(vSonaN);
               float sonaWash = 1.0 - smoothstep(0.04, 0.36, sonaN.z);
               // Up-facing texels (cap top, shoulders) keep part of the
               // bake's highlight, as they do from the front.
               sonaWash *= 1.0 - 0.40 * smoothstep(0.55, 0.90, sonaN.y);
               float sonaA = 0.81 * sonaWash;
               // Undo the mix in sRGB space, where it was measured; the
               // wash colour already carries the material tint above, so
               // what comes back is the colour the front shows.
               vec3 sonaC = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(0.4545));
               vec3 sonaAlb = (sonaC - sonaA * vec3(0.832, 0.822, 0.798)) / max(1.0 - sonaA, 0.19);
               // Already-light clothes and skin clip in the bake, so
               // their inversion overshoots: roll the highlights off
               // instead of letting them go neon, and sit the corrected
               // side a touch darker than the key-lit front.
               sonaAlb /= 1.0 + 0.90 * sonaWash * max(sonaAlb - 0.70, vec3(0.0));
               sonaAlb = clamp(sonaAlb, vec3(0.0), vec3(1.0)) * (1.0 - 0.10 * sonaWash);
               // The wash colour runs cool once inverted (its blue was
               // the weakest part of the bake), so warm the result back.
               sonaAlb *= mix(vec3(1.0), vec3(1.05, 1.00, 0.90), sonaWash);
               float sonaLum = dot(sonaAlb, vec3(0.299, 0.587, 0.114));
               sonaAlb = mix(vec3(sonaLum), sonaAlb, 1.0 + 0.25 * sonaWash);
               diffuseColor.rgb = pow(clamp(sonaAlb, vec3(0.0), vec3(1.0)), vec3(2.2));`
            );
        };
      }
    });
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this.model.position.set(-center.x, -box.min.y, -center.z);
    this.pivot = new THREE.Group();
    this.pivot.add(this.model);
    this.scene.add(this.pivot);
    const fov = 32;
    this.camera = new THREE.PerspectiveCamera(fov, w / h, 0.1, 100);
    // Fit his height AND his arm span: fitting height alone in a narrow
    // box cut his hands off mid-gesture, as if he stood in an invisible
    // box (V40). Arms open reach about 1.1x his height across, and a
    // prop in hand reaches a little further, so the width fit is wider
    // than V40's. The height fit keeps headroom above him and the look
    // point sits a touch high, so raised arms and a sword stay in frame;
    // the jumping gestures get a camera step-back on top (playClip).
    const tan = Math.tan((fov * Math.PI) / 360);
    // V42: the drawing box grew a lot on every side (avatar.css) and
    // the camera fits that whole box, so a big animation — a lightsaber
    // swung wide, a kick, a jump — has real room and nothing cuts at
    // an invisible edge (Edley's ask: "faz grande as bordas"). He keeps
    // his old size on screen because the box grew with the fit: the
    // wide fit shows ~0.98 of his height to each side and ~0.83 of his
    // height above his head. The editor's preview is big and closer,
    // with the same generous sides.
    const FITS = { wide: { h: 1.83, w: 0.98, look: 0.74 }, editor: { h: 1.38, w: 0.8, look: 0.52 } };
    const F = FITS[fit] || FITS.wide;
    const fitH = ((size.y / 2) / tan) * F.h;
    const fitW = (size.y * F.w) / (tan * (w / h));
    this.sizeY = size.y;
    this.camDist = Math.max(fitH, fitW);
    // The wide box looks a touch high, so his feet stay down near his
    // name pill (where they stood in V41) and the extra room is above
    // and beside him, where a big animation needs it.
    this.lookY = size.y * F.look;
    this.camY = size.y * (F.look + 0.02);
    this.zoom = 1;
    this.zoomTarget = 1;
    this.baseZoom = 1;
    this.camera.position.set(0, this.camY, this.camDist);
    this.camera.lookAt(0, this.lookY, 0);
    this.elapsed = 0;
    this.THREE = THREE;
    this.mixer = new THREE.AnimationMixer(this.model);
    this.animNames = gltf.animations.map((a) => a.name);
    // The export stamps the body in the file (asset.extras.bodyType):
    // stock clips with a variant per body resolve to his own.
    this.body = (gltf.asset && gltf.asset.extras && gltf.asset.extras.bodyType) || 1;
    this.clips = pickClips(this.animNames, this.body);
    this.byName = (name) => gltf.animations.find((a) => a.name === name);
    this.idleAction = this.clips.idle ? this.mixer.clipAction(this.byName(this.clips.idle)) : null;
    if (this.idleAction) this.idleAction.play();
    this.funIdx = 0;
    this.lastClip = null;
    this.funBag = null;
    this.poolBags = new Map();
    this.playing = null;
    this.queuedClip = null; // asked for mid-gesture: plays after, never over
    // One gesture at a time, and it always runs to its end (V42: a new
    // ask used to cut the animation in the middle — Edley's report).
    // When it ends, the queued gesture takes over, else the idle.
    this.mixer.addEventListener('finished', (e) => {
      if (this.playing && e.action === this.playing) {
        this.playing.fadeOut(0.3);
        this.playing = null;
        this.zoomTarget = this.baseZoom;
        const next = this.queuedClip;
        this.queuedClip = null;
        if (next && !this.destroyed) {
          setTimeout(() => !this.destroyed && this.playClip(next), 280);
        } else if (this.idleAction) this.idleAction.reset().fadeIn(0.3).play();
      }
    });
    if (wave) this.wave();
    else if (this.pendingIntent) {
      const intent = this.pendingIntent;
      this.pendingIntent = null;
      this[intent]();
    }
    this.clock = new THREE.Clock();
    const tick = () => {
      if (this.destroyed) return;
      this.raf = requestAnimationFrame(tick);
      // Out of view or the window hidden: draw nothing (the caller also
      // destroys us outright while a game runs).
      if (document.hidden || !this.host.offsetParent) return;
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.elapsed += dt;
      this.mixer.update(dt);
      if (this.returning) {
        // Coming back to face front on his own (host timer): one slow,
        // even turn the short way round, easing in and out, instead of
        // the quick settle a LT/RT step gets.
        const r = this.returning;
        r.t = Math.min(1, r.t + dt / r.dur);
        const k = r.t * r.t * (3 - 2 * r.t);
        this.pivot.rotation.y = r.from + (r.to - r.from) * k;
        if (r.t >= 1) this.returning = null;
      } else {
        this.pivot.rotation.y += (this.turn - this.pivot.rotation.y) * Math.min(1, dt * 8);
      }
      // The camera steps back for a jump and eases home after it, so no
      // gesture cuts his head, hands or feet at the box edge.
      if (Math.abs(this.zoom - this.zoomTarget) > 0.001) {
        this.zoom += (this.zoomTarget - this.zoom) * Math.min(1, dt * 5);
        this.camera.position.set(0, this.camY + (this.zoom - 1) * this.sizeY * 0.35, this.camDist * this.zoom);
        this.camera.lookAt(0, this.lookY + (this.zoom - 1) * this.sizeY * 0.3, 0);
      }
      this.renderer.render(this.scene, this.camera);
    };
    tick();
    return true;
  }

  /** Degrees from facing front; the tick eases the pivot round to it. */
  rotate(deg) {
    this.returning = null;
    this.turn = (deg * Math.PI) / 180;
  }

  /** LT/RT: turn a step each press, all the way round if he keeps going. */
  turnBy(deg) {
    // A press mid-return takes over from where he actually is, so the
    // figure never jumps to the old target first.
    if (this.returning && this.pivot) this.turn = this.pivot.rotation.y;
    this.returning = null;
    this.turn += (deg * Math.PI) / 180;
  }

  /**
   * Turn back to facing front the short way round, slowly (the host
   * asks after a few seconds left side-on or back-on). Already front,
   * or no model yet: nothing to do. A gesture keeps playing through
   * the turn; the host waits for it to finish before asking.
   */
  faceFront() {
    if (!this.pivot || this.destroyed) return false;
    const from = this.pivot.rotation.y;
    const to = Math.round(from / (Math.PI * 2)) * Math.PI * 2;
    this.turn = to;
    if (Math.abs(to - from) < 0.01) {
      this.returning = null;
      return false;
    }
    // About a second and a half for a half turn, less for a side.
    this.returning = { from, to, t: 0, dur: 0.7 + Math.abs(to - from) / Math.PI * 0.8 };
    return true;
  }

  /**
   * Play one gesture clip over the idle. A gesture already playing is
   * never cut: the new one queues and starts when it ends (V42).
   */
  playClip(name) {
    if (!this.mixer || !name || this.destroyed) return false;
    const clip = this.byName(name);
    if (!clip) return false;
    if (this.playing) {
      // The same clip again right behind itself reads as a repeat:
      // drop it instead of queueing a second showing (V43).
      if (name !== this.lastClip) this.queuedClip = name;
      return true;
    }
    // The idle must step aside, or its full weight drowns the gesture.
    if (this.idleAction) this.idleAction.fadeOut(0.2);
    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(this.THREE.LoopOnce);
    action.clampWhenFinished = true;
    action.fadeIn(0.15).play();
    this.playing = action;
    this.lastClip = name;
    // The camera never moves for a gesture (V43): V42's big borders
    // already hold a jump, and the old step-back only made him shrink
    // and grow again mid-animation, which Edley reported.
    return true;
  }

  /** A quiet gesture of his own while idle; never over a user's.
   *  The pool resolves to distinct clips and plays as a shuffle bag
   *  (V43): everything in it shows before anything repeats, and the
   *  clip that just played never comes straight back. */
  idleGesture(pool = IDLE_STOCK) {
    if (!this.mixer || this.playing || this.destroyed) return false;
    const key = pool.join(',');
    if (!this.poolBags.has(key)) {
      const have = [...new Set(pool.map((n) => resolveClip(n, this.animNames, this.body)).filter(Boolean))];
      if (!have.length) return false;
      this.poolBags.set(key, makeBag(have));
    }
    return this.playClip(this.poolBags.get(key).next(this.lastClip));
  }

  /** One named gesture if the model carries it; queues behind a
   *  gesture already playing instead of cutting it (V42). */
  gesture(name) {
    if (!this.mixer || this.destroyed) return false;
    return this.playClip(resolveClip(name, this.animNames, this.body) || (this.clips && this.clips.wave) || name);
  }

  wave() {
    if (!this.mixer) {
      this.pendingIntent = 'wave';
      return true;
    }
    return this.clips ? this.playClip(this.clips.wave) : false;
  }

  /** Y (or a click on him): the next fun gesture in the cycle. */
  interact() {
    if (!this.mixer) {
      this.pendingIntent = 'interact';
      return true;
    }
    if (!this.clips || !this.clips.fun.length) return this.wave();
    // Shuffle bag, not the same fixed order every session (V43).
    if (!this.funBag) this.funBag = makeBag(this.clips.fun);
    return this.playClip(this.funBag.next(this.lastClip));
  }

  /** An achievement landed while he is on screen. */
  celebrate() {
    if (!this.mixer) {
      this.pendingIntent = 'celebrate';
      return true;
    }
    return this.clips ? this.playClip(this.clips.celebrate) || this.interact() : false;
  }

  destroy() {
    this.destroyed = true;
    this.queuedClip = null;
    cancelAnimationFrame(this.raf);
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
    }
    this.scene = null;
    this.model = null;
  }
}
