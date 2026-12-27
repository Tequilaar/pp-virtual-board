import './style.css';
import { buildInfo } from './build-info';
import { dipHole, isHole, stripOf } from '../circuit/breadboard';
import { DIP40_PINS, L293D_PINS, type Part, partLegs } from '../circuit/parts';
import { FirmwareError, isCompatibleDevice, loadFirmware } from '../chip/firmware';
import { BoardSim, FUSE_DELAY_CYCLES } from '../sim/board-sim';
import { BOARD_HZ as FREQ, cyclesFromMs } from '../clock';
import { LCD_TIMING } from '../lcd/hd44780';
import { P, WIDTH, gateLayout, holePos } from './layout';
import { createBoard, drawPart, setEncoderDetents, setLcdView, setLedLevel, setServoAngle, svg } from './render';
import { fontA00 } from '../lcd/font-a00';
import { type Key, fileErrorText, firmwareErrorText, getLang, jtagProblem, problemText, setLang, t, warningText } from './i18n';
import { type StoredProgram, WiringFileError, exportWiring, importWiring } from './wiring-file';
import { validateParts, coveredHoles, occupiedHoles } from '../circuit/validate';
import { setupDraft } from './draft-ui';
import { stripHoles } from './grid';
import { History } from './history';
import { introOpen, setupIntro } from './intro';
import { type Placement, driverAt, encoderAt, gateAt, idInUse, jtagHeaderAt, jtagPlugAt, lcdAt, mcuAt, movedPart, powerBoard, referenceHole, servoAt } from './placement';

type Tool = Part['kind'] | 'select' | 'meter';
const TWO_LEG: Tool[] = ['wire', 'resistor', 'led', 'button', 'capacitor', 'crystal', 'motor'];
const blinkPhase = () => Math.floor(sim.cycles / LCD_TIMING.blinkPhase) % 2 === 0;

// ------------------------------------------------------------------ state
let parts: Part[] = [];
let tool: Tool = 'select';
let firstHole: string | null = null;
let selected: string | null = null;
let program: StoredProgram | null = null;
let running = true;
let sim = new BoardSim(parts);
let nextId = 1;
// Store the event's key or captured details. Render them in the current language.
type HintMessage = Key | (() => string);
let message: HintMessage | undefined;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
if (buildInfo) {
  const { appVersion, commit, dirty, buildDate } = buildInfo;
  const revision = commit ? commit.slice(0, 7) + (dirty ? '-dirty' : '') : 'local';
  $('build-info').textContent = `v${appVersion} · ${revision} · ${buildDate}`;
}
const board = createBoard();
$('board-wrap').append(board.root);

const holeEls = new Map<string, SVGElement>();
for (const el of board.root.querySelectorAll<SVGElement>('[data-hole]')) holeEls.set(el.dataset.hole!, el);
// ------------------------------------------------------------------ helpers
function occupied(): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of parts) for (const h of [...occupiedHoles(p), ...coveredHoles(p)]) m.set(h, p.id);
  return m;
}

function pinAt(hole: string): string | null {
  for (const p of parts) {
    if (p.kind !== 'l293d') continue;
    for (let n = 1; n <= 16; n++) if (dipHole(p.block, p.col, 16, n) === hole) return `L293D ${L293D_PINS[n - 1]} (${t('pin')} ${n})`;
  }
  const mcu = parts.find((p) => p.kind === 'mcu');
  if (!mcu) return null;
  for (let n = 1; n <= 40; n++) if (dipHole(mcu.block, mcu.col, 40, n, mcu.rotated, mcu.bridge) === hole) return `${DIP40_PINS[n - 1]} (${t('pin')} ${n})`;
  return null;
}

function say(msg?: HintMessage) {
  error3d = null;
  message = msg;
  renderHint();
}

// ------------------------------------------------------------------ undo / redo
interface BoardState {
  parts: Part[];
  program: StoredProgram | null;
  recovery: symbol;
  position: symbol;
}
const history = new History<BoardState>(200);
// Edits inherit the current recovery. Undo can cross its boundary even when both boards have programs.
let recovery = Symbol();
// A history entry keeps its identity on undo/redo. An edit that replaces
// the redo branch must never inherit the identity of a saved entry.
let position = Symbol();
// Parts are flat records. Share the immutable program rather than copying up to 128 KiB per edit.
const snapshot = (): BoardState => ({ parts: parts.map((p) => ({ ...p })), program, recovery, position });
// Both file pickers and drag-and-drop share one order. An edit (even undo) invalidates an outstanding read.
let latestRead = 0;
let editorRevision = 0;

/** True when the wiring changed since the last export or import (reload would lose it). */
let unsaved = false;
window.addEventListener('beforeunload', (e) => {
  if (!unsaved || (!parts.length && !program)) return;
  e.preventDefault(); // the browser asks before leaving or reloading
  e.returnValue = '';
});

/** Only validated boards enter history. Keep a running chip alive for ordinary edits. */
function applyState(state: BoardState, importedSim?: BoardSim, source: 'edit' | 'file' | 'draft' | 'history' = 'edit') {
  cancelInteraction();
  clearEndpoint();
  if (importedSim) sim = importedSim;
  else if (program !== state.program) sim = new BoardSim(state.parts, state.program?.flash, { bounce: sim.bounce });
  else sim.replaceParts(state.parts);
  parts = state.parts;
  program = state.program;
  recovery = state.recovery;
  position = state.position;
  editorRevision++;
  unsaved = source !== 'file';
  drawParts();
  view3d?.setParts(parts);
  updateHistoryButtons();
  if (source !== 'draft') draft.schedule(source === 'history');
}

/** A conflict can be reported against either part, depending on their order. Check the entire candidate. */
function commit(next: Part[], prefix?: Key): boolean {
  const problems = validateParts(next);
  if (problems.length) {
    say(() => (prefix ? t(prefix) : '') + problems.map(problemText).join('; '));
    drawParts();
    return false;
  }
  history.record(snapshot());
  applyState({ parts: next, program, recovery, position: Symbol() });
  say();
  return true;
}

function stepHistory(direction: 'undo' | 'redo') {
  const state = history[direction](snapshot());
  if (!state) return;
  selected = null;
  applyState(state, undefined, 'history');
  say();
}
const undo = () => stepHistory('undo');
const redo = () => stepHistory('redo');

function updateHistoryButtons() {
  ($('undo') as HTMLButtonElement).disabled = !history.canUndo;
  ($('redo') as HTMLButtonElement).disabled = !history.canRedo;
}

const addPart = (p: Part) => commit([...parts, p]);

/** Add the placed part, or explain why it does not fit. */
function place(result: Placement) {
  if ('error' in result) say(result.error);
  else addPart(result.part);
}

function newId(kind: string) {
  while (idInUse(parts, kind + nextId)) nextId++;
  return `${kind}${nextId++}`;
}

// ------------------------------------------------------------------ drawing
function drawParts() {
  refreshGateControls();
  board.parts.replaceChildren();
  // Wires on top of components so their ends stay clickable; the chip at the bottom.
  // The LCD module sits above the wiring (as on the real board); its board is slightly see-through.
  const order = (p: Part) => (p.kind === 'mcu' ? 0 : p.kind === 'power' ? 1 : p.kind === 'wire' ? 3 : p.kind === 'lcd' ? 4 : 2);
  for (const p of [...parts].sort((a, b) => order(a) - order(b))) {
    const g = drawPart(p);
    if (p.id === selected) g.classList.add('selected');
    board.parts.append(g);
  }
  updateDynamic(new Map());
}

function updateDynamic(avg: Map<string, number>) {
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-led')) {
    const id = g.dataset.part!;
    setLedLevel(g, avg.get(id) ?? sim.ledCurrent(id), sim.circuit.burntLeds.has(id));
  }
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-button')) {
    g.classList.toggle('pressed', sim.circuit.closed.has(g.dataset.part!));
  }
  const pwr = board.parts.querySelector<SVGGElement>('.part-power');
  if (pwr) {
    pwr.classList.toggle('switch-on', sim.circuit.switchOn);
    pwr.classList.toggle('out-on', sim.circuit.switchOn && !sim.circuit.fuseBlown);
    pwr.classList.toggle('fuse-blown', sim.circuit.fuseBlown);
  }
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-servo')) {
    const st = sim.servos.get(g.dataset.part!);
    if (st) setServoAngle(g, st.angle);
  }
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-motor')) {
    const turns = sim.motors.get(g.dataset.part!)?.turns ?? 0;
    g.querySelector('.rotor')!.setAttribute('transform', `rotate(${(turns % 1) * 360})`);
  }
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-photogate')) {
    g.classList.toggle('sinking', !!sim.photogates.get(g.dataset.part!)?.low);
  }
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-encoder')) {
    const id = g.dataset.part!;
    setEncoderDetents(g, sim.encoderDetents.get(id) ?? 0, sim.circuit.closed.has(`${id}:SW`));
  }
  for (const g of board.parts.querySelectorAll<SVGGElement>('.part-lcd')) {
    const v = sim.lcdView(g.dataset.part!);
    setLcdView(g, v && { ...v, glyph: (code: number) => v.controller.glyph(code, fontA00) }, blinkPhase());
  }
  const chip = board.parts.querySelector<SVGGElement>('.part-mcu');
  chip?.classList.toggle('chip-running', sim.status.running);
}

// ------------------------------------------------------------------ multimeter (ideal voltmeter, not saved)
let meter: { red?: string; black?: string } = {};
const meterLayer = svg('g', { class: 'meter' });
board.root.append(meterLayer);
function drawMeter() {
  meterLayer.replaceChildren();
  const r = meter.red && holePos(meter.red);
  const b = meter.black && holePos(meter.black);
  if (r && b) meterLayer.append(svg('line', { x1: r.x, y1: r.y, x2: b.x, y2: b.y, class: 'probe-line' }));
  if (r) meterLayer.append(svg('circle', { cx: r.x, cy: r.y, r: 5, class: 'probe-red' }));
  if (b) meterLayer.append(svg('circle', { cx: b.x, cy: b.y, r: 5, class: 'probe-black' }));
}
function meterText(): string {
  if (!meter.red) return '';
  const vr = sim.netVoltage(meter.red);
  const vb = meter.black ? sim.netVoltage(meter.black) : 0;
  const value = vr === undefined || vb === undefined ? t('meterOpen') : `${(vr - vb).toFixed(2)} V`;
  return `<h2>${t('meter')}</h2><div>${meter.red} → ${meter.black ?? 'GND'}: <b>${value}</b></div>`;
}

// ------------------------------------------------------------------ 3D view (loaded on first use)
type View3DType = import('./view3d').View3D;
let view3d: View3DType | null = null;
let show3d = false;
let want3d = false;
let loading3d: Promise<void> | null = null;
let error3d: 'no3d' | 'load3dFailed' | null = null;
/** three.js (r163+) needs WebGL 2. */
function webglAvailable() {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
}

// While the chunk is in flight, clicks change only the requested view. There
// is one initializer, and a cancelled request allocates no canvas or controls.
function render3dButton() {
  const button = $('toggle-3d');
  button.setAttribute('aria-busy', String(!!loading3d));
  button.textContent = t(show3d ? 'view2d' : want3d ? 'cancel3d' : 'view3d');
}

function sync3d() {
  show3d = want3d && !!view3d;
  document.querySelector('main')!.classList.toggle('mode-3d', show3d);
  $('view3d').hidden = !show3d;
  render3dButton();
  renderHint();
}

function fail3d() {
  want3d = false;
  error3d = 'load3dFailed';
  view3d?.dispose();
  view3d = null;
  sync3d();
}

function toggle3d() {
  want3d = !want3d;
  error3d = null;
  if (want3d && !view3d && !loading3d) {
    if (!webglAvailable()) {
      want3d = false;
      error3d = 'no3d';
    } else {
      loading3d = import('./view3d').then(({ View3D }) => {
        if (!want3d) return;
        view3d = new View3D($('view3d'));
        view3d.setParts(parts);
      }).catch(() => {
        if (want3d) fail3d();
      }).finally(() => {
        loading3d = null;
        sync3d();
      });
    }
  }
  sync3d();
  return loading3d;
}
$('toggle-3d').addEventListener('click', toggle3d);

function renderHint() {
  const hints: Partial<Record<Tool, Key>> = {
    select: 'hintSelect', led: 'hintLed', mcu: 'hintMcu', power: 'hintPower', encoder: 'hintEncoder',
    servo: 'hintServo', lcd: 'hintLcd', jtag: 'hintJtag', meter: 'hintMeter',
    l293d: 'hintDriver', motor: 'hintMotor', photogate: 'hintGate',
  };
  const hint = error3d ? t(error3d) : t(show3d ? 'hint3d' : hints[tool] ?? 'hintTwoLeg');
  const text = typeof message === 'function' ? message() : message && t(message);
  $('hint').textContent = text ? `${text} — ${hint}` : hint;
}

let lastStatus = 0;
function renderStatus(realtime: number) {
  const s = sim.status;
  const yn = (b: boolean) => `<span class="${b ? 'ok' : 'bad'}">${t(b ? 'yes' : 'no')}</span>`;
  $('status').innerHTML = `
    <div>${t('powered')}: ${yn(s.powered)}</div>
    <div>${t('clock')}: ${yn(s.oscillator)}</div>
    <div>${t('resetPin')}: <span class="${s.inReset ? 'bad' : 'ok'}">${t(s.inReset ? 'low' : 'high')}</span></div>
    <div>${t('program')}: ${program ? `<b>${escapeHtml(program.name)}</b>` : `<span class="bad">${t('noProgram')}</span>`}</div>
    <div>${t('runningState')}: ${s.starting ? `<span class="bad">${t('starting')}</span>` : yn(s.running && running)}</div>
    <div>${t('simTime')}: ${(sim.cycles / FREQ).toFixed(3)} s</div>
    <div>${t('realtime')}: ${running ? `${Math.round(realtime * 100)} %` : '—'}</div>`;
  const servoLines = [...sim.servos].map(
    ([id, st]) => `<div>${escapeHtml(id)}: ${Math.round(st.angle)}° · ${t('pulse')} ${st.lastPulseUs === null ? '—' : `${(st.lastPulseUs / 1000).toFixed(3)} ms`}</div>`,
  );
  $('servo-status').innerHTML = servoLines.length ? `<h2>${t('servos')}</h2>${servoLines.join('')}` : '';
  const motion = [
    ...[...sim.motors].map(([id, m]) =>
      `<div><b>${escapeHtml(id)}</b> · ${Math.round(m.rpm)} rpm ${m.braking ? t('brake') : ''}</div>`),
    ...[...sim.photogates].map(([id, g]) =>
      `<div>${escapeHtml(id)} → ${escapeHtml(g.motor)} · ${g.high ? 'H' : g.low ? 'L' : '—'} · ${t('marks')} ${g.marks} · ${t('pulses')} ${g.pulses}</div>`),
  ];
  $('motor-status').innerHTML = motion.length ? `<h2>${t('motion')}</h2>${motion.join('')}` : '';
  $('meter-status').innerHTML = meterText();
  const w = [...sim.warnings].map(([code, text]) => warningText(code, text, sim.warningParams.get(code)));
  $('warnings').innerHTML = w.length ? w.map((x) => `<li>${escapeHtml(x)}</li>`).join('') : `<li class="none">${t('none')}</li>`;
  $('replace-fuse').hidden = !s.fuseBlown;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// ------------------------------------------------------------------ interaction
function clearEndpoint() {
  if (firstHole) holeEls.get(firstHole)?.classList.remove('picked');
  firstHole = null;
  board.overlay.replaceChildren();
}

function setTool(next: Tool) {
  tool = next;
  refreshGateControls();
  clearEndpoint();
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) b.classList.toggle('active', b.dataset.tool === tool);
  say();
}

const gateMotor = $<HTMLSelectElement>('gate-motor');
const gateSlots = $<HTMLInputElement>('gate-slots');
const selectedGate = () => parts.find((p) => tool === 'select' && p.id === selected && p.kind === 'photogate');

function refreshGateControls() {
  const gate = selectedGate();
  $('gate-config').hidden = !gate && tool !== 'photogate';
  if ($('gate-config').hidden) return;
  const previous = gateMotor.value;
  const ids = parts.filter(p => p.kind === 'motor').map(p => p.id);
  gateMotor.replaceChildren(...ids.map(id => new Option(id, id)));
  if (gate?.kind === 'photogate') {
    if (!ids.includes(gate.motor)) gateMotor.add(new Option(gate.motor + ' (?)', gate.motor));
    gateMotor.value = gate.motor;
    gateSlots.value = String(gate.slots);
  } else if (ids.includes(previous)) gateMotor.value = previous;
}

$('gate-config').addEventListener('change', () => {
  const gate = selectedGate();
  if (gate?.kind !== 'photogate') return;
  commit(parts.map(p => p === gate ? { ...gate, motor: gateMotor.value, slots: gateSlots.valueAsNumber } : p));
});

function holeFromEvent(e: Event): string | null {
  const el = (e.target as Element).closest('[data-hole]') as SVGElement | null;
  return el?.dataset.hole ?? null;
}

function svgPoint(e: MouseEvent) {
  const pt = board.root.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  return pt.matrixTransform(board.root.getScreenCTM()!.inverse());
}

/** Nearest hole to a board point within `radius`. */
function nearestHoleAt(x: number, y: number, radius = 9): string | null {
  let best: string | null = null;
  let bestD = radius;
  for (const h of holeEls.keys()) {
    const q = holePos(h)!;
    const d = Math.hypot(q.x - x, q.y - y);
    if (d < bestD) (bestD = d), (best = h);
  }
  return best;
}

/** Nearest hole within half a pitch, so clicks next to a hole (or on a part's leg) still hit it. */
function nearestHole(e: MouseEvent): string | null {
  const direct = holeFromEvent(e);
  if (direct) return direct;
  const p = svgPoint(e);
  return nearestHoleAt(p.x, p.y);
}

function placeTwoLeg(a: string, b: string) {
  const occ = occupied();
  if (a === b) return say('sameHole');
  if (occ.has(a) || occ.has(b)) return say('occupied');
  const v = (id: string) => ($(id) as HTMLSelectElement).value;
  let p: Part;
  switch (tool) {
    case 'wire':
      p = { kind: 'wire', id: newId('w'), a, b, color: v('wire-color') };
      break;
    case 'resistor':
      p = { kind: 'resistor', id: newId('R'), a, b, ohms: Number(v('res-value')) };
      break;
    case 'led':
      p = { kind: 'led', id: newId('LED'), anode: a, cathode: b, color: v('led-color') as 'red' | 'green' | 'yellow' };
      break;
    case 'button':
      p = { kind: 'button', id: newId('S'), a, b };
      break;
    case 'motor':
      p = { kind: 'motor', id: newId('M'), a, b };
      break;
    case 'capacitor':
      p = { kind: 'capacitor', id: newId('C'), a, b, farads: Number(v('cap-value')) };
      break;
    default:
      p = { kind: 'crystal', id: newId('Q'), a, b, hz: FREQ };
  }
  addPart(p);
}

/** Orientation for the next chip placement (R toggles it while the chip tool is active). */
let placeRotated = false;

/** R: with the chip tool, flip the orientation of the next placement; with the chip selected, turn it by 180°. */
function rotateChip() {
  if (tool === 'mcu') {
    placeRotated = !placeRotated;
    say(placeRotated ? 'rotatedRight' : 'rotatedLeft');
    return;
  }
  const chip = parts.find((p) => p.id === selected && p.kind === 'mcu');
  if (!chip || chip.kind !== 'mcu') return say('rotateHint');
  const turned: Part = { ...chip, rotated: !chip.rotated };
  if (commit(parts.map((p) => (p.id === chip.id ? turned : p)))) say(turned.rotated ? 'rotatedRight' : 'rotatedLeft');
}

function placeMcu(hole: string) {
  if (parts.some((p) => p.kind === 'mcu')) return say('onlyOne');
  place(mcuAt(hole, occupied(), placeRotated, parts));
}

function placeJtag(hole: string) {
  if (parts.some((p) => p.kind === 'jtag')) return say('onlyOne');
  const plug = ($('jtag-style') as HTMLSelectElement).value === 'plug';
  place(plug ? jtagPlugAt(hole, occupied(), parts) : jtagHeaderAt(hole, occupied(), parts));
}

function placePower() {
  if (parts.some((p) => p.kind === 'power')) return say('onlyOne');
  place(powerBoard(($('power-style') as HTMLSelectElement).value === 'large', occupied(), parts));
}

// ------------------------------------------------------------------ moving parts
interface Drag {
  id: string;
  x: number;
  y: number;
  leg: string | null; // an individual lead being re-plugged, or null = move the whole part
  moved: boolean;
}
let drag: Drag | null = null;
let activePointer: number | null = null;
// A pressed switch can be electrically open for an instant during contact bounce.
let pressed: { id: string; kind: 'button' | 'encoder' } | null = null;

function capture(e: PointerEvent) {
  activePointer = e.pointerId;
  try {
    board.root.setPointerCapture(e.pointerId);
  } catch {
    // Window listeners still handle releases inside the page without pointer capture.
  }
}

function releaseContact(immediate: boolean) {
  if (!pressed) return;
  const { id, kind } = pressed;
  pressed = null;
  if (kind === 'button') sim.setButton(id, false, immediate);
  else sim.setEncoderSwitch(id, false, immediate);
}

function leadAnchor(p: Part, leg: string) {
  if (p.kind === 'photogate') return gateLayout(p).leads.find(l => l.key === leg)!.pad;
  if (p.kind === 'jtag') return holePos(`${p.block}${p.row}${p.col}`)!;
  return holePos(Object.entries(partLegs(p)).find(([k]) => k !== leg)![1])!;
}

function finishDrag(d: Drag, e: PointerEvent) {
  board.overlay.replaceChildren();
  const p = parts.find((x) => x.id === d.id);
  if (!p) return;
  const pt = svgPoint(e);
  let next: Part | null;
  if (d.leg) {
    const target = nearestHoleAt(pt.x, pt.y);
    next = target ? movedPart(p, '', target, d.leg) : null;
  } else {
    const ref = referenceHole(p);
    const rp = holePos(ref);
    const target = rp ? nearestHoleAt(rp.x + pt.x - d.x, rp.y + pt.y - d.y, P) : null;
    next = target ? movedPart(p, ref, target, null) : null;
  }
  if (!next) {
    say(() => t('moveFailed') + t(p.kind === 'power' ? 'powerFixed' : 'moveOffBoard'));
    drawParts();
    return;
  }
  const candidate = parts.map((x) => (x.id === p.id ? next! : x));
  commit(candidate, 'moveFailed');
}

board.root.addEventListener('pointerdown', (e) => {
  if (activePointer !== null || e.button !== 0) return;
  const target = e.target as Element;
  if (target.closest('[data-switch]')) {
    sim.setSwitch(!sim.circuit.switchOn);
    updateDynamic(new Map());
    return;
  }
  const turn = target.closest('[data-turn]') as SVGGElement | null;
  const encEl = target.closest('.part-encoder') as SVGGElement | null;
  if (turn && encEl) {
    sim.turnEncoder(encEl.dataset.part!, Number(turn.dataset.turn) as 1 | -1);
    return;
  }
  if (target.closest('[data-knob]') && encEl) {
    capture(e);
    pressed = { id: encEl.dataset.part!, kind: 'encoder' };
    sim.setEncoderSwitch(pressed.id, true, !running);
    return;
  }
  const partEl = target.closest('[data-part]') as SVGGElement | null;
  if (partEl && tool === 'select') {
    const id = partEl.dataset.part!;
    selected = id;
    const p = parts.find((x) => x.id === id);
    const pt = svgPoint(e);
    let leg: string | null = null;
    if (p?.kind === 'jtag' && p.row && p.rst) {
      // Only the plug's RST lead can be re-plugged on its own.
      const q = holePos(p.rst)!;
      if (Math.hypot(q.x - pt.x, q.y - pt.y) < 7) leg = 'rst';
    } else if (p && (p.kind === 'photogate' || TWO_LEG.includes(p.kind))) {
      for (const [k, h] of Object.entries(partLegs(p))) {
        const q = holePos(h)!;
        if (Math.hypot(q.x - pt.x, q.y - pt.y) < 7) leg = k;
      }
    }
    drag = { id, x: pt.x, y: pt.y, leg, moved: false };
    capture(e);
    if (p?.kind === 'button') {
      pressed = { id, kind: 'button' };
      sim.setButton(id, true, !running);
    }
    drawParts();
    return;
  }
  const hole = nearestHole(e);
  if (tool === 'select') {
    selected = null;
    drawParts();
    return;
  }
  if (!hole) return;
  if (tool === 'mcu') return placeMcu(hole);
  if (tool === 'power') return placePower();
  if (tool === 'encoder') return place(encoderAt(hole, occupied(), newId('ENC')));
  if (tool === 'servo') return place(servoAt(hole, occupied(), newId('SERVO')));
  if (tool === 'l293d') return place(driverAt(hole, occupied(), newId('H')));
  if (tool === 'photogate') return place(gateAt(hole, occupied(), newId('G'), gateMotor.value, gateSlots.valueAsNumber));
  if (tool === 'lcd') return place(lcdAt(hole, occupied(), newId('LCD')));
  if (tool === 'jtag') return placeJtag(hole);
  if (tool === 'meter') {
    if (!meter.red || meter.black) meter = { red: hole };
    else meter.black = hole;
    drawMeter();
    return;
  }
  if (!firstHole) {
    if (occupied().has(hole)) return say('occupied');
    firstHole = hole;
    holeEls.get(hole)?.classList.add('picked');
    return;
  }
  const a = firstHole;
  clearEndpoint();
  placeTwoLeg(a, hole);
});

board.root.addEventListener(
  'wheel',
  (e) => {
    const enc = (e.target as Element).closest('.part-encoder') as SVGGElement | null;
    if (!enc || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    sim.turnEncoder(enc.dataset.part!, e.deltaY > 0 ? 1 : -1);
  },
  { passive: false },
);

function cancelInteraction() {
  if (activePointer === null) return;
  const id = activePointer;
  activePointer = null;
  if (board.root.hasPointerCapture?.(id)) board.root.releasePointerCapture(id);
  releaseContact(true);
  drag = null;
  board.overlay.replaceChildren();
  drawParts();
}
function cancelPointer(e: PointerEvent) {
  if (e.pointerId === activePointer) cancelInteraction();
}
window.addEventListener('pointercancel', cancelPointer);
board.root.addEventListener('lostpointercapture', cancelPointer);
window.addEventListener('blur', cancelInteraction);
window.addEventListener('pagehide', cancelInteraction);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) cancelInteraction();
});

function finishPointer(e: PointerEvent) {
  if (e.pointerId !== activePointer) return;
  activePointer = null;
  releaseContact(!running);
  const d = drag;
  drag = null;
  if (d?.moved) finishDrag(d, e);
}
window.addEventListener('pointerup', finishPointer);

let hoverStrip: string[] = [];
board.root.addEventListener('pointermove', (e) => {
  // The release can get lost (outside the window, focus change): no button held any more means the drag is over.
  if (activePointer !== null && e.pointerId !== activePointer) return;
  if (activePointer !== null && e.pointerType === 'mouse' && (e.buttons & 1) === 0) finishPointer(e);
  if (drag) {
    const pt = svgPoint(e);
    const dx = pt.x - drag.x;
    const dy = pt.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > 4) {
      drag.moved = true;
      releaseContact(true);
    }
    if (drag.moved) {
      const g = board.parts.querySelector<SVGGElement>(`[data-part="${CSS.escape(drag.id)}"]`);
      const p = parts.find((x) => x.id === drag!.id);
      board.overlay.replaceChildren();
      if (drag.leg && p) {
        const a = leadAnchor(p, drag.leg);
        const target = nearestHoleAt(pt.x, pt.y);
        const b = target ? holePos(target)! : pt;
        board.overlay.append(svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'preview' }));
      } else g?.setAttribute('transform', `translate(${dx} ${dy})`);
      return;
    }
  }
  const hole = nearestHole(e);
  for (const h of hoverStrip) holeEls.get(h)?.classList.remove('strip');
  hoverStrip = hole ? stripHoles.get(stripOf(hole)!)! : [];
  for (const h of hoverStrip) holeEls.get(h)?.classList.add('strip');
  if (hole) {
    const v = sim.netVoltage(hole);
    const pin = pinAt(hole);
    $('hover').textContent = `${hole}${pin ? ` · ${pin}` : ''}${sim.circuit.net(hole) !== undefined ? ` · ${v === undefined ? t('floatingNet') : `${v.toFixed(2)} V`}` : ''}`;
  } else $('hover').textContent = '';
  board.overlay.replaceChildren();
  if (firstHole && TWO_LEG.includes(tool)) {
    const a = holePos(firstHole)!;
    const b = hole ? holePos(hole)! : svgPoint(e);
    board.overlay.append(svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'preview' }));
  }
});

window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return;
  if (introOpen()) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z' && !e.shiftKey) {
    e.preventDefault();
    undo();
    return;
  }
  if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
    e.preventDefault();
    redo();
    return;
  }
  if (!mod && key === 'r') {
    rotateChip();
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    const id = selected;
    selected = null;
    commit(parts.filter((p) => p.id !== id));
  } else if (e.key === 'Escape') {
    cancelInteraction();
    const hadProbes = !!meter.red;
    meter = {};
    drawMeter();
    setTool(tool);
    if (hadProbes) say('meterCleared');
  }
});

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
  b.addEventListener('click', () => setTool(b.dataset.tool as Tool));
}

// ------------------------------------------------------------------ files
/**
 * Why a program may not be flashed onto `board`, or null if it may: like avrdude, a program built for another chip
 * is refused; with the lab option on, programming also needs a working JTAG connection.
 */
function flashRefusal(board: BoardSim, device: string | undefined): (() => string) | null {
  if (!isCompatibleDevice(device)) return () => firmwareErrorText('wrong-device', device);
  if (($('jtag-required') as HTMLInputElement).checked) {
    const problems = board.jtagCheck();
    if (problems === null) return () => t('jtagNoHeader');
    if (problems.length) return () => t('jtagFailed') + problems.map(jtagProblem).join(', ');
  }
  return null;
}

/** Only reflash the live board. The caller decides when to resume draft saves. */
function flashProgram(image: StoredProgram, fromDraft = false): boolean {
  const refusal = flashRefusal(sim, image.device);
  if (refusal) {
    say(refusal);
    return false;
  }
  const before = snapshot();
  sim.loadProgram(image.flash);
  program = image;
  if (fromDraft) recovery = Symbol();
  position = Symbol();
  editorRevision++;
  history.record(before);
  updateHistoryButtons();
  say(($('jtag-required') as HTMLInputElement).checked ? 'jtagOk' : undefined);
  return true;
}

function fileFailure(err: unknown) {
  if (err instanceof FirmwareError) return firmwareErrorText(err.code, err.detail);
  if (!(err instanceof WiringFileError)) return String(err);
  const details = err.problems.slice(0, 4).map(problemText).join('; ');
  return `${fileErrorText(err.reason)} ${details}${err.problems.length > 4 ? ' …' : ''}`.trim();
}

/** File imports are atomic. Only drafts can offer a recoverable wiring-only intermediate state. */
function applyWiring(text: string, source: 'file' | 'draft'): 'complete' | 'partial' | 'failed' {
  try {
    const w = importWiring(text);
    const next = new BoardSim(w.parts, undefined, { bounce: sim.bounce });
    // Sample VTref after inrush and the fuse decision on the unprogrammed candidate only.
    if (w.program && ($('jtag-required') as HTMLInputElement).checked) next.run(FUSE_DELAY_CYCLES);
    const refusal = w.program ? flashRefusal(next, w.program.device) : null;
    if (refusal && source === 'file') {
      say(() => t('importRefused') + refusal());
      return 'failed';
    }
    const image = refusal ? null : w.program ?? (source === 'file' ? program : null);
    if (image) next.loadProgram(image.flash);
    history.record(snapshot());
    selected = null;
    applyState({ parts: w.parts, program: image, recovery: source === 'draft' ? Symbol() : recovery, position: Symbol() }, next, source);
    if (refusal) {
      say(() => t('embeddedNotLoaded') + refusal());
      return 'partial';
    }
    say(source === 'draft' ? 'draftRestored' : undefined);
    return 'complete';
  } catch (err) {
    say(() => fileFailure(err));
    return 'failed';
  }
}

async function openFile(file: File, kind: 'wiring' | 'program') {
  const request = ++latestRead;
  const revision = editorRevision;
  const endpoint = firstHole;
  try {
    const content = await (kind === 'wiring' ? file.text() : file.arrayBuffer());
    if (request !== latestRead) return;
    if (revision !== editorRevision || drag?.moved || (firstHole && firstHole !== endpoint)) return say('importCancelled');
    if (typeof content === 'string') {
      applyWiring(content, 'file');
    } else {
      const { flash, device } = loadFirmware(new Uint8Array(content));
      if (flashProgram({ name: file.name, flash, ...(device ? { device } : {}) })) draft.schedule();
    }
  } catch (err) {
    if (request === latestRead && revision === editorRevision) say(() => fileFailure(err));
  }
}

function download(text: string, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const draft = setupDraft({
  current: () => ({ parts, program, recovery, position, revision: editorRevision }),
  restore: (text) => applyWiring(text, 'draft'),
  retryProgram: (image) => flashProgram(image, true),
  download: (text, name = 'draft.ppboard.json') => download(text, name),
});

$('program-file').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) void openFile(f, 'program');
  (e.target as HTMLInputElement).value = '';
});
$('wiring-file').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) void openFile(f, 'wiring');
  (e.target as HTMLInputElement).value = '';
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (!f) return;
  void openFile(f, /\.json$/i.test(f.name) ? 'wiring' : 'program');
});

$('export').addEventListener('click', () => {
  const include = ($('include-program') as HTMLInputElement).checked;
  try {
    const text = exportWiring(parts, include ? program ?? undefined : undefined);
    download(text, 'verdrahtung.ppboard.json');
    unsaved = false;
  } catch (err) {
    say(() => t('exportFailed') + (err instanceof WiringFileError && err.problems.length ? err.problems.map(problemText).join('; ') : t('checkBoard')));
  }
});
$('clear').addEventListener('click', () => {
  if (parts.length && confirm(t('confirmClear'))) {
    selected = null;
    commit([]);
  }
});
$('run').addEventListener('click', () => {
  running = !running;
  $('run').textContent = t(running ? 'pause' : 'run');
});
$('restart').addEventListener('click', () => (program ? sim.loadProgram(program.flash) : say('noProgram')));
$('replace-fuse').addEventListener('click', () => sim.replaceFuse());
$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('bounce').addEventListener('change', (e) => (sim.bounce = (e.target as HTMLInputElement).checked));
$('lang').addEventListener('change', (e) => {
  setLang((e.target as HTMLSelectElement).value as 'de' | 'en' | 'zh');
  applyTexts();
});

// ------------------------------------------------------------------ welcome dialog
setupIntro();

function applyTexts() {
  document.documentElement.lang = getLang();
  for (const el of document.querySelectorAll<HTMLElement>('[data-t]')) el.textContent = t(el.dataset.t as Key);
  $('run').textContent = t(running ? 'pause' : 'run');
  render3dButton();
  draft.render();
  renderHint();
  // Fill the panel before the first click. Waiting for the 200 ms refresh
  // moves the draft controls between pointer down and pointer up.
  renderStatus(realtime);
}

// ------------------------------------------------------------------ zoom
let zoom = 1.3;
function setZoom(z: number) {
  zoom = Math.max(0.6, Math.min(3, Math.round(z * 10) / 10));
  board.root.style.width = `${WIDTH * zoom}px`;
  $('zoom-level').textContent = `${Math.round(zoom * 100)} %`;
}
$('zoom-in').addEventListener('click', () => setZoom(zoom + 0.1));
$('zoom-out').addEventListener('click', () => setZoom(zoom - 0.1));
$('board-wrap').addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
  },
  { passive: false },
);
setZoom(zoom);

// ------------------------------------------------------------------ simulation loop
let last = performance.now();
let ratePerMs = cyclesFromMs(1); // achievable simulated cycles per real ms, measured
let realtime = 1;
let lastFrameError = '';
/** An unexpected error stops the simulation once, with a message, instead of silently freezing the page. */
function frame(now: number) {
  try {
    step(now);
  } catch (err) {
    const text = (err as Error)?.message ?? String(err);
    if (text !== lastFrameError) console.error(err); // once per distinct error, not every frame
    lastFrameError = text;
    if (running) {
      running = false;
      $('run').textContent = t('run');
      say(() => t('simError') + text);
    }
  }
  requestAnimationFrame(frame);
}

function step(now: number) {
  const dt = Math.min(now - last, 100);
  last = now;
  if (running) {
    const want = cyclesFromMs(dt);
    const budgetMs = 12;
    const requested = Math.max(1, Math.min(want, ratePerMs * budgetMs));
    const start = sim.cycles;
    const t0 = performance.now();
    sim.run(requested, () => performance.now() - t0 >= budgetMs);
    const cycles = sim.cycles - start;
    const spent = performance.now() - t0;
    if (spent > 0.5) ratePerMs = 0.8 * ratePerMs + 0.2 * (cycles / spent);
    realtime = 0.9 * realtime + 0.1 * (want > 0 ? cycles / want : 1);
  }
  const avg = sim.takeLedAverage();
  updateDynamic(avg);
  if (show3d && view3d) {
    try {
      view3d.update({
        led: (id) => avg.get(id) ?? sim.ledCurrent(id),
        servoAngle: (id) => sim.servos.get(id)?.angle,
        motorTurns: (id) => sim.motors.get(id)?.turns ?? 0,
        gateLow: (id) => sim.photogates.get(id)?.low ?? false,
        encoderDetents: (id) => sim.encoderDetents.get(id) ?? 0,
        pressed: (id) => sim.circuit.closed.has(id),
        lcd: (id) => {
          const v = sim.lcdView(id);
          return v && { ...v, glyph: (code: number) => v.controller.glyph(code, fontA00) };
        },
        blinkPhase: blinkPhase(),
        powerOut: sim.circuit.switchOn && !sim.circuit.fuseBlown,
        switchOn: sim.circuit.switchOn,
      });
    } catch {
      // Parts and GPU resources are built lazily. Keep the 2D simulation running.
      fail3d();
    }
  }
  if (now - lastStatus > 200) {
    lastStatus = now;
    renderStatus(realtime);
  }
}

applyTexts();
setTool('select');
drawParts();
requestAnimationFrame(frame);

// Development tests inspect the simulator. The release suite uses the rendered UI and files.
if (import.meta.env.DEV) {
  (window as unknown as { __pp: unknown }).__pp = { get parts() { return parts; }, get sim() { return sim; }, get view3d() { return view3d; }, isHole };
}
