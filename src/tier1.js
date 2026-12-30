/**
 * Tier-1 Physics Orchestrator: couples the 3D Biot-Savart Vortex Lattice Method (VLM),
 * 2D Hess-Smith + Thwaites/Head Integral Boundary Layer solver, and RK4 6-DOF flight
 * trajectory bench into one pure, deterministic evaluation pass.
 *
 * Shared directly by the background Web Worker (`solver.worker.js`) and Node unit tests.
 */

import { clamp } from './math.js?v=20261229-08';
import { clampTunnelAlphaDeg, clampTunnelSpeed, DEG, NU } from './config.js?v=20261229-08';
import { compileAirframe, evaluateAll } from './physics.js?v=20261229-08';
import { solveVlm3D } from './vlm3d.js?v=20261229-08';
import { solveViscousSection } from './viscous2d.js?v=20261229-08';

/**
 * Execute the complete Tier-1 aerodynamics and 6-chamber flight bench evaluation.
 * Returns the full structured-clone-safe result object with `fidelity: 'tier1'` and `elapsedMs`.
 */
export function evaluateTier1(spec, wtSpeed, wtAlphaDeg) {
  const t0 = performance.now();
  const safeSpeed = clampTunnelSpeed(wtSpeed);
  const safeAlphaDeg = clampTunnelAlphaDeg(wtAlphaDeg);

  // 1. Compile 3D folded-layer panel geometry and mass distribution
  const baseIr = compileAirframe(spec, safeSpeed, safeAlphaDeg, null);

  // 2. Solve 3D Biot-Savart VLM on the compiled 3D quads (6 canonical flow states + Trefftz drag)
  const vlm = solveVlm3D(baseIr);

  // 3. Solve 2D Integral Boundary Layer at the 3D finite-wing effective angle of attack (subtracting induced downwash)
  const alphaGeomRad = safeAlphaDeg * DEG;
  const cl3d = vlm.cl0 + vlm.clAlpha * alphaGeomRad;
  const alphaIndRad = cl3d / (Math.PI * Math.max(0.6, baseIr.mass.ar * vlm.oswaldE));
  const alphaEffRad = clamp(alphaGeomRad - alphaIndRad, -24 * DEG, 24 * DEG);
  const reWt = Math.max(1.2e4, (safeSpeed * baseIr.mass.mac) / NU);
  const viscous = solveViscousSection({
    alphaRad: alphaEffRad,
    camber: baseIr.geom.wingCam,
    elevRad: baseIr.geom.elevDeg * DEG,
    isSandbox: spec.mode === 'sandbox',
    layersAt: baseIr.mass.wingLayers,
    stepU: baseIr.geom.effNoseRatio,
    reynolds: reWt,
  });

  // 4. Re-evaluate wind tunnel forces, structural flex, RK4 6-DOF flight suite, and regime bounds
  const result = evaluateAll(spec, safeSpeed, safeAlphaDeg, { vlm, viscous });
  result.elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
  return result;
}
