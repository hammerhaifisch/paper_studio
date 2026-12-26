/**
 * Exact 2D Hess-Smith Constant-Source / Constant-Vortex Panel Method solver
 * with Kutta trailing-edge condition and adaptive 4th-order Runge-Kutta (RK4)
 * streamline integration.
 *
 * Solves Laplace's equation (incompressible, irrotational 2D potential flow)
 * around any cambered, reflexed, finite-thickness airfoil polygon:
 *   - Exact no-penetration (V · n = 0) at every panel midpoint
 *   - Exact Kutta condition (V_t,lower_TE + V_t,upper_TE = 0) at the trailing edge
 *   - Exact continuous velocity field V(X, Y) and surface Cp = 1 - (V_t / V∞)^2
 *   - Smooth adaptive RK4 streamlines colored and paced by local Bernoulli speed
 */

import { clamp } from './math.js?v=20261225-15';

const TWO_PI = 2 * Math.PI;
const INV_2PI = 1 / TWO_PI;
const INV_4PI = 1 / (4 * Math.PI);

/**
 * Dense linear system solver (Gaussian elimination with partial pivoting) for A x = b.
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => {
    const r = new Float64Array(n + 1);
    r.set(row);
    r[n] = b[i];
    return r;
  });

  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row][col]);
      if (v > maxVal) {
        maxVal = v;
        pivot = row;
      }
    }
    if (maxVal < 1e-12) throw new Error(`Singular panel influence matrix at column ${col}`);
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }

    const pRow = M[col];
    const pVal = pRow[col];
    for (let row = col + 1; row < n; row++) {
      const rRow = M[row];
      const factor = rRow[col] / pVal;
      if (Math.abs(factor) < 1e-15) continue;
      for (let k = col; k <= n; k++) rRow[k] -= factor * pRow[k];
    }
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    const row = M[i];
    for (let j = i + 1; j < n; j++) sum -= row[j] * x[j];
    x[i] = sum / row[i];
  }
  return x;
}

/**
 * Generate a closed, cosine-clustered, clockwise panel loop (TE -> Lower -> LE -> Upper -> TE)
 * in unit-chord right-handed aerodynamic coordinates (X downstream, Y up), pitched nose-up by alphaRad.
 *
 * Cosine clustering packs panels tightly at the leading and trailing edges where curvature
 * and velocity gradients peak.
 */
export function buildAirfoilPanels({
  nHalf = 26,
  alphaRad,
  camber = 0,
  elevRad = 0,
  isSandbox = false,
  layersAt = 2,
  stepU = 0.35,
  customProfile = null,
}) {
  const cosA = Math.cos(alphaRad);
  const sinA = Math.sin(alphaRad);

  const smoothStep = (x) => {
    const t = clamp(x, 0, 1);
    return t * t * (3 - 2 * t);
  };

  const camberY = (u) => {
    const baseCam = 4.0 * camber * u * (1 - u);
    const teBlend = smoothStep((u - 0.72) / 0.10);
    const teLift = u > 0.72 ? teBlend * (u - 0.75) * Math.sin(elevRad) : 0;
    return baseCam + teLift;
  };

  // Pitch nose (xLoc < 0) UP (+Y) and tail (xLoc > 0) DOWN (-Y) for positive alphaRad
  const rot = (xLoc, yLoc) => [
    xLoc * cosA + yLoc * sinA,
    -xLoc * sinA + yLoc * cosA,
  ];

  const hasCustom =
    customProfile &&
    customProfile.upperNormY &&
    customProfile.lowerNormY &&
    customProfile.upperNormY.length === nHalf + 1;

  const upper = [];
  const lower = [];
  for (let i = 0; i <= nHalf; i++) {
    const u = 0.5 * (1 - Math.cos((Math.PI * i) / nHalf));
    const xLoc = u - 0.5;
    if (hasCustom) {
      upper.push(rot(xLoc, customProfile.upperNormY[i]));
      lower.push(rot(xLoc, customProfile.lowerNormY[i]));
      continue;
    }
    const yc = camberY(u);
    if (i === 0 || i === nHalf) {
      upper.push(rot(xLoc, yc));
      lower.push(rot(xLoc, yc));
    } else if (isSandbox) {
      // Textbook 9% NACA 4-digit thickness distribution matching 3D carved balsa wing
      const shape =
        0.2969 * Math.sqrt(Math.max(1e-5, u)) -
        0.1260 * u -
        0.3516 * u * u +
        0.2843 * u * u * u -
        0.1015 * u * u * u * u;
      const ht = Math.max(0.002, (0.090 / 0.20) * Math.max(0.004, shape));
      upper.push(rot(xLoc, yc + ht));
      lower.push(rot(xLoc, yc - ht));
    } else {
      // Folded-paper sheet with one-sided dorsal nose-fold plies (not a symmetric top/bottom bulge)
      const leRound = Math.sqrt(u / (u + 0.012));
      const teTaper = 1 - 0.62 * smoothStep((u - 0.90) / 0.10);
      const sheetHalf = Math.max(0.0018, 0.0068 * leRound * teTaper);
      const dorsalPly = layersAt > 1
        ? clamp((layersAt - 1) * 0.0016, 0, 0.012) * leRound * (1 - smoothStep((u - stepU + 0.04) / 0.10))
        : 0;
      upper.push(rot(xLoc, yc + sheetHalf + dorsalPly));
      lower.push(rot(xLoc, yc - sheetHalf));
    }
  }

  // Build closed clockwise node list: TE (nHalf) -> Lower -> LE (0) -> Upper -> TE (nHalf)
  const nodes = [];
  for (let i = nHalf; i >= 0; i--) nodes.push(lower[i]);
  for (let i = 1; i <= nHalf; i++) nodes.push(upper[i]);

  const panels = [];
  for (let j = 0; j < nodes.length - 1; j++) {
    const x1 = nodes[j][0], y1 = nodes[j][1];
    const x2 = nodes[j + 1][0], y2 = nodes[j + 1][1];
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-7) continue;
    const cosT = dx / len;
    const sinT = dy / len;
    panels.push({
      x1, y1, x2, y2, len,
      mx: 0.5 * (x1 + x2),
      my: 0.5 * (y1 + y2),
      cosT, sinT,
      // Outward normal (into fluid) for clockwise loop: 90 deg CCW from tangent
      nx: -sinT,
      ny: cosT,
      tx: cosT,
      ty: sinT,
      isUpper: j >= nHalf,
    });
  }

  return { panels, upper, lower, nodes };
}

/**
 * Evaluate exact unit-source and unit-vortex induced velocity of panel `p` at point (x, y).
 * For self-influence (isSelf = true), uses exact principal-value limit from the fluid side (eta -> 0+).
 */
function panelInfluence(p, x, y, isSelf) {
  let uS, vS, uV, vV;
  if (isSelf) {
    // Fluid-side limit (eta -> 0+): ln(r2/r1) = 0, beta = +pi
    uS = 0;
    vS = 0.5;
    uV = 0.5;
    vV = 0;
  } else {
    const dx = x - p.x1;
    const dy = y - p.y1;
    const xi = dx * p.cosT + dy * p.sinT;
    const eta = -dx * p.sinT + dy * p.cosT;
    const r1Sq = Math.max(1e-14, xi * xi + eta * eta);
    const xim = xi - p.len;
    const r2Sq = Math.max(1e-14, xim * xim + eta * eta);
    const logTerm = Math.log(r1Sq / r2Sq) * INV_4PI;
    const betaTerm = Math.atan2(eta * p.len, xi * xim + eta * eta) * INV_2PI;
    uS = logTerm;
    vS = betaTerm;
    uV = betaTerm;
    vV = -logTerm;
  }

  return {
    uSx: uS * p.cosT - vS * p.sinT,
    uSy: uS * p.sinT + vS * p.cosT,
    uVx: uV * p.cosT - vV * p.sinT,
    uVy: uV * p.sinT + vV * p.cosT,
  };
}

/**
 * Solve the 2D Hess-Smith potential flow system around the given airfoil panels.
 * Returns source strengths q[j], global vortex density gamma, surface tangential speeds,
 * surface Cp, exact 2D Cl, and fast field velocity / streamfunction evaluators.
 */
export function solveHessSmith(panelGeom) {
  const { panels, upper, lower, nodes } = panelGeom;
  const n = panels.length;
  const A = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
  const b = new Float64Array(n + 1);

  // Unit horizontal freestream V∞ = (1, 0)
  for (let i = 0; i < n; i++) {
    const pi = panels[i];
    let gammaNormal = 0;
    for (let j = 0; j < n; j++) {
      const inf = panelInfluence(panels[j], pi.mx, pi.my, i === j);
      A[i][j] = inf.uSx * pi.nx + inf.uSy * pi.ny;
      gammaNormal += inf.uVx * pi.nx + inf.uVy * pi.ny;
    }
    A[i][n] = gammaNormal;
    b[i] = -pi.nx; // -V∞ · n_i
  }

  // Row n: Exact Kutta condition at trailing edge (V_t,lower_TE + V_t,upper_TE = 0)
  const p0 = panels[0];
  const pLast = panels[n - 1];
  let gammaKutta = 0;
  for (let j = 0; j < n; j++) {
    const inf0 = panelInfluence(panels[j], p0.mx, p0.my, j === 0);
    const infL = panelInfluence(panels[j], pLast.mx, pLast.my, j === n - 1);
    A[n][j] =
      (inf0.uSx * p0.tx + inf0.uSy * p0.ty) +
      (infL.uSx * pLast.tx + infL.uSy * pLast.ty);
    gammaKutta +=
      (inf0.uVx * p0.tx + inf0.uVy * p0.ty) +
      (infL.uVx * pLast.tx + infL.uVy * pLast.ty);
  }
  A[n][n] = gammaKutta;
  b[n] = -(p0.tx + pLast.tx);

  const sol = solveLinearSystem(A, b);
  const q = sol.subarray(0, n);
  const gamma = sol[n];

  // Surface tangential velocities, residual normal velocities, and pressure coefficients
  const vt = new Float64Array(n);
  const vn = new Float64Array(n);
  const cp = new Float64Array(n);
  let totalPerimeter = 0;
  for (let i = 0; i < n; i++) {
    const pi = panels[i];
    totalPerimeter += pi.len;
    let vx = 1.0, vy = 0.0;
    for (let j = 0; j < n; j++) {
      const inf = panelInfluence(panels[j], pi.mx, pi.my, i === j);
      vx += q[j] * inf.uSx + gamma * inf.uVx;
      vy += q[j] * inf.uSy + gamma * inf.uVy;
    }
    vt[i] = vx * pi.tx + vy * pi.ty;
    vn[i] = vx * pi.nx + vy * pi.ny;
    cp[i] = 1 - vt[i] * vt[i];
  }

  const cl2d = 2 * gamma * totalPerimeter;

  // Evaluate exact continuous velocity V(x, y) anywhere in the exterior flow field
  const velocityAt = (x, y) => {
    let vx = 1.0;
    let vy = 0.0;
    for (let j = 0; j < n; j++) {
      const p = panels[j];
      const dx = x - p.x1;
      const dy = y - p.y1;
      const xi = dx * p.cosT + dy * p.sinT;
      const eta = -dx * p.sinT + dy * p.cosT;
      const r1Sq = Math.max(1e-10, xi * xi + eta * eta);
      const xim = xi - p.len;
      const r2Sq = Math.max(1e-10, xim * xim + eta * eta);
      const logTerm = Math.log(r1Sq / r2Sq) * INV_4PI;
      const betaTerm = Math.atan2(eta * p.len, xi * xim + eta * eta) * INV_2PI;
      const uLoc = q[j] * logTerm + gamma * betaTerm;
      const vLoc = q[j] * betaTerm - gamma * logTerm;
      vx += uLoc * p.cosT - vLoc * p.sinT;
      vy += uLoc * p.sinT + vLoc * p.cosT;
    }
    return [vx, vy];
  };

  // Point-in-polygon test (even-odd ray casting) on the closed airfoil loop
  const isInsideAirfoil = (x, y) => {
    let inside = false;
    for (let i = 0, j = nodes.length - 1; i < nodes.length; j = i++) {
      const xi = nodes[i][0], yi = nodes[i][1];
      const xj = nodes[j][0], yj = nodes[j][1];
      const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-15) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  };

  // Minimum distance from (x, y) to the airfoil boundary (for adaptive RK4 step sizing)
  const distToAirfoil = (x, y) => {
    let minD2 = Infinity;
    for (let j = 0; j < n; j++) {
      const p = panels[j];
      const dx = x - p.x1;
      const dy = y - p.y1;
      const t = clamp((dx * p.cosT + dy * p.sinT) / p.len, 0, 1);
      const px = p.x1 + t * p.len * p.cosT;
      const py = p.y1 + t * p.len * p.sinT;
      const d2 = (x - px) * (x - px) + (y - py) * (y - py);
      if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2);
  };

  return { panels, upper, lower, nodes, q, gamma, vt, vn, cp, cl2d, velocityAt, isInsideAirfoil, distToAirfoil };
}

/**
 * Integrate a single streamline from (x0, y0) to xEnd using adaptive 4th-order Runge-Kutta (RK4).
 * Automatically refines step size near the airfoil boundary and high-curvature leading/trailing edges.
 */
function traceStreamlineRK4(flow, x0, y0, xEnd, maxSteps = 480) {
  const pts = [];
  const speeds = [];
  const times = [];
  let x = x0;
  let y = y0;
  let tAcc = 0;

  const dirAt = (px, py) => {
    const [vx, vy] = flow.velocityAt(px, py);
    const spd = Math.hypot(vx, vy);
    if (spd < 1e-4) return [1, 0, 0.05];
    return [vx / spd, vy / spd, spd];
  };

  const [, , s0] = dirAt(x, y);
  pts.push([x, y]);
  speeds.push(s0);
  times.push(0);

  const cosMaxTurn = Math.cos(4.5 * (Math.PI / 180));

  for (let step = 0; step < maxSteps && x < xEnd; step++) {
    const dist = flow.distToAirfoil(x, y);
    let h = clamp(0.008 + 0.14 * dist, 0.003, 0.060);
    let nx = x, ny = y;

    // Curvature-adaptive RK4: halve step size whenever the flow turns sharply (e.g. thin-LE stagnation wrap)
    for (let refine = 0; refine < 9; refine++) {
      const [k1x, k1y] = dirAt(x, y);
      const [k2x, k2y] = dirAt(x + 0.5 * h * k1x, y + 0.5 * h * k1y);
      const [k3x, k3y] = dirAt(x + 0.5 * h * k2x, y + 0.5 * h * k2y);
      const [k4x, k4y] = dirAt(x + h * k3x, y + h * k3y);

      nx = x + (h / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
      ny = y + (h / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);

      const dotTurn = Math.min(
        k1x * k2x + k1y * k2y,
        k2x * k3x + k2y * k3y,
        k3x * k4x + k3y * k4y,
        k1x * k4x + k1y * k4y
      );
      const hitBody = flow.isInsideAirfoil(nx, ny);
      if ((!hitBody && dotTurn >= cosMaxTurn) || h <= 0.00025) break;
      h *= 0.5;
    }

    if (flow.isInsideAirfoil(nx, ny)) break;
    if (Math.abs(ny) > 3.6) break;
    if (nx <= x - 0.02) break;

    if (nx > xEnd) {
      const frac = (xEnd - x) / Math.max(1e-6, nx - x);
      nx = xEnd;
      ny = y + frac * (ny - y);
    }

    const ds = Math.hypot(nx - x, ny - y);
    x = nx;
    y = ny;
    const [, , spd] = dirAt(x, y);
    tAcc += ds / Math.max(0.25, spd);
    pts.push([x, y]);
    speeds.push(spd);
    times.push(tAcc);
  }

  return { pts, speeds, times, totalTime: Math.max(1e-4, tAcc) };
}

/**
 * Find the upstream stagnation-streamline height Y_stag at xStart by bisection:
 * streamlines seeded above Y_stag pass over the airfoil, below Y_stag pass under it.
 */
function findStagnationSeedY(flow, xStart, xMid, yMid) {
  let lo = yMid - 1.15;
  let hi = yMid + 1.15;

  const isUpperBranch = (px, py) => {
    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let j = 0; j < flow.panels.length; j++) {
      const p = flow.panels[j];
      const dx = px - p.mx;
      const dy = py - p.my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = j;
      }
    }
    return flow.panels[bestIdx].isUpper || flow.vt[bestIdx] > 0;
  };

  const passesAbove = (ySeed) => {
    let x = xStart, y = ySeed;
    for (let s = 0; s < 320 && x < xMid; s++) {
      const dist = flow.distToAirfoil(x, y);
      const h = clamp(0.005 + 0.12 * dist, 0.002, 0.060);
      const [vx1, vy1] = flow.velocityAt(x, y);
      const sp1 = Math.max(1e-4, Math.hypot(vx1, vy1));
      const mx = x + 0.5 * h * (vx1 / sp1);
      const my = y + 0.5 * h * (vy1 / sp1);
      const [vx2, vy2] = flow.velocityAt(mx, my);
      const sp2 = Math.max(1e-4, Math.hypot(vx2, vy2));
      x += (vx2 / sp2) * h;
      y += (vy2 / sp2) * h;
      if (flow.isInsideAirfoil(x, y)) return isUpperBranch(x, y);
    }
    return y >= yMid;
  };

  // Bisect 13 times (<0.0003 chord precision)
  for (let iter = 0; iter < 13; iter++) {
    const mid = 0.5 * (lo + hi);
    if (passesAbove(mid)) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Solve the full 2D potential-flow airfoil problem and integrate smooth adaptive RK4 streamlines
 * spanning [xStart, xEnd] in unit-chord aerodynamic coordinates.
 */
export function solveAirfoilFlowField(params) {
  const {
    nHalf = 26,
    alphaRad,
    camber,
    elevRad,
    isSandbox,
    layersAt,
    stepU,
    customProfile = null,
    xStart,
    xEnd,
    rowStepChord,
  } = params;

  const panelGeom = buildAirfoilPanels({
    nHalf,
    alphaRad,
    camber,
    elevRad,
    isSandbox,
    layersAt,
    stepU,
    customProfile,
  });
  const flow = solveHessSmith(panelGeom);
  const midIdx = Math.floor(flow.upper.length / 2);
  const xMid = 0.5 * (flow.upper[midIdx][0] + flow.lower[midIdx][0]);
  const yMid = 0.5 * (flow.upper[midIdx][1] + flow.lower[midIdx][1]);
  const yStag = findStagnationSeedY(flow, xStart, xMid, yMid);

  // Place 4 upper streamlines above Y_stag and 4 lower streamlines below Y_stag
  const upperBands = [0.60, 1.45, 2.35, 3.30];
  const lowerBands = [0.60, 1.45, 2.35, 3.30];
  const streamlines = [];

  for (let i = 0; i < upperBands.length; i++) {
    const ySeed = yStag + upperBands[i] * rowStepChord;
    const tr = traceStreamlineRK4(flow, xStart, ySeed, xEnd);
    streamlines.push({ isUpper: true, band: i, pts: tr.pts, speeds: tr.speeds, times: tr.times, totalTime: tr.totalTime });
  }
  for (let i = 0; i < lowerBands.length; i++) {
    const ySeed = yStag - lowerBands[i] * rowStepChord;
    const tr = traceStreamlineRK4(flow, xStart, ySeed, xEnd);
    streamlines.push({ isUpper: false, band: i, pts: tr.pts, speeds: tr.speeds, times: tr.times, totalTime: tr.totalTime });
  }

  return { flow, streamlines, yStag };
}
