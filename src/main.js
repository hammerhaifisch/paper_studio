/**
 * Paper Studio UI controller, interactive 3D/Test Flight orbit controllers,
 * 3-column Origami view, and animation loop.
 */

import { add3, clamp, m4FromFrdPose, m4Identity, m4LookAt, m4Mul, m4Perspective, m4PitchGL, pitchBodyToWindGL, projectWorld, sc3 } from './math.js?v=20261229-09';
import {
  CHAMBER_IDS,
  clampTunnelAlphaDeg,
  DEFAULT_CHAMBER_ORBIT,
  DEFAULT_SHEET_ID,
  DEFAULT_STUDIO_ORBIT,
  DEG,
  getMaterial,
  getPreset,
  MATERIALS,
  ORIGAMI_SLIDERS,
  PARAM_BOUNDS,
  PRESETS,
  SANDBOX_SLIDERS,
  SHEETS,
  TUNNEL_BOUNDS,
} from './config.js?v=20261229-09';
import { applyCoachFix, evaluateAll, sampleWingSectionAtSpan } from './physics.js?v=20261229-09';
import { autoFixOrigami, FOLD_META, renderExactSimulatedPlanform, renderOrigamiStepDiagram } from './origami.js?v=20261229-09';
import {
  buildCorridorFloor,
  buildVolumetricAircraftBuffers,
  buildWindTunnelOverlays,
  drawScene2D,
  evalWingFlexZ,
  pushLine,
  pushQuad,
  StudioWebGL,
} from './renderer3d.js?v=20261229-09';
import { drawAirfoilSlicePanel, drawHudOverlay } from './slice2d.js?v=20261229-09';
import { renderSimulationGuide } from './guide.js?v=20261229-09';

const TOOL_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>' +
  '</svg>';

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el;
}

/** Read active theme colors directly from the single CSS custom-property source of truth. */
function getTheme() {
  const cs = getComputedStyle(document.documentElement);
  const readVar = (name) => cs.getPropertyValue(name).trim();
  const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isLight = document.documentElement.classList.contains('light')
    ? true
    : document.documentElement.classList.contains('dark')
    ? false
    : !sysDark;

  const parseHexRgba = (hex) => {
    const clean = hex.replace('#', '');
    const n = parseInt(clean, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
  };

  const tunnelBg = readVar('--tunnel-bg');
  return {
    bg: readVar('--background'),
    card: readVar('--card'),
    border: readVar('--border'),
    fg: readVar('--foreground'),
    muted: readVar('--muted-foreground'),
    primary: readVar('--primary'),
    pass: readVar('--success'),
    warn: readVar('--warning'),
    fail: readVar('--error'),
    tunnelBg,
    gridLine: readVar('--grid-line'),
    flowAccent: readVar('--flow-accent'),
    paperFront: readVar('--paper-front'),
    paperBack: readVar('--paper-back'),
    paperStroke: readVar('--paper-stroke'),
    clearRgba: parseHexRgba(tunnelBg),
    isLight,
  };
}

function statusStyle(status) {
  const colorVar = status === 'pass' ? 'var(--success)' : status === 'warn' ? 'var(--warning)' : 'var(--error)';
  return `color:${colorVar};border-color:${colorVar};`;
}

// Application State (defaults to B-2 Spirit flying wing)
const DEFAULT_PRESET = getPreset('b2_spirit');
let activePresetId = DEFAULT_PRESET.id;
let spec = {
  mode: DEFAULT_PRESET.mode,
  paper: { sheet: DEFAULT_SHEET_ID, material: DEFAULT_PRESET.mat },
  origami: { ...DEFAULT_PRESET.origami },
  sandbox: DEFAULT_PRESET.sandbox ? { ...DEFAULT_PRESET.sandbox } : null,
};
const undoStack = [];
let latest = null;
let cachedPlaneGL = null;
let cachedFlightPlaneGL = null;
let currentView = 'studio';
let showSlice = true;
let showSculpt = false;
let showForces = false;
let showFlow = true;
let autoOrbit = false;
let paused = false;
let wtSpeed = TUNNEL_BOUNDS.speedMs.default;
let wtAlphaDeg = TUNNEL_BOUNDS.alphaDeg.default;
let slicePct = TUNNEL_BOUNDS.slicePct.default;
let activeFoldStep = 1;
let simTime = 0;

const orbit = { ...DEFAULT_STUDIO_ORBIT, dragging: false, lx: 0, ly: 0 };
const chamberOrbits = new Map();
const chamberSlots = new Map();
let activeHandle = null;
let hoveredHandle = null;
let lastVP = m4Identity();
let lastFrameMs = 0;

const glEngine = new StudioWebGL(byId('webgl-canvas'));

function pushUndo() {
  undoStack.push(structuredClone(spec));
  if (undoStack.length > 25) undoStack.shift();
  byId('undo-btn').disabled = false;
}

/** Build screen-projected 3D sculpt handles sharing canonical bounds, flex, and wind-tunnel pitch. */
function getSculptHandles() {
  if (!latest || !showSculpt) return [];
  const ir = latest.ir;
  const g = ir.geom;
  const [cgx, , cgz] = ir.mass.cg;
  const alphaR = clampTunnelAlphaDeg(wtAlphaDeg) * DEG;
  const toGL = (gx, gy, gz, sf = 0) => pitchBodyToWindGL([-(gx - cgx), gz + evalWingFlexZ(ir, sf, simTime) - cgz, gy], alphaR);
  const rotAxis = (dir) => pitchBodyToWindGL(dir, alphaR);
  const isO = spec.mode === 'origami';
  const ob = PARAM_BOUNDS.origami;
  const sb = PARAM_BOUNDS.sandbox;

  const sf = clamp(slicePct / 100, 0.12, 0.85);
  const sec = sampleWingSectionAtSpan(ir, sf);
  const yS = sec.yM;
  const xMid = 0.5 * (sec.xLe + sec.xTe);
  const xTeS = sec.xTe;
  const zS = sec.zBase;

  const handles = [
    {
      id: 'wingtip',
      label: 'Sweep & Span',
      valueText: () => (isO
        ? `Span ${Math.round(spec.origami.wing_span_ratio * 100)}% · Sweep ${Math.round(spec.origami.sweep_deg)}°`
        : `Span ${Math.round(spec.sandbox.wingspan_mm)}mm · Sweep ${Math.round(spec.sandbox.sweep_deg)}°`),
      pos: toGL(g.xLe2, g.halfSpan, g.z2, 1.0),
      axes: [
        {
          dir: rotAxis([0, 0, 1]),
          apply: (d) => {
            if (isO) spec.origami.wing_span_ratio = clamp(spec.origami.wing_span_ratio + d * 4.5, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);
            else spec.sandbox.wingspan_mm = clamp(spec.sandbox.wingspan_mm + d * 1400, sb.wingspan_mm[0], sb.wingspan_mm[1]);
          },
        },
        {
          dir: rotAxis([-1, 0, 0]),
          apply: (d) => {
            if (isO) spec.origami.sweep_deg = clamp(spec.origami.sweep_deg + d * 280, ob.sweep_deg[0], ob.sweep_deg[1]);
            else spec.sandbox.sweep_deg = clamp(spec.sandbox.sweep_deg + d * 280, sb.sweep_deg[0], sb.sweep_deg[1]);
          },
        },
      ],
    },
    {
      id: 'nose',
      label: isO ? 'Nose Fold' : 'Ballast CG',
      valueText: () => (isO ? `Nose ${Math.round(spec.origami.nose_fold_ratio * 100)}%` : `Ballast ${Math.round(spec.sandbox.ballast_x_pct)}%`),
      pos: toGL(0.015, 0, 0.005, 0),
      axes: [
        {
          dir: rotAxis([-1, 0, 0]),
          apply: (d) => {
            if (isO) spec.origami.nose_fold_ratio = clamp(spec.origami.nose_fold_ratio + d * 2.5, ob.nose_fold_ratio[0], ob.nose_fold_ratio[1]);
            else spec.sandbox.ballast_x_pct = clamp(spec.sandbox.ballast_x_pct + d * 280, sb.ballast_x_pct[0], sb.ballast_x_pct[1]);
          },
        },
      ],
    },
    {
      id: 'camber',
      label: 'Wing Camber',
      valueText: () => `Camber ${(isO ? spec.origami.camber_pct : spec.sandbox.camber_pct).toFixed(1)}%`,
      pos: toGL(xMid, yS, zS + sec.camber * sec.chordM + 0.006, sf),
      axes: [
        {
          dir: rotAxis([0, 1, 0]),
          apply: (d) => {
            if (isO) spec.origami.camber_pct = clamp(spec.origami.camber_pct + d * 48, ob.camber_pct[0], ob.camber_pct[1]);
            else spec.sandbox.camber_pct = clamp(spec.sandbox.camber_pct + d * 48, sb.camber_pct[0], sb.camber_pct[1]);
          },
        },
      ],
    },
    {
      id: 'reflex',
      label: 'TE Reflex',
      valueText: () => `Reflex ${(isO ? spec.origami.elevator_deg : spec.sandbox.elevator_deg).toFixed(1)}°`,
      pos: toGL(xTeS, yS, zS + Math.sin(sec.elevRad) * 0.024, sf),
      axes: [
        {
          dir: rotAxis([0, 1, 0]),
          apply: (d) => {
            if (isO) spec.origami.elevator_deg = clamp(spec.origami.elevator_deg + d * 130, ob.elevator_deg[0], ob.elevator_deg[1]);
            else spec.sandbox.elevator_deg = clamp(spec.sandbox.elevator_deg + d * 130, sb.elevator_deg[0], sb.elevator_deg[1]);
          },
        },
      ],
    },
    {
      id: 'keel',
      label: isO ? 'Keel Depth' : 'Fin Height',
      valueText: () => (isO ? `Keel ${Math.round(spec.origami.keel_depth_mm)} mm` : `Fin ${Math.round(spec.sandbox.fin_height_mm)} mm`),
      pos: toGL(g.xTe0 * 0.72, 0, isO ? -g.keelH : g.keelH, 0),
      axes: [
        {
          dir: rotAxis([0, isO ? -1 : 1, 0]),
          apply: (d) => {
            if (isO) spec.origami.keel_depth_mm = clamp(spec.origami.keel_depth_mm + d * 360, ob.keel_depth_mm[0], ob.keel_depth_mm[1]);
            else spec.sandbox.fin_height_mm = clamp(spec.sandbox.fin_height_mm + d * 360, sb.fin_height_mm[0], sb.fin_height_mm[1]);
          },
        },
      ],
    },
    {
      id: 'dihedral',
      label: 'Dihedral',
      valueText: () => `Dihedral ${(isO ? spec.origami.dihedral_deg : spec.sandbox.dihedral_deg).toFixed(1)}°`,
      pos: toGL(g.xTe2 * 0.75, -g.halfSpan, g.z2, 1.0),
      axes: [
        {
          dir: rotAxis([0, 1, 0]),
          apply: (d) => {
            if (isO) spec.origami.dihedral_deg = clamp(spec.origami.dihedral_deg + d * 165, ob.dihedral_deg[0], ob.dihedral_deg[1]);
            else spec.sandbox.dihedral_deg = clamp(spec.sandbox.dihedral_deg + d * 165, sb.dihedral_deg[0], sb.dihedral_deg[1]);
          },
        },
      ],
    },
  ];

  if (g.wingletH > 0.002) {
    const wQuad = ir.quads.find((q) => q.role === 'winglet' && q.side > 0 && Math.abs(q.le_in[1]) > 0.002);
    const wPos = wQuad
      ? toGL(wQuad.te_out[0], wQuad.te_out[1], wQuad.te_out[2], clamp(Math.abs(wQuad.le_in[1]) / Math.max(0.02, g.halfSpan), 0, 1))
      : toGL(g.xTe2, g.halfSpan, g.z2 + Math.max(0.01, g.wingletH), 1.0);
    handles.push({
      id: 'winglet',
      label: 'Winglet',
      valueText: () => `Winglet ${Math.round(isO ? spec.origami.winglet_height_mm : spec.sandbox.winglet_height_mm)} mm`,
      pos: wPos,
      axes: [
        {
          dir: rotAxis([0, 1, 0]),
          apply: (d) => {
            if (isO) spec.origami.winglet_height_mm = clamp(spec.origami.winglet_height_mm + d * 280, ob.winglet_height_mm[0], ob.winglet_height_mm[1]);
            else spec.sandbox.winglet_height_mm = clamp(spec.sandbox.winglet_height_mm + d * 280, sb.winglet_height_mm[0], sb.winglet_height_mm[1]);
          },
        },
      ],
    });
  }

  return handles;
}

function applyScreenAxisDrag(hdl, dx, dy, viewW, viewH) {
  const p0 = projectWorld(hdl.pos, lastVP, viewW, viewH);
  if (!p0) return;
  const eps = 0.04;
  for (const ax of hdl.axes) {
    const p1 = projectWorld(add3(hdl.pos, sc3(ax.dir, eps)), lastVP, viewW, viewH);
    if (!p1) continue;
    const sx = p1.x - p0.x, sy = p1.y - p0.y;
    const pxPerUnit = Math.hypot(sx, sy);
    if (pxPerUnit < 2.0) continue;
    const worldDelta = ((dx * sx + dy * sy) / (pxPerUnit * pxPerUnit)) * eps;
    ax.apply(worldDelta);
  }
}

function buildChamberCards() {
  const grid = byId('view-matrix');
  grid.innerHTML = '';
  chamberSlots.clear();
  chamberOrbits.clear();

  for (const id of CHAMBER_IDS) {
    const co = { ...DEFAULT_CHAMBER_ORBIT, dragging: false, lx: 0, ly: 0 };
    chamberOrbits.set(id, co);

    const card = document.createElement('article');
    card.className = 'rounded-xl border border-[var(--border)] overflow-hidden flex flex-col hover:border-[var(--primary)] transition';
    card.innerHTML = `
      <div class="bg-[var(--card)] px-2.5 py-1.5 border-b border-[var(--border)] flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div id="ct-${id}" class="text-xs font-semibold truncate">Loading…</div>
          <div id="cs-${id}" class="text-xs text-[var(--muted-foreground)] truncate">--</div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" id="crst-${id}" class="px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--background)] text-[11px] font-mono text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer" title="Reset 3D camera">↺</button>
          <span id="cst-${id}" class="px-2 py-0.5 rounded-full text-xs font-mono font-semibold border shrink-0">…</span>
        </div>
      </div>
      <div id="cslot-${id}" class="relative flex-1 min-h-[175px] cursor-grab select-none" style="touch-action:none" title="Drag to orbit 3D view · Scroll to zoom · Double-click to reset">
        <canvas class="c2d-fb hidden absolute inset-0 w-full h-full pointer-events-none"></canvas>
      </div>
      <div class="bg-[var(--card)] px-2.5 py-1.5 border-t border-[var(--border)] flex items-baseline justify-between gap-2 font-mono">
        <span id="cm1-${id}" class="text-xs font-semibold">--</span>
        <span id="cm2-${id}" class="text-xs text-[var(--muted-foreground)]">--</span>
      </div>
    `;

    const slot = card.querySelector(`#cslot-${id}`);
    const rstBtn = card.querySelector(`#crst-${id}`);
    const resetOrbit = () => {
      co.theta = DEFAULT_CHAMBER_ORBIT.theta;
      co.phi = DEFAULT_CHAMBER_ORBIT.phi;
      co.distMul = DEFAULT_CHAMBER_ORBIT.distMul;
    };
    rstBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resetOrbit();
    });

    slot.addEventListener('pointerdown', (e) => {
      co.dragging = true;
      co.lx = e.clientX;
      co.ly = e.clientY;
      slot.setPointerCapture(e.pointerId);
      slot.style.cursor = 'grabbing';
    });
    slot.addEventListener('pointermove', (e) => {
      if (!co.dragging) return;
      const dx = e.clientX - co.lx;
      const dy = e.clientY - co.ly;
      co.lx = e.clientX;
      co.ly = e.clientY;
      co.theta += dx * 0.009;
      co.phi = clamp(co.phi - dy * 0.009, 0.20, 1.48);
    });
    const endDrag = () => {
      co.dragging = false;
      slot.style.cursor = 'grab';
    };
    slot.addEventListener('pointerup', endDrag);
    slot.addEventListener('pointercancel', endDrag);
    slot.addEventListener('dblclick', resetOrbit);
    slot.addEventListener('wheel', (e) => {
      e.preventDefault();
      co.distMul = clamp(co.distMul + e.deltaY * 0.0008, 0.45, 2.2);
    }, { passive: false });

    grid.appendChild(card);
    chamberSlots.set(id, slot);
  }
}

function populateStaticSelects() {
  byId('material-select').innerHTML = Object.values(MATERIALS)
    .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.optionLabel)}</option>`)
    .join('');

  byId('sheet-select').innerHTML = Object.values(SHEETS)
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)}</option>`)
    .join('');
}

function renderPresetDropdown() {
  const sel = byId('preset-select');
  sel.innerHTML = PRESETS
    .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === activePresetId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
    .join('');

  const active = getPreset(activePresetId);
  const cat = byId('preset-cat');
  cat.textContent = active.cat;
  cat.style.background = active.catCol;
  cat.style.color = '#ffffff';

  byId('preset-tagline').textContent = active.tagline;
  const fbw = byId('fbw-note');
  if (active.fbw) {
    fbw.classList.remove('hidden');
    fbw.textContent = active.fbw;
  } else {
    fbw.classList.add('hidden');
  }
}

function renderSliders() {
  const isO = spec.mode === 'origami';

  byId('landmark-wrap').style.display = isO ? 'flex' : 'none';
  byId('landmark-chk').checked = spec.origami.landmark_snap;
  byId('material-select').value = spec.paper.material;
  byId('sheet-select').value = spec.paper.sheet;
  byId('mat-trait').textContent = getMaterial(spec.paper.material).trait;
  byId('grp1-title').textContent = isO ? 'Planform & Folds' : 'Wing Geometry';

  const fill = (elId, list) => {
    const el = byId(elId);
    el.innerHTML = list.map((d) => `
      <div class="space-y-0.5">
        <div class="flex justify-between text-xs"><label for="sl-${d.key}" class="text-[var(--muted-foreground)]">${escapeHtml(d.label)}</label><span id="sv-${d.key}" class="font-mono">${escapeHtml(d.get(spec))}${escapeHtml(d.unit)}</span></div>
        <input id="sl-${d.key}" type="range" min="${d.min}" max="${d.max}" step="${d.step}" value="${d.get(spec)}" class="w-full" />
      </div>
    `).join('');

    for (const d of list) {
      const inp = el.querySelector(`#sl-${d.key}`);
      const out = el.querySelector(`#sv-${d.key}`);
      inp.addEventListener('pointerdown', () => pushUndo(), { once: true });
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        d.set(spec, v);
        out.textContent = `${v}${d.unit}`;
        recompute();
      });
    }
  };

  const schema = isO ? ORIGAMI_SLIDERS : SANDBOX_SLIDERS;
  fill('sliders-primary', schema.primary);
  fill('sliders-trim', schema.trim);
}

function runAutoFixOrigami() {
  pushUndo();
  autoFixOrigami(spec);
  activeFoldStep = 1;
  renderSliders();
  recompute();
}

function renderOrigamiView() {
  const box = byId('view-origami');
  if (!latest) return;
  const ir = latest.ir;
  const rep = ir.origamiReport;
  const pal = getTheme();

  const issuesHtml = rep.issues.length ? `
    <div class="bg-[var(--card)] border rounded-xl p-4 space-y-2.5" style="border-color:var(--error)">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-full text-xs font-mono font-semibold" style="background:var(--error);color:#ffffff">Unfoldable</span>
          <h3 class="text-sm font-semibold">Cannot Fold from One Sheet</h3>
        </div>
        <button type="button" id="origami-autofix-btn" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background:var(--primary);color:var(--primary-foreground)">${TOOL_ICON_SVG}<span>Auto-Fix for Origami</span></button>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
        ${rep.issues.map((it) => `
          <div class="p-2.5 rounded-lg bg-[var(--background)] border border-[var(--border)] text-xs space-y-1">
            <div class="font-semibold" style="color:var(--error)">• ${escapeHtml(it.title)}</div>
            <div class="font-mono text-[var(--muted-foreground)]">${escapeHtml(it.math)}</div>
            <div class="text-[var(--foreground)]"><strong>How to fix:</strong> ${escapeHtml(it.fix)}</div>
          </div>
        `).join('')}
      </div>
    </div>` : '';

  if (!rep.is_origami_mode) {
    const simSvg = renderExactSimulatedPlanform(ir, pal, 230, 240);
    box.innerHTML = `
      <div class="max-w-4xl mx-auto space-y-3">
        ${issuesHtml}
        <div class="bg-[var(--card)] border border-[var(--border)] rounded-xl p-5 grid grid-cols-1 sm:grid-cols-[240px_1fr] items-center gap-5">
          <div class="bg-[var(--background)] border border-[var(--border)] rounded-lg p-3 grid place-items-center">
            <svg viewBox="0 0 230 240" class="w-full max-w-[210px] h-auto">${simSvg}</svg>
          </div>
          <div class="space-y-2">
            <h2 class="text-base font-semibold">Multi-Part Airframe</h2>
            <p class="text-xs text-[var(--muted-foreground)] leading-relaxed">Separate parts (detached fuselage boom, T-tail, and nose ballast) cannot be folded from one uncut sheet. Select <strong>Auto-Fix for Origami</strong> above to generate the closest single-sheet equivalent.</p>
          </div>
        </div>
      </div>`;
    const af = box.querySelector('#origami-autofix-btn');
    if (af) af.addEventListener('click', runAutoFixOrigami);
    return;
  }

  activeFoldStep = clamp(activeFoldStep, 1, Math.max(1, rep.steps.length));
  const curStep = rep.steps[activeFoldStep - 1];
  const stM = Object.fromEntries(
    Object.entries(FOLD_META).map(([k, v]) => [k, { c: pal[v.colorKey], d: v.dash, l: v.label }]),
  );
  const curStyle = stM[curStep.fold] || stM.valley;

  const beforeSvg = renderOrigamiStepDiagram(curStep, 'before', pal);
  const afterSvg = renderOrigamiStepDiagram(curStep, 'after', pal);

  const hasScissors = rep.tools_required.includes('Scissors');
  const toolsBadge = hasScissors
    ? `<span class="px-2 py-0.5 rounded-full text-xs font-mono font-semibold border" style="${statusStyle('warn')}">Scissors</span>`
    : '';

  const asp = rep.is_landscape ? (rep.sheet_length_mm / rep.sheet_width_mm) : (rep.sheet_width_mm / rep.sheet_length_mm);
  const svgW = 240;
  const svgH = clamp(Math.round(svgW / asp), 175, 330);
  const pad = 22, dw = svgW - pad * 2, dh = svgH - pad * 2;
  const creaseLines = rep.creases.map((c) => {
    const s = stM[c.fold] || stM.valley;
    const op = c.step === activeFoldStep ? 1 : c.step < activeFoldStep ? 0.55 : 0.20;
    const sw = c.step === activeFoldStep ? 2.5 : (c.fold === 'cut' ? 1.8 : 1.35);
    return `<line x1="${(pad + c.x1 * dw).toFixed(1)}" y1="${(pad + c.y1 * dh).toFixed(1)}" x2="${(pad + c.x2 * dw).toFixed(1)}" y2="${(pad + c.y2 * dh).toFixed(1)}" stroke="${s.c}" stroke-width="${sw}" stroke-dasharray="${s.d}" stroke-opacity="${op}" stroke-linecap="round"/>`;
  }).join('');

  const stepsHtml = rep.steps.map((s) => {
    const m = stM[s.fold] || stM.valley;
    const act = s.step === activeFoldStep;
    return `<button type="button" data-fs="${s.step}" class="fs-btn w-full text-left p-2.5 rounded-lg border flex gap-2.5 items-start cursor-pointer transition ${act ? 'border-[var(--primary)] bg-[var(--background)]' : 'border-[var(--border)] hover:border-[var(--primary)]'}"><span class="w-6 h-6 rounded-full border border-[var(--border)] grid place-items-center font-mono text-xs font-semibold shrink-0" ${act ? 'style="background:var(--primary);color:var(--primary-foreground);border-color:var(--primary)"' : ''}>${s.step}</span><span class="flex-1 min-w-0"><span class="flex items-center justify-between gap-2"><strong class="text-xs truncate">${escapeHtml(s.title)}</strong><span class="text-[11px] font-mono shrink-0" style="color:${m.c}">${escapeHtml(m.l)}</span></span><span class="block text-xs text-[var(--muted-foreground)] mt-0.5 leading-snug">${escapeHtml(s.instruction)}</span></span></button>`;
  }).join('');

  const isFinalStep = activeFoldStep === rep.steps.length;
  const budgetNote = `${Math.round(rep.req_half_w_mm)} / ${Math.round(rep.avail_half_w_mm)} mm half-sheet (${rep.is_landscape ? 'Landscape' : 'Portrait'})`;
  const dimsNote = rep.final_dims_mm
    ? `Final: ${Math.round(rep.final_dims_mm.spanMm)} × ${Math.round(rep.final_dims_mm.lengthMm)} mm${hasScissors ? ` · ${rep.discarded_area_pct.toFixed(0)}% trimmed` : ''}`
    : '';

  const stepCueHtml = (() => {
    if (curStep.kind === 'dorsal_ridge') {
      return `<span><strong style="color:${pal.fail}">-·-</strong> Lift ridge UP</span><span><strong style="color:${pal.primary}">---</strong> Crease shoulders DOWN</span>`;
    }
    if (curStep.fold === 'cut') {
      return `<span><strong style="color:${pal.fail}">--</strong> Cut along red dashed line</span>`;
    }
    if (curStep.fold === 'fold_unfold') {
      return `<span><strong style="color:${pal.primary}">---</strong> Fold, crease firmly, and unfold flat</span>`;
    }
    if (curStep.fold === 'valley') {
      return `<span><strong style="color:${pal.primary}">---</strong> Fold toward you (valley fold)</span>`;
    }
    if (curStep.fold === 'mountain') {
      return `<span><strong style="color:${pal.fail}">-·-</strong> Fold away from you (mountain fold)</span>`;
    }
    if (curStep.fold === 'flip') {
      return `<span><strong style="color:${pal.muted}">↻</strong> Flip entire sheet over left-to-right</span>`;
    }
    if (curStep.fold === 'reverse') {
      return `<span><strong style="color:${pal.warn}">···</strong> Open fold and push corner inside</span>`;
    }
    if (curStep.fold === 'pleat') {
      return `<span><strong style="color:${pal.flowAccent}">---</strong> Z-fold step UP, then back flat</span>`;
    }
    if (curStep.fold === 'open') {
      return `<span><strong style="color:${pal.pass}">↗</strong> Open wings to match Front Profile</span>`;
    }
    if (curStep.fold === 'trim') {
      return `<span><span class="cue-bar" style="background:${pal.pass}"></span>Upward curl · <span class="cue-bar" style="background:${pal.fail}"></span>Downward curl</span>`;
    }
    return '';
  })();

  const prevListScroll = box.querySelector('#fs-list')?.scrollTop ?? 0;

  box.innerHTML = `
    <div class="space-y-3 flex flex-col lg:h-[calc(100vh-84px)] min-h-0">
      ${issuesHtml}
      <div class="grid grid-cols-1 lg:grid-cols-[290px_260px_minmax(0,1fr)] xl:grid-cols-[320px_285px_minmax(0,1fr)] gap-3 flex-1 min-h-0 items-stretch">
        <div class="origami-col-steps bg-[var(--card)] border border-[var(--border)] rounded-xl p-3.5 flex flex-col gap-2.5 min-h-0 lg:h-full">
          <div class="flex items-center justify-between gap-2 shrink-0">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Folding Steps</h3>
            <span class="flex items-center gap-1.5 shrink-0">${toolsBadge}<span class="px-2 py-0.5 rounded-full text-xs font-mono font-semibold border" style="${statusStyle(rep.is_foldable ? 'pass' : 'fail')}">${rep.is_foldable ? 'Foldable' : 'Unfoldable'}</span></span>
          </div>
          ${rep.warnings.map((w) => `<div class="p-2 rounded-lg border border-[var(--border)] bg-[var(--background)] text-xs text-[var(--muted-foreground)] shrink-0">${escapeHtml(w)}</div>`).join('')}
          <div id="fs-list" class="space-y-2 flex-1 min-h-0 overflow-y-auto pr-1">${stepsHtml}</div>
        </div>

        <div class="origami-col-map bg-[var(--card)] border border-[var(--border)] rounded-xl p-3.5 flex flex-col gap-3 min-h-0 lg:h-full">
          <div class="flex items-center justify-between gap-2 shrink-0">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Master Crease Map</h3>
            <span class="text-xs font-mono text-[var(--muted-foreground)] text-right">${escapeHtml(rep.sheet_label)}</span>
          </div>
          <div class="bg-[var(--background)] border border-[var(--border)] rounded-lg p-3 flex-1 min-h-0 grid place-items-center">
            <svg viewBox="0 0 ${svgW} ${svgH}" class="w-full max-w-[235px] max-h-full h-auto">
              <rect x="${pad}" y="${pad}" width="${dw}" height="${dh}" rx="2" fill="${pal.paperFront}" stroke="${pal.paperStroke}" stroke-width="1.5"/>
              <text x="${svgW / 2}" y="${pad - 7}" text-anchor="middle" fill="${pal.muted}" font-size="12" font-family="monospace">NOSE</text>
              <text x="${svgW / 2}" y="${svgH - 5}" text-anchor="middle" fill="${pal.muted}" font-size="12" font-family="monospace">TAIL</text>
              ${creaseLines}
            </svg>
          </div>
          <div class="grid grid-cols-2 gap-1.5 text-xs text-[var(--muted-foreground)] shrink-0">
            <span><strong style="color:${pal.primary}">---</strong> Valley / Ref</span>
            <span><strong style="color:${pal.fail}">-·-</strong> Mountain</span>
            <span><strong style="color:${pal.warn}">···</strong> Reverse</span>
            ${hasScissors ? `<span><strong style="color:${pal.fail}">--</strong> Scissors Cut</span>` : ''}
          </div>
          <div class="pt-2 border-t border-[var(--border)] text-xs font-mono text-[var(--muted-foreground)] shrink-0 space-y-0.5">
            <div>${escapeHtml(budgetNote)}</div>
            ${dimsNote ? `<div>${escapeHtml(dimsNote)}</div>` : ''}
          </div>
        </div>

        <div class="origami-col-viewer bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 flex flex-col gap-3 min-h-0 lg:h-full">
          <div class="flex flex-wrap items-start justify-between gap-2 shrink-0">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-2 py-0.5 rounded-full text-xs font-mono font-semibold border border-[var(--border)]">Step ${activeFoldStep} / ${rep.steps.length}</span>
                <h2 class="text-sm font-semibold">${escapeHtml(curStep.title)}</h2>
                <span class="text-xs font-mono font-semibold" style="color:${curStyle.c}">${escapeHtml(curStyle.l)}</span>
              </div>
              <p class="text-xs text-[var(--foreground)] mt-1 leading-relaxed">${escapeHtml(curStep.instruction)} <span class="font-mono text-[var(--muted-foreground)]">(${escapeHtml(curStep.landmark)})</span></p>
              ${stepCueHtml ? `<div class="flex flex-wrap items-center gap-3 mt-1.5 text-[11px] font-mono text-[var(--muted-foreground)]">${stepCueHtml}</div>` : ''}
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" id="fs-prev" ${activeFoldStep <= 1 ? 'disabled' : ''} class="px-2.5 py-1 rounded border border-[var(--border)] text-xs font-medium disabled:opacity-40 cursor-pointer">← Prev</button>
              <button type="button" id="fs-next" ${activeFoldStep >= rep.steps.length ? 'disabled' : ''} class="px-2.5 py-1 rounded border border-[var(--border)] text-xs font-medium disabled:opacity-40 cursor-pointer">Next →</button>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-stretch gap-3 flex-1 min-h-0">
            <div class="bg-[var(--background)] border border-[var(--border)] rounded-lg p-3 flex flex-col items-center justify-center gap-1.5 h-full">
              <span class="text-xs font-mono font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Before</span>
              ${beforeSvg}
            </div>
            <div class="grid place-items-center font-mono text-xl text-[var(--muted-foreground)] select-none" aria-hidden="true"><span class="origami-flow-down">↓</span><span class="origami-flow-right">→</span></div>
            <div class="bg-[var(--background)] border border-[var(--border)] rounded-lg p-3 flex flex-col items-center justify-center gap-1.5 h-full">
              <span class="text-xs font-mono font-semibold uppercase tracking-wider" style="color:${pal.pass}">${isFinalStep ? 'After (Final Match)' : 'After'}</span>
              ${afterSvg}
            </div>
          </div>

          <div class="flex items-center gap-3 pt-1 shrink-0">
            <span class="text-xs font-mono text-[var(--muted-foreground)]">Step</span>
            <input id="fs-range" type="range" min="1" max="${rep.steps.length}" value="${activeFoldStep}" class="flex-1 min-w-[120px]" />
            <span class="text-xs font-mono text-[var(--muted-foreground)]">${activeFoldStep} / ${rep.steps.length}</span>
          </div>
        </div>
      </div>
    </div>`;

  const fsList = box.querySelector('#fs-list');
  if (fsList) fsList.scrollTop = prevListScroll;
  box.querySelector(`.fs-btn[data-fs="${activeFoldStep}"]`)?.scrollIntoView({ block: 'nearest' });

  const af = box.querySelector('#origami-autofix-btn');
  if (af) af.addEventListener('click', runAutoFixOrigami);
  box.querySelector('#fs-range').addEventListener('input', (e) => { activeFoldStep = Number(e.target.value); renderOrigamiView(); });
  box.querySelector('#fs-prev').addEventListener('click', () => stepOrigami(-1));
  box.querySelector('#fs-next').addEventListener('click', () => stepOrigami(1));
  box.querySelectorAll('.fs-btn').forEach((b) => b.addEventListener('click', () => { activeFoldStep = Number(b.dataset.fs); renderOrigamiView(); }));
}

function stepOrigami(delta) {
  if (!latest) return;
  const rep = latest.ir.origamiReport;
  if (!rep.is_origami_mode || rep.steps.length === 0) return;
  const next = clamp(activeFoldStep + delta, 1, rep.steps.length);
  if (next === activeFoldStep) return;
  activeFoldStep = next;
  renderOrigamiView();
}

// Background Tier-1 physics Web Worker (3D VLM + 2D Viscous BL + RK4 6-DOF)
let solverWorker = null;
let latestWorkerJobId = 0;
let workerDebounceId = 0;

function ensureSolverWorker() {
  if (solverWorker || typeof Worker === 'undefined') return solverWorker;
  solverWorker = new Worker('./src/solver.worker.js?v=20261229-09', { type: 'module' });
  solverWorker.onmessage = ({ data }) => {
    if (!data || data.jobId !== latestWorkerJobId) return;
    if (!data.ok) {
      console.error('Tier-1 physics worker failed:', data.error);
      return;
    }
    applyEvaluation(data.result);
  };
  solverWorker.onerror = (err) => {
    console.error('Tier-1 physics worker error:', err.message || err);
  };
  return solverWorker;
}

function scheduleTier1Refine() {
  if (workerDebounceId) clearTimeout(workerDebounceId);
  const jobId = ++latestWorkerJobId;
  const worker = ensureSolverWorker();
  if (!worker) return;
  const payload = { jobId, spec: structuredClone(spec), wtSpeed, wtAlphaDeg };
  workerDebounceId = setTimeout(() => {
    workerDebounceId = 0;
    if (jobId !== latestWorkerJobId) return;
    worker.postMessage(payload);
  }, 55);
}

/** Update the single header error-bounds pill and dialog for the currently active view. */
function renderBoundsUI() {
  if (!latest) return;
  const viewKey = currentView === 'matrix' ? 'matrix' : 'studio';
  const eb = latest.boundsByView ? latest.boundsByView[viewKey] : latest.bounds;
  const bBtn = byId('bounds-btn');
  const ebStatus = eb.tier === 'high' ? 'pass' : eb.tier === 'moderate' ? 'warn' : 'fail';
  bBtn.setAttribute('style', statusStyle(ebStatus));
  bBtn.textContent = eb.label;
  bBtn.title = `${eb.scopeTitle} · ${eb.solverLabel}`;

  byId('bounds-scope').textContent = eb.scopeTitle || 'Simulation Error Bounds';
  const timeSuffix = latest.elapsedMs !== undefined && eb.fidelity === 'tier1' ? ` (${latest.elapsedMs} ms)` : '';
  byId('bounds-solver').textContent = `${eb.solverLabel}${timeSuffix}`;
  byId('err-lift').textContent = `±${Math.round(eb.liftE)}%`;
  byId('err-drag').textContent = `±${Math.round(eb.dragE)}%`;
  byId('err-third-label').textContent = viewKey === 'matrix' ? 'Range' : 'Overall';
  byId('err-range').textContent = `±${Math.round(eb.rangeE)}%`;
  byId('err-drivers').innerHTML = eb.drivers.map((x) => `<li>${escapeHtml(x)}</li>`).join('');
}

function applyEvaluation(result) {
  latest = result;
  cachedPlaneGL = buildVolumetricAircraftBuffers(latest.ir, simTime);
  cachedFlightPlaneGL = buildVolumetricAircraftBuffers(latest.ir, 0);

  const ir = latest.ir;
  const d = ir.derivs;
  const t = ir.tunnel;
  const rep = ir.origamiReport;

  byId('mass-readout').textContent = `${(ir.mass.massKg * 1000).toFixed(1)} g`;
  byId('mat-trait').textContent = ir.mat.trait;
  byId('reset-preset-btn').disabled = isAtPresetDefault();

  renderBoundsUI();

  for (const ch of latest.chambers) {
    byId(`ct-${ch.id}`).textContent = ch.title;
    byId(`cs-${ch.id}`).textContent = ch.sub;
    const st = byId(`cst-${ch.id}`);
    st.textContent = ch.status === 'pass' ? 'Pass' : ch.status === 'warn' ? 'Warn' : 'Fail';
    st.setAttribute('style', statusStyle(ch.status));
    byId(`cm1-${ch.id}`).textContent = ch.m1;
    byId(`cm2-${ch.id}`).textContent = ch.m2;
  }

  byId('overall-score').textContent = String(Math.round(latest.overall));
  byId('hero-range').textContent = `${latest.calmRange.toFixed(1)} m`;
  byId('hero-ld').textContent = `L/D ${latest.glideRatio.toFixed(1)}`;

  const fbwChip = byId('fbw-chip');
  if (latest.eigen.fbwUnstable) {
    fbwChip.textContent = 'FBW Unstable';
    fbwChip.setAttribute('style', statusStyle('fail'));
  } else if (latest.overall >= 68) {
    fbwChip.textContent = 'Stable';
    fbwChip.setAttribute('style', statusStyle('pass'));
  } else {
    fbwChip.textContent = 'Needs Trim';
    fbwChip.setAttribute('style', statusStyle('warn'));
  }

  const sBadge = byId('struct-badge');
  const sMap = {
    intact:  ['pass', 'Intact'],
    bending: ['warn', 'Bending'],
    buckled: ['fail', 'Buckled'],
    cracked: ['fail', 'Cracked'],
  }[t.failureMode];
  sBadge.textContent = sMap[1];
  sBadge.setAttribute('style', statusStyle(sMap[0]));
  byId('stress-readout').textContent = `${t.stressMPa.toFixed(1)} / ${t.limitMPa.toFixed(1)} MPa`;
  const sBar = byId('stress-bar');
  sBar.style.width = `${clamp(t.stressRatio * 100, 3, 100)}%`;
  sBar.style.background = t.stressRatio >= 1 ? 'var(--error)' : t.stressRatio > 0.65 ? 'var(--warning)' : 'var(--success)';
  byId('f-lift').textContent = `${t.liftN.toFixed(3)}N`;
  byId('f-drag').textContent = `${t.dragN.toFixed(3)}N`;
  byId('t-flex').textContent = `${Math.abs(t.tipFlexMm).toFixed(1)} mm`;

  byId('t-sm').textContent = `${d.staticMarginPct >= 0 ? '+' : ''}${d.staticMarginPct.toFixed(1)}%`;
  byId('t-cnb').textContent = `${d.cnBeta >= 0 ? '+' : ''}${d.cnBeta.toFixed(3)}`;
  byId('t-clb').textContent = `${d.clBeta >= 0 ? '+' : ''}${d.clBeta.toFixed(3)}`;
  byId('t-tol').textContent = `${Math.round(latest.tolPct)}%`;

  const eig = latest.eigen;
  byId('eigen-chips').innerHTML = [
    [eig.pitchS ? 'pass' : 'fail', 'Pitch'],
    [eig.yawS ? 'pass' : 'fail', 'Yaw'],
    [eig.rollS ? 'pass' : 'warn', 'Roll'],
    [rep.is_foldable ? 'pass' : 'fail', rep.is_foldable ? `${rep.fold_count} folds` : 'Unfoldable'],
  ].map(([s, txt]) => `<span class="px-2 py-0.5 rounded-full text-xs font-mono border" style="${statusStyle(s)}">${escapeHtml(txt)}</span>`).join('');

  const fBox = byId('foldability-box');
  if (rep.issues.length > 0) {
    fBox.classList.remove('hidden');
    fBox.innerHTML = `
      <div class="p-2.5 rounded-lg bg-[var(--background)] border space-y-1.5" style="border-color:var(--error)">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold" style="color:var(--error)">Not Foldable</span>
          <span class="text-xs font-mono text-[var(--muted-foreground)]">${rep.issues.length} issue${rep.issues.length > 1 ? 's' : ''}</span>
        </div>
        ${rep.issues.map((it) => `<div class="text-xs leading-snug"><strong class="text-[var(--foreground)]">${escapeHtml(it.title)}:</strong> <span class="text-[var(--muted-foreground)]">${escapeHtml(it.fix)}</span></div>`).join('')}
        <div class="flex items-center gap-1.5 pt-1">
          <button type="button" id="rail-autofix-btn" class="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-semibold cursor-pointer" style="background:var(--primary);color:var(--primary-foreground)">${TOOL_ICON_SVG}<span>Auto-Fix for Origami</span></button>
          <button type="button" id="rail-open-origami" class="px-2 py-1.5 rounded border border-[var(--border)] text-xs cursor-pointer">Details</button>
        </div>
      </div>`;
    fBox.querySelector('#rail-autofix-btn').addEventListener('click', runAutoFixOrigami);
    fBox.querySelector('#rail-open-origami').addEventListener('click', () => setView('origami'));
  } else {
    fBox.classList.add('hidden');
    fBox.innerHTML = '';
  }

  const coachBox = byId('coach-list');
  coachBox.innerHTML = latest.coach.map((c, i) => `
    <div class="p-2.5 rounded-lg bg-[var(--background)] border border-[var(--border)]">
      <div class="flex items-center gap-2 text-xs font-semibold"><span class="status-dot" style="background:${c.severity === 'pass' ? 'var(--success)' : c.severity === 'warn' ? 'var(--warning)' : 'var(--error)'}"></span><span>${escapeHtml(c.title)}</span></div>
      <p class="text-xs text-[var(--muted-foreground)] mt-0.5 leading-snug">${escapeHtml(c.body)}</p>
      ${c.fix ? `<button type="button" data-fix="${i}" class="c-fix mt-2 px-2.5 py-1 rounded text-xs font-medium bg-[var(--primary)] text-[var(--primary-foreground)] cursor-pointer">${escapeHtml(c.fix.label)}</button>` : ''}
    </div>`).join('');
  coachBox.querySelectorAll('.c-fix').forEach((btn) => btn.addEventListener('click', () => {
    const item = latest.coach[Number(btn.dataset.fix)];
    if (!item || !item.fix) return;
    pushUndo();
    applyCoachFix(spec, item.fix.id);
    renderSliders();
    recompute();
  }));

  if (currentView === 'origami') renderOrigamiView();
}

function recompute() {
  // Instant analytical preview keeps active dragging at 60 fps; background worker refines to Tier-1 ~55 ms after release
  applyEvaluation(evaluateAll(spec, wtSpeed, wtAlphaDeg));
  scheduleTier1Refine();
}

function setView(view) {
  currentView = view;
  const isOrig = view === 'origami';
  document.querySelectorAll('.view-tab').forEach((b) => {
    const active = b.dataset.view === view;
    b.classList.toggle('active-pill', active);
    b.classList.toggle('text-[var(--muted-foreground)]', !active);
  });

  byId('left-rail').classList.toggle('hidden', isOrig);
  byId('right-rail').classList.toggle('hidden', isOrig);
  byId('webgl-canvas').classList.toggle('hidden', isOrig);
  byId('studio-grid').classList.toggle('lg:grid-cols-[258px_minmax(0,1fr)_274px]', !isOrig);

  byId('view-studio').classList.toggle('hidden', view !== 'studio');
  byId('view-studio').classList.toggle('flex', view === 'studio');
  byId('view-matrix').classList.toggle('hidden', view !== 'matrix');
  byId('view-matrix').classList.toggle('grid', view === 'matrix');
  byId('view-origami').classList.toggle('hidden', !isOrig);
  renderBoundsUI();

  if (isOrig) renderOrigamiView();
}

function renderLoop(now) {
  requestAnimationFrame(renderLoop);
  const tMs = typeof now === 'number' ? now : performance.now();
  const dt = lastFrameMs ? clamp((tMs - lastFrameMs) / 1000, 0.004, 0.05) : 0.016;
  lastFrameMs = tMs;

  if (!paused) {
    simTime += dt;
    if (autoOrbit && currentView === 'studio' && !orbit.dragging && !activeHandle) {
      orbit.theta += dt * 0.25;
    }
  }
  if (!latest || currentView === 'origami') return;

  const pal = getTheme();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const gl = glEngine.gl;
  const canvas = glEngine.canvas;
  const cRect = canvas.getBoundingClientRect();

  // Software 2D painter keeps tall mobile Test Flight stacks within mobile WebGL texture caps
  const useMatrix2D = !gl || cRect.height > 1250;
  const useStudioGL = !!gl && cRect.width >= 10 && cRect.height >= 10;
  let sx = dpr, sy = dpr;

  if (gl && cRect.width >= 10 && cRect.height >= 10) {
    const maxDim = 2048;
    const scaleCap = Math.min(dpr, maxDim / Math.max(1, cRect.width, cRect.height));
    const cw = Math.max(2, Math.floor(cRect.width * scaleCap));
    const ch = Math.max(2, Math.floor(cRect.height * scaleCap));
    sx = cw / cRect.width;
    sy = ch / cRect.height;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  if (currentView === 'studio') {
    const slot = byId('studio-slot');
    const r = slot.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;

    const proj = m4Perspective(38 * DEG, r.width / Math.max(1, r.height), 0.01, 20);
    const eye = [
      orbit.radius * Math.sin(orbit.phi) * Math.cos(orbit.theta),
      orbit.radius * Math.cos(orbit.phi),
      orbit.radius * Math.sin(orbit.phi) * Math.sin(orbit.theta),
    ];
    const vp = m4Mul(proj, m4LookAt(eye, [0, 0, 0], [0, 1, 0]));
    lastVP = vp;

    const planeBuf = (!latest.ir.mat.brittle && latest.ir.tunnel.stressRatio > 0.72)
      ? buildVolumetricAircraftBuffers(latest.ir, simTime)
      : cachedPlaneGL;
    const alphaRad = clampTunnelAlphaDeg(wtAlphaDeg) * DEG;
    const planeModel = m4PitchGL(alphaRad);
    const planeMvp = m4Mul(vp, planeModel);
    const ov = buildWindTunnelOverlays(latest.ir, { wtSpeed, wtAlphaDeg, slicePct, showFlow, showForces, showSlice, simTime });
    const ident = m4Identity();
    const hudOpts = {
      vp,
      anchors: ov.anchors,
      showForces,
      showSculpt,
      handles: getSculptHandles(),
      activeHandle,
      hoveredHandle,
    };

    if (useStudioGL) {
      gl.enable(gl.SCISSOR_TEST);
      const x = Math.round((r.left - cRect.left) * sx);
      const y = Math.round((cRect.bottom - r.bottom) * sy);
      const w = Math.max(2, Math.round(r.width * sx));
      const h = Math.max(2, Math.round(r.height * sy));
      gl.viewport(x, y, w, h);
      gl.scissor(x, y, w, h);
      gl.clearColor(...pal.clearRgba);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      glEngine.drawBatch(planeBuf.tris, gl.TRIANGLES, planeMvp, planeModel, 1.0);
      glEngine.drawBatch(planeBuf.lines, gl.LINES, planeMvp, planeModel, 0.0);
      glEngine.drawBatch(ov.lines, gl.LINES, vp, ident, 0.0);
      glEngine.drawBatch(ov.tris, gl.TRIANGLES, vp, ident, 1.0);
      drawHudOverlay(byId('hud-canvas'), latest.ir, pal, hudOpts);
    } else {
      drawHudOverlay(byId('hud-canvas'), latest.ir, pal, {
        ...hudOpts,
        preDraw2D: (ctx, w, h) => {
          drawScene2D(ctx, w, h, pal.clearRgba, [
            { kind: 'tris',  data: planeBuf.tris,  mvp: planeMvp, model: planeModel, shaded: true },
            { kind: 'lines', data: planeBuf.lines, mvp: planeMvp, model: planeModel, shaded: false },
            { kind: 'lines', data: ov.lines,       mvp: vp,       model: ident,      shaded: false },
            { kind: 'tris',  data: ov.tris,        mvp: vp,       model: ident,      shaded: true },
          ]);
        },
      });
    }

    if (showSlice) {
      drawAirfoilSlicePanel(byId('slice-canvas'), byId('slice-meta'), spec, latest.ir, pal, {
        wtSpeed,
        wtAlphaDeg,
        slicePct,
        showFlow,
        showForces,
        simTime,
      });
    }
  } else if (currentView === 'matrix') {
    if (!useMatrix2D && gl) gl.enable(gl.SCISSOR_TEST);

    for (const chData of latest.chambers) {
      const slot = chamberSlots.get(chData.id);
      if (!slot || !chData.trajs.length || chData.trajs[0].length < 2) continue;
      const fbCanvas = slot.querySelector('.c2d-fb');
      if (fbCanvas) fbCanvas.classList.toggle('hidden', !useMatrix2D);

      const r = slot.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) continue;
      if (!useMatrix2D && (r.bottom < cRect.top || r.top > cRect.bottom)) continue;

      let minX = 0, maxX = 5.5, maxT = 1.3;
      for (const tr of chData.trajs) {
        for (const s of tr) {
          minX = Math.min(minX, s.x);
          maxX = Math.max(maxX, s.x);
          maxT = Math.max(maxT, s.t);
        }
      }
      minX = Math.max(-4, minX);
      maxX = clamp(maxX, minX + 5.5, 16);

      const midX = 0.5 * (minX + maxX);
      const spanX = Math.max(6.2, (maxX - minX) * 1.18);
      const co = chamberOrbits.get(chData.id);
      const dist = Math.max(6.8, spanX * 0.92) * co.distMul;
      const target = [midX, 0.85, 0];
      const eye = [
        target[0] + dist * Math.sin(co.phi) * Math.cos(co.theta),
        Math.max(0.25, target[1] + dist * Math.cos(co.phi)),
        target[2] + dist * Math.sin(co.phi) * Math.sin(co.theta),
      ];
      const vp = m4Mul(m4Perspective(40 * DEG, r.width / Math.max(1, r.height), 0.05, 90), m4LookAt(eye, target, [0, 1, 0]));
      const ident = m4Identity();
      const floorLines = buildCorridorFloor(maxX);

      const pathLines = [];
      const mainCol = chData.status === 'pass'
        ? [0.12, 0.74, 0.44, 0.92]
        : chData.status === 'warn'
        ? [0.90, 0.58, 0.12, 0.92]
        : [0.90, 0.26, 0.24, 0.92];
      chData.trajs.forEach((tr, ti) => {
        const col = ti === 0 ? mainCol : [0.55, 0.62, 0.72, 0.35];
        for (let i = 0; i < tr.length - 1; i++) {
          pushLine(pathLines, [tr[i].x, tr[i].z, tr[i].y], [tr[i + 1].x, tr[i + 1].z, tr[i + 1].y], col);
        }
      });

      const [wx, wy] = chData.wind;
      if (Math.hypot(wx, wy) > 0.2) {
        const ph = (simTime * 0.42) % 1;
        for (let i = 0; i < 6; i++) {
          const bx = ((i / 6 + (wx > 0 ? ph : wx < 0 ? -ph : 0) + 1) % 1) * maxX;
          const by = 0.8 + (i % 3) * 0.55;
          const bz = ((i % 2) * 2 - 1) * 1.1;
          pushLine(pathLines, [bx, by, bz], [bx + wx * 0.55, by, bz + wy * 0.55], [0.24, 0.64, 0.92, 0.38]);
        }
      }

      const tr0 = chData.trajs[0];
      const loopT = (simTime * 0.95) % (maxT + 0.55);
      let cur = tr0[tr0.length - 1];
      for (let i = 0; i < tr0.length - 1; i++) {
        if (tr0[i].t <= loopT && loopT <= tr0[i + 1].t) {
          const f = (loopT - tr0[i].t) / Math.max(1e-4, tr0[i + 1].t - tr0[i].t);
          cur = {
            x: tr0[i].x + (tr0[i + 1].x - tr0[i].x) * f,
            y: tr0[i].y + (tr0[i + 1].y - tr0[i].y) * f,
            z: tr0[i].z + (tr0[i + 1].z - tr0[i].z) * f,
            q: tr0[i].q,
          };
          break;
        }
      }

      const shTris = [];
      const sxp = cur.x, szp = cur.y, sr = 0.42;
      pushQuad(shTris, [sxp - sr, 0.01, szp - sr * 0.6], [sxp + sr, 0.01, szp - sr * 0.6], [sxp + sr, 0.01, szp + sr * 0.6], [sxp - sr, 0.01, szp + sr * 0.6], [0, 0, 0, 0.18]);
      const model = m4FromFrdPose([cur.x, cur.z, cur.y], cur.q, 4.2);
      const mvp = m4Mul(vp, model);

      if (!useMatrix2D && gl) {
        const x = Math.round((r.left - cRect.left) * sx);
        const y = Math.round((cRect.bottom - r.bottom) * sy);
        const w = Math.max(2, Math.round(r.width * sx));
        const h = Math.max(2, Math.round(r.height * sy));
        gl.viewport(x, y, w, h);
        gl.scissor(x, y, w, h);
        gl.clearColor(...pal.clearRgba);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        glEngine.drawBatch(floorLines, gl.LINES, vp, ident, 0.0);
        glEngine.drawBatch(pathLines, gl.LINES, vp, ident, 0.0);
        glEngine.drawBatch(shTris, gl.TRIANGLES, vp, ident, 0.0);
        glEngine.drawBatch(cachedFlightPlaneGL.tris, gl.TRIANGLES, mvp, model, 1.0);
        glEngine.drawBatch(cachedFlightPlaneGL.lines, gl.LINES, mvp, model, 0.0);
      } else if (fbCanvas) {
        const cw2 = Math.max(2, Math.floor(r.width * dpr));
        const ch2 = Math.max(2, Math.floor(r.height * dpr));
        if (fbCanvas.width !== cw2 || fbCanvas.height !== ch2) {
          fbCanvas.width = cw2;
          fbCanvas.height = ch2;
        }
        const ctx2 = fbCanvas.getContext('2d');
        ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawScene2D(ctx2, r.width, r.height, pal.clearRgba, [
          { kind: 'lines', data: floorLines, mvp: vp, model: ident, shaded: false },
          { kind: 'lines', data: pathLines,  mvp: vp, model: ident, shaded: false },
          { kind: 'tris',  data: shTris,     mvp: vp, model: ident, shaded: false },
          { kind: 'tris',  data: cachedFlightPlaneGL.tris,  mvp, model, shaded: true },
          { kind: 'lines', data: cachedFlightPlaneGL.lines, mvp, model, shaded: false },
        ]);
      }
    }
  }
}

function isAtPresetDefault() {
  const p = getPreset(activePresetId);
  if (spec.mode !== p.mode || spec.paper.material !== p.mat) return false;
  if (p.mode === 'origami') {
    return Object.keys(p.origami).every((k) => spec.origami[k] === p.origami[k]);
  }
  return Boolean(p.sandbox && spec.sandbox) && Object.keys(p.sandbox).every((k) => spec.sandbox[k] === p.sandbox[k]);
}

function resetActivePreset() {
  const p = getPreset(activePresetId);
  if (isAtPresetDefault()) return;
  pushUndo();
  spec.mode = p.mode;
  spec.paper.material = p.mat;
  spec.origami = { ...p.origami };
  spec.sandbox = p.sandbox ? { ...p.sandbox } : null;
  activeFoldStep = 1;
  renderSliders();
  recompute();
}

function init() {
  populateStaticSelects();
  buildChamberCards();
  renderPresetDropdown();
  renderSliders();
  recompute();

  byId('preset-select').addEventListener('change', (e) => {
    const p = getPreset(e.target.value);
    pushUndo();
    activePresetId = p.id;
    spec.mode = p.mode;
    spec.paper.material = p.mat;
    spec.origami = { ...p.origami };
    spec.sandbox = p.sandbox ? { ...p.sandbox } : null;
    activeFoldStep = 1;
    renderPresetDropdown();
    renderSliders();
    recompute();
  });

  document.querySelectorAll('.view-tab').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  byId('material-select').addEventListener('change', (e) => { pushUndo(); spec.paper.material = e.target.value; recompute(); });
  byId('sheet-select').addEventListener('change', (e) => { pushUndo(); spec.paper.sheet = e.target.value; recompute(); });
  byId('landmark-chk').addEventListener('change', (e) => { spec.origami.landmark_snap = e.target.checked; recompute(); });
  byId('reset-preset-btn').addEventListener('click', resetActivePreset);
  byId('undo-btn').addEventListener('click', () => {
    const prev = undoStack.pop();
    if (!prev) return;
    spec = prev;
    byId('undo-btn').disabled = undoStack.length === 0;
    renderSliders();
    recompute();
  });
  byId('pause-btn').addEventListener('click', (e) => {
    paused = !paused;
    e.target.textContent = paused ? 'Resume' : 'Pause';
  });

  const boundsDlg = byId('bounds-dialog');
  byId('bounds-btn').addEventListener('click', () => boundsDlg.showModal());

  const guideDlg = byId('guide-dialog');
  let guideRendered = false;
  byId('guide-btn').addEventListener('click', () => {
    if (!guideRendered) {
      guideDlg.innerHTML = renderSimulationGuide();
      guideRendered = true;
    }
    guideDlg.showModal();
    guideDlg.scrollTop = 0;
  });

  // Light-dismiss fallback for browsers without native <dialog closedby="any"> support (e.g. Safari)
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e, dialog); });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
        pressedOutside = false;
      });
    }
  }

  const resetCam = () => {
    orbit.theta = DEFAULT_STUDIO_ORBIT.theta;
    orbit.phi = DEFAULT_STUDIO_ORBIT.phi;
    orbit.radius = DEFAULT_STUDIO_ORBIT.radius;
  };
  byId('reset-cam-btn').addEventListener('click', resetCam);

  byId('chk-slice').addEventListener('change', (e) => {
    showSlice = e.target.checked;
    byId('slice-panel').classList.toggle('hidden', !showSlice);
  });
  byId('chk-sculpt').addEventListener('change', (e) => {
    showSculpt = e.target.checked;
    byId('sculpt-hint').textContent = showSculpt
      ? 'Drag handles to sculpt · Empty space to orbit'
      : 'Drag orbit · Scroll zoom';
  });
  byId('chk-forces').addEventListener('change', (e) => { showForces = e.target.checked; });
  byId('chk-flow').addEventListener('change', (e) => { showFlow = e.target.checked; });
  byId('chk-orbit').addEventListener('change', (e) => { autoOrbit = e.target.checked; });

  const formatAlphaDeg = (deg) => `${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`;
  const syncSlider = (el, b, val) => {
    el.min = String(b.min);
    el.max = String(b.max);
    el.step = String(b.step);
    el.value = String(val);
  };
  const wtSpeedEl = byId('wt-speed');
  const wtAlphaEl = byId('wt-alpha');
  const wtSliceEl = byId('wt-slice');
  syncSlider(wtSpeedEl, TUNNEL_BOUNDS.speedMs, wtSpeed);
  syncSlider(wtAlphaEl, TUNNEL_BOUNDS.alphaDeg, wtAlphaDeg);
  syncSlider(wtSliceEl, TUNNEL_BOUNDS.slicePct, slicePct);
  byId('wt-speed-val').textContent = `${wtSpeed.toFixed(1)} m/s`;
  byId('wt-alpha-val').textContent = formatAlphaDeg(wtAlphaDeg);
  byId('wt-slice-val').textContent = `${slicePct}%`;

  wtSpeedEl.addEventListener('input', (e) => {
    wtSpeed = Number(e.target.value);
    byId('wt-speed-val').textContent = `${wtSpeed.toFixed(1)} m/s`;
    recompute();
  });
  wtAlphaEl.addEventListener('input', (e) => {
    wtAlphaDeg = clampTunnelAlphaDeg(Number(e.target.value));
    byId('wt-alpha-val').textContent = formatAlphaDeg(wtAlphaDeg);
    recompute();
  });
  wtSliceEl.addEventListener('input', (e) => {
    slicePct = Number(e.target.value);
    byId('wt-slice-val').textContent = `${slicePct}%`;
  });

  // 3D Wind Tunnel sculpt handle hit-testing, dragging, and camera orbiting
  const hud = byId('hud-canvas');
  const findHitHandle = (mx, my, w, h) => {
    if (!showSculpt) return null;
    let best = null;
    let bestD = 22;
    const ctx = hud.getContext('2d');
    ctx.font = '600 11.5px sans-serif';
    for (const hdl of getSculptHandles()) {
      const p = projectWorld(hdl.pos, lastVP, w, h);
      if (!p) continue;
      const d = Math.hypot(p.x - mx, p.y - my);
      if (d < bestD) { best = hdl; bestD = d; continue; }
      const tw = ctx.measureText(hdl.label).width + 10;
      const lx = p.x + 11 + tw > w ? p.x - tw - 11 : p.x + 11;
      if (mx >= lx - 2 && mx <= lx + tw + 2 && my >= p.y - 11 && my <= p.y + 11) {
        best = hdl;
        bestD = 0;
      }
    }
    return best;
  };

  hud.addEventListener('pointerdown', (e) => {
    const r = hud.getBoundingClientRect();
    const hit = findHitHandle(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
    if (hit) {
      pushUndo();
      activeHandle = hit;
      hoveredHandle = hit;
      orbit.lx = e.clientX;
      orbit.ly = e.clientY;
      hud.setPointerCapture(e.pointerId);
      hud.style.cursor = 'move';
      return;
    }
    orbit.dragging = true;
    orbit.lx = e.clientX;
    orbit.ly = e.clientY;
    hud.setPointerCapture(e.pointerId);
    hud.style.cursor = 'grabbing';
  });

  hud.addEventListener('pointermove', (e) => {
    const r = hud.getBoundingClientRect();
    const dx = e.clientX - orbit.lx;
    const dy = e.clientY - orbit.ly;
    if (activeHandle) {
      orbit.lx = e.clientX;
      orbit.ly = e.clientY;
      applyScreenAxisDrag(activeHandle, dx, dy, r.width, r.height);
      renderSliders();
      recompute();
      const refreshed = getSculptHandles().find((h) => h.id === activeHandle.id);
      if (refreshed) activeHandle = refreshed;
      hoveredHandle = activeHandle;
      return;
    }
    if (orbit.dragging) {
      orbit.lx = e.clientX;
      orbit.ly = e.clientY;
      orbit.theta += dx * 0.008;
      orbit.phi = clamp(orbit.phi - dy * 0.008, 0.18, Math.PI - 0.18);
      return;
    }
    hoveredHandle = findHitHandle(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
    hud.style.cursor = hoveredHandle ? 'move' : 'grab';
  });

  hud.addEventListener('pointerup', () => {
    activeHandle = null;
    orbit.dragging = false;
    hud.style.cursor = hoveredHandle ? 'move' : 'grab';
  });
  hud.addEventListener('pointerleave', () => {
    if (!activeHandle) hoveredHandle = null;
  });
  hud.addEventListener('dblclick', (e) => {
    const r = hud.getBoundingClientRect();
    if (!findHitHandle(e.clientX - r.left, e.clientY - r.top, r.width, r.height)) resetCam();
  });
  hud.addEventListener('wheel', (e) => {
    e.preventDefault();
    orbit.radius = clamp(orbit.radius + e.deltaY * 0.0005, 0.24, 0.95);
  }, { passive: false });

  const themeBtn = byId('theme-btn');
  const syncThemeBtn = () => { themeBtn.textContent = getTheme().isLight ? 'Dark' : 'Light'; };
  syncThemeBtn();
  themeBtn.addEventListener('click', () => {
    const nextDark = getTheme().isLight;
    document.documentElement.classList.toggle('dark', nextDark);
    document.documentElement.classList.toggle('light', !nextDark);
    syncThemeBtn();
    window.dispatchEvent(new Event('themechange'));
  });

  window.addEventListener('themechange', () => {
    if (currentView === 'origami') renderOrigamiView();
  });

  // Keyboard arrow navigation for Origami steps (ignored when modals or form inputs are active)
  window.addEventListener('keydown', (e) => {
    if (currentView !== 'origami') return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (boundsDlg.open || guideDlg.open) return;
    const target = e.target;
    if (target instanceof Element && target.matches('input, select, textarea')) return;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      stepOrigami(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      stepOrigami(-1);
    }
  });

  renderLoop();
}

init();
