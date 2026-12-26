/**
 * Origami foldability verifier, minimal-perturbation auto-fix solver, and
 * parametric SVG diagram generators (Master Crease Map + Before/After steps).
 */

import { clamp } from './math.js?v=20261225-14';
import { getMaterial, getSheet, ORIGAMI_LIMITS, PARAM_BOUNDS } from './config.js?v=20261225-14';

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
 * Verify geometric and physical foldability of an aircraft from a single uncut sheet
 * and deduce the ordered Yoshizawa-Randlett folding sequence and crease coordinates.
 */
export function buildOrigamiReport(spec, mat, sheet, effNose, noseLandmark, halfSpanMm) {
  const issues = [];
  const warnings = [];
  const sw = sheet.widthMm;
  const sl = sheet.lengthMm;
  const sheetLabel = `${sheet.id.toUpperCase()} (${Math.round(sw)}×${Math.round(sl)} mm) · ${mat.name}`;

  if (spec.mode !== 'origami') {
    issues.push({
      id: 'sandbox_mode',
      title: '3D Sandbox uses non-single-sheet geometry',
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
      difficulty: 'Unfoldable (Sandbox)',
      fold_count: 0,
      min_margin_mm: 0,
      avail_half_w_mm: sw * 0.5,
      req_half_w_mm: halfSpanMm,
      sheet_label: sheetLabel,
      sheet_width_mm: sw,
      sheet_length_mm: sl,
      is_landscape: false,
      warnings,
      issues,
      steps: [],
      creases: [],
    };
  }

  const p = spec.origami;
  const isLandscape = p.family === 'b2';
  const availHalfW = (isLandscape ? sl : sw) * 0.5;
  const isInboardTail = p.family === 'f117' || p.family === 'f22' || p.family === 'sr71';
  const tipFoldWidth = isInboardTail ? p.winglet_height_mm * ORIGAMI_LIMITS.inboardTailFactor : p.winglet_height_mm;
  const requiredHalfW = p.keel_depth_mm + halfSpanMm + tipFoldWidth;

  // Law 1: Sheet-Width Conservation (keel + flat half-span + winglet <= half sheet width)
  if (requiredHalfW > availHalfW + ORIGAMI_LIMITS.widthToleranceMm) {
    const over = (requiredHalfW - availHalfW).toFixed(1);
    issues.push({
      id: 'width_overflow',
      title: 'Sheet-width conservation violated',
      math: `Keel (${p.keel_depth_mm.toFixed(0)} mm) + Half-Span (${halfSpanMm.toFixed(0)} mm) + Fin/Winglet (${tipFoldWidth.toFixed(0)} mm) = ${requiredHalfW.toFixed(0)} mm > ${availHalfW.toFixed(0)} mm available (+${over} mm over).`,
      fix: `Trim span, keel, or winglet height by ${over} mm total to fit inside one uncut ${sheet.id.toUpperCase()} sheet.`,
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
      math: `|Camber| = ${Math.abs(p.camber_pct).toFixed(1)}% > ${ORIGAMI_LIMITS.maxCamberPct}% (uncut flat paper has K = 0 Gaussian curvature and buckles above ~${ORIGAMI_LIMITS.maxCamberPct}%).`,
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

  // Deduce exact step-by-step folding plan and normalized crease coordinates
  const steps = [];
  const creases = [];
  steps.push({
    step: 1,
    kind: 'center',
    title: 'Centerline Reference',
    instruction: isLandscape
      ? 'Orient sheet landscape; fold in half edge-to-edge, crease sharply, and unfold.'
      : 'Fold sheet in half lengthwise edge-to-edge, crease sharply, and unfold.',
    fold: 'valley',
    landmark: '1/2 midline',
  });
  creases.push({ x1: 0.5, y1: 0, x2: 0.5, y2: 1, fold: 'valley', step: 1 });

  const yN = clamp(effNose, 0.18, 0.72);
  const edgeLenMm = isLandscape ? sw : sl;
  const noseTitle = p.family === 'f117'
    ? '67.5° Faceted Stealth Nose'
    : p.family === 'b2'
    ? '33° Flying-Wing Leading Edge'
    : p.family === 'sr71'
    ? 'Mach 3 Blended Chine Nose'
    : p.family === 'shuttle'
    ? 'Blunt Hypersonic Nose Fold'
    : 'Primary Nose Folds';
  steps.push({
    step: 2,
    kind: 'nose',
    title: noseTitle,
    instruction: `Fold both top corners to the centerline (${noseLandmark}, ${Math.round(yN * edgeLenMm)} mm down edge).`,
    fold: 'valley',
    landmark: noseLandmark,
  });
  creases.push(
    { x1: 0.5, y1: 0, x2: 0, y2: yN, fold: 'valley', step: 2 },
    { x1: 0.5, y1: 0, x2: 1, y2: yN, fold: 'valley', step: 2 },
  );
  let sn = 3;

  if (p.nose_lock_layers > 0) {
    const yL = clamp(yN * 0.80, 0.14, 0.56);
    steps.push({
      step: sn,
      kind: 'lock',
      title: 'Multi-Layer Nose Lock',
      instruction: `Fold nose peak down with ${p.nose_lock_layers} lock layer(s) to build a ${totalNoseLayers}× weighted nose stack.`,
      fold: 'lock',
      landmark: `${totalNoseLayers}× stack (${stackMm.toFixed(1)} mm)`,
    });
    creases.push({ x1: 0.12, y1: yL, x2: 0.88, y2: yL, fold: 'lock', step: sn });
    sn++;
  }

  if (p.sweep_deg > 50 || p.sweep_deg < 0 || ['f117', 'concorde', 'f22', 'sr71', 'typhoon', 'x29', 'shuttle'].includes(p.family)) {
    const yW = Math.min(0.92, yN + 0.24);
    const taperTitle = p.family === 'concorde'
      ? 'Ogival Double-Delta Taper'
      : p.family === 'shuttle'
      ? '81°/45° Double-Delta Wing Fold'
      : p.family === 'sr71'
      ? '60° Chine Delta & Nacelle Pleats'
      : p.family === 'x29'
      ? 'Forward-Swept Wing Pleat'
      : p.family === 'typhoon'
      ? '53° Cropped Delta Wing Fold'
      : p.family === 'f22'
      ? '42° Clipped-Tip Wing Taper'
      : 'Leading-Edge Sweep Taper';
    steps.push({
      step: sn,
      kind: 'taper',
      title: taperTitle,
      instruction: p.sweep_deg < 0
        ? `Pleat-fold the outer wing roots forward to set the ${Math.round(p.sweep_deg)}° forward sweep angle.`
        : `Fold outer leading edges inward to set the exact ${Math.round(p.sweep_deg)}° sweep angle.`,
      fold: 'valley',
      landmark: `${Math.round(p.sweep_deg)}° sweep`,
    });
    creases.push(
      { x1: 0.5, y1: 0.04, x2: 0, y2: yW, fold: 'valley', step: sn },
      { x1: 0.5, y1: 0.04, x2: 1, y2: yW, fold: 'valley', step: sn },
    );
    sn++;
  }

  if (p.trailing_sawtooth > 0.20) {
    const yS = 0.86 - 0.12 * p.trailing_sawtooth;
    steps.push({
      step: sn,
      kind: 'sawtooth',
      title: p.family === 'b2' ? 'Double-W Sawtooth Trailing Edge' : 'Stealth W-Chevron Trailing Notch',
      instruction: p.family === 'b2'
        ? 'Inside-reverse-fold the parallel ±33° double-W sawtooth trailing edge across both wings.'
        : 'Inside-reverse-fold the aft W-chevron trailing notches into the stealth planform.',
      fold: 'reverse',
      landmark: `${Math.round(p.trailing_sawtooth * 100)}% notch`,
    });
    creases.push(
      { x1: 0.18, y1: 1, x2: 0.34, y2: yS, fold: 'reverse', step: sn },
      { x1: 0.34, y1: yS, x2: 0.5, y2: 0.96, fold: 'reverse', step: sn },
      { x1: 0.5, y1: 0.96, x2: 0.66, y2: yS, fold: 'reverse', step: sn },
      { x1: 0.66, y1: yS, x2: 0.82, y2: 1, fold: 'reverse', step: sn },
    );
    sn++;
  }

  if (p.canard_ratio > 0.04) {
    steps.push({
      step: sn,
      kind: 'canard',
      title: 'Forward Canard Foreplanes',
      instruction: 'Reverse-fold small symmetric canard tabs out from the forward nose flanks.',
      fold: 'reverse',
      landmark: 'forward foreplane',
    });
    creases.push(
      { x1: 0.34, y1: 0.10, x2: 0.22, y2: 0.24, fold: 'reverse', step: sn },
      { x1: 0.66, y1: 0.10, x2: 0.78, y2: 0.24, fold: 'reverse', step: sn },
    );
    sn++;
  }

  const sheetSpanMm = isLandscape ? sl : sw;
  const kf = clamp(p.keel_depth_mm / sheetSpanMm, 0, 0.22);
  steps.push({
    step: sn,
    kind: 'wings',
    title: p.keel_depth_mm > 1 ? 'V-Keel & Main Wings' : 'Tailless Flying-Wing Spine',
    instruction: p.keel_depth_mm > 1
      ? `Mountain-fold center spine; fold wings down with ${Math.round(p.keel_depth_mm)} mm V-keel, ${Math.round(halfSpanMm * 2)} mm span & ${p.dihedral_deg}° dihedral.`
      : `Flatten center spine (0 mm keel) and open ${Math.round(halfSpanMm * 2)} mm span flying wings.`,
    fold: 'mountain',
    landmark: p.keel_depth_mm > 1 ? `${Math.round(p.keel_depth_mm)} mm keel` : '0 mm flat spine',
  });
  if (p.keel_depth_mm > 1) {
    creases.push(
      { x1: 0.5 - kf, y1: 0.08, x2: 0.5 - kf, y2: 1, fold: 'mountain', step: sn },
      { x1: 0.5 + kf, y1: 0.08, x2: 0.5 + kf, y2: 1, fold: 'mountain', step: sn },
    );
  }
  sn++;

  if (p.winglet_height_mm > 2) {
    const wf = clamp(p.winglet_height_mm / sheetSpanMm, 0.03, 0.18);
    const tailTitle = p.family === 'f117'
      ? 'Butterfly Canted V-Tail'
      : p.family === 'f22'
      ? 'Twin 27.5° Canted Tails & Stabilators'
      : p.family === 'sr71'
      ? 'Twin Inward-Canted Nacelle Rudders'
      : 'Wingtip Stabilizers';
    steps.push({
      step: sn,
      kind: 'winglets',
      title: tailTitle,
      instruction: `Fold vertical stabilizers up ${Math.round(p.winglet_height_mm)} mm at ${Math.round(p.winglet_cant_deg)}° ${p.winglet_cant_deg < 0 ? 'inward' : 'outward'} cant.`,
      fold: 'valley',
      landmark: `${Math.round(p.winglet_height_mm)} mm @ ${Math.round(p.winglet_cant_deg)}°`,
    });
    creases.push(
      { x1: wf, y1: 0.45, x2: wf, y2: 1, fold: 'valley', step: sn },
      { x1: 1 - wf, y1: 0.45, x2: 1 - wf, y2: 1, fold: 'valley', step: sn },
    );
    sn++;
  }

  if (Math.abs(p.elevator_deg) > 0.4 || Math.abs(p.camber_pct) > 0.5) {
    steps.push({
      step: sn,
      kind: 'trim',
      title: 'Camber & Trailing-Edge Reflex',
      instruction: `Curve airfoil to ${p.camber_pct.toFixed(1)}% camber and curl trailing edges ${p.elevator_deg >= 0 ? 'upward (reflex)' : 'downward (flap)'} by ${Math.abs(p.elevator_deg).toFixed(1)}°.`,
      fold: 'valley',
      landmark: `${p.elevator_deg >= 0 ? '+' : ''}${p.elevator_deg.toFixed(1)}° TE`,
    });
  }

  if (p.family === 'f117' || p.family === 'b2' || p.family === 'x29') {
    warnings.push('Authentic FBW jet: unaugmented flight exhibits pitch/yaw divergence while remaining foldable from one sheet.');
  }

  return {
    is_origami_mode: true,
    is_foldable: issues.length === 0,
    difficulty: issues.length > 0 ? 'Unfoldable' : steps.length <= 5 ? 'Easy' : steps.length <= 7 ? 'Medium' : 'Precision',
    fold_count: steps.length,
    min_margin_mm: Math.max(0, availHalfW - requiredHalfW),
    avail_half_w_mm: availHalfW,
    req_half_w_mm: requiredHalfW,
    sheet_label: sheetLabel,
    sheet_width_mm: sw,
    sheet_length_mm: sl,
    is_landscape: isLandscape,
    warnings,
    issues,
    steps,
    creases,
  };
}

/**
 * Deterministic minimal-perturbation constraint solver: modifies only the
 * parameters that violate origami foldability laws to yield a foldable single-sheet design.
 */
export function autoFixOrigami(spec) {
  const sheet = getSheet(spec.paper.sheet);
  const ob = PARAM_BOUNDS.origami;

  // 1. Project 3D Sandbox into the closest single-sheet Origami design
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

  // 7. Project onto the sheet-width conservation half-space with minimal planform change
  const isLandscape = p.family === 'b2';
  const availHalfW = (isLandscape ? sheet.lengthMm : sheet.widthMm) * 0.5;
  const isInboardTail = p.family === 'f117' || p.family === 'f22' || p.family === 'sr71';
  const tipMult = isInboardTail ? ORIGAMI_LIMITS.inboardTailFactor : 1.0;
  const budget = availHalfW - ORIGAMI_LIMITS.autoFixMarginMm;
  const curSpanMm = availHalfW * clamp(p.wing_span_ratio, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);
  const excess = (p.keel_depth_mm + curSpanMm + p.winglet_height_mm * tipMult) - budget;

  if (excess > 0) {
    const targetHalfSpan = Math.max(availHalfW * 0.38, budget - p.keel_depth_mm - p.winglet_height_mm * tipMult);
    p.wing_span_ratio = clamp(Math.floor((targetHalfSpan / availHalfW) * 100) / 100, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);

    const rem = (p.keel_depth_mm + availHalfW * p.wing_span_ratio + p.winglet_height_mm * tipMult) - budget;
    if (rem > 0) {
      if (p.winglet_height_mm > ORIGAMI_LIMITS.autoFixFoldMm) {
        p.winglet_height_mm -= Math.min(p.winglet_height_mm - ORIGAMI_LIMITS.autoFixFoldMm, Math.ceil(rem / tipMult));
      }
      const rem2 = (p.keel_depth_mm + availHalfW * p.wing_span_ratio + p.winglet_height_mm * tipMult) - budget;
      if (rem2 > 0 && p.keel_depth_mm > ORIGAMI_LIMITS.autoFixFoldMm) {
        p.keel_depth_mm = Math.max(ORIGAMI_LIMITS.autoFixFoldMm, Math.floor(p.keel_depth_mm - rem2));
      }
    }
  }
}

/**
 * Exact top-down orthographic projection of the compiled 3D simulated aircraft,
 * ensuring the final origami diagram matches the simulated geometry 1:1.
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
 * Render an SVG origami step illustration for either the "before" state (dashed crease + fold arrows)
 * or the "after" state (resulting folded shape, converging to exact simulated planform).
 */
export function renderOrigamiStepDiagram(stepObj, stepIdx, phase, spec, rep, ir, pal) {
  const p = spec.origami;
  const W = 230, H = 260;
  const isLand = rep.is_landscape;
  const xL = isLand ? 24 : 42, xR = isLand ? 206 : 188, xM = 115;
  const yT = isLand ? 54 : 24, yB = isLand ? 206 : 236, w = xR - xL, h = yB - yT;
  const yNose = yT + clamp(p.nose_fold_ratio, 0.22, 0.65) * h;
  const yLock = yT + clamp(p.nose_fold_ratio * 0.78, 0.16, 0.52) * h;
  const yTaper = Math.min(yB - 14, yNose + 0.24 * h);
  const saw = p.trailing_sawtooth > 0.20 ? 26 * p.trailing_sawtooth : 0;

  const { paperFront: front, paperBack: back, paperStroke: stroke, primary: valley, fail: mtn, warn, pass: ok } = pal;

  const arrowDef = `<defs>
    <filter id="p-sh-${phase}-${stepIdx}" x="-12%" y="-12%" width="128%" height="128%">
      <feDropShadow dx="0" dy="2" stdDeviation="2.2" flood-color="${pal.isLight ? '#0f172a' : '#000000'}" flood-opacity="${pal.isLight ? '0.14' : '0.45'}"/>
    </filter>
    <marker id="arr-b-${phase}-${stepIdx}" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="${valley}"/></marker>
    <marker id="arr-r-${phase}-${stepIdx}" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="${mtn}"/></marker>
    <marker id="arr-g-${phase}-${stepIdx}" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="${ok}"/></marker>
    <marker id="arr-w-${phase}-${stepIdx}" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7 Z" fill="${warn}"/></marker>
  </defs>`;

  const kind = stepObj.kind;
  const hasLock = p.nose_lock_layers > 0;
  const hasTaper = p.sweep_deg > 50 || p.sweep_deg < 0 || ['f117', 'concorde', 'f22', 'sr71', 'typhoon', 'x29', 'shuttle'].includes(p.family);
  const hasSaw = p.trailing_sawtooth > 0.20;

  const flatSheet = `<rect x="${xL}" y="${yT}" width="${w}" height="${h}" rx="2" fill="${front}" stroke="${stroke}" stroke-width="1.6"/>`;
  const centerCrease = `<line x1="${xM}" y1="${yT}" x2="${xM}" y2="${yB}" stroke="${stroke}" stroke-opacity="0.35" stroke-width="1.1" stroke-dasharray="4 3"/>`;
  const pointedHouse = `
    <polygon points="${xM},${yT} ${xR},${yNose} ${xR},${yB} ${xL},${yB} ${xL},${yNose}" fill="${front}" stroke="${stroke}" stroke-width="1.6"/>
    <polygon points="${xM},${yT} ${xM},${yNose} ${xL},${yNose}" fill="${back}" stroke="${stroke}" stroke-width="1.3"/>
    <polygon points="${xM},${yT} ${xR},${yNose} ${xM},${yNose}" fill="${back}" stroke="${stroke}" stroke-width="1.3"/>`;
  const lockedBody = `
    <polygon points="${xL + 18},${yT + 20} ${xR - 18},${yT + 20} ${xR},${yNose + 10} ${xR},${yB} ${xL},${yB} ${xL},${yNose + 10}" fill="${front}" stroke="${stroke}" stroke-width="1.6"/>
    <polygon points="${xL + 18},${yT + 20} ${xR - 18},${yT + 20} ${xM},${yLock + 24}" fill="${back}" stroke="${stroke}" stroke-width="1.4"/>
    <polygon points="${xM - 12},${yLock + 12} ${xM + 12},${yLock + 12} ${xM},${yLock + 28}" fill="${front}" stroke="${ok}" stroke-width="1.5"/>`;
  const taperW = Math.min(w * 0.42, 56);
  const taperedBody = `
    <polygon points="${xM},${yT + 8} ${xM + taperW},${yTaper} ${xM + taperW},${yB} ${xM - taperW},${yB} ${xM - taperW},${yTaper}" fill="${front}" stroke="${stroke}" stroke-width="1.6"/>
    <polygon points="${xM},${yT + 8} ${xM},${yB - 10} ${xM - taperW},${yTaper}" fill="${back}" stroke="${stroke}" stroke-width="1.3"/>
    <polygon points="${xM},${yT + 8} ${xM + taperW},${yTaper} ${xM},${yB - 10}" fill="${back}" stroke="${stroke}" stroke-width="1.3"/>`;
  const sawW = isLand ? w * 0.46 : Math.min(w * 0.44, 62);
  const sawBody = `
    <polygon points="${xM},${yT + 8} ${xM + sawW},${yTaper} ${xM + sawW},${yB - 4} ${xM + sawW * 0.52},${yB - saw - 6} ${xM},${yB - 2} ${xM - sawW * 0.52},${yB - saw - 6} ${xM - sawW},${yB - 4} ${xM - sawW},${yTaper}" fill="${front}" stroke="${stroke}" stroke-width="1.6"/>
    <line x1="${xM}" y1="${yT + 8}" x2="${xM}" y2="${yB - 2}" stroke="${stroke}" stroke-opacity="0.4" stroke-width="1.2"/>`;

  let body = '';
  if (kind === 'center') {
    body = phase === 'before'
      ? `${flatSheet}
        <line x1="${xM}" y1="${yT}" x2="${xM}" y2="${yB}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="6 4"/>
        <path d="M ${xR - 16},${yT + h * 0.40} Q ${xM},${yT + h * 0.24} ${xL + 20},${yT + h * 0.40}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>
        <path d="M ${xL + 20},${yT + h * 0.64} Q ${xM},${yT + h * 0.78} ${xR - 16},${yT + h * 0.64}" fill="none" stroke="${valley}" stroke-width="1.7" stroke-dasharray="4 3" marker-end="url(#arr-b-${phase}-${stepIdx})"/>`
      : `${flatSheet}<line x1="${xM}" y1="${yT}" x2="${xM}" y2="${yB}" stroke="${valley}" stroke-width="2" stroke-dasharray="5 3"/>`;
  } else if (kind === 'nose') {
    body = phase === 'before'
      ? `${flatSheet}${centerCrease}
        <line x1="${xM}" y1="${yT}" x2="${xL}" y2="${yNose}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="6 4"/>
        <line x1="${xM}" y1="${yT}" x2="${xR}" y2="${yNose}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="6 4"/>
        <path d="M ${xL + 10},${yT + 12} Q ${xL + 42},${yT + 20} ${xM - 12},${yNose - 10}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>
        <path d="M ${xR - 10},${yT + 12} Q ${xR - 42},${yT + 20} ${xM + 12},${yNose - 10}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>`
      : pointedHouse;
  } else if (kind === 'lock') {
    body = phase === 'before'
      ? `${pointedHouse}
        <line x1="${xL + 10}" y1="${yLock}" x2="${xR - 10}" y2="${yLock}" stroke="${ok}" stroke-width="2.4" stroke-dasharray="7 3"/>
        <path d="M ${xM},${yT + 14} Q ${xM + 24},${yLock - 6} ${xM},${yLock + 24}" fill="none" stroke="${ok}" stroke-width="2.3" marker-end="url(#arr-g-${phase}-${stepIdx})"/>`
      : lockedBody;
  } else if (kind === 'taper') {
    const base = hasLock ? lockedBody : pointedHouse;
    body = phase === 'before'
      ? `${base}
        <line x1="${xM}" y1="${yT + 14}" x2="${xL + 14}" y2="${yTaper}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="6 4"/>
        <line x1="${xM}" y1="${yT + 14}" x2="${xR - 14}" y2="${yTaper}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="6 4"/>
        <path d="M ${xL + 12},${yNose + 18} Q ${xL + 44},${yNose + 14} ${xM - 14},${yNose + 30}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>
        <path d="M ${xR - 12},${yNose + 18} Q ${xR - 44},${yNose + 14} ${xM + 14},${yNose + 30}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>`
      : taperedBody;
  } else if (kind === 'sawtooth') {
    const base = hasTaper ? taperedBody : (hasLock ? lockedBody : pointedHouse);
    body = phase === 'before'
      ? `${base}
        <polyline points="${xM - sawW * 0.85},${yB} ${xM - sawW * 0.48},${yB - saw - 4} ${xM},${yB - 4} ${xM + sawW * 0.48},${yB - saw - 4} ${xM + sawW * 0.85},${yB}" fill="none" stroke="${warn}" stroke-width="2.4" stroke-dasharray="4 3"/>
        <path d="M ${xM - sawW * 0.48},${yB - 2} L ${xM - sawW * 0.48},${yB - saw - 14}" fill="none" stroke="${warn}" stroke-width="2.2" marker-end="url(#arr-w-${phase}-${stepIdx})"/>
        <path d="M ${xM + sawW * 0.48},${yB - 2} L ${xM + sawW * 0.48},${yB - saw - 14}" fill="none" stroke="${warn}" stroke-width="2.2" marker-end="url(#arr-w-${phase}-${stepIdx})"/>`
      : sawBody;
  } else if (kind === 'canard') {
    const base = hasSaw ? sawBody : hasTaper ? taperedBody : hasLock ? lockedBody : pointedHouse;
    body = phase === 'before'
      ? `${base}
        <line x1="${xM - 18}" y1="${yT + 24}" x2="${xM - 34}" y2="${yT + 48}" stroke="${warn}" stroke-width="2.2" stroke-dasharray="4 3"/>
        <line x1="${xM + 18}" y1="${yT + 24}" x2="${xM + 34}" y2="${yT + 48}" stroke="${warn}" stroke-width="2.2" stroke-dasharray="4 3"/>
        <path d="M ${xM - 20},${yT + 44} L ${xM - 42},${yT + 36}" fill="none" stroke="${warn}" stroke-width="2" marker-end="url(#arr-w-${phase}-${stepIdx})"/>
        <path d="M ${xM + 20},${yT + 44} L ${xM + 42},${yT + 36}" fill="none" stroke="${warn}" stroke-width="2" marker-end="url(#arr-w-${phase}-${stepIdx})"/>`
      : renderExactSimulatedPlanform(ir, pal, { W, H, showWinglets: false, showReflex: false, showCanards: true }).svg;
  } else if (kind === 'wings') {
    const base = hasSaw ? sawBody : hasTaper ? taperedBody : hasLock ? lockedBody : pointedHouse;
    if (phase === 'before') {
      body = `${base}
        <line x1="${xM - 12}" y1="${yT + 20}" x2="${xM - 12}" y2="${yB - 6}" stroke="${mtn}" stroke-width="2.4" stroke-dasharray="9 3 2 3"/>
        <line x1="${xM + 12}" y1="${yT + 20}" x2="${xM + 12}" y2="${yB - 6}" stroke="${mtn}" stroke-width="2.4" stroke-dasharray="9 3 2 3"/>
        <path d="M ${xM - 18},${yT + h * 0.45} Q ${xM - 48},${yT + h * 0.40} ${xM - 66},${yT + h * 0.56}" fill="none" stroke="${mtn}" stroke-width="2.2" marker-end="url(#arr-r-${phase}-${stepIdx})"/>
        <path d="M ${xM + 18},${yT + h * 0.45} Q ${xM + 48},${yT + h * 0.40} ${xM + 66},${yT + h * 0.56}" fill="none" stroke="${mtn}" stroke-width="2.2" marker-end="url(#arr-r-${phase}-${stepIdx})"/>`;
    } else {
      const laterTips = rep.steps.some((st) => st.step > stepIdx && st.kind === 'winglets');
      const laterTrim = rep.steps.some((st) => st.step > stepIdx && st.kind === 'trim');
      body = renderExactSimulatedPlanform(ir, pal, { W, H, showWinglets: !laterTips, showReflex: !laterTrim, showCanards: true }).svg;
    }
  } else if (kind === 'winglets') {
    if (phase === 'before') {
      const ex = renderExactSimulatedPlanform(ir, pal, { W, H, showWinglets: false, showReflex: false, showCanards: true });
      const isV = p.family === 'f117' || p.family === 'f22';
      const fy = isV ? ir.geom.halfSpan * 0.26 : ir.geom.halfSpan * 0.86;
      const xFL = Number(ex.tx(-fy)), xFR = Number(ex.tx(fy));
      const yTopF = Number(ex.ty(ir.geom.length * 0.65)), yBotF = Number(ex.ty(ir.geom.length * 0.96));
      body = `${ex.svg}
        <line x1="${xFL}" y1="${yTopF}" x2="${xFL}" y2="${yBotF}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="5 3"/>
        <line x1="${xFR}" y1="${yTopF}" x2="${xFR}" y2="${yBotF}" stroke="${valley}" stroke-width="2.4" stroke-dasharray="5 3"/>
        <path d="M ${xFL - 8},${yBotF - 12} Q ${xFL},${yBotF - 30} ${xFL + 14},${yBotF - 20}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>
        <path d="M ${xFR + 8},${yBotF - 12} Q ${xFR},${yBotF - 30} ${xFR - 14},${yBotF - 20}" fill="none" stroke="${valley}" stroke-width="2.2" marker-end="url(#arr-b-${phase}-${stepIdx})"/>`;
    } else {
      const laterTrim = rep.steps.some((st) => st.step > stepIdx && st.kind === 'trim');
      body = renderExactSimulatedPlanform(ir, pal, { W, H, showWinglets: true, showReflex: !laterTrim, showCanards: true }).svg;
    }
  } else if (kind === 'trim') {
    if (phase === 'before') {
      const ex = renderExactSimulatedPlanform(ir, pal, { W, H, showWinglets: true, showReflex: false, showCanards: true });
      const yTail = Number(ex.ty(ex.maxX));
      body = `${ex.svg}
        <path d="M ${xM - 34},${yTail + 4} L ${xM - 34},${yTail - 16}" fill="none" stroke="${ok}" stroke-width="2.4" marker-end="url(#arr-g-${phase}-${stepIdx})"/>
        <path d="M ${xM + 34},${yTail + 4} L ${xM + 34},${yTail - 16}" fill="none" stroke="${ok}" stroke-width="2.4" marker-end="url(#arr-g-${phase}-${stepIdx})"/>`;
    } else {
      body = renderExactSimulatedPlanform(ir, pal, { W, H, showWinglets: true, showReflex: true, showCanards: true }).svg;
    }
  } else {
    throw new Error(`Unknown origami step kind: "${kind}"`);
  }

  return `<svg viewBox="0 0 ${W} ${H}" class="w-full max-w-[260px] h-auto" role="img" aria-label="${phase} step ${stepIdx}">${arrowDef}<g filter="url(#p-sh-${phase}-${stepIdx})">${body}</g></svg>`;
}
