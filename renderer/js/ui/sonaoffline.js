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
    this.renderer.domElement.style.cssText = 'width:100%;height:100%;display:block';
    this.host.append(this.renderer.domElement);
    this.scene = new THREE.Scene();
    // The editor's own lighting is baked into the textures; a soft key and
    // fill keep the figure readable over dark and light art alike.
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(1.5, 2.5, 3);
    this.scene.add(key);
    this.model = gltf.scene;
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this.model.position.set(-center.x, -box.min.y, -center.z);
    this.pivot = new THREE.Group();
    this.pivot.add(this.model);
    this.scene.add(this.pivot);
    const fov = 32;
    this.camera = new THREE.PerspectiveCamera(fov, w / h, 0.1, 100);
    const fit = (size.y / 2) / Math.tan((fov * Math.PI) / 360);
    this.camera.position.set(0, size.y * 0.52, fit * 1.12);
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
