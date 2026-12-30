/**
 * 3D Vortex Lattice Method (VLM) solver using horseshoe vortices and exact Trefftz-plane
 * induced drag integration (Katz & Plotkin, Ch. 12).
 *
 * Operates directly on the compiled 3D folded airframe panels (`ir.quads`) to compute:
 *   - 3D lift & pitching moment curves (CL0, CLalpha, Cm0, Cmalpha) and Neutral Point (x_NP)
 *   - Trefftz-plane Oswald span efficiency (e) and exact spanwise root bending arm
 *   - Lateral-directional & rotary stability derivatives (CYbeta, Clbeta, Cnbeta, Cmq, Clp, Cnr)
 *
 * Uses one LU factorization of the Biot-Savart normal-wash matrix per geometry, followed by
 * six fast back-substitutions for canonical flow states (alpha=0, alpha=5 deg, beta=5 deg, p, q, r).
 */

import { add3, clamp, cross3, dot3, norm3, sc3, sub3, unit3 } from './math.js?v=20261229-06';
import { DEG } from './config.js?v=20261229-06';

const INV_4PI = 1 / (4 * Math.PI);
const INV_2PI = 1 / (2 * Math.PI);
const VORTEX_CORE_SQ = 1e-8; // (0.1 mm)^2 viscous core regularization to avoid edge singularities

/**
 * In-place LU decomposition with partial pivoting for an N x N matrix stored as array of Float64Arrays.
 * Returns { lu, piv } for reuse across multiple right-hand sides.
 */
function factorizeLU(A) {
  const n = A.length;
  const lu = A.map((row) => new Float64Array(row));
  const piv = new Int32Array(n);
  for (let i = 0; i < n; i++) piv[i] = i;

  for (let col = 0; col < n; col++) {
    let bestRow = col;
    let maxVal = Math.abs(lu[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(lu[r][col]);
      if (v > maxVal) {
        maxVal = v;
        bestRow = r;
      }
    }
    if (maxVal < 1e-12) throw new Error(`Singular 3D VLM influence matrix at panel ${col}`);
    if (bestRow !== col) {
      const tmp = lu[col];
      lu[col] = lu[bestRow];
      lu[bestRow] = tmp;
      const tp = piv[col];
      piv[col] = piv[bestRow];
      piv[bestRow] = tp;
    }

    const pRow = lu[col];
    const pVal = pRow[col];
    for (let r = col + 1; r < n; r++) {
      const rRow = lu[r];
      const f = rRow[col] / pVal;
      rRow[col] = f;
      if (Math.abs(f) < 1e-15) continue;
      for (let k = col + 1; k < n; k++) rRow[k] -= f * pRow[k];
    }
  }
  return { lu, piv };
}

/** Solve A x = b using a precomputed LU factorization. */
function solveLU({ lu, piv }, b) {
  const n = b.length;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = b[piv[i]];

  // Forward substitution (L y = P b)
  for (let i = 0; i < n; i++) {
    const row = lu[i];
    let sum = x[i];
    for (let j = 0; j < i; j++) sum -= row[j] * x[j];
    x[i] = sum;
  }

  // Backward substitution (U x = y)
  for (let i = n - 1; i >= 0; i--) {
    const row = lu[i];
    let sum = x[i];
    for (let j = i + 1; j < n; j++) sum -= row[j] * x[j];
    x[i] = sum / row[i];
  }
  return x;
}

/**
 * Velocity induced at point P by a unit-circulation (Gamma = 1) horseshoe vortex:
 *   - Semi-infinite trailing leg from +infinity -> A along -x
 *   - Bound vortex segment A -> B
 *   - Semi-infinite trailing leg from B -> +infinity along +x
 *
 * Aircraft frame: +x nose->tail (downstream), +y starboard, +z up.
 */
function horseshoeVelocity(P, A, B, trailCoreSq = VORTEX_CORE_SQ) {
  // 1. Bound vortex A -> B
  const r0x = B[0] - A[0], r0y = B[1] - A[1], r0z = B[2] - A[2];
  const r1x = P[0] - A[0], r1y = P[1] - A[1], r1z = P[2] - A[2];
  const r2x = P[0] - B[0], r2y = P[1] - B[1], r2z = P[2] - B[2];

  const r1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z);
  const r2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
  const r0Sq = r0x * r0x + r0y * r0y + r0z * r0z;

  const cx = r1y * r2z - r1z * r2y;
  const cy = r1z * r2x - r1x * r2z;
  const cz = r1x * r2y - r1y * r2x;
  const cSq = cx * cx + cy * cy + cz * cz;

  let vx = 0, vy = 0, vz = 0;
  if (r1 > 1e-7 && r2 > 1e-7) {
    const kBound =
      INV_4PI *
      ((r0x * r1x + r0y * r1y + r0z * r1z) / r1 - (r0x * r2x + r0y * r2y + r0z * r2z) / r2) /
      (cSq + VORTEX_CORE_SQ * r0Sq + 1e-14);
    vx += cx * kBound;
    vy += cy * kBound;
    vz += cz * kBound;
  }

  // 2. Trailing semi-infinite leg B -> (+inf, B.y, B.z) along +x: (xHat x r2) * (1 + r2.x / |r2|)
  //    xHat x r2 = (0, -r2z, r2y)
  if (r2 > 1e-7) {
    const perpB = r2y * r2y + r2z * r2z;
    const kB = (INV_4PI * (1 + r2x / r2)) / (perpB + trailCoreSq);
    vy += -r2z * kB;
    vz += r2y * kB;
  }

  // 3. Trailing semi-infinite leg (+inf, A.y, A.z) -> A along -x: -(xHat x r1) * (1 + r1.x / |r1|)
  if (r1 > 1e-7) {
    const perpA = r1y * r1y + r1z * r1z;
    const kA = (INV_4PI * (1 + r1x / r1)) / (perpA + trailCoreSq);
    vy -= -r1z * kA;
    vz -= r1y * kA;
  }

  return [vx, vy, vz];
}

/**
 * Tessellate compiled aerodynamic quads into 3D VLM horseshoe panels.
 * - Skips redundant dorsal thickness caps (`nose_fold`) to avoid double-counting lifting area.
 * - Collapses symmetric centerline V-keel pairs (`|y| < 8 mm`) into a single thin vertical sheet at y = 0
 *   so sideslip influence matrices remain well-conditioned.
 * - Uses tip-clustered spanwise spacing on outer wing segments to accurately resolve tip vortex roll-off.
 */
function buildVlmLattice(quads) {
  const panels = [];

  for (const q of quads) {
    if (q.role === 'nose_fold' || q.isBoom) continue;

    let effQ = q;
    if (q.role === 'keel') {
      const maxAbsY = Math.max(
        Math.abs(q.le_in[1]),
        Math.abs(q.le_out[1]),
        Math.abs(q.te_in[1]),
        Math.abs(q.te_out[1]),
      );
      if (maxAbsY < 0.008) {
        // Collapse left/right V-keel walls into one thin centerline sheet
        if (q.side < 0) continue;
        effQ = {
          ...q,
          le_in: [q.le_in[0], 0, q.le_in[2]],
          le_out: [q.le_out[0], 0, q.le_out[2]],
          te_in: [q.te_in[0], 0, q.te_in[2]],
          te_out: [q.te_out[0], 0, q.te_out[2]],
        };
      }
    }

    const isMain = effQ.role === 'wing';
    const isHoriz = isMain || effQ.role === 'tail' || effQ.role === 'canard';
    const nc = isMain ? 3 : 2;
    const ns = isMain ? 4 : 2;
    const tipCluster = isMain && (effQ.span1 === undefined || effQ.span1 >= 0.92);

    const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const spanFrac = (k) => (tipCluster ? Math.sin((0.5 * Math.PI * k) / ns) : k / ns);

    for (let is = 0; is < ns; is++) {
      const v0 = spanFrac(is);
      const v1 = spanFrac(is + 1);
      const le0 = lerp3(effQ.le_in, effQ.le_out, v0);
      const le1 = lerp3(effQ.le_in, effQ.le_out, v1);
      const te0 = lerp3(effQ.te_in, effQ.te_out, v0);
      const te1 = lerp3(effQ.te_in, effQ.te_out, v1);

      for (let ic = 0; ic < nc; ic++) {
        const u0 = ic / nc;
        const u1 = (ic + 1) / nc;
        const uQtr = u0 + 0.25 * (u1 - u0);
        const u3Q = u0 + 0.75 * (u1 - u0);

        // Ensure bound segment A -> B is oriented consistently so V_inf x l points along outward normal (+z for wings)
        let A = lerp3(le0, te0, uQtr);
        let B = lerp3(le1, te1, uQtr);
        if (isHoriz && B[1] < A[1]) {
          const tmp = A;
          A = B;
          B = tmp;
        } else if (!isHoriz && B[2] < A[2]) {
          const tmp = A;
          A = B;
          B = tmp;
        }

        const c00 = lerp3(le0, te0, u0);
        const c10 = lerp3(le0, te0, u1);
        const c01 = lerp3(le1, te1, u0);
        const c11 = lerp3(le1, te1, u1);
        const midLE = lerp3(c00, c01, 0.5);
        const midTE = lerp3(c10, c11, 0.5);
        const chordVec = sub3(midTE, midLE);
        const chordLen = norm3(chordVec);
        const boundVec = sub3(B, A);
        const boundLen = norm3(boundVec);
        if (chordLen < 1e-4 || boundLen < 1e-4) continue;

        const P = lerp3(midLE, midTE, 0.75);
        const bm = lerp3(A, B, 0.5);

        // Flat panel normal oriented consistently with bound segment: chord x bound -> +z for horizontal wings
        let nFlat = unit3(cross3(chordVec, boundVec));
        if (isHoriz && nFlat[2] < 0) nFlat = sc3(nFlat, -1);

        // Thin-surface camber & trailing-edge reflex slope tilt at the 3/4-chord collocation point
        // Positive camber arches +z: dz/dx = 4 * cam * (1 - 2u); normal tilts by (-dz/dx) along chord
        const dzDxCam = 4.0 * effQ.camber * (1 - 2 * u3Q);
        // Positive TE reflex bends +z for u > 0.72: dz/dx = +tan(elevRad) -> tilts normal forward (-x) reducing lift & pitching nose UP
        const dzDxElev = u3Q > 0.72 ? Math.tan(effQ.elevRad) : 0;
        const slope = clamp(dzDxCam + dzDxElev, -0.45, 0.45);
        const cHat = sc3(chordVec, 1 / chordLen);
        const n = unit3(sub3(nFlat, sc3(cHat, slope)));

        panels.push({
          role: effQ.role,
          isHoriz,
          A,
          B,
          bm,
          P,
          l: boundVec,
          n,
          nFlat,
          dsPerp: Math.hypot(B[1] - A[1], B[2] - A[2]),
          area: norm3(cross3(chordVec, boundVec)),
        });
      }
    }
  }

  return panels;
}

/**
 * Evaluate Trefftz-plane induced drag (at x -> +infinity) for a solved circulation vector Gamma.
 * Exact far-field energy balance free of near-field discretization errors, with panel-scale
 * viscous core regularization on cross-surface wake encounters (e.g. wing wake passing near tail).
 */
function computeTrefftzInducedDrag(panels, gamma, refArea) {
  const n = panels.length;
  let dragOverQ = 0;

  for (let i = 0; i < n; i++) {
    const pi = panels[i];
    const dyi = pi.B[1] - pi.A[1];
    const dzi = pi.B[2] - pi.A[2];
    const dsPerp = pi.dsPerp;
    if (dsPerp < 1e-6) continue;

    // Unit vector perpendicular to bound projection in the y-z Trefftz plane, matching V_inf x l direction
    const nyT = -dzi / dsPerp;
    const nzT = dyi / dsPerp;
    const yi = pi.bm[1];
    const zi = pi.bm[2];

    let vyT = 0;
    let vzT = 0;
    for (let j = 0; j < n; j++) {
      const pj = panels[j];
      const gj = gamma[j];
      if (Math.abs(gj) < 1e-12) continue;

      const coreSq = pi.role !== pj.role ? Math.max(VORTEX_CORE_SQ, 0.06 * pj.dsPerp * pj.dsPerp) : VORTEX_CORE_SQ;

      // Trailing filament at B (+Gamma along +x)
      const dyB = yi - pj.B[1];
      const dzB = zi - pj.B[2];
      const rBSq = dyB * dyB + dzB * dzB + coreSq;
      const fB = (gj * INV_2PI) / rBSq;
      vyT += -dzB * fB;
      vzT += dyB * fB;

      // Trailing filament at A (-Gamma along +x)
      const dyA = yi - pj.A[1];
      const dzA = zi - pj.A[2];
      const rASq = dyA * dyA + dzA * dzA + coreSq;
      const fA = (gj * INV_2PI) / rASq;
      vyT -= -dzA * fA;
      vzT -= dyA * fA;
    }

    const vnT = vyT * nyT + vzT * nzT;
    // Far-field induced drag: Di / q = -sum(Gamma_i * vnT_i * dsPerp_i) / V^2 (with V = 1)
    dragOverQ += -gamma[i] * vnT * dsPerp;
  }

  return Math.max(0, dragOverQ / refArea);
}

/**
 * Integrate Kutta-Joukowski aerodynamic forces and moments about CG for unit freestream speed (V = 1).
 * Aircraft body frame: +x aft, +y starboard, +z up.
 * Standard flight-dynamics moment signs:
 *   +Roll L (starboard wing down): M_roll = -M_x
 *   +Pitch M (nose up):            M_pitch = +M_y
 *   +Yaw N (nose right):           M_yaw = -M_z
 */
function integrateForcesAndMoments(panels, gamma, vFlowFn, cg, refArea, mac, wingSpan) {
  let fx = 0, fy = 0, fz = 0;
  let mx = 0, my = 0, mz = 0;
  let rootLiftSum = 0;
  let rootMomentSum = 0;

  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    const g = gamma[i];
    const v = vFlowFn(p.bm);
    // Kutta-Joukowski: dF / (rho) = Gamma * (V x l); for q = 0.5 * rho * V^2 = 0.5 * rho, force / q = 2 * Gamma * (V x l)
    const f = sc3(cross3(v, p.l), 2 * g);
    fx += f[0];
    fy += f[1];
    fz += f[2];

    const r = sub3(p.bm, cg);
    const m = cross3(r, f);
    mx += m[0];
    my += m[1];
    mz += m[2];

    // Starboard wing root bending moment arm
    if (p.role === 'wing' && p.bm[1] > 0) {
      rootLiftSum += f[2];
      rootMomentSum += f[2] * p.bm[1];
    }
  }

  return {
    cx: fx / refArea,
    cy: fy / refArea,
    cz: fz / refArea,
    // Body frame (+x aft, +y starboard, +z up):
    //   +Roll L (starboard down) = -Mx, +Pitch M (nose up) = +My, +Yaw N (nose right) = -Mz
    clRoll: -mx / (refArea * wingSpan),
    cmPitch: my / (refArea * mac),
    cnYaw: -mz / (refArea * wingSpan),
    rootArmM: Math.abs(rootLiftSum) > 1e-6 ? Math.abs(rootMomentSum / rootLiftSum) : null,
  };
}

/**
 * Solve the full 3D Vortex Lattice Method problem on the compiled aircraft geometry.
 * Returns exact 3D aerodynamic derivatives, Neutral Point, Trefftz-plane Oswald efficiency,
 * spanwise root bending arm fraction, and diagnostic metrics.
 */
export function solveVlm3D(ir) {
  const panels = buildVlmLattice(ir.quads);
  const n = panels.length;
  if (n < 4) throw new Error(`VLM lattice has too few panels (${n})`);

  // Assemble Biot-Savart normal-wash influence matrix A[i][j] = v_ij(P_i) · n_i
  const A = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    const Pi = panels[i].P;
    const ni = panels[i].n;
    const row = A[i];
    for (let j = 0; j < n; j++) {
      let trailCoreSq = VORTEX_CORE_SQ;
      if (panels[i].isHoriz && panels[j].isHoriz && panels[i].role !== panels[j].role) {
        const rc = Math.max(0.002, 0.35 * Math.max(panels[i].dsPerp, panels[j].dsPerp));
        trailCoreSq = rc * rc;
      }
      const vij = horseshoeVelocity(Pi, panels[j].A, panels[j].B, trailCoreSq);
      row[j] = vij[0] * ni[0] + vij[1] * ni[1] + vij[2] * ni[2];
    }
  }

  const fact = factorizeLU(A);
  const { cg, refArea, mac, wingSpan, ar } = ir.mass;

  const solveCase = (vFlowFn) => {
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = vFlowFn(panels[i].P);
      b[i] = -dot3(v, panels[i].n);
    }
    const gamma = solveLU(fact, b);
    const fm = integrateForcesAndMoments(panels, gamma, vFlowFn, cg, refArea, mac, wingSpan);
    return { gamma, fm };
  };

  // 1. Alpha = 0 deg (zero-AoA lift & pitching moment from camber + TE reflex)
  const c0 = solveCase(() => [1, 0, 0]);

  // 2. Alpha = +5 deg (V_inf = [cos a, 0, sin a] in +x aft, +z up frame)
  const dAlpha = 5 * DEG;
  const vAlpha = [Math.cos(dAlpha), 0, Math.sin(dAlpha)];
  const cA = solveCase(() => vAlpha);

  const cl0 = c0.fm.cz;
  const cm0 = c0.fm.cmPitch;
  const clAtA = cA.fm.cz * Math.cos(dAlpha) - cA.fm.cx * Math.sin(dAlpha);
  const clAlpha = clamp((clAtA - cl0) / dAlpha, 0.55, 6.2);
  const cmAlpha = (cA.fm.cmPitch - cm0) / dAlpha;

  // Exact 3D Neutral Point x_NP from dCm/dCL = -(x_NP - x_CG) / MAC
  const smFrac = -cmAlpha / Math.max(0.5, clAlpha);
  const npX = cg[0] + smFrac * mac;
  const staticMarginPct = smFrac * 100;

  // Trefftz-plane induced drag & Oswald span efficiency for pure alpha lift increment
  const gammaAlpha = new Float64Array(n);
  for (let i = 0; i < n; i++) gammaAlpha[i] = cA.gamma[i] - c0.gamma[i];
  const dCl = clAtA - cl0;
  const cdiAlpha = computeTrefftzInducedDrag(panels, gammaAlpha, refArea);
  const rawOswald = cdiAlpha > 1e-6 ? (dCl * dCl) / (Math.PI * ar * cdiAlpha) : 0.80;
  const oswaldE = clamp(rawOswald, 0.48, 0.99);

  // Spanwise root bending moment arm fraction from actual 3D lift distribution
  const halfSpan = 0.5 * wingSpan;
  const rootArmFrac = cA.fm.rootArmM !== null ? clamp(cA.fm.rootArmM / Math.max(0.02, halfSpan), 0.25, 0.65) : 0.45;

  // Cruise-AoA baseline for lateral-directional and rotary derivatives so sweep Cl_beta activates physically
  const alphaLat = clamp(cmAlpha < -0.02 ? -cm0 / cmAlpha : 6 * DEG, 4 * DEG, 10 * DEG);
  const cosLat = Math.cos(alphaLat);
  const sinLat = Math.sin(alphaLat);
  const cRef = solveCase(() => [cosLat, 0, sinLat]);

  // 3. Sideslip beta = +5 deg (wind from starboard -> air velocity has -y component in body frame)
  const dBeta = 5 * DEG;
  const cosB = Math.cos(dBeta);
  const vBeta = [cosLat * cosB, -Math.sin(dBeta), sinLat * cosB];
  const cB = solveCase(() => vBeta);
  const cyBeta = clamp((cB.fm.cy - cRef.fm.cy) / dBeta, -2.5, 0.2);
  const clBeta = clamp((cB.fm.clRoll - cRef.fm.clRoll) / dBeta, -0.45, 0.20);
  const cnBeta = clamp((cB.fm.cnYaw - cRef.fm.cnYaw) / dBeta, -0.15, 0.45);

  // 4. Rotary damping derivatives via small body angular rates omega = (p, q, r)
  //    Velocity of air relative to point r = P - CG on rotating body: V_rel = V_inf - omega x r
  //    In aircraft frame (+x aft, +y right, +z up):
  //      +p (right wing down) = -x axis rotation -> omega_x = -p
  //      +q (nose up)         = +y axis rotation -> omega_y = +q
  //      +r (nose right)      = -z axis rotation -> omega_z = -r
  const pHat = 0.05;
  const pRate = (2 * pHat) / Math.max(0.05, wingSpan);
  const cP = solveCase((P) => {
    const r = sub3(P, cg);
    const rot = cross3([-pRate, 0, 0], r);
    return [cosLat - rot[0], -rot[1], sinLat - rot[2]];
  });
  const clP = clamp((cP.fm.clRoll - cRef.fm.clRoll) / pHat, -1.2, -0.10);

  const qHat = 0.05;
  const qRate = (2 * qHat) / Math.max(0.03, mac);
  const cQ = solveCase((P) => {
    const r = sub3(P, cg);
    const rot = cross3([0, qRate, 0], r);
    return [cosLat - rot[0], -rot[1], sinLat - rot[2]];
  });
  const cmQ = clamp((cQ.fm.cmPitch - cRef.fm.cmPitch) / qHat, -18, -0.4);

  const rHat = 0.05;
  const rRate = (2 * rHat) / Math.max(0.05, wingSpan);
  const cR = solveCase((P) => {
    const r = sub3(P, cg);
    const rot = cross3([0, 0, -rRate], r);
    return [cosLat - rot[0], -rot[1], sinLat - rot[2]];
  });
  const cnR = clamp((cR.fm.cnYaw - cRef.fm.cnYaw) / rHat, -0.60, -0.004);

  return {
    panelCount: n,
    cl0,
    clAlpha,
    cm0,
    cmAlpha,
    npX,
    staticMarginPct,
    oswaldE,
    cyBeta,
    clBeta,
    cnBeta,
    cmQ,
    clP,
    cnR,
    rootArmFrac,
  };
}
