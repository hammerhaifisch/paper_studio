/**
 * Origami foldability verifier, minimal-perturbation auto-fix solver, and
 * simulated step diagram adapter (Master Crease Map + exact Before/After states).
 */

import { clamp } from './math.js?v=20261229-01';
import { getMaterial, getSheet, ORIGAMI_LIMITS, PARAM_BOUNDS } from './config.js?v=20261229-01';
import { renderSimulatedStepSvg, simulateOrigamiBlueprint } from './origami_sim.js?v=20261229-01';

const LANDMARKS = Object.freeze([
  [0.25, '1/4 sheet'],
  [0.333, '1/3 sheet'],
  [0.40, '2/5 fold'],
  [0.50, '1/2 midline'],
  [0.667, '2/3 fold'],
  [0.75, '3/4 fold'],
]);

/** Snap a normalized crease fraction to the nearest ruler-free origami landmark. */
export function snapLandmark(val) {
  return LANDMARKS.reduce(
    (best, cur) => (Math.abs(val - cur[0]) < Math.abs(val - best[0]) ? cur : best),
    LANDMARKS[0],
  );
}

/**
 * Exact half-sheet width consumed by a single-sheet aircraft:
 * - SR-71 mid-wing Z-pleat consumes 2 * winglet_height_mm per side (zero scissors).
 * - F-117 / F-22 inboard V-tails are cut/folded from inside the wing deck (0 extra tip width).
 * - All other families fold wingtip winglets from the outer wing edge (+winglet_height_mm).
 */
function wingletWidthCostMm(p) {
  if (p.family === 'sr71') return 2 * p.winglet_height_mm;
  if (p.family === 'f117' || p.family === 'f22') return 0;
  return p.winglet_height_mm;
}

function requiredHalfWidthMm(p, halfSpanMm) {
  return p.keel_depth_mm + halfSpanMm + wingletWidthCostMm(p);
}

/**
 * Verify geometric and physical foldability of an aircraft from a single sheet
 * and run the exact polygon-layer simulator to produce ordered steps and crease map.
 */
export function buildOrigamiReport(spec, mat, sheet, effNose, noseLandmark, halfSpanMm, geomCtx = null) {
  const issues = [];
  const warnings = [];
  const sw = sheet.widthMm;
  const sl = sheet.lengthMm;
  const sheetLabel = `${sheet.id.toUpperCase()} (${Math.round(sw)}×${Math.round(sl)} mm) · ${mat.name}`;

  if (spec.mode !== 'origami') {
    issues.push({
      id: 'sandbox_mode',
      title: 'Multi-part airframe uses non-single-sheet geometry',
      math: 'Detached fuselage boom, T-tail, and nose ballast cannot be folded from 1 uncut sheet.',
      fix: 'Convert to the closest single-sheet Origami design preserving span, sweep, camber, and trim.',
    });
    if (!mat.foldable) {
      issues.push({
        id: 'brittle_mat',
        title: `${mat.name} fractures on 180° origami folds`,
        math: `Min bend radius R = E·t/(2σ) exceeds sharp crease radius for ${mat.thickMm} mm brittle sheet.`,
        fix: 'Switch material to crisp foldable 120 gsm Bristol paper.',
      });
    }
    return {
      is_origami_mode: false,
      is_foldable: false,
      difficulty: 'Unfoldable',
      fold_count: 0,
      min_margin_mm: 0,
      avail_half_w_mm: sw * 0.5,
      req_half_w_mm: halfSpanMm,
      sheet_label: sheetLabel,
      sheet_width_mm: sw,
      sheet_length_mm: sl,
      is_landscape: false,
      tools_required: [],
      discarded_area_pct: 0,
      final_dims_mm: { spanMm: halfSpanMm * 2, lengthMm: 0 },
      warnings,
      issues,
      steps: [],
      creases: [],
    };
  }

  const p = spec.origami;
  const isLandscape = p.family === 'b2';
  const availHalfW = (isLandscape ? sl : sw) * 0.5;
  const tipFoldWidth = wingletWidthCostMm(p);
  const requiredHalfW = requiredHalfWidthMm(p, halfSpanMm);

  // Law 1: Sheet-Width Conservation (keel + flat half-span + winglet/pleat <= half sheet width)
  if (requiredHalfW > availHalfW + ORIGAMI_LIMITS.widthToleranceMm) {
    const over = (requiredHalfW - availHalfW).toFixed(1);
    const tipNote = p.family === 'sr71'
      ? `2×Z-Pleat (${tipFoldWidth.toFixed(0)} mm)`
      : `Fin/Winglet (${tipFoldWidth.toFixed(0)} mm)`;
    issues.push({
      id: 'width_overflow',
      title: 'Sheet-width conservation violated',
      math: `Keel (${p.keel_depth_mm.toFixed(0)} mm) + Half-Span (${halfSpanMm.toFixed(0)} mm) + ${tipNote} = ${requiredHalfW.toFixed(0)} mm > ${availHalfW.toFixed(0)} mm available (+${over} mm over).`,
      fix: `Trim span, keel, or winglet height by ${over} mm total to fit inside one ${sheet.id.toUpperCase()} sheet.`,
    });
  }

  // Law 2: Material Crease Survivability
  if (!mat.foldable) {
    issues.push({
      id: 'brittle_mat',
      title: `${mat.name} cannot survive 180° origami creases`,
      math: `Brittle material (σ_max = ${mat.limitMPa} MPa, t = ${mat.thickMm} mm) snaps along sharp fold lines.`,
      fix: 'Switch to 120 gsm Bristol (ductile, crisp creases) or 80 gsm Office Paper.',
    });
  } else if (mat.brittle) {
    warnings.push(`${mat.name} is stiff — pre-score creases with a bone folder to prevent fiber tearing.`);
  }

  // Law 3: Multi-Layer Stack Thickness Limit (Gallivan bound)
  const totalNoseLayers = 2 * (1 + p.nose_lock_layers);
  const stackMm = totalNoseLayers * mat.thickMm;
  if (stackMm > ORIGAMI_LIMITS.maxStackMm) {
    issues.push({
      id: 'stack_thick',
      title: 'Multi-layer nose stack too thick to crease flat',
      math: `${totalNoseLayers}× layers × ${mat.thickMm} mm = ${stackMm.toFixed(2)} mm exceeds ${ORIGAMI_LIMITS.maxStackMm} mm clean-fold limit.`,
      fix: 'Reduce Nose Lock Layers by 1–2× or switch to thinner 80–120 gsm paper.',
    });
  }

  // Law 4: Developable Zero-Gaussian-Curvature Paper Camber Limit (Gauss Theorema Egregium)
  if (Math.abs(p.camber_pct) > ORIGAMI_LIMITS.maxCamberPct) {
    issues.push({
      id: 'gauss_camber',
      title: 'Wing camber exceeds developable paper limit',
      math: `|Camber| = ${Math.abs(p.camber_pct).toFixed(1)}% > ${ORIGAMI_LIMITS.maxCamberPct}% (flat paper has K = 0 Gaussian curvature and buckles above ~${ORIGAMI_LIMITS.maxCamberPct}%).`,
      fix: `Reduce Wing Camber to ≤ ${ORIGAMI_LIMITS.autoFixCamberPct.toFixed(1)}% for smooth, tear-free wing curvature.`,
    });
  }

  // Law 5: Nose Fold Depth vs. Trailing Sawtooth Overlap
  if (effNose + 0.26 * p.trailing_sawtooth > ORIGAMI_LIMITS.maxNoseSawSum) {
    issues.push({
      id: 'sawtooth_overlap',
      title: 'Trailing sawtooth collides with folded nose stack',
      math: `Nose fold (${Math.round(effNose * 100)}%) + sawtooth notch (${Math.round(26 * p.trailing_sawtooth)}%) leaves insufficient aft hinge paper.`,
      fix: 'Shorten Nose Fold Depth or reduce Stealth Sawtooth depth.',
    });
  }

  // Law 6: Minimum Practical Hand-Fold Margin
  if (
    (p.keel_depth_mm > 0.5 && p.keel_depth_mm < ORIGAMI_LIMITS.minFoldMm) ||
    (p.winglet_height_mm > 0.5 && p.winglet_height_mm < ORIGAMI_LIMITS.minFoldMm)
  ) {
    issues.push({
      id: 'micro_fold',
      title: `Sub-${ORIGAMI_LIMITS.minFoldMm} mm micro-fold cannot be creased accurately by hand`,
      math: `Detected crease tab < ${ORIGAMI_LIMITS.minFoldMm} mm (Keel ${p.keel_depth_mm} mm, Winglet ${p.winglet_height_mm} mm).`,
      fix: 'Set narrow fold either to 0 mm (flat) or at least 5 mm.',
    });
  }

  const sim = simulateOrigamiBlueprint(spec, sheet, geomCtx);

  if (p.family === 'f117' || p.family === 'b2' || p.family === 'x29') {
    warnings.push('Unaugmented FBW jet: real flight exhibits pitch/yaw divergence while the paper planform matches the simulation.');
  }

  return {
    is_origami_mode: true,
    is_foldable: issues.length === 0,
    difficulty: issues.length > 0 ? 'Unfoldable' : sim.steps.length <= 7 ? 'Easy' : sim.steps.length <= 10 ? 'Medium' : 'Precision',
    fold_count: sim.steps.length,
    min_margin_mm: Math.max(0, availHalfW - requiredHalfW),
    avail_half_w_mm: availHalfW,
    req_half_w_mm: requiredHalfW,
    sheet_label: sheetLabel,
    sheet_width_mm: sw,
    sheet_length_mm: sl,
    is_landscape: isLandscape,
    tools_required: sim.toolsRequired,
    discarded_area_pct: sim.discardedAreaPct,
    final_dims_mm: sim.finalDimsMm,
    warnings,
    issues,
    steps: sim.steps,
    creases: sim.creases,
  };
}

/**
 * Deterministic minimal-perturbation constraint solver: modifies only the
 * parameters that violate origami foldability laws to yield a foldable single-sheet design.
 */
export function autoFixOrigami(spec) {
  const sheet = getSheet(spec.paper.sheet);
  const ob = PARAM_BOUNDS.origami;

  // 1. Project multi-part airframe into the closest single-sheet Origami design
  if (spec.mode !== 'origami') {
    const sb = spec.sandbox;
    spec.mode = 'origami';
    spec.origami.family = 'glider';
    spec.origami.sweep_deg = clamp(Math.round(sb.sweep_deg), ob.sweep_deg[0], ob.sweep_deg[1]);
    spec.origami.dihedral_deg = clamp(sb.dihedral_deg, ob.dihedral_deg[0], ob.dihedral_deg[1]);
    spec.origami.camber_pct = clamp(sb.camber_pct, ob.camber_pct[0], ORIGAMI_LIMITS.autoFixCamberPct);
    spec.origami.elevator_deg = clamp(sb.elevator_deg, ob.elevator_deg[0], ob.elevator_deg[1]);
    spec.origami.keel_depth_mm = clamp(Math.round(sb.fin_height_mm * 0.55), 10, 24);
    spec.origami.winglet_height_mm = clamp(Math.round(sb.winglet_height_mm), 0, 14);
    spec.origami.nose_lock_layers = sb.ballast_grams > 2.5 ? 3 : 2;
    spec.origami.nose_fold_ratio = 0.36;
    spec.origami.trailing_sawtooth = 0;
    spec.origami.wing_span_ratio = clamp((sb.wingspan_mm / sheet.widthMm) * 0.85, 0.45, 0.72);
  }

  const p = spec.origami;

  // 2. Replace non-foldable brittle materials with foldable 120 gsm Bristol paper
  if (!getMaterial(spec.paper.material).foldable) {
    spec.paper.material = 'heavy120';
  }
  const mat = getMaterial(spec.paper.material);

  // 3. Enforce stack thickness limit
  while (p.nose_lock_layers > 0 && 2 * (1 + p.nose_lock_layers) * mat.thickMm > ORIGAMI_LIMITS.maxStackMm) {
    p.nose_lock_layers--;
  }

  // 4. Enforce developable paper camber limit
  if (Math.abs(p.camber_pct) > ORIGAMI_LIMITS.autoFixCamberPct) {
    p.camber_pct = Math.sign(p.camber_pct) * ORIGAMI_LIMITS.autoFixCamberPct;
  }

  // 5. Eliminate sub-4 mm micro-folds
  if (p.keel_depth_mm > 0.5 && p.keel_depth_mm < ORIGAMI_LIMITS.minFoldMm) {
    p.keel_depth_mm = ORIGAMI_LIMITS.autoFixFoldMm;
  }
  if (p.winglet_height_mm > 0.5 && p.winglet_height_mm < ORIGAMI_LIMITS.minFoldMm) {
    p.winglet_height_mm = ORIGAMI_LIMITS.autoFixFoldMm;
  }

  // 6. Resolve trailing sawtooth vs. nose-stack overlap
  if (p.nose_fold_ratio + 0.26 * p.trailing_sawtooth > ORIGAMI_LIMITS.maxNoseSawSum) {
    p.nose_fold_ratio = clamp(ORIGAMI_LIMITS.autoFixNoseSawSum - 0.26 * p.trailing_sawtooth, ob.nose_fold_ratio[0], 0.65);
  }

  // 7. Project onto the exact sheet-width conservation half-space with minimal planform change
  const isLandscape = p.family === 'b2';
  const availHalfW = (isLandscape ? sheet.lengthMm : sheet.widthMm) * 0.5;
  const tipMult = p.family === 'sr71' ? 2.0 : (p.family === 'f117' || p.family === 'f22') ? 0.0 : 1.0;
  const budget = availHalfW - ORIGAMI_LIMITS.autoFixMarginMm;
  const curSpanMm = availHalfW * clamp(p.wing_span_ratio, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);
  const excess = requiredHalfWidthMm(p, curSpanMm) - budget;

  if (excess > 0) {
    const targetHalfSpan = Math.max(availHalfW * 0.36, budget - p.keel_depth_mm - p.winglet_height_mm * tipMult);
    p.wing_span_ratio = clamp(Math.floor((targetHalfSpan / availHalfW) * 100) / 100, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);

    const rem = requiredHalfWidthMm(p, availHalfW * p.wing_span_ratio) - budget;
    if (rem > 0) {
      if (tipMult > 0 && p.winglet_height_mm > ORIGAMI_LIMITS.autoFixFoldMm) {
        p.winglet_height_mm -= Math.min(p.winglet_height_mm - ORIGAMI_LIMITS.autoFixFoldMm, Math.ceil(rem / tipMult));
      }
      const rem2 = requiredHalfWidthMm(p, availHalfW * p.wing_span_ratio) - budget;
      if (rem2 > 0 && p.keel_depth_mm > ORIGAMI_LIMITS.autoFixFoldMm) {
        p.keel_depth_mm = Math.max(ORIGAMI_LIMITS.autoFixFoldMm, Math.floor(p.keel_depth_mm - rem2));
      }
    }
  }
}

/**
 * Exact top-down orthographic projection of the compiled 3D simulated aircraft,
 * used on the Multi-Part Airframe card (non-single-sheet sailplane).
 */
export function renderExactSimulatedPlanform(ir, pal, opts = {}) {
  const { W = 230, H = 260, showWinglets = true, showReflex = true, showCanards = true } = opts;
  const { paperFront: front, paperBack: back, paperStroke: stroke, primary: valley, fail: mtn, pass: ok } = pal;

  let minX = Infinity, maxX = -Infinity, maxAbsY = 0.02;
  for (const q of ir.quads) {
    if (!showWinglets && q.role === 'winglet') continue;
    if (!showCanards && q.role === 'canard') continue;
    for (const pt of [q.le_in, q.te_in, q.le_out, q.te_out]) {
      minX = Math.min(minX, pt[0]);
      maxX = Math.max(maxX, pt[0]);
      maxAbsY = Math.max(maxAbsY, Math.abs(pt[1]));
    }
  }

  const spanX = Math.max(0.05, maxX - minX);
  const spanY = Math.max(0.05, maxAbsY * 2);
  const pad = 22;
  const scale = Math.min((W - pad * 2) / spanY, (H - pad * 2) / spanX);
  const ox = W * 0.5;
  const oy = pad + ((H - pad * 2) - spanX * scale) * 0.5;
  const tx = (y) => (ox + y * scale).toFixed(1);
  const ty = (x) => (oy + (x - minX) * scale).toFixed(1);
  const polyOf = (q) => `${tx(q.le_in[1])},${ty(q.le_in[0])} ${tx(q.le_out[1])},${ty(q.le_out[0])} ${tx(q.te_out[1])},${ty(q.te_out[0])} ${tx(q.te_in[1])},${ty(q.te_in[0])}`;

  let svg = '';
  const drawOrder = ['keel', 'wing', 'tail', 'canard', 'nose_fold', 'winglet'];
  for (const role of drawOrder) {
    if (role === 'winglet' && !showWinglets) continue;
    if (role === 'canard' && !showCanards) continue;
    for (const q of ir.quads) {
      if (q.role !== role) continue;
      if (role === 'keel') {
        svg += `<polygon points="${polyOf(q)}" fill="${back}" stroke="${stroke}" stroke-width="1.1" stroke-opacity="0.7"/>`;
      } else if (role === 'wing' || role === 'tail') {
        svg += `<polygon points="${polyOf(q)}" fill="${front}" stroke="${stroke}" stroke-width="1.5" stroke-linejoin="round"/>`;
      } else if (role === 'nose_fold') {
        svg += `<polygon points="${polyOf(q)}" fill="${back}" stroke="${stroke}" stroke-width="1.25" stroke-linejoin="round"/>`;
      } else if (role === 'canard') {
        svg += `<polygon points="${polyOf(q)}" fill="${back}" stroke="${valley}" stroke-width="1.4" stroke-linejoin="round"/>`;
      } else if (role === 'winglet') {
        const dy = Math.abs(q.le_out[1] - q.le_in[1]);
        if (dy < 0.002) {
          const x0 = Number(tx(q.le_in[1])), y0 = Number(ty(q.le_in[0])), y1 = Number(ty(q.te_in[0]));
          const sideOff = q.le_in[1] === 0 ? 0 : (q.le_in[1] > 0 ? 6 : -6);
          svg += `<polygon points="${x0},${y0} ${x0 + sideOff},${y0 + 4} ${x0 + sideOff},${y1} ${x0},${y1}" fill="${back}" stroke="${valley}" stroke-width="1.6"/>`;
        } else {
          svg += `<polygon points="${polyOf(q)}" fill="${back}" stroke="${valley}" stroke-width="1.5" stroke-linejoin="round"/>`;
        }
      }
    }
  }

  if (showReflex && Math.abs(ir.geom.elevDeg) > 0.4) {
    const rCol = ir.geom.elevDeg >= 0 ? ok : mtn;
    for (const q of ir.quads) {
      if ((q.role === 'wing' || q.role === 'tail') && Math.abs(q.elevRad) > 0.004) {
        svg += `<line x1="${tx(q.te_in[1])}" y1="${ty(q.te_in[0])}" x2="${tx(q.te_out[1])}" y2="${ty(q.te_out[0])}" stroke="${rCol}" stroke-width="3.2" stroke-linecap="round"/>`;
      }
    }
  }

  svg += `<line x1="${ox}" y1="${ty(minX)}" x2="${ox}" y2="${ty(maxX)}" stroke="${stroke}" stroke-opacity="0.45" stroke-width="1.1"/>`;
  return { svg, ox, oy, scale, minX, maxX, maxAbsY, tx, ty };
}

/**
 * Render an exact simulated SVG diagram for a step's 'before' or 'after' physical paper state.
 */
export function renderOrigamiStepDiagram(stepObj, phase, pal) {
  return renderSimulatedStepSvg(stepObj, phase, pal);
}
