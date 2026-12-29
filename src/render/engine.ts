import * as THREE from 'three/webgpu';
import { Fn, float, luminance, mix, renderOutput, smoothstep, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { LightProbeGrid } from 'three/examples/jsm/lighting/LightProbeGrid.js';
import { OIDNDenoiser, TRANSMISSIVE_BACKGROUND_ENVIRONMENT, WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { initUNetFromURL } from 'oidn-webgpu';
import weightsUrl from 'oidn-weights/rt_hdr_alb_nrm.tza?url';
import type { CameraPose } from '../../shared/camera.ts';
import type { Marker, Project, Room, Vec3 } from '../../shared/model.ts';
import { bounds, outerCorners, pointInPolygon, sunPosition } from '../../shared/geometry.ts';
import type { Surface } from '../../shared/dimensions.ts';
import { spotFromHit, type MarkerSpot } from '../../shared/markers.ts';
import { applyPose, ViewControls } from './controls.ts';
import { buildScene, toWorld, type BuiltScene } from './build.ts';
import { furnitureMetals } from './furniture.ts';
import { aluminium, steel } from './materials.ts';
import type { SkyResult } from './sky.ts';

// In verdeckten Fenstern drosselt der Browser requestAnimationFrame oder hält es an. Render-Aufträge
// von Agenten sollen trotzdem zügig fertig werden, deshalb dann der Umweg über einen Kanal.
const nativeFrame = window.requestAnimationFrame.bind(window), channel = new MessageChannel(), waiting: FrameRequestCallback[] = [];
channel.port1.onmessage = () => waiting.shift()?.(performance.now());
const pending = new Set<FrameRequestCallback>();
let unthrottled = false;
const viaChannel = (cb: FrameRequestCallback) => { waiting.push(cb); channel.port2.postMessage(0); };
window.requestAnimationFrame = (cb) => {
  if (document.hidden || unthrottled) { viaChannel(cb); return 0; }
  const once: FrameRequestCallback = (t) => { if (pending.delete(once)) cb(t); };
  pending.add(once);
  return nativeFrame(once);
};
/** Hebt die Drosselung auf, auch für Bilder, die schon beim Browser angemeldet sind. */
function unthrottle(on: boolean) {
  unthrottled = on;
  if (on) for (const cb of [...pending]) viaChannel(cb);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) for (const cb of [...pending]) viaChannel(cb); });
const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
const nextTick = () => new Promise<number>(viaChannel);

/** Stufen eines Fotos: nach jeder Stufe wird entrauscht und angezeigt. */
const STAGES = [{ samples: 12, scale: 0.67 }, { samples: 48, scale: 0.67 }, { samples: 160, scale: 1 }, { samples: 600, scale: 1 }];
/** Rechenaufwand eines Durchgangs, gemessen an einem in voller Auflösung. */
const cost = (i: number) => STAGES[i].scale ** 2;
/** Aufwand, der vor dem ersten Durchgang einer Stufe schon verworfen ist: Bei neuer Auflösung beginnt die Zählung von vorn. */
const SPENT = STAGES.reduce<number[]>((a, s, i) => [...a, !i ? 0 : s.scale === STAGES[i - 1].scale ? a[i - 1] : a[i - 1] + STAGES[i - 1].samples * cost(i - 1)], []);
const progressAt = (i: number, samples: number) => SPENT[i] + Math.min(samples, STAGES[i].samples) * cost(i);

/** Anzahl der Stufen, nach denen ein Foto der jeweiligen Güte fertig ist. */
export const PHOTO_STAGES = { fast: 2, good: 3, fine: 4 };
export type PhotoQuality = keyof typeof PHOTO_STAGES;

/** Rechentempo in Bildpunkten mal Durchgängen je Sekunde: zuletzt gemessen, anfangs der Wert eines M1 Pro. */
const SPEED_KEY = 'photo-speed';
const storedSpeed = () => Number(localStorage.getItem(SPEED_KEY)) || 3.6e6;

/** Ein angefordertes Foto. Nach dem Ende bleibt es bestehen, bis sich Blick oder Szene ändern. */
interface Shot {
  stages: number;
  running: boolean;
  start: number;
  /** Beginn der eigentlichen Rechnung und der Fortschritt zu diesem Zeitpunkt. */
  traced: number;
  base: number;
  progress: number;
  end: number | null;
}

type V3 = [number, number, number];

export interface RenderStatus {
  mode: 'live' | 'photo';
  phase: 'idle' | 'loading' | 'compiling' | 'rendering' | 'done' | 'job';
  /** Fortschritt bis `target`; beim Foto über alle Stufen hinweg und nach Rechenaufwand gewichtet. */
  samples: number;
  target: number;
  /** Laufende Stufe des Fotos, ab 1 gezählt; bei `done` die letzte fertige. */
  stage?: number;
  stages?: number;
  /** Vergangene und geschätzte restliche Sekunden. */
  elapsed?: number;
  remaining?: number;
}

export interface Job { id: string; pose: CameraPose; width: number; height: number; samples: number; cutaway: boolean; furniture: boolean }

/** Alles, was gebaut werden muss. Markierungen liegen nur über dem Bild. */
const shape = (p: Project) => JSON.stringify(p.rooms.map(({ markers, ...room }) => room));

const newShot = (stages: number): Shot => ({ stages, running: true, start: performance.now(), traced: 0, base: 0, progress: 0, end: null });

export class Engine {
  onStatus: (s: RenderStatus) => void = () => {};
  /** edit: bei eingeschalteter Bemaßung mit dem Fadenkreuz getroffen. Die Maus ist dann frei, um Werte einzugeben. */
  onPick: (hit: Surface | null, edit: boolean) => void = () => {};
  /** Der nächste Klick setzt eine Markierung, statt auszuwählen. */
  marking = false;
  /** Bemaßung eingeschaltet: Ein Klick mit dem Fadenkreuz gibt die Maus frei, um Maße einzugeben. */
  measuring = true;
  onMark: (spot: MarkerSpot | null) => void = () => {};
  /** Nackter Raum: Möbel sind ausgeblendet und lassen sich nicht anklicken. */
  private bare = false;
  private views = new Set<() => void>();
  /** Möbel, deren Modell fehlt oder nicht ladbar ist. */
  onMissing: (names: string[]) => void = () => {};
  onPhotoError: (message: string) => void = () => {};
  /** Die Kamera hat sich bewegt; Höhe über dem Boden in Metern. */
  onEyeHeight: (height: number) => void = () => {};

  private renderer!: THREE.WebGPURenderer;
  private pt!: WebGPUPathTracer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, 1, 0.03, 400);
  /** Maus eingefangen oder wieder frei. */
  onLock: (locked: boolean) => void = () => {};
  private controls!: ViewControls;
  private built: BuiltScene | null = null;
  private project: Project | null = null;
  private sun = new THREE.DirectionalLight();
  /** Ersatz für indirektes Licht in der Echtzeit-Modellansicht; innen übernehmen das die Probes. */
  private bounce = new THREE.AmbientLight();
  private probes: LightProbeGrid[] = [];
  private sky: { withSun: THREE.DataTexture; withoutSun: THREE.DataTexture; result: SkyResult } | null = null;
  private skyKey = '';
  private worker = new Worker(new URL('./sky.worker.ts', import.meta.url), { type: 'module' });
  private skyJobs = new Map<number, (r: SkyResult) => void>();
  private skyId = 0;
  private pmrem: THREE.PMREMGenerator | null = null;
  private reflections: THREE.RenderTarget | null = null;

  private raster!: THREE.RenderTarget;
  private traced!: THREE.RenderTarget;
  private meter!: THREE.RenderTarget;
  private rawPreview!: THREE.RenderTarget;
  private quad = new THREE.QuadMesh(new THREE.NodeMaterial());
  private uA = texture(new THREE.Texture());
  private uB = texture(new THREE.Texture());
  private uFade = uniform(0);
  private uExposure = uniform(new THREE.Vector3(1, 1, 1));
  private meterTex = texture(new THREE.Texture());
  private output!: THREE.NodeMaterial;
  private meterMat!: THREE.NodeMaterial;

  /** Belichtung je Farbkanal, enthält also auch den Weißabgleich. */
  private exposure: { live: V3 | null; photo: V3 | null; shown: V3 | null } = { live: null, photo: null, shown: null };
  private metering = false;
  private meterQueue = new Set<'live' | 'photo'>();
  private shot: Shot | null = null;
  private tracedReady = false;
  private stage = 0;
  private ptState: 'stale' | 'ready' = 'stale';
  private loading: Promise<void> | null = null;
  private epoch = 0;
  private ptInside: boolean | null = null;
  private probesStale = true;
  private rasterStale = true;
  private queue: Promise<unknown> = Promise.resolve();
  private busy = false;
  private generation = 0;
  private lastStatus = '';
  private disposed = false;
  /** WebGPU ist eingerichtet. */
  ready = false;

  static supported = () => 'gpu' in navigator;

  async init(canvas: HTMLCanvasElement) {
    const r = new THREE.WebGPURenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    await r.init();
    if (!(r.backend as any).isWebGPUBackend) throw new Error('Dieser Browser stellt kein WebGPU bereit.');
    this.renderer = r;
    r.toneMapping = THREE.NoToneMapping;
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;

    const hdr = (samples: number, depthBuffer: boolean) => new THREE.RenderTarget(4, 4, { type: THREE.HalfFloatType, samples, depthBuffer });
    this.raster = hdr(4, true);
    this.traced = hdr(0, false);
    this.rawPreview = hdr(0, false);
    this.rawPreview.setSize(384, 256);
    this.meter = new THREE.RenderTarget(48, 32, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.uA = texture(this.raster.texture);
    this.uB = texture(this.traced.texture);
    this.meterTex = texture(this.raster.texture);
    this.output = new THREE.NodeMaterial();
    this.output.depthTest = this.output.depthWrite = false;
    this.output.fragmentNode = this.grade();
    this.meterMat = new THREE.NodeMaterial();
    this.meterMat.depthTest = this.meterMat.depthWrite = false;
    this.meterMat.fragmentNode = this.meterNode();

    this.pt = new WebGPUPathTracer(r);
    this.pt.renderToCanvas = false;
    this.pt.synchronizeRenderSize = false;
    this.pt.dynamicLowRes = false;
    this.pt.renderDelay = 0;
    this.pt.fadeDuration = 0;
    this.pt.maxBounces = 10;
    this.pt.filterGlossyFactor = 0.5;
    this.pt.transmissiveBackground = TRANSMISSIVE_BACKGROUND_ENVIRONMENT;
    this.pt.setDenoiser(new OIDNDenoiser({ initUNetFromURL: this.loadDenoiser, auxWeightsUrl: weightsUrl }));

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.normalBias = 0.008;
    this.scene.add(this.sun, this.sun.target, this.bounce);
    this.controls = new ViewControls(this.camera, canvas);
    this.controls.onLock = (locked) => this.onLock(locked);
    this.worker.onmessage = (e) => { this.skyJobs.get(e.data.id)?.(e.data); this.skyJobs.delete(e.data.id); };
    this.picking(canvas);
    this.ready = true;
    void this.loop();
  }

  /**
   * Das Netz erwartet mittlere Helligkeiten. In der Dämmerung sind die Werte tausendfach kleiner und
   * blieben verrauscht, deshalb bekommt jeder Durchgang die gemessene Belichtung als Faktor mit.
   */
  private loadDenoiser = async (...args: Parameters<typeof initUNetFromURL>) => {
    const net = await initUNetFromURL(...args);
    type Inputs = Parameters<typeof net.tileExecute>[0];
    return {
      dispose: () => net.dispose(),
      tileExecute: (inputs: Inputs) => {
        let cancelled = false, abort: (() => void) | undefined;
        void this.rawExposure().catch(() => 1).then((inputScale) => {
          // Ein verdecktes, aber noch sichtbares Fenster bekommt kaum Bildtakte; Zeitgeber laufen dort weiter.
          const scheduling = this.shot?.running && !document.hidden ? 'event-loop' : 'animation-frame';
          if (!cancelled) abort = net.tileExecute({ ...inputs, inputScale, scheduling } as Inputs);
        });
        return () => { cancelled = true; abort?.(); };
      },
    };
  };

  /** Belichtung des noch nicht entrauschten Bildes. */
  private async rawExposure(): Promise<number> {
    this.pt.renderTo(this.rawPreview, { output: 'accumulated' });
    return Math.min(1e6, Math.max(1e-3, (await this.measure(this.rawPreview.texture))[1]));
  }

  /** Belichten, Tonwertkurve wie bei einem Kamerabild, dann sRGB. */
  private grade() {
    return Fn(() => {
      const st = uv();
      const c = mix(this.uA.sample(st).rgb, this.uB.sample(st).rgb, this.uFade).max(0).mul(this.uExposure);
      const mapped = renderOutput(vec4(c, 1), THREE.AgXToneMapping, THREE.SRGBColorSpace).rgb;
      // AgX ist bewusst flau; Kontrast und Sättigung wie bei einem entwickelten Foto.
      const curve = mix(mapped, smoothstep(float(0.0), float(1.0), mapped), 0.42);
      const l = luminance(curve);
      return vec4(mix(vec3(l), curve, 1.08).clamp(0, 1), 1);
    })();
  }

  private meterNode() {
    return Fn(() => {
      const st = uv();
      const o = 0.004, t = (x: number, y: number) => this.meterTex.sample(st.add(vec2(x, y))).rgb.clamp(0, 500);
      return vec4(t(-o, -o).add(t(o, -o)).add(t(-o, o)).add(t(o, o)).mul(0.25), 1);
    })();
  }

  /** Zeichnet ohne die aktuelle Zielfläche zu verändern. */
  private draw(material: THREE.NodeMaterial, target: THREE.RenderTarget | null) {
    const r = this.renderer, old = r.getRenderTarget();
    r.setRenderTarget(target);
    this.quad.material = material;
    this.quad.render(r);
    r.setRenderTarget(old);
  }

  /**
   * Belichtungs- und Weißabgleichsautomatik wie bei einer Kamera: mittlere Helligkeit ohne
   * ausgebrannte Fenster und tiefe Schatten, Farbstich nur teilweise korrigiert, damit
   * Lichtstimmungen erhalten bleiben.
   */
  private async measure(source: THREE.Texture): Promise<V3> {
    this.meterTex.value = source;
    this.draw(this.meterMat, this.meter);
    const { width, height } = this.meter, px = (await this.renderer.readRenderTargetPixelsAsync(this.meter, 0, 0, width, height)) as Float32Array;
    const v: { l: number; c: V3 }[] = [], stride = Math.floor(px.length / height);
    for (let j = 0; j < height; j++)
      for (let i = 0; i < width; i++) {
        const k = j * stride + i * 4, c: V3 = [px[k], px[k + 1], px[k + 2]], l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        if (Number.isFinite(l)) v.push({ l, c });
      }
    v.sort((a, b) => a.l - b.l);
    const cut = v.slice(Math.floor(v.length * 0.08), Math.floor(v.length * 0.86)), n = Math.max(1, cut.length);
    const mean = Math.exp(cut.reduce((s, x) => s + Math.log(Math.max(x.l, 1e-6)), 0) / n);
    // Dunkle Räume bleiben etwas dunkler, wie das Auge es erwartet.
    const ev = 0.3 / Math.max(mean, 1e-5) ** 0.94;
    // Je Pixel normierte Farbe mitteln, damit helle Flächen nicht dominieren.
    const tint = [0, 1, 2].map((c) => cut.reduce((s, x) => s + x.c[c] / Math.max(x.l, 1e-6), 0) / n);
    const gain = tint.map((t) => Math.min(1.8, Math.max(0.6, (1 / Math.max(t, 1e-3)) ** 0.62)));
    const keep = 0.2126 * tint[0] * gain[0] + 0.7152 * tint[1] * gain[1] + 0.0722 * tint[2] * gain[2] || 1;
    return gain.map((g) => (g / keep) * ev) as V3;
  }

  private bias = () => 2 ** (this.project?.exposure ?? 0);

  // ---------- Szene ----------

  setProject(p: Project): Promise<void> {
    const gen = ++this.generation;
    return this.enqueue(async () => {
      if (gen !== this.generation) return;
      const before = this.project;
      const geometry = !before || !this.built || shape(before) !== shape(p);
      // Erst bauen, dann übernehmen: Scheitert der Aufbau, bleibt der vorige Stand gültig.
      const next = geometry ? await buildScene(p) : null;
      this.project = p;
      this.controls.setProject(p);
      if (next) {
        // Der Path-Tracer liest die alte Geometrie eventuell noch ein.
        await this.settle();
        this.built?.dispose();
        this.built = next;
        this.scene.add(next.root);
        if (next.missing.length) this.onMissing(next.missing);
      }
      const light = await this.updateSky(p);
      if (geometry || light) this.invalidate();
      else this.rasterStale = true;
    });
  }

  /** Blendet alle Möbel aus oder wieder ein. Auch ihr Schatten und ihr Einfluss auf das Licht verschwinden. */
  setBare(on: boolean) {
    if (this.bare === on) return;
    this.bare = on;
    this.invalidate();
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => {}).then(fn);
    this.queue = run;
    return run;
  }

  private async settle() {
    while (this.loading) await this.loading.catch(() => {});
  }

  private invalidate() {
    this.epoch++;
    this.ptState = 'stale';
    this.probesStale = this.rasterStale = true;
    this.dropPhoto();
  }

  private async updateSky(p: Project): Promise<boolean> {
    const s = sunPosition(p.site.latitude, p.daylight.month, p.daylight.day, p.daylight.hour);
    // Der Grundriss kann gegen Norden gedreht sein.
    const req = { azimuth: s.azimuth - p.site.north, elevation: s.elevation, clouds: p.daylight.clouds, width: 2048 }, key = JSON.stringify(req), changed = key !== this.skyKey;
    const area = p.rooms.length ? bounds(p.rooms.flatMap((r) => r.points)) : null;
    if (changed) {
      this.skyKey = key;
      const id = ++this.skyId;
      const r = await new Promise<SkyResult>((res) => { this.skyJobs.set(id, res); this.worker.postMessage({ id, ...req }); });
      const tex = (d: Uint16Array) => {
        const t = new THREE.DataTexture(d as any, r.width, r.height, THREE.RGBAFormat, THREE.HalfFloatType);
        t.mapping = THREE.EquirectangularReflectionMapping;
        t.minFilter = t.magFilter = THREE.LinearFilter;
        t.wrapS = THREE.RepeatWrapping;
        t.needsUpdate = true;
        return t;
      };
      this.sky?.withSun.dispose();
      this.sky?.withoutSun.dispose();
      this.sky = { withSun: tex(r.withSun), withoutSun: tex(r.withoutSun), result: r };
      const lum = Math.max(...r.sun);
      this.sun.visible = lum > 1e-4;
      this.sun.color.setRGB(...(r.sun.map((v) => v / (lum || 1)) as [number, number, number]), THREE.LinearSRGBColorSpace);
      this.sun.intensity = lum;
      this.bounce.color.setRGB(...(r.ground.map((v) => v * 0.22) as V3), THREE.LinearSRGBColorSpace);
    }
    if (area) {
      const e = (s.elevation * Math.PI) / 180, a = ((s.azimuth - p.site.north) * Math.PI) / 180, R = Math.hypot(area.maxX - area.minX, area.maxY - area.minY) / 2 + 3;
      const c = new THREE.Vector3((area.minX + area.maxX) / 2, 1, -(area.minY + area.maxY) / 2);
      this.sun.target.position.copy(c);
      this.sun.position.set(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).multiplyScalar(R * 2).add(c);
      Object.assign(this.sun.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 0.1, far: R * 4 });
      // Zwei Millimeter: Mehr ließe an Deckenkanten Licht durchscheinen.
      this.sun.shadow.bias = -0.002 / (R * 4);
      this.sun.shadow.camera.updateProjectionMatrix();
    }
    return changed;
  }

  /** Schaltet Sichtbarkeiten für Innen- oder Modellansicht, für Echtzeit oder Path-Tracing und für den nackten Raum. */
  private arrange(inside: boolean, traced: boolean, bare = this.bare) {
    const b = this.built, s = this.scene;
    if (!b || !this.sky) return;
    for (const o of b.ceilings) o.visible = inside;
    b.ground.visible = !inside;
    for (const o of b.furniture) o.visible = !bare;
    for (const o of b.tracedOnly) o.visible = traced;
    for (const o of b.rasterOnly) o.visible = !traced;
    this.sun.visible = !traced && this.sun.intensity > 1e-4;
    this.bounce.visible = !inside && !traced;
    for (const g of this.probes) g.visible = inside && !traced;
    s.background = this.sky.withoutSun;
    // Echtzeit innen: Himmelslicht kommt aus den Probes, sonst schiene es durch Wände.
    s.environment = traced ? this.sky.withSun : inside ? null : this.sky.withoutSun;
  }

  private bakeProbes() {
    for (const g of this.probes) { g.removeFromParent(); g.dispose(); }
    this.probes = [];
    if (!this.project) return;
    this.arrange(true, false);
    for (const room of this.project.rooms) {
      // Bis zur Außenkante der Wände, damit auch die Laibungen Licht bekommen. Die Probes selbst liegen
      // jeweils eine halbe Zelle weiter innen und damit im Raum.
      const b = bounds(outerCorners(this.project, room).flatMap((o) => [o.start, o.end])), w = b.maxX - b.minX, d = b.maxY - b.minY, n = (v: number, max: number) => Math.max(1, Math.min(max, Math.round(v / 0.85)));
      const g = new LightProbeGrid(w + 0.02, room.height + 0.02, d + 0.02, n(w, 12), Math.max(3, n(room.height, 5)), n(d, 12));
      g.position.set((b.minX + b.maxX) / 2, room.height / 2, -(b.minY + b.maxY) / 2);
      this.scene.add(g);
      g.updateMatrixWorld();
      this.probes.push(g);
    }
    // Zwei Durchgänge, damit auch Licht aus Nachbarräumen ankommt.
    for (const g of this.probes) g.bake(this.renderer, this.scene, { cubemapSize: 16, near: 0.02, far: 200, bounces: 2 });
    this.captureReflections();
    this.probesStale = false;
  }

  /** Umgebung für Metall in der Echtzeitansicht; das Himmelslicht aus den Probes ist rein diffus. */
  private captureReflections() {
    this.pmrem ??= new THREE.PMREMGenerator(this.renderer);
    const metals = [steel(), aluminium(), ...furnitureMetals()], inside = this.controls.inside;
    for (const m of metals) m.envMap = null;
    const position = inside ? this.camera.position.clone() : new THREE.Vector3();
    const old = this.reflections;
    this.reflections = this.pmrem.fromScene(this.scene, 0, 0.05, 200, { size: 128, position } as any);
    for (const m of metals) { m.envMap = this.reflections.texture; m.needsUpdate = true; }
    old?.dispose();
  }

  private async loadTracer(inside: boolean, camera: THREE.PerspectiveCamera, bare = this.bare) {
    // Immer nur ein Ladevorgang: Ein zweiter würde den ersten abbrechen und einen falschen Zustand hinterlassen.
    await this.settle();
    const epoch = this.epoch;
    this.ptState = 'stale';
    this.arrange(inside, true, bare);
    this.scene.updateMatrixWorld(true);
    this.loading = this.pt.setScene(this.scene, camera);
    try {
      await this.loading;
      this.ptInside = inside;
      // Hat sich die Szene inzwischen geändert, muss neu geladen werden.
      this.ptState = epoch === this.epoch ? 'ready' : 'stale';
    } finally {
      this.loading = null;
      this.arrange(this.controls.inside, false);
    }
  }

  // ---------- Hauptschleife ----------

  private async loop() {
    let last = performance.now();
    while (!this.disposed) {
      // Ein laufendes Foto wartet auf die Grafikkarte statt auf den Bildschirm und bleibt so auch hinter anderen Fenstern schnell.
      const eager = this.shot?.running && this.ptState === 'ready' && !this.loading && !this.busy && !this.pt.compiling;
      if (eager) await this.gpuDone().catch(() => {});
      const now = await (eager ? nextTick() : nextFrame());
      if (this.disposed) return;
      if (document.hidden && !this.shot?.running) { await new Promise<void>((r) => document.addEventListener('visibilitychange', () => r(), { once: true })); last = performance.now(); continue; }
      if (this.busy) continue;
      try {
        this.frame(now, (now - last) / 1000);
      } catch (e) {
        console.error(e);
      }
      last = now;
    }
  }

  private frame(now: number, dt: number) {
    const r = this.renderer;
    if (!this.built || !this.sky) return;
    if (this.resize()) {
      this.rasterStale = true;
      if (this.shot?.running) this.beginPhoto(this.shot.stages);
      else this.dropPhoto();
    }
    if (this.controls.update(dt)) { this.rasterStale = true; this.dropPhoto(); this.onEyeHeight(this.eyeHeight); }
    const inside = this.controls.inside;

    if (this.rasterStale) {
      if (inside && this.probesStale && this.project!.rooms.length) this.bakeProbes();
      this.arrange(inside, false);
      r.setRenderTarget(this.raster);
      r.render(this.scene, this.camera);
      r.setRenderTarget(null);
      this.rasterStale = false;
      void this.autoExpose('live');
      for (const f of this.views) f();
    }

    if (this.shot?.running) this.trace(inside, this.shot);
    else if (this.shot) this.report({ mode: 'photo', phase: 'done', samples: 0, target: 0, stage: this.stage, stages: this.shot.stages });
    else this.report({ mode: 'live', phase: 'idle', samples: 0, target: 0 });

    // Weich vom Echtzeitbild zum Foto überblenden, Belichtung angleichen.
    const goal = this.tracedReady ? 1 : 0;
    this.uFade.value = goal ? Math.min(1, this.uFade.value + dt / 0.45) : 0;
    const want = goal && this.exposure.photo ? this.exposure.photo : this.exposure.live;
    if (want) {
      const s = this.exposure.shown;
      this.exposure.shown = s ? (s.map((x, i) => x * (want[i] / x) ** Math.min(1, dt * 7)) as V3) : want;
      this.uExposure.value.set(...this.exposure.shown).multiplyScalar(this.bias());
      this.uA.value = this.raster.texture;
      this.uB.value = this.traced.texture;
      this.draw(this.output, null);
    }
  }

  /** Berechnet ein Foto der aktuellen Ansicht. Die Kamera steht so lange still. */
  startPhoto(quality: PhotoQuality) {
    if (!this.built || !this.sky || !this.project?.rooms.length || this.shot?.running) return;
    const stages = PHOTO_STAGES[quality];
    this.controls.freeze(true);
    // Ein vorhandenes Foto derselben Ansicht wird weitergerechnet statt neu begonnen.
    if (this.shot && this.stage < stages && this.ptState === 'ready' && this.ptInside === this.controls.inside) {
      this.shot = newShot(stages);
      this.enterStage(this.stage);
    } else this.beginPhoto(stages);
  }

  /** Voraussichtliche Dauer in Sekunden. Was für diese Ansicht schon gerechnet ist, zählt nicht mehr mit. */
  photoSeconds(quality: PhotoQuality): number {
    if (!this.ready) return 0;
    const last = PHOTO_STAGES[quality] - 1, spent = this.shot && this.stage > 0 ? progressAt(this.stage - 1, Infinity) : 0;
    return ((progressAt(last, Infinity) - spent) * this.raster.width * this.raster.height) / storedSpeed();
  }

  /** Hält die Berechnung an. Das Bild der letzten fertigen Stufe bleibt stehen. */
  cancelPhoto() {
    if (!this.shot?.running) return;
    if (!this.tracedReady) return this.dropPhoto();
    this.shot.running = false;
    this.controls.freeze(false);
  }

  private beginPhoto(stages: number) {
    this.shot = newShot(stages);
    this.tracedReady = false;
    this.stage = 0;
    if (this.ptState === 'ready') { this.pt.updateCamera(); this.enterStage(0); }
  }

  private dropPhoto() {
    if (this.shot?.running) this.controls.freeze(false);
    this.shot = null;
    this.tracedReady = false;
    this.stage = 0;
  }

  /** Das fertige Foto als PNG, oder null, wenn es keins gibt. */
  async photoImage(): Promise<Blob | null> {
    if (!this.shot || this.shot.running || !this.tracedReady) return null;
    const image = new THREE.RenderTarget(this.raster.width, this.raster.height, { type: THREE.UnsignedByteType, depthBuffer: false });
    try {
      const gain = this.exposure.photo ?? (await this.measure(this.traced.texture));
      this.uExposure.value.set(...gain).multiplyScalar(this.bias());
      this.uFade.value = 1;
      this.uB.value = this.traced.texture;
      this.draw(this.output, image);
      return await this.encode(image);
    } finally {
      image.dispose();
    }
  }

  private enterStage(i: number) {
    const s = STAGES[i];
    this.stage = i;
    this.pt.maxSamples = s.samples;
    this.pt.setSize(Math.max(1, Math.round(this.raster.width * s.scale)), Math.max(1, Math.round(this.raster.height * s.scale)));
  }

  private trace(inside: boolean, shot: Shot) {
    const now = performance.now(), time = { stages: shot.stages, elapsed: Math.floor((now - shot.start) / 1000) };
    if (this.loading) return this.report({ mode: 'photo', phase: 'loading', samples: 0, target: 0, ...time });
    if (this.ptState === 'stale' || this.ptInside !== inside) {
      this.report({ mode: 'photo', phase: 'loading', samples: 0, target: 0, ...time });
      this.enterStage(0);
      this.tracedReady = false;
      this.loadTracer(inside, this.camera).catch((e) => {
        console.error(e);
        if (this.shot === shot) this.dropPhoto();
        this.onPhotoError(`Das Foto konnte nicht berechnet werden: ${e instanceof Error ? e.message : String(e)}`);
      });
      return;
    }
    this.pt.renderSample();
    if (this.pt.compiling) return this.report({ mode: 'photo', phase: 'compiling', samples: 0, target: 0, ...time });
    if (this.pt.complete) {
      this.pt.renderTo(this.traced, { resize: true });
      this.tracedReady = true;
      void this.autoExpose('photo');
      if (this.stage + 1 >= shot.stages) {
        this.stage = shot.stages;
        shot.running = false;
        // Das Entrauschen am Ende jeder Stufe zählt mit, deshalb erst hier messen.
        if (shot.traced) localStorage.setItem(SPEED_KEY, String(((progressAt(shot.stages - 1, Infinity) - shot.base) * this.raster.width * this.raster.height * 1000) / (now - shot.traced)));
        this.controls.freeze(false);
        return;
      }
      this.enterStage(this.stage + 1);
    }
    // Erst hier lesen: Ein Stufenwechsel mit neuer Auflösung setzt die Zählung zurück.
    const progress = progressAt(this.stage, (this.pt as any)._lastSampleCounts?.avg ?? 0), target = progressAt(shot.stages - 1, Infinity);
    if (!shot.traced) Object.assign(shot, { traced: now, base: progress, progress });
    // Restzeit aus der bisherigen Geschwindigkeit; die ersten Sekunden sagen noch nichts aus.
    if (progress > shot.progress) {
      shot.progress = progress;
      if (now - shot.traced > 3000) shot.end = now + ((target - progress) * (now - shot.traced)) / (progress - shot.base);
    }
    this.report({ mode: 'photo', phase: 'rendering', samples: progress, target, stage: this.stage + 1, ...time, remaining: shot.end === null ? undefined : Math.max(0, Math.ceil((shot.end - now) / 1000)) });
  }

  /** Misst nacheinander; während einer Messung eintreffende Wünsche werden nachgeholt. */
  private async autoExpose(which: 'live' | 'photo') {
    this.meterQueue.add(which);
    if (this.metering) return;
    this.metering = true;
    try {
      for (const w of this.meterQueue) {
        this.meterQueue.delete(w);
        this.exposure[w] = await this.measure(w === 'live' ? this.raster.texture : this.traced.texture);
      }
    } finally {
      this.metering = false;
    }
  }

  private resize(): boolean {
    const c = this.renderer.domElement, w = c.clientWidth, h = c.clientHeight, dpr = Math.min(window.devicePixelRatio, 1.5);
    if (!w || !h) return false;
    const W = Math.floor(w * dpr), H = Math.floor(h * dpr);
    if (this.raster.width === W && this.raster.height === H) return false;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.raster.setSize(W, H);
    this.camera.aspect = W / H;
    this.camera.updateProjectionMatrix();
    return true;
  }

  private report(s: RenderStatus) {
    const k = JSON.stringify(s);
    if (k !== this.lastStatus) { this.lastStatus = k; this.onStatus(s); }
  }

  // ---------- Bedienung ----------

  setPose(pose: CameraPose) {
    this.dropPhoto();
    this.controls.setPose(pose);
    this.rasterStale = true;
  }

  /** Vor dem ersten Laden gibt es noch keine Steuerung. */
  get inside() { return this.controls?.inside ?? false; }

  /** Aktueller Blick in Projektkoordinaten. */
  get pose(): CameraPose {
    const p = this.camera.position, d = p.clone().add(this.camera.getWorldDirection(new THREE.Vector3()));
    return { position: [p.x, -p.z, p.y], target: [d.x, -d.z, d.y], fov: this.camera.fov, inside: this.controls.inside };
  }

  /** Höhe des Sichtpunkts über dem Boden in Metern. */
  get eyeHeight() { return this.camera.position.y; }

  get aspect() { return this.camera.aspect; }

  /** Bildpunkt einer Markierung, oder null, wenn sie hinter der Kamera oder in einem anderen Raum liegt oder die Szene noch lädt. */
  locate(room: Room, m: Marker): { x: number; y: number } | null {
    const c = this.camera, el = this.renderer?.domElement;
    if (!el || !this.built) return null;
    if (this.controls.inside) {
      const here = this.here;
      if (here && here !== room.id) return null;
    }
    const v = new THREE.Vector3(...toWorld(m.position, m.height)).applyMatrix4(c.matrixWorldInverse);
    if (v.z > -c.near) return null;
    v.applyMatrix4(c.projectionMatrix);
    return { x: ((v.x + 1) / 2) * el.clientWidth, y: ((1 - v.y) / 2) * el.clientHeight };
  }

  /** Meldet, wenn sich Blick, Bildgröße oder Szene geändert haben. Liefert die Abmeldung. */
  watch(f: () => void): () => void {
    this.views.add(f);
    return () => { this.views.delete(f); };
  }

  /** Fängt die Maus wieder ein, um sich weiter umzusehen. */
  capture() {
    this.focus();
    this.controls.capture();
  }

  focus() { this.renderer.domElement.focus(); }

  /** Raum, in dem die Kamera steht. */
  get here(): string | undefined {
    const c = this.camera.position;
    return this.project?.rooms.find((r) => pointInPolygon([c.x, -c.z], r.points))?.id;
  }

  /** Strecke im Raum als Linie im Bild, oder null, wenn sie ganz hinter der Kamera liegt. */
  segment(from: Vec3, to: Vec3): [number, number, number, number] | null {
    const c = this.camera, el = this.renderer?.domElement;
    if (!el || !this.built) return null;
    const [a, b] = [from, to].map((p) => new THREE.Vector3(...toWorld([p[0], p[1]], p[2])).applyMatrix4(c.matrixWorldInverse)), near = -c.near * 2;
    if (a.z > near && b.z > near) return null;
    if (a.z > near) a.lerp(b, (near - a.z) / (b.z - a.z));
    else if (b.z > near) b.lerp(a, (near - b.z) / (a.z - b.z));
    const flat = (v: THREE.Vector3) => { v.applyMatrix4(c.projectionMatrix); return [((v.x + 1) / 2) * el.clientWidth, ((1 - v.y) / 2) * el.clientHeight] as const; };
    return [...flat(a), ...flat(b)];
  }

  /** Fläche unter dem Fadenkreuz in der Bildmitte. */
  aim(): Surface | null { return this.hit(new THREE.Vector2()); }

  private hit(screen: THREE.Vector2): Surface | null {
    if (!this.built) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(screen, this.camera);
    const { furniture: pieces } = this.built, hidden = (o: THREE.Object3D | null): boolean => !!o && (pieces.includes(o) || hidden(o.parent));
    const h = ray.intersectObject(this.built.root, true).find((x) => x.object.userData.room && !(this.bare && hidden(x.object)) && (x.object.visible || x.object.userData.opening || x.object.userData.furniture));
    if (!h) return null;
    const { room, wall, opening, furniture, part } = h.object.userData as Surface;
    return { room, wall, opening, furniture, part, at: [h.point.x, -h.point.z, h.point.y] };
  }

  private picking(el: HTMLElement) {
    let down: { x: number; y: number } | null = null;
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; el.focus(); });
    el.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || !this.built) return;
      const b = el.getBoundingClientRect(), aimed = this.controls.locked;
      // Bei eingefangener Maus zählt das Fadenkreuz in der Bildmitte.
      const hit = aimed ? this.aim() : this.hit(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2));
      if (this.marking && e.button === 0) {
        // Eine eingefangene Maus freigeben, damit sich die Notiz gleich eintippen lässt.
        this.controls.release();
        this.onMark(hit && this.project ? spotFromHit(this.project, hit, [hit.at![0], hit.at![1]], hit.at![2]) : null);
        return;
      }
      const edit = aimed && !!hit && this.measuring;
      this.onPick(hit, edit);
      if (edit) this.controls.release();
      else if (e.pointerType === 'mouse' && e.button === 0) this.controls.capture();
    });
  }

  // ---------- Render-Aufträge ----------

  render(job: Job): Promise<Blob> {
    return this.enqueue(async () => {
      if (!this.built || !this.sky) throw new Error('Die Szene ist noch nicht geladen.');
      this.busy = true;
      unthrottle(true);
      const target = new THREE.RenderTarget(job.width, job.height, { type: THREE.HalfFloatType, depthBuffer: false });
      const image = new THREE.RenderTarget(job.width, job.height, { type: THREE.UnsignedByteType, depthBuffer: false });
      try {
        await this.settle();
        const camera = new THREE.PerspectiveCamera(50, job.width / job.height, 0.03, 400);
        applyPose(camera, job.pose);
        this.pt.setSize(job.width, job.height);
        await this.loadTracer(!job.cutaway, camera, !job.furniture);
        this.pt.maxSamples = job.samples;
        this.pt.reset();
        while (!this.pt.complete) {
          this.pt.renderSample();
          this.report({ mode: 'photo', phase: 'job', samples: Math.round((this.pt as any)._lastSampleCounts?.avg ?? 0), target: job.samples });
          await this.gpuDone();
          // Dem Entrauscher und der Oberfläche zwischendurch Zeit geben.
          await nextFrame();
        }
        this.pt.renderTo(target, { resize: true });
        this.uExposure.value.set(...(await this.measure(target.texture))).multiplyScalar(this.bias());
        this.uFade.value = 1;
        this.uB.value = target.texture;
        this.draw(this.output, image);
        return await this.encode(image);
      } finally {
        target.dispose();
        image.dispose();
        this.ptState = 'stale';
        // Der Auftrag hat den Path-Tracer belegt: Ein laufendes Foto beginnt neu, ein fertiges bleibt stehen.
        if (this.shot?.running) this.beginPhoto(this.shot.stages);
        this.uFade.value = this.tracedReady ? 1 : 0;
        this.rasterStale = true;
        this.busy = false;
        unthrottle(false);
      }
    });
  }

  dispose() {
    this.disposed = true;
    this.worker.terminate();
    this.controls?.dispose();
    if (this.renderer) { this.pt.dispose(); this.renderer.dispose(); }
  }

  private gpuDone = (): Promise<unknown> => (this.renderer.backend as any).device.queue.onSubmittedWorkDone();

  private async encode(t: THREE.RenderTarget): Promise<Blob> {
    const { width, height } = t, px = (await this.renderer.readRenderTargetPixelsAsync(t, 0, 0, width, height)) as Uint8Array;
    const stride = Math.floor(px.length / height) >= width * 4 ? Math.ceil((width * 4) / 256) * 256 : width * 4, packed = px.length === width * height * 4 ? width * 4 : stride;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let j = 0; j < height; j++) data.set(px.subarray(j * packed, j * packed + width * 4), j * width * 4);
    const c = new OffscreenCanvas(width, height);
    c.getContext('2d')!.putImageData(new ImageData(data, width, height), 0, 0);
    return c.convertToBlob({ type: 'image/png' });
  }
}
