/**
 * 2D Integral Boundary Layer solver coupled to the Hess-Smith potential-flow panel method.
 *
 * Computes Reynolds-dependent viscous profile drag, laminar-to-turbulent transition,
 * low-Re Laminar Separation Bubbles (LSB), and trailing-edge separation:
 *   - Laminar run: Thwaites integral method with Cebeci-Bradshaw l(lambda), H(lambda)
 *   - Transition: Michel's criterion and Thwaites laminar separation (lambda <= -0.09)
 *   - Low-Re LSB: Horton shear-layer transition length & Gaster bubble-burst criterion
 *   - Turbulent run: von Karman momentum + Head entrainment with Ludwieg-Tillmann Cf
 *   - Profile drag: Squire-Young wake closure at the trailing edge
 */

import { clamp } from './math.js?v=20261229-05';
import { buildAirfoilPanels, solveHessSmith } from './panel2d.js?v=20261229-05';

/** Cebeci-Bradshaw piecewise correlation for Thwaites laminar shape factor H(lambda). */
function thwaitesH(lam) {
  const l = clamp(lam, -0.095, 0.25);
  if (l >= 0) {
    return 2.61 - 3.75 * l + 5.24 * l * l;
  }
  return 2.088 + 0.0731 / Math.max(0.015, l + 0.14);
}

/** Cebeci-Bradshaw piecewise correlation for Thwaites shear function l(lambda). */
function thwaitesL(lam) {
  const l = clamp(lam, -0.095, 0.25);
  if (l >= 0) {
    return 0.22 + 1.57 * l - 1.8 * l * l;
  }
  return 0.22 + 1.402 * l + (0.018 * l) / Math.max(0.015, l + 0.107);
}

/** Head's turbulent entrainment shape factor H1(H). */
function headH1(H) {
  if (H <= 1.1) return 16.0;
  if (H <= 1.6) {
    return 3.3 + 0.8234 * Math.pow(H - 1.1, -1.287);
  }
  return 3.3 + 1.5501 * Math.pow(H - 0.6778, -3.064);
}

/** Inverse of Head's H1(H) correlation via Newton-bisection. */
function invertHeadH1(h1Target) {
  const t = clamp(h1Target, 3.32, 16.0);
  let lo = 1.12;
  let hi = 3.2;
  for (let i = 0; i < 16; i++) {
    const mid = 0.5 * (lo + hi);
    if (headH1(mid) > t) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function smoothStep01(x) {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Build a displacement-augmented airfoil contour for uncoupled potential-to-BL coupling.
 * Uses a smooth NACA 4-digit thickness envelope so ultra-thin folded paper does not suffer
 * an unphysical 1/sqrt(r_LE) inviscid knife-edge spike, while leaving the visual 2D Airfoil slice thin.
 */
function buildViscousProfile({ nHalf, camber, elevRad, isSandbox, layersAt, stepU }) {
  const tc = isSandbox ? 0.090 : clamp(0.042 + (layersAt - 1) * 0.008, 0.042, 0.068);
  const upperNormY = [];
  const lowerNormY = [];

  for (let i = 0; i <= nHalf; i++) {
    const u = 0.5 * (1 - Math.cos((Math.PI * i) / nHalf));
    const baseCam = 4.0 * camber * u * (1 - u);
    const teBlend = smoothStep01((u - 0.72) / 0.10);
    const yc = baseCam + (u > 0.72 ? teBlend * (u - 0.75) * Math.sin(elevRad) : 0);

    if (i === 0 || i === nHalf) {
      upperNormY.push(yc);
      lowerNormY.push(yc);
      continue;
    }

    const naca =
      0.2969 * Math.sqrt(Math.max(1e-5, u)) -
      0.1260 * u -
      0.3516 * u * u +
      0.2843 * u * u * u -
      0.1015 * u * u * u * u;
    const stepDrop = (!isSandbox && layersAt > 1.2)
      ? (1 - 0.14 * smoothStep01((u - stepU + 0.05) / 0.16))
      : 1.0;
    const ht = Math.max(0.002, (tc / 0.20) * Math.max(0.004, naca) * stepDrop);
    upperNormY.push(yc + ht);
    lowerNormY.push(yc - ht);
  }

  return { upperNormY, lowerNormY };
}

/**
 * Extract upper and lower surface marching arrays starting at the solved leading-edge
 * stagnation point and proceeding downstream to the trailing edge.
 */
function splitSurfacePaths(flow, alphaRad) {
  const { panels, vt } = flow;
  const n = panels.length;
  const cosA = Math.cos(alphaRad);
  const sinA = Math.sin(alphaRad);

  // Locate stagnation crossing near the leading edge where vt transitions from <= 0 (lower) to >= 0 (upper)
  let stagIdx = Math.floor(n / 2);
  let bestScore = Infinity;
  for (let i = 1; i < n; i++) {
    if (vt[i - 1] <= 0 && vt[i] >= 0) {
      // Prefer the crossing closest to the leading edge (most negative x)
      const score = panels[i].mx;
      if (score < bestScore) {
        bestScore = score;
        stagIdx = i;
      }
    }
  }

  const buildPath = (indices) => {
    const pts = [];
    let sAcc = 0;
    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      const p = panels[idx];
      if (k === 0) {
        sAcc = 0.5 * p.len;
      } else {
        const prev = panels[indices[k - 1]];
        sAcc += 0.5 * (prev.len + p.len);
      }
      const u = clamp((p.mx * cosA - p.my * sinA) + 0.5, 0, 1);
      pts.push({
        s: sAcc,
        ds: p.len,
        ue: Math.max(0.06, Math.abs(vt[idx])),
        x: p.mx,
        u,
      });
    }
    return pts;
  };

  // Upper path: stagIdx -> n - 1 (TE)
  const upperIdx = [];
  for (let i = stagIdx; i < n; i++) upperIdx.push(i);

  // Lower path: stagIdx - 1 -> 0 (TE)
  const lowerIdx = [];
  for (let i = stagIdx - 1; i >= 0; i--) lowerIdx.push(i);

  return { upper: buildPath(upperIdx), lower: buildPath(lowerIdx) };
}

/**
 * March a single airfoil surface (upper or lower) from stagnation to trailing edge.
 * Returns TE momentum thickness thetaTE, shape factor HTE, edge velocity ueTE,
 * skin-friction drag integral cdSkin, transition/separation locations, and LSB flags.
 */
function marchSurfaceBL(path, reynolds) {
  const m = path.length;
  if (m < 3) {
    return {
      thetaTE: 0.002,
      hTE: 2.59,
      ueTE: 1.0,
      cdSkin: 0.004,
      xTrans: 1.0,
      xSep: 1.0,
      hasLSB: false,
      bubbleBurst: false,
      separated: false,
    };
  }

  const re = clamp(reynolds, 5e3, 2e6);
  const totalS = path[m - 1].s;

  // Lightly smooth edge-velocity distribution to prevent panel-corner noise in dUe/ds
  const ue = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    if (i === 0 || i === m - 1) {
      ue[i] = path[i].ue;
    } else {
      ue[i] = 0.2 * path[i - 1].ue + 0.6 * path[i].ue + 0.2 * path[i + 1].ue;
    }
  }

  // Laminar Thwaites quadrature state
  let intUe5 = 0;
  let theta = Math.sqrt(0.075 / (re * Math.max(0.2, ue[0] / Math.max(1e-4, path[0].s))));
  let H = 2.61;
  let regime = 'laminar'; // 'laminar' | 'lsb' | 'turbulent' | 'separated'
  let lsbRemain = 0;
  let uSep = 1.0;
  let hasLSB = false;
  let bubbleBurst = false;
  let separated = false;
  let xTrans = 1.0;
  let xSep = 1.0;
  let cdSkin = 0;
  let h1 = 6.0;

  for (let i = 0; i < m; i++) {
    const s = path[i].s;
    const ds = i === 0 ? path[0].s : Math.max(1e-5, path[i].s - path[i - 1].s);
    const uCur = ue[i];
    const uPrev = i === 0 ? 0.5 * uCur : ue[i - 1];
    const dUeDs = (uCur - uPrev) / ds;
    const sFrac = clamp(s / Math.max(1e-4, totalS), 0, 1);
    const uChord = path[i].u;

    if (regime === 'laminar') {
      // Trapezoidal integration of Ue^5 for Thwaites formula
      const uMid5 = 0.5 * (Math.pow(uPrev, 5) + Math.pow(uCur, 5));
      intUe5 += uMid5 * ds;
      const thetaSq = (0.45 / (re * Math.pow(uCur, 6))) * intUe5;
      theta = Math.sqrt(Math.max(1e-12, thetaSq));

      const lam = clamp(re * theta * theta * dUeDs, -0.15, 0.25);
      H = thwaitesH(lam);
      const cfLam = (2 * thwaitesL(lam)) / Math.max(1, re * uCur * theta);
      cdSkin += Math.max(0, cfLam) * uCur * uCur * ds;

      const reTheta = re * uCur * theta;
      const reS = re * uCur * s;

      // 1. Michel natural transition criterion
      const michelCrit = 1.174 * (1 + 22400 / Math.max(100, reS)) * Math.pow(Math.max(100, reS), 0.46);
      if (reTheta > michelCrit && sFrac > 0.04) {
        regime = 'turbulent';
        xTrans = uChord;
        H = clamp(H - 0.95, 1.38, 1.65);
        h1 = headH1(H);
        continue;
      }

      // 2. Thwaites laminar separation (lambda <= -0.090) -> Laminar Separation Bubble (LSB)
      if (lam <= -0.090 && sFrac > 0.02 && sFrac < 0.90) {
        hasLSB = true;
        xTrans = uChord;
        uSep = uCur;

        // O'Meara-Mueller / Horton shear-layer transition length
        const lsbLen = clamp(32000 / Math.max(1000, re * uCur), 0.04, 0.55);

        // Gaster bubble-burst parameter averaged over the bubble recovery distance
        const sTarget = Math.min(totalS, s + Math.min(0.20, lsbLen));
        let kLook = i;
        while (kLook + 1 < m && path[kLook].s < sTarget) kLook++;
        const spanLook = Math.max(0.03, path[kLook].s - s);
        const avgDUeDs = (ue[kLook] - uCur) / spanLook;
        const gasterPBar = theta * theta * re * avgDUeDs;
        const velDropRatio = (uCur - ue[kLook]) / Math.max(0.2, uCur);

        // Monotonic Re-scaled recovery criterion across all reTheta so burst stays active at stall
        const reFactor = clamp((re - 15000) / 85000, 0, 1);
        const dropLim = 0.52 + 0.06 * reFactor;
        if (uChord < 0.45 && (s + lsbLen > totalS * 0.96 || gasterPBar < -0.22 || velDropRatio > dropLim)) {
          bubbleBurst = true;
          separated = true;
          regime = 'separated';
          xSep = uChord;
          H = 3.1;
        } else if (s + lsbLen > totalS * 0.96) {
          // Aft trailing-edge laminar separation: mild wake thickening, not LE burst
          separated = true;
          regime = 'separated';
          xSep = uChord;
          H = 2.75;
        } else {
          regime = 'lsb';
          lsbRemain = lsbLen;
        }
      }
    } else if (regime === 'lsb') {
      // Separated laminar shear layer: near-zero wall shear, momentum thickness grows with pressure recovery
      lsbRemain -= ds;
      const decel = Math.max(0, -dUeDs);
      const dTheta = ((H + 2) * (theta / uCur) * decel * 0.55 + 0.0022 * Math.max(1, uSep)) * ds;
      theta = clamp(theta + dTheta, 1e-6, 0.08);
      if (lsbRemain <= 0) {
        // Turbulent reattachment; steeper suction-peak drop leaves higher reattachment H
        regime = 'turbulent';
        const dropFrac = clamp((uSep - uCur) / Math.max(0.2, uSep), 0, 0.6);
        H = clamp(1.58 + 1.15 * dropFrac, 1.58, 2.25);
        h1 = headH1(H);
      } else if (sFrac > 0.96) {
        if (xTrans < 0.45) bubbleBurst = true;
        separated = true;
        regime = 'separated';
        xSep = xTrans;
      }
    } else if (regime === 'turbulent') {
      const reTheta = Math.max(50, re * uCur * theta);
      const cfTurb = clamp(0.246 * Math.pow(10, -0.678 * H) * Math.pow(reTheta, -0.268), 0.0002, 0.025);
      cdSkin += cfTurb * uCur * uCur * ds;

      // von Karman momentum integral + Head's entrainment equation
      const dThetaDs = 0.5 * cfTurb - (H + 2) * (theta / uCur) * dUeDs;
      const ce = 0.0306 * Math.pow(Math.max(0.25, h1 - 3.0), -0.6169);
      const uThetaH1 = uCur * theta * h1;
      const uThetaH1Next = Math.max(1e-8, uThetaH1 + uCur * ce * ds);

      theta = clamp(theta + dThetaDs * ds, 1e-6, 0.12);
      h1 = clamp(uThetaH1Next / Math.max(1e-8, uCur * theta), 3.35, 16.0);
      H = clamp(invertHeadH1(h1), 1.22, 3.2);

      if (H >= 2.55 && sFrac > 0.15) {
        separated = true;
        regime = 'separated';
        xSep = uChord;
      }
    } else {
      // Post-separation wake region: wall shear vanishes, wake momentum grows with adverse loading
      const wakeGrowth = 0.0055 * (1 + 0.6 * Math.max(0, uSep - 1.1));
      theta = clamp(theta + wakeGrowth * ds, 1e-6, 0.16);
      H = Math.min(3.4, H + 0.35 * ds);
    }
  }

  return {
    thetaTE: theta,
    hTE: H,
    ueTE: ue[m - 1],
    cdSkin,
    xTrans,
    xSep,
    hasLSB,
    bubbleBurst,
    separated,
  };
}

/**
 * Evaluate Squire-Young profile drag and viscous boundary-layer state for a 2D airfoil section
 * at a given angle of attack and chord Reynolds number.
 */
function solveAtAlpha({ alphaRad, camber, elevRad, isSandbox, layersAt, stepU, reynolds }) {
  const nHalf = 28;
  const customProfile = buildViscousProfile({
    nHalf,
    camber,
    elevRad,
    isSandbox,
    layersAt,
    stepU,
  });
  const geom = buildAirfoilPanels({
    nHalf,
    alphaRad,
    customProfile,
  });
  const flow = solveHessSmith(geom);
  const { upper, lower } = splitSurfacePaths(flow, alphaRad);
  const up = marchSurfaceBL(upper, reynolds);
  const lo = marchSurfaceBL(lower, reynolds);
  const suction = alphaRad >= 0 ? up : lo;

  // Squire-Young formula: Cd,p = 2 * sum(theta_TE * Ue_TE^((H_TE + 5) / 2))
  const cdUpper = 2 * up.thetaTE * Math.pow(clamp(up.ueTE, 0.55, 1.35), 0.5 * (Math.min(up.hTE, 2.8) + 5));
  const cdLower = 2 * lo.thetaTE * Math.pow(clamp(lo.ueTE, 0.55, 1.35), 0.5 * (Math.min(lo.hTE, 2.8) + 5));
  let cdProfile = cdUpper + cdLower;

  // Additional pressure-drag penalty if suction surface separated early or bubble burst
  if (suction.separated) {
    const sepExtent = clamp(1 - suction.xSep, 0, 1);
    cdProfile += (suction.bubbleBurst ? 0.035 : 0.018) * sepExtent;
  }

  const cdSkin = up.cdSkin + lo.cdSkin;
  return {
    cdProfile: clamp(cdProfile, 0.008, 0.24),
    cdSkin: clamp(cdSkin, 0.005, 0.12),
    cdPressure: Math.max(0, cdProfile - cdSkin),
    cl2d: flow.cl2d,
    hasLSB: suction.hasLSB,
    bubbleBurst: suction.bubbleBurst,
    separated: suction.separated,
    xTransUpper: up.xTrans,
    xTransLower: lo.xTrans,
    xSepUpper: suction.xSep,
  };
}

/**
 * Solve the 2D viscous boundary layer for a wing section at zero-AoA baseline and operating AoA.
 * Returns zero-lift section profile drag `cd0Section`, operating-AoA viscous state (LSB, separation),
 * and viscous stall-angle modifier for coupling with the 3D VLM solver.
 */
export function solveViscousSection({
  alphaRad,
  camber,
  elevRad,
  isSandbox,
  layersAt,
  stepU,
  reynolds,
}) {
  const zeroState = solveAtAlpha({
    alphaRad: 0,
    camber,
    elevRad,
    isSandbox,
    layersAt,
    stepU,
    reynolds,
  });

  const opState =
    Math.abs(alphaRad) < 0.005
      ? zeroState
      : solveAtAlpha({
          alphaRad,
          camber,
          elevRad,
          isSandbox,
          layersAt,
          stepU,
          reynolds,
        });

  // Viscous drag polar increment due to angle of attack (beyond inviscid induced drag)
  const viscousPolarDelta = Math.max(0, opState.cdProfile - zeroState.cdProfile);

  // Low-Re stall shift: bubble burst or very early separation lowers effective thin-wing stall angle slightly
  const stallShiftDeg = opState.bubbleBurst ? -2.2 : opState.separated && opState.xSepUpper < 0.65 ? -1.2 : 0;

  return {
    reynolds,
    cd0Section: zeroState.cdProfile,
    cdProfileAtAlpha: opState.cdProfile,
    cdSkinAtAlpha: opState.cdSkin,
    cdPressureAtAlpha: opState.cdPressure,
    viscousPolarDelta,
    cl2d: opState.cl2d,
    hasLSB: opState.hasLSB,
    bubbleBurst: opState.bubbleBurst,
    separated: opState.separated,
    xTransUpper: opState.xTransUpper,
    xTransLower: opState.xTransLower,
    xSepUpper: opState.xSepUpper,
    stallShiftDeg,
  };
}
