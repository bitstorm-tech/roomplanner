import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraPose } from '../../shared/camera.ts';
import type { Project, Vec2 } from '../../shared/model.ts';
import { ceilingHeightAt, distanceToSegment, interiorPoint, pointInPolygon } from '../../shared/geometry.ts';
import { toWorld } from './build.ts';

/** Drehung je Mauszähler bei eingefangener Maus, im Bogenmaß. */
const LOOK = 0.002;

/** Innen: umsehen und gehen. Außen: um das Modell kreisen. */
export class ViewControls {
  camera: THREE.PerspectiveCamera;
  inside = false;
  private orbit: OrbitControls;
  private yaw = 0;
  private pitch = 0;
  private keys = new Set<string>();
  private el: HTMLElement;
  private last = new THREE.Matrix4();
  private project: Project | null = null;
  private drag: { x: number; y: number } | null = null;
  private frozen = false;
  onLock: (locked: boolean) => void = () => {};

  constructor(camera: THREE.PerspectiveCamera, el: HTMLElement) {
    this.camera = camera;
    this.el = el;
    this.orbit = new OrbitControls(camera, el);
    this.orbit.maxPolarAngle = Math.PI * 0.47;
    this.orbit.enabled = false;
    el.addEventListener('pointerdown', (e) => { if (this.inside && e.button === 0 && !this.locked && !this.frozen) { this.drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); } });
    el.addEventListener('pointermove', (e) => {
      if (!this.inside || this.frozen) return;
      if (this.locked) return this.look(e.movementX * LOOK, e.movementY * LOOK);
      if (!this.drag) return;
      const k = (this.camera.fov * Math.PI) / 180 / el.clientHeight;
      this.look((e.clientX - this.drag.x) * k, (e.clientY - this.drag.y) * k);
      this.drag = { x: e.clientX, y: e.clientY };
    });
    document.addEventListener('pointerlockchange', this.lockChange);
    const end = () => { this.drag = null; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => { if (this.inside) { e.preventDefault(); if (!this.frozen) this.walk(-e.deltaY * 0.002, 0); } }, { passive: false });
    el.addEventListener('keydown', (e) => { if (/^(Key[WASDQE]|Arrow\w+)$/.test(e.code)) { if (!this.frozen) this.keys.add(e.code); e.preventDefault(); } });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  setProject(p: Project) {
    const before = this.project;
    this.project = p;
    if (!p.rooms.length) this.release();
    else if (this.inside && before) this.stayInside(before);
  }

  /** Rückt eine Wand über den Standpunkt hinweg oder dicht heran, weicht die Kamera zur Raummitte aus. */
  private stayInside(before: Project) {
    const c = this.camera.position, at: Vec2 = [c.x, -c.z], was = before.rooms.find((r) => pointInPolygon(at, r.points)), room = this.project!.rooms.find((r) => r.id === was?.id);
    if (!was || !room || (JSON.stringify([was.points, was.height, was.slopes]) === JSON.stringify([room.points, room.height, room.slopes]))) return;
    const middle = interiorPoint(room.points);
    for (let k = 0; k <= 1; k += 0.05) {
      const q: Vec2 = [at[0] + (middle[0] - at[0]) * k, at[1] + (middle[1] - at[1]) * k];
      if (!pointInPolygon(q, room.points) || !this.free(q)) continue;
      c.set(q[0], Math.max(0.5, Math.min(c.y, this.headroom(q))), -q[1]);
      return;
    }
  }

  /** Maus eingefangen: umsehen ohne gedrückte Taste. */
  get locked() { return document.pointerLockElement === this.el; }

  /** Fängt die Maus ein. Lehnt der Browser ab, etwa direkt nach Esc, bleibt es beim Ziehen. */
  capture() {
    if (this.inside && !this.locked && !this.frozen) void Promise.resolve(this.el.requestPointerLock?.()).catch(() => {});
  }

  /** Hält die Kamera fest, solange ein Foto berechnet wird. */
  freeze(on: boolean) {
    this.frozen = on;
    this.orbit.enabled = !on && !this.inside;
    if (!on) return;
    this.keys.clear();
    this.drag = null;
    this.release();
  }

  release() { if (this.locked) document.exitPointerLock(); }

  dispose() {
    this.release();
    document.removeEventListener('pointerlockchange', this.lockChange);
  }

  private lockChange = () => {
    this.drag = null;
    this.onLock(this.locked);
  };

  /** Wie im 3D-Shooter folgt der Blick der Maus: nach rechts heißt nach rechts sehen, nach unten nach unten. */
  private look(x: number, y: number) {
    this.yaw -= x;
    this.pitch = THREE.MathUtils.clamp(this.pitch - y, -1.4, 1.4);
    this.aim();
  }

  setPose(pose: CameraPose) {
    applyPose(this.camera, pose);
    this.inside = pose.inside;
    this.orbit.enabled = !pose.inside;
    if (pose.inside) {
      const d = new THREE.Vector3();
      this.camera.getWorldDirection(d);
      this.yaw = Math.atan2(-d.x, -d.z);
      this.pitch = Math.asin(d.y);
      this.aim();
    } else {
      this.release();
      this.orbit.target.set(...toWorld([pose.target[0], pose.target[1]], pose.target[2]));
      this.orbit.update();
    }
  }

  private aim() { this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')); }

  private walk(forward: number, side: number, up = 0) {
    const c = this.camera, s = Math.sin(this.yaw), k = Math.cos(this.yaw);
    const next = (f: number, r: number) => new THREE.Vector3(c.position.x - s * f + k * r, THREE.MathUtils.clamp(c.position.y + up, 0.5, 5), c.position.z - k * f - s * r);
    for (const q of [next(forward, side), next(forward, 0), next(0, side)]) if (this.free([q.x, -q.z])) { q.y = Math.min(q.y, this.headroom([q.x, -q.z])); if (q.y < 0.5) continue; c.position.copy(q); return; }
  }

  /** Unter Dachschrägen duckt sich die Kamera. */
  private headroom(p: Vec2): number {
    const room = this.project?.rooms.find((r) => pointInPolygon(p, r.points));
    return room ? ceilingHeightAt(room, p) - 0.12 : 5;
  }

  /** Mindestabstand zu Wänden; Türöffnungen und Durchgänge sind begehbar. */
  private free(p: Vec2): boolean {
    if (!this.project?.rooms.length) return true;
    const room = this.project.rooms.find((r) => pointInPolygon(p, r.points));
    if (!room) return this.project.rooms.some((r) => r.openings.some((o) => o.type !== 'window' && this.nearOpening(p, r.id, o.id)));
    return room.points.every((q, i) => distanceToSegment(p, q, room.points[(i + 1) % room.points.length]) > 0.12) || this.project.rooms.some((r) => r.openings.some((o) => o.type !== 'window' && this.nearOpening(p, r.id, o.id)));
  }

  private nearOpening(p: Vec2, roomId: string, openingId: string): boolean {
    const r = this.project!.rooms.find((x) => x.id === roomId)!, o = r.openings.find((x) => x.id === openingId)!, i = r.walls.findIndex((w) => w.id === o.wall), a = r.points[i], b = r.points[(i + 1) % r.points.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], s = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1], z = (p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0];
    return s > o.offset + 0.15 && s < o.offset + o.width - 0.15 && z < 0.3 && z > -0.7;
  }

  /** Liefert true, wenn sich das Bild geändert hat. */
  update(dt: number): boolean {
    if (this.inside && this.keys.size) {
      const has = (...k: string[]) => (k.some((x) => this.keys.has(x)) ? 1 : 0), v = 1.8 * Math.min(dt, 0.1);
      this.walk((has('KeyW', 'ArrowUp') - has('KeyS', 'ArrowDown')) * v, (has('KeyD', 'ArrowRight') - has('KeyA', 'ArrowLeft')) * v, (has('KeyE') - has('KeyQ')) * v * 0.6);
    }
    this.camera.updateMatrixWorld();
    const moved = !this.last.equals(this.camera.matrixWorld);
    this.last.copy(this.camera.matrixWorld);
    return moved;
  }
}

export function applyPose(camera: THREE.PerspectiveCamera, pose: CameraPose) {
  camera.fov = pose.fov;
  camera.position.set(...toWorld([pose.position[0], pose.position[1]], pose.position[2]));
  const [x, y, z] = pose.up ?? [0, 0, 1];
  camera.up.set(x, z, -y);
  camera.lookAt(...toWorld([pose.target[0], pose.target[1]], pose.target[2]));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
