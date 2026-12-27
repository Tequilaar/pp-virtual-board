/**
 * 3D view of the board for looking at it from any angle (wiring stays in the 2D top view).
 * Built from the same parts list and hole coordinates as the 2D board; live state (LEDs, LCD, servo, encoder,
 * power board) is pushed in every frame by `update`.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BLOCKS, COLUMNS, RAIL_PAIRS, dipHole, dipRows } from '../circuit/breadboard';
import { JTAG_PLUG_PINS, L293D_PINS, LARGE_POWER_COLS, type Part } from '../circuit/parts';
import { HEIGHT, P, WIDTH, allHoles, blockBounds, colX, gateLayout, holePos, railBounds, railY, rowY } from './layout';
import { type LcdViewData, lcdKey, paintLcdCanvas } from './render';

const S = 0.1; // SVG units → world units
const toX = (x: number) => (x - WIDTH / 2) * S;
const toZ = (y: number) => (y - HEIGHT / 2) * S;
const hole3 = (id: string, h = 0) => {
  const p = holePos(id)!;
  return new THREE.Vector3(toX(p.x), h, toZ(p.y));
};

/**
 * Lambert shading: far cheaper than physically based materials on CPU renderers (no GPU, Firefox in VMs),
 * and indistinguishable at this scale. `roughness`/`metalness` are accepted and ignored.
 */
type MatOptions = Partial<THREE.MeshLambertMaterialParameters> & { roughness?: number; metalness?: number };
const mat = (color: number, extra: MatOptions = {}) => {
  const { roughness: _r, metalness: _m, ...rest } = extra;
  return new THREE.MeshLambertMaterial({ color, ...rest });
};
const METAL = mat(0xc4c8ce);

function box(w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  return mesh;
}

/** Pin legends share the same order as the electrical DIP and the top view. */
function driverLegend(depth: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 576;
  canvas.height = 144;
  const ctx = canvas.getContext('2d')!;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#e6eced';
  ctx.font = 'bold 34px monospace';
  ctx.fillText('L293D', 288, 84);
  ctx.font = 'bold 21px monospace';
  L293D_PINS.forEach((name, i) => ctx.fillText(name, ((i < 8 ? i : 15 - i) + 0.5) * 72, i < 8 ? 131 : 29));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const text = new THREE.Mesh(new THREE.PlaneGeometry(8 * P * S, depth), new THREE.MeshBasicMaterial({ map, transparent: true }));
  text.rotation.x = -Math.PI / 2;
  return text;
}

/** A leg from a hole straight up to height `h`. */
function leg(id: string, h: number) {
  const p = hole3(id);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, h, 6), METAL);
  m.position.set(p.x, h / 2, p.z);
  return m;
}

/** Each cable arches from its own board hole to the matching module pad. */
export function gateCable({ hole, pad, color }: ReturnType<typeof gateLayout>['leads'][number]) {
  const start = hole3(hole, 0.25);
  const end = new THREE.Vector3(toX(pad.x), 0.65, toZ(pad.y));
  const lift = Math.min(4, 0.75 + start.distanceTo(end) * 0.16);
  const path = new THREE.CubicBezierCurve3(start, start.clone().setY(lift), end.clone().setY(lift), end);
  return new THREE.Mesh(new THREE.TubeGeometry(path, 20, 0.1, 6), mat(new THREE.Color(color).getHex()));
}

/** A body between two holes, with legs, lying at height `h`. */
function lyingBody(a: string, b: string, h: number, body: THREE.Mesh) {
  const g = new THREE.Group();
  const pa = hole3(a, h);
  const pb = hole3(b, h);
  g.add(leg(a, h), leg(b, h));
  const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, pa.distanceTo(pb), 6), METAL);
  wire.position.copy(pa).lerp(pb, 0.5);
  wire.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pb.clone().sub(pa).normalize());
  g.add(wire);
  body.position.copy(pa).lerp(pb, 0.5);
  body.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pb.clone().sub(pa).normalize());
  g.add(body);
  return g;
}

interface Live {
  leds: Map<string, THREE.MeshLambertMaterial>;
  rotors: Map<string, THREE.Object3D>;
  gates: Map<string, THREE.MeshLambertMaterial>;
  servoArms: Map<string, THREE.Object3D>;
  knobs: Map<string, THREE.Object3D>;
  buttons: Map<string, THREE.Object3D>;
  lcds: Map<string, { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; key: string }>;
  power: { led2: THREE.MeshLambertMaterial; knob: THREE.Object3D } | null;
}

function emptyLive(): Live {
  return {
    leds: new Map(), rotors: new Map(), gates: new Map(), servoArms: new Map(),
    knobs: new Map(), buttons: new Map(), lcds: new Map(), power: null,
  };
}

export class View3D {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private partsGroup = new THREE.Group();
  private live = emptyLive();
  private resizeObserver: ResizeObserver;

  /** Only draw when the camera moved or something visible changed. */
  private dirty = true;
  private lastSignature = '';
  /** True when WebGL runs in software (no GPU): lower resolution, no anti-aliasing. */
  readonly software: boolean;
  /** Frame-time statistics; also drive the adaptive quality below. */
  readonly stats = { renderer: '', renders: 0, totalMs: 0, maxMs: 0, avgMs: 0, lowQuality: false, throttleMs: 0 };
  private lastRenderAt = 0;

  constructor(private container: HTMLElement) {
    this.software = isSoftwareWebGL();
    this.stats.renderer = rendererName();
    // Keeping the drawing buffer costs a copy per frame; only automated test browsers need it (canvas screenshots).
    this.renderer = new THREE.WebGLRenderer({ antialias: !this.software, preserveDrawingBuffer: navigator.webdriver === true });
    try {
      this.renderer.setPixelRatio(this.software ? 1 : Math.min(2, window.devicePixelRatio));
      this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 2000);
      this.camera.position.set(0, 95, 85);
      this.controls = new OrbitControls(this.camera);
      this.controls.connect(this.renderer.domElement);
      this.controls.enableDamping = !this.software;
      this.controls.addEventListener('change', () => (this.dirty = true));
      this.controls.maxPolarAngle = Math.PI * 0.95;
      this.scene.background = new THREE.Color(0xe9e6df);
      this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8478, 1.6));
      const sun = new THREE.DirectionalLight(0xffffff, 1.6);
      sun.position.set(40, 90, 50);
      this.scene.add(sun);
      this.scene.add(this.buildBoard(), this.partsGroup);
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(container);
      this.resize();
      container.append(this.renderer.domElement);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private resize() {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 600;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Breadboard: base plate, terminal blocks, rails with red/blue lines, all holes as one instanced mesh. */
  private buildBoard() {
    const g = new THREE.Group();
    g.add(box(WIDTH * S, 1, HEIGHT * S, mat(0xd9d4c8), 0, -0.5, 0));
    const plate = mat(0xf7f5ef);
    for (let b = 1; b <= BLOCKS; b++) {
      const bb = blockBounds(b);
      g.add(box((COLUMNS + 1) * P * S, 0.2, (bb.bottom - bb.top) * S, plate, toX(colX(COLUMNS / 2 + 0.5)), 0.1, toZ((bb.top + bb.bottom) / 2)));
    }
    for (let r = 0; r < RAIL_PAIRS; r++) {
      const rb = railBounds(r);
      g.add(box((COLUMNS + 1) * P * S, 0.2, (rb.bottom - rb.top) * S, plate, toX(colX(COLUMNS / 2 + 0.5)), 0.1, toZ((rb.top + rb.bottom) / 2)));
      g.add(box(COLUMNS * P * S, 0.05, 0.12, mat(0x2f6fdb), toX(colX(COLUMNS / 2 + 0.5)), 0.22, toZ(railY(r, '-') - P / 2)));
      g.add(box(COLUMNS * P * S, 0.05, 0.12, mat(0xe5484d), toX(colX(COLUMNS / 2 + 0.5)), 0.22, toZ(railY(r, '+') + P / 2)));
    }
    const holes = allHoles();
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.05, 0.62), mat(0x2b2a27), holes.length);
    const m4 = new THREE.Matrix4();
    holes.forEach((id, i) => {
      const p = hole3(id, 0.21);
      inst.setMatrixAt(i, m4.makeTranslation(p.x, p.y, p.z));
    });
    g.add(inst);
    return g;
  }

  private framed = false;

  /** Parts waiting to be built: rebuilt on the next frame the 3D view is shown, not while it is hidden. */
  private pendingParts: Part[] | null = null;

  /** New wiring. The scene is rebuilt lazily (see `rebuild`), so edits in the 2D view cost nothing here. */
  setParts(parts: Part[]) {
    this.pendingParts = parts;
    this.dirty = true;
    this.lastSignature = '';
  }

  /** Rebuild all parts, freeing the old ones' GPU resources. The first time, aim the camera at what is on the board. */
  private rebuild(parts: Part[]) {
    for (const child of [...this.partsGroup.children]) disposeTree(child);
    this.partsGroup.clear();
    this.live = emptyLive();
    for (const p of parts) this.partsGroup.add(this.buildPart(p));
    if (!this.framed && parts.length) {
      this.framed = true;
      const bb = new THREE.Box3().setFromObject(this.partsGroup);
      const center = bb.getCenter(new THREE.Vector3()).setY(0);
      const size = Math.max(30, bb.getSize(new THREE.Vector3()).length());
      this.controls.target.copy(center);
      this.camera.position.copy(center).add(new THREE.Vector3(0, size * 0.75, size * 0.62));
      this.controls.update();
    }
  }

  private buildPart(p: Part): THREE.Object3D {
    const g = new THREE.Group();
    switch (p.kind) {
      case 'wire': {
        const a = hole3(p.a, 0.2);
        const b = hole3(p.b, 0.2);
        const lift = Math.min(4, 0.6 + a.distanceTo(b) * 0.12);
        const curve = new THREE.CatmullRomCurve3([
          a,
          a.clone().setY(lift * 0.8),
          a.clone().lerp(b, 0.5).setY(lift),
          b.clone().setY(lift * 0.8),
          b,
        ]);
        g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.13, 6), mat(new THREE.Color(p.color ?? '#2f7de1').getHex())));
        break;
      }
      case 'resistor': {
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.8, 12), mat(0xe3c79a));
        g.add(lyingBody(p.a, p.b, 0.9, body));
        break;
      }
      case 'capacitor': {
        const body = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), mat(0xc98b3a));
        g.add(lyingBody(p.a, p.b, 1.2, body));
        break;
      }
      case 'crystal': {
        const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.45, 1.4, 4, 10), METAL);
        g.add(lyingBody(p.a, p.b, 0.9, body));
        break;
      }
      case 'led': {
        const a = hole3(p.anode);
        const c = hole3(p.cathode);
        const mid = a.clone().lerp(c, 0.5);
        g.add(leg(p.anode, 2.4), leg(p.cathode, 2.1));
        const colors = { red: 0xff3b30, green: 0x34d058, yellow: 0xffd60a, white: 0xf2f6ff };
        const m = mat(colors[p.color], { transparent: true, opacity: 0.85, emissive: colors[p.color], emissiveIntensity: 0 });
        const dome = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.8, 1.6, 16), m);
        dome.position.set(mid.x, 3.0, mid.z);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.75, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), m);
        cap.position.set(mid.x, 3.8, mid.z);
        g.add(dome, cap);
        this.live.leds.set(p.id, m);
        break;
      }
      case 'button': {
        const a = hole3(p.a);
        const b = hole3(p.b);
        const mid = a.clone().lerp(b, 0.5);
        g.add(leg(p.a, 0.8), leg(p.b, 0.8), box(1.2, 0.7, 1.2, mat(0x2b2b2b), mid.x, 1.1, mid.z));
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.5, 14), mat(0x6d6d6d));
        cap.position.set(mid.x, 1.65, mid.z);
        g.add(cap);
        this.live.buttons.set(p.id, cap);
        break;
      }
      case 'motor': {
        const centre = hole3(p.a).lerp(hole3(p.b), 0.5);
        const can = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 2.4, 24), METAL);
        can.position.copy(centre).setY(1.7);
        const rotor = new THREE.Group();
        rotor.position.copy(centre).setY(3.1);
        rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 0.3, 24), mat(0x24384b)));
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.6, 12), mat(0xd3a768));
        rotor.add(hub, box(0.27, 0.04, 0.56, mat(0xffcb57), 0, 0.17, -0.72));
        g.add(lyingBody(p.a, p.b, 0.55, new THREE.Mesh(new THREE.SphereGeometry(0.2), METAL)), can, rotor);
        this.live.rotors.set(p.id, rotor);
        break;
      }
      case 'photogate': {
        const { x, y, leads } = gateLayout(p);
        const mid = new THREE.Vector3(toX(x), 0, toZ(y));
        for (const lead of leads) {
          g.add(leg(lead.hole, 0.25), gateCable(lead),
            box(0.36, 0.14, 0.36, mat(0xedcf82), toX(lead.pad.x), 0.65, toZ(lead.pad.y)));
        }
        g.add(box(4.8, 0.22, 1.7, mat(0x1b625b), mid.x, 0.48, mid.z - 0.05));
        const fork = mat(0x212631);
        for (const dx of [-0.62, 0.62]) g.add(box(0.55, 1.1, 0.85, fork, mid.x + dx, 1.12, mid.z - 0.32));
        const light = mat(0x17362f, { emissive: 0x6aff9a });
        g.add(box(0.4, 0.12, 0.36, light, mid.x, 0.65, mid.z - 0.32));
        this.live.gates.set(p.id, light);
        break;
      }
      case 'l293d':
      case 'mcu': {
        const pins = p.kind === 'mcu' ? 40 : 16;
        const rotated = p.kind === 'mcu' && p.rotated;
        const bridge = p.kind === 'mcu' && p.bridge;
        const x0 = colX(p.col);
        const x1 = colX(p.col + pins / 2 - 1);
        const [[tb, tr], [bb, br]] = dipRows(p.block, bridge);
        const zE = rowY(tb, tr);
        const zF = rowY(bb, br);
        g.add(box((x1 - x0 + P * 1.1) * S, 1.0, (zF - zE + P * 0.3) * S, mat(0x2a2a2c, { roughness: 0.5 }), toX((x0 + x1) / 2), 1.0, toZ((zE + zF) / 2)));
        for (let n = 1; n <= pins; n++) g.add(leg(dipHole(p.block, p.col, pins, n, rotated, bridge), 0.8));
        const notch = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.05, 12), mat(0x4a4a4d));
        notch.position.set(toX(rotated ? x1 + P * 0.4 : x0 - P * 0.4), 1.52, toZ((zE + zF) / 2));
        g.add(notch);
        if (p.kind === 'l293d') {
          const label = driverLegend((zF - zE + P * 0.3) * S);
          label.position.set(toX((x0 + x1) / 2), 1.51, toZ((zE + zF) / 2));
          g.add(label);
        }
        break;
      }
      case 'encoder': {
        const a = hole3(p.a);
        const b = hole3(p.b);
        const s1 = hole3(p.sw1);
        const cx = (a.x + b.x) / 2;
        const cz = (a.z + s1.z) / 2;
        for (const h of [p.a, p.c, p.b, p.sw1, p.sw2]) g.add(leg(h, 0.8));
        g.add(box(1.25, 0.9, Math.abs(s1.z - a.z) + 0.6, mat(0x2d2f33), cx, 1.2, cz));
        const knob = new THREE.Group();
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, 2.4, 20), mat(0xa9afb7, { metalness: 0.5 }));
        shaft.position.y = 1.2;
        const mark = box(0.12, 0.06, 0.4, mat(0x222222), 0, 2.42, -0.2);
        knob.add(shaft, mark);
        knob.position.set(cx, 1.6, cz);
        g.add(knob);
        this.live.knobs.set(p.id, knob);
        break;
      }
      case 'servo': {
        const gnd = hole3(p.gnd);
        const body = box(4.0, 3.6, 2.0, mat(0x1f5fbf), gnd.x + 3.8, 1.8, gnd.z - 4);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.4, 16), mat(0xe8e8e8));
        hub.position.set(gnd.x + 4.9, 3.8, gnd.z - 4);
        const arm = new THREE.Group();
        arm.add(box(2.6, 0.18, 0.45, mat(0xf4f4f4), -1.2, 0, 0));
        arm.position.set(gnd.x + 4.9, 4.05, gnd.z - 4);
        g.add(body, hub, arm);
        for (const [h, color] of [[p.gnd, 0x6b3d1f], [p.vcc, 0xd62c2c], [p.signal, 0xf08a17]] as const) {
          const s = hole3(h, 0.2);
          const curve = new THREE.CatmullRomCurve3([s, s.clone().setY(1.5), new THREE.Vector3(gnd.x + 2, 1.2, gnd.z - 3.2)]);
          g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.1, 5), mat(color)));
        }
        this.live.servoArms.set(p.id, arm);
        break;
      }
      case 'lcd': {
        const p1 = hole3(`${p.block}${p.row}${p.col}`);
        const p16 = hole3(`${p.block}${p.row}${p.col + 15}`);
        for (let i = 0; i < 16; i++) g.add(leg(`${p.block}${p.row}${p.col + i}`, 3));
        const w = (p16.x - p1.x) + 8 * P * S;
        const cx = p1.x - 1.2 * P * S + w / 2;
        const cz = p1.z - 3.6;
        g.add(box(w, 0.25, 7.6, mat(0x1d6b37), cx, 3.1, cz));
        g.add(box(w - 1.6, 0.6, 5.0, mat(0x111111), cx, 3.5, cz - 0.6));
        const canvas = document.createElement('canvas');
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(w - 2.6, 3.6), new THREE.MeshBasicMaterial({ map: texture }));
        screen.rotation.x = -Math.PI / 2;
        screen.position.set(cx, 3.82, cz - 0.6);
        g.add(screen);
        this.live.lcds.set(p.id, { canvas, texture, key: '' });
        break;
      }
      case 'jtag': {
        if (p.row) {
          // 8-pin plug, flat cable to the adapter socket left of the board, and the RST lead.
          const a = hole3(`${p.block}${p.row}${p.col}`);
          const b = hole3(`${p.block}${p.row}${p.col + 7}`);
          g.add(box(b.x - a.x + 1.8, 1.2, 1.3, mat(0x1b1b1d), (a.x + b.x) / 2, 0.9, a.z));
          JTAG_PLUG_PINS.forEach((name, i) => {
            if (name) g.add(box(0.25, 0.6, 0.25, METAL, a.x + i * P * S, 0.2, a.z));
          });
          const xs = toX(4);
          const xe = a.x - 0.9;
          g.add(box(xe - xs, 0.12, 1.3, mat(0xb8bcc2), (xs + xe) / 2, 1.5, a.z));
          g.add(box(1.2, 1.4, 2.0, mat(0x1b1b1d), xs + 0.6, 1.5, a.z));
          if (p.rst && holePos(p.rst)) {
            const r = hole3(p.rst, 0.2);
            const s0 = new THREE.Vector3(a.x - 1.9, 1.5, a.z);
            const curve = new THREE.CatmullRomCurve3([s0, s0.clone().lerp(r, 0.5).setY(2.2), r.clone().setY(1.0), r]);
            g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.11, 6), mat(0x9a9ea4)));
          }
          break;
        }
        const e = hole3(`${p.block}E${p.col}`);
        const f = hole3(`${p.block}F${p.col + 4}`);
        g.add(box(f.x - e.x + 2.2, 0.9, f.z - e.z + 1.6, mat(0x1b1b1d), (e.x + f.x) / 2, 0.9, (e.z + f.z) / 2));
        for (let i = 0; i < 10; i++) {
          const h = hole3(`${p.block}${i % 2 === 0 ? 'E' : 'F'}${p.col + Math.floor(i / 2)}`);
          g.add(box(0.25, 2.4, 0.25, METAL, h.x, 1.4, h.z));
        }
        break;
      }
      case 'power': {
        const x0 = toX(colX(1) - P * 0.8);
        const x1 = toX(p.large ? colX(LARGE_POWER_COLS) + P * 0.5 : colX(7) + P * 0.4);
        const zb = toZ(p.large ? railY(p.railPair + 1, '+') + P * 0.5 : railY(p.railPair, '+') + P * 0.4);
        const zt = toZ(railY(p.railPair, '+') + P * 0.4) - 5.3 * P * S;
        const cx = (x0 + x1) / 2;
        const cz = (zb + zt) / 2;
        g.add(box(x1 - x0, 0.3, zb - zt, mat(0x1f7a3f), cx, 2.2, cz), box(2.4, 1.2, 1.8, METAL, x0 + 1.6, 3.0, zt + 1.5));
        const led1 = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), mat(0x2ee66b, { emissive: 0x2ee66b, emissiveIntensity: 1.5 }));
        led1.position.set(x0 + 4.2, 2.5, zt + 1.2);
        const led2m = mat(0xff4040, { emissive: 0xff4040, emissiveIntensity: 0 });
        const led2 = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), led2m);
        led2.position.set(x0 + 6.2, 2.5, zt + 1.2);
        const knob = box(0.8, 0.6, 0.9, mat(0x333333), x0 + 8.5, 2.7, zt + 1.6);
        g.add(led1, led2, knob, leg(`R${p.railPair}+1`, 2.2), leg(`R${p.railPair}-1`, 2.2));
        if (p.large) {
          const zr = zt + 5.6 * P * S;
          const cap = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, 2.4, 16), mat(0x1b1b1d));
          cap.position.set(x0 + 6.6, 3.5, zr + 1.6);
          g.add(
            leg(`R${p.railPair + 1}+1`, 2.2),
            leg(`R${p.railPair + 1}-1`, 2.2),
            box(3.4, 1.2, 3.0, mat(0x5b5f63), x0 + 2.5, 2.9, zr + 1.5),
            cap,
            box(1.4, 0.9, zb - zt - 5 * P * S, mat(0xf5d90a), x1 - 1.7, 2.8, (zt + zb) / 2 + 0.4),
            box(4.0, 0.8, 2.2, mat(0x5b5f63), x0 + 3.4, 2.7, zb - 2.2),
          );
        }
        this.live.power = { led2: led2m, knob };
        break;
      }
    }
    return g;
  }

  /** Push live state into the scene and draw a frame. */
  update(state: {
    led: (id: string) => number;
    servoAngle: (id: string) => number | undefined;
    motorTurns: (id: string) => number;
    gateLow: (id: string) => boolean;
    encoderDetents: (id: string) => number;
    pressed: (id: string) => boolean;
    lcd: (id: string) => LcdViewData | null;
    blinkPhase: boolean;
    powerOut: boolean;
    switchOn: boolean;
  }) {
    if (this.pendingParts) {
      this.rebuild(this.pendingParts);
      this.pendingParts = null;
    }
    // Signature of everything visible; skip the frame when it and the camera are unchanged.
    let sig = '';
    for (const id of this.live.leds.keys()) sig += Math.round(Math.min(1, state.led(id) / 0.01) * 50) + ',';
    for (const id of this.live.rotors.keys()) sig += Math.round(state.motorTurns(id) * 360) + ',';
    for (const id of this.live.gates.keys()) sig += state.gateLow(id) ? 'L' : 'H';
    for (const id of this.live.servoArms.keys()) sig += Math.round(state.servoAngle(id) ?? -1) + ',';
    for (const id of this.live.knobs.keys()) sig += state.encoderDetents(id) + (state.pressed(`${id}:SW`) ? 'p' : '') + ',';
    for (const id of this.live.buttons.keys()) sig += state.pressed(id) ? 'P' : 'r';
    for (const id of this.live.lcds.keys()) sig += lcdKey(state.lcd(id), state.blinkPhase);
    sig += state.powerOut;
    if (sig !== this.lastSignature) {
      this.lastSignature = sig;
      this.dirty = true;
    }
    if (this.controls.enableDamping) this.controls.update();
    if (!this.dirty) return;
    // Adaptive: a slow renderer (no GPU, old laptop) must not freeze the page. Keep 3D below ~20 % of the time.
    const now = performance.now();
    if (now - this.lastRenderAt < this.stats.throttleMs) return;
    this.dirty = false;
    for (const [id, m] of this.live.leds) m.emissiveIntensity = Math.min(1, state.led(id) / 0.01) * 2.5;
    for (const [id, rotor] of this.live.rotors) rotor.rotation.y = -state.motorTurns(id) * 2 * Math.PI;
    for (const [id, lamp] of this.live.gates) lamp.emissiveIntensity = state.gateLow(id) ? 1.7 : 0;
    for (const [id, arm] of this.live.servoArms) {
      const a = state.servoAngle(id);
      if (a !== undefined) arm.rotation.y = -(a * Math.PI) / 180; // 0° left, 90° away from the plug, 180° right
    }
    for (const [id, knob] of this.live.knobs) {
      knob.rotation.y = -(state.encoderDetents(id) * Math.PI) / 12;
      knob.position.y = state.pressed(`${id}:SW`) ? 1.35 : 1.6;
    }
    for (const [id, cap] of this.live.buttons) cap.position.y = state.pressed(id) ? 1.45 : 1.65;
    for (const [id, l] of this.live.lcds) {
      const view = state.lcd(id);
      const key = lcdKey(view, state.blinkPhase);
      if (key !== l.key) {
        l.key = key;
        paintLcdCanvas(view, state.blinkPhase, l.canvas);
        l.texture.needsUpdate = true;
      }
    }
    if (this.live.power) {
      this.live.power.led2.emissiveIntensity = state.powerOut ? 1.5 : 0;
      this.live.power.knob.position.z += 0; // switch position shown via LED2 only
    }
    const t0 = performance.now();
    this.renderer.render(this.scene, this.camera);
    const ms = performance.now() - t0;
    this.lastRenderAt = performance.now();
    const st = this.stats;
    st.renders++;
    st.totalMs += ms;
    st.maxMs = Math.max(st.maxMs, ms);
    // The first frames include one-off work (shader compilation, uploads): leave them out of the average.
    if (st.renders <= 2) return;
    st.avgMs = st.avgMs === 0 ? ms : 0.7 * st.avgMs + 0.3 * ms;
    if (!st.lowQuality && st.avgMs > 25) {
      st.lowQuality = true;
      this.renderer.setPixelRatio(1);
      this.resize();
    }
    // Keep 3D below ~20 % of the time, but never pause redraws longer than 0.4 s.
    st.throttleMs = st.avgMs > 12 ? Math.min(400, 4 * st.avgMs) : 0;
  }

  get canvas() {
    return this.renderer.domElement;
  }

  dispose() {
    // Construction can fail partway through binding the controls or observer.
    this.resizeObserver?.disconnect();
    this.controls?.dispose();
    this.renderer.domElement.remove();
    disposeTree(this.scene);
    this.renderer.dispose();
  }
}

/** Materials shared by many parts: kept for the life of the view. */
const SHARED = new Set<THREE.Material>([METAL]);

/** Free the GPU buffers, materials and textures of a part's meshes (three.js does not do this on removal). */
function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    mesh.geometry?.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!m || SHARED.has(m)) continue;
      (m as THREE.MeshBasicMaterial).map?.dispose();
      m.dispose();
    }
  });
}

function rendererName(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'none';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch {
    return 'error';
  }
}

/** WebGL backed by a CPU rasteriser (SwiftShader, llvmpipe, Microsoft Basic Render Driver, …). */
function isSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return true;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name);
  } catch {
    return true;
  }
}
