/**
 * Aerodynamics, structural mechanics, 6-DOF flight integration, and 6-chamber
 * evaluation suite. Uses one shared aerodynamic model across both Wind Tunnel
 * analysis and 6-DOF trajectory simulation.
 */

import { clamp, norm3, quadArea, quadCentroid, qFromEuler, qNorm, qRotate, qRotateInv } from './math.js?v=20261229-06';
import { DEG, getMaterial, getSheet, GRAVITY, NU, PARAM_BOUNDS, RHO } from './config.js?v=20261229-06';
import { buildOrigamiReport, snapLandmark } from './origami.js?v=20261229-06';

/**
 * Shared thin-wing aerodynamic force coefficients (3D VLM or analytical linear lift +
 * Polhamus leading-edge vortex suction + viscous polar growth + Wieselsberger ground effect
 * + smooth logistic post-stall blend).
 */
function computeAeroCoefficients(derivs, aspectRatio, alphaRad, damageFactor, groundEffectFactor = 1.0) {
  const stallBlend = 1 / (1 + Math.exp((Math.abs(alphaRad) - derivs.alphaStallRad) / 0.11));
  const geLiftBoost = 1 + 0.12 * (1 - groundEffectFactor);
  const clPotential = (derivs.cl0 + derivs.clAlpha * alphaRad) * geLiftBoost;
  const clVortex = derivs.kvPolhamus * Math.sin(alphaRad) * Math.abs(Math.sin(alphaRad)) * Math.cos(alphaRad);

  const clRaw = stallBlend * (clPotential + clVortex) + (1 - stallBlend) * (1.65 * Math.sin(2 * alphaRad));
  const cl = clRaw * damageFactor;

  const inducedTerm = ((clPotential * clPotential) / (Math.PI * aspectRatio * derivs.oswaldE)) * groundEffectFactor;
  const viscousPolar = (derivs.viscousPolarQuad || 0) * alphaRad * alphaRad;
  const cdAttached =
    derivs.cd0 +
    viscousPolar +
    inducedTerm +
    Math.abs(clVortex) * Math.min(2.5, Math.abs(Math.tan(alphaRad)));
  const cdStalled = derivs.cd0 + 1.85 * Math.sin(alphaRad) ** 2;
  const cd = clamp((stallBlend * cdAttached + (1 - stallBlend) * cdStalled) * (damageFactor < 1 ? 1.45 : 1.0), 0.012, 2.2);

  const cm = (derivs.cm0 + derivs.cmAlpha * alphaRad) * stallBlend - (1 - stallBlend) * 0.25 * Math.sin(alphaRad);
  return { cl, cd, cm, stallBlend };
}

/**
 * Compile an aircraft specification into 3D folded-layer panel geometry, mass/inertia
 * properties, stability derivatives (fast analytical or refined Tier-1 3D VLM + 2D Viscous BL),
 * wind-tunnel structural loads, and origami report.
 */
export function compileAirframe(spec, tunnelSpeed, tunnelAlphaDeg, tier1Aero = null) {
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
    const tanD = Math.tan(dihedR);
    const zDihed = (yAbs) => yAbs * tanD;
    keelH = clamp(p.keel_depth_mm, ob.keel_depth_mm[0], ob.keel_depth_mm[1]) / 1000;
    wingletH = clamp(p.winglet_height_mm, ob.winglet_height_mm[0], ob.winglet_height_mm[1]) / 1000;
    cantR = clamp(p.winglet_cant_deg, ob.winglet_cant_deg[0], ob.winglet_cant_deg[1]) * DEG;
    const lockShort = p.nose_lock_layers * 0.015;
    sawVal = clamp(p.trailing_sawtooth, ob.trailing_sawtooth[0], ob.trailing_sawtooth[1]);
    const spanRatio = clamp(p.wing_span_ratio, ob.wing_span_ratio[0], ob.wing_span_ratio[1]);

    // Landscape orientation for wide B-2 flying wing; portrait for standard, delta, and forward-swept silhouettes
    let targetLen;
    if (p.family === 'b2') {
      halfSpan = clamp(0.5 * sl * spanRatio, 0.06, 0.145);
      // Authentic ~2.4:1 span-to-length B-2A Spirit flying-wing proportion
      targetLen = clamp((halfSpan * 2) / 2.38, 0.095, 0.142);
    } else if (p.family === 'f117' || p.family === 'f22' || p.family === 'typhoon' || p.family === 'x29') {
      targetLen = clamp(sl * (0.82 - lockShort), 0.17, 0.26);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else if (p.family === 'sr71') {
      targetLen = clamp(sl * (0.88 - lockShort), 0.18, 0.275);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else if (p.family === 'shuttle') {
      targetLen = clamp(sl * (0.80 - lockShort), 0.16, 0.255);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else if (p.family === 'floater') {
      targetLen = clamp(sl * (0.76 - lockShort), 0.15, 0.25);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    } else {
      targetLen = clamp(sl * (0.94 - lockShort - 0.08 * effNose), 0.16, 0.285);
      halfSpan = clamp(0.5 * sw * spanRatio, 0.038, 0.105);
    }

    // Run origami polygon-layer simulation first so 3D length, mass, and CG match physical folded paper exactly
    origamiReport = buildOrigamiReport(spec, mat, sheet, effNose, noseLm, halfSpan * 1000, {
      lengthMm: targetLen * 1000,
      halfSpanMm: halfSpan * 1000,
      sweepDeg,
      dihedDeg,
      elevDeg,
      wingCam,
      effNoseRatio,
      sawVal,
    });
    length = origamiReport.final_dims_mm.lengthMm > 30
      ? clamp(origamiReport.final_dims_mm.lengthMm / 1000, 0.085, 0.295)
      : targetLen;

    const y0 = 0.0022, y1 = halfSpan * 0.48, y2 = halfSpan;
    const yRoot = keelH > 0.001 ? y0 : 0;
    noseLayers = (p.family === 'f117' || p.family === 'x29')
      ? 2.0 + p.nose_lock_layers * 2.2
      : p.family === 'b2'
      ? 2.2 + p.nose_lock_layers * 1.8
      : 3.5 + 3.0 * effNose + p.nose_lock_layers * 2.4;
    const innerL = Math.min(6, 2.0 + 2.2 * effNose + 0.55 * p.nose_lock_layers);
    const outerL = 1.0;
    wingLayers = 0.5 * (innerL + outerL);

    if (p.family === 'b2') {
      // B-2A Spirit: straight 33° swept leading edge + 4-segment per-side parallel ±33° double-W sawtooth TE
      const b2SweepR = Math.max(15 * DEG, sweepR);
      const tanS = Math.tan(b2SweepR);
      xLe0 = 0;
      const yA = halfSpan * 0.18, yB = halfSpan * 0.36, yC = halfSpan * 0.54, yD = halfSpan;
      const xLeA = yA * tanS, xLeB = yB * tanS, xLeC = yC * tanS, xLeD = yD * tanS;
      const zA = zDihed(yA), zB = zDihed(yB), zC = zDihed(yC), zD = zDihed(yD);

      // Wingtips trail furthest aft; inner 4 segments zigzag strictly parallel to ±sweep angle
      const tipChord = Math.max(0.022, length * 0.23);
      const xTeD = xLeD + tipChord;
      const xTeC_saw = Math.max(xLeC + 0.024, xTeD - (yD - yC) * tanS);
      const xTeB_saw = Math.max(xLeB + 0.028, xTeC_saw + (yC - yB) * tanS * 1.08);
      const xTeA_saw = Math.max(xLeA + 0.026, xTeB_saw - (yB - yA) * tanS * 1.05);
      const xTe0_saw = Math.max(0.045, xTeA_saw + (yA - yRoot) * tanS * 1.15);

      const xTePlain = Math.max(xLeD + 0.022, length * 0.88);
      const lerp = (a, b) => a + (b - a) * sawVal;
      const xTeRoot = lerp(xTePlain, xTe0_saw);
      const xTeA = lerp(xTePlain, xTeA_saw);
      const xTeB = lerp(xTePlain, xTeB_saw);
      const xTeC = lerp(xTePlain, xTeC_saw);
      const xTeTip = lerp(xTePlain, xTeD);
      xLe1 = xLeB; xLe2 = xLeD; xTe0 = xTeRoot; xTe1 = xTeB; xTe2 = xTeTip; z1 = zB; z2 = zD;

      const canopyPeakX = xTeRoot * 0.36;
      const canopyPeakZ = 0.0065;
      const yLeMid = yA * 0.50;
      const xLeMid = xLeA * 0.50;
      const xShMid = xLeA + (xTeA - xLeA) * 0.38;

      for (const side of [1, -1]) {
        // Continuous wing-flush 2-stage conical cockpit canopy matching Origami Step "Raise 3D Cockpit Bump"
        quads.push({
          role: 'nose_fold', conformWing: true,
          le_in: [xLe0, 0, 0], te_in: [canopyPeakX, 0, canopyPeakZ],
          le_out: [xLeMid, side * yLeMid, zDihed(yLeMid)], te_out: [xShMid, side * yA, zA],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.18, side,
        });
        quads.push({
          role: 'nose_fold', conformWing: true,
          le_in: [canopyPeakX, 0, canopyPeakZ], te_in: [xTeRoot * 0.96, 0, 0],
          le_out: [xShMid, side * yA, zA], te_out: [xTeA * 0.97, side * yA, zA],
          layers: Math.max(1.6, noseLayers * 0.72), camber: 0, elevRad: 0, span0: 0, span1: 0.18, side,
        });
        // 4 wing segments tracing the exact double-W sawtooth trailing edge
        quads.push({ role: 'wing', le_in: [xLe0, side * yRoot, zDihed(yRoot)], te_in: [xTeRoot, side * yRoot, zDihed(yRoot)], le_out: [xLeA, side * yA, zA], te_out: [xTeA, side * yA, zA], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.0, span1: 0.18, side });
        quads.push({ role: 'wing', le_in: [xLeA, side * yA, zA], te_in: [xTeA, side * yA, zA], le_out: [xLeB, side * yB, zB], te_out: [xTeB, side * yB, zB], layers: Math.max(1.8, innerL * 0.8), camber: wingCam * 0.9, elevRad: elevDeg * DEG, span0: 0.18, span1: 0.36, side });
        quads.push({ role: 'wing', le_in: [xLeB, side * yB, zB], te_in: [xTeB, side * yB, zB], le_out: [xLeC, side * yC, zC], te_out: [xTeC, side * yC, zC], layers: Math.max(1.3, innerL * 0.55), camber: wingCam * 0.75, elevRad: elevDeg * DEG, span0: 0.36, span1: 0.54, side });
        quads.push({ role: 'wing', le_in: [xLeC, side * yC, zC], te_in: [xTeC, side * yC, zC], le_out: [xLeD, side * yD, zD], te_out: [xTeTip, side * yD, zD], layers: outerL, camber: wingCam * 0.6, elevRad: elevDeg * DEG * 0.9, span0: 0.54, span1: 1.0, side });
      }
    } else if (p.family === 'f117') {
      // F-117A Nighthawk: watertight stealth pyramid facets, 67.5° arrow LE, deep W-chevron TE & butterfly V-tail
      const f117SweepR = Math.max(35 * DEG, sweepR);
      xLe0 = 0;
      const yA = halfSpan * 0.22, yB = halfSpan * 0.58, yC = halfSpan;
      const xLeA = Math.min(yA * Math.tan(f117SweepR), length * 0.30);
      const xLeB = Math.min(yB * Math.tan(f117SweepR), length * 0.62);
      const xLeC = Math.min(yC * Math.tan(f117SweepR), length * 0.88);
      const zA = zDihed(yA), zB = zDihed(yB), zC = zDihed(yC);
      xLe1 = xLeB; xLe2 = xLeC;
      xTe0 = length * (0.94 + 0.04 * sawVal);
      const xTeA = length * (0.92 - 0.19 * sawVal);
      const xTeB = Math.max(xLeB + 0.036, length * (0.92 + 0.04 * sawVal));
      const xTeC = Math.max(xLeC + 0.018, length * (0.90 - 0.05 * sawVal));
      xTe1 = xTeB; xTe2 = xTeC; z1 = zB; z2 = zC;

      const s0 = [0, 0, 0];
      const s1 = [length * 0.34, 0, 0.017];
      const s2 = [length * 0.62, 0, 0.013];
      const s3 = [xTe0 * 0.98, 0, 0];
      for (const side of [1, -1]) {
        // 4 watertight shared-vertex triangular/diamond dorsal stealth facets resting flush on the wing
        const p0 = [xLeA * 0.52, side * yA * 0.52, zDihed(yA * 0.52)];
        const p1 = [xLeA, side * yA, zA];
        const p2 = [length * 0.56, side * yA * 1.18, zDihed(yA * 1.18)];
        const p3 = [xTeA * 0.98, side * yA, zA];
        const p4 = [xLeB * 0.70, side * yB * 0.60, zDihed(yB * 0.60)];
        const p5 = [length * 0.60, side * yB * 0.62, zDihed(yB * 0.62)];
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: s0, te_in: s1, le_out: p0, te_out: p1,
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.22, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: s1, te_in: s2, le_out: p1, te_out: p2,
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.26, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: s2, te_in: s3, le_out: p2, te_out: p3,
          layers: Math.max(1.5, noseLayers * 0.75), camber: 0, elevRad: 0, span0: 0, span1: 0.26, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: p1, te_in: p2, le_out: p4, te_out: p5,
          layers: Math.max(1.4, noseLayers * 0.65), camber: 0, elevRad: 0, span0: 0.22, span1: 0.36, side,
        });
        // 3 planar faceted wing panels tracing the W-chevron planform
        quads.push({ role: 'wing', faceted: true, le_in: [xLe0, side * yRoot, zDihed(yRoot)], te_in: [xTe0, side * yRoot, zDihed(yRoot)], le_out: [xLeA, side * yA, zA], te_out: [xTeA, side * yA, zA], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.0, span1: 0.22, side });
        quads.push({ role: 'wing', faceted: true, le_in: [xLeA, side * yA, zA], te_in: [xTeA, side * yA, zA], le_out: [xLeB, side * yB, zB], te_out: [xTeB, side * yB, zB], layers: Math.max(1.4, innerL * 0.72), camber: wingCam * 0.8, elevRad: elevDeg * DEG, span0: 0.22, span1: 0.58, side });
        quads.push({ role: 'wing', faceted: true, le_in: [xLeB, side * yB, zB], te_in: [xTeB, side * yB, zB], le_out: [xLeC, side * yC, zC], te_out: [xTeC, side * yC, zC], layers: outerL, camber: wingCam * 0.6, elevRad: elevDeg * DEG, span0: 0.58, span1: 1.0, side });
      }
    } else if (p.family === 'f22') {
      // F-22A Raptor: chine forebody + 42° clipped diamond wings (-17° outer TE) + aft boom deck + stabilators
      const f22SweepR = Math.max(15 * DEG, sweepR);
      xLe0 = length * 0.22;
      const yIn = halfSpan * 0.24, yTip = halfSpan;
      const xLeIn = xLe0 + yIn * Math.tan(f22SweepR) * 0.55;
      const xLeTip = Math.min(xLeIn + (yTip - yIn) * Math.tan(f22SweepR), length * 0.72);
      const xTeIn = length * 0.76;
      const xTeBoom = length * 0.96;
      const xTeTip = Math.max(xLeTip + 0.024, xTeIn - (yTip - yIn) * Math.tan(17 * DEG));
      const zIn = zDihed(yIn), zTip = zDihed(yTip);
      xLe1 = xLeIn; xLe2 = xLeTip; xTe0 = xTeBoom; xTe1 = xTeIn; xTe2 = xTeTip; z1 = zIn; z2 = zTip;

      for (const side of [1, -1]) {
        // Watertight dorsal chined cockpit spine flush along (yIn, zIn)
        quads.push({
          role: 'nose_fold',
          le_in: [0, 0, 0], te_in: [length * 0.30, 0, 0.009],
          le_out: [xLe0, side * yIn, zIn], te_out: [length * 0.44, side * yIn, zIn],
          layers: noseLayers, camber: 0.004, elevRad: 0, span0: 0, span1: 0.24, side,
        });
        quads.push({
          role: 'nose_fold',
          le_in: [length * 0.30, 0, 0.009], te_in: [length * 0.95, 0, 0.002],
          le_out: [length * 0.44, side * yIn, zIn], te_out: [length * 0.95, side * yIn, zIn],
          layers: Math.max(1.8, noseLayers * 0.78), camber: 0.002, elevRad: 0, span0: 0, span1: 0.24, side,
        });
        // Inner fuselage/boom deck + outer 42° clipped-diamond main wing
        quads.push({ role: 'wing', le_in: [0, side * yRoot, zDihed(yRoot)], te_in: [xTeBoom, side * yRoot, zDihed(yRoot)], le_out: [xLe0, side * yIn, zIn], te_out: [xTeBoom, side * yIn, zIn], layers: innerL, camber: wingCam * 0.45, elevRad: 0, span0: 0.0, span1: 0.24, side });
        quads.push({ role: 'wing', le_in: [xLe0, side * yIn, zIn], te_in: [xTeIn, side * yIn, zIn], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: innerL * 0.7, camber: wingCam, elevRad: elevDeg * DEG * 0.45, span0: 0.24, span1: 1.0, side });

        const stY0 = yIn, stY1 = halfSpan * 0.64;
        const stLe0 = length * 0.78, stLe1 = Math.min(length * 0.94, stLe0 + (stY1 - stY0) * Math.tan(42 * DEG));
        const stTe0 = length * 0.96, stTe1 = Math.max(stLe1 + 0.016, length * 0.95);
        const qSt = { role: 'tail', le_in: [stLe0, side * stY0, zDihed(stY0)], te_in: [stTe0, side * stY0, zDihed(stY0)], le_out: [stLe1, side * stY1, zDihed(stY1)], te_out: [stTe1, side * stY1, zDihed(stY1)], layers: 1.4, camber: 0, elevRad: elevDeg * DEG, span0: 0.24, span1: 0.64, side };
        quads.push(qSt);
        tailArea += quadArea(qSt);
        tailArm = length * 0.87;
      }
    } else if (p.family === 'sr71') {
      // SR-71 Blackbird: needle nose with blended fuselage chines + 60° delta wings + flush twin J58 nacelles + inward-canted rudders
      const srSweepR = Math.max(28 * DEG, sweepR);
      xLe0 = length * 0.34;
      const yChine = halfSpan * 0.16, yNac = halfSpan * 0.47, yTip = halfSpan;
      const xLeNac = Math.min(xLe0 + (yNac - yChine) * Math.tan(srSweepR), length * 0.62);
      const xLeTip = Math.min(xLeNac + (yTip - yNac) * Math.tan(srSweepR), length * 0.86);
      const zCh = zDihed(yChine), zNac = zDihed(yNac), zTip = zDihed(yTip);
      const xTeRoot = length * 0.96, xTeNac = length * 0.94;
      const xTeTip = Math.max(xLeTip + 0.018, xTeNac - (yTip - yNac) * Math.tan(10 * DEG));
      xLe1 = xLeNac; xLe2 = xLeTip; xTe0 = xTeRoot; xTe1 = xTeNac; xTe2 = xTeTip; z1 = zNac; z2 = zTip;

      const wNac = halfSpan * 0.085;
      const yInB = yNac - wNac;
      const yOutB = yNac + wNac;
      const tInB = (yInB - yChine) / Math.max(1e-4, yNac - yChine);
      const tOutB = (yOutB - yNac) / Math.max(1e-4, yTip - yNac);
      const xNacLeIn = xLe0 + tInB * (xLeNac - xLe0) + 0.004;
      const xNacTeIn = xTeRoot + tInB * (xTeNac - xTeRoot);
      const xNacLeOut = xLeNac + tOutB * (xLeTip - xLeNac) + 0.004;
      const xNacTeOut = xTeNac + tOutB * (xTeTip - xTeNac);
      const nacCrestLeX = xLeNac + 0.006;
      const nacCrestLeZ = zNac + 0.0075;
      const nacCrestTeX = xTeNac;
      const nacCrestTeZ = zNac + 0.0055;

      for (const side of [1, -1]) {
        // Blended chine dorsal spine anchored flush at yChine, zCh
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [0, 0, 0], te_in: [length * 0.28, 0, 0.008],
          le_out: [xLe0 * 0.60, side * yChine * 0.60, zDihed(yChine * 0.60)], te_out: [xLe0, side * yChine, zCh],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.16, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [length * 0.28, 0, 0.008], te_in: [xTeRoot * 0.98, 0, 0.003],
          le_out: [xLe0, side * yChine, zCh], te_out: [xTeRoot * 0.98, side * yChine, zCh],
          layers: Math.max(2.0, noseLayers * 0.78), camber: 0, elevRad: 0, span0: 0, span1: 0.16, side,
        });
        // Watertight tented J58 engine nacelle fairing seated flush on wing inner & outer bases
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [xNacLeIn, side * yInB, zDihed(yInB)], te_in: [xNacTeIn, side * yInB, zDihed(yInB)],
          le_out: [nacCrestLeX, side * yNac, nacCrestLeZ], te_out: [nacCrestTeX, side * yNac, nacCrestTeZ],
          layers: 2.0, camber: 0, elevRad: 0, span0: 0.38, span1: 0.47, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [nacCrestLeX, side * yNac, nacCrestLeZ], te_in: [nacCrestTeX, side * yNac, nacCrestTeZ],
          le_out: [xNacLeOut, side * yOutB, zDihed(yOutB)], te_out: [xNacTeOut, side * yOutB, zDihed(yOutB)],
          layers: 2.0, camber: 0, elevRad: 0, span0: 0.47, span1: 0.56, side,
        });
        // Chine-blended inner & outer 60° delta wings extending cleanly to needle nose
        quads.push({ role: 'wing', le_in: [0, side * yRoot, zDihed(yRoot)], te_in: [xTeRoot, side * yRoot, zDihed(yRoot)], le_out: [xLe0, side * yChine, zCh], te_out: [xTeRoot, side * yChine, zCh], layers: innerL, camber: wingCam * 0.4, elevRad: 0, span0: 0.0, span1: 0.16, side });
        quads.push({ role: 'wing', le_in: [xLe0, side * yChine, zCh], te_in: [xTeRoot, side * yChine, zCh], le_out: [xLeNac, side * yNac, zNac], te_out: [xTeNac, side * yNac, zNac], layers: Math.max(1.5, innerL * 0.75), camber: wingCam, elevRad: elevDeg * DEG, span0: 0.16, span1: 0.47, side });
        quads.push({ role: 'wing', le_in: [xLeNac, side * yNac, zNac], te_in: [xTeNac, side * yNac, zNac], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.7, elevRad: elevDeg * DEG, span0: 0.47, span1: 1.0, side });
      }
    } else if (p.family === 'typhoon') {
      // Eurofighter Typhoon: sleek forebody + close-coupled canards + 53° cropped delta wings + tall single vertical fin
      const tySweepR = Math.max(20 * DEG, sweepR);
      xLe0 = length * 0.30;
      const yRootCh = halfSpan * 0.14, yTip = halfSpan;
      const xLeTip = Math.min(xLe0 + (yTip - yRootCh) * Math.tan(tySweepR), length * 0.78);
      const xTeWing = length * 0.88;
      const xTeTip = Math.max(xLeTip + 0.022, xTeWing);
      const zR = zDihed(yRootCh), zTip = zDihed(yTip);
      const yMid = 0.5 * (yRootCh + yTip);
      xLe1 = 0.5 * (xLe0 + xLeTip); xLe2 = xLeTip; xTe0 = length * 0.96; xTe1 = xTeWing; xTe2 = xTeTip; z1 = zDihed(yMid); z2 = zTip;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold',
          le_in: [0, 0, 0], te_in: [length * 0.28, 0, 0.008],
          le_out: [xLe0 * 0.70, side * yRootCh * 0.70, zDihed(yRootCh * 0.70)], te_out: [xLe0, side * yRootCh, zR],
          layers: noseLayers, camber: 0.004, elevRad: 0, span0: 0, span1: 0.14, side,
        });
        quads.push({
          role: 'nose_fold',
          le_in: [length * 0.28, 0, 0.008], te_in: [length * 0.95, 0, 0.003],
          le_out: [xLe0, side * yRootCh, zR], te_out: [length * 0.95, side * yRootCh, zR],
          layers: Math.max(1.8, noseLayers * 0.78), camber: 0.003, elevRad: 0, span0: 0, span1: 0.14, side,
        });
        quads.push({ role: 'wing', le_in: [0, side * yRoot, zDihed(yRoot)], te_in: [xTe0, side * yRoot, zDihed(yRoot)], le_out: [xLe0, side * yRootCh, zR], te_out: [xTe0, side * yRootCh, zR], layers: innerL, camber: wingCam * 0.4, elevRad: 0, span0: 0.0, span1: 0.14, side });
        quads.push({ role: 'wing', le_in: [xLe0, side * yRootCh, zR], te_in: [xTeWing, side * yRootCh, zR], le_out: [xLe1, side * yMid, z1], te_out: [xTeWing, side * yMid, z1], layers: innerL * 0.85, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.14, span1: 0.57, side });
        quads.push({ role: 'wing', le_in: [xLe1, side * yMid, z1], te_in: [xTeWing, side * yMid, z1], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.75, elevRad: elevDeg * DEG, span0: 0.57, span1: 1.0, side });
      }
      const finH = Math.max(0.032, keelH * 1.45);
      const zFinBase = 0.008 + ((0.66 - 0.28) / (0.95 - 0.28)) * (0.003 - 0.008);
      const qFin = { role: 'winglet', le_in: [length * 0.66, 0, zFinBase], te_in: [length * 0.95, 0, 0.003], le_out: [length * 0.84, 0, zFinBase + finH], te_out: [length * 0.96, 0, zFinBase + finH], layers: 2.0, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else if (p.family === 'x29') {
      // Grumman X-29: -30° forward-swept wings + close-coupled canards + aft strakes + tall vertical fin (FBW unstable)
      const yRootCh = halfSpan * 0.15, yMid = halfSpan * 0.56, yTip = halfSpan;
      const xLeRoot = length * 0.52;
      const xLeMid = clamp(xLeRoot + (yMid - yRootCh) * Math.tan(sweepR), length * 0.24, length * 0.78);
      const xLeTip = clamp(xLeRoot + (yTip - yRootCh) * Math.tan(sweepR), length * 0.18, length * 0.82);
      const cRoot = length * 0.25, cMid = length * 0.19, cTip = length * 0.13;
      const xTeRoot = Math.min(length * 0.94, xLeRoot + cRoot);
      const xTeMid = xLeMid + cMid;
      const xTeTip = xLeTip + cTip;
      const zR = zDihed(yRootCh), zMid = zDihed(yMid), zTip = zDihed(yTip);
      xLe0 = xLeRoot; xLe1 = xLeMid; xLe2 = xLeTip; xTe0 = xTeRoot; xTe1 = xTeMid; xTe2 = xTeTip; z1 = zMid; z2 = zTip;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold',
          le_in: [0, 0, 0], te_in: [length * 0.28, 0, 0.008],
          le_out: [length * 0.16, side * yRootCh * 0.75, zDihed(yRootCh * 0.75)], te_out: [length * 0.28, side * yRootCh, zR],
          layers: noseLayers, camber: 0.003, elevRad: 0, span0: 0, span1: 0.15, side,
        });
        quads.push({
          role: 'nose_fold',
          le_in: [length * 0.28, 0, 0.008], te_in: [length * 0.96, 0, 0.003],
          le_out: [length * 0.28, side * yRootCh, zR], te_out: [length * 0.96, side * yRootCh, zR],
          layers: Math.max(1.8, noseLayers * 0.75), camber: 0.002, elevRad: 0, span0: 0, span1: 0.15, side,
        });
        // Forebody fuselage deck + forward-swept main wing panels
        quads.push({ role: 'wing', le_in: [0, side * yRoot, zDihed(yRoot)], te_in: [length * 0.96, side * yRoot, zDihed(yRoot)], le_out: [length * 0.18, side * yRootCh, zR], te_out: [length * 0.96, side * yRootCh, zR], layers: innerL, camber: wingCam * 0.35, elevRad: 0, span0: 0.0, span1: 0.15, side });
        quads.push({ role: 'wing', le_in: [xLeRoot, side * yRootCh, zR], te_in: [xTeRoot, side * yRootCh, zR], le_out: [xLeMid, side * yMid, zMid], te_out: [xTeMid, side * yMid, zMid], layers: innerL * 0.85, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.15, span1: 0.56, side });
        quads.push({ role: 'wing', le_in: [xLeMid, side * yMid, zMid], te_in: [xTeMid, side * yMid, zMid], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.8, elevRad: elevDeg * DEG, span0: 0.56, span1: 1.0, side });
        // Aft strake flaps anchored flush at (yRootCh, zR)
        const stOut = halfSpan * 0.30;
        const qStrake = { role: 'tail', le_in: [length * 0.80, side * yRootCh, zR], te_in: [length * 0.96, side * yRootCh, zR], le_out: [length * 0.82, side * stOut, zDihed(stOut)], te_out: [length * 0.96, side * stOut, zDihed(stOut)], layers: 1.4, camber: 0, elevRad: elevDeg * DEG * 0.8, span0: 0.15, span1: 0.30, side };
        quads.push(qStrake);
        tailArea += quadArea(qStrake);
        tailArm = length * 0.89;
      }
      const finH = Math.max(0.032, keelH * 1.45);
      const zFinLe = 0.008 + ((0.68 - 0.28) / (0.96 - 0.28)) * (0.003 - 0.008);
      const qFin = { role: 'winglet', le_in: [length * 0.68, 0, zFinLe], te_in: [length * 0.96, 0, 0.003], le_out: [length * 0.86, 0, zFinLe + finH], te_out: [length * 0.97, 0, 0.003 + finH], layers: 2.0, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else if (p.family === 'shuttle') {
      // Space Shuttle Orbiter: blunt hypersonic fuselage + 78° inner strake / 45° outer double-delta + watertight dorsal payload bay + tall 45° vertical tail
      const shSweepR = Math.max(24 * DEG, sweepR);
      xLe0 = length * 0.16;
      const yBody = halfSpan * 0.18, yKink = halfSpan * 0.36, yTip = halfSpan;
      const xLeKink = Math.min(xLe0 + (yKink - yBody) * Math.tan(78 * DEG), length * 0.45);
      const xLeTip = Math.min(xLeKink + (yTip - yKink) * Math.tan(shSweepR), length * 0.74);
      const xTeWing = length * 0.90;
      const xTeTip = Math.max(xLeTip + 0.020, xTeWing);
      const zB = zDihed(yBody), zK = zDihed(yKink), zTip = zDihed(yTip);
      xLe1 = xLeKink; xLe2 = xLeTip; xTe0 = length * 0.95; xTe1 = xTeWing; xTe2 = xTeTip; z1 = zK; z2 = zTip;

      const xBay0 = length * 0.22;
      const xBay1 = length * 0.90;
      const yTop = yBody * 0.78;
      const zTop = zB + 0.011;
      for (const side of [1, -1]) {
        const yLe55 = yRoot + 0.55 * (yBody - yRoot);
        const yLe85 = yRoot + 0.85 * (yBody - yRoot);
        const pLe55 = [0.55 * xLe0, side * yLe55, zDihed(yLe55)];
        const pLe85 = [0.85 * xLe0, side * yLe85, zDihed(yLe85)];
        // Watertight 4-quad boxy dorsal payload bay resting flush on wing at (yBody, zB)
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [0, 0, 0], te_in: [xBay0, 0, zTop + 0.002],
          le_out: pLe55, te_out: [xBay0, side * yTop, zTop],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.15, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [xBay0, 0, zTop + 0.002], te_in: [xBay1, 0, zTop + 0.001],
          le_out: [xBay0, side * yTop, zTop], te_out: [xBay1, side * yTop, zTop + 0.001 - 0.002],
          layers: Math.max(2.0, noseLayers * 0.8), camber: 0, elevRad: 0, span0: 0, span1: 0.15, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: [xBay0, side * yTop, zTop], te_in: [xBay1, side * yTop, zTop - 0.001],
          le_out: [xBay0, side * yBody, zB], te_out: [xBay1, side * yBody, zB],
          layers: Math.max(1.8, noseLayers * 0.7), camber: 0, elevRad: 0, span0: 0.14, span1: 0.18, side,
        });
        quads.push({
          role: 'nose_fold', faceted: true,
          le_in: pLe55, te_in: [xBay0, side * yTop, zTop],
          le_out: pLe85, te_out: [xBay0, side * yBody, zB],
          layers: Math.max(1.8, noseLayers * 0.7), camber: 0, elevRad: 0, span0: 0.10, span1: 0.18, side,
        });
        // Blunt fuselage belly + 78° inner strake + 45° outer double-delta wing
        quads.push({ role: 'wing', le_in: [0, side * yRoot, zDihed(yRoot)], te_in: [xTe0, side * yRoot, zDihed(yRoot)], le_out: [xLe0, side * yBody, zB], te_out: [xTe0, side * yBody, zB], layers: innerL, camber: wingCam * 0.4, elevRad: 0, span0: 0.0, span1: 0.18, side });
        quads.push({ role: 'wing', le_in: [xLe0, side * yBody, zB], te_in: [xTe0, side * yBody, zB], le_out: [xLeKink, side * yKink, zK], te_out: [xTeWing, side * yKink, zK], layers: innerL * 0.85, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.18, span1: 0.36, side });
        quads.push({ role: 'wing', le_in: [xLeKink, side * yKink, zK], te_in: [xTeWing, side * yKink, zK], le_out: [xLeTip, side * yTip, zTip], te_out: [xTeTip, side * yTip, zTip], layers: outerL, camber: wingCam * 0.7, elevRad: elevDeg * DEG, span0: 0.36, span1: 1.0, side });
      }
      const finH = Math.max(0.038, keelH * 1.65);
      const zFinLe = zTop + 0.002 - 0.001 * ((length * 0.68 - xBay0) / Math.max(1e-4, xBay1 - xBay0));
      const zFinTe = zTop + 0.001;
      const qFin = { role: 'winglet', le_in: [length * 0.68, 0, zFinLe], te_in: [xBay1, 0, zFinTe], le_out: [length * 0.86, 0, zFinLe + finH], te_out: [length * 0.96, 0, zFinTe + finH], layers: 2.2, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else if (p.family === 'concorde') {
      // Concorde: slender droop needle nose + 3-segment ogival double-delta + tall dorsal fin
      const coSweepR = Math.max(30 * DEG, sweepR);
      xLe0 = length * 0.24;
      const yFuse = halfSpan * 0.14;
      const yA = halfSpan * 0.34, yB = halfSpan * 0.72, yC = halfSpan;
      const xLeA = Math.min(xLe0 + (yA - yFuse) * Math.tan(Math.min(79 * DEG, coSweepR + 8 * DEG)), length * 0.62);
      const xLeB = Math.min(xLeA + (yB - yA) * Math.tan(Math.max(46 * DEG, coSweepR - 14 * DEG)), length * 0.78);
      const xLeC = Math.min(xLeB + (yC - yB) * Math.tan(Math.min(72 * DEG, coSweepR - 4 * DEG)), length * 0.90);
      const zF = zDihed(yFuse), zA = zDihed(yA), zB = zDihed(yB), zC = zDihed(yC);
      xLe1 = xLeB; xLe2 = xLeC;
      xTe0 = length * 0.96; xTe1 = length * (0.95 - 0.04 * sawVal); xTe2 = Math.max(xLeC + 0.020, length * 0.97);
      z1 = zB; z2 = zC;

      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold',
          le_in: [0, 0, -0.002], te_in: [length * 0.28, 0, 0.005],
          le_out: [xLe0 * 0.72, side * yFuse * 0.70, zDihed(yFuse * 0.70)], te_out: [xLe0 + 0.01, side * yFuse, zF],
          layers: noseLayers, camber: 0.002, elevRad: 0, span0: 0, span1: 0.14, side,
        });
        quads.push({
          role: 'nose_fold',
          le_in: [length * 0.28, 0, 0.005], te_in: [xTe0, 0, 0.003],
          le_out: [xLe0 + 0.01, side * yFuse, zF], te_out: [xTe0, side * yFuse, zF],
          layers: Math.max(1.8, noseLayers * 0.75), camber: 0.002, elevRad: 0, span0: 0, span1: 0.14, side,
        });
        quads.push({ role: 'wing', le_in: [0, side * yRoot, zDihed(yRoot)], te_in: [xTe0, side * yRoot, zDihed(yRoot)], le_out: [xLe0, side * yFuse, zF], te_out: [xTe0, side * yFuse, zF], layers: innerL, camber: wingCam * 0.3, elevRad: 0, span0: 0.0, span1: 0.14, side });
        quads.push({ role: 'wing', le_in: [xLe0, side * yFuse, zF], te_in: [xTe0, side * yFuse, zF], le_out: [xLeA, side * yA, zA], te_out: [xTe1, side * yA, zA], layers: innerL * 0.85, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.14, span1: 0.34, side });
        quads.push({ role: 'wing', le_in: [xLeA, side * yA, zA], te_in: [xTe1, side * yA, zA], le_out: [xLeB, side * yB, zB], te_out: [xTe1, side * yB, zB], layers: Math.max(1.4, innerL * 0.6), camber: wingCam * 0.8, elevRad: elevDeg * DEG, span0: 0.34, span1: 0.72, side });
        quads.push({ role: 'wing', le_in: [xLeB, side * yB, zB], te_in: [xTe1, side * yB, zB], le_out: [xLeC, side * yC, zC], te_out: [xTe2, side * yC, zC], layers: outerL, camber: wingCam * 0.6, elevRad: elevDeg * DEG * 0.85, span0: 0.72, span1: 1.0, side });
      }

      const finH = Math.max(0.024, keelH * 1.15);
      const qFin = { role: 'winglet', le_in: [length * 0.68, 0, 0.003], te_in: [xTe0, 0, 0.003], le_out: [length * 0.86, 0, 0.003 + finH], te_out: [length * 0.98, 0, 0.003 + finH], layers: 2.0, camber: 0, elevRad: 0, span0: 0, span1: 0, side: 1 };
      quads.push(qFin);
      wingletSideArea += quadArea(qFin);
    } else {
      // Classic origami families: Nakamura Lock, Dart, Distance Glider, Floater, Canard
      const clSweepR = Math.max(5 * DEG, sweepR);
      xLe0 = p.family === 'canard'
        ? length * 0.20
        : p.family === 'floater'
        ? length * 0.16
        : p.family === 'nakamura'
        ? length * 0.12
        : p.family === 'glider'
        ? length * 0.09
        : length * 0.03;
      xLe1 = Math.min(xLe0 + y1 * Math.tan(clSweepR), length * 0.74);
      xLe2 = Math.min(xLe0 + y2 * Math.tan(clSweepR), length * 0.88);
      if (p.family === 'floater') {
        xTe0 = length; xTe1 = Math.max(length * 0.98, xLe1 + 0.065); xTe2 = Math.max(length * 0.94, xLe2 + 0.055);
      } else {
        xTe0 = length; xTe1 = Math.max(length * (1 - 0.08 * sawVal), xLe1 + 0.045); xTe2 = Math.max(length * (0.98 - 0.14 * sawVal), xLe2 + 0.030);
      }
      z1 = zDihed(y1); z2 = zDihed(y2);
      const noseBlockEnd = clamp(xLe0 + length * (0.24 + 0.22 * effNose), length * 0.18, length * 0.56);
      const noseHalfW = halfSpan * 0.26;
      const noseLeOutX = Math.min(xLe0 + noseHalfW * Math.tan(clSweepR), length * 0.60);
      const noseTeOutX = Math.max(noseLeOutX + 0.016, noseBlockEnd * 0.90);
      const noseOutZ = zDihed(noseHalfW);
      for (const side of [1, -1]) {
        quads.push({
          role: 'nose_fold', conformWing: true,
          le_in: [p.family === 'canard' ? xLe0 : 0, 0, 0],
          te_in: [noseBlockEnd, 0, 0],
          le_out: [noseLeOutX, side * noseHalfW, noseOutZ],
          te_out: [noseTeOutX, side * noseHalfW, noseOutZ],
          layers: noseLayers, camber: 0, elevRad: 0, span0: 0, span1: 0.26, side,
        });
        quads.push({ role: 'wing', le_in: [xLe0, side * yRoot, zDihed(yRoot)], te_in: [xTe0, side * yRoot, zDihed(yRoot)], le_out: [xLe1, side * y1, z1], te_out: [xTe1, side * y1, z1], layers: innerL, camber: wingCam, elevRad: elevDeg * DEG, span0: 0.0, span1: 0.48, side });
        quads.push({ role: 'wing', le_in: [xLe1, side * y1, z1], te_in: [xTe1, side * y1, z1], le_out: [xLe2, side * y2, z2], te_out: [xTe2, side * y2, z2], layers: outerL, camber: wingCam * 0.75, elevRad: elevDeg * DEG * 0.85, span0: 0.48, span1: 1.0, side });
      }
    }

    // Ventral V-keel, winglets / twin canted tails / butterfly V-tail, and forward canards
    for (const side of [1, -1]) {
      if (keelH > 0.001) {
        const kNoseX = length * 0.05;
        const kTopY = side * y0;
        const qK = {
          role: 'keel', le_in: [kNoseX, kTopY, zDihed(y0)], te_in: [xTe0, kTopY, zDihed(y0)],
          le_out: [kNoseX + length * 0.14, side * 0.0004, -keelH * 0.30], te_out: [xTe0, side * 0.0004, -keelH],
          layers: Math.max(2, noseLayers * 0.55), camber: 0, elevRad: 0, span0: 0, span1: 0.05, side,
        };
        quads.push(qK);
        keelArea += 0.5 * quadArea(qK);
      }

      if (wingletH > 0.002) {
        const isSR = p.family === 'sr71';
        const isF117 = p.family === 'f117';
        const isF22 = p.family === 'f22';
        const dy = wingletH * Math.sin(cantR);
        const dz = wingletH * Math.cos(cantR);
        let q;
        if (isF117) {
          const yA117 = halfSpan * 0.22;
          const xTeA117 = length * (0.92 - 0.19 * sawVal);
          const wyIn = yA117 * 0.78;
          const wyTe = Math.max(yRoot, 0.003);
          const wzIn = zDihed(wyIn);
          const wzTe = zDihed(wyTe);
          const wxLe = xTeA117 * 0.94;
          const wxTe = xTe0 * 0.95;
          q = {
            role: 'winglet',
            le_in: [wxLe, side * wyIn, wzIn], te_in: [wxTe, side * wyTe, wzTe],
            le_out: [wxLe + wingletH * 0.35, side * (wyIn + dy), wzIn + dz], te_out: [wxTe + wingletH * 0.25, side * (wyTe + dy), wzTe + dz],
            layers: 1.4, camber: 0, elevRad: 0, span0: 0.02, span1: 0.22, side,
          };
        } else if (isF22) {
          const wy = halfSpan * 0.24;
          const wz = zDihed(wy);
          const wxLe = length * 0.72;
          const wxTe = length * 0.94;
          q = {
            role: 'winglet',
            le_in: [wxLe, side * wy, wz], te_in: [wxTe, side * wy, wz],
            le_out: [wxLe + wingletH * 0.50, side * (wy + dy), wz + dz], te_out: [wxTe + wingletH * 0.12, side * (wy + dy), wz + dz],
            layers: 1.4, camber: 0, elevRad: 0, span0: 0.24, span1: 0.34, side,
          };
        } else if (isSR) {
          const wy = halfSpan * 0.47;
          const xLeNac = Math.min(length * 0.34 + (wy - halfSpan * 0.16) * Math.tan(Math.max(28 * DEG, sweepR)), length * 0.62);
          const xTeNac = length * 0.94;
          const wxLe = length * 0.70;
          const tLe = clamp((wxLe - (xLeNac + 0.006)) / Math.max(0.01, xTeNac - (xLeNac + 0.006)), 0, 1);
          const wzLe = zDihed(wy) + 0.0075 - 0.0020 * tLe;
          const wzTe = zDihed(wy) + 0.0055;
          q = {
            role: 'winglet',
            le_in: [wxLe, side * wy, wzLe], te_in: [xTeNac, side * wy, wzTe],
            le_out: [wxLe + wingletH * 0.50, side * (wy + dy), wzLe + dz], te_out: [xTeNac, side * (wy + dy), wzTe + dz],
            layers: 1.4, camber: 0, elevRad: 0, span0: 0.47, span1: 0.47, side,
          };
        } else {
          const wy = y2;
          const wz = zDihed(wy);
          const wxLe = xLe2 + 0.24 * Math.max(0.022, xTe2 - xLe2);
          const wxTe = xTe2;
          q = {
            role: 'winglet',
            le_in: [wxLe, side * wy, wz], te_in: [wxTe, side * wy, wz],
            le_out: [wxLe + wingletH * 0.46, side * (wy + dy), wz + dz], te_out: [wxTe, side * (wy + dy), wz + dz],
            layers: 1.3, camber: 0, elevRad: 0, span0: 1.0, span1: 1.0, side,
          };
        }
        quads.push(q);
        wingletSideArea += quadArea(q) * Math.cos(cantR);
      }

      if (p.canard_ratio > 0.04) {
        const cs = halfSpan * clamp(p.canard_ratio, 0.05, ob.canard_ratio[1]) * 0.95;
        const cX0 = p.family === 'x29' ? length * 0.24 : p.family === 'typhoon' ? length * 0.14 : length * 0.04;
        const cLen = p.family === 'x29' ? length * 0.14 : length * 0.13;
        const cY0 = p.family === 'x29' ? halfSpan * 0.15 * 0.85 : p.family === 'typhoon' ? halfSpan * 0.14 * 0.80 : yRoot;
        const cZ0 = zDihed(cY0);
        const cZ1 = zDihed(cs);
        const q = {
          role: 'canard', le_in: [cX0, side * cY0, cZ0], te_in: [cX0 + cLen, side * cY0, cZ0],
          le_out: [cX0 + Math.max(0.01, cs - cY0) * 0.58, side * cs, cZ1], te_out: [cX0 + cLen + Math.max(0.01, cs - cY0) * 0.14, side * cs, cZ1],
          layers: 2.0, camber: 0.006, elevRad: elevDeg * DEG * 0.35, span0: cY0 / halfSpan, span1: cs / halfSpan, side,
        };
        quads.push(q);
        canardArea += quadArea(q);
      }
    }

    // Physical mass & longitudinal CG integrated directly from the folded origami sheet polygons
    const sheetArea = sw * sl;
    const mp = origamiReport.massProps;
    const keptFrac = mp ? mp.keptAreaFrac : 1.0;
    massKg = sheetArea * keptFrac * (mat.gsm / 1000);
    const cx = length * (mp ? mp.cgFracX : 0.42);
    const exposed = quads.filter((q) => q.role !== 'nose_fold').reduce((acc, q) => acc + quadArea(q), 0);
    const panelFrac = clamp(exposed / Math.max(1e-6, sheetArea * keptFrac), 0.18, 0.72);
    const keelFrac = keelH > 0.001 ? clamp((1 - panelFrac) * 0.25 * (keelH / 0.022), 0.02, 0.22) : 0;
    let cz = keelFrac * (-0.50 * keelH);
    for (const q of quads) {
      if (q.role === 'nose_fold') continue;
      const w = panelFrac * (quadArea(q) / Math.max(1e-7, exposed));
      cz += w * quadCentroid(q)[2];
    }
    cg = [cx, 0, cz];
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
      quads.push({ role: 'keel', isBoom: true, le_in: [-0.032, 0, 0.0035], te_in: [length, 0, 0.0018], le_out: [-0.022, side * 0.0022, -0.009], te_out: [length, side * 0.001, -0.004], layers: 3.0, camber: 0, elevRad: 0, span0: 0, span1: 0.02, side });
      if (wingletH > 0.002) {
        const q = { role: 'winglet', le_in: [xLe2, side * y2, z2], te_in: [xTe2, side * y2, z2], le_out: [xLe2 + wingletH * 0.4, side * y2, z2 + wingletH], te_out: [xTe2, side * y2, z2 + wingletH], layers: 1.5, camber: 0, elevRad: 0, span0: 1, span1: 1, side };
        quads.push(q);
        wingletSideArea += quadArea(q);
      }
      if (hasTail) {
        const ts = clamp(s.tail_span_mm, sb.tail_span_mm[0], sb.tail_span_mm[1]) / 2000;
        const tz = keelH > 0.01 ? keelH : 0.006;
        const q = { role: 'tail', le_in: [tailArm, 0, tz], te_in: [tailArm + 0.044, 0, tz], le_out: [tailArm + 0.01, side * ts, tz + 0.002], te_out: [tailArm + 0.044, side * ts, tz + 0.002], layers: 1.5, camber: 0, elevRad: elevDeg * DEG, span0: 0, span1: 0.3, side };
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

  const elevR = elevDeg * DEG;
  const kvPolhamus = clamp(Math.PI * Math.pow(Math.sin(clamp(sweepDeg, 0, 76) * DEG), 1.35) * 0.92, 0.15, 3.1);
  const vertArea = keelArea + wingletSideArea;

  let npX, clAlpha, staticMarginPct, cmAlpha, cl0, cm0, cnBeta, clBeta, cyBeta, cmQ, clP, cnR, oswaldE;
  let rootArmFrac = 0.45;
  let alphaStallRad = clamp(13.5 + 0.20 * Math.max(0, sweepDeg), 13.5, 27.5) * DEG;
  let viscousPolarQuad = 0;
  let fidelity = 'fast';
  let vlmPanels = 0;
  let viscousMeta = null;

  if (tier1Aero && tier1Aero.vlm) {
    // Tier-1 Refined Aerodynamics: exact 3D Biot-Savart VLM + Trefftz-plane Oswald e
    const vlm = tier1Aero.vlm;
    fidelity = 'tier1';
    vlmPanels = vlm.panelCount;
    npX = vlm.npX;
    clAlpha = vlm.clAlpha;
    staticMarginPct = vlm.staticMarginPct;
    cmAlpha = vlm.cmAlpha;
    cl0 = vlm.cl0;
    cm0 = vlm.cm0;
    cyBeta = vlm.cyBeta;
    clBeta = vlm.clBeta;
    cnBeta = vlm.cnBeta;
    cmQ = vlm.cmQ;
    clP = vlm.clP;
    cnR = vlm.cnR;
    oswaldE = vlm.oswaldE;
    rootArmFrac = vlm.rootArmFrac;
    // Enforce destabilizing tailless penalty when zero vertical surfaces exist
    if (vertArea < 1e-5 && cnBeta > -0.004) cnBeta = -0.012;
  } else {
    // Fast Analytical Preview (used during active slider/sculpt dragging for 60 fps responsiveness)
    npX = npNum / refArea + 0.015 * mac * Math.sin(Math.max(0, sweepDeg) * DEG) - 0.018 * mac * sawVal;
    if (canardArea > 0) npX -= (canardArea / refArea) * 0.35 * length;
    if (tailArea > 0) npX += (tailArea / refArea) * (tailArm - npX) * 0.85;
    if (spec.mode === 'origami' && (spec.origami.family === 'f117' || spec.origami.family === 'f22') && spec.origami.winglet_height_mm > 5) {
      npX += 0.045 * mac * Math.sin(spec.origami.winglet_cant_deg * DEG);
    }

    const cosDihed = Math.cos(dihedDeg * DEG);
    clAlpha = clamp((2 * Math.PI * ar) / (2 + Math.sqrt(4 + ar * ar * (1 + Math.tan(sweepDeg * DEG) ** 2))) * 0.96 * cosDihed, 1.3, 5.4);
    const smFrac = (npX - cg[0]) / mac;
    staticMarginPct = smFrac * 100;
    cmAlpha = -clAlpha * smFrac;
    cl0 = 2.6 * wingCam - 0.58 * elevR;
    cm0 = -0.75 * wingCam + 0.52 * elevR;

    const tailLever = Math.max(0.25 * length, length * 0.72 - cg[0]);
    cnBeta = (vertArea / refArea) * (tailLever / wingSpan) * 0.62;
    if (vertArea < 1e-5) cnBeta -= 0.018;
    clBeta = -(0.0068 * dihedDeg + 0.00045 * Math.max(0, sweepDeg));
    cyBeta = -(0.12 + 1.45 * (vertArea / refArea));
    cmQ = clamp(-1.8 - 4.5 * (tailArea / refArea), -15, -0.9);
    clP = clamp(-0.28 - 0.04 * ar, -0.75, -0.18);
    cnR = clamp(-0.015 - 0.42 * (vertArea / refArea), -0.35, -0.008);
    const wingletBoost = 0.14 * clamp(wingletH / Math.max(0.03, halfSpan), 0, 0.35);
    oswaldE = clamp(0.82 - 0.002 * Math.abs(Math.abs(sweepDeg) - 35) + wingletBoost, 0.56, 0.94);
  }

  if (tier1Aero && tier1Aero.viscous) {
    viscousMeta = tier1Aero.viscous;
    alphaStallRad = clamp(alphaStallRad + viscousMeta.stallShiftDeg * DEG, 11.5 * DEG, 27.5 * DEG);
    const opA = Math.max(4 * DEG, Math.abs(tunnelAlphaDeg) * DEG);
    viscousPolarQuad = clamp(viscousMeta.viscousPolarDelta / (opA * opA), 0, 1.2);
  }

  const trimAlphaRad = cmAlpha < -0.02 ? clamp(-cm0 / cmAlpha, 0.02, alphaStallRad * 0.82) : 6 * DEG;
  const clTrim = clamp(cl0 + clAlpha * trimAlphaRad + kvPolhamus * Math.sin(trimAlphaRad) ** 2 * Math.cos(trimAlphaRad), 0.16, 1.45);
  const trimSpeed = clamp(Math.sqrt((2 * massKg * GRAVITY) / (RHO * refArea * clTrim)), 2.8, 13.0);
  const reTrim = (trimSpeed * mac) / NU;

  const bluntBodyDrag = (spec.mode === 'origami' && spec.origami.family === 'shuttle') ? 0.028 : 0;
  const configDragAdd =
    0.30 * (thickM * noseLayers * 1.4 * wingSpan * 0.32) / refArea +
    0.012 * (keelArea / refArea) +
    0.010 * (wingletSideArea / refArea) +
    0.004 * sawVal +
    bluntBodyDrag;

  let cd0;
  if (viscousMeta) {
    // 2D Integral Boundary Layer Squire-Young profile drag + 3D folded configuration increments
    cd0 = clamp(viscousMeta.cd0Section + configDragAdd + 0.012 * elevR * elevR, 0.012, 0.16);
  } else {
    const reBlend = clamp((reTrim - 3e4) / 9e4, 0, 1);
    const cf = (1.328 / Math.sqrt(Math.max(1e4, reTrim))) * (1 - reBlend) + (0.074 / Math.pow(Math.max(1e4, reTrim), 0.2)) * reBlend;
    cd0 = clamp(cf * 2.35 + configDragAdd + 0.036 * elevR * elevR + 0.004, 0.015, 0.16);
  }

  const derivs = {
    cl0, clAlpha, cm0, cmAlpha, cyBeta, clBeta, cnBeta, cmQ, clP, cnR,
    cd0, oswaldE, kvPolhamus, alphaStallRad, npX, staticMarginPct,
    trimAlphaDeg: trimAlphaRad / DEG, trimSpeed, reTrim,
    viscousPolarQuad, fidelity, vlmPanels, viscous: viscousMeta,
  };

  // Wind-tunnel forces and cantilever root bending stress
  const wtAeroUndamaged = computeAeroCoefficients(derivs, ar, tunnelAlphaDeg * DEG, 1.0);
  const qWt = 0.5 * RHO * tunnelSpeed * tunnelSpeed;
  const rawLiftN = qWt * refArea * wtAeroUndamaged.cl;
  const weightN = massKg * GRAVITY;

  const rootMoment = Math.abs(0.5 * rawLiftN) * (halfSpan * rootArmFrac);
  const tEff = thickM * Math.pow(Math.max(1, wingLayers), 0.68);
  let ridgeH = 0;
  for (const q of quads) {
    if (q.role !== 'nose_fold') continue;
    ridgeH = Math.max(ridgeH, q.le_in[2], q.te_in[2]);
  }
  ridgeH = clamp(ridgeH, 0, 0.018);
  const iFlat = (mac * 0.80 * Math.pow(tEff, 3)) / 12;
  const camStiff = Math.min(1.8, (1.12 * Math.abs(wingCam)) / 0.02);
  const ridgeStiff = Math.min(5.5, (5.2 * ridgeH) / 0.0065);
  const iSec = iFlat * (1 + camStiff + ridgeStiff) * (1 + 2.4 * (Math.abs(dihedDeg) / 18));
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

  const launchMoment = 0.5 * weightN * 1.45 * (halfSpan * rootArmFrac);
  const launchStressRatio = clamp(((2.4 * launchMoment * (0.5 * tEff)) / Math.max(1e-16, iSec)) / limitPa, 0, 2.5);
  const flightFailure = launchStressRatio >= 1.0 ? (mat.brittle ? 'cracked' : 'buckled') : 'intact';

  const ixx = Math.max(2e-6, massKg * (halfSpan * 0.36) ** 2);
  const iyy = Math.max(5e-6, massKg * (length * 0.28) ** 2);
  const izz = Math.max(6e-6, ixx + iyy);

  return {
    isSandbox: spec.mode === 'sandbox',
    mat,
    quads,
    geom: { xLe0, xLe1, xLe2, xTe0, xTe1, xTe2, halfSpan, length, z1, z2, keelH, wingletH, cantR, wingCam, elevDeg, dihedDeg, sweepDeg, effNoseRatio, sawVal },
    mass: { massKg, cg, ixx, iyy, izz, mac, refArea, wingSpan, length, ar, sweepDeg, dihedDeg, noseLayers, wingLayers, thickM },
    derivs,
    tunnel: { liftN, dragN, weightN, momentNm, cl: wtAero.cl, cd: wtAero.cd, stressMPa: stressPa / 1e6, limitMPa: mat.limitMPa, stressRatio, tipFlexM, tipFlexMm: tipFlexM * 1000, failureMode, flightFailure, launchStressRatio, rootArmFrac },
    origamiReport,
  };
}

/**
 * 4th-order Runge-Kutta (RK4) 6-DOF rigid-body flight trajectory integrator in right-handed
 * FRD/NED coordinates with Wieselsberger ground effect near the floor.
 */
function run6Dof(ir, v0, pitchDeg, rollDeg, z0Alt, pert, windFn, record) {
  const m = ir.mass, d = ir.derivs;
  const dmg = ir.tunnel.flightFailure === 'cracked' ? 0.48 : ir.tunnel.flightFailure === 'buckled' ? 0.58 : 1.0;
  let q = qFromEuler(rollDeg * DEG, pitchDeg * DEG, 0);
  let pos = [0, 0, -z0Alt];
  let vel = qRotate(q, [v0, 0, 0]);
  let w = [0, 0, 0];
  const mass = m.massKg * pert.mScale;
  const ixx = m.ixx * pert.mScale, iyy = m.iyy * pert.mScale, izz = m.izz * pert.mScale;
  const dt = 0.010;
  const samples = [];
  let t = 0, maxA = 0, tumbled = false;

  const evalDeriv = (pS, vS, wS, qS, time) => {
    const wi = windFn(time);
    const vb = qRotateInv(qS, [vS[0] - wi[0], vS[1] - wi[1], vS[2] + wi[2]]);
    const spd = Math.max(0.25, norm3(vb));
    const alpha = Math.atan2(vb[2], Math.max(0.05, vb[0]));
    const beta = Math.asin(clamp(vb[1] / spd, -0.98, 0.98));

    // Wieselsberger ground effect when within 0.75 wingspans of the floor
    const alt = Math.max(0.01, -pS[2]);
    let geFactor = 1.0;
    if (alt < 0.75 * m.wingSpan) {
      const hRatio = (16 * alt) / Math.max(0.05, m.wingSpan);
      geFactor = clamp((hRatio * hRatio) / (1 + hRatio * hRatio), 0.38, 1.0);
    }

    const qDyn = 0.5 * RHO * spd * spd;
    const aEff = alpha + pert.elevBias * 0.25;
    const { cl, cd, stallBlend } = computeAeroCoefficients(d, m.ar, aEff, dmg, geFactor);

    const fNed = qRotate(qS, [
      qDyn * m.refArea * (cl * Math.sin(alpha) - cd * Math.cos(alpha)),
      qDyn * m.refArea * (d.cyBeta * beta),
      qDyn * m.refArea * (-cl * Math.cos(alpha) - cd * Math.sin(alpha)),
    ]);

    const ph = (wS[0] * m.wingSpan) / (2 * spd);
    const qh = (wS[1] * m.mac) / (2 * spd);
    const rh = (wS[2] * m.wingSpan) / (2 * spd);
    const cm =
      (d.cm0 + (d.cmAlpha + pert.cgShift * d.clAlpha) * aEff + 0.45 * pert.elevBias) * stallBlend -
      (1 - stallBlend) * 0.25 * Math.sin(aEff) +
      d.cmQ * qh;
    const lM = qDyn * m.refArea * m.wingSpan * (d.clBeta * beta + d.clP * ph + pert.rollBias + (dmg < 1 ? 0.015 : 0));
    const mM = qDyn * m.refArea * m.mac * cm;
    const nM = qDyn * m.refArea * m.wingSpan * (d.cnBeta * beta + d.cnR * rh + pert.yawBias);

    const dw = [
      (lM - (izz - iyy) * wS[1] * wS[2]) / ixx,
      (mM - (ixx - izz) * wS[2] * wS[0]) / iyy,
      (nM - (iyy - ixx) * wS[0] * wS[1]) / izz,
    ];
    const [pR, qR, rR] = wS;
    const [qx, qy, qz, qw] = qS;
    const dq = [
      0.5 * (qw * pR + qy * rR - qz * qR),
      0.5 * (qw * qR + qz * pR - qx * rR),
      0.5 * (qw * rR + qx * qR - qy * pR),
      0.5 * (-qx * pR - qy * qR - qz * rR),
    ];
    const dv = [fNed[0] / mass, fNed[1] / mass, fNed[2] / mass + GRAVITY];
    return { dp: vS, dv, dw, dq, alpha };
  };

  const stepState = (p0, v0s, w0s, q0s, k, h) => ({
    p: [p0[0] + k.dp[0] * h, p0[1] + k.dp[1] * h, p0[2] + k.dp[2] * h],
    v: [v0s[0] + k.dv[0] * h, v0s[1] + k.dv[1] * h, v0s[2] + k.dv[2] * h],
    w: [
      clamp(w0s[0] + k.dw[0] * h, -20, 20),
      clamp(w0s[1] + k.dw[1] * h, -20, 20),
      clamp(w0s[2] + k.dw[2] * h, -20, 20),
    ],
    q: qNorm([
      q0s[0] + k.dq[0] * h,
      q0s[1] + k.dq[1] * h,
      q0s[2] + k.dq[2] * h,
      q0s[3] + k.dq[3] * h,
    ]),
  });

  for (let step = 0; step < 750; step++) {
    const k1 = evalDeriv(pos, vel, w, q, t);
    maxA = Math.max(maxA, Math.abs(k1.alpha / DEG));

    if (qRotate(q, [0, 0, 1])[2] < -0.20 || Math.abs(w[0]) > 14 || Math.abs(w[1]) > 12 || Math.abs(w[2]) > 12) {
      tumbled = true;
    }
    if (record && step % 4 === 0) {
      samples.push({ t, x: pos[0], y: pos[1], z: Math.max(0, -pos[2]), q: [...q] });
    }

    const s2 = stepState(pos, vel, w, q, k1, 0.5 * dt);
    const k2 = evalDeriv(s2.p, s2.v, s2.w, s2.q, t + 0.5 * dt);
    const s3 = stepState(pos, vel, w, q, k2, 0.5 * dt);
    const k3 = evalDeriv(s3.p, s3.v, s3.w, s3.q, t + 0.5 * dt);
    const s4 = stepState(pos, vel, w, q, k3, dt);
    const k4 = evalDeriv(s4.p, s4.v, s4.w, s4.q, t + dt);

    const prevPos = pos;
    const h6 = dt / 6;
    pos = [
      pos[0] + h6 * (k1.dp[0] + 2 * k2.dp[0] + 2 * k3.dp[0] + k4.dp[0]),
      pos[1] + h6 * (k1.dp[1] + 2 * k2.dp[1] + 2 * k3.dp[1] + k4.dp[1]),
      pos[2] + h6 * (k1.dp[2] + 2 * k2.dp[2] + 2 * k3.dp[2] + k4.dp[2]),
    ];
    vel = [
      vel[0] + h6 * (k1.dv[0] + 2 * k2.dv[0] + 2 * k3.dv[0] + k4.dv[0]),
      vel[1] + h6 * (k1.dv[1] + 2 * k2.dv[1] + 2 * k3.dv[1] + k4.dv[1]),
      vel[2] + h6 * (k1.dv[2] + 2 * k2.dv[2] + 2 * k3.dv[2] + k4.dv[2]),
    ];
    w = [
      clamp(w[0] + h6 * (k1.dw[0] + 2 * k2.dw[0] + 2 * k3.dw[0] + k4.dw[0]), -20, 20),
      clamp(w[1] + h6 * (k1.dw[1] + 2 * k2.dw[1] + 2 * k3.dw[1] + k4.dw[1]), -20, 20),
      clamp(w[2] + h6 * (k1.dw[2] + 2 * k2.dw[2] + 2 * k3.dw[2] + k4.dw[2]), -20, 20),
    ];
    q = qNorm([
      q[0] + h6 * (k1.dq[0] + 2 * k2.dq[0] + 2 * k3.dq[0] + k4.dq[0]),
      q[1] + h6 * (k1.dq[1] + 2 * k2.dq[1] + 2 * k3.dq[1] + k4.dq[1]),
      q[2] + h6 * (k1.dq[2] + 2 * k2.dq[2] + 2 * k3.dq[2] + k4.dq[2]),
      q[3] + h6 * (k1.dq[3] + 2 * k2.dq[3] + 2 * k3.dq[3] + k4.dq[3]),
    ]);
    t += dt;

    if (pos[2] >= 0) {
      // Exact linear interpolation to ground touchdown z = 0
      const dz = pos[2] - prevPos[2];
      const frac = dz > 1e-7 ? clamp((0 - prevPos[2]) / dz, 0, 1) : 1;
      pos = [
        prevPos[0] + frac * (pos[0] - prevPos[0]),
        prevPos[1] + frac * (pos[1] - prevPos[1]),
        0,
      ];
      t = t - dt + frac * dt;
      if (record) samples.push({ t, x: pos[0], y: pos[1], z: 0, q: [...q] });
      break;
    }
  }

  const range = Math.max(0, pos[0]);
  return { samples, range, drift: Math.abs(pos[1]), time: t, maxA, tumbled, dived: t < 0.75 && range < 3.5 };
}

/**
 * Compute regime- and solver-specific uncertainty bounds for a specific active view:
 *   - `studio`: current Wind Tunnel flow condition (wtSpeed, wtAlphaDeg, local Re, LSB, flex)
 *   - `matrix`: 6-Chamber flight bench (solver accuracy + note on hand-throw variance)
 */
function computeRegimeBounds({
  view,
  ir,
  wtSpeed,
  wtAlphaDeg,
  maxFlightA,
  fbwUnstable,
  anyTumbled,
}) {
  const d = ir.derivs;
  const isTier1 = d.fidelity === 'tier1';
  const solverLabel = isTier1
    ? `3D VLM (${d.vlmPanels} panels) · 2D Viscous BL · RK4 6-DOF`
    : 'Fast Analytical Preview · RK4 6-DOF (auto-refining…)';

  // Base solver uncertainty for attached steady flow
  let liftE = isTier1 ? 4.5 : 8.0;
  let dragE = isTier1 ? 6.5 : 12.0;
  const drivers = [];

  if (view === 'studio') {
    const reWt = (wtSpeed * ir.mass.mac) / NU;
    const absA = Math.abs(wtAlphaDeg);
    const visc = d.viscous;

    if (isTier1) {
      drivers.push(`Active solver: 3D Biot-Savart VLM (${d.vlmPanels} panels) + 2D Thwaites/Head BL at Re ≈ ${Math.round(reWt / 1000)}k, α = ${wtAlphaDeg.toFixed(1)}°.`);
    } else {
      drivers.push(`Instant preview while dragging (Re ≈ ${Math.round(reWt / 1000)}k); 3D VLM + viscous BL refines automatically on release.`);
    }

    if (visc && visc.bubbleBurst) {
      liftE += 5.5;
      dragE += 8.0;
      drivers.push(`Low-Re laminar separation bubble burst on upper surface (x/c ≈ ${visc.xSepUpper.toFixed(2)}): separated shear flow widens drag bounds.`);
    } else if (reWt < 4.5e4 || (visc && visc.hasLSB)) {
      liftE += 1.5;
      dragE += 3.0;
      drivers.push(`Low-Re laminar separation bubble regime (Re ≈ ${Math.round(reWt / 1000)}k): transition and reattachment add viscous uncertainty.`);
    } else {
      drivers.push(`Attached thin-wing regime (Re ≈ ${Math.round(reWt / 1000)}k, α = ${wtAlphaDeg.toFixed(1)}°): steady potential + boundary-layer coupling.`);
    }

    if (absA > 21) {
      liftE += 14;
      dragE += 18;
      drivers.push(`Deep stall / vortex burst (α = ${absA.toFixed(0)}°): unsteady separation exceeds steady VLM/BL theory.`);
    } else if (absA > 14) {
      liftE += 5;
      dragE += 7;
      drivers.push(`High angle of attack (α = ${absA.toFixed(0)}°): leading-edge vortex lift and incipient separation widen error bars.`);
    }

    if (ir.tunnel.failureMode === 'cracked') {
      liftE += 14;
      dragE += 18;
      drivers.push(`Brittle ${ir.mat.name} cracked at root crease; fractured aerodynamics are nonlinear.`);
    } else if (ir.tunnel.failureMode === 'buckled') {
      liftE += 6.5;
      dragE += 8.5;
      drivers.push(`Crease buckling (${Math.abs(ir.tunnel.tipFlexMm).toFixed(1)} mm flex) disrupts wing geometry and aerodynamic load.`);
    } else if (ir.tunnel.failureMode === 'bending') {
      const flexFrac = clamp(Math.abs(ir.tunnel.tipFlexM) / Math.max(0.08, ir.mass.wingSpan), 0.04, 0.16);
      const scale = clamp(flexFrac / 0.14, 0.35, 1.0);
      liftE += 5.0 * scale;
      dragE += 6.5 * scale;
      drivers.push(`Elastic wing flex (${Math.abs(ir.tunnel.tipFlexMm).toFixed(1)} mm) shifts effective dihedral and camber under load.`);
    }

    const rangeE = Math.min(45, 0.50 * liftE + 0.55 * dragE);
    const tier = (rangeE <= 8.5 && absA <= 14 && ir.tunnel.failureMode === 'intact')
      ? 'high'
      : (rangeE <= 18 && absA <= 21)
      ? 'moderate'
      : 'low';

    return {
      view: 'studio',
      scopeTitle: 'Wind Tunnel (Current Condition)',
      solverLabel,
      fidelity: d.fidelity,
      tier,
      label: `±${Math.round(rangeE)}% est.`,
      liftE: Math.round(liftE),
      dragE: Math.round(dragE),
      rangeE: Math.round(rangeE),
      drivers,
    };
  }

  // Test Flight view: 6-chamber flight bench
  if (isTier1) {
    drivers.push(`Active solver: 3D VLM (${d.vlmPanels} panels) + 2D Viscous BL + RK4 6-DOF with ground effect (Re_trim ≈ ${Math.round(d.reTrim / 1000)}k).`);
  } else {
    drivers.push(`Instant preview while dragging; 3D VLM + viscous BL refines automatically on release.`);
  }

  if (d.reTrim < 4.5e4) {
    liftE += 2.0;
    dragE += 3.5;
    drivers.push(`Low trim Reynolds number (${Math.round(d.reTrim / 1000)}k): low-Re laminar bubbles affect glide polar.`);
  }

  if (maxFlightA > 22) {
    liftE += 11;
    dragE += 15;
    drivers.push(`Gust / Headwind stall excursion (peak α = ${maxFlightA.toFixed(0)}°): unsteady post-stall separation widens flight-bench uncertainty.`);
  } else if (maxFlightA > 15) {
    liftE += 4;
    dragE += 6;
    drivers.push(`Moderate high-α excursion in gust chambers (peak α = ${maxFlightA.toFixed(0)}°).`);
  }

  if (fbwUnstable || anyTumbled) {
    liftE += 7;
    dragE += 9;
    drivers.push(`Unaugmented instability or tumble detected: trajectories are sensitive to small initial perturbations.`);
  }

  if (ir.tunnel.flightFailure === 'cracked') {
    liftE += 14;
    dragE += 18;
    drivers.push(`Brittle ${ir.mat.name} fractures under launch load; post-failure flight path is nonlinear.`);
  } else if (ir.tunnel.flightFailure === 'buckled') {
    liftE += 8;
    dragE += 10;
    drivers.push(`Wings buckle under launch g-load; aeroelastic deformation degrades glide predictability.`);
  }

  drivers.push(`Hand-throw speed, launch angle, and crease asymmetry add ±8–12% scatter beyond solver bounds (sampled in Build Tolerance).`);

  const rangeE = Math.min(45, 0.55 * liftE + 0.65 * dragE);
  const tier = (rangeE <= 10.5 && maxFlightA <= 16 && !fbwUnstable && ir.tunnel.flightFailure === 'intact')
    ? 'high'
    : (rangeE <= 20 && maxFlightA <= 23)
    ? 'moderate'
    : 'low';

  return {
    view: 'matrix',
    scopeTitle: 'Test Flight (6-Chamber Bench)',
    solverLabel,
    fidelity: d.fidelity,
    tier,
    label: `±${Math.round(rangeE)}% est.`,
    liftE: Math.round(liftE),
    dragE: Math.round(dragE),
    rangeE: Math.round(rangeE),
    drivers,
  };
}

/** Run the 6-chamber Test Flight suite, view-aware uncertainty bounds, and deterministic Flight Coach. */
export function evaluateAll(spec, wtSpeed, wtAlphaDeg, tier1Aero = null) {
  const ir = compileAirframe(spec, wtSpeed, wtAlphaDeg, tier1Aero);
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
  const fbwUnstable = !pitchS || !yawS;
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

  const maxFlightA = Math.max(calm.maxA, head.maxA, cross.maxA);
  const anyTumbled = calm.tumbled || head.tumbled || cross.tumbled;
  const studioBounds = computeRegimeBounds({
    view: 'studio',
    ir,
    wtSpeed,
    wtAlphaDeg,
    maxFlightA,
    fbwUnstable,
    anyTumbled,
  });
  const matrixBounds = computeRegimeBounds({
    view: 'matrix',
    ir,
    wtSpeed,
    wtAlphaDeg,
    maxFlightA,
    fbwUnstable,
    anyTumbled,
  });

  // Deterministic Flight Coach recommendations (pure serializable action IDs for Web Worker transfer)
  const coach = [];
  const isO = spec.mode === 'origami';
  if (ir.tunnel.failureMode === 'cracked') {
    coach.push({
      severity: 'fail',
      title: `Wing Root Cracked (${ir.mat.name})`,
      body: `Peak stress (${ir.tunnel.stressMPa.toFixed(1)} MPa) exceeded brittle fracture limit (${ir.tunnel.limitMPa} MPa). Switch to ductile paper or thicken root chord.`,
      fix: { id: 'switch_heavy120', label: 'Switch to 120 gsm Paper' },
    });
  } else if (ir.tunnel.failureMode === 'buckled') {
    coach.push({
      severity: 'fail',
      title: `Crease Buckled (${ir.mat.name})`,
      body: `Wings buckled upward (${Math.abs(ir.tunnel.tipFlexMm).toFixed(1)} mm flex) under load. Use stiffer paper or add winglets.`,
      fix: { id: 'switch_heavy120', label: 'Switch to 120 gsm Paper' },
    });
  }
  if (isO && spec.origami.family === 'b2' && !yawS) {
    coach.push({
      severity: 'fail',
      title: 'Tailless B-2 Yaw Instability (FBW)',
      body: `Zero keel gives Cnβ = ${d.cnBeta.toFixed(3)} (unstable without split-drag rudders).`,
      fix: { id: 'stabilize_b2', label: 'Stabilize B-2 (Tip Fins + Reflex)' },
    });
  } else if (isO && spec.origami.family === 'f117' && !pitchS) {
    coach.push({
      severity: 'fail',
      title: 'F-117 Relaxed Pitch (FBW)',
      body: `Static margin is ${d.staticMarginPct.toFixed(1)}% (aft CG, matching the real jet).`,
      fix: { id: 'stabilize_f117', label: 'Stabilize F-117 (+2 Nose Locks + Reflex)' },
    });
  } else if (isO && spec.origami.family === 'x29' && !pitchS) {
    coach.push({
      severity: 'fail',
      title: 'X-29 Forward-Sweep Instability (FBW)',
      body: `Static margin is ${d.staticMarginPct.toFixed(1)}% (forward-swept wings and canards shift AC ahead of CG).`,
      fix: { id: 'stabilize_x29', label: 'Stabilize X-29 (+2 Nose Locks + Trim)' },
    });
  } else if (!pitchS) {
    coach.push({
      severity: 'fail',
      title: `Pitch Unstable (SM ${d.staticMarginPct.toFixed(1)}%)`,
      body: 'CG is too far aft relative to the Neutral Point.',
      fix: isO ? { id: 'add_nose_lock', label: 'Add +1 Nose Lock Layer' } : null,
    });
  }
  if (!yawS && !(isO && spec.origami.family === 'b2')) {
    coach.push({
      severity: 'fail',
      title: `Weak Yaw Stability (Cnβ ${d.cnBeta.toFixed(3)})`,
      body: 'Add vertical keel depth or upturned wingtips behind CG.',
      fix: { id: 'add_winglets', label: 'Add 14 mm Winglets' },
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
    fidelity: d.fidelity,
    overall,
    calmRange: calm.range,
    glideRatio: effLd,
    tolPct,
    eigen: { pitchS, yawS, rollS, fbwUnstable },
    bounds: studioBounds,
    boundsByView: { studio: studioBounds, matrix: matrixBounds },
    chambers,
    coach,
  };
}

/** Apply a deterministic Flight Coach recommendation by action ID to an aircraft specification. */
export function applyCoachFix(spec, fixId) {
  switch (fixId) {
    case 'switch_heavy120':
      spec.paper.material = 'heavy120';
      return true;
    case 'stabilize_b2':
      spec.origami.nose_lock_layers = Math.min(4, spec.origami.nose_lock_layers + 2);
      spec.origami.wing_span_ratio = Math.min(spec.origami.wing_span_ratio, 0.80);
      spec.origami.winglet_height_mm = 26;
      spec.origami.dihedral_deg += 4;
      spec.origami.elevator_deg += 3.5;
      return true;
    case 'stabilize_f117':
      spec.origami.nose_lock_layers = Math.min(4, spec.origami.nose_lock_layers + 2);
      spec.origami.keel_depth_mm = 14;
      spec.origami.dihedral_deg += 5;
      spec.origami.elevator_deg += 3.5;
      return true;
    case 'stabilize_x29':
      spec.origami.nose_lock_layers = Math.min(4, spec.origami.nose_lock_layers + 2);
      spec.origami.dihedral_deg = Math.max(5, spec.origami.dihedral_deg + 3);
      spec.origami.elevator_deg += 3.5;
      return true;
    case 'add_nose_lock':
      spec.origami.nose_lock_layers = Math.min(4, spec.origami.nose_lock_layers + 1);
      spec.origami.elevator_deg += 1.5;
      return true;
    case 'add_winglets':
      if (spec.mode === 'origami') {
        spec.origami.winglet_height_mm = 14;
        spec.origami.keel_depth_mm = Math.max(16, spec.origami.keel_depth_mm);
      } else {
        spec.sandbox.fin_height_mm = 24;
      }
      return true;
    default:
      throw new Error(`Unknown Flight Coach fix action: "${fixId}"`);
  }
}

/**
 * Sample the exact compiled starboard wing geometry at normalized span fraction `spanFrac` in [0, 1].
 * Follows multi-segment planforms accurately (e.g. B-2 double-W sawtooth, F-117 W-chevron,
 * Concorde ogival delta, Space Shuttle double-delta) instead of linearly interpolating root-to-tip.
 */
export function sampleWingSectionAtSpan(ir, spanFrac) {
  const g = ir.geom;
  const hs = Math.max(1e-4, g.halfSpan);
  const sf = clamp(spanFrac, 0, 1);
  const yTarget = sf * hs;

  const wingQuads = ir.quads.filter((q) => q.role === 'wing' && q.side > 0);
  if (wingQuads.length === 0) {
    const xLe = g.xLe0 + sf * (g.xLe2 - g.xLe0);
    const xTe = g.xTe0 + sf * (g.xTe2 - g.xTe0);
    const chordM = Math.max(0.015, xTe - xLe);
    return {
      sf,
      yM: yTarget,
      xLe,
      xTe,
      chordM,
      maxChordM: chordM,
      chordRatio: 1,
      zBase: yTarget * Math.tan(g.dihedDeg * DEG) + ir.tunnel.tipFlexM * sf * sf,
      camber: g.wingCam,
      elevRad: g.elevDeg * DEG,
      layers: ir.mass.wingLayers,
    };
  }

  let maxChordM = 0.015;
  let minLeX = Infinity;
  let maxTeX = -Infinity;
  let chosen = wingQuads[0];
  let bestDist = Infinity;

  for (const q of wingQuads) {
    const cIn = Math.abs(q.te_in[0] - q.le_in[0]);
    const cOut = Math.abs(q.te_out[0] - q.le_out[0]);
    if (cIn > maxChordM) maxChordM = cIn;
    if (cOut > maxChordM) maxChordM = cOut;
    minLeX = Math.min(minLeX, q.le_in[0], q.le_out[0]);
    maxTeX = Math.max(maxTeX, q.te_in[0], q.te_out[0]);

    const yMin = Math.min(q.le_in[1], q.le_out[1]);
    const yMax = Math.max(q.le_in[1], q.le_out[1]);
    if (yTarget >= yMin - 1e-6 && yTarget <= yMax + 1e-6) {
      chosen = q;
      bestDist = 0;
    } else if (bestDist > 0) {
      const dist = yTarget < yMin ? yMin - yTarget : yTarget - yMax;
      if (dist < bestDist) {
        bestDist = dist;
        chosen = q;
      }
    }
  }

  const dy = chosen.le_out[1] - chosen.le_in[1];
  const v = Math.abs(dy) > 1e-6 ? clamp((yTarget - chosen.le_in[1]) / dy, 0, 1) : 0;
  const xLe = chosen.le_in[0] + v * (chosen.le_out[0] - chosen.le_in[0]);
  const xTe = chosen.te_in[0] + v * (chosen.te_out[0] - chosen.te_in[0]);
  const zLe = chosen.le_in[2] + v * (chosen.le_out[2] - chosen.le_in[2]);
  const chordM = Math.max(0.015, xTe - xLe);
  const wingSpanX = Math.max(0.025, maxTeX - minLeX);

  return {
    sf,
    yM: yTarget,
    xLe,
    xTe,
    minLeX,
    maxTeX,
    wingSpanX,
    chordM,
    maxChordM,
    chordRatio: clamp(chordM / maxChordM, 0.22, 1.0),
    zBase: zLe + ir.tunnel.tipFlexM * sf * sf,
    camber: chosen.camber,
    elevRad: chosen.elevRad,
    layers: chosen.layers,
  };
}

function smoothStep01(x) {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Single source of truth for local chordwise camber, trailing-edge reflex hinge,
 * root-keel crease pinning, and section half-thickness shared by 3D mesh extrusion and 2D slicing.
 */
export function evalSectionOffsetAndHalfThick(u, chordM, {
  role,
  camber,
  elevRad,
  layers,
  thickM,
  isSandbox,
  keelH,
  spanFrac,
}) {
  // Single-sheet origami with a ventral V-keel has a straight centerline root fold (y = 0);
  // trailing-edge reflex curls upward smoothly outboard of the root spine rather than tearing the keel.
  const hasRootKeelPin = !isSandbox && role === 'wing' && keelH > 0.001;
  const elevPin = hasRootKeelPin ? smoothStep01((spanFrac - 0.015) / 0.16) : 1.0;
  const camPin = hasRootKeelPin ? (0.30 + 0.70 * smoothStep01((spanFrac - 0.015) / 0.14)) : 1.0;
  const effElevRad = elevRad * elevPin;
  const effCamber = camber * camPin;

  const teBlend = smoothStep01((u - 0.72) / 0.08);
  const teLift = u > 0.72 ? teBlend * (u - 0.72) * Math.sin(effElevRad) : 0;
  const dzCenter = chordM * (4.0 * effCamber * u * (1 - u) + teLift);

  let halfThickM;
  if (isSandbox && (role === 'wing' || role === 'tail')) {
    // Textbook NACA 4-digit thickness distribution (9% main wing, 6% horizontal tail)
    const tc = role === 'tail' ? 0.060 : 0.090;
    const shape =
      0.2969 * Math.sqrt(Math.max(1e-5, u)) -
      0.1260 * u -
      0.3516 * u * u +
      0.2843 * u * u * u -
      0.1015 * u * u * u * u;
    halfThickM = Math.max(0.00035, chordM * (tc / 0.20) * Math.max(0.004, shape));
  } else {
    const rawThick = clamp(thickM * layers * 1.5, 0.00055, 0.0025);
    const leTaper = Math.sqrt(u / (u + 0.010));
    const teTaper = 1 - 0.55 * smoothStep01((u - 0.92) / 0.08);
    halfThickM = Math.max(0.00024, 0.5 * rawThick * leTaper * teTaper);
  }

  return { dzCenter, halfThickM, effElevRad, effCamber };
}

function sliceHorizontalQuadExact(ir, q, yTarget, sf) {
  const yIn0 = q.le_in[1], yIn1 = q.te_in[1];
  const yOut0 = q.le_out[1], yOut1 = q.te_out[1];
  const roots = [0, 1];
  if (Math.abs(yIn1 - yIn0) > 1e-8) {
    const r = (yTarget - yIn0) / (yIn1 - yIn0);
    if (r > 1e-6 && r < 1 - 1e-6) roots.push(r);
  }
  if (Math.abs(yOut1 - yOut0) > 1e-8) {
    const r = (yTarget - yOut0) / (yOut1 - yOut0);
    if (r > 1e-6 && r < 1 - 1e-6) roots.push(r);
  }
  roots.sort((a, b) => a - b);

  const valid = [];
  for (let i = 0; i < roots.length - 1; i++) {
    const uMid = 0.5 * (roots[i] + roots[i + 1]);
    const yi = (1 - uMid) * yIn0 + uMid * yIn1;
    const yo = (1 - uMid) * yOut0 + uMid * yOut1;
    if (yTarget >= Math.min(yi, yo) - 1e-6 && yTarget <= Math.max(yi, yo) + 1e-6) {
      valid.push([roots[i], roots[i + 1]]);
    }
  }
  if (!valid.length) return null;
  const u0 = valid[0][0];
  const u1 = valid[valid.length - 1][1];
  if (u1 - u0 < 1e-4) return null;

  const N = 48;
  const samples = [];
  const buckled = ir.tunnel.failureMode === 'buckled';
  const dzFlex =
    (q.role === 'wing' || q.role === 'nose_fold')
      ? ir.tunnel.tipFlexM * sf * sf + (buckled && sf > 0.30 ? (sf - 0.30) * 0.042 * Math.sign(ir.tunnel.tipFlexM || 1) : 0)
      : 0;
  const wingSec = q.conformWing ? sampleWingSectionAtSpan(ir, sf) : null;

  for (let k = 0; k <= N; k++) {
    const u = u0 + (k / N) * (u1 - u0);
    const yi = (1 - u) * yIn0 + u * yIn1;
    const yo = (1 - u) * yOut0 + u * yOut1;
    const v = Math.abs(yo - yi) > 1e-7 ? clamp((yTarget - yi) / (yo - yi), 0, 1) : 0;
    const leX = q.le_in[0] * (1 - v) + q.le_out[0] * v;
    const leY = q.le_in[1] * (1 - v) + q.le_out[1] * v;
    const leZ = q.le_in[2] * (1 - v) + q.le_out[2] * v;
    const teX = q.te_in[0] * (1 - v) + q.te_out[0] * v;
    const teY = q.te_in[1] * (1 - v) + q.te_out[1] * v;
    const teZ = q.te_in[2] * (1 - v) + q.te_out[2] * v;
    const chord = Math.max(0.01, Math.hypot(teX - leX, teY - leY, teZ - leZ));
    const gx = leX + u * (teX - leX);
    let dzConform = 0;
    if (wingSec && gx >= wingSec.xLe && gx <= wingSec.xTe) {
      const uW = clamp((gx - wingSec.xLe) / Math.max(0.01, wingSec.chordM), 0, 1);
      dzConform = evalSectionOffsetAndHalfThick(uW, wingSec.chordM, {
        role: 'wing',
        camber: wingSec.camber,
        elevRad: wingSec.elevRad,
        layers: wingSec.layers,
        thickM: ir.mass.thickM,
        isSandbox: Boolean(ir.isSandbox),
        keelH: ir.geom.keelH,
        spanFrac: sf,
      }).dzCenter;
    }
    const gzBase = leZ + u * (teZ - leZ) + dzFlex + dzConform;
    const prof = evalSectionOffsetAndHalfThick(u, chord, {
      role: q.role,
      camber: q.camber,
      elevRad: q.elevRad,
      layers: q.layers,
      thickM: ir.mass.thickM,
      isSandbox: Boolean(ir.isSandbox),
      keelH: ir.geom.keelH,
      spanFrac: sf,
    });
    samples.push({
      x: gx,
      zTop: gzBase + prof.dzCenter + prof.halfThickM,
      zBot: gzBase + prof.dzCenter - prof.halfThickM,
      layers: q.layers,
      effElevRad: prof.effElevRad,
      effCamber: prof.effCamber,
    });
  }

  samples.sort((a, b) => a.x - b.x);
  if (samples[samples.length - 1].x - samples[0].x < 0.004) return null;
  return {
    role: q.role,
    xMin: samples[0].x,
    xMax: samples[samples.length - 1].x,
    samples,
  };
}

function interpQuadSliceAtX(sl, x) {
  const s = sl.samples;
  if (x <= s[0].x) return s[0];
  if (x >= s[s.length - 1].x) return s[s.length - 1];
  let lo = 0;
  let hi = s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const t = (x - s[lo].x) / Math.max(1e-9, s[hi].x - s[lo].x);
  return {
    zTop: s[lo].zTop + t * (s[hi].zTop - s[lo].zTop),
    zBot: s[lo].zBot + t * (s[hi].zBot - s[lo].zBot),
    layers: s[lo].layers + t * (s[hi].layers - s[lo].layers),
    effElevRad: s[lo].effElevRad + t * (s[hi].effElevRad - s[lo].effElevRad),
    effCamber: s[lo].effCamber + t * (s[hi].effCamber - s[lo].effCamber),
  };
}

/**
 * Intersect the compiled 3D aircraft mesh with the vertical plane Y = spanFrac * halfSpan.
 * Returns the exact merged primary wing/body cross-section (including dorsal nose_fold humps,
 * stealth pyramid facets, payload bays, and engine nacelles), any tandem sliced canards or
 * horizontal tails, and the complete untruncated centerline side-view body silhouette.
 */
export function sliceAirframeAtSpan(ir, spanFrac, nHalf = 26) {
  const hs = Math.max(1e-4, ir.geom.halfSpan);
  const sf = clamp(spanFrac, 0.02, 0.96);
  const yCut = sf * hs;

  // Full longitudinal & vertical aircraft bounds for 1:1 isotropic side-elevation projection
  let xAircraftMin = Infinity;
  let xAircraftMax = -Infinity;
  const bodyVertsXZ = [];
  for (const q of ir.quads) {
    if (q.side < 0) continue;
    for (const pt of [q.le_in, q.te_in, q.le_out, q.te_out]) {
      if (pt[0] < xAircraftMin) xAircraftMin = pt[0];
      if (pt[0] > xAircraftMax) xAircraftMax = pt[0];
      bodyVertsXZ.push([pt[0], pt[2] + 0.005], [pt[0], pt[2] - 0.004]);
    }
  }
  if (!Number.isFinite(xAircraftMin)) {
    xAircraftMin = 0;
    xAircraftMax = ir.mass.length;
  }

  const wingQuads = ir.quads.filter((q) => q.side > 0 && q.role === 'wing');
  const minWingY = wingQuads.length
    ? Math.min(...wingQuads.map((q) => Math.min(q.le_in[1], q.le_out[1], q.te_in[1], q.te_out[1])))
    : 0;
  const wingSlices = wingQuads
    .map((q) => sliceHorizontalQuadExact(ir, q, Math.max(yCut, minWingY + 1e-5), sf))
    .filter(Boolean);
  const noseSlices = ir.quads
    .filter((q) => q.side > 0 && q.role === 'nose_fold')
    .map((q) => sliceHorizontalQuadExact(ir, q, yCut, sf))
    .filter(Boolean);

  const wX0 = Math.min(...wingSlices.map((s) => s.xMin));
  const wX1 = Math.max(...wingSlices.map((s) => s.xMax));
  const mergedInput = [...wingSlices, ...noseSlices];
  const xLe = Math.min(...mergedInput.map((s) => s.xMin));
  const xTe = Math.max(...mergedInput.map((s) => s.xMax));
  const chordM = Math.max(0.015, xTe - xLe);

  const evalWingAt = (x) => {
    let top = -Infinity;
    let bot = Infinity;
    let layers = 1;
    let effElevRad = 0;
    let effCamber = 0;
    let hit = false;
    for (const ws of wingSlices) {
      if (x >= ws.xMin - 1e-4 && x <= ws.xMax + 1e-4) {
        const p = interpQuadSliceAtX(ws, clamp(x, ws.xMin, ws.xMax));
        if (p.zTop > top) top = p.zTop;
        if (p.zBot < bot) bot = p.zBot;
        layers = Math.max(layers, p.layers);
        effElevRad = p.effElevRad;
        effCamber = p.effCamber;
        hit = true;
      }
    }
    if (!hit) {
      const nearest = x < wX0 ? wingSlices[0] : wingSlices[wingSlices.length - 1];
      return interpQuadSliceAtX(nearest, clamp(x, nearest.xMin, nearest.xMax));
    }
    return { zTop: top, zBot: bot, layers, effElevRad, effCamber };
  };

  const evalNoseAt = (x) => {
    let top = -Infinity;
    let bot = Infinity;
    let layers = 0;
    let hit = false;
    for (const ns of noseSlices) {
      if (x >= ns.xMin - 1e-4 && x <= ns.xMax + 1e-4) {
        const p = interpQuadSliceAtX(ns, clamp(x, ns.xMin, ns.xMax));
        if (p.zTop > top) top = p.zTop;
        if (p.zBot < bot) bot = p.zBot;
        layers = Math.max(layers, p.layers);
        hit = true;
      }
    }
    return hit ? { zTop: top, zBot: bot, layers } : null;
  };

  const wLe = evalWingAt(wX0);
  const wTe = evalWingAt(wX1);
  const nFront = evalNoseAt(xLe);
  const nBack = evalNoseAt(xTe);
  const zFrontBot = nFront ? nFront.zBot : wLe.zBot;
  const zBackBot = nBack ? nBack.zBot : wTe.zBot;

  const M = 128;
  const rawUp = new Float64Array(M + 1);
  const rawLo = new Float64Array(M + 1);
  const seamXZ = [];
  let maxLayersAt = 1;

  for (let m = 0; m <= M; m++) {
    const u = m / M;
    const x = xLe + u * chordM;
    const nPt = evalNoseAt(x);
    if (x < wX0) {
      const t = (x - xLe) / Math.max(1e-6, wX0 - xLe);
      const belly = zFrontBot + t * (wLe.zBot - zFrontBot);
      rawUp[m] = nPt ? nPt.zTop : wLe.zTop;
      rawLo[m] = nPt ? Math.min(nPt.zBot, belly) : belly;
      if (nPt) maxLayersAt = Math.max(maxLayersAt, nPt.layers);
    } else if (x > wX1) {
      const t = (x - wX1) / Math.max(1e-6, xTe - wX1);
      const belly = wTe.zBot + t * (zBackBot - wTe.zBot);
      rawUp[m] = nPt ? nPt.zTop : wTe.zTop;
      rawLo[m] = nPt ? Math.min(nPt.zBot, belly) : belly;
      if (nPt) maxLayersAt = Math.max(maxLayersAt, nPt.layers);
    } else {
      const wPt = evalWingAt(x);
      rawUp[m] = nPt ? Math.max(wPt.zTop, nPt.zTop) : wPt.zTop;
      rawLo[m] = wPt.zBot;
      maxLayersAt = Math.max(maxLayersAt, wPt.layers + (nPt ? nPt.layers : 0));
      if (nPt && nPt.zTop > wPt.zTop + 0.0005 && m % 3 === 0) {
        seamXZ.push([x, wPt.zTop]);
      }
    }
  }

  // Gentle 3-pass crease bend rounding (~1.5% chord radius) preserves facet shapes while keeping Hess-Smith smooth
  let smUp = Float64Array.from(rawUp);
  let smLo = Float64Array.from(rawLo);
  for (let pass = 0; pass < 3; pass++) {
    const nextUp = Float64Array.from(smUp);
    const nextLo = Float64Array.from(smLo);
    for (let m = 1; m < M; m++) {
      nextUp[m] = 0.25 * smUp[m - 1] + 0.5 * smUp[m] + 0.25 * smUp[m + 1];
      nextLo[m] = 0.25 * smLo[m - 1] + 0.5 * smLo[m] + 0.25 * smLo[m + 1];
    }
    smUp = nextUp;
    smLo = nextLo;
  }

  const zMidRef = 0.5 * (0.5 * (smUp[0] + smLo[0]) + 0.5 * (smUp[M] + smLo[M]));
  const sampleGrid = (arr, u) => {
    const f = clamp(u * M, 0, M);
    const i0 = Math.min(M - 1, Math.floor(f));
    const t = f - i0;
    return arr[i0] * (1 - t) + arr[i0 + 1] * t;
  };

  const upperXZ = [];
  const lowerXZ = [];
  const upperNormY = new Float64Array(nHalf + 1);
  const lowerNormY = new Float64Array(nHalf + 1);

  for (let i = 0; i <= nHalf; i++) {
    const u = 0.5 * (1 - Math.cos((Math.PI * i) / nHalf));
    const x = xLe + u * chordM;
    const upM = sampleGrid(smUp, u);
    const loM = sampleGrid(smLo, u);
    const midZ = 0.5 * (upM + loM);
    const midY = (midZ - zMidRef) / chordM;
    if (i === 0 || i === nHalf) {
      upperNormY[i] = midY;
      lowerNormY[i] = midY;
      upperXZ.push([x, midZ]);
      lowerXZ.push([x, midZ]);
    } else {
      const endTaper = smoothStep01(u / 0.03) * smoothStep01((1 - u) / 0.03);
      const minHalfT = 0.0065 * Math.sqrt(u / (u + 0.015)) * (1 - 0.65 * smoothStep01((u - 0.90) / 0.10));
      const halfNorm = Math.max(minHalfT, (0.5 * (upM - loM) / chordM) * (0.35 + 0.65 * endTaper));
      upperNormY[i] = midY + halfNorm;
      lowerNormY[i] = midY - halfNorm;
      upperXZ.push([x, midZ + halfNorm * chordM]);
      lowerXZ.push([x, midZ - halfNorm * chordM]);
    }
  }

  // Tandem secondary lifting surfaces (forward canards, aft horizontal tails / strakes) sliced by Y = yCut
  const secondarySlices = [];
  for (const q of ir.quads) {
    if (q.side <= 0 || (q.role !== 'canard' && q.role !== 'tail')) continue;
    const sl = sliceHorizontalQuadExact(ir, q, yCut, sf);
    if (!sl) continue;
    // Keep tandem surfaces that sit ahead of, behind, or vertically displaced (e.g. elevated T-tail) from primary
    const zAvgSec = 0.5 * (sl.samples[0].zTop + sl.samples[sl.samples.length - 1].zBot);
    const overlapsX = sl.xMax > xLe + 0.003 && sl.xMin < xTe - 0.003;
    if (overlapsX && Math.abs(zAvgSec - zMidRef) < 0.008) continue;

    const secUpperXZ = [];
    const secLowerXZ = [];
    const nSec = 18;
    const cSec = Math.max(0.01, sl.xMax - sl.xMin);
    for (let i = 0; i <= nSec; i++) {
      const u = 0.5 * (1 - Math.cos((Math.PI * i) / nSec));
      const x = sl.xMin + u * cSec;
      const p = interpQuadSliceAtX(sl, x);
      const midZ = 0.5 * (p.zTop + p.zBot);
      if (i === 0 || i === nSec) {
        secUpperXZ.push([x, midZ]);
        secLowerXZ.push([x, midZ]);
      } else {
        secUpperXZ.push([x, p.zTop]);
        secLowerXZ.push([x, p.zBot]);
      }
    }
    secondarySlices.push({
      role: q.role,
      xLe: sl.xMin,
      xTe: sl.xMax,
      upperXZ: secUpperXZ,
      lowerXZ: secLowerXZ,
    });
  }

  // Complete untruncated 3D centerline side-elevation silhouette (ventral keel / boom, dorsal body spine, vertical fin)
  const centerlinePolys = [];
  for (const q of ir.quads) {
    if (q.side <= 0) continue;
    if (q.role === 'keel' && q.te_out[2] < -0.001) {
      centerlinePolys.push({
        kind: ir.isSandbox ? 'fuselage_boom' : 'ventral_keel',
        label: ir.isSandbox ? 'Boom' : (ir.geom.keelH >= 0.008 ? 'Keel' : ''),
        ptsXZ: [
          [q.le_in[0], q.le_in[2]],
          [q.te_in[0], q.te_in[2]],
          [q.te_out[0], q.te_out[2]],
          [q.le_out[0], q.le_out[2]],
        ],
      });
    } else if (
      (q.role === 'winglet' || q.role === 'keel') &&
      Math.abs(q.le_in[1]) < 0.002 &&
      Math.abs(q.le_out[1]) < 0.002 &&
      q.te_out[2] > 0.005
    ) {
      centerlinePolys.push({
        kind: 'vertical_fin',
        label: 'Fin',
        ptsXZ: [
          [q.le_in[0], q.le_in[2]],
          [q.te_in[0], q.te_in[2]],
          [q.te_out[0], q.te_out[2]],
          [q.le_out[0], q.le_out[2]],
        ],
      });
    }
  }

  const spineSegs = ir.quads
    .filter((q) => q.side > 0 && q.role === 'nose_fold' && Math.abs(q.le_in[1]) < 0.0035 && Math.abs(q.te_in[1]) < 0.0035)
    .map((q) => ({ x0: q.le_in[0], z0: q.le_in[2], x1: q.te_in[0], z1: q.te_in[2] }))
    .sort((a, b) => a.x0 - b.x0);
  if (spineSegs.length > 0) {
    let maxSpineZ = 0;
    const ridge = [];
    for (const seg of spineSegs) {
      maxSpineZ = Math.max(maxSpineZ, seg.z0, seg.z1);
      if (!ridge.length || Math.hypot(seg.x0 - ridge[ridge.length - 1][0], seg.z0 - ridge[ridge.length - 1][1]) > 1e-4) {
        ridge.push([seg.x0, seg.z0]);
      }
      ridge.push([seg.x1, seg.z1]);
    }
    if (maxSpineZ > 0.0022 && ridge.length >= 2) {
      centerlinePolys.push({
        kind: 'dorsal_body',
        label: '',
        ptsXZ: [[ridge[0][0], 0], ...ridge, [ridge[ridge.length - 1][0], 0]],
      });
    }
  }

  return {
    sf,
    yM: yCut,
    xAircraftMin,
    xAircraftMax,
    aircraftLenM: Math.max(0.035, xAircraftMax - xAircraftMin),
    bodyVertsXZ,
    primary: {
      xLe,
      xTe,
      chordM,
      zMidRef,
      upperXZ,
      lowerXZ,
      upperNormY,
      lowerNormY,
      seamXZ,
      layersAt: Math.max(1, Math.round(maxLayersAt)),
      effElevDeg: wTe.effElevRad / DEG,
      effCamber: wTe.effCamber,
    },
    secondarySlices,
    centerlinePolys,
  };
}
