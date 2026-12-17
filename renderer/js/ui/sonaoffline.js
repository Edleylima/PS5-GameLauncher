// The saved avatar, drawn from its own GLB model on this PC — no internet.
// The model is exported once from the 360sona editor (ui/sona.js) and kept
// in the data folder's avatars/; Home and the welcome screen show this
// copy, so the figure is there with the connection down and costs nothing
// while a game runs (the host is destroyed, not hidden). Three.js is
// vendored (js/vendor/, MIT) and only loaded when an avatar is shown.

let threePromise = null;
function loadThree() {
  if (!threePromise) {
    threePromise = Promise.all([import('../vendor/three.module.min.js'), import('../vendor/GLTFLoader.js')]).then(([THREE, { GLTFLoader }]) => ({ THREE, GLTFLoader }));
  }
  return threePromise;
}

// The fun ones the exported model carries, in the order Y cycles them:
// applause, a cheer, a pose… whatever of these the model actually has.
export const FUN_CLIPS = ['Applause', 'Hooray!', 'Awww yeah!', 'Check me out!', 'BAM!', 'Boing!', 'Zing!', 'Hahaha!', 'Yes!', 'Bling check', 'Stretch', 'Look around'];

/** The clips to idle, wave and play with, from whatever the model carries. */
export function pickClips(names) {
  const find = (...words) => names.find((n) => words.some((w) => n.toLowerCase().includes(w))) || null;
  return {
    idle: find('standing around', 'idle') || names[0] || null,
    wave: find('hello', 'wave'),
    fun: FUN_CLIPS.filter((n) => names.includes(n)),
    celebrate: find('hooray') || find('applause') || find('yes!'),
  };
}

export class OfflineAvatar {
  constructor(host) {
    this.host = host;
    this.destroyed = false;
    this.turn = 0;
  }

  async show(url, { wave = false } = {}) {
    const { THREE, GLTFLoader } = await loadThree();
    if (this.destroyed) return false;
    const gltf = await new GLTFLoader().loadAsync(url);
    if (this.destroyed) return false;
    const w = this.host.clientWidth || 320;
    const h = this.host.clientHeight || 480;
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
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
        // The bake is not just warm, it is desaturated on his side and
        // back (red cap gone pale). A saturation lift in the shader
        // brings the colour back at every angle; the front, already
        // right, only gets a touch richer.
        m.customProgramCacheKey = () => 'sona-colour';
        m.onBeforeCompile = (shader) => {
          // The bake washes out toward his back (local -z) and sides,
          // while the front is right. Correct by local direction: the
          // front barely changes, the back gets its colour and depth
          // back. No light of ours is involved.
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vSonaP;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSonaP = position;');
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vSonaP;')
            .replace(
              '#include <map_fragment>',
              `#include <map_fragment>
               float sonaBack = 1.0 - smoothstep(-0.08, 0.02, vSonaP.z);
               float sonaSide = smoothstep(0.12, 0.24, abs(vSonaP.x)) * (1.0 - sonaBack);
               float sonaSat = 1.05 + 0.45 * sonaSide + 1.55 * sonaBack;
               float sonaLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
               diffuseColor.rgb = mix(vec3(sonaLum), diffuseColor.rgb, sonaSat);
               diffuseColor.rgb *= 1.0 - 0.38 * sonaBack - 0.06 * sonaSide;
               diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.90, 0.95, 1.08), sonaBack);`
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
    // box (V40). Arms open reach about 1.1x his height across.
    const tan = Math.tan((fov * Math.PI) / 360);
    const fitH = ((size.y / 2) / tan) * 1.12;
    const fitW = (size.y * 0.55) / (tan * (w / h));
    this.camera.position.set(0, size.y * 0.52, Math.max(fitH, fitW));
    this.camera.lookAt(0, size.y * 0.5, 0);
    this.THREE = THREE;
    this.mixer = new THREE.AnimationMixer(this.model);
    this.clips = pickClips(gltf.animations.map((a) => a.name));
    this.byName = (name) => gltf.animations.find((a) => a.name === name);
    this.idleAction = this.clips.idle ? this.mixer.clipAction(this.byName(this.clips.idle)) : null;
    if (this.idleAction) this.idleAction.play();
    this.funIdx = 0;
    this.playing = null;
    // One gesture at a time; when it ends the idle takes over again.
    this.mixer.addEventListener('finished', (e) => {
      if (this.playing && e.action === this.playing) {
        this.playing.fadeOut(0.3);
        this.playing = null;
        if (this.idleAction) this.idleAction.reset().fadeIn(0.3).play();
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
      this.mixer.update(dt);
      this.pivot.rotation.y += (this.turn - this.pivot.rotation.y) * Math.min(1, dt * 8);
      this.renderer.render(this.scene, this.camera);
    };
    tick();
    return true;
  }

  /** Degrees from facing front; the tick eases the pivot round to it. */
  rotate(deg) {
    this.turn = (deg * Math.PI) / 180;
  }

  /** LT/RT: turn a step each press, all the way round if he keeps going. */
  turnBy(deg) {
    this.turn += (deg * Math.PI) / 180;
  }

  /** Play one gesture clip over the idle; a new one replaces the old. */
  playClip(name) {
    if (!this.mixer || !name || this.destroyed) return false;
    const clip = this.byName(name);
    if (!clip) return false;
    if (this.playing) this.playing.fadeOut(0.15);
    // The idle must step aside, or its full weight drowns the gesture.
    if (this.idleAction) this.idleAction.fadeOut(0.2);
    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(this.THREE.LoopOnce);
    action.clampWhenFinished = true;
    action.fadeIn(0.15).play();
    this.playing = action;
    return true;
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
    const name = this.clips.fun[this.funIdx++ % this.clips.fun.length];
    return this.playClip(name);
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
    cancelAnimationFrame(this.raf);
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
    }
    this.scene = null;
    this.model = null;
  }
}
