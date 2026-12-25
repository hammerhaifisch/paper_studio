/**
 * Aerodynamics, structural mechanics, 6-DOF flight integration, and 6-chamber
 * evaluation suite. Uses one shared aerodynamic model across both Wind Tunnel
 * analysis and 6-DOF trajectory simulation.
 */

import { clamp, norm3, quadArea, quadCentroid, qFromEuler, qNorm, qRotate, qRotateInv } from './math.js?v=20261225-8';
import { DEG, getMaterial, getSheet, GRAVITY, NU, PARAM_BOUNDS, RHO } from './config.js?v=20261225-8';
import { buildOrigamiReport, snapLandmark } from './origami.js?v=20261225-8';

/**
 * Shared thin-wing aerodynamic force coefficients (VLM linear lift + Polhamus
 * leading-edge vortex suction + smooth logistic post-stall blend).
 */
export function computeAeroCoefficients(derivs, aspectRatio, alphaRad, damageFactor) {
  const stallBlend = 1 / (1 + Math.exp((Math.abs(alphaRad) - derivs.alphaStallRad) / 0.11));
  const clPotential = derivs.cl0 + derivs.clAlpha * alphaRad;
  const clVortex = derivs.kvPolhamus * Math.sin(alphaRad) * Math.abs(Math.sin(alphaRad)) * Math.cos(alphaRad);

  const clRaw = stallBlend * (clPotential + clVortex) + (1 - stallBlend) * (1.65 * Math.sin(2 * alphaRad));
  const cl = clRaw * damageFactor;

  const cdAttached =
    derivs.cd0 +
    (clPotential * clPotential) / (Math.PI * aspectRatio * derivs.oswaldE) +
    Math.abs(clVortex) * Math.min(2.5, Math.abs(Math.tan(alphaRad)));
  const cdStalled = derivs.cd0 + 1.85 * Math.sin(alphaRad) ** 2;
  const cd = clamp((stallBlend * cdAttached + (1 - stallBlend) * cdStalled) * (damageFactor < 1 ? 1.45 : 1.0), 0.015, 2.2);

  const cm = (derivs.cm0 + derivs.cmAlpha * alphaRad) * stallBlend - (1 - stallBlend) * 0.25 * Math.sin(alphaRad);
  return { cl, cd, cm, stallBlend };
}

/**
 * Compile an aircraft specification into 3D folded-layer panel geometry, mass/inertia
 * properties, stability derivatives, wind-tunnel structural loads, and origami report.
 */
export function compileAirframe(spec, tunnelSpeed, tunnelAlphaDeg) {
  const mat = getMaterial(spec.paper.material);
  const sheet = getSheet(spec.paper.sheet);
  const sw = sheet.widthMm / 1000;
  const sl = sheet.lengthMm / 1000;
  const thickM = mat.thickMm / 1000;
  const youngsPa = mat.youngsGPa * 1e9;
  const limitPa = mat.limitMPa * 1e6;

  const quads = [];
  let length, halfSpan, sweepDeg, dihedDeg, elevDeg, wingCam, noseLayers, wingLayers, massKg, cg, mac, refArea;
  let keelArea = 0, wingletSideArea = 0, canardArea = 0, tailArea = 0, tailArm = 0.2;
  let xLe0 = 0, xLe1 = 0, xLe2 = 0, xTe0 = 0.2, xTe1 = 0.2, xTe2 = 0.2, z1 = 0, z2 = 0, keelH = 0, wingletH = 0, cantR = 0;
  let effNoseRatio = 0.36, sawVal = 0;
  let origamiReport;

  if (spec.mode === 'origami') {
    const p = spec.origami;
    const ob = PARAM_BOUNDS.origami;
    const [effNose, noseLm] = p.landmark_snap ? snapLandmark(p.nose_fold_ratio) : [p.nose_fold_ratio, 'custom'];
    effNoseRatio = effNose;
    sweepDeg = clamp(p.sweep_deg, ob.sweep_deg[0], ob.sweep_deg[1]);
    dihedDeg = clamp(p.dihedral_deg, ob.dihedral_deg[0], ob.dihedral_deg[1]);
    elevDeg = clamp(p.elevator_deg, ob.elevator_deg[0], ob.elevator_deg[1]);
    wingCam = clamp(p.camber_pct, ob.camber_pct[0], ob.camber_pct[1]) / 100;
    const sweepR = sweepDeg * DEG;
    const dihedR = dihedDeg * DEG;
    keelH = clamp(p.keel_depth_mm, ob.keel_depth_mm[0], ob.keel_depth_mm[1]) / 1000;
    wingletH = clamp(p.winglet_height_mm, ob.winglet_height_mm[0], ob.winglet_height_mm[1]) / 1000;
    cantR = clamp(p.winglet_cant_deg, ob.winglet_cant_deg[0], ob.winglet_cant_deg[1]) * DEG;
    const lockShort = p.nose_lock_layers * 0.015;
    sawVal = clamp(p.trailing_sawtooth, ob.trailing_sawtooth[0], ob.trailing_sawtooth[1]);
    const spanRatio = clamp(p.wing_span_ratio, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);

    // Landscape orientation for wide B-2 flying wing; portrait for standard, delta, and forward-swept silhouettes
    if (p.family === 'b2') {
      halfSpan = clamp(0.5 * sl * spanRatio, 0.06, 0.145);
      // Authentic ~2.4:1 span-to-length B-2A Spirit flying-wing proportion
      length = clamp((halfSpan * 2) / 2.38, 0.095, 0.142);
    } else if (p.family === 'f117' || p.family === 'f22' || p.family === 'typhoon' || p.family === 'x29') {
      length = clamp(sl * (0.82 - lockShort), 0.17, 0.26);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else if (p.family === 'sr71') {
      length = clamp(sl * (0.88 - lockShort), 0.18, 0.275);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else if (p.family === 'shuttle') {
      length = clamp(sl * (0.80 - lockShort), 0.16, 0.255);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else if (p.family === 'floater') {
      length = clamp(sl * (0.76 - lockShort), 0.15, 0.25);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else {
      length = clamp(sl * (0.94 - lockShort - 0.08 * effNose), 0.16, 0.285);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    }

    const y0 = 0.0022, y1 = halfSpan * 0.48, y2 = halfSpan;
    noseLayers = (p.family === 'f117' || p.family === 'x29')
      ? 2.0 + p.nose_lock_layers * 2.2
      : p.family === 'b2'
      ? 2.2 + p.nose_lock_layers * 1.8
      : 3.5 + 3.0 * effNose + p.nose_lock_layers * 2.4;
    const innerL = Math.min(6, 2.0 + 2.2 * effNose + 0.55 * p.nose_lock_layers);
    const outerL = 1.0;
    wingLayers = 0.5 * (innerL + outerL);

    if (p.family === 'b2') {
      // B-2A Spirit: straight 33° swept leading edge + authentic 4-segment per-side parallel ±33° double-W sawtooth TE
      const b2SweepR = Math.max(15 * DEG, sweepR);
      const tanS = Math.tan(b2SweepR);
      xLe0 = 0;
      const yA = halfSpan * 0.18, yB = halfSpan * 0.36, yC = halfSpan * 0.54, yD = halfSpan;
      const xLeA = yA * tanS, xLeB = yB * tanS, xLeC = yC * tanS, xLeD = yD * tanS;
      const zA = yA * Math.tan(dihedR), zB = yB * Math.tan(dihedR), zC = yC * Math.tan(dihedR), zD = yD * Math.tan(dihedR);

      // Wingtips trail furthest aft; inner 4 segments zigzag strictly parallel to ±sweep angle
      const tipChord = Math.max(0.022, length * 0.23);
      const xTeD = xLeD + tipChord;
      const xTeC_saw = Math.max(xLeC + 0.024, xTeD - (yD - yC) * tanS);
      const xTeB_saw = Math.max(xLeB + 0.028, xTeC_saw + (yC - yB) * tanS * 1.08);
      const xTeA_saw = Math.max(xLeA + 0.026, xTeB_saw - (yB - yA) * tanS * 1.05);
      const xTe0_saw = Math.max(0.045, xTeA_saw + (yA - y0) * tanS * 1.15);

      const xTePlain = Math.max(xLeD + 0.022, length * 0.88);
      const lerp = (a, b) => a + (b - a) * sawVal;
      const xTeRoot = lerp(xTePlain, xTe0_saw);
      const xTeA = lerp(xTePlain, xTeA_saw);
      const xTeB = lerp(xTePlain, xTeB_saw);
      const xTeC = lerp(xTePlain, xTeC_saw);
      const xTeTip = lerp(xTePlain, xTeD);
      xLe1 = xLeB; xLe2 = xLeD; xTe0 = xTeRoot; xTe1 = xTeB; xTe2 = xTeTip; z1 = zB; z2 = zD;

      for (const side of [1, -1]) {
        // Blended dorsal cockpit hump & buried S-duct nacelle fairings
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [0.004, side * 0.001, 0.004], te_in: [xTeRoot * 0.86, side * 0.001, 0.005],
          le_out: [xLeA * 0.92, side * yA * 0.78, zA + 0.003], te_out: [xTeA * 0.88, side * yA * 0.78, zA + 0.002],
          layers: noseLayers, camber: 0.015, elevRad: 0, span0: 0, span1: 0.16, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [xLeA * 0.90, side * yA * 0.78, zA + 0.006], te_in: [xTeA * 0.88, side * yA * 0.78, zA + 0.002],
          le_out: [xLeB * 0.84, side * yB * 0.76, zB + 0.001], te_out: [xTeB * 0.78, side * yB * 0.76, zB + 0.001],
          layers: Math.max(1.6, noseLayers * 0.7), camber: 0, elevRad: 0, span0: 0.14, span1: 0.28, side,
        });
        // 4 wing segments tracing the exact double-W sawtooth trailing edge
        quads.push({ role: 'wing', le_in: [xLe0, side * y0, 0], te_in: [xTeRoot, side * y0, 0], le_out: [xLeA, side * yA, zA], te_out: [xTeA, side * yA, zA], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.01, span1: 0.18, side });
        quads.push({ role: 'wing', le_in: [xLeA, side * yA, zA], te_in: [xTeA, side * yA, zA], le_out: [xLeB, side * yB, zB], te_out: [xTeB, side * yB, zB], layers: Math.max(1.8, innerL * 0.8), camber: wingCam * 0.9, elevRad: elevDeg * DEG, span0: 0.18, span1: 0.36, side });
        quads.push({ role: 'wing', le_in: [xLeB, side * yB, zB], te_in: [xTeB, side * yB, zB], le_out: [xLeC, side * yC, zC], te_out: [xTeC, side * yC, zC], layers: Math.max(1.3, innerL * 0.55), camber: wingCam * 0.75, elevRad: elevDeg * DEG, span0: 0.36, span1: 0.54, side });
        quads.push({ role: 'wing', le_in: [xLeC, side * yC, zC], te_in: [xTeC, side * yC, zC], le_out: [xLeD, side * yD, zD], te_out: [xTeTip, side * yD, zD], layers: outerL, camber: wingCam * 0.6, elevRad: elevDeg * DEG * 0.9, span0: 0.54, span1: 1.0, side });
      }
    } else if (p.family === 'f117') {
      // F-117A Nighthawk: crisp polygonal triangular stealth facets, 67.5° arrow LE, deep W-chevron TE & butterfly V-tail
      const f117SweepR = Math.max(35 * DEG, sweepR);
      xLe0 = 0;
      const yA = halfSpan * 0.22, yB = halfSpan * 0.58, yC = halfSpan;
      const xLeA = Math.min(yA * Math.tan(f117SweepR), length * 0.30);
      const xLeB = Math.min(yB * Math.tan(f117SweepR), length * 0.62);
      const xLeC = Math.min(yC * Math.tan(f117SweepR), length * 0.88);
      const zA = yA * Math.tan(dihedR), zB = yB * Math.tan(dihedR), zC = yC * Math.tan(dihedR);
      xLe1 = xLeB; xLe2 = xLeC;
      // Characteristic F-117 W-chevron trailing edge: center platypus tail, inner forward V-notch, mid-wing rearward peak, clipped tip
      xTe0 = length * (0.94 + 0.04 * sawVal);
      const xTeA = length * (0.92 - 0.19 * sawVal);
      const xTeB = Math.max(xLeB + 0.036, length * (0.92 + 0.04 * sawVal));
      const xTeC = Math.max(xLeC + 0.018, length * (0.90 - 0.05 * sawVal));
      xTe1 = xTeB; xTe2 = xTeC; z1 = zB; z2 = zC;

      for (const side of [1, -1]) {
        // 4 flat polygonal triangular/diamond dorsal facets forming the real F-117A stealth pyramid
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [0.002, side * 0.001, 0.001], te_in: [length * 0.34, side * 0.001, 0.020],
          le_out: [xLeA * 0.55, side * yA * 0.45, zA * 0.45 + 0.001], te_out: [xLeA, side * yA, zA + 0.002],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.22, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [length * 0.34, side * 0.001, 0.020], te_in: [length * 0.60, side * 0.001, 0.016],
          le_out: [xLeA, side * yA, zA + 0.002], te_out: [length * 0.58, side * yA * 1.24, zA + 0.002],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.26, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [length * 0.60, side * 0.001, 0.016], te_in: [xTe0 * 0.96, side * 0.001, 0.002],
          le_out: [length * 0.58, side * yA * 1.24, zA + 0.002], te_out: [xTeA * 0.98, side * yA, zA + 0.001],
          layers: Math.max(1.5, noseLayers * 0.75), camber: 0, elevRad: 0, span0: 0, span1: 0.26, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [xLeA, side * yA, zA + 0.002], te_in: [length * 0.58, side * yA * 1.24, zA + 0.002],
          le_out: [xLeB * 0.74, side * yB * 0.64, zB * 0.64 + 0.001], te_out: [length * 0.62, side * yB * 0.66, zB * 0.64 + 0.001],
          layers: Math.max(1.4, noseLayers * 0.65), camber: 0, elevRad: 0, span0: 0.22, span1: 0.38, side,
        });
        // 3 planar faceted wing panels tracing the W-chevron planform
        quads.push({ role: 'wing', faceted: true, le_in: [xLe0, side * y0, 0], te_in: [xTe0, side * y0, 0], le_out: [xLeA, side * yA, zA], te_out: [xTeA, side * yA, zA], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.01, span1: 0.22, side });
        quads.push({ role: 'wing', faceted: true, le_in: [xLeA, side * yA, zA], te_in: [xTeA, side * yA, zA], le_out: [xLeB, side * yB, zB], te_out: [xTeB, side * yB, zB], layers: Math.max(1.4, innerL * 0.72), camber: wingCam * 0.8, elevRad: elevDeg * DEG, span0: 0.22, span1: 0.58, side });
        quads.push({ role: 'wing', faceted: true, le_in: [xLeB, side * yB, zB], te_in: [xTeB, side * yB, zB], le_out: [xLeC, side * yC, zC], te_out: [xTeC, side * yC, zC], layers: outerL, camber: wingCam * 0.6, elevRad: elevDeg * DEG, span0: 0.58, span1: 1.0, side });
      }
    } else if (p.family === 'f22') {
      // F-22A Raptor: chine forebody + 42° clipped diamond wings (-17° outer TE) + aft stabilators
      const f22SweepR = Math.max(15 * DEG, sweepR);
      xLe0 = length * 0.22;
      const yIn = halfSpan * 0.24, yTip = halfSpan;
      const xLeIn = xLe0 + yIn * Math.tan(f22SweepR) * 0.55;
      const xLeTip = Math.min(xLeIn + (yTip - yIn) * Math.tan(f22SweepR), length * 0.72);
      const xTeIn = length * 0.76;
      const xTeTip = Math.max(xLeTip + 0.024, xTeIn - (yTip - yIn) * Math.tan(17 * DEG));
      const zIn = yIn * Math.tan(dihedR), zTip = yTip * Math.tan(dihedR);
      xLe1 = xLeIn; xLe2 = xLeTip; xTe0 = length * 0.96; xTe1 = xTeIn; xTe2 = xTeTip; z1 = zIn; z2 = zTip;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold', le_in: [0, side * 0.001, 0.002], te_in: [length * 0.95, side * 0.001, 0.004],
          le_out: [xLe0, side * yIn, zIn + 0.001], te_out: [length * 0.92, side * yIn * 0.78, zIn + 0.001],
          layers: noseLayers, camber: 0.012, elevRad: 0, span0: 0, span1: 0.24, side,
        });
        quads.push({ role: 'wing', le_in: [xLe0, side * yIn * 0.85, zIn * 0.5], te_in: [xTeIn, side * yIn * 0.85, zIn * 0.5], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: innerL * 0.7, camber: wingCam, elevRad: elevDeg * DEG * 0.45, span0: 0.20, span1: 1.0, side });
        quads.push({ role: 'wing', le_in: [length * 0.08, side * y0, 0], te_in: [xTeIn, side * y0, 0], le_out: [xLe0, side * yIn * 0.85, zIn * 0.5], te_out: [xTeIn, side * yIn * 0.85, zIn * 0.5], layers: innerL, camber: wingCam * 0.6, elevRad: 0, span0: 0.02, span1: 0.20, side });

        const stY0 = yIn * 0.80, stY1 = halfSpan * 0.64;
        const stLe0 = length * 0.78, stLe1 = Math.min(length * 0.94, stLe0 + (stY1 - stY0) * Math.tan(42 * DEG));
        const stTe0 = length * 0.99, stTe1 = Math.max(stLe1 + 0.016, length * 0.97);
        const qSt = { role: 'tail', le_in: [stLe0, side * stY0, zIn * 0.4], te_in: [stTe0, side * stY0, zIn * 0.4], le_out: [stLe1, side * stY1, zIn * 0.4 + 0.002], te_out: [stTe1, side * stY1, zIn * 0.4 + 0.002], layers: 1.4, camber: 0, elevRad: elevDeg * DEG, span0: 0.2, span1: 0.64, side };
        quads.push(qSt);
        tailArea += quadArea(qSt);
        tailArm = length * 0.88;
      }
    } else if (p.family === 'sr71') {
      // SR-71 Blackbird: needle nose with blended fuselage chines + 60° delta wings + twin J58 nacelles + inward-canted rudders
      const srSweepR = Math.max(28 * DEG, sweepR);
      xLe0 = length * 0.36;
      const yChine = halfSpan * 0.16, yNac = halfSpan * 0.47, yTip = halfSpan;
      const xLeNac = Math.min(xLe0 + (yNac - yChine) * Math.tan(srSweepR), length * 0.62);
      const xLeTip = Math.min(xLeNac + (yTip - yNac) * Math.tan(srSweepR), length * 0.86);
      const zCh = yChine * Math.tan(dihedR), zNac = yNac * Math.tan(dihedR), zTip = yTip * Math.tan(dihedR);
      const xTeRoot = length * 0.96, xTeNac = length * 0.94;
      const xTeTip = Math.max(xLeTip + 0.018, xTeNac - (yTip - yNac) * Math.tan(10 * DEG));
      xLe1 = xLeNac; xLe2 = xLeTip; xTe0 = xTeRoot; xTe1 = xTeNac; xTe2 = xTeTip; z1 = zNac; z2 = zTip;

      for (const side of [1, -1]) {
        // Blended chine forebody & slender fuselage spine
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [0, side * 0.001, 0.002], te_in: [length * 0.98, side * 0.001, 0.005],
          le_out: [length * 0.36, side * yChine, zCh + 0.001], te_out: [xTeRoot, side * yChine, zCh + 0.001],
          layers: noseLayers, camber: 0.008, elevRad: 0, span0: 0, span1: 0.16, side,
        });
        // Raised twin J58 engine nacelles midway along each wing
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [xLeNac - 0.012, side * (yNac - halfSpan * 0.08), zNac + 0.007], te_in: [xTeNac + 0.008, side * (yNac - halfSpan * 0.07), zNac + 0.005],
          le_out: [xLeNac - 0.006, side * (yNac + halfSpan * 0.08), zNac + 0.002], te_out: [xTeNac + 0.006, side * (yNac + halfSpan * 0.07), zNac + 0.002],
          layers: 2.0, camber: 0, elevRad: 0, span0: 0.38, span1: 0.56, side,
        });
        // Chine-blended inner & outer 60° delta wings
        quads.push({ role: 'wing', le_in: [length * 0.16, side * y0, 0], te_in: [xTeRoot, side * y0, 0], le_out: [xLe0, side * yChine, zCh], te_out: [xTeRoot, side * yChine, zCh], layers: innerL, camber: wingCam * 0.5, elevRad: 0, span0: 0.01, span1: 0.16, side });
        quads.push({ role: 'wing', le_in: [xLe0, side * yChine, zCh], te_in: [xTeRoot, side * yChine, zCh], le_out: [xLeNac, side * yNac, zNac], te_out: [xTeNac, side * yNac, zNac], layers: Math.max(1.5, innerL * 0.75), camber: wingCam, elevRad: elevDeg * DEG, span0: 0.16, span1: 0.47, side });
        quads.push({ role: 'wing', le_in: [xLeNac, side * yNac, zNac], te_in: [xTeNac, side * yNac, zNac], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.7, elevRad: elevDeg * DEG, span0: 0.47, span1: 1.0, side });
      }
    } else if (p.family === 'typhoon') {
      // Eurofighter Typhoon: sleek forebody + close-coupled canards + 53° cropped delta wings + tall single vertical fin
      const tySweepR = Math.max(20 * DEG, sweepR);
      xLe0 = length * 0.34;
      const yRoot = halfSpan * 0.14, yTip = halfSpan;
      const xLeTip = Math.min(xLe0 + (yTip - yRoot) * Math.tan(tySweepR), length * 0.78);
      const xTeWing = length * 0.88;
      const xTeTip = Math.max(xLeTip + 0.022, xTeWing);
      const zR = yRoot * Math.tan(dihedR), zTip = yTip * Math.tan(dihedR);
      xLe1 = 0.5 * (xLe0 + xLeTip); xLe2 = xLeTip; xTe0 = length * 0.96; xTe1 = xTeWing; xTe2 = xTeTip; z1 = 0.5 * (zR + zTip); z2 = zTip;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold', le_in: [0, side * 0.001, 0.002], te_in: [length * 0.96, side * 0.001, 0.005],
          le_out: [length * 0.24, side * yRoot, zR + 0.001], te_out: [length * 0.94, side * yRoot, zR + 0.001],
          layers: noseLayers, camber: 0.008, elevRad: 0, span0: 0, span1: 0.14, side,
        });
        quads.push({ role: 'wing', le_in: [xLe0, side * y0, 0], te_in: [xTeWing, side * y0, 0], le_out: [xLe1, side * (0.5 * (yRoot + yTip)), z1], te_out: [xTeWing, side * (0.5 * (yRoot + yTip)), z1], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.02, span1: 0.55, side });
        quads.push({ role: 'wing', le_in: [xLe1, side * (0.5 * (yRoot + yTip)), z1], te_in: [xTeWing, side * (0.5 * (yRoot + yTip)), z1], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.75, elevRad: elevDeg * DEG, span0: 0.55, span1: 1.0, side });
      }
      const finH = Math.max(0.032, keelH * 1.45);
      const qFin = { role: 'winglet', le_in: [length * 0.66, 0, 0.004], te_in: [length * 0.96, 0, 0.004], le_out: [length * 0.84, 0, finH], te_out: [length * 0.97, 0, finH], layers: 2.0, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else if (p.family === 'x29') {
      // Grumman X-29: -30° forward-swept wings + close-coupled canards + aft strakes + tall vertical fin (FBW unstable)
      const yRoot = halfSpan * 0.15, yMid = halfSpan * 0.56, yTip = halfSpan;
      const xLeRoot = length * 0.54;
      const xLeMid = clamp(xLeRoot + (yMid - yRoot) * Math.tan(sweepR), length * 0.24, length * 0.78);
      const xLeTip = clamp(xLeRoot + (yTip - yRoot) * Math.tan(sweepR), length * 0.18, length * 0.82);
      const cRoot = length * 0.25, cMid = length * 0.19, cTip = length * 0.13;
      const xTeRoot = Math.min(length * 0.94, xLeRoot + cRoot);
      const xTeMid = xLeMid + cMid;
      const xTeTip = xLeTip + cTip;
      const zR = yRoot * Math.tan(dihedR), zMid = yMid * Math.tan(dihedR), zTip = yTip * Math.tan(dihedR);
      xLe0 = xLeRoot; xLe1 = xLeMid; xLe2 = xLeTip; xTe0 = xTeRoot; xTe1 = xTeMid; xTe2 = xTeTip; z1 = zMid; z2 = zTip;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold', le_in: [0, side * 0.001, 0.002], te_in: [length * 0.97, side * 0.001, 0.005],
          le_out: [length * 0.22, side * yRoot, zR + 0.001], te_out: [length * 0.95, side * yRoot, zR + 0.001],
          layers: noseLayers, camber: 0.006, elevRad: 0, span0: 0, span1: 0.15, side,
        });
        // Forward-swept main wing panels
        quads.push({ role: 'wing', le_in: [xLeRoot, side * y0, 0], te_in: [xTeRoot, side * y0, 0], le_out: [xLeMid, side * yMid, zMid], te_out: [xTeMid, side * yMid, zMid], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.02, span1: 0.56, side });
        quads.push({ role: 'wing', le_in: [xLeMid, side * yMid, zMid], te_in: [xTeMid, side * yMid, zMid], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.8, elevRad: elevDeg * DEG, span0: 0.56, span1: 1.0, side });
        // Aft strake flaps flanking the exhaust nozzle
        const qStrake = { role: 'tail', le_in: [length * 0.80, side * yRoot, 0], te_in: [length * 0.98, side * yRoot, 0], le_out: [length * 0.82, side * (halfSpan * 0.30), 0.001], te_out: [length * 0.98, side * (halfSpan * 0.28), 0.001], layers: 1.4, camber: 0, elevRad: elevDeg * DEG * 0.8, span0: 0.15, span1: 0.30, side };
        quads.push(qStrake);
        tailArea += quadArea(qStrake);
        tailArm = length * 0.90;
      }
      const finH = Math.max(0.032, keelH * 1.45);
      const qFin = { role: 'winglet', le_in: [length * 0.68, 0, 0.004], te_in: [length * 0.98, 0, 0.004], le_out: [length * 0.86, 0, finH], te_out: [length * 0.99, 0, finH], layers: 2.0, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else if (p.family === 'shuttle') {
      // Space Shuttle Orbiter: blunt hypersonic fuselage + 81° inner strake / 45° outer double-delta + tall 45° vertical tail
      const shSweepR = Math.max(24 * DEG, sweepR);
      xLe0 = length * 0.24;
      const yBody = halfSpan * 0.18, yKink = halfSpan * 0.36, yTip = halfSpan;
      const xLeKink = Math.min(xLe0 + (yKink - yBody) * Math.tan(81 * DEG), length * 0.56);
      const xLeTip = Math.min(xLeKink + (yTip - yKink) * Math.tan(shSweepR), length * 0.82);
      const xTeWing = length * 0.90;
      const xTeTip = Math.max(xLeTip + 0.020, xTeWing);
      const zB = yBody * Math.tan(dihedR), zK = yKink * Math.tan(dihedR), zTip = yTip * Math.tan(dihedR);
      xLe1 = xLeKink; xLe2 = xLeTip; xTe0 = length * 0.95; xTe1 = xTeWing; xTe2 = xTeTip; z1 = zK; z2 = zTip;

      for (const side of [1, -1]) {
        // Chunky blunt hypersonic nose + dorsal payload bay fuselage
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [0, side * 0.001, 0.004], te_in: [length * 0.22, side * 0.001, 0.013],
          le_out: [length * 0.07, side * yBody * 0.72, 0.003], te_out: [length * 0.22, side * yBody, zB + 0.004],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.18, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [length * 0.22, side * 0.001, 0.013], te_in: [length * 0.92, side * 0.001, 0.012],
          le_out: [length * 0.22, side * yBody, zB + 0.004], te_out: [length * 0.92, side * yBody, zB + 0.003],
          layers: Math.max(2.0, noseLayers * 0.8), camber: 0, elevRad: 0, span0: 0, span1: 0.18, side,
        });
        // 81° inner strake + 45° outer double-delta wing
        quads.push({ role: 'wing', le_in: [xLe0, side * y0, 0], te_in: [xTe0, side * y0, 0], le_out: [xLeKink, side * yKink, zK], te_out: [xTeWing, side * yKink, zK], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.01, span1: 0.36, side });
        quads.push({ role: 'wing', le_in: [xLeKink, side * yKink, zK], te_in: [xTeWing, side * yKink, zK], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.7, elevRad: elevDeg * DEG, span0: 0.36, span1: 1.0, side });
      }
      const finH = Math.max(0.038, keelH * 1.65);
      const qFin = { role: 'winglet', le_in: [length * 0.70, 0, 0.011], te_in: [length * 0.96, 0, 0.011], le_out: [length * 0.88, 0, 0.011 + finH], te_out: [length * 0.99, 0, 0.011 + finH], layers: 2.2, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else if (p.family === 'concorde') {
      // Concorde: slender droop needle nose + 3-segment ogival double-delta + tall dorsal fin
      const coSweepR = Math.max(30 * DEG, sweepR);
      xLe0 = length * 0.28;
      const yA = halfSpan * 0.34, yB = halfSpan * 0.72, yC = halfSpan;
      const xLeA = Math.min(xLe0 + yA * Math.tan(Math.min(79 * DEG, coSweepR + 8 * DEG)), length * 0.64);
      const xLeB = Math.min(xLeA + (yB - yA) * Math.tan(Math.max(46 * DEG, coSweepR - 14 * DEG)), length * 0.80);
      const xLeC = Math.min(xLeB + (yC - yB) * Math.tan(Math.min(72 * DEG, coSweepR - 4 * DEG)), length * 0.90);
      const zA = yA * Math.tan(dihedR), zB = yB * Math.tan(dihedR), zC = yC * Math.tan(dihedR);
      xLe1 = xLeB; xLe2 = xLeC;
      xTe0 = length * 0.96; xTe1 = length * (0.95 - 0.04 * sawVal); xTe2 = Math.max(xLeC + 0.020, length * 0.97);
      z1 = zB; z2 = zC;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold', le_in: [0, side * 0.001, -0.002], te_in: [length, side * 0.001, 0.003],
          le_out: [length * 0.26, side * 0.008, 0.001], te_out: [length * 0.97, side * 0.008, 0.001],
          layers: noseLayers, camber: 0.004, elevRad: 0, span0: 0, span1: 0.10, side,
        });
        quads.push({ role: 'wing', le_in: [xLe0, side * y0, 0], te_in: [xTe0, side * y0, 0], le_out: [xLeA, side * yA, zA], te_out: [xTe1, side * yA, zA], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.02, span1: 0.34, side });
        quads.push({ role: 'wing', le_in: [xLeA, side * yA, zA], te_in: [xTe1, side * yA, zA], le_out: [xLeB, side * yB, zB], te_out: [xTe1, side * yB, zB], layers: Math.max(1.4, innerL * 0.6), camber: wingCam * 0.8, elevRad: elevDeg * DEG, span0: 0.34, span1: 0.72, side });
        quads.push({ role: 'wing', le_in: [xLeB, side * yB, zB], te_in: [xTe1, side * yB, zB], le_out: [xLeC, side * yC, zC], te_out: [xTe2, side * yC, zC], layers: outerL, camber: wingCam * 0.6, elevRad: elevDeg * DEG * 0.85, span0: 0.72, span1: 1.0, side });
      }

      const finH = Math.max(0.024, keelH * 1.15);
      const qFin = { role: 'winglet', le_in: [length * 0.68, 0, 0.003], te_in: [length * 0.98, 0, 0.003], le_out: [length * 0.88, 0, finH], te_out: [length * 0.99, 0, finH], layers: 2.0, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else {
      // Classic origami families: Nakamura Lock, Dart, Distance Glider, Floater, Canard
      const clSweepR = Math.max(5 * DEG, sweepR);
      xLe0 = (p.family === 'nakamura' || p.family === 'floater')
        ? length * 0.12
        : (p.family === 'glider' || p.family === 'canard')
        ? length * 0.09
        : length * 0.03;
      xLe1 = Math.min(xLe0 + y1 * Math.tan(clSweepR), length * 0.74);
      xLe2 = Math.min(xLe0 + y2 * Math.tan(clSweepR), length * 0.88);
      if (p.family === 'floater') {
        xTe0 = length; xTe1 = Math.max(length * 0.98, xLe1 + 0.065); xTe2 = Math.max(length * 0.94, xLe2 + 0.055);
      } else {
        xTe0 = length; xTe1 = Math.max(length * (1 - 0.08 * sawVal), xLe1 + 0.045); xTe2 = Math.max(length * (0.98 - 0.14 * sawVal), xLe2 + 0.030);
      }
      z1 = y1 * Math.tan(dihedR); z2 = y2 * Math.tan(dihedR);
      const noseBlockEnd = clamp(xLe0 + length * (0.24 + 0.22 * effNose), length * 0.18, length * 0.56);
      const noseHalfW = halfSpan * 0.26;
      const noseLeOutX = Math.min(xLe0 + noseHalfW * Math.tan(clSweepR), length * 0.60);
      const noseTeOutX = Math.max(noseLeOutX + 0.016, noseBlockEnd * 0.90);
      const rootChord = Math.max(0.02, xTe0 - xLe0);
      const noseOutTeWing = xTe0 + (noseHalfW / Math.max(1e-4, y1)) * (xTe1 - xTe0);
      const outChord = Math.max(0.02, noseOutTeWing - noseLeOutX);
      const uInEnd = clamp((noseBlockEnd - xLe0) / rootChord, 0, 1);
      const uOutEnd = clamp((noseTeOutX - noseLeOutX) / outChord, 0, 1);
      const camInEnd = 4.0 * wingCam * rootChord * uInEnd * (1 - uInEnd);
      const camOutEnd = 4.0 * wingCam * outChord * uOutEnd * (1 - uOutEnd);
      const noseOutZ = noseHalfW * Math.tan(dihedR);
      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold',
          le_in: [0, side * y0, 0.0005],
          te_in: [noseBlockEnd, side * y0, camInEnd + 0.0005],
          le_out: [noseLeOutX, side * noseHalfW, noseOutZ + 0.0004],
          te_out: [noseTeOutX, side * noseHalfW, noseOutZ + camOutEnd + 0.0004],
          layers: noseLayers, camber: wingCam * 0.35, elevRad: 0, span0: 0, span1: 0.26, side,
        });
        quads.push({ role: 'wing', le_in: [xLe0, side * y0, 0], te_in: [xTe0, side * y0, 0], le_out: [xLe1, side * y1, z1], te_out: [xTe1, side * y1, z1], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.02, span1: 0.48, side });
        quads.push({ role: 'wing', le_in: [xLe1, side * y1, z1], te_in: [xTe1, side * y1, z1], le_out: [xLe2, side * y2, z2], te_out: [xTe2, side * y2, z2], layers: outerL, camber: wingCam * 0.75, elevRad: elevDeg * DEG * 0.85, span0: 0.48, span1: 1.0, side });
      }
    }

    // Ventral V-keel, winglets / twin canted tails, and forward canards
    for (const side of [1, -1]) {
      if (keelH > 0.001) {
        const kNoseX = length * 0.05;
        const kTopY = side * y0 * 1.45;
        const qK = {
          role: 'keel', le_in: [kNoseX, kTopY, 0], te_in: [xTe0, kTopY, 0],
          le_out: [kNoseX + length * 0.14, side * 0.0004, -keelH * 0.30], te_out: [xTe0, side * 0.0004, -keelH],
          layers: Math.max(2, noseLayers * 0.55), camber: 0, elevRad: 0, span0: 0, span1: 0.05, side,
        };
        quads.push(qK);
        keelArea += 0.5 * quadArea(qK);
      }

      if (wingletH > 0.002) {
        const isV = p.family === 'f117' || p.family === 'f22';
        const isSR = p.family === 'sr71';
        const wy = isSR ? halfSpan * 0.47 : isV ? halfSpan * (p.family === 'f22' ? 0.24 : 0.20) : y2;
        const wz = wy * Math.tan(dihedR) + (isSR ? 0.005 : 0);
        const wxLe = isSR ? length * 0.70 : isV ? length * (p.family === 'f22' ? 0.71 : 0.66) : xLe2 + 0.24 * Math.max(0.022, xTe2 - xLe2);
        const wxTe = isSR ? length * 0.94 : isV ? length * 0.94 : xTe2;
        const dy = wingletH * Math.sin(cantR), dz = wingletH * Math.cos(cantR);
        const q = {
          role: 'winglet',
          le_in: [wxLe, side * wy, wz], te_in: [wxTe, side * wy, wz],
          le_out: [wxLe + wingletH * 0.52, side * (wy + dy), wz + dz], te_out: [wxTe + (isV ? 0.004 : 0), side * (wy + dy), wz + dz],
          layers: 1.3, camber: 0, elevRad: 0, span0: isSR ? 0.47 : isV ? 0.22 : 1.0, span1: isSR ? 0.47 : isV ? 0.35 : 1.0, side,
        };
        quads.push(q);
        wingletSideArea += quadArea(q) * Math.cos(cantR);
      }

      if (p.canard_ratio > 0.04) {
        const cs = halfSpan * clamp(p.canard_ratio, 0.05, ob.canard_ratio[1]) * 0.95;
        const cX0 = p.family === 'x29' ? length * 0.24 : p.family === 'typhoon' ? length * 0.14 : length * 0.04;
        const cLen = p.family === 'x29' ? length * 0.14 : length * 0.13;
        const q = {
          role: 'canard', le_in: [cX0, side * y0, 0.003], te_in: [cX0 + cLen, side * y0, 0.003],
          le_out: [cX0 + cs * 0.58, side * cs, 0.003 + cs * 0.10], te_out: [cX0 + cLen + cs * 0.14, side * cs, 0.003 + cs * 0.10],
          layers: 2.0, camber: 0.008, elevRad: elevDeg * DEG * 0.35, span0: 0.05, span1: 0.36, side,
        };
        quads.push(q);
        canardArea += quadArea(q);
      }
    }

    // Mass & CG accounting for multi-layer nose stack, keel, and exposed wing panels
    const sheetArea = sw * sl;
    massKg = sheetArea * (mat.gsm / 1000);
    const exposed = quads.filter((q) => q.role !== 'nose_fold').reduce((acc, q) => acc + quadArea(q), 0);
    const panelFrac = clamp(exposed / sheetArea, 0.18, 0.68);
    const foldFrac = Math.max(0.32, 1 - panelFrac);
    const keelFrac = keelH > 0.001 ? clamp(foldFrac * 0.16 * (keelH / 0.022), 0.02, foldFrac * 0.28) : 0;
    const noseFrac = Math.max(0.18, foldFrac - keelFrac);
    const noseCgX = p.family === 'x29'
      ? length * clamp(0.66 - 0.095 * p.nose_lock_layers, 0.22, 0.68)
      : p.family === 'f117'
      ? length * clamp(0.52 - 0.075 * p.nose_lock_layers, 0.18, 0.58)
      : p.family === 'b2'
      ? length * clamp(0.30 - 0.045 * p.nose_lock_layers, 0.14, 0.42)
      : length * clamp(0.14 + 0.07 * effNose - 0.022 * p.nose_lock_layers, 0.07, 0.24);

    let cx = noseFrac * noseCgX + keelFrac * (length * 0.42);
    let cz = noseFrac * (-0.35 * keelH) + keelFrac * (-0.55 * keelH);
    for (const q of quads) {
      if (q.role === 'nose_fold') continue;
      const w = panelFrac * (quadArea(q) / Math.max(1e-7, exposed));
      const c = quadCentroid(q);
      cx += w * c[0];
      cz += w * c[2];
    }
    cg = [cx, 0, cz];
    origamiReport = buildOrigamiReport(spec, mat, sheet, effNose, noseLm, halfSpan * 1000);
  } else {
    // Freeform 3D Sandbox (fuselage boom + cambered wing + optional T-tail + nose ballast)
    const s = spec.sandbox;
    const sb = PARAM_BOUNDS.sandbox;
    halfSpan = clamp(s.wingspan_mm, sb.wingspan_mm[0], sb.wingspan_mm[1]) / 2000;
    const cRoot = clamp(s.root_chord_mm, sb.root_chord_mm[0], sb.root_chord_mm[1]) / 1000;
    const cTip = clamp(s.tip_chord_mm, sb.tip_chord_mm[0], sb.tip_chord_mm[1]) / 1000;
    sweepDeg = clamp(s.sweep_deg, sb.sweep_deg[0], sb.sweep_deg[1]);
    dihedDeg = clamp(s.dihedral_deg, sb.dihedral_deg[0], sb.dihedral_deg[1]);
    elevDeg = clamp(s.elevator_deg, sb.elevator_deg[0], sb.elevator_deg[1]);
    wingCam = clamp(s.camber_pct, sb.camber_pct[0], sb.camber_pct[1]) / 100;
    const swR = sweepDeg * DEG, dhR = dihedDeg * DEG;
    const y0 = 0.0025, y1 = halfSpan * 0.5, y2 = halfSpan;
    xLe0 = 0; xLe1 = y1 * Math.tan(swR); xLe2 = y2 * Math.tan(swR);
    const c1 = 0.5 * (cRoot + cTip);
    xTe0 = cRoot; xTe1 = xLe1 + c1; xTe2 = xLe2 + cTip;
    z1 = y1 * Math.tan(dhR); z2 = y2 * Math.tan(dhR);
    const hasTail = s.tail_span_mm > 10;
    tailArm = hasTail ? Math.max(cRoot * 1.45, 0.21) : cRoot * 0.85;
    length = Math.max(cRoot, xLe2 + cTip, hasTail ? tailArm + 0.044 : 0);
    keelH = clamp(s.fin_height_mm, sb.fin_height_mm[0], sb.fin_height_mm[1]) / 1000;
    wingletH = clamp(s.winglet_height_mm, sb.winglet_height_mm[0], sb.winglet_height_mm[1]) / 1000;

    for (const side of [1, -1]) {
      quads.push({ role: 'wing', le_in: [0, side * y0, 0], te_in: [cRoot, side * y0, 0], le_out: [xLe1, side * y1, z1], te_out: [xTe1, side * y1, z1], layers: 2.2, camber: wingCam, elevRad: hasTail ? 0 : elevDeg * DEG, span0: 0.02, span1: 0.5, side });
      quads.push({ role: 'wing', le_in: [xLe1, side * y1, z1], te_in: [xTe1, side * y1, z1], le_out: [xLe2, side * y2, z2], te_out: [xTe2, side * y2, z2], layers: 1.5, camber: wingCam * 0.85, elevRad: hasTail ? 0 : elevDeg * DEG, span0: 0.5, span1: 1.0, side });
      quads.push({ role: 'keel', le_in: [-0.032, side * 0.0035, 0.0035], te_in: [length, side * 0.0018, 0.0018], le_out: [-0.022, side * 0.0022, -0.009], te_out: [length, side * 0.001, -0.004], layers: 3.0, camber: 0, elevRad: 0, span0: 0, span1: 0.02, side });
      if (wingletH > 0.002) {
        const q = { role: 'winglet', le_in: [xLe2, side * y2, z2], te_in: [xTe2, side * y2, z2], le_out: [xLe2 + wingletH * 0.4, side * y2, z2 + wingletH], te_out: [xTe2, side * y2, z2 + wingletH], layers: 1.5, camber: 0, elevRad: 0, span0: 1, span1: 1, side };
        quads.push(q);
        wingletSideArea += quadArea(q);
      }
      if (hasTail) {
        const ts = clamp(s.tail_span_mm, sb.tail_span_mm[0], sb.tail_span_mm[1]) / 2000;
        const tz = keelH > 0.01 ? keelH * 0.96 : 0.006;
        const q = { role: 'tail', le_in: [tailArm, side * 0.002, tz], te_in: [tailArm + 0.044, side * 0.002, tz], le_out: [tailArm + 0.01, side * ts, tz + 0.002], te_out: [tailArm + 0.044, side * ts, tz + 0.002], layers: 1.5, camber: 0, elevRad: elevDeg * DEG, span0: 0, span1: 0.3, side };
        quads.push(q);
        tailArea += quadArea(q);
      }
    }
    if (keelH > 0.002) {
      const q = { role: 'keel', le_in: [Math.max(0.03, length - 0.068), 0, 0], te_in: [length, 0, 0], le_out: [Math.max(0.05, length - 0.045), 0, keelH], te_out: [length, 0, keelH], layers: 2.2, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(q);
      keelArea = quadArea(q);
    }

    const arealDensity = mat.gsm / 1000;
    const surfMass = Math.max(0.002, quads.reduce((sum, q) => sum + quadArea(q) * arealDensity * q.layers, 0));
    const balKg = clamp(s.ballast_grams, sb.ballast_grams[0], sb.ballast_grams[1]) / 1000;
    massKg = surfMass + balKg;
    const bFrac = balKg / massKg;
    let cx = bFrac * (cRoot * clamp(s.ballast_x_pct, sb.ballast_x_pct[0], sb.ballast_x_pct[1]) / 100);
    for (const q of quads) {
      cx += (1 - bFrac) * (quadArea(q) * arealDensity * q.layers / surfMass) * quadCentroid(q)[0];
    }
    cg = [cx, 0, 0];
    noseLayers = 3.0;
    wingLayers = 1.85;
    origamiReport = buildOrigamiReport(spec, mat, sheet, 0.36, 'custom', halfSpan * 1000);
  }

  // Wing area, MAC, Neutral Point, and stability derivatives
  refArea = 0;
  let macNum = 0, npNum = 0;
  for (const q of quads) {
    if (q.role !== 'wing') continue;
    const a = quadArea(q);
    const cin = Math.abs(q.te_in[0] - q.le_in[0]);
    const cout = Math.abs(q.te_out[0] - q.le_out[0]);
    refArea += a;
    macNum += a * 0.5 * (cin + cout);
    npNum += a * 0.5 * ((q.le_in[0] + 0.25 * cin) + (q.le_out[0] + 0.25 * cout));
  }
  refArea = Math.max(0.006, refArea);
  mac = Math.max(0.042, macNum / refArea);
  const wingSpan = 2 * halfSpan;
  const ar = (wingSpan * wingSpan) / refArea;

  let npX = npNum / refArea + 0.015 * mac * Math.sin(Math.max(0, sweepDeg) * DEG) - 0.018 * mac * sawVal;
  if (canardArea > 0) npX -= (canardArea / refArea) * 0.35 * length;
  if (tailArea > 0) npX += (tailArea / refArea) * (tailArm - npX) * 0.85;
  if (spec.mode === 'origami' && (spec.origami.family === 'f117' || spec.origami.family === 'f22') && spec.origami.winglet_height_mm > 5) {
    npX += 0.045 * mac * Math.sin(spec.origami.winglet_cant_deg * DEG);
  }

  const cosDihed = Math.cos(dihedDeg * DEG);
  const clAlpha = clamp((2 * Math.PI * ar) / (2 + Math.sqrt(4 + ar * ar * (1 + Math.tan(sweepDeg * DEG) ** 2))) * 0.96 * cosDihed, 1.3, 5.4);
  const smFrac = (npX - cg[0]) / mac;
  const staticMarginPct = smFrac * 100;
  const cmAlpha = -clAlpha * smFrac;
  const elevR = elevDeg * DEG;
  const cl0 = 2.6 * wingCam - 0.58 * elevR;
  const cm0 = -0.75 * wingCam + 0.52 * elevR;
  const kvPolhamus = clamp(Math.PI * Math.pow(Math.sin(clamp(sweepDeg, 0, 76) * DEG), 1.35) * 0.92, 0.15, 3.1);
  const alphaStallRad = clamp(13.5 + 0.20 * Math.max(0, sweepDeg), 13.5, 27.5) * DEG;

  const vertArea = keelArea + wingletSideArea;
  const tailLever = Math.max(0.25 * length, length * 0.72 - cg[0]);
  let cnBeta = (vertArea / refArea) * (tailLever / wingSpan) * 0.62;
  if (vertArea < 0.0005) cnBeta -= 0.018;
  const clBeta = -(0.0068 * dihedDeg + 0.00045 * Math.max(0, sweepDeg));
  const cyBeta = -(0.12 + 1.45 * (vertArea / refArea));
  const cmQ = clamp(-1.8 - 4.5 * (tailArea / refArea), -15, -0.9);
  const clP = clamp(-0.28 - 0.04 * ar, -0.75, -0.18);
  const cnR = clamp(-0.015 - 0.42 * (vertArea / refArea), -0.35, -0.008);

  const trimAlphaRad = cmAlpha < -0.02 ? clamp(-cm0 / cmAlpha, 0.02, alphaStallRad * 0.82) : 6 * DEG;
  const clTrim = clamp(cl0 + clAlpha * trimAlphaRad + kvPolhamus * Math.sin(trimAlphaRad) ** 2 * Math.cos(trimAlphaRad), 0.16, 1.45);
  const trimSpeed = clamp(Math.sqrt((2 * massKg * GRAVITY) / (RHO * refArea * clTrim)), 2.8, 13.0);
  const reTrim = (trimSpeed * mac) / NU;

  const reBlend = clamp((reTrim - 3e4) / 9e4, 0, 1);
  const cf = (1.328 / Math.sqrt(Math.max(1e4, reTrim))) * (1 - reBlend) + (0.074 / Math.pow(Math.max(1e4, reTrim), 0.2)) * reBlend;
  const bluntBodyDrag = (spec.mode === 'origami' && spec.origami.family === 'shuttle') ? 0.028 : 0;
  const cd0 = clamp(
    cf * 2.35 +
      0.30 * (thickM * noseLayers * 1.4 * wingSpan * 0.32) / refArea +
      0.012 * (keelArea / refArea) +
      0.010 * (wingletSideArea / refArea) +
      0.036 * elevR * elevR +
      0.004 * sawVal +
      bluntBodyDrag +
      0.004,
    0.015,
    0.16,
  );
  const wingletBoost = 0.14 * clamp(wingletH / Math.max(0.03, halfSpan), 0, 0.35);
  const oswaldE = clamp(0.82 - 0.002 * Math.abs(Math.abs(sweepDeg) - 35) + wingletBoost, 0.56, 0.94);

  const derivs = {
    cl0, clAlpha, cm0, cmAlpha, cyBeta, clBeta, cnBeta, cmQ, clP, cnR,
    cd0, oswaldE, kvPolhamus, alphaStallRad, npX, staticMarginPct,
    trimAlphaDeg: trimAlphaRad / DEG, trimSpeed, reTrim,
  };

  // Wind-tunnel forces and cantilever root bending stress
  const wtAeroUndamaged = computeAeroCoefficients(derivs, ar, tunnelAlphaDeg * DEG, 1.0);
  const qWt = 0.5 * RHO * tunnelSpeed * tunnelSpeed;
  const rawLiftN = qWt * refArea * wtAeroUndamaged.cl;
  const weightN = massKg * GRAVITY;

  const rootMoment = Math.abs(0.5 * rawLiftN) * (halfSpan * 0.45);
  const tEff = thickM * Math.pow(Math.max(1, wingLayers), 0.68);
  const b2BlendStiff = (spec.mode === 'origami' && spec.origami.family === 'b2') ? 2.8 : 1.0;
  const iSec = (mac * 0.80 * Math.pow(tEff, 3) / 12) * (1 + 2.4 * (Math.abs(dihedDeg) / 18)) * b2BlendStiff;
  const stressPa = (2.4 * rootMoment * (0.5 * tEff)) / Math.max(1e-16, iSec);
  const stressRatio = clamp(stressPa / limitPa, 0, 2.5);

  let tipFlexM = (rootMoment * halfSpan * halfSpan) / (3.4 * youngsPa * Math.max(1e-16, iSec));
  if (mat.brittle) {
    tipFlexM = Math.min(tipFlexM, halfSpan * 0.055);
  } else {
    if (stressRatio >= 1.0) tipFlexM *= 1.75;
    tipFlexM = Math.min(tipFlexM, halfSpan * 0.38);
  }
  tipFlexM *= Math.sign(rawLiftN || 1);

  let failureMode = 'intact';
  if (stressRatio >= 1.0) failureMode = mat.brittle ? 'cracked' : 'buckled';
  else if (!mat.brittle && (Math.abs(tipFlexM) / wingSpan > 0.055 || stressRatio > 0.58)) failureMode = 'bending';

  const dmgFactor = failureMode === 'cracked' ? 0.52 : failureMode === 'buckled' ? 0.62 : 1.0;
  const wtAero = computeAeroCoefficients(derivs, ar, tunnelAlphaDeg * DEG, dmgFactor);
  const liftN = qWt * refArea * wtAero.cl;
  const dragN = qWt * refArea * wtAero.cd;
  const momentNm = qWt * refArea * mac * wtAero.cm;

  const launchMoment = 0.5 * weightN * 1.45 * (halfSpan * 0.45);
  const launchStressRatio = clamp(((2.4 * launchMoment * (0.5 * tEff)) / Math.max(1e-16, iSec)) / limitPa, 0, 2.5);
  const flightFailure = launchStressRatio >= 1.0 ? (mat.brittle ? 'cracked' : 'buckled') : 'intact';

  const ixx = Math.max(2e-6, massKg * (halfSpan * 0.36) ** 2);
  const iyy = Math.max(5e-6, massKg * (length * 0.28) ** 2);
  const izz = Math.max(6e-6, ixx + iyy);

  return {
    mat,
    quads,
    geom: { xLe0, xLe1, xLe2, xTe0, xTe1, xTe2, halfSpan, length, z1, z2, keelH, wingletH, cantR, wingCam, elevDeg, dihedDeg, sweepDeg, effNoseRatio, sawVal },
    mass: { massKg, cg, ixx, iyy, izz, mac, refArea, wingSpan, length, ar, sweepDeg, dihedDeg, noseLayers, wingLayers, thickM },
    derivs,
    tunnel: { liftN, dragN, weightN, momentNm, cl: wtAero.cl, cd: wtAero.cd, stressMPa: stressPa / 1e6, limitMPa: mat.limitMPa, stressRatio, tipFlexM, tipFlexMm: tipFlexM * 1000, failureMode, flightFailure, launchStressRatio },
    origamiReport,
  };
}

/** 6-DOF rigid-body flight trajectory integrator in right-handed FRD/NED coordinates. */
export function run6Dof(ir, v0, pitchDeg, rollDeg, z0Alt, pert, windFn, record) {
  const m = ir.mass, d = ir.derivs;
  const dmg = ir.tunnel.flightFailure === 'cracked' ? 0.48 : ir.tunnel.flightFailure === 'buckled' ? 0.58 : 1.0;
  let q = qFromEuler(rollDeg * DEG, pitchDeg * DEG, 0);
  const pos = [0, 0, -z0Alt];
  const vel = qRotate(q, [v0, 0, 0]);
  const w = [0, 0, 0];
  const mass = m.massKg * pert.mScale;
  const ixx = m.ixx * pert.mScale, iyy = m.iyy * pert.mScale, izz = m.izz * pert.mScale;
  const dt = 0.015;
  const samples = [];
  let t = 0, maxA = 0, tumbled = false;

  for (let step = 0; step < 500; step++) {
    const wi = windFn(t);
    const vb = qRotateInv(q, [vel[0] - wi[0], vel[1] - wi[1], vel[2] + wi[2]]);
    const spd = Math.max(0.25, norm3(vb));
    const alpha = Math.atan2(vb[2], Math.max(0.05, vb[0]));
    const beta = Math.asin(clamp(vb[1] / spd, -0.98, 0.98));
    maxA = Math.max(maxA, Math.abs(alpha / DEG));

    if (qRotate(q, [0, 0, 1])[2] < -0.20 || Math.abs(w[0]) > 14 || Math.abs(w[1]) > 12 || Math.abs(w[2]) > 12) {
      tumbled = true;
    }
    if (record && step % 3 === 0) {
      samples.push({ t, x: pos[0], y: pos[1], z: Math.max(0, -pos[2]), q: [...q] });
    }

    const qDyn = 0.5 * RHO * spd * spd;
    const aEff = alpha + pert.elevBias * 0.25;
    const { cl, cd, stallBlend } = computeAeroCoefficients(d, m.ar, aEff, dmg);

    const fNed = qRotate(q, [
      qDyn * m.refArea * (cl * Math.sin(alpha) - cd * Math.cos(alpha)),
      qDyn * m.refArea * (d.cyBeta * beta),
      qDyn * m.refArea * (-cl * Math.cos(alpha) - cd * Math.sin(alpha)),
    ]);

    const ph = (w[0] * m.wingSpan) / (2 * spd);
    const qh = (w[1] * m.mac) / (2 * spd);
    const rh = (w[2] * m.wingSpan) / (2 * spd);
    const cm =
      (d.cm0 + (d.cmAlpha + pert.cgShift * d.clAlpha) * aEff + 0.45 * pert.elevBias) * stallBlend -
      (1 - stallBlend) * 0.25 * Math.sin(aEff) +
      d.cmQ * qh;
    const lM = qDyn * m.refArea * m.wingSpan * (d.clBeta * beta + d.clP * ph + pert.rollBias + (dmg < 1 ? 0.015 : 0));
    const mM = qDyn * m.refArea * m.mac * cm;
    const nM = qDyn * m.refArea * m.wingSpan * (d.cnBeta * beta + d.cnR * rh + pert.yawBias);

    w[0] = clamp(w[0] + ((lM - (izz - iyy) * w[1] * w[2]) / ixx) * dt, -20, 20);
    w[1] = clamp(w[1] + ((mM - (ixx - izz) * w[2] * w[0]) / iyy) * dt, -20, 20);
    w[2] = clamp(w[2] + ((nM - (iyy - ixx) * w[0] * w[1]) / izz) * dt, -20, 20);

    const [pR, qR, rR] = w;
    const [qx, qy, qz, qw] = q;
    q = qNorm([
      qx + 0.5 * (qw * pR + qy * rR - qz * qR) * dt,
      qy + 0.5 * (qw * qR + qz * pR - qx * rR) * dt,
      qz + 0.5 * (qw * rR + qx * qR - qy * pR) * dt,
      qw + 0.5 * (-qx * pR - qy * qR - qz * rR) * dt,
    ]);

    vel[0] += (fNed[0] / mass) * dt;
    vel[1] += (fNed[1] / mass) * dt;
    vel[2] += (fNed[2] / mass + GRAVITY) * dt;
    pos[0] += vel[0] * dt;
    pos[1] += vel[1] * dt;
    pos[2] += vel[2] * dt;
    t += dt;

    if (pos[2] >= 0) {
      if (record) samples.push({ t, x: pos[0], y: pos[1], z: 0, q: [...q] });
      break;
    }
  }

  const range = Math.max(0, pos[0]);
  return { samples, range, drift: Math.abs(pos[1]), time: t, maxA, tumbled, dived: t < 0.75 && range < 3.5 };
}

/** Run the complete 6-chamber flight test matrix, uncertainty bounds, and deterministic Flight Coach. */
export function evaluateAll(spec, wtSpeed, wtAlphaDeg) {
  const ir = compileAirframe(spec, wtSpeed, wtAlphaDeg);
  const d = ir.derivs;
  const z0 = 1.65;
  const vL = clamp(d.trimSpeed * 1.15, 4.2, 8.5);
  const zp = { cgShift: 0, rollBias: 0, yawBias: 0, elevBias: 0, mScale: 1 };

  const calm = run6Dof(ir, vL, -2.5, 0, z0, zp, () => [0, 0, 0], true);
  const effLd = clamp(calm.range / z0, 0.5, 22);
  const calmS = clamp((calm.range / 12.5) * 80 + (effLd / 7.5) * 20, 0, 100) * (calm.tumbled ? 0.35 : 1);

  const head = run6Dof(ir, vL, -4.0, 0, z0, zp, () => [-2.3, 0, 0], true);
  const headS = clamp((head.range / 6.2) * 75 + (head.maxA < 22 ? 25 : 5), 0, 100) * (head.tumbled || head.dived ? 0.35 : 1);

  const tail = run6Dof(ir, vL, -1.5, 0, z0, zp, () => [2.0, 0, 0], true);
  const tailS = clamp((tail.range / 11.5) * 75 + (tail.time / 2.2) * 25, 0, 100) * (tail.tumbled || tail.dived ? 0.4 : 1);

  const cross = run6Dof(ir, vL, -2.5, 0, z0, zp, (t) => [0, 1.2 + (t > 0.35 && t < 0.85 ? 2.0 : 0), 0], true);
  let crossS = clamp((cross.range / 8.5) * 45 + (1 - Math.min(1, (cross.drift / Math.max(1.5, cross.range)) / 0.7)) * 55, 0, 100);
  if (d.cnBeta <= 0.004) crossS = Math.min(crossS, 32);
  if (cross.tumbled) crossS *= 0.35;

  const turn = run6Dof(ir, vL, -1.0, 22, z0, zp, () => [0, 0, 0], true);
  const fast = run6Dof(ir, vL * 1.28, -5.0, -4, z0, zp, () => [0, 0, 0], true);
  const slow = run6Dof(ir, Math.max(3.5, vL * 0.75), 1.0, 4, z0, zp, () => [0, 0, 0], true);
  const envPass = [turn, fast, slow].filter((r) => !r.tumbled && !r.dived && r.range > 4.2).length;
  const avgEnv = (turn.range + fast.range + slow.range) / 3;
  const envS = clamp((envPass / 3) * 65 + Math.min(1, avgEnv / 9.5) * 35, 0, 100);

  let tolPass = 0;
  const tolTrajs = [];
  for (let k = 0; k < 16; k++) {
    const u1 = (((k * 7 + 3) % 16) / 15) * 2 - 1;
    const u2 = (((k * 11 + 5) % 16) / 15) * 2 - 1;
    const u3 = (((k * 13 + 1) % 16) / 15) * 2 - 1;
    const r = run6Dof(
      ir,
      vL,
      -2.5,
      0,
      z0,
      { cgShift: u1 * 0.02, rollBias: u2 * 0.0024, yawBias: u3 * 0.0014, elevBias: (u2 * 1.5) * DEG, mScale: 1 + u3 * 0.035 },
      () => [0, 0, 0],
      k < 5,
    );
    if (!r.tumbled && !r.dived && r.range > 4.5 && r.drift < 4.5) tolPass++;
    if (k < 5) tolTrajs.push(r.samples);
  }
  const tolPct = (tolPass / 16) * 100;

  const pitchS = d.staticMarginPct > 2.0 && d.cmAlpha < -0.04;
  const yawS = d.cnBeta > 0.008;
  const rollS = d.clBeta < -0.005;
  const stOf = (sc) => (sc >= 70 ? 'pass' : sc >= 42 ? 'warn' : 'fail');

  const chambers = [
    { id: 'calm_glide', title: 'Calm Glide', sub: 'Zero wind · Indoor 3D', status: stOf(calmS), score: calmS, m1: `${calm.range.toFixed(1)} m`, m2: `L/D ${effLd.toFixed(1)}`, wind: [0, 0], trajs: [calm.samples] },
    { id: 'headwind', title: 'Headwind', sub: '2.3 m/s opposing wind', status: stOf(headS), score: headS, m1: `${head.range.toFixed(1)} m`, m2: `α ${head.maxA.toFixed(0)}°`, wind: [-2.3, 0], trajs: [head.samples] },
    { id: 'tailwind', title: 'Tailwind', sub: '2.0 m/s following wind', status: stOf(tailS), score: tailS, m1: `${tail.range.toFixed(1)} m`, m2: `${tail.time.toFixed(1)}s`, wind: [2.0, 0], trajs: [tail.samples] },
    { id: 'crosswind_gust', title: 'Crosswind & Gust', sub: '1.2 + 2.0 m/s side gust', status: stOf(crossS), score: crossS, m1: `${cross.drift.toFixed(1)} m drift`, m2: `Cnβ ${d.cnBeta >= 0 ? '+' : ''}${d.cnBeta.toFixed(3)}`, wind: [0, 2.2], trajs: [cross.samples] },
    { id: 'launch_turn', title: 'Launch & Turn', sub: '22° bank · fast/slow', status: stOf(envS), score: envS, m1: `${envPass}/3 clean`, m2: `Avg ${avgEnv.toFixed(1)} m`, wind: [0, 0], trajs: [turn.samples, fast.samples, slow.samples] },
    { id: 'build_tolerance', title: 'Build Tolerance', sub: '16× Monte Carlo builds', status: stOf(tolPct), score: tolPct, m1: `${Math.round(tolPct)}% pass`, m2: ir.tunnel.flightFailure, wind: [0, 0], trajs: tolTrajs },
  ];

  let overall = clamp(0.24 * calmS + 0.16 * headS + 0.12 * tailS + 0.18 * crossS + 0.14 * envS + 0.16 * tolPct, 0, 100);
  if (ir.tunnel.flightFailure !== 'intact') overall *= 0.65;

  // Honest regime-aware simulation uncertainty bounds
  const maxA = Math.max(calm.maxA, head.maxA, cross.maxA, Math.abs(wtAlphaDeg));
  let liftE = 7, dragE = 11;
  const drivers = [];
  if (d.reTrim < 4.5e4) {
    liftE += 3; dragE += 5;
    drivers.push(`Low Re (${Math.round(d.reTrim / 1000)}k): laminar separation adds viscous uncertainty.`);
  } else {
    drivers.push(`Attached thin-wing regime (Re ≈ ${Math.round(d.reTrim / 1000)}k): VLM + Polhamus calibrated.`);
  }
  if (maxA > 22) {
    liftE += 15; dragE += 20;
    drivers.push(`Deep stall / vortex burst (α = ${maxA.toFixed(0)}°): separated flow exceeds potential flow.`);
  }
  if (ir.tunnel.failureMode === 'cracked') {
    liftE += 14; dragE += 18;
    drivers.push(`Brittle ${ir.mat.name} cracked at root crease — fractured aerodynamics are highly nonlinear.`);
  } else if (ir.tunnel.failureMode === 'buckled' || ir.tunnel.failureMode === 'bending') {
    liftE += 8; dragE += 10;
    drivers.push(`Aeroelastic flex (${Math.abs(ir.tunnel.tipFlexMm).toFixed(1)} mm) alters effective dihedral & camber.`);
  }
  const rangeE = Math.min(45, 0.55 * liftE + 0.65 * dragE);
  const tier = (rangeE <= 13.5 && maxA < 17 && ir.tunnel.failureMode === 'intact') ? 'high' : (rangeE <= 23 && maxA < 24) ? 'moderate' : 'low';

  // Deterministic Flight Coach recommendations
  const coach = [];
  const isO = spec.mode === 'origami';
  if (ir.tunnel.failureMode === 'cracked') {
    coach.push({
      severity: 'fail',
      title: `Wing Root Cracked (${ir.mat.name})`,
      body: `Peak stress (${ir.tunnel.stressMPa.toFixed(1)} MPa) exceeded brittle fracture limit (${ir.tunnel.limitMPa} MPa). Switch to ductile paper or thicken root chord.`,
      fix: { label: 'Switch to Crisp 120 gsm Paper', apply: (s) => { s.paper.material = 'heavy120'; } },
    });
  } else if (ir.tunnel.failureMode === 'buckled') {
    coach.push({
      severity: 'fail',
      title: `Crease Buckled (${ir.mat.name})`,
      body: `Flimsy wings folded upward (${Math.abs(ir.tunnel.tipFlexMm).toFixed(1)} mm flex) under aerodynamic load. Use stiffer paper or add winglets.`,
      fix: { label: 'Upgrade to 120 gsm Paper', apply: (s) => { s.paper.material = 'heavy120'; } },
    });
  }
  if (isO && spec.origami.family === 'b2' && !yawS) {
    coach.push({
      severity: 'fail',
      title: 'Tailless B-2 Yaw Instability (FBW)',
      body: `Zero keel gives Cnβ = ${d.cnBeta.toFixed(3)} (unstable without split-drag rudders). Origami blueprint remains foldable.`,
      fix: { label: 'Stabilize B-2 (Tip Fins + Reflex)', apply: (s) => { s.origami.nose_lock_layers = Math.min(4, s.origami.nose_lock_layers + 1); s.origami.winglet_height_mm = 11; s.origami.dihedral_deg += 4; s.origami.elevator_deg += 3.5; } },
    });
  } else if (isO && spec.origami.family === 'f117' && !pitchS) {
    coach.push({
      severity: 'fail',
      title: 'F-117 Relaxed Pitch (FBW)',
      body: `Static margin is ${d.staticMarginPct.toFixed(1)}% (aft CG like the real jet). Origami blueprint remains foldable.`,
      fix: { label: 'Stabilize F-117 (+2 Nose Locks + Reflex)', apply: (s) => { s.origami.nose_lock_layers = Math.min(4, s.origami.nose_lock_layers + 2); s.origami.keel_depth_mm = 14; s.origami.dihedral_deg += 5; s.origami.elevator_deg += 3.5; } },
    });
  } else if (isO && spec.origami.family === 'x29' && !pitchS) {
    coach.push({
      severity: 'fail',
      title: 'X-29 Forward-Sweep Instability (FBW)',
      body: `Static margin is ${d.staticMarginPct.toFixed(1)}% (forward-swept wings + canards shift AC ahead of CG). Origami blueprint remains foldable.`,
      fix: { label: 'Stabilize X-29 (+2 Nose Locks + Trim)', apply: (s) => { s.origami.nose_lock_layers = Math.min(4, s.origami.nose_lock_layers + 2); s.origami.dihedral_deg = Math.max(5, s.origami.dihedral_deg + 3); s.origami.elevator_deg += 3.5; } },
    });
  } else if (!pitchS) {
    coach.push({
      severity: 'fail',
      title: `Pitch Unstable (SM ${d.staticMarginPct.toFixed(1)}%)`,
      body: 'CG is too far aft relative to the Neutral Point.',
      fix: isO ? { label: 'Add +1 Nose Lock Layer', apply: (s) => { s.origami.nose_lock_layers = Math.min(4, s.origami.nose_lock_layers + 1); s.origami.elevator_deg += 1.5; } } : null,
    });
  }
  if (!yawS && !(isO && spec.origami.family === 'b2')) {
    coach.push({
      severity: 'fail',
      title: `Weak Yaw Stability (Cnβ ${d.cnBeta.toFixed(3)})`,
      body: 'Add vertical keel depth or upturned wingtips behind CG.',
      fix: {
        label: 'Add 14 mm Winglets',
        apply: (s) => {
          if (s.mode === 'origami') {
            s.origami.winglet_height_mm = 14;
            s.origami.keel_depth_mm = Math.max(16, s.origami.keel_depth_mm);
          } else {
            s.sandbox.fin_height_mm = 24;
          }
        },
      },
    });
  }
  if (coach.length === 0) {
    coach.push({
      severity: 'pass',
      title: 'Balanced Trim & Intact Structure',
      body: `SM +${d.staticMarginPct.toFixed(1)}%, Cnβ +${d.cnBeta.toFixed(3)}, ${Math.round(tolPct)}% build tolerance pass rate.`,
      fix: null,
    });
  }

  return {
    ir,
    overall,
    calmRange: calm.range,
    glideRatio: effLd,
    tolPct,
    eigen: { pitchS, yawS, rollS, fbwUnstable: !pitchS || !yawS },
    bounds: { tier, label: `±${Math.round(rangeE)}% est.`, liftE, dragE, rangeE, drivers },
    chambers,
    coach,
  };
}
