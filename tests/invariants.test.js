import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_SHEET_ID, DEG, getMaterial, getPreset, getSheet, PRESETS, SHEETS, TUNNEL_BOUNDS } from '../src/config.js';
import { m4FromFrdPose, m4PitchGL, pitchBodyToWindGL, pitchBodyXZToWindXZ, qFromEuler } from '../src/math.js';
import { applyCoachFix, compileAirframe, evaluateAll, sliceAirframeAtSpan } from '../src/physics.js';
import { autoFixOrigami, renderOrigamiStepDiagram } from '../src/origami.js';
import { simulateOrigamiBlueprint, verifyOrigamiSimulation } from '../src/origami_sim.js';
import { buildVolumetricAircraftBuffers, buildWindTunnelOverlays, evalWingFlexZ } from '../src/renderer3d.js';
import { computeAirfoilSliceGeometry } from '../src/slice2d.js';
import { solveVlm3D } from '../src/vlm3d.js';
import { solveViscousSection } from '../src/viscous2d.js';
import { evaluateTier1 } from '../src/tier1.js';
import { renderSimulationGuide } from '../src/guide.js';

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
    paper: { sheet: DEFAULT_SHEET_ID, material: preset.mat },
    origami: { ...preset.origami },
    sandbox: preset.sandbox ? { ...preset.sandbox } : null,
  };
}

test('boundary lookups fail explicitly on unknown IDs', () => {
  assert.equal(DEFAULT_SHEET_ID, 'letter');
  assert.equal(Object.keys(SHEETS)[0], 'letter');
  assert.throws(() => getMaterial('unknown_material'), /Unknown material/);
  assert.throws(() => getSheet('unknown_sheet'), /Unknown sheet size/);
  assert.throws(() => getPreset('unknown_preset'), /Unknown aircraft preset/);
  assert.throws(() => applyCoachFix(specFromPreset(PRESETS[0]), 'unknown_fix'), /Unknown Flight Coach fix/);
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

test('all 13 origami presets pass exact polygon-layer isometry, area conservation, continuity, and tool honesty on A4 and US Letter', () => {
  const origamiPresets = PRESETS.filter((p) => p.mode === 'origami');
  assert.equal(origamiPresets.length, 13);

  const pureOrigamiIds = new Set([
    'nakamura_lock',
    'classic_dart',
    'distance_glider',
    'sky_king',
    'canard_wing',
    'concorde_delta',
    'sr71_blackbird',
    'eurofighter_typhoon',
    'space_shuttle',
  ]);
  const scissorsIds = new Set(['b2_spirit', 'f117_nighthawk', 'f22_raptor', 'x29_forward']);

  for (const sheet of Object.values(SHEETS)) {
    for (const preset of origamiPresets) {
      const spec = specFromPreset(preset);
      spec.paper.sheet = sheet.id;
      const evaluated = evaluateAll(spec, 7.0, 7.0);
      const { ir } = evaluated;
      const rep = ir.origamiReport;
      assert.equal(rep.is_foldable, true, `${preset.id} (${sheet.id}) should be foldable: ${JSON.stringify(rep.issues)}`);
      assert.ok(rep.steps.length >= 6, `${preset.id} (${sheet.id}) should have atomic step-by-step sequence`);

      // Worker structuredClone compatibility
      const cloned = structuredClone(rep);
      assert.equal(cloned.steps.length, rep.steps.length);

      // Exact geometric simulation check using the compiled airframe context
      const sim = simulateOrigamiBlueprint(spec, sheet, {
        lengthMm: ir.geom.length * 1000,
        halfSpanMm: ir.geom.halfSpan * 1000,
        sweepDeg: ir.geom.sweepDeg,
        dihedDeg: ir.geom.dihedDeg,
        elevDeg: ir.geom.elevDeg,
        wingCam: ir.geom.wingCam,
        effNoseRatio: ir.geom.effNoseRatio,
        sawVal: ir.geom.sawVal,
      });
      const check = verifyOrigamiSimulation(sim);
      assert.equal(check.ok, true, `${preset.id} (${sheet.id}) simulation failed: ${check.errors.join('; ')}`);
      assert.ok(check.maxEdgeErrMm < 1e-3, `${preset.id} edge error ${check.maxEdgeErrMm}`);
      assert.ok(check.maxAreaErrMm2 < 0.5, `${preset.id} area error ${check.maxAreaErrMm2}`);

      // Tool honesty & zero tape/glue
      assert.equal(rep.tools_required.includes('Glue'), false);
      assert.equal(rep.tools_required.includes('Tape'), false);
      if (pureOrigamiIds.has(preset.id)) {
        assert.deepEqual(rep.tools_required, [], `${preset.id} (${sheet.id}) must be pure origami with zero scissors`);
        assert.equal(rep.discarded_area_pct, 0, `${preset.id} must discard 0% paper`);
      } else if (scissorsIds.has(preset.id)) {
        assert.deepEqual(rep.tools_required, ['Scissors'], `${preset.id} (${sheet.id}) must disclose scissors`);
      }

      // Step 1 fold_unfold leaves faces flat and unmoved while recording centerline crease
      const s1 = rep.steps[0];
      assert.equal(s1.action, 'fold_unfold', `${preset.id} step 1 must be fold_unfold`);
      assert.equal(s1.beforeState.faces.length, s1.afterState.faces.length, `${preset.id} step 1 must leave sheet flat`);
      assert.ok(s1.afterState.creases.length > s1.beforeState.creases.length, `${preset.id} step 1 must record crease`);

      // Valid Before/After SVGs for every step (plus unclipped SPINE label check)
      for (const st of rep.steps) {
        const before = renderOrigamiStepDiagram(st, 'before', { ...MOCK_PALETTE, muted: '#64748b', flowAccent: '#0284c7' });
        const after = renderOrigamiStepDiagram(st, 'after', { ...MOCK_PALETTE, muted: '#64748b', flowAccent: '#0284c7' });
        assert.ok(before.includes('<svg') && after.includes('<svg'), `${preset.id} step ${st.step} SVG invalid`);
        assert.equal(before.includes('NaN'), false, `${preset.id} step ${st.step} before SVG contains NaN`);
        assert.equal(after.includes('NaN'), false, `${preset.id} step ${st.step} after SVG contains NaN`);
        for (const [ph, svg] of [['before', before], ['after', after]]) {
          const m = svg.match(/<text x="([^"]+)"[^>]*text-anchor="end"[^>]*>SPINE<\/text>/);
          if (m) {
            assert.ok(Number(m[1]) >= 40, `${preset.id} step ${st.step} ${ph} SPINE label clipped at x=${m[1]}`);
          }
          const markers = svg.match(/<marker\b[^>]*>/g) || [];
          for (const mk of markers) {
            assert.ok(mk.includes('markerUnits="userSpaceOnUse"'), `${preset.id} step ${st.step} ${ph} marker missing userSpaceOnUse: ${mk}`);
          }
          const topArrows = [...svg.matchAll(/<path d="M (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?) Q (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)"[^>]*marker-end="url\(#a[^"]+\)"/g)];
          for (const am of topArrows) {
            const chord = Math.hypot(Number(am[5]) - Number(am[1]), Number(am[6]) - Number(am[2]));
            assert.ok(chord >= 22, `${preset.id} (${sheet.id}) step ${st.step} ${ph} arrow chord too short: ${chord.toFixed(1)} px`);
          }
          const fpSplit = svg.split('FRONT PROFILE</text>');
          if (fpSplit.length === 2) {
            const fpBody = fpSplit[1];
            for (const lm of fpBody.matchAll(/<line\b[^>]*y1="(-?\d+(?:\.\d+)?)"[^>]*y2="(-?\d+(?:\.\d+)?)"/g)) {
              assert.ok(Number(lm[1]) >= 222 && Number(lm[2]) >= 222, `${preset.id} (${sheet.id}) step ${st.step} ${ph} FRONT PROFILE line overlaps caption: y=${lm[1]},${lm[2]}`);
            }
            for (const pm of fpBody.matchAll(/<(?:polyline|polygon)\b[^>]*points="([^"]+)"/g)) {
              for (const pair of pm[1].trim().split(/\s+/)) {
                const [, yStr] = pair.split(',');
                assert.ok(Number(yStr) >= 222, `${preset.id} (${sheet.id}) step ${st.step} ${ph} FRONT PROFILE poly overlaps caption: y=${yStr}`);
              }
            }
            for (const dm of fpBody.matchAll(/<path d="M (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?) Q (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)"/g)) {
              assert.ok(Number(dm[2]) >= 222 && Number(dm[4]) >= 222 && Number(dm[6]) >= 222, `${preset.id} (${sheet.id}) step ${st.step} ${ph} FRONT PROFILE path overlaps caption: y=${dm[2]},${dm[4]},${dm[6]}`);
            }
          }
        }
        if (preset.id === 'b2_spirit' && st.kind === 'dorsal_ridge') {
          const gMatch = after.match(/<g filter="[^"]+">([\s\S]*?)<\/g>/);
          assert.ok(gMatch, `b2_spirit (${sheet.id}) dorsal_ridge AFTER missing <g filter=...> group`);
          const gBody = gMatch[1];
          const lastWingFillIdx = gBody.lastIndexOf('stroke="none"/>');
          assert.ok(lastWingFillIdx >= 0, `b2_spirit (${sheet.id}) dorsal_ridge AFTER missing wing fill polygon`);
          const ridgeIdx = gBody.indexOf('fill-opacity="0.16"', lastWingFillIdx);
          const topSkinTail = gBody.slice(lastWingFillIdx, ridgeIdx >= 0 ? ridgeIdx : undefined);
          for (const lm of topSkinTail.matchAll(/<line\b[^>]*x1="(-?\d+(?:\.\d+)?)"[^>]*x2="(-?\d+(?:\.\d+)?)"/g)) {
            const lx1 = Number(lm[1]);
            const lx2 = Number(lm[2]);
            const isInteriorVert = Math.abs(lx1 - lx2) < 0.5 && lx1 > 28 && lx1 < 212 && Math.abs(lx1 - 120) > 2;
            assert.equal(isInteriorVert, false, `b2_spirit (${sheet.id}) dorsal_ridge AFTER top skin has interior vertical seam at x=${lx1}`);
          }
          const lineCount = (topSkinTail.match(/<line\b/g) || []).length;
          assert.ok(lineCount <= 22, `b2_spirit (${sheet.id}) dorsal_ridge AFTER top-skin tail has too many lines (${lineCount} > 22)`);
        }
        // Inside-reverse dorsal fin must sit strictly above non-fin layers so it stays visible
        if (st.kind === 'reverse_fin') {
          const finFaces = st.afterState.faces.filter((f) => f.group === 'dorsal_fin');
          const stayFaces = st.afterState.faces.filter((f) => f.group !== 'dorsal_fin');
          assert.ok(finFaces.length > 0, `${preset.id} (${sheet.id}) reverse_fin missing dorsal_fin faces`);
          const minFinZ = Math.min(...finFaces.map((f) => f.z));
          const maxStayZ = stayFaces.length ? Math.max(...stayFaces.map((f) => f.z)) : -Infinity;
          assert.ok(minFinZ > maxStayZ, `${preset.id} (${sheet.id}) reverse_fin occluded: minFinZ=${minFinZ} <= maxStayZ=${maxStayZ}`);
        }
      }
    }
  }

  // B-2 with trailing_sawtooth = 0 switches cleanly to pure origami (zero scissors, zero cut area)
  const b2PureSpec = specFromPreset(getPreset('b2_spirit'));
  b2PureSpec.origami.trailing_sawtooth = 0;
  const b2PureRep = evaluateAll(b2PureSpec, 7.0, 7.0).ir.origamiReport;
  assert.deepEqual(b2PureRep.tools_required, [], 'B-2 with zero sawtooth must require no scissors');
  assert.equal(b2PureRep.discarded_area_pct, 0, 'B-2 with zero sawtooth must discard 0% paper');

  // Aircraft-specific geometry checks on final unfolded state
  const b2Rep = evaluateAll(specFromPreset(getPreset('b2_spirit')), 7.0, 7.0).ir.origamiReport;
  assert.equal(b2Rep.is_landscape, true);
  assert.ok(b2Rep.final_dims_mm.spanMm / b2Rep.final_dims_mm.lengthMm > 1.8, 'B-2 must be wide landscape flying wing');

  const x29Faces = evaluateAll(specFromPreset(getPreset('x29_forward')), 7.0, 7.0).ir.origamiReport.steps.at(-1).afterState.faces;
  assert.equal(x29Faces.some((f) => f.group === 'dorsal_fin'), true, 'X-29 must have upright reverse-folded dorsal fin');

  for (const id of ['space_shuttle', 'concorde_delta', 'eurofighter_typhoon']) {
    const finFaces = evaluateAll(specFromPreset(getPreset(id)), 7.0, 7.0).ir.origamiReport.steps.at(-1).afterState.faces;
    assert.equal(finFaces.some((f) => f.group === 'dorsal_fin'), true, `${id} must have upright reverse-folded dorsal fin`);
  }

  for (const id of ['f117_nighthawk', 'f22_raptor']) {
    const steps = evaluateAll(specFromPreset(getPreset(id)), 7.0, 7.0).ir.origamiReport.steps;
    const cutStep = steps.find((s) => s.fold === 'cut');
    assert.ok(cutStep && cutStep.afterState.faces.some((f) => f.group === 'vtail_tab'), `${id} scissor cut must leave real vtail_tab faces`);
    const vtailStep = steps.find((s) => s.kind === 'winglets');
    assert.ok(vtailStep, `${id} must have inboard V-tail fold step`);
    const beforeTabCount = vtailStep.beforeState.faces.filter((f) => f.group === 'vtail_tab').length;
    const afterFinCount = vtailStep.afterState.faces.filter((f) => f.subKind === 'inboard_vtail').length;
    assert.ok(beforeTabCount > 0 && afterFinCount === beforeTabCount, `${id} must fold existing vtail_tab faces (${beforeTabCount}) with zero phantom faces (${afterFinCount})`);
    assert.equal(vtailStep.afterState.faces.length, vtailStep.beforeState.faces.length, `${id} inboard V-tail step must preserve face count`);
  }

  const ridgeChecked = new Set(['b2_spirit', 'f117_nighthawk', 'space_shuttle']);

  for (const sheet of Object.values(SHEETS)) {
    for (const preset of origamiPresets) {
      const spec = specFromPreset(preset);
      spec.paper.sheet = sheet.id;
      const evaluated = evaluateAll(spec, 7.0, 7.0);
      const { ir } = evaluated;
      const rep = ir.origamiReport;
      const physSpanMm = ir.geom.halfSpan * 2000;
      const physLenMm = ir.geom.length * 1000;
      const dSpan = Math.abs(rep.final_dims_mm.spanMm - physSpanMm);
      const dLen = Math.abs(rep.final_dims_mm.lengthMm - physLenMm);
      assert.ok(dSpan <= 6, `${preset.id} (${sheet.id}) span mismatch ${dSpan.toFixed(1)} mm (sim=${rep.final_dims_mm.spanMm.toFixed(1)}, phys=${physSpanMm.toFixed(1)})`);
      assert.ok(dLen <= 3, `${preset.id} (${sheet.id}) length mismatch ${dLen.toFixed(1)} mm (sim=${rep.final_dims_mm.lengthMm.toFixed(1)}, phys=${physLenMm.toFixed(1)})`);
      const finalStep = rep.steps.at(-1);
      if (ridgeChecked.has(preset.id)) {
        const fp = finalStep.afterState.frontProfile;
        assert.ok(fp && fp.dorsalRidge && fp.dorsalRidge.heightMm >= 5, `${preset.id} (${sheet.id}) must produce >=5 mm dorsalRidge`);
      }
      // Ensure no pleat or payload_box face pokes ahead of the folded wing leading edge at its x coordinate
      const wingFaces = finalStep.afterState.faces.filter((f) => f.group === 'wing' || f.group === 'body');
      for (const pf of finalStep.afterState.faces.filter((f) => f.subKind === 'payload_box' || f.subKind === 'z_pleat')) {
        for (const [px, py] of pf.pts) {
          if (px < 0) continue;
          let wingMinY = Infinity;
          for (const wf of wingFaces) {
            for (let i = 0; i < wf.pts.length; i++) {
              const a = wf.pts[i];
              const b = wf.pts[(i + 1) % wf.pts.length];
              if ((a[0] <= px && b[0] >= px) || (b[0] <= px && a[0] >= px)) {
                const dx = b[0] - a[0];
                const t = Math.abs(dx) > 1e-5 ? (px - a[0]) / dx : 0;
                const wy = a[1] + t * (b[1] - a[1]);
                if (wy < wingMinY) wingMinY = wy;
              }
            }
          }
          if (Number.isFinite(wingMinY)) {
            assert.ok(py >= wingMinY - 1.0, `${preset.id} (${sheet.id}) ${pf.subKind} pt (${px.toFixed(1)}, ${py.toFixed(1)}) pokes ${(wingMinY - py).toFixed(1)} mm ahead of wing LE (${wingMinY.toFixed(1)})`);
          }
        }
      }
      // Ensure F-117 origami leading edge stays monotonic near x = 0 (zero nose V-notch)
      if (preset.id === 'f117_nighthawk') {
        const leYs = [];
        for (let x = 0; x <= 16; x += 2) {
          let my = Infinity;
          for (const wf of finalStep.afterState.faces) {
            if (wf.group === 'keel' || wf.group === 'dorsal_fin') continue;
            for (let i = 0; i < wf.pts.length; i++) {
              const a = wf.pts[i];
              const b = wf.pts[(i + 1) % wf.pts.length];
              if ((a[0] <= x && b[0] >= x) || (b[0] <= x && a[0] >= x)) {
                const dx = b[0] - a[0];
                const t = Math.abs(dx) > 1e-5 ? (x - a[0]) / dx : 0;
                const wy = a[1] + t * (b[1] - a[1]);
                if (wy < my) my = wy;
              }
            }
          }
          leYs.push(my);
        }
        for (let i = 1; i < leYs.length; i++) {
          assert.ok(leYs[i] >= leYs[i - 1] - 0.5, `f117_nighthawk (${sheet.id}) origami nose LE dipped backward (V-notch): ${leYs.map((v) => v.toFixed(1)).join(', ')}`);
        }
      }
      for (const st of rep.steps) {
        assert.equal(st.instruction.includes('(0.0% curve)'), false, `${preset.id} (${sheet.id}) step ${st.step} should not tell user to curve 0.0%`);
      }
      const finalSvg = renderOrigamiStepDiagram(finalStep, 'after', { ...MOCK_PALETTE, muted: '#64748b', flowAccent: '#0284c7' });
      assert.equal(finalSvg.includes('FRONT PROFILE'), true, `${preset.id} (${sheet.id}) final SVG must render FRONT PROFILE`);
      assert.equal(finalSvg.includes('NaN'), false, `${preset.id} (${sheet.id}) final SVG contains NaN`);
    }
  }

  // Origami slider responsiveness across all 13 presets via compileAirframe (Letter)
  for (const preset of origamiPresets) {
    const mk = (ov) => ({ ...specFromPreset(preset), origami: { ...preset.origami, ...ov } });
    const base = compileAirframe(mk({}), 7.0, 7.0).origamiReport;
    const lockNext = preset.origami.nose_lock_layers === 4 ? 1 : Math.min(4, preset.origami.nose_lock_layers + 2);
    const lockRep = compileAirframe(mk({ nose_lock_layers: lockNext }), 7.0, 7.0).origamiReport;
    const sweepNext = preset.origami.sweep_deg < 0 ? -15 : Math.min(72, preset.origami.sweep_deg + 8);
    const swRep = compileAirframe(mk({ sweep_deg: sweepNext }), 7.0, 7.0).origamiReport;
    const wlNext = preset.origami.winglet_height_mm > 2 ? 0 : 14;
    const wlRep = compileAirframe(mk({ winglet_height_mm: wlNext }), 7.0, 7.0).origamiReport;

    const lockChg = Math.abs(lockRep.massProps.cgFracX - base.massProps.cgFracX) > 0.003
      || lockRep.steps.length !== base.steps.length
      || Math.abs(lockRep.final_dims_mm.lengthMm - base.final_dims_mm.lengthMm) > 1;
    const swChg = JSON.stringify(swRep.creases) !== JSON.stringify(base.creases)
      || Math.abs(swRep.final_dims_mm.spanMm - base.final_dims_mm.spanMm) > 0.5
      || Math.abs(swRep.massProps.cgFracX - base.massProps.cgFracX) > 0.002;
    const wlChg = wlRep.steps.length !== base.steps.length
      || Math.abs(wlRep.final_dims_mm.spanMm - base.final_dims_mm.spanMm) > 0.5;
    assert.equal(lockChg, true, `${preset.id}: nose_lock_layers must update folded geometry/CG/steps`);
    assert.equal(swChg, true, `${preset.id}: sweep_deg must update creases/span/CG`);
    assert.equal(wlChg, true, `${preset.id}: winglet_height_mm must update steps/span`);
  }

  const srFaces = evaluateAll(specFromPreset(getPreset('sr71_blackbird')), 7.0, 7.0).ir.origamiReport.steps.at(-1).afterState.faces;
  assert.equal(srFaces.some((f) => f.subKind === 'z_pleat'), true, 'SR-71 must have mid-wing Z-pleat nacelles/rudders');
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
  const skyKingCruise = evaluateAll(specFromPreset(getPreset('sky_king')), 7.0, 7.0);
  assert.equal(skyKingCruise.ir.tunnel.failureMode, 'bending');

  const skyKing = evaluateAll(specFromPreset(getPreset('sky_king')), 16.0, 7.0);
  assert.equal(skyKing.ir.tunnel.failureMode, 'buckled');

  const balsa = evaluateAll(specFromPreset(getPreset('balsa_glider')), 18.0, 14.0);
  assert.equal(balsa.ir.tunnel.failureMode, 'cracked');
});

test('3D airframes are watertight across all 14 presets with zero slits, zero floating quads, and anchored centerline fins', () => {
  const ptTriDist = (p, a, b, c) => {
    const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
    const d1 = dot(ab, ap), d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
    const bp = sub(p, b);
    const d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      return Math.hypot(p[0] - (a[0] + v * ab[0]), p[1] - (a[1] + v * ab[1]), p[2] - (a[2] + v * ab[2]));
    }
    const cp = sub(p, c);
    const d5 = dot(ab, cp), d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return Math.hypot(...cp);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      return Math.hypot(p[0] - (a[0] + w * ac[0]), p[1] - (a[1] + w * ac[1]), p[2] - (a[2] + w * ac[2]));
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      const bc = sub(c, b);
      return Math.hypot(p[0] - (b[0] + w * bc[0]), p[1] - (b[1] + w * bc[1]), p[2] - (b[2] + w * bc[2]));
    }
    const denom = 1 / (va + vb + vc);
    const v = vb * denom, w = vc * denom;
    return Math.hypot(p[0] - (a[0] + ab[0] * v + ac[0] * w), p[1] - (a[1] + ab[1] * v + ac[1] * w), p[2] - (a[2] + ab[2] * v + ac[2] * w));
  };
  const ptQuadDist = (p, q) => Math.min(ptTriDist(p, q.le_in, q.te_in, q.te_out), ptTriDist(p, q.le_in, q.te_out, q.le_out));

  for (const addDihed of [0, 5]) {
    for (const preset of PRESETS) {
      const spec = specFromPreset(preset);
      if (spec.mode === 'origami') spec.origami.dihedral_deg += addDihed;
      else spec.sandbox.dihedral_deg += addDihed;
      const ir = compileAirframe(spec, 7.0, 7.0);

      const minY = Math.min(...ir.quads.filter((q) => q.role === 'wing' && q.side === 1).map((q) => Math.min(Math.abs(q.le_in[1]), Math.abs(q.te_in[1]))));
      assert.ok(minY <= 0.0005, `${preset.id} (+${addDihed}°): centerline slit ${(minY * 1000).toFixed(2)} mm`);

      // Single forward nose peak across y in [-12 mm, +12 mm] (zero tridents, forks, or detached roots)
      if (addDihed === 0) {
        const mesh = buildVolumetricAircraftBuffers(ir, 0);
        const [cgx, , cgz] = ir.mass.cg;
        const verts = [];
        for (let i = 0; i < mesh.tris.length; i += 10) {
          verts.push([cgx - mesh.tris[i], mesh.tris[i + 2], mesh.tris[i + 1] + cgz]);
        }
        const bins = [];
        for (let yMm = -12; yMm <= 12; yMm += 1) {
          const y0 = yMm / 1000;
          let bx = Infinity;
          for (let i = 0; i < verts.length; i += 3) {
            const tri = [verts[i], verts[i + 1], verts[i + 2]];
            const ys = [tri[0][1], tri[1][1], tri[2][1]];
            if (Math.min(...ys) > y0 || Math.max(...ys) < y0) continue;
            for (let e = 0; e < 3; e++) {
              const a = tri[e];
              const b = tri[(e + 1) % 3];
              if ((a[1] <= y0 && b[1] >= y0) || (b[1] <= y0 && a[1] >= y0)) {
                const dy = b[1] - a[1];
                const t = Math.abs(dy) > 1e-7 ? (y0 - a[1]) / dy : 0.5;
                const x = a[0] + t * (b[0] - a[0]);
                if (x < bx) bx = x;
              }
            }
          }
          bins.push([yMm, Number.isFinite(bx) ? bx * 1000 : null]);
        }
        const peaks = [];
        for (let i = 1; i < bins.length - 1; i++) {
          const a = bins[i - 1][1];
          const b = bins[i][1];
          const c = bins[i + 1][1];
          if (b !== null && (a === null || b < a - 0.3) && (c === null || b < c - 0.3)) {
            peaks.push(`y=${bins[i][0]}mm:x=${b.toFixed(1)}mm`);
          }
        }
        assert.equal(peaks.length, 1, `${preset.id}: expected 1 forward nose peak across y=[-12,12] mm, got ${peaks.length} [${peaks.join(', ')}]`);

        // Unimodal dorsal centerline crest (at most 1 local maximum along x)
        const crestSegs = ir.quads
          .filter((q) => q.role === 'nose_fold' && q.side === 1 && Math.abs(q.le_in[1]) < 1e-4 && Math.abs(q.te_in[1]) < 1e-4)
          .sort((a, b) => a.le_in[0] - b.le_in[0]);
        if (crestSegs.length > 0) {
          const pts = [[crestSegs[0].le_in[0], crestSegs[0].le_in[2]]];
          for (const q of crestSegs) pts.push([q.te_in[0], q.te_in[2]]);
          let maxCount = 0;
          for (let i = 1; i < pts.length - 1; i++) {
            if (pts[i][1] > pts[i - 1][1] + 0.0005 && pts[i][1] > pts[i + 1][1] + 0.0005) maxCount++;
          }
          assert.ok(maxCount <= 1, `${preset.id}: dorsal centerline crest has ${maxCount} local maxima`);
        }
      }

      for (const q of ir.quads) {
        if (q.role === 'nose_fold') {
          for (const [name, pt] of [['le_out', q.le_out], ['te_out', q.te_out]]) {
            const d = Math.min(...ir.quads.filter((w) => w !== q && (w.role === 'wing' || w.role === 'nose_fold' || w.role === 'keel')).map((w) => ptQuadDist(pt, w)));
            assert.ok(d < 0.001, `${preset.id} (+${addDihed}°): nose_fold.${name} gap ${(d * 1000).toFixed(2)} mm`);
          }
        }
        if (q.role === 'winglet') {
          for (const [name, pt] of [['le_in', q.le_in], ['te_in', q.te_in]]) {
            const d = Math.min(...ir.quads.filter((w) => w !== q && w.role !== 'winglet').map((w) => ptQuadDist(pt, w)));
            assert.ok(d < 0.001, `${preset.id} (+${addDihed}°): winglet.${name} gap ${(d * 1000).toFixed(2)} mm`);
          }
        }
      }

      // Centerline vertical fins (sf = 0) must stay rigidly anchored when wings flex
      if (addDihed === 0 && ir.quads.some((q) => q.role === 'winglet' && Math.abs(q.le_in[1]) < 1e-4)) {
        const m0 = buildVolumetricAircraftBuffers(ir, 0).tris;
        const mF = buildVolumetricAircraftBuffers(ir, 0.03).tris;
        let checked = 0;
        for (let i = 0; i < m0.length; i += 10) {
          if (Math.abs(m0[i + 2]) < 0.0005 && m0[i + 1] > 0.025) {
            assert.ok(Math.abs(mF[i + 1] - m0[i + 1]) < 1e-5, `${preset.id}: centerline fin vertex flexed under wing load`);
            checked++;
          }
        }
        assert.ok(checked > 0, `${preset.id}: expected centerline fin vertices to check flex anchoring`);
      }
    }
  }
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

test('Airfoil panel solves exact Hess-Smith 2D potential flow (V·n = 0, Kutta, smooth RK4, zero penetration)', () => {
  for (const preset of PRESETS) {
    const baseSpec = specFromPreset(preset);
    for (const alphaDeg of [-6, 7, 18]) {
      const { ir } = evaluateAll(baseSpec, 7.0, alphaDeg);
      const g2 = computeAirfoilSliceGeometry(900, 175, baseSpec, ir, {
        wtAlphaDeg: alphaDeg,
        slicePct: 38,
      });

      // 1. Exact impermeability V·n = 0 at every panel midpoint
      const maxVn = Math.max(...g2.flow.vn.map(Math.abs));
      assert.ok(maxVn < 1e-10, `${preset.id} α=${alphaDeg}: V·n residual too large (${maxVn})`);

      // 2. Exact Kutta condition at trailing edge (V_t,lower_TE + V_t,upper_TE = 0)
      const kuttaErr = Math.abs(g2.flow.vt[0] + g2.flow.vt[g2.flow.vt.length - 1]);
      assert.ok(kuttaErr < 1e-10, `${preset.id} α=${alphaDeg}: Kutta residual too large (${kuttaErr})`);

      // 3. Every adaptive RK4 streamline stays strictly outside the airfoil with smooth curvature (zero kinks)
      assert.equal(g2.streamlines.length, 8);
      for (const sl of g2.streamlines) {
        assert.ok(sl.aeroPts.length >= 25, `${preset.id}: streamline truncated early`);
        for (let i = 0; i < sl.aeroPts.length; i++) {
          const [ax, ay] = sl.aeroPts[i];
          assert.equal(
            g2.flow.isInsideAirfoil(ax, ay),
            false,
            `${preset.id} α=${alphaDeg}: RK4 streamline penetrated airfoil at (${ax.toFixed(3)}, ${ay.toFixed(3)})`,
          );
          if (i > 0 && i < sl.aeroPts.length - 1) {
            const a1 = Math.atan2(sl.aeroPts[i][1] - sl.aeroPts[i - 1][1], sl.aeroPts[i][0] - sl.aeroPts[i - 1][0]);
            const a2 = Math.atan2(sl.aeroPts[i + 1][1] - sl.aeroPts[i][1], sl.aeroPts[i + 1][0] - sl.aeroPts[i][0]);
            let d = Math.abs(a2 - a1) * (180 / Math.PI);
            if (d > 180) d = 360 - d;
            assert.ok(d < 16, `${preset.id} α=${alphaDeg}: sharp streamline kink of ${d.toFixed(1)}°`);
          }
        }
      }
    }
  }

  // 4. Positive alpha on a flat symmetric airfoil must pitch nose UP and match thin-airfoil 2D lift (~2π sin α)
  const flatSpec = specFromPreset(getPreset('classic_dart'));
  flatSpec.origami.camber_pct = 0;
  flatSpec.origami.elevator_deg = 0;
  const { ir } = evaluateAll(flatSpec, 7.0, 10.0);
  const g2 = computeAirfoilSliceGeometry(900, 175, flatSpec, ir, { wtAlphaDeg: 10.0, slicePct: 40 });
  assert.ok(g2.upperPts[0][1] < g2.upperPts[g2.segs][1], 'Positive alpha must pitch nose UP (lower canvas y than tail)');
  const thinTheory = 2 * Math.PI * Math.sin((10 * Math.PI) / 180);
  assert.ok(
    g2.flow.cl2d > thinTheory * 0.90 && g2.flow.cl2d < thinTheory * 1.25,
    `Expected Cl_2D near thin-airfoil theory (${thinTheory.toFixed(2)}), got ${g2.flow.cl2d.toFixed(2)}`,
  );
});

test('3D VLM matches textbook flat rectangular wing lift slope, neutral point, damping, and dihedral roll stability', () => {
  const makeRectWing = (ar, dihedralDeg = 0) => {
    const c = 0.10;
    const b = ar * c;
    const halfB = 0.5 * b;
    const zTip = halfB * Math.tan(dihedralDeg * DEG);
    return {
      quads: [
        { role: 'wing', camber: 0, elevRad: 0, le_in: [0, 0, 0], le_out: [0, halfB, zTip], te_in: [c, 0, 0], te_out: [c, halfB, zTip], span0: 0, span1: 1 },
        { role: 'wing', camber: 0, elevRad: 0, le_in: [0, 0, 0], le_out: [0, -halfB, zTip], te_in: [c, 0, 0], te_out: [c, -halfB, zTip], span0: 0, span1: 1 },
      ],
      mass: { cg: [0.25 * c, 0, 0], refArea: b * c, wingSpan: b, mac: c, ar },
    };
  };

  // AR=6 thin flat rectangular wing: textbook VLM CLa ~ 4.35-4.55, x_NP ~ 0.24c, Clp ~ -0.45
  const r6 = solveVlm3D(makeRectWing(6, 0));
  assert.ok(r6.clAlpha > 4.1 && r6.clAlpha < 4.7, `AR=6 CLa out of range: ${r6.clAlpha}`);
  assert.ok(r6.npX / 0.10 > 0.21 && r6.npX / 0.10 < 0.27, `AR=6 x_NP/c out of range: ${r6.npX / 0.10}`);
  assert.ok(r6.clP < -0.38 && r6.clP > -0.60, `AR=6 Clp out of range: ${r6.clP}`);
  assert.ok(r6.cmQ < -0.4, `AR=6 Cmq must be damping (< -0.4): ${r6.cmQ}`);

  // AR=2 low-aspect-ratio flat wing: textbook CLa ~ 2.45-2.80, AC shifts slightly forward (~0.21-0.23c)
  const r2 = solveVlm3D(makeRectWing(2, 0));
  assert.ok(r2.clAlpha > 2.3 && r2.clAlpha < 2.9, `AR=2 CLa out of range: ${r2.clAlpha}`);
  assert.ok(r2.npX < r6.npX, 'Low-AR wing neutral point should sit slightly forward of high-AR wing');

  // Positive 10 deg dihedral produces restoring roll stability (Cl_beta < 0)
  const r6Dihed = solveVlm3D(makeRectWing(6, 10));
  assert.ok(r6Dihed.clBeta < -0.05, `Positive dihedral must yield negative Cl_beta, got ${r6Dihed.clBeta}`);
});

test('2D Integral Boundary Layer solver matches low-Re flat-plate scaling and detects LSB', () => {
  const plate = (alphaDeg, reynolds) =>
    solveViscousSection({
      alphaRad: alphaDeg * DEG,
      camber: 0,
      elevRad: 0,
      isSandbox: false,
      layersAt: 1.5,
      stepU: 0.35,
      reynolds,
    });

  const cd20k = plate(0, 20000).cd0Section;
  const cd50k = plate(0, 50000).cd0Section;
  const cd100k = plate(0, 100000).cd0Section;
  const cd200k = plate(0, 200000).cd0Section;

  // Monotonic laminar-to-transitional Reynolds number scaling
  assert.ok(cd20k > cd50k && cd50k > cd100k && cd100k > cd200k, `Cd0 should decrease with Re: ${cd20k}, ${cd50k}, ${cd100k}, ${cd200k}`);
  // Realistic Pelletier-Mueller / Blasius flat-plate range at Re = 50k
  assert.ok(cd50k > 0.011 && cd50k < 0.025, `Cd0 at Re=50k out of physical range: ${cd50k}`);

  // Strict monotonic viscous drag growth across attached and stalled angles at Re = 50k
  const alphas = [0, 3, 6, 8, 10, 14, 18, 22];
  let prevCd = 0;
  for (const aDeg of alphas) {
    const res = plate(aDeg, 50000);
    assert.ok(
      res.cdProfileAtAlpha > prevCd,
      `Viscous profile drag should grow strictly with alpha: a=${aDeg}° cd=${res.cdProfileAtAlpha} <= prev=${prevCd}`,
    );
    prevCd = res.cdProfileAtAlpha;
  }

  const a6 = plate(6, 50000);
  const a14 = plate(14, 50000);
  const a18 = plate(18, 50000);
  assert.equal(a6.hasLSB, true, 'Thin plate at Re=50k, alpha=6 deg should detect an LSB');
  assert.equal(a6.bubbleBurst, false, 'Thin plate at Re=50k, alpha=6 deg should not burst');
  assert.equal(a14.bubbleBurst, true, 'Thin plate at Re=50k, alpha=14 deg should remain burst');
  assert.equal(a18.bubbleBurst, true, 'Thin plate at Re=50k, alpha=18 deg should remain burst');
  assert.ok(a14.xSepUpper < 0.1 && a18.xSepUpper < 0.1, `Expected LE burst separation xSep < 0.1, got ${a14.xSepUpper}, ${a18.xSepUpper}`);
});

test('Tier-1 background pipeline runs across all 14 presets, is Worker-cloneable, and reports honest view-aware bounds', () => {
  const fbwIds = new Set(['f117_nighthawk', 'b2_spirit', 'x29_forward']);

  for (const sheet of Object.values(SHEETS)) {
    for (const preset of PRESETS) {
      const spec = specFromPreset(preset);
      spec.paper.sheet = sheet.id;
      const fast = evaluateAll(spec, 7.0, 7.0);
      const res = evaluateTier1(spec, 7.0, 7.0);

      // Must survive Structured Clone (Web Worker postMessage contract)
      const cloned = structuredClone(res);
      assert.equal(cloned.fidelity, 'tier1', `${preset.id} (${sheet.id}): expected tier1 fidelity`);
      assert.ok(cloned.ir.derivs.vlmPanels >= 40, `${preset.id} (${sheet.id}): expected full 3D VLM lattice`);
      assert.ok(Number.isFinite(cloned.overall), `${preset.id} (${sheet.id}): overall must be finite`);
      assert.ok(cloned.boundsByView.studio && cloned.boundsByView.matrix, `${preset.id} (${sheet.id}): expected studio & matrix bounds`);

      // Realistic static margins and swept-wing dihedral/sweep roll stability
      assert.ok(cloned.ir.derivs.staticMarginPct <= 40, `${preset.id} (${sheet.id}): static margin too high (${cloned.ir.derivs.staticMarginPct.toFixed(1)}%)`);
      if (Math.abs(cloned.ir.geom.sweepDeg) > 15) {
        assert.ok(cloned.ir.derivs.clBeta < -0.005, `${preset.id} (${sheet.id}): expected negative Cl_beta, got ${cloned.ir.derivs.clBeta.toFixed(4)}`);
      }

      // Tier-1 must tighten Wind Tunnel bounds relative to Fast Preview at operating trim across every preset
      assert.ok(
        cloned.boundsByView.studio.rangeE < fast.boundsByView.studio.rangeE,
        `${preset.id} (${sheet.id}): Tier-1 WT bounds (${cloned.boundsByView.studio.rangeE}%) should tighten vs Fast Preview (${fast.boundsByView.studio.rangeE}%)`,
      );

      // Authentic FBW instability preserved under 3D VLM on both Letter and A4
      assert.equal(
        cloned.eigen.fbwUnstable,
        fbwIds.has(preset.id),
        `${preset.id} (${sheet.id}): unexpected FBW state (SM=${cloned.ir.derivs.staticMarginPct.toFixed(1)}%, cmA=${cloned.ir.derivs.cmAlpha.toFixed(3)}, CnB=${cloned.ir.derivs.cnBeta.toFixed(3)})`,
      );
    }

    // Canard_wing NP moves smoothly and monotonically forward with canard_ratio (zero coplanar VLM spikes)
    const canardNps = [0.16, 0.20, 0.24, 0.28].map((cr) => {
      const cs = specFromPreset(getPreset('canard_wing'));
      cs.paper.sheet = sheet.id;
      cs.origami.canard_ratio = cr;
      const r = evaluateTier1(cs, 7.0, 7.0);
      return r.ir.derivs.npX / r.ir.mass.length;
    });
    for (let i = 1; i < canardNps.length; i++) {
      assert.ok(
        canardNps[i] < canardNps[i - 1],
        `canard_wing (${sheet.id}): expected monotonic forward NP shift, got ${canardNps.map((v) => (v * 100).toFixed(2)).join(' -> ')}`,
      );
    }

    // B-2 folded mass accounts for trimmed offcuts (< 85% uncut sheet) and stays intact at cruise
    const b2BaseSpec = specFromPreset(getPreset('b2_spirit'));
    b2BaseSpec.paper.sheet = sheet.id;
    const b2Base = evaluateTier1(b2BaseSpec, 7.0, 7.0);
    const uncutKg = (sheet.widthMm / 1000) * (sheet.lengthMm / 1000) * (b2Base.ir.mat.gsm / 1000);
    assert.ok(b2Base.ir.mass.massKg < 0.85 * uncutKg, `b2_spirit (${sheet.id}) mass ${(b2Base.ir.mass.massKg * 1000).toFixed(1)} g should be < 85% of uncut ${(uncutKg * 1000).toFixed(1)} g`);
    assert.equal(b2Base.ir.tunnel.failureMode, 'intact', `b2_spirit (${sheet.id}) should be intact at (7 m/s, 7°)`);
    assert.ok(b2Base.boundsByView.studio.rangeE <= 9, `b2_spirit (${sheet.id}) WT bounds should be <= 9%, got ${b2Base.boundsByView.studio.rangeE}%`);

    // All three FBW stabilize_* fixes make the aircraft stable, foldable, and <= 9% WT bounds on Letter and A4
    for (const [id, fixId] of [['b2_spirit', 'stabilize_b2'], ['f117_nighthawk', 'stabilize_f117'], ['x29_forward', 'stabilize_x29']]) {
      const fSpec = specFromPreset(getPreset(id));
      fSpec.paper.sheet = sheet.id;
      applyCoachFix(fSpec, fixId);
      const fixed = evaluateTier1(fSpec, 7.0, 7.0);
      assert.equal(fixed.eigen.pitchS, true, `${id} (${sheet.id}) + ${fixId} should be pitch-stable`);
      assert.equal(fixed.eigen.yawS, true, `${id} (${sheet.id}) + ${fixId} should be yaw-stable`);
      assert.equal(fixed.eigen.fbwUnstable, false, `${id} (${sheet.id}) + ${fixId} should no longer be FBW unstable`);
      assert.equal(fixed.ir.origamiReport.is_foldable, true, `${id} (${sheet.id}) + ${fixId} must remain foldable`);
      assert.ok(fixed.boundsByView.studio.rangeE <= 9, `${id} (${sheet.id}) + ${fixId} WT bounds should be <= 9%, got ${fixed.boundsByView.studio.rangeE}%`);
      if (id === 'b2_spirit') {
        assert.equal(fSpec.origami.sweep_deg, 33, 'stabilize_b2 must preserve exact 33° B-2 sweep');
      }
    }
  }

  // Tier-1 deep stall (24 deg) must still widen bounds honestly relative to attached flow
  const nakSpec = specFromPreset(getPreset('nakamura_lock'));
  const tier1Attached = evaluateTier1(nakSpec, 7.0, 7.0);
  const tier1Stall = evaluateTier1(nakSpec, 7.0, 24.0);
  assert.ok(
    tier1Stall.boundsByView.studio.rangeE > tier1Attached.boundsByView.studio.rangeE + 10,
    `Deep stall (24 deg) must widen bounds honestly (${tier1Stall.boundsByView.studio.rangeE}% vs ${tier1Attached.boundsByView.studio.rangeE}%)`,
  );
  assert.equal(tier1Stall.boundsByView.studio.tier, 'low');

  // Flight Coach serializable fix repairs cracked balsa design cleanly
  const crackedSpec = specFromPreset(getPreset('balsa_glider'));
  const crackedRes = evaluateTier1(crackedSpec, 18.0, 14.0);
  const crackFix = crackedRes.coach.find((c) => c.fix && c.fix.id === 'switch_heavy120');
  assert.ok(crackFix, 'Expected brittle fracture coach fix');
  applyCoachFix(crackedSpec, crackFix.fix.id);
  assert.equal(crackedSpec.paper.material, 'heavy120');
});

test('Airfoil panel tracks exact B-2 sawtooth chord and trailing-edge zig-zag in longitudinal coordinates', () => {
  const b2Spec = specFromPreset(getPreset('b2_spirit'));
  const { ir } = evaluateAll(b2Spec, 7.0, 7.0);
  const g05 = computeAirfoilSliceGeometry(740, 168, b2Spec, ir, { wtAlphaDeg: 7.0, slicePct: 5 });
  const g18 = computeAirfoilSliceGeometry(740, 168, b2Spec, ir, { wtAlphaDeg: 7.0, slicePct: 18 });
  const g36 = computeAirfoilSliceGeometry(740, 168, b2Spec, ir, { wtAlphaDeg: 7.0, slicePct: 36 });
  const g54 = computeAirfoilSliceGeometry(740, 168, b2Spec, ir, { wtAlphaDeg: 7.0, slicePct: 54 });
  const g90 = computeAirfoilSliceGeometry(740, 168, b2Spec, ir, { wtAlphaDeg: 7.0, slicePct: 90 });

  // Parallel ±33° B-2 stealth planform: chord steps down at notches (84 -> 59 -> 28 mm) while TE visibly zig-zags aft/forward
  assert.ok(g05.chordMm > g36.chordMm + 15 && g36.chordMm > g54.chordMm + 15, 'B-2 chord should step down across sawtooth notches');
  assert.ok(g05.tePx > g18.tePx + 20, 'TE should retract left into first W-notch (5% -> 18%)');
  assert.ok(g36.tePx > g18.tePx + 20, 'TE should extend right onto mid-wing W-peak (18% -> 36%)');
  assert.ok(g36.tePx > g54.tePx + 20, 'TE should retract left into second W-notch (36% -> 54%)');
  assert.ok(g90.tePx > g54.tePx + 30, 'TE should sweep right along outer wing (54% -> 90%)');
});

test('Airfoil view matches exact 3D wing, dorsal body facets/nacelles, tandem tails, and 1:1 centerline silhouette', () => {
  const maxThickRatio = (g) => {
    let maxT = 0;
    for (let i = 0; i < g.flow.upper.length; i++) {
      const d = Math.hypot(g.flow.upper[i][0] - g.flow.lower[i][0], g.flow.upper[i][1] - g.flow.lower[i][1]);
      if (d > maxT) maxT = d;
    }
    return maxT;
  };

  // 1. Outboard wings (62% span, outside centerbody fairings/nacelles): slim folded paper (< 3.8%) vs ~9% carved NACA balsa
  for (const preset of PRESETS) {
    const spec = specFromPreset(preset);
    const { ir } = evaluateAll(spec, 7.0, 7.0);
    const gOut = computeAirfoilSliceGeometry(900, 175, spec, ir, { wtAlphaDeg: 7.0, slicePct: 62 });
    const gIn = computeAirfoilSliceGeometry(900, 175, spec, ir, { wtAlphaDeg: 7.0, slicePct: 8 });
    const tcOut = maxThickRatio(gOut);

    if (preset.mode === 'sandbox') {
      assert.ok(tcOut > 0.075 && tcOut < 0.115, `${preset.id} sandbox t/c=${(tcOut * 100).toFixed(2)}% should be ~9%`);
      assert.equal(gIn.centerlinePolys.some((p) => p.kind === 'ventral_keel'), false, 'Balsa glider should use fuselage_boom rather than origami ventral_keel');
      assert.equal(Math.abs(gIn.effElevDeg) < 1e-6, true, 'Tailed balsa glider main wing should report 0 deg TE reflex');
      assert.equal(gIn.secondaryPolys.some((s) => s.label === 'T-Tail'), true, 'Balsa glider at 8% span must slice elevated T-Tail');
      assert.equal(gIn.centerlinePolys.some((p) => p.kind === 'fuselage_boom'), true, 'Balsa glider must project full fuselage boom');
      assert.equal(gIn.centerlinePolys.some((p) => p.kind === 'vertical_fin'), true, 'Balsa glider must project dorsal vertical fin');
    } else {
      assert.ok(tcOut > 0.011 && tcOut < 0.038, `${preset.id} outboard origami wing t/c=${(tcOut * 100).toFixed(2)}% should stay slim`);
      for (const poly of gIn.centerlinePolys) {
        const minY = Math.min(...poly.pts.map((pt) => pt[1]));
        const maxY = Math.max(...poly.pts.map((pt) => pt[1]));
        assert.ok(minY >= 6 && maxY < 164, `${preset.id} ${poly.kind} y=[${minY.toFixed(1)}, ${maxY.toFixed(1)}] must fit cleanly in frame`);
      }
    }
  }

  // 2. 3D dorsal body shapes slice accurately into 2D: F-117 stealth pyramid, Shuttle payload bay, SR-71 J58 nacelle, X-29 tandem surfaces
  const f117Spec = specFromPreset(getPreset('f117_nighthawk'));
  const { ir: f117Ir } = evaluateAll(f117Spec, 7.0, 7.0);
  const gF117In = computeAirfoilSliceGeometry(900, 175, f117Spec, f117Ir, { wtAlphaDeg: 7.0, slicePct: 8 });
  const gF117Out = computeAirfoilSliceGeometry(900, 175, f117Spec, f117Ir, { wtAlphaDeg: 7.0, slicePct: 62 });
  assert.ok(maxThickRatio(gF117In) > 0.055 && maxThickRatio(gF117Out) < 0.025, 'F-117 must slice tall dorsal stealth pyramid at 8% and thin wing at 62%');

  const shSpec = specFromPreset(getPreset('space_shuttle'));
  const { ir: shIr } = evaluateAll(shSpec, 7.0, 7.0);
  const gShIn = computeAirfoilSliceGeometry(900, 175, shSpec, shIr, { wtAlphaDeg: 7.0, slicePct: 8 });
  assert.ok(gShIn.xLeMm < 15 && maxThickRatio(gShIn) > 0.040, 'Space Shuttle at 8% must include blunt forward nose and dorsal payload bay');

  const srSpec = specFromPreset(getPreset('sr71_blackbird'));
  const { ir: srIr } = evaluateAll(srSpec, 7.0, 9.0);
  const gSr30 = computeAirfoilSliceGeometry(900, 175, srSpec, srIr, { wtAlphaDeg: 9.0, slicePct: 30 });
  const gSr47 = computeAirfoilSliceGeometry(900, 175, srSpec, srIr, { wtAlphaDeg: 9.0, slicePct: 47 });
  assert.ok(maxThickRatio(gSr47) > maxThickRatio(gSr30) + 0.020, 'SR-71 at 47% span must slice through the raised J58 engine nacelle');

  const x29Spec = specFromPreset(getPreset('x29_forward'));
  const { ir: x29Ir } = evaluateAll(x29Spec, 7.0, 7.0);
  const gX29 = computeAirfoilSliceGeometry(900, 175, x29Spec, x29Ir, { wtAlphaDeg: 7.0, slicePct: 22 });
  assert.equal(gX29.secondaryPolys.some((s) => s.role === 'canard'), true, 'X-29 at 22% span must slice forward canard');
  assert.equal(gX29.secondaryPolys.some((s) => s.role === 'tail'), true, 'X-29 at 22% span must slice aft strake');

  // 3. Exact rigid-body pitch alignment: ventral keel top follows pitched Z=0 axis and aft edge is strictly perpendicular
  const srKeel = gSr30.centerlinePolys.find((p) => p.kind === 'ventral_keel');
  assert.ok(srKeel && srKeel.pts.length === 4, 'SR-71 should project untruncated 4-corner centerline keel');
  const pRef0 = gSr30.bodyToCanvas(0, 0);
  const pRef1 = gSr30.bodyToCanvas(0.20, 0);
  const dxAxis = pRef1[0] - pRef0[0];
  const dyAxis = pRef1[1] - pRef0[1];
  const dxK = srKeel.pts[1][0] - srKeel.pts[0][0];
  const dyK = srKeel.pts[1][1] - srKeel.pts[0][1];
  const dxAft = srKeel.pts[2][0] - srKeel.pts[1][0];
  const dyAft = srKeel.pts[2][1] - srKeel.pts[1][1];
  const topAngDiffDeg = Math.abs(Math.atan2(dyK, dxK) - Math.atan2(dyAxis, dxAxis)) * (180 / Math.PI);
  const aftDot = Math.abs((dxAft * dxAxis + dyAft * dyAxis) / (Math.hypot(dxAft, dyAft) * Math.hypot(dxAxis, dyAxis)));
  assert.ok(topAngDiffDeg < 1e-6, `Keel top must align exactly with pitched body X-axis (got ${topAngDiffDeg}°)`);
  assert.ok(aftDot < 1e-6, `Keel aft edge must be perpendicular to pitched body X-axis (dot=${aftDot})`);
});

test('educational How Paper Studio Works guide renders heading, airfoil definition, SVG illustrations, further reading, and no em-dashes', () => {
  const html = renderSimulationGuide();
  assert.ok(html.includes('id="guide-title"'), 'Guide must include accessible dialog title');
  assert.ok(html.includes('called an <strong>airfoil</strong>'), 'Guide should explicitly define airfoil');
  assert.ok((html.match(/<svg\b/g) || []).length >= 4, 'Guide should include at least 4 inline SVG illustrations');
  assert.ok(html.includes('Further Reading'), 'Guide should include further reading citations');
  assert.ok(html.includes('method="dialog"'), 'Guide close control should use native form method="dialog"');
  assert.equal(html.includes('—'), false, 'Guide prose should not contain em-dashes');
});

test('repository copy, origami instructions, defaults, and force opacity stay clean', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const readme = fs.readFileSync('README.md', 'utf8');
  const srcFiles = fs.readdirSync('src').filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  const codeTexts = [
    ['index.html', html],
    ...srcFiles.map((fp) => [fp, fs.readFileSync(fp, 'utf8')]),
  ];

  // Zero em-dashes across index.html, README.md, and all src/*.js
  assert.equal(readme.includes('—'), false, 'README.md must not contain em-dashes');
  for (const [fp, content] of codeTexts) {
    assert.equal(content.includes('—'), false, `${fp} must not contain em-dashes`);
  }

  // Zero UI anti-patterns or stale leftovers across index.html and src/*.js
  const banned = ['border-l-4', '1-Click Fix', 'Origami blueprint remains foldable', '0 Cuts / Glue'];
  for (const [fp, content] of codeTexts) {
    for (const token of banned) {
      assert.equal(content.includes(token), false, `${fp} must not contain "${token}"`);
    }
  }

  // Zero unnecessary tool-absence phrases in origami instructions (Letter & A4)
  const toolPhraseRe = /\b(tape|glue|no cuts|no extra cuts|zero cuts)\b/i;
  for (const sheetId of Object.keys(SHEETS)) {
    const sheet = getSheet(sheetId);
    for (const preset of PRESETS) {
      if (preset.mode !== 'origami') continue;
      const spec = { ...specFromPreset(preset), paper: { sheet: sheetId, material: preset.mat } };
      const sim = simulateOrigamiBlueprint(spec, sheet);
      for (const st of sim.steps) {
        assert.equal(
          toolPhraseRe.test(st.instruction),
          false,
          `${preset.id} (${sheetId}) step ${st.step} contains tool-absence phrasing: ${st.instruction}`,
        );
      }
    }
  }

  // Sculpt and Forces default unchecked on load
  const sculptTag = html.match(/<input[^>]*id="chk-sculpt"[^>]*>/);
  const forcesTag = html.match(/<input[^>]*id="chk-forces"[^>]*>/);
  assert.ok(sculptTag && !/\bchecked\b/.test(sculptTag[0]), '#chk-sculpt must default to unchecked');
  assert.ok(forcesTag && !/\bchecked\b/.test(forcesTag[0]), '#chk-forces must default to unchecked');

  // 3D force arrow RGBA colors stay at <= 0.5 alpha
  const renderer = fs.readFileSync('src/renderer3d.js', 'utf8');
  for (const name of ['liftUpCol', 'liftDownCol', 'dragCol', 'wtCol']) {
    const m = renderer.match(new RegExp(`const ${name} = \\[[^\\]]+,\\s*([0-9.]+)\\]`));
    assert.ok(m, `Expected ${name} color definition in src/renderer3d.js`);
    assert.ok(Number(m[1]) <= 0.5, `${name} alpha ${m[1]} should be <= 0.5`);
  }

  // Cache-busting version must be uniform (zero stale 20261229-04 through -08)
  for (const [fp, content] of codeTexts) {
    assert.equal(content.includes('?v=20261229-04'), false, `${fp} has stale cache-bust query 20261229-04`);
    assert.equal(content.includes('?v=20261229-05'), false, `${fp} has stale cache-bust query 20261229-05`);
    assert.equal(content.includes('?v=20261229-06'), false, `${fp} has stale cache-bust query 20261229-06`);
    assert.equal(content.includes('?v=20261229-07'), false, `${fp} has stale cache-bust query 20261229-07`);
    assert.equal(content.includes('?v=20261229-08'), false, `${fp} has stale cache-bust query 20261229-08`);
  }
});

test('Wind Tunnel and Airfoil share one exact pitch (alpha) convention, bounds, streamlines, and force sign', () => {
  // 1. Verify HTML slider bounds match TUNNEL_BOUNDS SSOT
  const html = fs.readFileSync('index.html', 'utf8');
  const checkSliderAttrs = (id, b) => {
    const m = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
    assert.ok(m, `Missing #${id} in index.html`);
    const tag = m[0];
    assert.equal(Number(tag.match(/min="([^"]+)"/)?.[1]), b.min, `#${id} min must match TUNNEL_BOUNDS`);
    assert.equal(Number(tag.match(/max="([^"]+)"/)?.[1]), b.max, `#${id} max must match TUNNEL_BOUNDS`);
    assert.equal(Number(tag.match(/step="([^"]+)"/)?.[1]), b.step, `#${id} step must match TUNNEL_BOUNDS`);
    assert.equal(Number(tag.match(/value="([^"]+)"/)?.[1]), b.default, `#${id} value must match TUNNEL_BOUNDS`);
  };
  checkSliderAttrs('wt-speed', TUNNEL_BOUNDS.speedMs);
  checkSliderAttrs('wt-alpha', TUNNEL_BOUNDS.alphaDeg);
  checkSliderAttrs('wt-slice', TUNNEL_BOUNDS.slicePct);

  // 2. Verify m4PitchGL, pitchBodyToWindGL, pitchBodyXZToWindXZ, and FRD quaternion pose agree exactly
  const mulM4 = (m, p) => [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
  for (const deg of [-6, 0, 7, 20, 26]) {
    const rad = deg * DEG;
    const mPitch = m4PitchGL(rad);
    const mQuat = m4FromFrdPose([0, 0, 0], qFromEuler(0, rad, 0), 1);
    for (let i = 0; i < 16; i++) {
      assert.ok(Math.abs(mPitch[i] - mQuat[i]) < 1e-6, `m4PitchGL vs m4FromFrdPose mismatch at deg=${deg}, i=${i}`);
    }
    const samplePts = [[0.12, 0.02, 0.05], [-0.08, -0.01, -0.04]];
    for (const p of samplePts) {
      const viaMat = mulM4(mPitch, p);
      const viaVec = pitchBodyToWindGL(p, rad);
      const via2d = pitchBodyXZToWindXZ(-p[0], p[1], rad);
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(viaMat[k] - viaVec[k]) < 1e-6, `pitchBodyToWindGL mismatch at deg=${deg}`);
      }
      assert.ok(Math.abs(-via2d[0] - viaVec[0]) < 1e-6 && Math.abs(via2d[1] - viaVec[1]) < 1e-6, `pitchBodyXZToWindXZ mismatch at deg=${deg}`);
    }
    if (deg > 0) {
      assert.ok(pitchBodyToWindGL([1, 0, 0], rad)[1] > 0, `Positive α=${deg}° must pitch nose (+X_GL) UP (+Y_GL)`);
      assert.ok(pitchBodyToWindGL([-1, 0, 0], rad)[1] < 0, `Positive α=${deg}° must pitch tail (-X_GL) DOWN (-Y_GL)`);
    } else if (deg < 0) {
      assert.ok(pitchBodyToWindGL([1, 0, 0], rad)[1] < 0, `Negative α=${deg}° must pitch nose (+X_GL) DOWN (-Y_GL)`);
    }
  }

  // 3. Out-of-range alpha clamping is identical across compileAirframe, 3D overlays, and 2D Airfoil
  const b2Spec = specFromPreset(getPreset('b2_spirit'));
  for (const [raw, expected] of [[-20, TUNNEL_BOUNDS.alphaDeg.min], [40, TUNNEL_BOUNDS.alphaDeg.max]]) {
    const ir = compileAirframe(b2Spec, 7.0, raw);
    const ov = buildWindTunnelOverlays(ir, { wtSpeed: 7.0, wtAlphaDeg: raw, slicePct: 38, showFlow: true, showForces: true, showSlice: true, simTime: 0 });
    const g2 = computeAirfoilSliceGeometry(900, 175, b2Spec, ir, { wtAlphaDeg: raw, slicePct: 38 });
    assert.equal(ir.tunnel.alphaDeg, expected);
    assert.equal(ov.alphaDeg, expected);
    assert.ok(Math.abs(g2.aR / DEG - expected) < 1e-6);
  }

  // Helper to independently sample pitched primary wing/dorsal body envelope Y bounds at xw
  const samplePolyRange = (pts, xw) => {
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
      if (xw >= lo - 1e-6 && xw <= hi + 1e-6) {
        const dx = b[0] - a[0];
        const t = Math.abs(dx) > 1e-7 ? Math.max(0, Math.min(1, (xw - a[0]) / dx)) : 0.5;
        const y = a[1] + t * (b[1] - a[1]);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return minY <= maxY ? { minY, maxY } : null;
  };

  // 4. Verify horizontal upstream flow and non-penetration across representative presets and alpha angles
  const presetIds = ['b2_spirit', 'concorde_delta', 'balsa_glider', 'f117_nighthawk', 'eurofighter_typhoon'];
  const alphas = [-6, 0, 7, 20, 26];
  for (const id of presetIds) {
    const spec = specFromPreset(getPreset(id));
    for (const alphaDeg of alphas) {
      const ir = compileAirframe(spec, 7.0, alphaDeg);
      const ov = buildWindTunnelOverlays(ir, {
        wtSpeed: 7.0,
        wtAlphaDeg: alphaDeg,
        slicePct: 38,
        showFlow: true,
        showForces: true,
        showSlice: true,
        simTime: 0,
      });
      const g2 = computeAirfoilSliceGeometry(900, 175, spec, ir, { wtAlphaDeg: alphaDeg, slicePct: 38 });
      assert.ok(Math.abs(ov.alphaDeg - g2.aR / DEG) < 1e-6, `${id} α=${alphaDeg}: 3D and 2D alpha mismatch`);
      assert.ok(ov.streamlines.length >= 10, `${id} α=${alphaDeg}: expected streamlines`);

      const [cgx, , cgz] = ir.mass.cg;
      const hs = 0.5 * ir.mass.wingSpan;
      const alphaR = alphaDeg * DEG;

      for (const sl of ov.streamlines) {
        // Upstream segment enters strictly horizontal
        const p0 = sl.pts[0];
        const p1 = sl.pts[1];
        const dx0 = Math.abs(p1[0] - p0[0]);
        const slope0 = Math.abs(p1[1] - p0[1]) / Math.max(1e-6, dx0);
        assert.ok(slope0 < 0.03, `${id} α=${alphaDeg} yf=${sl.yf} z=${sl.zBase}: upstream slope ${slope0.toFixed(4)} not horizontal`);

        // Non-tip streamlines stay strictly outside pitched primary wing/dorsal body envelope
        if (!sl.isTip && alphaDeg <= 20) {
          const absY = Math.min(1, Math.abs(sl.yf));
          const gy = sl.yf * hs;
          const dzF = evalWingFlexZ(ir, absY, 0);
          const slice = sliceAirframeAtSpan(ir, Math.max(0.02, absY), 16);
          const upW = slice.primary.upperXZ.map(([x, z]) => pitchBodyToWindGL([-(x - cgx), z + dzF - cgz, gy], alphaR));
          const loW = slice.primary.lowerXZ.map(([x, z]) => pitchBodyToWindGL([-(x - cgx), z + dzF - cgz, gy], alphaR));
          const minX = Math.min(...upW.map((p) => p[0]), ...loW.map((p) => p[0]));
          const maxX = Math.max(...upW.map((p) => p[0]), ...loW.map((p) => p[0]));
          for (const pt of sl.pts) {
            if (pt[0] < minX + 0.001 || pt[0] > maxX - 0.001) continue;
            const rUp = samplePolyRange(upW, pt[0]);
            const rLo = samplePolyRange(loW, pt[0]);
            if (!rUp || !rLo) continue;
            if (sl.zBase > 0) {
              assert.ok(pt[1] > rUp.maxY - 1e-4, `${id} α=${alphaDeg} yf=${sl.yf}: upper streamline clipped body (${pt[1].toFixed(4)} <= ${rUp.maxY.toFixed(4)})`);
            } else {
              assert.ok(pt[1] < rLo.minY + 1e-4, `${id} α=${alphaDeg} yf=${sl.yf}: lower streamline clipped body (${pt[1].toFixed(4)} >= ${rLo.minY.toFixed(4)})`);
            }
          }
        }
      }
    }
  }

  // 5. Verify 3D Lift arrow flips downward when CL/liftN < 0 and points upward when liftN > 0
  const negSpec = specFromPreset(getPreset('b2_spirit'));
  negSpec.origami.camber_pct = 0;
  negSpec.origami.elevator_deg = 0;
  const irNeg = compileAirframe(negSpec, 7.0, -6.0);
  assert.ok(irNeg.tunnel.liftN < 0, `Flat symmetric wing at -6° should produce negative lift (got ${irNeg.tunnel.liftN})`);
  const ovNeg = buildWindTunnelOverlays(irNeg, { wtSpeed: 7.0, wtAlphaDeg: -6.0, slicePct: 38, showFlow: false, showForces: true, showSlice: false, simTime: 0 });
  assert.ok(ovNeg.anchors.liftTip[1] < ovNeg.anchors.cpBase[1], '3D Lift arrow must point downward when liftN < 0');

  const irPos = compileAirframe(negSpec, 7.0, 10.0);
  assert.ok(irPos.tunnel.liftN > 0, `Flat symmetric wing at +10° should produce positive lift (got ${irPos.tunnel.liftN})`);
  const ovPos = buildWindTunnelOverlays(irPos, { wtSpeed: 7.0, wtAlphaDeg: 10.0, slicePct: 38, showFlow: false, showForces: true, showSlice: false, simTime: 0 });
  assert.ok(ovPos.anchors.liftTip[1] > ovPos.anchors.cpBase[1], '3D Lift arrow must point upward when liftN > 0');
});
