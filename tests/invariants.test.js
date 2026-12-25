import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SANDBOX_SPEC, getMaterial, getPreset, getSheet, PRESETS } from '../src/config.js';
import { evaluateAll } from '../src/physics.js';
import { autoFixOrigami, renderOrigamiStepDiagram } from '../src/origami.js';
import { buildVolumetricAircraftBuffers, buildWindTunnelOverlays } from '../src/renderer3d.js';
import { computeAirfoilSliceGeometry } from '../src/slice2d.js';

const MOCK_PALETTE = {
  primary: '#2563eb',
  fail: '#dc2626',
  warn: '#d97706',
  pass: '#16a34a',
  paperFront: '#fcfaf4',
  paperBack: '#d8e6f7',
  paperStroke: '#1e293b',
  isLight: true,
};

function specFromPreset(preset) {
  return {
    mode: preset.mode,
    paper: { sheet: 'a4', material: preset.mat },
    origami: { ...preset.origami },
    sandbox: { ...(preset.sandbox || DEFAULT_SANDBOX_SPEC) },
  };
}

test('boundary lookups fail explicitly on unknown IDs', () => {
  assert.throws(() => getMaterial('unknown_material'), /Unknown material/);
  assert.throws(() => getSheet('unknown_sheet'), /Unknown sheet size/);
  assert.throws(() => getPreset('unknown_preset'), /Unknown aircraft preset/);
});

test('all 14 presets compile, evaluate 6 chambers, and build valid 3D meshes', () => {
  assert.equal(PRESETS.length, 14);
  for (const preset of PRESETS) {
    const spec = specFromPreset(preset);
    const result = evaluateAll(spec, 7.0, 7.0);

    assert.ok(Number.isFinite(result.overall), `${preset.id}: overall score must be finite`);
    assert.equal(result.chambers.length, 6, `${preset.id}: expected 6 flight test chambers`);
    assert.ok(result.ir.quads.length > 0, `${preset.id}: expected non-empty panel geometry`);

    const mesh = buildVolumetricAircraftBuffers(result.ir, 0);
    assert.ok(mesh.tris.length > 0 && mesh.lines.length > 0, `${preset.id}: expected 3D mesh buffers`);

    const overlays = buildWindTunnelOverlays(result.ir, {
      wtSpeed: 7.0,
      wtAlphaDeg: 7.0,
      slicePct: 38,
      showFlow: true,
      showForces: true,
      showSlice: true,
      simTime: 1.0,
    });
    assert.ok(overlays.lines.length > 0 && overlays.tris.length > 0, `${preset.id}: expected wind tunnel overlay buffers`);
  }
});

test('all 13 origami presets are foldable out-of-the-box with valid Before/After SVGs', () => {
  const origamiPresets = PRESETS.filter((p) => p.mode === 'origami');
  assert.equal(origamiPresets.length, 13);

  for (const preset of origamiPresets) {
    const spec = specFromPreset(preset);
    const { ir } = evaluateAll(spec, 7.0, 7.0);
    const rep = ir.origamiReport;
    assert.equal(rep.is_foldable, true, `${preset.id} should be foldable: ${JSON.stringify(rep.issues)}`);
    assert.ok(rep.steps.length >= 4, `${preset.id} should have folding steps`);

    for (const st of rep.steps) {
      const before = renderOrigamiStepDiagram(st, st.step, 'before', spec, rep, ir, MOCK_PALETTE);
      const after = renderOrigamiStepDiagram(st, st.step, 'after', spec, rep, ir, MOCK_PALETTE);
      assert.ok(before.includes('<svg') && after.includes('<svg'), `${preset.id} step ${st.step} SVG invalid`);
    }
  }
});

test('FBW jets (F-117, B-2, X-29) exhibit expected unaugmented instability while remaining foldable', () => {
  const f117 = evaluateAll(specFromPreset(getPreset('f117_nighthawk')), 7.0, 7.0);
  assert.equal(f117.eigen.pitchS, false, 'F-117 should be pitch-unstable unaugmented');
  assert.equal(f117.ir.origamiReport.is_foldable, true, 'F-117 must remain foldable');

  const b2 = evaluateAll(specFromPreset(getPreset('b2_spirit')), 7.0, 7.0);
  assert.equal(b2.eigen.yawS, false, 'B-2 should be yaw-unstable unaugmented');
  assert.equal(b2.ir.origamiReport.is_foldable, true, 'B-2 must remain foldable');

  const x29 = evaluateAll(specFromPreset(getPreset('x29_forward')), 7.0, 7.0);
  assert.equal(x29.eigen.pitchS, false, 'X-29 should be pitch-unstable unaugmented');
  assert.equal(x29.ir.origamiReport.is_foldable, true, 'X-29 must remain foldable');
});

test('autoFixOrigami repairs both 3D Sandbox and over-constrained Origami designs', () => {
  // 1. 3D Sandbox brittle balsa sailplane -> foldable single-sheet origami
  const balsaSpec = specFromPreset(getPreset('balsa_glider'));
  assert.equal(evaluateAll(balsaSpec, 7.0, 7.0).ir.origamiReport.is_foldable, false);
  autoFixOrigami(balsaSpec);
  const fixedBalsa = evaluateAll(balsaSpec, 7.0, 7.0);
  assert.equal(fixedBalsa.ir.origamiReport.is_foldable, true, `Auto-fix left issues: ${JSON.stringify(fixedBalsa.ir.origamiReport.issues)}`);

  // 2. Violating all origami laws simultaneously (width, camber, brittle material, micro-fold, sawtooth)
  const broken = specFromPreset(getPreset('nakamura_lock'));
  broken.paper.material = 'balsa';
  broken.origami.wing_span_ratio = 0.95;
  broken.origami.keel_depth_mm = 30;
  broken.origami.winglet_height_mm = 2;
  broken.origami.camber_pct = 5.8;
  broken.origami.nose_fold_ratio = 0.70;
  broken.origami.trailing_sawtooth = 1.0;

  assert.equal(evaluateAll(broken, 7.0, 7.0).ir.origamiReport.is_foldable, false);
  autoFixOrigami(broken);
  const repaired = evaluateAll(broken, 7.0, 7.0);
  assert.equal(repaired.ir.origamiReport.is_foldable, true, `Auto-fix left issues: ${JSON.stringify(repaired.ir.origamiReport.issues)}`);
});

test('high airspeed triggers structural buckling on 60 gsm paper and cracking on brittle balsa', () => {
  const skyKing = evaluateAll(specFromPreset(getPreset('sky_king')), 16.0, 7.0);
  assert.equal(skyKing.ir.tunnel.failureMode, 'buckled');

  const balsa = evaluateAll(specFromPreset(getPreset('balsa_glider')), 18.0, 14.0);
  assert.equal(balsa.ir.tunnel.failureMode, 'cracked');
});

test('3D aircraft mesh is bilaterally symmetric across the centerline for all 14 presets', () => {
  for (const preset of PRESETS) {
    const spec = specFromPreset(preset);
    // Boost camber & TE reflex to stress-test bilateral normal orientation
    if (spec.mode === 'origami') {
      spec.origami.camber_pct = 3.5;
      spec.origami.elevator_deg = 8.0;
    } else {
      spec.sandbox.camber_pct = 4.5;
      spec.sandbox.elevator_deg = 8.0;
    }
    const { ir } = evaluateAll(spec, 7.0, 7.0);
    const mesh = buildVolumetricAircraftBuffers(ir, 0);
    const t = mesh.tris;

    // Collect quantized vertices (x, y, z) and check that every vertex has its mirror (x, y, -z)
    const quant = (v) => Math.round(v * 2000); // 0.5 mm grid
    const verts = new Set();
    for (let i = 0; i < t.length; i += 10) {
      verts.add(`${quant(t[i])},${quant(t[i + 1])},${quant(t[i + 2])}`);
    }
    let unmatched = 0;
    for (let i = 0; i < t.length; i += 10) {
      const mx = quant(t[i]);
      const my = quant(t[i + 1]);
      const mz = quant(-t[i + 2]);
      // Allow +/-1 quantization bucket tolerance for floating-point rounding near half-grid boundaries
      let found = false;
      for (let dx = -1; dx <= 1 && !found; dx++) {
        for (let dy = -1; dy <= 1 && !found; dy++) {
          for (let dz = -1; dz <= 1 && !found; dz++) {
            if (verts.has(`${mx + dx},${my + dy},${mz + dz}`)) found = true;
          }
        }
      }
      if (!found) unmatched++;
    }
    assert.equal(unmatched, 0, `${preset.id}: found ${unmatched} asymmetric vertices across centerline`);
  }
});

test('Side Airfoil Slice pitches nose-up for positive alpha and streamlines never penetrate the wing', () => {
  for (const preset of PRESETS) {
    const baseSpec = specFromPreset(preset);
    for (const alphaDeg of [-6, 7, 20]) {
      for (const slicePct of [15, 38, 75]) {
        const { ir } = evaluateAll(baseSpec, 7.0, alphaDeg);
        const g2 = computeAirfoilSliceGeometry(900, 175, baseSpec, ir, {
          wtAlphaDeg: alphaDeg,
          slicePct,
          simTime: 1.2,
        });

        for (const sl of g2.streamlines) {
          for (const [px, py] of sl.pts) {
            if (px >= g2.xLE && px <= g2.xTE) {
              if (sl.isUpper) {
                assert.ok(
                  py <= g2.yTopAt(px) - 3.5,
                  `${preset.id} α=${alphaDeg} slice=${slicePct}%: upper streamline penetrated airfoil at x=${px.toFixed(1)}`,
                );
              } else {
                assert.ok(
                  py >= g2.yBotAt(px) + 3.5,
                  `${preset.id} α=${alphaDeg} slice=${slicePct}%: lower streamline penetrated airfoil at x=${px.toFixed(1)}`,
                );
              }
            }
          }
        }
      }
    }
  }

  // Positive alpha with zero camber/reflex must place leading edge higher (smaller y) than trailing edge
  const flatSpec = specFromPreset(getPreset('classic_dart'));
  flatSpec.origami.camber_pct = 0;
  flatSpec.origami.elevator_deg = 0;
  const { ir } = evaluateAll(flatSpec, 7.0, 10.0);
  const g2 = computeAirfoilSliceGeometry(900, 175, flatSpec, ir, { wtAlphaDeg: 10.0, slicePct: 40, simTime: 0 });
  assert.ok(g2.upperPts[0][1] < g2.upperPts[g2.segs][1], 'Positive alpha must pitch nose UP (lower canvas y than tail)');
});
