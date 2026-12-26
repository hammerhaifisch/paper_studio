/**
 * ES Module Web Worker for background Tier-1 aerodynamic refinement.
 * Keeps active UI dragging at 60 fps on the main thread while computing
 * exact 3D VLM + 2D Viscous BL + RK4 6-DOF trajectories off-thread.
 */

import { evaluateTier1 } from './tier1.js?v=20261225-15';

self.onmessage = ({ data }) => {
  const { jobId, spec, wtSpeed, wtAlphaDeg } = data;
  try {
    const result = evaluateTier1(spec, wtSpeed, wtAlphaDeg);
    self.postMessage({ ok: true, jobId, result });
  } catch (err) {
    self.postMessage({
      ok: false,
      jobId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
