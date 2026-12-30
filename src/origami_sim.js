/**
 * Exact 2D/3D polygon-layer origami folding simulator, step-by-step SVG renderer,
 * and mathematical verifier. Every blueprint starts from the physical sheet
 * (A4 or US Letter, portrait or landscape), applies atomic folding/cutting operations,
 * projects all creases back onto the flat Master Crease Map, and preserves exact
 * edge-length isometry, area conservation, and step-to-step continuity.
 */

import { clamp } from './math.js?v=20261229-09';
import { DEG } from './config.js?v=20261229-09';

const EPS = 1e-4;
const MIN_FACE_AREA = 0.02; // mm^2; drop degenerate numerical slivers

export const FOLD_META = Object.freeze({
  fold_unfold: { label: 'Fold & Unfold',  dash: '6 4',     colorKey: 'primary' },
  valley:      { label: 'Valley Fold',    dash: '6 4',     colorKey: 'primary' },
  mountain:    { label: 'Mountain Fold',  dash: '9 3 2 3', colorKey: 'fail' },
  flip:        { label: 'Flip Over',      dash: '4 4',     colorKey: 'muted' },
  reverse:     { label: 'Inside Reverse', dash: '3 3',     colorKey: 'warn' },
  pleat:       { label: 'Z-Pleat',        dash: '7 3',     colorKey: 'flowAccent' },
  cut:         { label: 'Scissors Cut',   dash: '4 3',     colorKey: 'fail' },
  open:        { label: 'Open & Shape',   dash: '4 3',     colorKey: 'pass' },
  trim:        { label: 'Airfoil Trim',   dash: '4 3',     colorKey: 'pass' },
});

function aOrAnMm(val) {
  const n = Math.round(val);
  return ([8, 11, 18].includes(n) || (n >= 80 && n <= 89)) ? `an ${n} mm` : `a ${n} mm`;
}

function tiltPhrase(deg) {
  if (Math.abs(deg) < 0.05) return 'flat';
  return `${Math.abs(deg).toFixed(1)}° ${deg > 0 ? 'upward' : 'downward'} tilt`;
}

function polySignedArea(pts) {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
  }
  return 0.5 * sum;
}

function polyArea(pts) {
  return Math.abs(polySignedArea(pts));
}

function ensureCCW(pts) {
  return polySignedArea(pts) < 0 ? [...pts].reverse() : pts;
}

function dedupePoly(pts, sheetPts) {
  const outP = [];
  const outS = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const s = sheetPts[i];
    const prev = outP[outP.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > EPS) {
      outP.push([p[0], p[1]]);
      outS.push([s[0], s[1]]);
    }
  }
  if (outP.length >= 2) {
    const first = outP[0];
    const last = outP[outP.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= EPS) {
      outP.pop();
      outS.pop();
    }
  }
  return { pts: outP, sheetPts: outS };
}

function reflectPt(pt, p0, ux, uy) {
  const dx = pt[0] - p0[0];
  const dy = pt[1] - p0[1];
  const dot = dx * ux + dy * uy;
  const px = p0[0] + dot * ux;
  const py = p0[1] + dot * uy;
  return [2 * px - pt[0], 2 * py - pt[1]];
}

/**
 * Exact 2D affine mapping from folded polygon coordinates (x, y) to unfolded sheet coordinates (u, v).
 * Picks the largest-area vertex triple for best numerical conditioning.
 */
function ptsToSheet(face, pt) {
  const P = face.pts;
  const S = face.sheetPts;
  const n = P.length;
  let bi = 0;
  let bj = 1;
  let bk = 2;
  let bestDet = -1;
  for (let j = 1; j < n - 1; j++) {
    const d = Math.abs(
      (P[j][0] - P[0][0]) * (P[j + 1][1] - P[0][1]) -
      (P[j][1] - P[0][1]) * (P[j + 1][0] - P[0][0]),
    );
    if (d > bestDet) {
      bestDet = d;
      bj = j;
      bk = j + 1;
    }
  }
  const a = P[bi], b = P[bj], c = P[bk];
  const sa = S[bi], sb = S[bj], sc = S[bk];
  const m00 = b[0] - a[0], m01 = c[0] - a[0];
  const m10 = b[1] - a[1], m11 = c[1] - a[1];
  const det = m00 * m11 - m01 * m10;
  if (Math.abs(det) < 1e-10) return [sa[0], sa[1]];
  const rhsX = pt[0] - a[0];
  const rhsY = pt[1] - a[1];
  const s = (m11 * rhsX - m01 * rhsY) / det;
  const t = (-m10 * rhsX + m00 * rhsY) / det;
  return [
    sa[0] + s * (sb[0] - sa[0]) + t * (sc[0] - sa[0]),
    sa[1] + s * (sb[1] - sa[1]) + t * (sc[1] - sa[1]),
  ];
}

/** Exact Huzita-Hatori mapping from unfolded sheet coordinates (u, v) to folded face coordinates (x, y). */
function sheetToPts(face, uv) {
  return ptsToSheet({ pts: face.sheetPts, sheetPts: face.pts }, uv);
}

/**
 * Split a convex polygon (and its attached unfolded sheet UV polygon) along the infinite line
 * passing through p0 with unit normal (nx, ny). Positive side satisfies (P - p0) · n >= 0.
 */
function splitPolygonByLine(pts, sheetPts, p0, nx, ny) {
  const n = pts.length;
  const dists = pts.map((p) => (p[0] - p0[0]) * nx + (p[1] - p0[1]) * ny);
  const posP = [];
  const posS = [];
  const negP = [];
  const negS = [];
  const cuts = [];

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const di = dists[i];
    const dj = dists[j];
    const pi = pts[i], pj = pts[j];
    const si = sheetPts[i], sj = sheetPts[j];
    if (di >= -EPS) { posP.push(pi); posS.push(si); }
    if (di <= EPS) { negP.push(pi); negS.push(si); }
    if ((di > EPS && dj < -EPS) || (di < -EPS && dj > EPS)) {
      const t = di / (di - dj);
      const mp = [pi[0] + t * (pj[0] - pi[0]), pi[1] + t * (pj[1] - pi[1])];
      const ms = [si[0] + t * (sj[0] - si[0]), si[1] + t * (sj[1] - si[1])];
      posP.push(mp); posS.push(ms);
      negP.push(mp); negS.push(ms);
      cuts.push({ p: mp, s: ms });
    } else if (Math.abs(di) <= EPS) {
      cuts.push({ p: pi, s: si });
    }
  }

  let cutSeg = null;
  if (cuts.length >= 2) {
    let bestD = -1;
    for (let i = 0; i < cuts.length; i++) {
      for (let j = i + 1; j < cuts.length; j++) {
        const d = Math.hypot(cuts[j].p[0] - cuts[i].p[0], cuts[j].p[1] - cuts[i].p[1]);
        if (d > bestD) {
          bestD = d;
          cutSeg = { p1: cuts[i].p, p2: cuts[j].p, s1: cuts[i].s, s2: cuts[j].s, len: d };
        }
      }
    }
    if (bestD <= 0.5) cutSeg = null;
  }

  const dp = dedupePoly(posP, posS);
  const dn = dedupePoly(negP, negS);
  const posOk = dp.pts.length >= 3 && polyArea(dp.pts) >= MIN_FACE_AREA;
  const negOk = dn.pts.length >= 3 && polyArea(dn.pts) >= MIN_FACE_AREA;
  return {
    pos: posOk ? dp : null,
    neg: negOk ? dn : null,
    cutSeg,
  };
}

/** Clip segment [a, b] strictly inside a convex polygon (returns null if outside or < 0.4 mm). */
function clipSegmentToConvexPoly(a, b, poly) {
  const ccw = ensureCCW(poly);
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (let i = 0; i < ccw.length; i++) {
    const p = ccw[i];
    const q = ccw[(i + 1) % ccw.length];
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    // Inward normal for CCW polygon
    const nx = -ey;
    const ny = ex;
    const num = (a[0] - p[0]) * nx + (a[1] - p[1]) * ny;
    const den = dx * nx + dy * ny;
    if (Math.abs(den) < 1e-10) {
      if (num < -EPS) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) {
      if (t > t0) t0 = t;
    } else if (t < t1) {
      t1 = t;
    }
    if (t0 > t1 + 1e-9) return null;
  }
  if (t1 <= t0) return null;
  const p1 = [a[0] + t0 * dx, a[1] + t0 * dy];
  const p2 = [a[0] + t1 * dx, a[1] + t1 * dy];
  if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 0.4) return null;
  return [p1, p2];
}

/** Clip an infinite line (p0 -> p1) against matching faces and merge colinear intervals. */
function clipLineToFaces(faces, p0, p1, filterFn = null) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const L = Math.hypot(dx, dy);
  if (L < 1e-8) return [];
  const ux = dx / L;
  const uy = dy / L;
  const aFar = [p0[0] - ux * 1000, p0[1] - uy * 1000];
  const bFar = [p0[0] + ux * 1000, p0[1] + uy * 1000];

  const intervals = [];
  for (const f of faces) {
    if (filterFn && !filterFn(f)) continue;
    const seg = clipSegmentToConvexPoly(aFar, bFar, f.pts);
    if (!seg) continue;
    const tA = (seg[0][0] - p0[0]) * ux + (seg[0][1] - p0[1]) * uy;
    const tB = (seg[1][0] - p0[0]) * ux + (seg[1][1] - p0[1]) * uy;
    intervals.push([Math.min(tA, tB), Math.max(tA, tB)]);
  }
  if (!intervals.length) return [];
  intervals.sort((i1, i2) => i1[0] - i2[0]);
  const merged = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const cur = intervals[i];
    const last = merged[merged.length - 1];
    if (cur[0] <= last[1] + 0.35) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }
  return merged
    .filter(([tA, tB]) => tB - tA >= 0.5)
    .map(([tA, tB]) => [[p0[0] + ux * tA, p0[1] + uy * tA], [p0[0] + ux * tB, p0[1] + uy * tB]]);
}

function recordCrease(state, u1, v1, u2, v2, fold, step) {
  if (Math.hypot(u2 - u1, v2 - v1) < 0.8) return;
  const cu1 = clamp(u1, 0, state.W);
  const cv1 = clamp(v1, 0, state.H);
  const cu2 = clamp(u2, 0, state.W);
  const cv2 = clamp(v2, 0, state.H);
  // Deduplicate overlapping identical segments on stacked multi-layer folds
  for (const c of state.creases) {
    const sameDir =
      Math.hypot(c.u1 - cu1, c.v1 - cv1) < 0.8 && Math.hypot(c.u2 - cu2, c.v2 - cv2) < 0.8;
    const revDir =
      Math.hypot(c.u1 - cu2, c.v1 - cv2) < 0.8 && Math.hypot(c.u2 - cu1, c.v2 - cv1) < 0.8;
    if (sameDir || revDir) {
      if (fold === 'cut') c.fold = 'cut';
      if (c.step < step && fold !== 'cut') return;
      return;
    }
  }
  state.creases.push({ u1: cu1, v1: cv1, u2: cu2, v2: cv2, fold, step });
}

function invertPolarity(fold) {
  if (fold === 'valley') return 'mountain';
  if (fold === 'mountain') return 'valley';
  return fold;
}

function cloneFace(f) {
  return {
    pts: f.pts.map((p) => [p[0], p[1]]),
    sheetPts: f.sheetPts.map((s) => [s[0], s[1]]),
    side: f.side,
    z: f.z,
    group: f.group,
    subKind: f.subKind || null,
  };
}

function cloneFrontProfile(fp) {
  if (!fp) return null;
  return {
    halfSpanMm: fp.halfSpanMm,
    keelMm: fp.keelMm,
    dihedDeg: fp.dihedDeg,
    dorsalFinMm: fp.dorsalFinMm || 0,
    dorsalRidge: fp.dorsalRidge ? { ...fp.dorsalRidge } : null,
    winglets: fp.winglets ? { ...fp.winglets } : null,
  };
}

function cloneState(state) {
  return {
    W: state.W,
    H: state.H,
    viewMode: state.viewMode,
    faces: state.faces.map(cloneFace),
    creases: state.creases.map((c) => ({ ...c })),
    discardedAreaMm2: state.discardedAreaMm2,
    isFlatStep: state.isFlatStep,
    reflexEdges: state.reflexEdges ? state.reflexEdges.map((e) => ({ ...e })) : [],
    frontProfile: cloneFrontProfile(state.frontProfile),
    dorsalRidgeOverlay: state.dorsalRidgeOverlay ? { ...state.dorsalRidgeOverlay } : null,
  };
}

function makeInitialState(W, H) {
  const hw = W * 0.5;
  return {
    W,
    H,
    viewMode: 'flat',
    faces: [{
      pts: [[-hw, 0], [hw, 0], [hw, H], [-hw, H]],
      sheetPts: [[0, 0], [W, 0], [W, H], [0, H]],
      side: 'front',
      z: 0,
      group: 'body',
      subKind: null,
    }],
    creases: [],
    discardedAreaMm2: 0,
    isFlatStep: true,
    reflexEdges: [],
    frontProfile: null,
    dorsalRidgeOverlay: null,
  };
}

function applyFoldToState(state, p0, p1, moveSign, {
  fold = 'valley',
  recordFold = null,
  filterFn = null,
  tagMoved = null,
  step = 1,
  onlySplitCrossing = false,
}) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const L = Math.hypot(dx, dy);
  if (L < 1e-8) return [];
  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;

  const stay = [];
  const move = [];
  const creaseSegs = [];

  for (const f of state.faces) {
    if (filterFn && !filterFn(f)) {
      stay.push(f);
      continue;
    }
    const sp = splitPolygonByLine(f.pts, f.sheetPts, p0, nx, ny);
    const keepPart = moveSign > 0 ? sp.neg : sp.pos;
    const movePart = moveSign > 0 ? sp.pos : sp.neg;
    if (onlySplitCrossing && !keepPart) {
      stay.push(f);
      continue;
    }
    if (keepPart) {
      stay.push({ ...f, pts: keepPart.pts, sheetPts: keepPart.sheetPts });
    }
    if (movePart) {
      move.push({ ...f, pts: movePart.pts, sheetPts: movePart.sheetPts });
    }
    if (sp.cutSeg && (keepPart || movePart)) {
      const sheetPolarity = f.side === 'front' ? (recordFold || fold) : invertPolarity(recordFold || fold);
      recordCrease(state, sp.cutSeg.s1[0], sp.cutSeg.s1[1], sp.cutSeg.s2[0], sp.cutSeg.s2[1], sheetPolarity, step);
      creaseSegs.push([sp.cutSeg.p1, sp.cutSeg.p2]);
    }
  }

  if (!move.length) return creaseSegs;

  const maxStayZ = stay.length ? Math.max(...stay.map((f) => f.z)) : 0;
  const minStayZ = stay.length ? Math.min(...stay.map((f) => f.z)) : 0;
  const maxMoveZ = Math.max(...move.map((f) => f.z));
  const minMoveZ = Math.min(...move.map((f) => f.z));

  const folded = move.map((f) => ({
    pts: f.pts.map((pt) => reflectPt(pt, p0, ux, uy)).reverse(),
    sheetPts: [...f.sheetPts].reverse(),
    side: f.side === 'front' ? 'back' : 'front',
    z: fold === 'mountain'
      ? minStayZ - 1 - (f.z - minMoveZ)
      : maxStayZ + 1 + (maxMoveZ - f.z),
    group: tagMoved ? tagMoved : f.group,
    subKind: f.subKind || null,
  }));

  state.faces = [...stay, ...folded];
  return creaseSegs;
}

/** Split any matching face crossing x = 0 so symmetric left/right folds never double-fold across centerline. */
function splitFacesAtCenterline(state, filterFn = null) {
  const out = [];
  for (const f of state.faces) {
    if (filterFn && !filterFn(f)) {
      out.push(f);
      continue;
    }
    const sp = splitPolygonByLine(f.pts, f.sheetPts, [0, 0], 1, 0);
    if (sp.pos && sp.neg) {
      out.push({ ...f, pts: sp.pos.pts, sheetPts: sp.pos.sheetPts });
      out.push({ ...f, pts: sp.neg.pts, sheetPts: sp.neg.sheetPts });
    } else {
      out.push(f);
    }
  }
  state.faces = out;
}

/**
 * Push a step where the user folds along one or more lines, creases firmly, and unfolds flat.
 * Faces remain unmoved; true-polarity creases are written into state.creases.
 */
function opFoldUnfold(state, steps, lines, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const creaseLines = [];
  for (const ln of lines) {
    const segs = clipLineToFaces(state.faces, ln.p0, ln.p1, ln.filterFn || null);
    for (const [a, b] of segs) {
      creaseLines.push({ p1: a, p2: b, fold: ln.fold || 'valley' });
      for (const f of state.faces) {
        if (ln.filterFn && !ln.filterFn(f)) continue;
        const fSeg = clipSegmentToConvexPoly(a, b, f.pts);
        if (!fSeg) continue;
        const s1 = ptsToSheet(f, fSeg[0]);
        const s2 = ptsToSheet(f, fSeg[1]);
        const polarity = f.side === 'front' ? (ln.fold || 'valley') : invertPolarity(ln.fold || 'valley');
        recordCrease(state, s1[0], s1[1], s2[0], s2[1], polarity, step);
      }
    }
  }
  const afterState = cloneState(state);
  steps.push({
    step,
    kind: meta.kind,
    action: 'fold_unfold',
    title: meta.title,
    instruction: meta.instruction,
    landmark: meta.landmark,
    fold: 'fold_unfold',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: creaseLines,
      arrows: meta.arrows || [],
      cuts: [],
      labels: meta.labels || [],
    },
  });
}

function opSymmetricFold(state, steps, p0R, p1R, moveSignR, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const p0L = [-p0R[0], p0R[1]];
  const p1L = [-p1R[0], p1R[1]];
  const moveSignL = -moveSignR;

  const creaseLines = [];
  for (const [a, b] of clipLineToFaces(beforeState.faces, p0R, p1R, meta.filterFn || null)) {
    creaseLines.push({ p1: a, p2: b, fold: meta.fold || 'valley' });
  }
  for (const [a, b] of clipLineToFaces(beforeState.faces, p0L, p1L, meta.filterFn || null)) {
    creaseLines.push({ p1: a, p2: b, fold: meta.fold || 'valley' });
  }

  splitFacesAtCenterline(state, meta.filterFn || null);
  const rightOnly = (f) => {
    if (meta.filterFn && !meta.filterFn(f)) return false;
    const cx = f.pts.reduce((s, p) => s + p[0], 0) / f.pts.length;
    return cx >= -EPS;
  };
  const leftOnly = (f) => {
    if (meta.filterFn && !meta.filterFn(f)) return false;
    const cx = f.pts.reduce((s, p) => s + p[0], 0) / f.pts.length;
    return cx <= EPS;
  };
  applyFoldToState(state, p0R, p1R, moveSignR, {
    fold: meta.fold || 'valley',
    filterFn: rightOnly,
    tagMoved: meta.tagMoved || null,
    step,
  });
  applyFoldToState(state, p0L, p1L, moveSignL, {
    fold: meta.fold || 'valley',
    filterFn: leftOnly,
    tagMoved: meta.tagMoved || null,
    step,
  });

  const afterState = cloneState(state);
  steps.push({
    step,
    kind: meta.kind,
    action: meta.fold || 'valley',
    title: meta.title,
    instruction: meta.instruction,
    landmark: meta.landmark,
    fold: meta.fold || 'valley',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: creaseLines,
      arrows: meta.arrows || [],
      cuts: [],
      labels: meta.labels || [],
    },
  });
}

function opSingleFold(state, steps, p0, p1, moveSign, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const creaseLines = clipLineToFaces(beforeState.faces, p0, p1, meta.filterFn || null)
    .map(([a, b]) => ({ p1: a, p2: b, fold: meta.fold || 'valley' }));

  applyFoldToState(state, p0, p1, moveSign, {
    fold: meta.fold || 'valley',
    recordFold: meta.recordFold || null,
    filterFn: meta.filterFn || null,
    tagMoved: meta.tagMoved || null,
    step,
  });

  const afterState = cloneState(state);
  steps.push({
    step,
    kind: meta.kind,
    action: meta.fold || 'valley',
    title: meta.title,
    instruction: meta.instruction,
    landmark: meta.landmark,
    fold: meta.fold || 'valley',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: creaseLines,
      arrows: meta.arrows || [],
      cuts: [],
      labels: meta.labels || [],
    },
  });
}

function opFlipOver(state, steps, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  state.faces = state.faces.map((f) => ({
    pts: f.pts.map((p) => [-p[0], p[1]]).reverse(),
    sheetPts: [...f.sheetPts].reverse(),
    side: f.side === 'front' ? 'back' : 'front',
    z: -f.z,
    group: f.group,
    subKind: f.subKind || null,
  }));
  const afterState = cloneState(state);
  const ys = beforeState.faces.flatMap((f) => f.pts.map((p) => p[1]));
  const xs = beforeState.faces.flatMap((f) => f.pts.map((p) => p[0]));
  const yMid = 0.5 * (Math.min(...ys) + Math.max(...ys));
  const wSpan = Math.max(...xs) - Math.min(...xs);
  steps.push({
    step,
    kind: 'flip',
    action: 'flip',
    title: meta.title || 'Flip Over',
    instruction: meta.instruction || 'Flip the entire folded sheet over left-to-right so the smooth underside faces up.',
    landmark: meta.landmark || 'flip left-to-right',
    fold: 'flip',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: [],
      arrows: [{ kind: 'flip', x: 0, y: yMid, r: clamp(wSpan * 0.14, 18, 30) }],
      cuts: [],
      labels: [],
    },
  });
}

function opFoldInHalf(state, steps, { fold = 'mountain', title, instruction, landmark }) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const creaseLines = clipLineToFaces(beforeState.faces, [0, -100], [0, state.H + 100])
    .map(([a, b]) => ({ p1: a, p2: b, fold }));

  // Fold left half (x < 0 -> moveSign +1 for downward line 0,0 -> 0,H) onto right half (x >= 0)
  applyFoldToState(state, [0, 0], [0, state.H], 1, { fold, step });
  state.viewMode = 'half_side';
  const afterState = cloneState(state);

  const ys = beforeState.faces.flatMap((f) => f.pts.map((p) => p[1]));
  const yMid = 0.5 * (Math.min(...ys) + Math.max(...ys));
  const xs = beforeState.faces.flatMap((f) => f.pts.map((p) => p[0]));
  const xSpan = Math.max(...xs) - Math.min(...xs);

  steps.push({
    step,
    kind: 'halve',
    action: fold,
    title,
    instruction,
    landmark,
    fold,
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: creaseLines,
      arrows: [{
        kind: fold === 'mountain' ? 'mountain' : 'valley',
        from: [-xSpan * 0.34, yMid],
        ctrl: [0, yMid - 24],
        to: [xSpan * 0.28, yMid],
      }],
      cuts: [],
      labels: [],
    },
  });
}

/**
 * Inside-reverse-fold the aft-bottom spine corner (0, yTail) diagonally across
 * (0, ySpineStart) -> (xTailBase, yTail) so the vertical dorsal fin rises above the fuselage.
 */
function opInsideReverseTailFin(state, steps, ySpineStart, xTailBase, yTail, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const p0 = [0, ySpineStart];
  const p1 = [xTailBase, yTail];
  const creaseLines = clipLineToFaces(beforeState.faces, p0, p1)
    .map(([a, b]) => ({ p1: a, p2: b, fold: 'reverse' }));

  // Line p0 -> p1 goes down-right (+dx, +dy); normal = (-dy, +dx) -> point (0, yTail) has d > 0 (moveSign = +1)
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const L = Math.hypot(dx, dy);
  const ux = dx / L;
  const uy = dy / L;
  const nx = -uy;
  const ny = ux;

  const stay = [];
  const finMoved = [];
  for (const f of state.faces) {
    const sp = splitPolygonByLine(f.pts, f.sheetPts, p0, nx, ny);
    if (sp.neg) stay.push({ ...f, pts: sp.neg.pts, sheetPts: sp.neg.sheetPts });
    if (sp.pos) {
      finMoved.push({
        pts: sp.pos.pts.map((pt) => reflectPt(pt, p0, ux, uy)).reverse(),
        sheetPts: [...sp.pos.sheetPts].reverse(),
        side: f.side === 'front' ? 'back' : 'front',
        z: 0.5 + f.z * 0.01,
        group: 'dorsal_fin',
        subKind: 'dorsal_fin',
      });
    }
    if (sp.cutSeg) {
      recordCrease(state, sp.cutSeg.s1[0], sp.cutSeg.s1[1], sp.cutSeg.s2[0], sp.cutSeg.s2[1], 'reverse', step);
    }
  }
  const maxStayZ = stay.length ? Math.max(...stay.map((f) => f.z)) : 0;
  finMoved.forEach((f, idx) => { f.z = maxStayZ + 0.5 + idx * 0.01; });
  state.faces = [...stay, ...finMoved];

  const afterState = cloneState(state);
  const finTip = reflectPt([0, yTail], p0, ux, uy);
  steps.push({
    step,
    kind: 'reverse_fin',
    action: 'reverse',
    title: meta.title,
    instruction: meta.instruction,
    landmark: meta.landmark,
    fold: 'reverse',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: creaseLines,
      arrows: [{
        kind: 'reverse',
        from: [3, yTail - 4],
        ctrl: [xTailBase * 0.55, yTail - 16],
        to: [finTip[0], finTip[1]],
      }],
      cuts: [],
      labels: [],
    },
  });
}

/**
 * Fold wing faces across the vertical keel crease x = keelMm on a half_side folded sheet.
 * Leaves dorsal_fin (if already reverse-folded) and keel (x <= keelMm) untouched.
 */
function opFoldWingsDown(state, steps, keelMm, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const yPts = beforeState.faces.flatMap((f) => f.pts.map((p) => p[1]));
  const yTop = Math.min(...yPts) - 10;
  const yBot = Math.max(...yPts) + 10;

  const filterFn = (f) => f.group !== 'dorsal_fin';
  const creaseLines = clipLineToFaces(beforeState.faces, [keelMm, yTop], [keelMm, yBot], filterFn)
    .map(([a, b]) => ({ p1: a, p2: b, fold: 'valley' }));

  // Vertical line pointing down (keelMm, yTop) -> (keelMm, yBot): right side (x > keelMm) has d < 0 (moveSign = -1)
  applyFoldToState(state, [keelMm, yTop], [keelMm, yBot], -1, {
    fold: 'valley',
    filterFn,
    tagMoved: 'wing',
    step,
  });

  const afterState = cloneState(state);
  const yMid = 0.5 * (Math.min(...yPts) + Math.max(...yPts));
  const xs = beforeState.faces.filter(filterFn).flatMap((f) => f.pts.map((p) => p[0]));
  const xMax = Math.max(...xs);

  steps.push({
    step,
    kind: 'wings',
    action: 'valley',
    title: meta.title,
    instruction: meta.instruction,
    landmark: meta.landmark,
    fold: 'valley',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: creaseLines,
      arrows: [{
        kind: 'valley',
        from: [Math.min(xMax - 6, keelMm + (xMax - keelMm) * 0.72), yMid],
        ctrl: [keelMm, yMid - 18],
        to: [Math.max(keelMm - (xMax - keelMm) * 0.65, -state.W * 0.48), yMid],
      }],
      cuts: [],
      labels: [],
    },
  });
}

/** Clip one face polygon against a single CCW convex polygon; returns clipped face or null. */
function clipFaceToConvexPoly(face, ccwPoly) {
  let curP = face.pts;
  let curS = face.sheetPts;
  for (let i = 0; i < ccwPoly.length; i++) {
    const a = ccwPoly[i];
    const b = ccwPoly[(i + 1) % ccwPoly.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-8) continue;
    const nx = -ey / len;
    const ny = ex / len;
    const sp = splitPolygonByLine(curP, curS, a, nx, ny);
    if (!sp.pos) return null;
    curP = sp.pos.pts;
    curS = sp.pos.sheetPts;
  }
  return { ...face, pts: curP, sheetPts: curS };
}

/**
 * Cut a stacked half_side aircraft by keeping the disjoint union of convex polygons `keptRegions`
 * (each tagged with `{ poly, group }`). Records exact discarded paper area and projects symmetric
 * cut lines onto BOTH halves of the unfolded Master Crease Map.
 */
function opCutHalfRegions(state, steps, keptRegions, cutGuidePolylines, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);

  const areaBefore = beforeState.faces.reduce((s, f) => s + polyArea(f.pts), 0);
  const newFaces = [];
  for (const f of beforeState.faces) {
    if (meta.skipGroups && meta.skipGroups.includes(f.group)) {
      newFaces.push(cloneFace(f));
      continue;
    }
    for (const reg of keptRegions) {
      if (reg.matchGroup && !reg.matchGroup(f)) continue;
      const ccw = ensureCCW(reg.poly);
      const clipped = clipFaceToConvexPoly(f, ccw);
      if (clipped) {
        clipped.group = reg.group || f.group;
        clipped.subKind = reg.subKind || f.subKind || null;
        newFaces.push(clipped);
      }
    }
  }
  const areaAfter = newFaces.reduce((s, f) => s + polyArea(f.pts), 0);
  const cutDelta = Math.max(0, areaBefore - areaAfter);
  state.discardedAreaMm2 += cutDelta;

  // Project each scissor cut segment back onto the unfolded sheet for every face it crosses
  const cuts = [];
  for (const pl of cutGuidePolylines) {
    for (let i = 0; i < pl.length - 1; i++) {
      const a = pl[i];
      const b = pl[i + 1];
      cuts.push({ p1: a, p2: b });
      for (const f of beforeState.faces) {
        if (meta.skipGroups && meta.skipGroups.includes(f.group)) continue;
        const seg = clipSegmentToConvexPoly(a, b, f.pts);
        if (!seg) continue;
        const s1 = ptsToSheet(f, seg[0]);
        const s2 = ptsToSheet(f, seg[1]);
        recordCrease(state, s1[0], s1[1], s2[0], s2[1], 'cut', step);
      }
    }
  }

  state.faces = newFaces;
  const afterState = cloneState(state);
  steps.push({
    step,
    kind: meta.kind || 'cut',
    action: 'cut',
    title: meta.title,
    instruction: meta.instruction,
    landmark: meta.landmark,
    fold: 'cut',
    tools: ['Scissors'],
    beforeState,
    afterState,
    guides: {
      lines: [],
      arrows: [],
      cuts,
      labels: meta.labels || [],
    },
  });
}

/**
 * Unfold a half_side folded sheet (x >= 0, optional dorsal_fin, keel x in [0, keelMm],
 * and wing faces folded left across x = keelMm or still extending right) into a symmetrical
 * top-down 3D-opened aircraft view (`viewMode = 'opened_top'`).
 */
function buildOpenedTopFacesFromHalf(halfState, keelMm, { dihedDeg = 0, wingsAlreadyFoldedDown = true }) {
  const cosD = Math.cos(dihedDeg * DEG);
  const out = [];
  const rightWingFaces = [];
  let keelMinY = Infinity;
  let keelMaxY = -Infinity;
  let keelSheetPts = null;

  for (const f of halfState.faces) {
    if (f.group === 'dorsal_fin') {
      // Narrow vertical tail fin along centerline spine x = 0
      const ys = f.pts.map((p) => p[1]);
      const yMin = Math.min(...ys);
      const yMax = Math.max(...ys);
      out.push({
        pts: [[-2.0, yMin], [2.0, yMin], [2.0, yMax], [-2.0, yMax]],
        sheetPts: [f.sheetPts[0], f.sheetPts[1] || f.sheetPts[0], f.sheetPts[2] || f.sheetPts[0], f.sheetPts[3] || f.sheetPts[0]],
        side: 'back',
        z: 50,
        group: 'dorsal_fin',
        subKind: 'dorsal_fin',
      });
      continue;
    }

    // Bring wing & inboard V-tail tab faces back out to x >= keelMm if they were folded down across x = keelMm
    let pts = f.pts;
    let side = f.side;
    if (wingsAlreadyFoldedDown && (f.group === 'wing' || f.group === 'vtail_tab')) {
      pts = f.pts.map((p) => reflectPt(p, [keelMm, 0], 0, 1)).reverse();
      side = f.side === 'front' ? 'back' : 'front';
    }

    // Clip to wing portion x >= keelMm (collect keel bounds separately for one tapered ridge)
    if (keelMm > 0.5) {
      const sp = splitPolygonByLine(pts, f.sheetPts, [keelMm, 0], 1, 0);
      if (sp.pos) {
        rightWingFaces.push({ ...f, pts: sp.pos.pts, sheetPts: sp.pos.sheetPts, side });
      }
      if (sp.neg && f.group !== 'wing' && f.group !== 'vtail_tab') {
        for (const p of sp.neg.pts) {
          if (p[1] < keelMinY) keelMinY = p[1];
          if (p[1] > keelMaxY) keelMaxY = p[1];
        }
        if (!keelSheetPts) keelSheetPts = sp.neg.sheetPts;
      }
    } else {
      rightWingFaces.push({ ...f, pts, sheetPts: f.sheetPts, side });
    }
  }

  let wingMinY = Infinity;
  for (const rf of rightWingFaces) {
    for (const p of rf.pts) {
      if (p[1] < wingMinY) wingMinY = p[1];
    }
  }

  if (keelMinY < Infinity && keelMaxY > keelMinY + 0.5) {
    const s0 = keelSheetPts?.[0] || [0, keelMinY];
    if (Number.isFinite(wingMinY) && wingMinY > keelMinY + 2) {
      out.push({
        pts: [[0, keelMinY], [1.8, wingMinY], [1.8, keelMaxY], [-1.8, keelMaxY], [-1.8, wingMinY]],
        sheetPts: [s0, s0, s0, s0, s0],
        side: 'back',
        z: -10,
        group: 'keel',
        subKind: 'keel',
      });
    } else {
      out.push({
        pts: [[-1.6, keelMinY], [1.6, keelMinY], [1.6, keelMaxY], [-1.6, keelMaxY]],
        sheetPts: [s0, s0, s0, s0],
        side: 'back',
        z: -10,
        group: 'keel',
        subKind: 'keel',
      });
    }
  }

  for (const rf of rightWingFaces) {
    const rPts = rf.pts.map((p) => [(p[0] - keelMm) * cosD, p[1]]);
    const lPts = rf.pts.map((p) => [-(p[0] - keelMm) * cosD, p[1]]).reverse();
    out.push({
      pts: rPts,
      sheetPts: rf.sheetPts.map((s) => [s[0], s[1]]),
      side: rf.side,
      z: rf.z,
      group: rf.group,
      subKind: rf.subKind || null,
    });
    out.push({
      pts: lPts,
      sheetPts: [...rf.sheetPts].reverse().map((s) => [s[0], s[1]]),
      side: rf.side,
      z: rf.z,
      group: rf.group,
      subKind: rf.subKind || null,
    });
  }

  return out;
}

function opOpenWings(state, steps, keelMm, opts, meta) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  state.viewMode = 'opened_top';
  state.isFlatStep = false;
  state.faces = buildOpenedTopFacesFromHalf(beforeState, keelMm, opts);

  const afterXs = state.faces.flatMap((f) => f.pts.map((p) => p[0]));
  const halfSpanAfter = Math.max(20, ...afterXs.map(Math.abs));
  const finFacesBefore = beforeState.faces.filter((f) => f.group === 'dorsal_fin');
  const finMaxX = finFacesBefore.length ? Math.max(...finFacesBefore.flatMap((f) => f.pts.map((p) => p[0]))) : 0;
  const dorsalFinMm = opts.dorsalFinMm ?? (finMaxX > keelMm + 2 ? clamp(finMaxX - keelMm, 22, 42) : 0);
  state.frontProfile = {
    halfSpanMm: halfSpanAfter,
    keelMm: Math.max(0, keelMm),
    dihedDeg: opts.dihedDeg || 0,
    dorsalFinMm,
    dorsalRidge: null,
    winglets: null,
  };

  const afterState = cloneState(state);
  const xs = afterState.faces.flatMap((f) => f.pts.map((p) => p[0]));
  const ys = afterState.faces.flatMap((f) => f.pts.map((p) => p[1]));
  const yMid = 0.5 * (Math.min(...ys) + Math.max(...ys));
  const xSpan = Math.max(...xs) - Math.min(...xs);
  steps.push({
    step,
    kind: meta.kind || 'open',
    action: 'open',
    title: meta.title,
    instruction: meta.instruction.replace('{span}', String(Math.round(halfSpanAfter * 2))),
    landmark: meta.landmark.replace('{span}', String(Math.round(halfSpanAfter * 2))),
    fold: 'open',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: meta.guideLines || [],
      arrows: meta.arrows || [
        { kind: 'open', from: [-xSpan * 0.14, yMid], ctrl: [-xSpan * 0.28, yMid - 14], to: [-xSpan * 0.42, yMid] },
        { kind: 'open', from: [xSpan * 0.14, yMid], ctrl: [xSpan * 0.28, yMid - 14], to: [xSpan * 0.42, yMid] },
      ],
      cuts: [],
      labels: meta.labels || [],
    },
  });
}

function opWingletOrPleatStep(state, steps, { xFoldR, yTop, yBot, heightMm, cantDeg, isPleat, pleatStyle = 'nacelle', isInboard, hingeR = null, title, instruction, landmark, kind }) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  // Clip pleat / payload_box strips to the actual folded wing leading edge at x = xFoldR
  let effYTop = yTop;
  if (isPleat) {
    let wingMinYAtFold = Infinity;
    for (const f of beforeState.faces) {
      if (f.group === 'dorsal_fin' || f.group === 'keel' || f.group === 'winglet') continue;
      for (let i = 0; i < f.pts.length; i++) {
        const a = f.pts[i];
        const b = f.pts[(i + 1) % f.pts.length];
        if ((a[0] <= xFoldR && b[0] >= xFoldR) || (b[0] <= xFoldR && a[0] >= xFoldR)) {
          const dx = b[0] - a[0];
          const t = Math.abs(dx) > 1e-5 ? (xFoldR - a[0]) / dx : 0;
          const wy = a[1] + t * (b[1] - a[1]);
          if (wy < wingMinYAtFold) wingMinYAtFold = wy;
        }
      }
    }
    if (Number.isFinite(wingMinYAtFold)) {
      effYTop = Math.max(yTop, wingMinYAtFold + 2);
    }
  }
  const hingeL = hingeR ? [[-hingeR[0][0], hingeR[0][1]], [-hingeR[1][0], hingeR[1][1]]] : null;
  const guideLines = isInboard && hingeR
    ? [
        { p1: hingeR[0], p2: hingeR[1], fold: 'valley' },
        { p1: hingeL[0], p2: hingeL[1], fold: 'valley' },
      ]
    : [
        { p1: [xFoldR, effYTop], p2: [xFoldR, yBot], fold: isPleat ? 'pleat' : 'valley' },
        { p1: [-xFoldR, effYTop], p2: [-xFoldR, yBot], fold: isPleat ? 'pleat' : 'valley' },
      ];

  // Record corresponding crease lines onto the unfolded sheet via exact face mapping
  if (isInboard && hingeR) {
    for (const [h0, h1] of [hingeR, hingeL]) {
      for (const f of beforeState.faces) {
        if (f.group !== 'vtail_tab' && f.group !== 'wing') continue;
        const fSeg = clipSegmentToConvexPoly(h0, h1, f.pts);
        if (!fSeg) continue;
        const s1 = ptsToSheet(f, fSeg[0]);
        const s2 = ptsToSheet(f, fSeg[1]);
        recordCrease(state, s1[0], s1[1], s2[0], s2[1], 'valley', step);
      }
    }
  } else {
    for (const xSide of [xFoldR, -xFoldR]) {
      const segs = clipLineToFaces(beforeState.faces, [xSide, effYTop], [xSide, yBot], (f) => f.group !== 'dorsal_fin' && f.group !== 'keel');
      for (const [a, b] of segs) {
        for (const f of beforeState.faces) {
          if (f.group === 'dorsal_fin' || f.group === 'keel') continue;
          const fSeg = clipSegmentToConvexPoly(a, b, f.pts);
          if (!fSeg) continue;
          const s1 = ptsToSheet(f, fSeg[0]);
          const s2 = ptsToSheet(f, fSeg[1]);
          recordCrease(state, s1[0], s1[1], s2[0], s2[1], isPleat ? 'mountain' : 'valley', step);
        }
      }
    }
  }

  // Transform outer panel, mid-wing Z-pleat / payload box, or real cut-out inboard V-tail tab
  const cantDx = clamp(Math.sin(cantDeg * DEG) * heightMm * 0.45, -7, 7);
  const nextFaces = [];
  let arrows = null;
  if (isPleat) {
    // Mid-wing Z-pleat or dorsal payload-bay box consumes exactly 2 * heightMm of spanwise paper per side.
    const pleatConsume = 2 * heightMm;
    for (const f of beforeState.faces) {
      if (f.group === 'dorsal_fin' || f.group === 'keel') {
        nextFaces.push(cloneFace(f));
        continue;
      }
      const spR = splitPolygonByLine(f.pts, f.sheetPts, [xFoldR, 0], 1, 0);
      if (spR.pos) {
        const shiftedPts = spR.pos.pts.map((pt) => [Math.max(xFoldR, pt[0] - pleatConsume), pt[1]]);
        if (polyArea(shiftedPts) >= MIN_FACE_AREA) {
          nextFaces.push({ ...f, pts: shiftedPts, sheetPts: spR.pos.sheetPts });
        }
      }
      if (spR.neg) {
        const spL = splitPolygonByLine(spR.neg.pts, spR.neg.sheetPts, [-xFoldR, 0], -1, 0);
        if (spL.neg) nextFaces.push({ ...f, pts: spL.neg.pts, sheetPts: spL.neg.sheetPts });
        if (spL.pos) {
          const shiftedLPts = spL.pos.pts.map((pt) => [Math.min(-xFoldR, pt[0] + pleatConsume), pt[1]]);
          if (polyArea(shiftedLPts) >= MIN_FACE_AREA) {
            nextFaces.push({ ...f, pts: shiftedLPts, sheetPts: spL.pos.sheetPts });
          }
        }
      }
    }
    const stripW = pleatStyle === 'payload_box' ? 2.6 : Math.max(3.6, Math.abs(cantDx) + 2.8);
    const subKind = pleatStyle === 'payload_box' ? 'payload_box' : 'z_pleat';
    nextFaces.push({
      pts: [[xFoldR, effYTop], [xFoldR + cantDx - stripW * 0.5, effYTop + 6], [xFoldR + cantDx - stripW * 0.5, yBot], [xFoldR, yBot]],
      sheetPts: [[xFoldR, effYTop], [xFoldR + 2.6, effYTop + 6], [xFoldR + 2.6, yBot], [xFoldR, yBot]],
      side: 'back',
      z: 65,
      group: 'winglet',
      subKind,
    });
    nextFaces.push({
      pts: [[-xFoldR, effYTop], [-xFoldR - cantDx + stripW * 0.5, effYTop + 6], [-xFoldR - cantDx + stripW * 0.5, yBot], [-xFoldR, yBot]],
      sheetPts: [[-xFoldR, effYTop], [-xFoldR - 2.6, effYTop + 6], [-xFoldR - 2.6, yBot], [-xFoldR, yBot]],
      side: 'back',
      z: 65,
      group: 'winglet',
      subKind,
    });
  } else if (isInboard) {
    const perpScale = Math.max(0.35, Math.abs(Math.sin(cantDeg * DEG)));
    let sampleR = null;
    let sampleL = null;
    for (const f of beforeState.faces) {
      if (f.group !== 'vtail_tab' || !hingeR) {
        nextFaces.push(cloneFace(f));
        continue;
      }
      const cx = f.pts.reduce((s, p) => s + p[0], 0) / f.pts.length;
      const isRight = cx >= 0;
      const [h0, h1] = isRight ? hingeR : hingeL;
      const dx = h1[0] - h0[0];
      const dy = h1[1] - h0[1];
      const hLen = Math.hypot(dx, dy);
      if (hLen < 1e-6) {
        nextFaces.push(cloneFace(f));
        continue;
      }
      const ux = dx / hLen;
      const uy = dy / hLen;
      const nx = -uy;
      const ny = ux;
      const foldedPts = f.pts.map((pt) => {
        const rx = pt[0] - h0[0];
        const ry = pt[1] - h0[1];
        const par = rx * ux + ry * uy;
        const perp = (rx * nx + ry * ny) * perpScale;
        return [h0[0] + par * ux + perp * nx, h0[1] + par * uy + perp * ny];
      });
      if (isRight && !sampleR) {
        let best = f.pts[0], bestD = -1;
        for (const pt of f.pts) {
          const d = Math.abs((pt[0] - h0[0]) * nx + (pt[1] - h0[1]) * ny);
          if (d > bestD) { bestD = d; best = pt; }
        }
        sampleR = { from: best, to: [0.5 * (h0[0] + h1[0]), 0.5 * (h0[1] + h1[1])] };
      } else if (!isRight && !sampleL) {
        let best = f.pts[0], bestD = -1;
        for (const pt of f.pts) {
          const d = Math.abs((pt[0] - h0[0]) * nx + (pt[1] - h0[1]) * ny);
          if (d > bestD) { bestD = d; best = pt; }
        }
        sampleL = { from: best, to: [0.5 * (h0[0] + h1[0]), 0.5 * (h0[1] + h1[1])] };
      }
      nextFaces.push({
        ...f,
        pts: foldedPts,
        side: 'back',
        z: 65,
        group: 'winglet',
        subKind: 'inboard_vtail',
      });
    }
    if (sampleR && sampleL) {
      const makeOutwardArrow = (sample, sideSign) => {
        const dx = sample.from[0] - sample.to[0];
        const dy = sample.from[1] - sample.to[1];
        const d = Math.hypot(dx, dy);
        if (d < 28 || dy > 0.45 * d) {
          const fx = sample.to[0] + sideSign * 44;
          const fy = sample.to[1] - 12;
          return {
            kind: 'valley',
            from: [fx, fy],
            ctrl: [sample.to[0] + sideSign * 22, sample.to[1] - 26],
            to: sample.to,
          };
        }
        return {
          kind: 'valley',
          from: sample.from,
          ctrl: [0.5 * (sample.from[0] + sample.to[0]), Math.min(sample.from[1], sample.to[1]) - 10],
          to: sample.to,
        };
      };
      arrows = [
        makeOutwardArrow(sampleR, 1),
        makeOutwardArrow(sampleL, -1),
      ];
    }
  } else {
    // Wingtip winglets fold straight up along x = ±xFoldR
    for (const f of beforeState.faces) {
      if (f.group === 'dorsal_fin' || f.group === 'keel') {
        nextFaces.push(cloneFace(f));
        continue;
      }
      const spR = splitPolygonByLine(f.pts, f.sheetPts, [xFoldR, 0], 1, 0);
      if (spR.pos) {
        // Outer right tip becomes vertical strip
        const ys = spR.pos.pts.map((p) => p[1]);
        const tipX = xFoldR + Math.max(2.2, cantDx);
        nextFaces.push({
          pts: [[xFoldR, Math.min(...ys)], [tipX, Math.min(...ys) + 3], [tipX, Math.max(...ys)], [xFoldR, Math.max(...ys)]],
          sheetPts: spR.pos.sheetPts,
          side: 'back',
          z: 62,
          group: 'winglet',
          subKind: 'tip_winglet',
        });
        if (spR.neg) {
          const spL = splitPolygonByLine(spR.neg.pts, spR.neg.sheetPts, [-xFoldR, 0], -1, 0);
          if (spL.neg) nextFaces.push({ ...f, pts: spL.neg.pts, sheetPts: spL.neg.sheetPts });
          if (spL.pos) {
            const lys = spL.pos.pts.map((p) => p[1]);
            const lTipX = -xFoldR - Math.max(2.2, cantDx);
            nextFaces.push({
              pts: [[-xFoldR, Math.min(...lys)], [lTipX, Math.min(...lys) + 3], [lTipX, Math.max(...lys)], [-xFoldR, Math.max(...lys)]],
              sheetPts: spL.pos.sheetPts,
              side: 'back',
              z: 62,
              group: 'winglet',
              subKind: 'tip_winglet',
            });
          }
        }
      } else {
        const spL = splitPolygonByLine(f.pts, f.sheetPts, [-xFoldR, 0], -1, 0);
        if (spL.neg) nextFaces.push({ ...f, pts: spL.neg.pts, sheetPts: spL.neg.sheetPts });
        if (spL.pos) {
          const lys = spL.pos.pts.map((p) => p[1]);
          const lTipX = -xFoldR - Math.max(2.2, cantDx);
          nextFaces.push({
            pts: [[-xFoldR, Math.min(...lys)], [lTipX, Math.min(...lys) + 3], [lTipX, Math.max(...lys)], [-xFoldR, Math.max(...lys)]],
            sheetPts: spL.pos.sheetPts,
            side: 'back',
            z: 62,
            group: 'winglet',
            subKind: 'tip_winglet',
          });
        }
      }
    }
  }
  state.faces = nextFaces;
  if (state.frontProfile) {
    const postHalfSpan = Math.max(20, ...state.faces.flatMap((f) => f.pts.map((p) => Math.abs(p[0]))));
    if (isPleat && pleatStyle === 'payload_box') {
      state.frontProfile.dorsalRidge = { halfW: xFoldR, heightMm, style: 'box' };
      state.frontProfile.halfSpanMm = postHalfSpan;
    } else if (isPleat) {
      state.frontProfile.winglets = { kind: 'pleat', xMm: xFoldR, heightMm, cantDeg };
      state.frontProfile.halfSpanMm = postHalfSpan;
    } else if (isInboard) {
      state.frontProfile.winglets = { kind: 'inboard', xMm: xFoldR, heightMm, cantDeg };
    } else {
      state.frontProfile.winglets = { kind: 'tip', xMm: xFoldR, heightMm, cantDeg };
      state.frontProfile.halfSpanMm = xFoldR;
    }
  }
  const afterState = cloneState(state);
  const ym = 0.5 * (yTop + yBot);
  const frontAction = isPleat
    ? (pleatStyle === 'payload_box'
        ? { kind: 'payload_box', halfW: xFoldR, heightMm }
        : { kind: 'pleat', xMm: xFoldR, heightMm })
    : isInboard
      ? { kind: 'inboard', xMm: xFoldR, heightMm, cantDeg }
      : { kind: 'tip', xMm: xFoldR, heightMm };
  const arrowKind = isPleat ? 'pleat' : 'valley';
  const arrowOut = isPleat ? 32 : 30;
  steps.push({
    step,
    kind: kind || (isPleat ? 'pleat' : 'winglets'),
    action: isPleat ? 'pleat' : 'valley',
    title,
    instruction,
    landmark,
    fold: isPleat ? 'pleat' : 'valley',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: guideLines,
      arrows: arrows || [
        { kind: arrowKind, from: [xFoldR + arrowOut, ym + 4], ctrl: [xFoldR + arrowOut * 0.45, ym - 15], to: [xFoldR - 3, ym] },
        { kind: arrowKind, from: [-(xFoldR + arrowOut), ym + 4], ctrl: [-(xFoldR + arrowOut * 0.45), ym - 15], to: [-(xFoldR - 3), ym] },
      ],
      cuts: [],
      labels: [],
      frontAction,
    },
  });
}

function opTrimReflex(state, steps, { elevDeg, camberPct, noseTipDroop = false }) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const reflexEdges = [];
  const arrows = [];

  // Highlight aft-most horizontal edges on wing / stabilator faces
  const aftFaces = state.faces.filter((f) => f.group === 'wing' || f.group === 'body' || f.group === 'tail');
  let maxYGlobal = -Infinity;
  for (const f of aftFaces) {
    for (const p of f.pts) {
      if (p[1] > maxYGlobal) maxYGlobal = p[1];
    }
  }
  const seen = new Set();
  for (const f of aftFaces) {
    const n = f.pts.length;
    for (let i = 0; i < n; i++) {
      const a = f.pts[i];
      const b = f.pts[(i + 1) % n];
      const dx = Math.abs(b[0] - a[0]);
      const dy = Math.abs(b[1] - a[1]);
      if (dx < 8 || dy / dx > 1.2) continue;
      if (Math.max(a[1], b[1]) < maxYGlobal - 42) continue;
      const key = `${Math.round(a[0])},${Math.round(a[1])}-${Math.round(b[0])},${Math.round(b[1])}`;
      const rKey = `${Math.round(b[0])},${Math.round(b[1])}-${Math.round(a[0])},${Math.round(a[1])}`;
      if (seen.has(key) || seen.has(rKey)) continue;
      seen.add(key);
      reflexEdges.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], up: elevDeg >= 0 });
    }
  }

  const isUp = elevDeg >= 0;
  const xs = state.faces.flatMap((f) => f.pts.map((p) => p[0]));
  const halfW = 0.5 * (Math.max(...xs) - Math.min(...xs));
  const xArr = Math.max(26, halfW * 0.48);
  const yPts = state.faces.flatMap((f) => f.pts.map((p) => p[1]));
  const spanY = Math.max(80, maxYGlobal - Math.min(...yPts));
  const arrowLen = Math.max(46, spanY * 0.24);
  const yStart = isUp ? maxYGlobal : maxYGlobal - arrowLen;
  const yEnd = isUp ? maxYGlobal - arrowLen : maxYGlobal;
  const yCtrl = maxYGlobal - arrowLen * 0.5;
  arrows.push(
    { kind: 'trim', from: [-xArr, yStart], ctrl: [-xArr - 18, yCtrl], to: [-xArr, yEnd] },
    { kind: 'trim', from: [xArr, yStart], ctrl: [xArr + 18, yCtrl], to: [xArr, yEnd] },
  );
  const badgeTxt = `${isUp ? '+' : ''}${elevDeg.toFixed(1)}° ${isUp ? 'UP' : 'DN'}`;

  state.reflexEdges = reflexEdges;
  const afterState = cloneState(state);

  const dirWord = isUp ? 'up slightly' : 'down slightly';
  const droopNote = noseTipDroop ? ' Gently bend the nose tip down 5°.' : '';
  const hasCam = Math.abs(camberPct) >= 0.05;
  const hasElev = Math.abs(elevDeg) >= 0.05;
  const trimInstruction = hasCam && hasElev
    ? `Gently arc both wings (${camberPct.toFixed(1)}% curve) and bend the ${isUp ? 'green' : 'red'} back edges on After ${dirWord} by ${Math.abs(elevDeg).toFixed(1)}°.${droopNote}`
    : !hasCam && hasElev
    ? `Keep the wings flat and bend the ${isUp ? 'green' : 'red'} back edges on After ${dirWord} by ${Math.abs(elevDeg).toFixed(1)}°.${droopNote}`
    : `Gently arc both wings (${camberPct.toFixed(1)}% curve) and keep the back edges straight.${droopNote}`;
  steps.push({
    step,
    kind: 'trim',
    action: 'trim',
    title: 'Curve Wings & Trim Back Edges',
    instruction: trimInstruction,
    landmark: `${isUp ? '+' : ''}${elevDeg.toFixed(1)}° TE · ${camberPct.toFixed(1)}% curve`,
    fold: 'trim',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: [],
      arrows,
      cuts: [],
      labels: [{ x: 0, y: maxYGlobal + 8, text: badgeTxt, colorKey: isUp ? 'pass' : 'fail' }],
    },
  });
}

/**
 * Developable 3D conical ridge fold: one centerline mountain ridge
 * flanked by two symmetric valley shoulder creases meeting at the nose apex (0, yApex).
 */
function opConicalDorsalRidge(state, steps, { yApex, xShoulderR, yShoulder, ySpineEnd, heightMm, style = 'tent', title, instruction, landmark }) {
  const step = steps.length + 1;
  const beforeState = cloneState(state);
  const segs = [
    { p0: [0, yApex], p1: [0, ySpineEnd], fold: 'mountain' },
    { p0: [0, yApex], p1: [xShoulderR, yShoulder], fold: 'valley' },
    { p0: [0, yApex], p1: [-xShoulderR, yShoulder], fold: 'valley' },
  ];
  const guideLines = segs.map((s) => ({ p1: s.p0, p2: s.p1, fold: s.fold }));

  // Project only shoulder valley creases (and spine mountain) cleanly onto unfolded sheet bounds
  for (const s of segs) {
    for (const f of beforeState.faces) {
      if (f.group === 'dorsal_fin' || f.group === 'keel' || f.group === 'winglet') continue;
      const fSeg = clipSegmentToConvexPoly(s.p0, s.p1, f.pts);
      if (!fSeg) continue;
      const s1 = ptsToSheet(f, fSeg[0]);
      const s2 = ptsToSheet(f, fSeg[1]);
      if (
        s1[0] >= -0.01 && s1[0] <= state.W + 0.01 && s1[1] >= -0.01 && s1[1] <= state.H + 0.01 &&
        s2[0] >= -0.01 && s2[0] <= state.W + 0.01 && s2[1] >= -0.01 && s2[1] <= state.H + 0.01
      ) {
        recordCrease(state, s1[0], s1[1], s2[0], s2[1], s.fold, step);
      }
    }
  }

  state.dorsalRidgeOverlay = { yApex, xShoulderR, yShoulder, ySpineEnd };
  if (state.frontProfile) {
    state.frontProfile.dorsalRidge = { halfW: xShoulderR, heightMm, style };
  }
  const afterState = cloneState(state);
  const yMid = 0.5 * (yApex + yShoulder);
  const outSpan = Math.max(26, xShoulderR * 0.9);
  steps.push({
    step,
    kind: 'dorsal_ridge',
    action: 'mountain',
    title,
    instruction,
    landmark,
    fold: 'mountain',
    tools: [],
    beforeState,
    afterState,
    guides: {
      lines: guideLines,
      arrows: [
        { kind: 'valley', from: [-(xShoulderR + outSpan), yMid + 10], ctrl: [-(xShoulderR + outSpan * 0.48), yMid - 10], to: [-(xShoulderR + 3), yMid] },
        { kind: 'valley', from: [xShoulderR + outSpan, yMid + 10], ctrl: [xShoulderR + outSpan * 0.48, yMid - 10], to: [xShoulderR + 3, yMid] },
      ],
      cuts: [],
      labels: [],
      frontAction: { kind: 'dorsal_ridge', halfW: xShoulderR, heightMm, style },
    },
  });
}

// ---------- Per-family physically verified folding recipes ----------

function buildB2(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;
  const swR = Math.max(15, ctx.sweepDeg) * DEG;
  const tanS = Math.tan(swR);
  const lengthMm = ctx.lengthMm;
  const halfSpanMm = clamp(ctx.halfSpanMm, 50, hw - 1);

  // Step 1: Centerline crease (fold & unfold)
  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: `Place the ${Math.round(W)}×${Math.round(H)} mm sheet sideways (landscape). Fold left edge to right edge along the blue dashed line, crease sharply, and unfold.`,
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.44], ctrl: [0, H * 0.28], to: [-hw * 0.72, H * 0.44] }],
  });

  // Step 2+: Physically flat-foldable alternating nose-tuck + sweepDeg roll sequence so
  // real folded paper mass concentrates along the swept leading edge and CG moves forward.
  const yCrease = clamp(H - lengthMm, 45, H - 65);
  const nLocks = clamp(Math.round(p.nose_lock_layers), 0, 4);
  if (nLocks === 0) {
    opSingleFold(state, steps, [-hw, yCrease], [hw, yCrease], -1, {
      kind: 'nose_blank',
      fold: 'valley',
      title: 'Fold Front Edge Down',
      instruction: `Fold the top edge down along the blue dashed line so the folded edge sits ${Math.round(lengthMm)} mm above the bottom edge. Keep it folded.`,
      landmark: `${Math.round(yCrease)} mm from top`,
      arrows: [{ kind: 'valley', from: [0, 10], ctrl: [24, yCrease], to: [0, Math.min(H - 10, Math.max(yCrease + 42, 2 * yCrease - 10))] }],
    });
    const yTipLE = yCrease + hw * tanS;
    opSymmetricFold(state, steps, [0, yCrease], [hw, yTipLE], -1, {
      kind: 'nose',
      fold: 'valley',
      title: `${Math.round(ctx.sweepDeg)}° Swept Front Edges`,
      instruction: `Fold both top corners down along the blue dashed lines at ${Math.round(ctx.sweepDeg)}° (meeting each side edge ${Math.round(hw * tanS)} mm behind the nose).`,
      landmark: `${Math.round(ctx.sweepDeg)}° sweep`,
      arrows: [
        { kind: 'valley', from: [-hw + 12, yCrease + 8], ctrl: [-hw * 0.45, yCrease + 24], to: [-hw * 0.4, Math.min(H - 4, yTipLE)] },
        { kind: 'valley', from: [hw - 12, yCrease + 8], ctrl: [hw * 0.45, yCrease + 24], to: [hw * 0.4, Math.min(H - 4, yTipLE)] },
      ],
    });
  } else {
    opSymmetricFold(state, steps, [0, 0], [hw, hw * tanS], -1, {
      kind: 'nose',
      fold: 'valley',
      title: `${Math.round(ctx.sweepDeg)}° Swept Front Edges`,
      instruction: `Fold both top corners down from the center peak at ${Math.round(ctx.sweepDeg)}° (meeting each side edge ${Math.round(hw * tanS)} mm down).`,
      landmark: `${Math.round(ctx.sweepDeg)}° sweep`,
      arrows: [
        { kind: 'valley', from: [-hw + 12, 8], ctrl: [-hw * 0.45, 24], to: [-hw * 0.4, Math.min(H - 4, hw * tanS)] },
        { kind: 'valley', from: [hw - 12, 8], ctrl: [hw * 0.45, 24], to: [hw * 0.4, Math.min(H - 4, hw * tanS)] },
      ],
    });
    const stepY = yCrease / nLocks;
    for (let k = 1; k <= nLocks; k++) {
      const yPrev = stepY * (k - 1);
      const yk = stepY * k;
      const isLast = k === nLocks;
      const yFrom = Math.max(4, yPrev + 4);
      const yTo = Math.min(H - 10, Math.max(yk + 42, 2 * yk - yPrev));
      opSingleFold(state, steps, [-hw, yk], [hw, yk], -1, {
        kind: isLast ? 'nose_blank' : 'nose_cuff',
        fold: 'valley',
        title: isLast ? 'Final Nose Tuck Down' : `Tuck Nose Peak Down (${k}/${nLocks})`,
        instruction: `Fold the pointed top nose straight down ${Math.round(stepY)} mm along the blue dashed line to layer paper mass forward along the nose.`,
        landmark: `${Math.round(yk)} mm from top`,
        arrows: [{ kind: 'valley', from: [0, yFrom], ctrl: [24, 0.5 * (yFrom + yTo)], to: [0, yTo] }],
      });
      const yTipLE = yk + hw * tanS;
      opSymmetricFold(state, steps, [0, yk], [hw, yTipLE], -1, {
        kind: 'nose',
        fold: 'valley',
        title: isLast ? `Final ${Math.round(ctx.sweepDeg)}° Leading Edges` : `Re-Sweep ${Math.round(ctx.sweepDeg)}° Leading Edges`,
        instruction: isLast
          ? `Fold both slanted front edges down at ${Math.round(ctx.sweepDeg)}° so the nose sits ${Math.round(lengthMm)} mm above the bottom edge.`
          : `Fold both outer front corners down again at ${Math.round(ctx.sweepDeg)}° along the blue dashed lines to stack paper along the leading edge.`,
        landmark: `${Math.round(ctx.sweepDeg)}° sweep`,
        arrows: [
          { kind: 'valley', from: [-hw + 12, yk + 8], ctrl: [-hw * 0.45, yk + 24], to: [-hw * 0.4, Math.min(H - 4, yTipLE)] },
          { kind: 'valley', from: [hw - 12, yk + 8], ctrl: [hw * 0.45, yk + 24], to: [hw * 0.4, Math.min(H - 4, yTipLE)] },
        ],
      });
    }
  }

  // Step 4: Flip over so the smooth uninterrupted stealth upper skin faces up
  opFlipOver(state, steps, {
    title: 'Flip Over',
    instruction: 'Flip the paper over left-to-right so the smooth flat side faces up.',
    landmark: 'smooth side up',
  });

  // Step 5: Fold in half along centerline (valley -> clean stacked half for cutting/trimming)
  opFoldInHalf(state, steps, {
    fold: 'valley',
    title: 'Fold in Half',
    instruction: 'Fold the left wing onto the right wing along the blue dashed line, lining up both slanted front edges.',
    landmark: 'edges flush',
  });

  const sawVal = p.trailing_sawtooth;
  const hasTipFin = p.winglet_height_mm > 2;
  const keelMm = p.keel_depth_mm > 1 ? p.keel_depth_mm : 0;
  let canopyRootY = H;
  let canopyShoulderY = Math.max(yCrease + 40, H - 12);
  if (sawVal > 0.20) {
    // Exact B-2A double-W sawtooth trailing edge matching src/physics.js lines 115-133
    const y0 = keelMm > 0.5 ? 2.2 : 0;
    const yA = halfSpanMm * 0.18;
    const yB = halfSpanMm * 0.36;
    const yC = halfSpanMm * 0.54;
    const yD = halfSpanMm;
    const xLeA = yA * tanS, xLeB = yB * tanS, xLeC = yC * tanS, xLeD = yD * tanS;
    const tipChord = Math.max(22, lengthMm * 0.23);
    const xTeD = xLeD + tipChord;
    const xTeC_s = Math.max(xLeC + 24, xTeD - (yD - yC) * tanS);
    const xTeB_s = Math.max(xLeB + 28, xTeC_s + (yC - yB) * tanS * 1.08);
    const xTeA_s = Math.max(xLeA + 26, xTeB_s - (yB - yA) * tanS * 1.05);
    const xTe0_s = Math.max(45, xTeA_s + (yA - y0) * tanS * 1.15);
    const xTePlain = Math.max(xLeD + 22, lengthMm * 0.88);
    const lr = (a, b) => a + (b - a) * sawVal;

    const rRoot = yCrease + lr(xTePlain, xTe0_s);
    const rA = yCrease + lr(xTePlain, xTeA_s);
    const rB = yCrease + lr(xTePlain, xTeB_s);
    const rC = yCrease + lr(xTePlain, xTeC_s);
    const rD = yCrease + lr(xTePlain, xTeD);
    canopyRootY = rRoot;
    canopyShoulderY = rA;

    const keptRegions = [
      { group: 'wing', poly: [[0, yCrease], [yA, yCrease + xLeA], [yA, rA], [0, rRoot]] },
      { group: 'wing', poly: [[yA, yCrease + xLeA], [yB, yCrease + xLeB], [yB, rB], [yA, rA]] },
      { group: 'wing', poly: [[yB, yCrease + xLeB], [yC, yCrease + xLeC], [yC, rC], [yB, rB]] },
      { group: 'wing', poly: [[yC, yCrease + xLeC], [yD, yCrease + xLeD], [yD, rD], [yC, rC]] },
    ];
    let cutPolyline = [[0, rRoot], [yA, rA], [yB, rB], [yC, rC], [yD, rD], [yD, yCrease + xLeD]];
    if (hasTipFin) {
      const yFinOut = Math.min(hw, halfSpanMm + p.winglet_height_mm);
      const xLeFin = yFinOut * tanS;
      const rFinOut = Math.min(H, Math.max(yCrease + xLeFin + 18, rD + (yFinOut - yD) * tanS * 0.35));
      keptRegions.push({
        group: 'wing',
        poly: [[yD, yCrease + xLeD], [yFinOut, yCrease + xLeFin], [yFinOut, rFinOut], [yD, rD]],
      });
      cutPolyline = [[0, rRoot], [yA, rA], [yB, rB], [yC, rC], [yD, rD], [yFinOut, rFinOut], [yFinOut, yCrease + xLeFin]];
    }
    opCutHalfRegions(state, steps, keptRegions, [cutPolyline], {
      kind: 'sawtooth',
      title: 'Cut Sawtooth Back Edge',
      instruction: hasTipFin
        ? `With both layers stacked, cut along the red dashed line (4 zig-zag cuts plus ${Math.round(p.winglet_height_mm)} mm tip fin tabs outside ${Math.round(halfSpanMm)} mm). Leave the folded nose uncut.`
        : `With both layers stacked, cut along the red dashed line (4 zig-zag cuts plus wingtip trim at ${Math.round(halfSpanMm)} mm). Leave the folded nose uncut.`,
      landmark: `${Math.round(sawVal * 100)}% W-notch`,
    });
  } else {
    // Fold protruding corner flaps straight up inside the trailing edge
    opSingleFold(state, steps, [0, H], [hw, H], 1, {
      kind: 'tuck_te',
      fold: 'valley',
      title: 'Tuck Back Corner Flaps',
      instruction: 'Fold the small corner flaps sticking past the bottom edge straight up along the blue dashed line so the back edge is flush.',
      landmark: 'flush TE',
      arrows: [{ kind: 'valley', from: [hw * 0.45, H + 12], ctrl: [hw * 0.45, H], to: [hw * 0.45, H - 18] }],
    });
  }

  if (keelMm > 1) {
    opFoldWingsDown(state, steps, keelMm, {
      title: 'Fold Grip Keel',
      instruction: `Fold both wings down along the blue dashed line, leaving ${aOrAnMm(keelMm)} bottom grip ridge (keel).`,
      landmark: `${Math.round(keelMm)} mm keel`,
    });
  }

  opOpenWings(state, steps, keelMm, {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: keelMm > 1,
  }, {
    title: 'Open Flying Wing',
    instruction: `Open both wings out to match the Front Profile below (${Math.round(halfSpanMm * 2)} mm span, ${tiltPhrase(p.dihedral_deg)}).`,
    landmark: `${Math.round(halfSpanMm * 2)} mm span`,
  });

  const cosD = Math.cos(p.dihedral_deg * DEG);
  opConicalDorsalRidge(state, steps, {
    yApex: yCrease,
    xShoulderR: halfSpanMm * 0.18 * cosD,
    yShoulder: canopyShoulderY,
    ySpineEnd: canopyRootY,
    heightMm: 6.5,
    style: 'tent',
    title: 'Raise 3D Cockpit Bump',
    instruction: 'Lift the red centerline up and press the two blue dashed lines down to form a ~6.5 mm cockpit bump (check Front Profile below).',
    landmark: '~6.5 mm canopy ridge',
  });

  if (hasTipFin) {
    const xTipFold = sawVal > 0.20 ? halfSpanMm * cosD : Math.max(20, (halfSpanMm - p.winglet_height_mm) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTipFold,
      yTop: yCrease + halfSpanMm * tanS,
      yBot: H,
      heightMm: p.winglet_height_mm,
      cantDeg: p.winglet_cant_deg,
      isPleat: false,
      isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm fin`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildNakamuraOrFloater(state, steps, p, ctx, isFloater) {
  const { W, H } = state;
  const hw = W * 0.5;
  const yFold = clamp(ctx.effNoseRatio * H, 70, H * 0.58);

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold flat.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  // Top corners to centerline (45 deg)
  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose triangle',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  // Nose peak straight down (deeper lock shifts mass forward cleanly)
  const yNoseDown = clamp(isFloater ? yFold : Math.max(hw + 14, yFold + 20), hw * 0.72, H * 0.60);
  const lockShift = (Math.round(p.nose_lock_layers) - 3) * 5.0;
  const yHoriz = isFloater
    ? clamp(Math.max(hw * 0.80, Math.min(hw * 0.96, yNoseDown + 12)) + lockShift, hw * 0.62, hw * 0.98)
    : clamp(ctx.effNoseRatio * H * 0.78 + lockShift, hw * 0.48, hw * 0.96);
  opSingleFold(state, steps, [-hw, yHoriz], [hw, yHoriz], -1, {
    kind: 'nose_down',
    fold: 'valley',
    title: isFloater ? 'Shallow Nose Fold' : 'Fold Nose Peak Down',
    instruction: `Fold the pointed top nose straight down along the blue dashed line (${Math.round(yHoriz)} mm from top). Keep it folded.`,
    landmark: `${Math.round(yHoriz)} mm down`,
    arrows: [{ kind: 'valley', from: [0, 12], ctrl: [26, yHoriz * 0.7], to: [0, Math.min(H - 12, 2 * yHoriz - 6)] }],
  });

  // Upper shoulder corners to centerline leaving exposed lock triangle at bottom
  const exposeGap = isFloater ? 14 : 20;
  const yMeet = Math.min(H - 40, 2 * yHoriz - exposeGap);
  const shoulderEndX = hw;
  const dy = Math.max(24, yMeet - yHoriz);
  const slopeStart = yHoriz;
  const sweepAdj = clamp((ctx.sweepDeg - (isFloater ? 38 : 54)) * 0.9, -16, 18);
  const yShoulderOut = clamp(slopeStart + dy * 0.85 + sweepAdj, yHoriz + 16, Math.min(H - 42, yMeet + 22));
  opSymmetricFold(state, steps, [0, slopeStart], [shoulderEndX, yShoulderOut], -1, {
    kind: 'lock_flaps',
    fold: 'valley',
    title: 'Fold Shoulders Inward',
    instruction: `Fold both upper corners inward along the blue dashed lines, leaving a small ${Math.round(exposeGap)} mm triangle sticking out below.`,
    landmark: `${Math.round(exposeGap)} mm tab exposed`,
    arrows: [
      { kind: 'valley', from: [-hw + 8, yHoriz + 12], ctrl: [-hw * 0.48, yHoriz + 30], to: [-8, yMeet - 14] },
      { kind: 'valley', from: [hw - 8, yHoriz + 12], ctrl: [hw * 0.48, yHoriz + 30], to: [8, yMeet - 14] },
    ],
  });

  // Exposed lock tip folded straight UP over the two flaps (valley)
  const yLockLine = Math.min(2 * yHoriz - 6, yShoulderOut - 2);
  const lockFilter = (f) => {
    const maxY = Math.max(...f.pts.map((pt) => pt[1]));
    return maxY < 2 * yHoriz + 2 && f.pts.some((pt) => pt[1] > yLockLine + 2);
  };
  opSingleFold(state, steps, [-38, yLockLine], [38, yLockLine], 1, {
    kind: 'lock',
    fold: 'valley',
    filterFn: lockFilter,
    tagMoved: 'lock_tab',
    title: 'Flip Locking Tab Up',
    instruction: 'Fold the small bottom triangle up along the blue dashed line to lock both inner flaps.',
    landmark: 'locking tab',
    arrows: [{ kind: 'valley', from: [0, 2 * yHoriz - 4], ctrl: [18, yLockLine + 4], to: [0, yLockLine - 18] }],
  });

  // Mountain-fold in half (lock tab stays outside on the underside!)
  opFoldInHalf(state, steps, {
    fold: 'mountain',
    title: 'Fold Away in Half',
    instruction: 'Fold the left side away from you along the red line so the locking tab sits on the outside.',
    landmark: 'tab outside',
  });

  opFoldWingsDown(state, steps, Math.max(2, p.keel_depth_mm), {
    title: 'Fold Wings Down',
    instruction: `Fold both wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  opOpenWings(state, steps, Math.max(2, p.keel_depth_mm), {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
  }, {
    title: 'Open Wings',
    instruction: p.winglet_height_mm > 2
      ? `Open both wings up to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}) before folding the wingtips up.`
      : `Open both wings up to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}).`,
    landmark: `${p.dihedral_deg.toFixed(1)}° tilt`,
  });

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTip = clamp(ctx.halfSpanMm * cosD, 24, (hw - Math.max(2, p.keel_depth_mm) - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTip,
      yTop: yHoriz,
      yBot: H,
      heightMm: p.winglet_height_mm,
      cantDeg: p.winglet_cant_deg,
      isPleat: false,
      isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm winglet`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildDart(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold flat.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  // Slanted leading edges to centerline (spear sweep) ending at exact target wingspan edge
  const keelMm = Math.max(2, p.keel_depth_mm);
  const dartSweepAdj = clamp((ctx.sweepDeg - 68) * 1.1, -18, 12);
  const xTailEdge = clamp(keelMm + ctx.halfSpanMm + p.winglet_height_mm - dartSweepAdj, hw * 0.56, hw);
  opSymmetricFold(state, steps, [0, 0], [xTailEdge, H], -1, {
    kind: 'taper',
    fold: 'valley',
    title: 'Fold Narrow Dart Nose',
    instruction: `Fold both slanted front edges inward along the blue dashed lines (${Math.round(xTailEdge)} mm from center at the tail) for the ${Math.round(ctx.sweepDeg)}° spear shape.`,
    landmark: `${Math.round(ctx.sweepDeg)}° sweep`,
    arrows: [
      { kind: 'valley', from: [-hw * 0.72, hw * 0.75], ctrl: [-hw * 0.38, hw * 0.90], to: [-8, hw * 1.08] },
      { kind: 'valley', from: [hw * 0.72, hw * 0.75], ctrl: [hw * 0.38, hw * 0.90], to: [8, hw * 1.08] },
    ],
  });

  const maxYAftDart = Math.max(...state.faces.flatMap((f) => f.pts.map((pt) => pt[1])));
  if (maxYAftDart > H + 4.0) {
    opSingleFold(state, steps, [-hw, H], [hw, H], 1, {
      kind: 'tuck_te',
      fold: 'valley',
      title: 'Tuck Back Tips Flush',
      instruction: 'Fold the small tips sticking past the bottom edge straight up along the blue dashed line so the tail sits flush.',
      landmark: 'flush TE',
      arrows: [{ kind: 'valley', from: [0, Math.max(maxYAftDart, H + 6)], ctrl: [20, H - 14], to: [0, Math.min(H - 46, 2 * H - maxYAftDart)] }],
    });
  }

  if (p.nose_lock_layers >= 1) {
    const yLock = clamp(H * (0.10 + 0.038 * Math.round(p.nose_lock_layers)), 26, 74);
    opSingleFold(state, steps, [-48, yLock], [48, yLock], -1, {
      kind: 'lock',
      fold: 'valley',
      title: 'Tuck Nose Tip Back',
      instruction: `Fold the sharp nose tip back along the blue dashed line (${Math.round(yLock)} mm) to add front weight and set length to ${Math.round(H - yLock)} mm.`,
      landmark: `${Math.round(yLock)} mm tip fold`,
      arrows: [{ kind: 'valley', from: [0, 4], ctrl: [18, yLock * 0.7], to: [0, yLock + 20] }],
    });
  }

  opFoldInHalf(state, steps, {
    fold: 'valley',
    title: 'Fold in Half',
    instruction: 'Fold the left half onto the right half along the blue dashed line so all flaps tuck inside.',
    landmark: 'flaps inside',
  });

  opFoldWingsDown(state, steps, keelMm, {
    title: 'Fold Wings Down',
    instruction: `Fold both wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  opOpenWings(state, steps, keelMm, {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
  }, {
    title: 'Open Dart Wings',
    instruction: p.winglet_height_mm > 2
      ? `Open both wings to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}) before folding the wingtips up.`
      : `Open both wings to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}).`,
    landmark: `${p.dihedral_deg.toFixed(1)}° tilt`,
  });

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTip = clamp(ctx.halfSpanMm * cosD, 24, (hw - keelMm - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTip, yTop: 60, yBot: H,
      heightMm: p.winglet_height_mm, cantDeg: p.winglet_cant_deg,
      isPleat: false, isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm fin`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildSuzanneGlider(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;

  // Step 1: X-diagonal reference folds (fold & unfold)
  opFoldUnfold(state, steps, [
    { p0: [-hw, 0], p1: [hw, W], fold: 'valley' },
    { p0: [hw, 0], p1: [-hw, W], fold: 'valley' },
  ], {
    kind: 'x_ref',
    title: 'Diagonal X Reference Creases',
    instruction: 'Fold each top corner across to the opposite side along each blue dashed line, crease sharply, and unfold flat.',
    landmark: 'X diagonals',
    arrows: [
      { kind: 'fold_unfold', from: [-hw * 0.62, W * 0.19], ctrl: [0, W * 0.34], to: [hw * 0.62, W * 0.81] },
      { kind: 'fold_unfold', from: [hw * 0.62, W * 0.19], ctrl: [0, W * 0.34], to: [-hw * 0.62, W * 0.81] },
    ],
  });

  // Step 2: Centerline through X intersection (fold & unfold)
  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Through X',
    instruction: 'Fold in half lengthwise along the blue dashed line through the X center, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.5], ctrl: [0, H * 0.38], to: [-hw * 0.72, H * 0.5] }],
  });

  // Step 3: Top edge down to X-center horizontal crease (deeper cuff for more nose lock layers)
  const lockDropShift = (Math.round(p.nose_lock_layers) - 4) * 5.0;
  const yDrop = clamp(H * 0.14 + lockDropShift, 20, 48);
  opSingleFold(state, steps, [-hw, yDrop], [hw, yDrop], -1, {
    kind: 'nose_blank',
    fold: 'valley',
    title: 'Fold Nose Cuff Down',
    instruction: `Fold the top edge down along the blue dashed line (${Math.round(yDrop)} mm) to put extra weight up front. Keep it folded.`,
    landmark: `${Math.round(yDrop)} mm cuff`,
    arrows: [{ kind: 'valley', from: [0, 8], ctrl: [24, yDrop * 0.6], to: [0, yDrop * 1.85] }],
  });

  // Step 4: Upper corners to centerline (adjusted slightly by sweepDeg)
  const yNewTop = yDrop;
  const glSweepAdj = clamp((ctx.sweepDeg - 52) * 0.9, -18, 22);
  opSymmetricFold(state, steps, [0, yNewTop], [hw, clamp(yNewTop + hw + glSweepAdj, yNewTop + 60, H - 50)], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Fold Corners to Center',
    instruction: 'Fold both upper corners inward along the blue dashed lines to meet at the center crease.',
    landmark: `${Math.round(ctx.sweepDeg)}° glider nose`,
    arrows: [
      { kind: 'valley', from: [-hw + 8, yNewTop + 10], ctrl: [-hw * 0.45, yNewTop + 28], to: [-8, yNewTop + hw - 16] },
      { kind: 'valley', from: [hw - 8, yNewTop + 10], ctrl: [hw * 0.45, yNewTop + 28], to: [8, yNewTop + hw - 16] },
    ],
  });

  // Step 5: Fold nose peak down over the folded flaps
  const yPeakDown = clamp(yDrop + hw * 0.34 + lockDropShift * 0.6, yDrop + 24, H * 0.38);
  opSingleFold(state, steps, [-hw, yPeakDown], [hw, yPeakDown], -1, {
    kind: 'lock',
    fold: 'valley',
    title: 'Lock Nose Flap Down',
    instruction: 'Fold the layered nose triangle down along the blue dashed line over both inner flaps.',
    landmark: 'forward lock',
    arrows: [{ kind: 'valley', from: [0, yNewTop + 8], ctrl: [26, yPeakDown * 0.85], to: [0, Math.min(H - 12, 2 * yPeakDown - yNewTop - 8)] }],
  });

  // Step 6: Mountain-fold in half along centerline
  opFoldInHalf(state, steps, {
    fold: 'mountain',
    title: 'Fold Away in Half',
    instruction: 'Fold the left side away from you along the red line so the thick nose stack stays tucked inside.',
    landmark: 'spine vertical',
  });

  opFoldWingsDown(state, steps, Math.max(2, p.keel_depth_mm), {
    title: 'Fold Wings Down',
    instruction: `Fold both wide wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  opOpenWings(state, steps, Math.max(2, p.keel_depth_mm), {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
  }, {
    title: 'Open Glider Wings',
    instruction: p.winglet_height_mm > 2
      ? `Open both wings to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}) before folding the wingtips up.`
      : `Open both wings to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}).`,
    landmark: `${p.dihedral_deg.toFixed(1)}° tilt`,
  });

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTip = clamp(ctx.halfSpanMm * cosD, 24, (hw - Math.max(2, p.keel_depth_mm) - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTip, yTop: yPeakDown, yBot: H,
      heightMm: p.winglet_height_mm, cantDeg: p.winglet_cant_deg,
      isPleat: false, isInboard: false,
      title: 'Small Wingtip Winglets',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm winglet`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildCanardOrTyphoon(state, steps, p, ctx, isTyphoon) {
  const { W, H } = state;
  const hw = W * 0.5;

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  // Fold nose down then accordion-pleat tip UP so symmetric triangular canard ears project out!
  const cnLock = Math.round(p.nose_lock_layers);
  const cnLockShift = (3 - cnLock) * 6.0;
  const yFoldDown = clamp(hw * 0.72 + cnLockShift, 64, 96);
  opSingleFold(state, steps, [-hw, yFoldDown], [hw, yFoldDown], -1, {
    kind: 'nose_down',
    fold: 'valley',
    title: 'Fold Nose Triangle Down',
    instruction: `Fold the top triangle down along the blue dashed line (${Math.round(yFoldDown)} mm from top). Keep it folded.`,
    landmark: `${Math.round(yFoldDown)} mm down`,
    arrows: [{ kind: 'valley', from: [0, 12], ctrl: [24, yFoldDown * 0.7], to: [0, 2 * yFoldDown - 10] }],
  });

  const yPleatUp = clamp(Math.max(hw + 6, yFoldDown + 34), hw + 4, 2 * yFoldDown - 26);
  const pleatFilter = (f) => {
    const maxY = Math.max(...f.pts.map((pt) => pt[1]));
    return maxY < 2 * yFoldDown + 4 && f.pts.some((pt) => pt[1] > yPleatUp + 2);
  };
  opSingleFold(state, steps, [-hw, yPleatUp], [hw, yPleatUp], 1, {
    kind: 'canard',
    fold: 'valley',
    filterFn: pleatFilter,
    tagMoved: 'canard_ear',
    title: 'Fold Front Canard Wings Up',
    instruction: `Fold only the nose tip back up along the blue dashed line (${Math.round(yPleatUp - yFoldDown)} mm below the top fold) so two small front wings stick out.`,
    landmark: 'canard Z-pleat',
    arrows: [{ kind: 'valley', from: [0, 2 * yFoldDown - 6], ctrl: [22, yPleatUp], to: [0, 2 * yPleatUp - 2 * yFoldDown + 6] }],
  });

  // Main wing sweep taper leaving canard ears sticking out cleanly ahead; responds to sweepDeg
  const keelMm = Math.max(2, p.keel_depth_mm);
  const cnSweepAdj = clamp((ctx.sweepDeg - (isTyphoon ? 53 : 58)) * 0.9, -14, 16);
  const xTailEdge = clamp(keelMm + ctx.halfSpanMm + p.winglet_height_mm - cnSweepAdj, hw * 0.56, hw);
  const wingTaperFilter = (f) => f.group !== 'canard_ear';
  opSymmetricFold(state, steps, [0, yFoldDown], [xTailEdge, H], -1, {
    kind: 'taper',
    fold: 'valley',
    filterFn: wingTaperFilter,
    title: isTyphoon ? `${Math.round(ctx.sweepDeg)}° Delta Wing Taper` : 'Sweep Wings Behind Canards',
    instruction: `Leave the front small wings sticking out, and fold both body edges inward along the blue dashed lines (${Math.round(xTailEdge)} mm from center at the tail).`,
    landmark: `${Math.round(ctx.sweepDeg)}° delta`,
    arrows: [
      { kind: 'valley', from: [-hw + 8, yFoldDown + 28], ctrl: [-hw * 0.45, yFoldDown + 40], to: [-12, yPleatUp + 26] },
      { kind: 'valley', from: [hw - 8, yFoldDown + 28], ctrl: [hw * 0.45, yFoldDown + 40], to: [12, yPleatUp + 26] },
    ],
  });

  const maxYAft = Math.max(...state.faces.flatMap((f) => f.pts.map((pt) => pt[1])));
  if (maxYAft > H + 1.0) {
    opSingleFold(state, steps, [-hw, H], [hw, H], 1, {
      kind: 'tuck_te',
      fold: 'valley',
      title: 'Tuck Back Tips Flush',
      instruction: 'Fold the small tips sticking past the bottom edge straight up along the blue dashed line so the tail sits flush.',
      landmark: 'flush TE',
      arrows: [{ kind: 'valley', from: [0, Math.max(maxYAft, H + 6)], ctrl: [20, H - 14], to: [0, Math.min(H - 46, 2 * H - maxYAft)] }],
    });
  }

  opFoldInHalf(state, steps, {
    fold: 'mountain',
    title: 'Fold Away in Half',
    instruction: 'Fold the left side away from you along the red line so the front canard wings rest cleanly outside.',
    landmark: 'canards out',
  });

  if (isTyphoon) {
    const yFinStart = H - 56;
    const xFinBase = 26;
    opFoldUnfold(state, steps, [{ p0: [0, yFinStart], p1: [xFinBase, H], fold: 'valley' }], {
      kind: 'fin_crease',
      title: 'Pre-Crease Tail Fin',
      instruction: 'Fold the bottom rear corner diagonally up along the blue dashed line, crease sharply, and unfold.',
      landmark: 'tail diagonal',
      arrows: [{ kind: 'fold_unfold', from: [3, H - 4], ctrl: [18, H - 14], to: [38, H - 22] }],
    });
    opInsideReverseTailFin(state, steps, yFinStart, xFinBase, H, {
      title: 'Pop Up Tail Fin',
      instruction: 'Open the rear spine slightly and push the bottom corner up inside along the amber dotted line so the tail fin stands straight up.',
      landmark: 'reverse-fold fin',
    });
  }

  opFoldWingsDown(state, steps, keelMm, {
    title: 'Fold Wings Down',
    instruction: `Fold both main wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  opOpenWings(state, steps, keelMm, {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
    dorsalFinMm: isTyphoon ? 32 : 0,
  }, {
    title: isTyphoon ? 'Open Wings & Tail' : 'Open Canard Glider',
    instruction: p.winglet_height_mm > 2
      ? `Open both wings out to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)})${isTyphoon ? ' with the tail fin upright' : ''} before folding the wingtips up.`
      : `Open both wings out to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)})${isTyphoon ? ' with the tail fin upright' : ''}.`,
    landmark: `{span} mm span`,
  });

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTip = clamp(ctx.halfSpanMm * cosD, 24, (hw - keelMm - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTip, yTop: yPleatUp + 10, yBot: H,
      heightMm: p.winglet_height_mm, cantDeg: p.winglet_cant_deg,
      isPleat: false, isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm fin`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildShuttle(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;
  const shLockShift = (Math.round(p.nose_lock_layers) - 3) * 6.0;
  const yFold = clamp(H - ctx.lengthMm + shLockShift, 56, Math.min(hw * 0.94, H * 0.44));

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  opSingleFold(state, steps, [-hw, yFold], [hw, yFold], -1, {
    kind: 'nose_down',
    fold: 'valley',
    title: 'Blunt Nose Fold',
    instruction: `Fold the pointed nose straight down along the blue dashed line (${Math.round(yFold)} mm from top). Keep it folded.`,
    landmark: `${Math.round(yFold)} mm blunt nose`,
    arrows: [{ kind: 'valley', from: [0, 12], ctrl: [24, yFold * 0.7], to: [0, Math.min(H - 12, 2 * yFold - 8)] }],
  });

  const shSweepAdj = clamp((ctx.sweepDeg - 45) * 0.9, -14, 18);
  const yMeet = clamp(2 * yFold - 20 + shSweepAdj, yFold + 34, H - 34);
  opSymmetricFold(state, steps, [0, yFold], [hw, yMeet - 14], -1, {
    kind: 'taper',
    fold: 'valley',
    title: 'Fold Shoulders Inward',
    instruction: 'Fold both upper corners inward along the blue dashed lines to shape the narrow front body and swept wings.',
    landmark: `81°/${Math.round(ctx.sweepDeg)}° strake`,
    arrows: [
      { kind: 'valley', from: [-hw + 8, yFold + 12], ctrl: [-hw * 0.48, yFold + 30], to: [-8, yMeet - 18] },
      { kind: 'valley', from: [hw - 8, yFold + 12], ctrl: [hw * 0.48, yFold + 30], to: [8, yMeet - 18] },
    ],
  });

  const yLock = Math.min(2 * yFold - 8, yMeet - 16);
  const lockFilter = (f) => {
    const maxY = Math.max(...f.pts.map((pt) => pt[1]));
    return maxY < 2 * yFold + 2 && f.pts.some((pt) => pt[1] > yLock + 2);
  };
  opSingleFold(state, steps, [-38, yLock], [38, yLock], 1, {
    kind: 'lock',
    fold: 'valley',
    filterFn: lockFilter,
    tagMoved: 'lock_tab',
    title: 'Flip Locking Tab Up',
    instruction: 'Fold the small bottom triangle up along the blue dashed line to lock both inner flaps.',
    landmark: 'payload lock',
    arrows: [{ kind: 'valley', from: [0, 2 * yFold - 4], ctrl: [18, yLock + 4], to: [0, yLock - 18] }],
  });

  opFoldInHalf(state, steps, {
    fold: 'mountain',
    title: 'Fold Away in Half',
    instruction: 'Fold the left side away from you along the red line so the thick nose tab stays on the outside.',
    landmark: 'tab outside',
  });

  // Pre-crease + inside-reverse tall 45° vertical tail fin
  const yFinStart = H - 66;
  const xFinBase = 32;
  opFoldUnfold(state, steps, [{ p0: [0, yFinStart], p1: [xFinBase, H], fold: 'valley' }], {
    kind: 'fin_crease',
    title: 'Pre-Crease Tail Fin',
    instruction: `Fold the bottom rear corner diagonally up along the blue dashed line (${Math.round(H - yFinStart)} mm up by ${Math.round(xFinBase)} mm out), crease sharply, and unfold.`,
    landmark: '45° fin crease',
    arrows: [{ kind: 'fold_unfold', from: [4, H - 4], ctrl: [24, H - 18], to: [48, H - 24] }],
  });

  opInsideReverseTailFin(state, steps, yFinStart, xFinBase, H, {
    title: 'Pop Up Tail Fin',
    instruction: 'Open the rear fold slightly and push the bottom corner up inside along the amber dotted line so the tail fin stands straight up.',
    landmark: 'reverse-fold fin',
  });

  opFoldWingsDown(state, steps, Math.max(2, p.keel_depth_mm), {
    title: 'Fold Wings Down',
    instruction: `Fold both wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  const spareHalfW = hw - Math.max(2, p.keel_depth_mm) - ctx.halfSpanMm - (p.winglet_height_mm > 2 ? p.winglet_height_mm : 0);
  const boxH = clamp(spareHalfW * 0.5, 0, 12);
  const shuttleNextNote = boxH >= 4
    ? ' before raising the payload box'
    : p.winglet_height_mm > 2
      ? ' before folding the wingtips up'
      : '';

  opOpenWings(state, steps, Math.max(2, p.keel_depth_mm), {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
    dorsalFinMm: 36,
  }, {
    title: 'Open Shuttle Wings',
    instruction: `Open both wings out to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}) with the tail fin upright${shuttleNextNote}.`,
    landmark: `{span} mm span`,
  });

  if (boxH >= 4) {
    opWingletOrPleatStep(state, steps, {
      xFoldR: clamp(ctx.halfSpanMm * 0.22, 11, 16),
      yTop: yFold,
      yBot: H,
      heightMm: boxH,
      cantDeg: 0,
      isPleat: true,
      pleatStyle: 'payload_box',
      isInboard: false,
      title: 'Raise Top Payload Box',
      instruction: `Along each cyan line, Z-fold up and back flat to lift ${aOrAnMm(boxH)} boxy spine down the center (check Front Profile below).`,
      landmark: `${Math.round(boxH)} mm payload bay`,
    });
  }

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTip = clamp(ctx.halfSpanMm * cosD, 24, (hw - Math.max(2, p.keel_depth_mm) - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTip, yTop: Math.max(yFold + 20, yMeet), yBot: H,
      heightMm: p.winglet_height_mm, cantDeg: p.winglet_cant_deg,
      isPleat: false, isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm fin`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildConcorde(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  const coSweepAdj = clamp((ctx.sweepDeg - 70) * 1.4, -22, 16);
  const yEdge1 = clamp(hw / Math.tan(22.5 * DEG) + coSweepAdj, hw * 1.35, H - 10);
  opSymmetricFold(state, steps, [0, 0], [hw, yEdge1], -1, {
    kind: 'taper',
    fold: 'valley',
    title: `${Math.round(ctx.sweepDeg)}° Spear Delta Fold`,
    instruction: 'Fold both slanted outer edges inward along the blue dashed lines to meet the center crease.',
    landmark: `${Math.round(ctx.sweepDeg)}° delta`,
    arrows: [
      { kind: 'valley', from: [-hw * 0.75, hw * 0.75], ctrl: [-hw * 0.38, hw * 0.90], to: [-8, hw * 1.08] },
      { kind: 'valley', from: [hw * 0.75, hw * 0.75], ctrl: [hw * 0.38, hw * 0.90], to: [8, hw * 1.08] },
    ],
  });

  const yOgive = clamp(H * 0.78 + coSweepAdj * 0.6, yEdge1 - 54, H - 14);
  opSymmetricFold(state, steps, [0, 12], [hw * 0.56, yOgive], -1, {
    kind: 'ogive',
    fold: 'valley',
    title: 'Slim S-Curved Front Nose',
    instruction: 'Fold both front edges inward again along the blue dashed lines to narrow the nose and create Concorde\'s S-curved wing shape.',
    landmark: 'S-curve kink',
    arrows: [
      { kind: 'valley', from: [-hw * 0.42, hw * 0.85], ctrl: [-hw * 0.24, hw * 0.95], to: [-6, hw * 1.05] },
      { kind: 'valley', from: [hw * 0.42, hw * 0.85], ctrl: [hw * 0.24, hw * 0.95], to: [6, hw * 1.05] },
    ],
  });

  const maxYAft = Math.max(...state.faces.flatMap((f) => f.pts.map((pt) => pt[1])));
  if (maxYAft > H + 0.5) {
    opSingleFold(state, steps, [-hw, H], [hw, H], 1, {
      kind: 'tuck_te',
      fold: 'valley',
      title: 'Tuck Back Tips Flush',
      instruction: 'Fold the small tips sticking past the bottom edge straight up along the blue dashed line so the tail sits flush.',
      landmark: 'flush TE',
      arrows: [{ kind: 'valley', from: [0, Math.max(maxYAft, H + 6)], ctrl: [20, H - 14], to: [0, Math.min(H - 46, 2 * H - maxYAft)] }],
    });
  }

  if (p.nose_lock_layers >= 1) {
    const yNoseCuff = clamp(22 + Math.round(p.nose_lock_layers) * 9, 26, 58);
    opSingleFold(state, steps, [-40, yNoseCuff], [40, yNoseCuff], -1, {
      kind: 'lock',
      fold: 'valley',
      title: 'Tuck Nose Tip Back',
      instruction: `Fold the slender nose tip back along the blue dashed line (${Math.round(yNoseCuff)} mm) to shift balance forward.`,
      landmark: `${Math.round(yNoseCuff)} mm tip tuck`,
      arrows: [{ kind: 'valley', from: [0, 4], ctrl: [18, yNoseCuff * 0.7], to: [0, yNoseCuff + 22] }],
    });
  }

  opFoldInHalf(state, steps, {
    fold: 'valley',
    title: 'Fold in Half',
    instruction: 'Fold the left half onto the right half along the blue dashed center line.',
    landmark: 'spine vertical',
  });

  const yFinStart = H - 56;
  const xFinBase = 24;
  opFoldUnfold(state, steps, [{ p0: [0, yFinStart], p1: [xFinBase, H], fold: 'valley' }], {
    kind: 'fin_crease',
    title: 'Pre-Crease Tail Fin',
    instruction: 'Fold the bottom rear corner diagonally up along the blue dashed line, crease sharply, and unfold.',
    landmark: 'fin diagonal',
    arrows: [{ kind: 'fold_unfold', from: [3, H - 4], ctrl: [18, H - 14], to: [38, H - 22] }],
  });

  opInsideReverseTailFin(state, steps, yFinStart, xFinBase, H, {
    title: 'Pop Up Tail Fin',
    instruction: 'Open the rear fold slightly and push the bottom corner up inside along the amber dotted line.',
    landmark: 'reverse-fold fin',
  });

  opFoldWingsDown(state, steps, Math.max(2, p.keel_depth_mm), {
    title: 'Fold Wings Down',
    instruction: `Fold both wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  opOpenWings(state, steps, Math.max(2, p.keel_depth_mm), {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
    dorsalFinMm: 28,
  }, {
    title: 'Open Concorde Wings',
    instruction: p.winglet_height_mm > 2
      ? `Open both wings to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}) with the tail fin upright before folding the wingtips up.`
      : `Open both wings to match the Front Profile below ({span} mm span, ${tiltPhrase(p.dihedral_deg)}) with the tail fin upright.`,
    landmark: `{span} mm span`,
  });

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTip = clamp(ctx.halfSpanMm * cosD, 24, (hw - Math.max(2, p.keel_depth_mm) - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTip, yTop: Math.max(120, yOgive * 0.72), yBot: H,
      heightMm: p.winglet_height_mm, cantDeg: p.winglet_cant_deg,
      isPleat: false, isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm fin`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct, noseTipDroop: true });
  }
}

function buildSR71(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  const srSweepAdj = clamp((ctx.sweepDeg - 60) * 1.4, -20, 22);
  const keelMm = Math.max(2, p.keel_depth_mm);
  const xTailEdge = clamp(keelMm + ctx.halfSpanMm + 2 * p.winglet_height_mm - srSweepAdj * 0.35, hw * 0.62, hw);
  opSymmetricFold(state, steps, [0, 0], [xTailEdge, H], -1, {
    kind: 'taper',
    fold: 'valley',
    title: `${Math.round(ctx.sweepDeg)}° Narrow Delta Body`,
    instruction: `Fold both slanted outer edges inward along the blue dashed lines (${Math.round(xTailEdge)} mm from center at the tail) to shape the long narrow front body and ${Math.round(ctx.sweepDeg)}° delta wings.`,
    landmark: `${Math.round(ctx.sweepDeg)}° delta`,
    arrows: [
      { kind: 'valley', from: [-hw * 0.72, hw * 0.75], ctrl: [-hw * 0.36, hw * 0.90], to: [-8, hw * 1.08] },
      { kind: 'valley', from: [hw * 0.72, hw * 0.75], ctrl: [hw * 0.36, hw * 0.90], to: [8, hw * 1.08] },
    ],
  });

  if (p.nose_lock_layers >= 1) {
    const yTip = clamp(22 + Math.round(p.nose_lock_layers) * 8, 26, 56);
    opSingleFold(state, steps, [-36, yTip], [36, yTip], -1, {
      kind: 'lock',
      fold: 'valley',
      title: 'Tuck Nose Tip Down',
      instruction: `Fold the thin nose tip down along the blue dashed line (${Math.round(yTip)} mm) to add front weight.`,
      landmark: `${Math.round(yTip)} mm tip tuck`,
      arrows: [{ kind: 'valley', from: [0, 4], ctrl: [18, yTip * 0.7], to: [0, yTip + 20] }],
    });
  }

  opFoldInHalf(state, steps, {
    fold: 'valley',
    title: 'Fold in Half',
    instruction: 'Fold the left half onto the right half along the blue dashed center line.',
    landmark: 'spine vertical',
  });

  opFoldWingsDown(state, steps, Math.max(2, p.keel_depth_mm), {
    title: 'Fold Wings Down',
    instruction: `Fold both delta wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  opOpenWings(state, steps, Math.max(2, p.keel_depth_mm), {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
  }, {
    title: 'Open SR-71 Wings',
    instruction: `Open both wings to match the Front Profile below (${tiltPhrase(p.dihedral_deg)}) before folding the twin engine pods.`,
    landmark: 'wings flat',
  });

  if (p.winglet_height_mm > 2) {
    // Mid-wing Z-pleat consumes exactly 2 * winglet_height_mm per side
    const xPleat = clamp(ctx.halfSpanMm * 0.47, 22, hw - p.keel_depth_mm - 2 * p.winglet_height_mm - 4);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xPleat,
      yTop: Math.max(100, H * 0.56),
      yBot: H,
      heightMm: p.winglet_height_mm,
      cantDeg: p.winglet_cant_deg,
      isPleat: true,
      isInboard: false,
      title: 'Z-Fold Engine Fins',
      instruction: `Along each cyan line, fold up ${Math.round(p.winglet_height_mm)} mm and back flat to raise twin tail fins, tilted ${Math.abs(Math.round(p.winglet_cant_deg))}° inward (check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm Z-pleat`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildF117(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;
  const halfSpanMm = clamp(ctx.halfSpanMm, 44, hw - p.keel_depth_mm);

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  const yEdge1 = clamp(hw / Math.tan(22.5 * DEG), hw * 1.4, H - 10);
  opSymmetricFold(state, steps, [0, 0], [hw, yEdge1], -1, {
    kind: 'taper',
    fold: 'valley',
    title: '67.5° Stealth Arrow Sweep',
    instruction: 'Fold both slanted edges inward along the blue dashed lines to create the sharp 67.5° arrow shape.',
    landmark: '67.5° arrow',
    arrows: [
      { kind: 'valley', from: [-hw * 0.75, hw * 0.75], ctrl: [-hw * 0.38, hw * 0.90], to: [-8, hw * 1.08] },
      { kind: 'valley', from: [hw * 0.75, hw * 0.75], ctrl: [hw * 0.38, hw * 0.90], to: [8, hw * 1.08] },
    ],
  });

  const f117Lock = Math.round(p.nose_lock_layers);
  if (f117Lock >= 1) {
    const yTuck = clamp(18 + f117Lock * 14, 24, 58);
    if (f117Lock >= 2) {
      const yPre = yTuck * 0.52;
      opSingleFold(state, steps, [-36, yPre], [36, yPre], -1, {
        kind: 'nose_cuff',
        fold: 'valley',
        title: 'Pre-Fold Nose Tip',
        instruction: `Fold the sharp nose tip down ${Math.round(yPre)} mm along the blue dashed line to start concentrating weight forward.`,
        landmark: `${Math.round(yPre)} mm tip fold`,
        arrows: [{ kind: 'valley', from: [0, 3], ctrl: [16, yPre * 0.7], to: [0, yPre + 20] }],
      });
    }
    opSingleFold(state, steps, [-42, yTuck], [42, yTuck], -1, {
      kind: 'lock',
      fold: 'valley',
      title: 'Lock Nose Weight Down',
      instruction: `Fold the nose stack down along the blue dashed line (${Math.round(yTuck)} mm from top) to move balance ahead of the wings.`,
      landmark: `${Math.round(yTuck)} mm nose lock`,
      arrows: [{ kind: 'valley', from: [0, f117Lock >= 2 ? yTuck * 0.55 : 4], ctrl: [18, yTuck * 0.9], to: [0, yTuck + 24] }],
    });
  }

  opFoldInHalf(state, steps, {
    fold: 'mountain',
    title: 'Fold Away in Half',
    instruction: 'Fold the left side away from you along the red line so the smooth flat top faces outward.',
    landmark: 'facets on top',
  });

  const keelMm = Math.max(2, p.keel_depth_mm);
  opFoldWingsDown(state, steps, keelMm, {
    title: 'Fold Wings Down',
    instruction: `Fold both arrow wings down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  // Cut W-chevron trailing notch cleanly on the stacked half
  const tanS = Math.tan(Math.max(35, ctx.sweepDeg) * DEG);
  const saw = p.trailing_sawtooth;
  const xA = keelMm + halfSpanMm * 0.24;
  const xB = keelMm + halfSpanMm * 0.62;
  const xC = keelMm + halfSpanMm;
  const yTe0 = clamp(ctx.lengthMm, 192, H - 6);
  const yTeA = clamp(yTe0 - 44 * saw, 145, yTe0 - 12);
  const yTeB = yTe0 - 4;
  const yTeC = clamp(yTe0 - 16 * saw, 155, yTe0 - 6);
  const yLeA = Math.min(yTeA - 22, (xA - keelMm) * tanS);
  const yLeB = Math.min(yTeB - 22, (xB - keelMm) * tanS);
  const yLeC = Math.min(yTeC - 16, (xC - keelMm) * tanS);

  // Re-evaluate cut on unfolded wing side (x >= keelMm) by mirroring across keelMm
  const mapW = (x, y) => [2 * keelMm - x, y];
  const yH0 = yTe0 + (yTeA - yTe0) * (keelMm / Math.max(1, xA));
  const keepVTailTab = p.winglet_height_mm > 2 && yH0 - yTeA > 6;
  const isWing = (f) => f.group === 'wing';
  const isKeel = (f) => f.group !== 'wing';
  const keptRegions = [
    { group: 'body', matchGroup: isKeel, poly: [[0, -1], [keelMm, -1], [keelMm, yH0], [0, yTe0]] },
    { group: 'wing', matchGroup: isWing, poly: [mapW(keelMm, -1), mapW(xA, -1), mapW(xA, yTeA), mapW(keelMm, yH0)] },
    { group: 'wing', matchGroup: isWing, poly: [mapW(xA, -1), mapW(xB, -1), mapW(xB, yTeB), mapW(xA, yTeA)] },
    { group: 'wing', matchGroup: isWing, poly: [mapW(xB, -1), mapW(xC, -1), mapW(xC, yTeC), mapW(xB, yTeB)] },
  ];
  let cutPoly = [mapW(0, yTe0), mapW(xA, yTeA), mapW(xB, yTeB), mapW(xC, yTeC), mapW(xC, yLeC)];
  if (keepVTailTab) {
    const tTab = clamp(p.winglet_height_mm / Math.max(12, xB - xA), 0.28, 0.72);
    const xOut = xA + tTab * (xB - xA);
    const yOut = yTeA + tTab * (yTeB - yTeA);
    keptRegions.push({ group: 'vtail_tab', matchGroup: isWing, poly: [mapW(keelMm, yH0), mapW(xA, yTeA), mapW(xOut, yOut)] });
    cutPoly = [mapW(0, yTe0), mapW(keelMm, yH0), mapW(xOut, yOut), mapW(xB, yTeB), mapW(xC, yTeC), mapW(xC, yLeC)];
  }
  opCutHalfRegions(state, steps, keptRegions, [cutPoly], {
    kind: 'sawtooth',
    title: 'Cut Rear V-Notch & Tips',
    instruction: keepVTailTab
      ? 'With both wings stacked, cut along the red dashed line to carve the rear V-notch and clipped wingtips, keeping the small tail triangles attached.'
      : 'With both wings stacked, cut along the red dashed line to carve the rear V-notch and clipped wingtips.',
    landmark: `${Math.round(saw * 100)}% W-chevron`,
  });

  opOpenWings(state, steps, keelMm, {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
  }, {
    title: 'Open Stealth Wings',
    instruction: `Open both wings to match the Front Profile below (${Math.round(halfSpanMm * 2)} mm span, ${tiltPhrase(p.dihedral_deg)}).`,
    landmark: `${p.dihedral_deg.toFixed(1)}° tilt`,
  });

  const cosD = Math.cos(p.dihedral_deg * DEG);
  const yNoseTop = Math.min(...state.faces.flatMap((f) => f.pts.map((pt) => pt[1])));
  opConicalDorsalRidge(state, steps, {
    yApex: yNoseTop,
    xShoulderR: (xA - keelMm) * cosD,
    yShoulder: yTeA,
    ySpineEnd: yTe0,
    heightMm: 17,
    style: 'pyramid',
    title: 'Raise 3D Pyramid Body',
    instruction: 'Lift the red centerline up and press the two blue dashed lines down to raise a ~17 mm pointed top ridge (check Front Profile below).',
    landmark: '~17 mm pyramid ridge',
  });

  if (keepVTailTab) {
    opWingletOrPleatStep(state, steps, {
      xFoldR: xA - keelMm,
      yTop: Math.max(120, yTeA - 42),
      yBot: yTeA,
      heightMm: p.winglet_height_mm,
      cantDeg: p.winglet_cant_deg,
      isPleat: false,
      isInboard: true,
      hingeR: [[0, yH0], [(xA - keelMm) * cosD, yTeA]],
      title: 'Fold V-Tail Fins Up',
      instruction: `Fold the two small rear tail tabs up along the blue dashed lines, angled ${Math.round(p.winglet_cant_deg)}° outward (check Front Profile below).`,
      landmark: `${Math.round(p.winglet_cant_deg)}° V-tail`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildF22(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;
  const keelMm = Math.max(2, p.keel_depth_mm);
  const halfSpanMm = clamp(ctx.halfSpanMm, 44, hw - keelMm);

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  opSymmetricFold(state, steps, [0, 0], [hw, hw], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, 12], ctrl: [-hw * 0.48, 28], to: [-8, hw - 14] },
      { kind: 'valley', from: [hw - 8, 12], ctrl: [hw * 0.48, 28], to: [8, hw - 14] },
    ],
  });

  const f22LockShift = (Math.round(p.nose_lock_layers) - 2) * 7.0;
  const yFold = clamp(H - ctx.lengthMm - 20 + f22LockShift, 28, hw * 0.92);
  opSingleFold(state, steps, [-hw, yFold], [hw, yFold], -1, {
    kind: 'nose_down',
    fold: 'valley',
    title: 'Fold Nose Stack Down',
    instruction: `Fold the nose peak straight down along the blue dashed line (${Math.round(yFold)} mm from top) for front weight.`,
    landmark: `${Math.round(yFold)} mm down`,
    arrows: [{ kind: 'valley', from: [0, 12], ctrl: [24, yFold * 0.7], to: [0, Math.min(H - 12, 2 * yFold - 8)] }],
  });

  const f22SweepAdj = clamp((ctx.sweepDeg - 42) * 1.1, -18, 22);
  opSymmetricFold(state, steps, [0, yFold], [hw, clamp(yFold + hw * 1.15 - f22SweepAdj, yFold + 70, H - 14)], -1, {
    kind: 'taper',
    fold: 'valley',
    title: `${Math.round(ctx.sweepDeg)}° Diamond Wing Taper`,
    instruction: 'Fold both upper shoulders inward along the blue dashed lines to shape the narrow nose and swept diamond wings.',
    landmark: `${Math.round(ctx.sweepDeg)}° sweep`,
    arrows: [
      { kind: 'valley', from: [-hw + 8, yFold + 12], ctrl: [-hw * 0.46, yFold + 34], to: [-10, yFold + hw * 0.7] },
      { kind: 'valley', from: [hw - 8, yFold + 12], ctrl: [hw * 0.46, yFold + 34], to: [10, yFold + hw * 0.7] },
    ],
  });

  opFoldInHalf(state, steps, {
    fold: 'mountain',
    title: 'Fold Away in Half',
    instruction: 'Fold the left side away from you along the red line so the smooth upper side faces out.',
    landmark: 'spine vertical',
  });

  opFoldWingsDown(state, steps, keelMm, {
    title: 'Fold Wings Down',
    instruction: `Fold both halves down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  // Cut main clipped-diamond wing + aft horizontal stabilators cleanly from stacked half
  const yStart = yFold;
  const L = H - yFold;
  const xIn = keelMm + halfSpanMm * 0.24;
  const xTip = keelMm + halfSpanMm;
  const yWLeIn = yStart + L * 0.22;
  const yWLeTip = yWLeIn + (xTip - xIn) * Math.tan(Math.max(24, ctx.sweepDeg) * DEG);
  const yWTeIn = Math.min(H - 52, yStart + L * 0.72);
  const yWTeTip = Math.min(yWTeIn - 2, Math.max(yWLeTip + 18, yWTeIn - (xTip - xIn) * Math.tan(17 * DEG)));
  const xStOut = keelMm + halfSpanMm * 0.64;
  const yStLeIn = yWTeIn + 18;
  const yStTe = Math.min(H - 2, yStart + L * 0.99);
  const yStLeOut = Math.min(yStTe - 4, yStLeIn + (xStOut - xIn) * Math.tan(38 * DEG));
  const keepTwinTab = p.winglet_height_mm > 2;

  const mapW = (x, y) => [2 * keelMm - x, y];
  const keptRegions = [
    { group: 'wing', poly: [mapW(0, yStart), mapW(xIn, yWLeIn), mapW(xIn, yWTeIn), mapW(0, yStTe)] },
    { group: 'wing', poly: [mapW(xIn, yWLeIn), mapW(xTip, yWLeTip), mapW(xTip, yWTeTip), mapW(xIn, yWTeIn)] },
    { group: 'wing', poly: [mapW(xIn, yStLeIn), mapW(xStOut, yStLeOut), mapW(xStOut, yStTe), mapW(xIn, yStTe)] },
  ];
  let cutAft = [mapW(xTip, yWTeTip), mapW(xIn, yWTeIn), mapW(xIn, yStLeIn), mapW(xStOut, yStLeOut), mapW(xStOut, yStTe)];
  if (keepTwinTab) {
    const xFinOut = Math.min(xStOut - 2, xIn + clamp(p.winglet_height_mm, 8, 20));
    const yFinTop = yWTeIn + 2;
    const yFinBot = Math.min(yStLeIn + 2, yStLeIn + (xFinOut - xIn) * Math.tan(38 * DEG) - 1);
    keptRegions.push({
      group: 'vtail_tab',
      poly: [mapW(xIn, yWTeIn), mapW(xFinOut, yFinTop), mapW(xFinOut, yFinBot), mapW(xIn, yStLeIn)],
    });
    cutAft = [mapW(xTip, yWTeTip), mapW(xIn, yWTeIn), mapW(xFinOut, yFinTop), mapW(xFinOut, yFinBot), mapW(xIn, yStLeIn), mapW(xStOut, yStLeOut), mapW(xStOut, yStTe)];
  }
  opCutHalfRegions(state, steps, keptRegions, [cutAft], {
    kind: 'cut_stabilators',
    title: 'Cut Wings & Rear Tail',
    instruction: keepTwinTab
      ? 'With both layers stacked, cut along the red dashed line to notch out the space between main wing and rear tail, keeping the small fin tab attached.'
      : 'With both layers stacked, cut along the red dashed line to notch out the space between the main wing and rear horizontal tail.',
    landmark: 'main wing + tail',
  });

  opOpenWings(state, steps, keelMm, {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
  }, {
    title: 'Open F-22 Wings',
    instruction: `Open both main wings and rear tail flaps to match the Front Profile below (${Math.round(halfSpanMm * 2)} mm span, ${p.dihedral_deg.toFixed(1)}° tilt).`,
    landmark: `${Math.round(halfSpanMm * 2)} mm span`,
  });

  if (keepTwinTab) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xIn - keelMm,
      yTop: yWTeIn,
      yBot: yStLeIn,
      heightMm: p.winglet_height_mm,
      cantDeg: p.winglet_cant_deg,
      isPleat: false,
      isInboard: true,
      hingeR: [[(xIn - keelMm) * cosD, yWTeIn], [(xIn - keelMm) * cosD, yStLeIn]],
      title: 'Fold Twin Tails Up',
      instruction: `Fold the two hinged tail tabs up along the blue dashed lines, angled ${p.winglet_cant_deg.toFixed(1)}° outward (check Front Profile below).`,
      landmark: `${p.winglet_cant_deg.toFixed(1)}° twin tails`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

function buildX29(state, steps, p, ctx) {
  const { W, H } = state;
  const hw = W * 0.5;
  const keelMm = Math.max(2, p.keel_depth_mm);
  const halfSpanMm = clamp(ctx.halfSpanMm, 42, hw - keelMm);
  const x29Lock = Math.round(p.nose_lock_layers);

  opFoldUnfold(state, steps, [{ p0: [0, 0], p1: [0, H], fold: 'valley' }], {
    kind: 'center',
    title: 'Centerline Reference',
    instruction: 'Fold the sheet in half lengthwise along the blue dashed line, crease sharply, and unfold.',
    landmark: '1/2 midline',
    arrows: [{ kind: 'fold_unfold', from: [hw * 0.72, H * 0.45], ctrl: [0, H * 0.34], to: [-hw * 0.72, H * 0.45] }],
  });

  let yTopRef = 0;
  let yBotRef = H;
  if (x29Lock >= 1) {
    // Stabilized X-29: front nose cuff(s) double paper mass ahead of the forward-swept wings
    const nCuffs = Math.min(x29Lock, 3);
    const cuffStep = 24;
    for (let k = 1; k <= nCuffs; k++) {
      const yFold = cuffStep * k;
      const yFrom = k === 1 ? 8 : Math.max(6, cuffStep * (k - 1) + 4);
      opSingleFold(state, steps, [-hw, yFold], [hw, yFold], -1, {
        kind: k === nCuffs ? 'lock' : 'nose_cuff',
        fold: 'valley',
        title: k === 1 ? 'Fold Nose Cuff Down' : 'Roll Nose Weight Down',
        instruction: `Fold the front edge down ${Math.round(cuffStep)} mm along the blue dashed line to move balance ahead of the forward-swept wings.`,
        landmark: `${Math.round(yFold)} mm nose cuff`,
        arrows: [{ kind: 'valley', from: [0, yFrom], ctrl: [20, yFold], to: [0, Math.min(H - 12, 2 * yFold - yFrom)] }],
      });
    }
    yTopRef = cuffStep * nCuffs;
  }

  opSymmetricFold(state, steps, [0, yTopRef], [hw, Math.min(H - 10, yTopRef + hw)], -1, {
    kind: 'nose',
    fold: 'valley',
    title: 'Top Corners to Center',
    instruction: 'Fold both top corners inward along the blue dashed lines to meet at the center crease.',
    landmark: '45° nose',
    arrows: [
      { kind: 'valley', from: [-hw + 8, yTopRef + 12], ctrl: [-hw * 0.48, yTopRef + 28], to: [-8, yTopRef + hw - 14] },
      { kind: 'valley', from: [hw - 8, yTopRef + 12], ctrl: [hw * 0.48, yTopRef + 28], to: [8, yTopRef + hw - 14] },
    ],
  });

  if (x29Lock === 0) {
    // Authentic FBW X-29: bottom aft cuff shifts folded paper mass behind the forward-swept Neutral Point
    const yAftCuff = H - 30;
    opSingleFold(state, steps, [-hw, yAftCuff], [hw, yAftCuff], 1, {
      kind: 'aft_cuff',
      fold: 'valley',
      title: 'Fold Aft Engine Cuff Up',
      instruction: 'Fold the bottom 30 mm edge up along the blue dashed line to match the real rear-heavy jet layout.',
      landmark: '30 mm aft cuff',
      arrows: [{ kind: 'valley', from: [0, H - 4], ctrl: [20, yAftCuff], to: [0, yAftCuff - 28] }],
    });
    yBotRef = yAftCuff;
  }

  const yEdge = clamp(yTopRef + hw / Math.tan(30 * DEG), yTopRef + hw * 1.15, yBotRef - 18);
  opSymmetricFold(state, steps, [0, yTopRef], [hw, yEdge], -1, {
    kind: 'taper',
    fold: 'valley',
    title: 'Narrow Body Blank',
    instruction: 'Fold both slanted outer edges inward along the blue dashed lines to make a slim 2-layer body ready for cutting.',
    landmark: 'fuselage blank',
    arrows: [
      { kind: 'valley', from: [-hw * 0.72, yTopRef + hw * 0.75], ctrl: [-hw * 0.36, yTopRef + hw * 0.90], to: [-8, yTopRef + hw * 1.08] },
      { kind: 'valley', from: [hw * 0.72, yTopRef + hw * 0.75], ctrl: [hw * 0.36, yTopRef + hw * 0.90], to: [8, yTopRef + hw * 1.08] },
    ],
  });

  opFoldInHalf(state, steps, {
    fold: 'valley',
    title: 'Fold in Half',
    instruction: 'Fold the left half onto the right half along the blue dashed center line.',
    landmark: 'spine vertical',
  });

  const yFinStart = yBotRef - 62;
  const xFinBase = 26;
  opFoldUnfold(state, steps, [{ p0: [0, yFinStart], p1: [xFinBase, yBotRef], fold: 'valley' }], {
    kind: 'fin_crease',
    title: 'Pre-Crease Tail Fin',
    instruction: 'Fold the bottom rear corner diagonally up along the blue dashed line, crease sharply, and unfold.',
    landmark: 'fin diagonal',
    arrows: [{ kind: 'fold_unfold', from: [3, yBotRef - 4], ctrl: [20, yBotRef - 14], to: [40, yBotRef - 22] }],
  });

  opInsideReverseTailFin(state, steps, yFinStart, xFinBase, yBotRef, {
    title: 'Pop Up Tail Fin',
    instruction: 'Open the rear fold slightly and push the bottom corner up inside along the amber dotted line so the tail fin stands up.',
    landmark: 'reverse-fold fin',
  });

  opFoldWingsDown(state, steps, keelMm, {
    title: 'Fold Wings Down',
    instruction: `Fold both wing blanks down along the blue dashed line, leaving ${aOrAnMm(p.keel_depth_mm)} bottom grip ridge (keel).`,
    landmark: `${Math.round(p.keel_depth_mm)} mm keel`,
  });

  // Cut exact forward-swept wing + close-coupled forward canard + aft strake matched to Wind Tunnel L
  const yNose = Math.max(yTopRef, clamp(yBotRef - ctx.lengthMm, yTopRef, yBotRef - 160));
  const L = yBotRef - yNose;
  const xRoot = keelMm + 10;
  const xCanTip = keelMm + halfSpanMm * 0.34;
  const xTip = keelMm + halfSpanMm;
  const yCanLeIn = yNose + L * 0.24;
  const yCanTeIn = yNose + L * 0.38;
  const yCanLeOut = yNose + L * 0.30;
  const yCanTeOut = yNose + L * 0.39;
  const yWLeRoot = yNose + L * 0.54;
  const tanFwd = Math.tan(Math.min(-10, ctx.sweepDeg) * DEG); // negative!
  const yWLeTip = Math.max(yCanTeOut + 12, yWLeRoot + (xTip - xRoot) * tanFwd);
  const yWTeRoot = Math.min(yBotRef - 34, yWLeRoot + L * 0.25);
  const yWTeTip = Math.max(yWLeTip + 22, yWTeRoot + (xTip - xRoot) * tanFwd * 1.12);
  const xStrakeOut = keelMm + halfSpanMm * 0.30;
  const yStrakeLe = Math.min(yBotRef - 24, yWTeRoot + 6);
  const yStrakeTe = Math.min(yBotRef - 2, yNose + L);

  const mapW = (x, y) => [2 * keelMm - x, y];
  const keptRegions = [
    { group: 'wing', poly: [mapW(0, yNose), mapW(xRoot, yCanLeIn), mapW(xRoot, yStrakeTe), mapW(0, yStrakeTe)] },
    { group: 'wing', poly: [mapW(xRoot, yCanLeIn), mapW(xCanTip, yCanLeOut), mapW(xCanTip, yCanTeOut), mapW(xRoot, yCanTeIn)] },
    { group: 'wing', poly: [mapW(xRoot, yWLeRoot), mapW(xTip, yWLeTip), mapW(xTip, yWTeTip), mapW(xRoot, yWTeRoot)] },
    { group: 'wing', poly: [mapW(xRoot, yStrakeLe), mapW(xStrakeOut, yStrakeLe + 4), mapW(xStrakeOut, yStrakeTe), mapW(xRoot, yStrakeTe)] },
  ];
  const cutGuide = [
    [mapW(xCanTip, yCanLeOut), mapW(xCanTip, yCanTeOut), mapW(xRoot, yCanTeIn), mapW(xRoot, yWLeRoot), mapW(xTip, yWLeTip), mapW(xTip, yWTeTip), mapW(xRoot, yWTeRoot), mapW(xRoot, yStrakeLe), mapW(xStrakeOut, yStrakeLe + 4)],
  ];
  opCutHalfRegions(state, steps, keptRegions, cutGuide, {
    kind: 'cut_fwd_sweep',
    skipGroups: ['dorsal_fin'],
    title: 'Cut Forward-Swept Wings',
    instruction: `With both layers stacked, cut along the red dashed line to carve the ${Math.round(ctx.sweepDeg)}° forward-swept wings, front small wings, and rear tail tabs.`,
    landmark: `${Math.round(ctx.sweepDeg)}° forward sweep`,
  });

  opOpenWings(state, steps, keelMm, {
    dihedDeg: p.dihedral_deg,
    wingsAlreadyFoldedDown: true,
    dorsalFinMm: 32,
  }, {
    title: 'Open Forward-Swept Wings',
    instruction: `Open all wings to match the Front Profile below (${Math.round(halfSpanMm * 2)} mm span, ${tiltPhrase(p.dihedral_deg)}) with the tail fin upright.`,
    landmark: `${Math.round(halfSpanMm * 2)} mm span`,
  });

  if (p.winglet_height_mm > 2) {
    const cosD = Math.cos(p.dihedral_deg * DEG);
    const xTipFold = clamp(halfSpanMm * cosD, 24, (hw - keelMm - 6) * cosD);
    opWingletOrPleatStep(state, steps, {
      xFoldR: xTipFold, yTop: yWLeTip, yBot: yWTeTip,
      heightMm: p.winglet_height_mm, cantDeg: p.winglet_cant_deg,
      isPleat: false, isInboard: false,
      title: 'Wingtip Stabilizers',
      instruction: `Fold both outer wingtips up along the blue dashed lines (${Math.round(p.winglet_height_mm)} mm tall; check Front Profile below).`,
      landmark: `${Math.round(p.winglet_height_mm)} mm fin`,
    });
  }

  if (Math.abs(p.elevator_deg) > 0.3 || Math.abs(p.camber_pct) > 0.3) {
    opTrimReflex(state, steps, { elevDeg: p.elevator_deg, camberPct: p.camber_pct });
  }
}

/**
 * Run the complete physical & geometric origami folding simulation for an origami aircraft spec.
 * Returns exact steps, normalized unfolded Master Crease Map creases, tools_required, and summary metrics.
 */
export function simulateOrigamiBlueprint(spec, sheet, geomCtx = null) {
  const p = spec.origami;
  const isLandscape = p.family === 'b2';
  const W = isLandscape ? sheet.lengthMm : sheet.widthMm;
  const H = isLandscape ? sheet.widthMm : sheet.lengthMm;

  const ctx = geomCtx || {
    lengthMm: isLandscape ? 112 : 244,
    halfSpanMm: (isLandscape ? W : sheet.widthMm) * 0.5 * p.wing_span_ratio,
    sweepDeg: p.sweep_deg,
    dihedDeg: p.dihedral_deg,
    elevDeg: p.elevator_deg,
    wingCam: p.camber_pct / 100,
    effNoseRatio: p.nose_fold_ratio,
    sawVal: p.trailing_sawtooth,
  };

  const state = makeInitialState(W, H);
  const steps = [];

  switch (p.family) {
    case 'b2':
      buildB2(state, steps, p, ctx);
      break;
    case 'nakamura':
      buildNakamuraOrFloater(state, steps, p, ctx, false);
      break;
    case 'floater':
      buildNakamuraOrFloater(state, steps, p, ctx, true);
      break;
    case 'dart':
      buildDart(state, steps, p, ctx);
      break;
    case 'glider':
      buildSuzanneGlider(state, steps, p, ctx);
      break;
    case 'canard':
      buildCanardOrTyphoon(state, steps, p, ctx, false);
      break;
    case 'typhoon':
      buildCanardOrTyphoon(state, steps, p, ctx, true);
      break;
    case 'shuttle':
      buildShuttle(state, steps, p, ctx);
      break;
    case 'concorde':
      buildConcorde(state, steps, p, ctx);
      break;
    case 'sr71':
      buildSR71(state, steps, p, ctx);
      break;
    case 'f117':
      buildF117(state, steps, p, ctx);
      break;
    case 'f22':
      buildF22(state, steps, p, ctx);
      break;
    case 'x29':
      buildX29(state, steps, p, ctx);
      break;
    default:
      throw new Error(`Unknown origami aircraft family: "${p.family}"`);
  }

  const toolsSet = new Set();
  for (const st of steps) {
    for (const t of st.tools || []) toolsSet.add(t);
  }
  const toolsRequired = Array.from(toolsSet);

  const normCreases = state.creases.map((c) => ({
    x1: c.u1 / W,
    y1: c.v1 / H,
    x2: c.u2 / W,
    y2: c.v2 / H,
    fold: c.fold,
    step: c.step,
  }));

  const finalState = steps[steps.length - 1].afterState;
  const fxs = finalState.faces.flatMap((f) => f.pts.map((pt) => pt[0]));
  const fys = finalState.faces.flatMap((f) => f.pts.map((pt) => pt[1]));
  const spanMm = Math.max(...fxs) - Math.min(...fxs);
  const lengthMm = Math.max(...fys) - Math.min(...fys);
  const massProps = computeFoldedMassProps(steps, W, H);

  return {
    W,
    H,
    isLandscape,
    steps,
    creases: normCreases,
    toolsRequired,
    discardedAreaMm2: state.discardedAreaMm2,
    discardedAreaPct: (state.discardedAreaMm2 / (W * H)) * 100,
    finalDimsMm: { spanMm, lengthMm },
    massProps,
  };
}

/**
 * Integrate exact polygon areas and longitudinal centroids across the last flat-folded
 * sheet state so 3D physics derives aircraft mass and CG directly from the real folded paper.
 */
function computeFoldedMassProps(steps, W, H) {
  let target = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].afterState && steps[i].afterState.isFlatStep) {
      target = steps[i].afterState;
      break;
    }
  }
  if (!target) target = steps[steps.length - 1].afterState;

  let minY = Infinity;
  let maxY = -Infinity;
  let sumA = 0;
  let sumAY = 0;
  for (const f of target.faces) {
    const pts = f.pts;
    let a2 = 0;
    let cyAcc = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      const cr = x0 * y1 - x1 * y0;
      a2 += cr;
      cyAcc += (y0 + y1) * cr;
      if (y0 < minY) minY = y0;
      if (y0 > maxY) maxY = y0;
    }
    const absA = Math.abs(0.5 * a2);
    if (absA > 1e-6 && Math.abs(a2) > 1e-6) {
      const fcy = cyAcc / (3 * a2);
      sumA += absA;
      sumAY += absA * fcy;
    }
  }
  const len = Math.max(1, maxY - minY);
  const cgY = sumA > 1e-6 ? sumAY / sumA : minY + 0.5 * len;
  return {
    keptAreaFrac: clamp(sumA / Math.max(1, W * H), 0.15, 1.0),
    cgFracX: clamp((cgY - minY) / len, 0.12, 0.85),
    lengthMm: len,
  };
}

/**
 * Automated mathematical verifier checking edge-length isometry, area conservation,
 * step continuity (After(k) === Before(k+1)), crease bounds, and tool honesty.
 */
export function verifyOrigamiSimulation(sim) {
  const errors = [];
  const origArea = sim.W * sim.H;
  let maxEdgeErrMm = 0;
  let maxAreaErrMm2 = 0;
  let continuityOk = true;
  let creasesInBoundsOk = true;

  for (let i = 0; i < sim.steps.length; i++) {
    const st = sim.steps[i];
    if (i > 0) {
      const prevA = sim.steps[i - 1].afterState;
      const curB = st.beforeState;
      if (prevA.faces.length !== curB.faces.length) {
        continuityOk = false;
        errors.push(`Step ${st.step} continuity face count mismatch (${prevA.faces.length} vs ${curB.faces.length})`);
      } else {
        for (let fi = 0; fi < prevA.faces.length; fi++) {
          const p0 = prevA.faces[fi].pts[0];
          const p1 = curB.faces[fi].pts[0];
          if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) > 1e-3) {
            continuityOk = false;
            errors.push(`Step ${st.step} continuity vertex mismatch on face ${fi}`);
            break;
          }
        }
      }
    }

    if (st.afterState.isFlatStep) {
      let sumArea = 0;
      for (const f of st.afterState.faces) {
        sumArea += polyArea(f.pts);
        const n = f.pts.length;
        for (let vi = 0; vi < n; vi++) {
          const vj = (vi + 1) % n;
          const l1 = Math.hypot(f.pts[vj][0] - f.pts[vi][0], f.pts[vj][1] - f.pts[vi][1]);
          const l2 = Math.hypot(f.sheetPts[vj][0] - f.sheetPts[vi][0], f.sheetPts[vj][1] - f.sheetPts[vi][1]);
          const err = Math.abs(l1 - l2);
          if (err > maxEdgeErrMm) maxEdgeErrMm = err;
        }
      }
      const areaErr = Math.abs(sumArea + st.afterState.discardedAreaMm2 - origArea);
      if (areaErr > maxAreaErrMm2) maxAreaErrMm2 = areaErr;
    }
  }

  for (const c of sim.creases) {
    if (c.x1 < -1e-4 || c.x1 > 1.0001 || c.x2 < -1e-4 || c.x2 > 1.0001 || c.y1 < -1e-4 || c.y1 > 1.0001 || c.y2 < -1e-4 || c.y2 > 1.0001) {
      creasesInBoundsOk = false;
      errors.push(`Crease out of sheet bounds: (${c.x1.toFixed(3)},${c.y1.toFixed(3)})->(${c.x2.toFixed(3)},${c.y2.toFixed(3)})`);
    }
  }

  const hasCutCrease = sim.creases.some((c) => c.fold === 'cut');
  const claimsScissors = sim.toolsRequired.includes('Scissors');
  const toolsHonest = hasCutCrease === claimsScissors && (claimsScissors || sim.discardedAreaMm2 < 1e-2);
  if (!toolsHonest) {
    errors.push(`Tool honesty mismatch: hasCutCrease=${hasCutCrease}, claimsScissors=${claimsScissors}, discardedArea=${sim.discardedAreaMm2.toFixed(1)}mm^2`);
  }
  if (maxEdgeErrMm > 1e-2) errors.push(`Edge isometry error ${maxEdgeErrMm.toFixed(4)} mm > 0.01 mm`);
  if (maxAreaErrMm2 > 1.0) errors.push(`Area conservation error ${maxAreaErrMm2.toFixed(2)} mm^2 > 1.0 mm^2`);

  return {
    ok: errors.length === 0,
    maxEdgeErrMm,
    maxAreaErrMm2,
    continuityOk,
    creasesInBoundsOk,
    toolsHonest,
    errors,
  };
}

// ---------- SVG Rendering ----------

function computeStateBounds(state) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const f of state.faces) {
    for (const p of f.pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  if (state.dorsalRidgeOverlay) {
    if (state.dorsalRidgeOverlay.yApex < minY) minY = state.dorsalRidgeOverlay.yApex;
    if (state.dorsalRidgeOverlay.ySpineEnd > maxY) maxY = state.dorsalRidgeOverlay.ySpineEnd;
  }
  if (!Number.isFinite(minX)) return { minX: -50, maxX: 50, minY: 0, maxY: 100 };
  return { minX, maxX, minY, maxY };
}

function drawScissorGlyph(cx, cy, color, halo) {
  return `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) scale(0.82)">
    <circle cx="0.5" cy="0" r="10.5" fill="${halo}" fill-opacity="0.9"/>
    <g stroke="${color}" stroke-width="1.9" fill="none" stroke-linecap="round">
      <circle cx="-5.5" cy="4.6" r="3.2"/>
      <circle cx="-5.5" cy="-4.6" r="3.2"/>
      <line x1="-2.9" y1="3.1" x2="8.2" y2="-4.0"/>
      <line x1="-2.9" y1="-3.1" x2="8.2" y2="4.0"/>
    </g>
  </g>`;
}

/** Subtract interval [c0, c1] from sorted disjoint intervals array. */
function subtractInterval(intervals, c0, c1) {
  const out = [];
  for (const [s0, s1] of intervals) {
    if (c1 <= s0 + 0.08 || c0 >= s1 - 0.08) {
      out.push([s0, s1]);
    } else {
      if (c0 > s0 + 0.08) out.push([s0, c0]);
      if (c1 < s1 - 0.08) out.push([c1, s1]);
    }
  }
  return out;
}

/**
 * Stroke only true outer/fold edges of stacked paper polygons, suppressing artificial
 * interior seams created by splitting concave shapes into coplanar convex strips.
 */
function strokeTrueFaceEdges(sorted, tx, ty, pal) {
  const emitted = [];
  const lineTags = [];
  for (let idx = sorted.length - 1; idx >= 0; idx--) {
    const f = sorted[idx];
    let strokeCol = pal.paperStroke;
    let strokeW = 1.25;
    if (f.group === 'dorsal_fin') {
      strokeCol = pal.warn;
      strokeW = 1.5;
    } else if (f.group === 'lock_tab') {
      strokeCol = pal.pass;
      strokeW = 1.45;
    } else if (f.group === 'winglet') {
      strokeCol = pal.primary;
      strokeW = 1.45;
    } else if (f.group === 'keel') {
      strokeCol = pal.muted;
      strokeW = 1.1;
    }

    const n = f.pts.length;
    for (let i = 0; i < n; i++) {
      const a = f.pts[i];
      const b = f.pts[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const L = Math.hypot(dx, dy);
      if (L < 0.25) continue;

      const ux = dx / L;
      const uy = dy / L;
      const nx = -uy;
      const ny = ux;
      const isSpine = Math.abs(a[0]) < 0.25 && Math.abs(b[0]) < 0.25;
      let intervals = [[0, L]];

      // 1. Suppress interior seams shared by coplanar same-group/same-side/same-z strips
      if (!isSpine) {
        for (const g of sorted) {
          if (g === f || g.group !== f.group || g.side !== f.side || Math.abs(g.z - f.z) >= 0.005) continue;
          const m = g.pts.length;
          for (let j = 0; j < m; j++) {
            const c = g.pts[j];
            const d = g.pts[(j + 1) % m];
            const dc = (c[0] - a[0]) * nx + (c[1] - a[1]) * ny;
            const dd = (d[0] - a[0]) * nx + (d[1] - a[1]) * ny;
            if (Math.abs(dc) > 0.15 || Math.abs(dd) > 0.15) continue;
            const tc = (c[0] - a[0]) * ux + (c[1] - a[1]) * uy;
            const td = (d[0] - a[0]) * ux + (d[1] - a[1]) * uy;
            const t0 = Math.min(tc, td);
            const t1 = Math.max(tc, td);
            if (t1 <= 0.1 || t0 >= L - 0.1) continue;
            intervals = subtractInterval(intervals, t0, t1);
            if (intervals.length === 0) break;
          }
          if (intervals.length === 0) break;
        }
      }

      // 2. Deduplicate identical/overlapping collinear strokes across stacked plies
      if (intervals.length > 0) {
        for (const em of emitted) {
          const dc = (em.ax - a[0]) * nx + (em.ay - a[1]) * ny;
          const dd = (em.bx - a[0]) * nx + (em.by - a[1]) * ny;
          if (Math.abs(dc) > 0.18 || Math.abs(dd) > 0.18) continue;
          const tc = (em.ax - a[0]) * ux + (em.ay - a[1]) * uy;
          const td = (em.bx - a[0]) * ux + (em.by - a[1]) * uy;
          const t0 = Math.min(tc, td);
          const t1 = Math.max(tc, td);
          if (t1 <= 0.1 || t0 >= L - 0.1) continue;
          intervals = subtractInterval(intervals, t0, t1);
          if (intervals.length === 0) break;
        }
      }

      for (const [s0, s1] of intervals) {
        if (s1 - s0 < 0.4) continue;
        const p0x = a[0] + ux * s0;
        const p0y = a[1] + uy * s0;
        const p1x = a[0] + ux * s1;
        const p1y = a[1] + uy * s1;
        emitted.push({ ax: p0x, ay: p0y, bx: p1x, by: p1y });
        lineTags.push(`<line x1="${tx(p0x).toFixed(1)}" y1="${ty(p0y).toFixed(1)}" x2="${tx(p1x).toFixed(1)}" y2="${ty(p1y).toFixed(1)}" stroke="${strokeCol}" stroke-width="${strokeW}" stroke-linecap="round"/>`);
      }
    }
  }
  return lineTags.reverse().join('');
}

function renderFrontProfileInset(fp, bFp, aFp, W, yDiv, H, pal, idTag, frontAction = null) {
  let out = `<line x1="14" y1="${yDiv}" x2="${W - 14}" y2="${yDiv}" stroke="${pal.muted}" stroke-opacity="0.28" stroke-width="1"/>`;
  out += `<text x="${W * 0.5}" y="${yDiv + 11}" text-anchor="middle" fill="${pal.muted}" font-size="8.2" font-family="monospace">FRONT PROFILE</text>`;
  if (!fp) {
    out += `<text x="${W * 0.5}" y="${yDiv + 42}" text-anchor="middle" fill="${pal.muted}" fill-opacity="0.72" font-size="8" font-family="monospace">(folded flat)</text>`;
    return out;
  }

  const profiles = [bFp, aFp].filter(Boolean);
  const maxHalf = Math.max(40, ...profiles.map((p) => p.halfSpanMm)) + 10;
  let maxUp = frontAction ? 20 : 10;
  let maxDn = 6;
  for (const p of profiles) {
    const tipZ = p.halfSpanMm * Math.tan((p.dihedDeg || 0) * DEG);
    if (tipZ > maxUp) maxUp = tipZ;
    if (-tipZ > maxDn) maxDn = -tipZ;
    if (p.keelMm > maxDn) maxDn = p.keelMm;
    if (p.dorsalFinMm > maxUp) maxUp = p.dorsalFinMm + (p.dorsalRidge ? p.dorsalRidge.heightMm * 0.55 : 0);
    if (p.dorsalRidge && p.dorsalRidge.heightMm > maxUp) maxUp = p.dorsalRidge.heightMm;
    if (p.winglets) {
      const wz = p.winglets.xMm * Math.tan((p.dihedDeg || 0) * DEG);
      const wh = p.winglets.heightMm * Math.cos((p.winglets.cantDeg || 0) * DEG);
      if (wz + wh > maxUp) maxUp = wz + wh;
    }
  }
  maxUp *= 1.18;

  const bandTop = yDiv + 24;
  const bandBot = H - 8;
  const bandH = bandBot - bandTop;
  const xScale = Math.min((W - 44) / (2 * maxHalf), 1.35);
  const yScale = Math.min(bandH / Math.max(20, maxUp + maxDn), 1.15);
  const cx = W * 0.5;
  const y0 = bandTop + maxUp * yScale + 0.5 * (bandH - (maxUp + maxDn) * yScale);
  const tanD = Math.tan((fp.dihedDeg || 0) * DEG);
  const px = (x) => cx + x * xScale;
  const py = (z) => y0 - z * yScale;
  const clampY = (y) => clamp(y, bandTop + 1, bandBot - 1);

  // Ventral V-keel
  if (fp.keelMm > 0.5) {
    out += `<polyline points="${px(-1.5).toFixed(1)},${py(0).toFixed(1)} ${cx.toFixed(1)},${py(-fp.keelMm).toFixed(1)} ${px(1.5).toFixed(1)},${py(0).toFixed(1)}" fill="none" stroke="${pal.muted}" stroke-width="1.6" stroke-linejoin="round"/>`;
  }

  // Main wing span line with dihedral
  const tipZ = fp.halfSpanMm * tanD;
  out += `<line x1="${px(-fp.halfSpanMm).toFixed(1)}" y1="${py(tipZ).toFixed(1)}" x2="${px(0).toFixed(1)}" y2="${py(0).toFixed(1)}" stroke="${pal.paperStroke}" stroke-width="2.2" stroke-linecap="round"/>`;
  out += `<line x1="${px(0).toFixed(1)}" y1="${py(0).toFixed(1)}" x2="${px(fp.halfSpanMm).toFixed(1)}" y2="${py(tipZ).toFixed(1)}" stroke="${pal.paperStroke}" stroke-width="2.2" stroke-linecap="round"/>`;

  // Dorsal volumetric ridge (B-2 canopy tent, F-117 pyramid, Shuttle payload box)
  let ridgeLabel = '';
  if (fp.dorsalRidge && fp.dorsalRidge.heightMm > 0.5) {
    const hw = Math.min(fp.dorsalRidge.halfW, fp.halfSpanMm * 0.65);
    const rz = hw * tanD;
    const rh = fp.dorsalRidge.heightMm;
    if (fp.dorsalRidge.style === 'box') {
      const boxPts = [
        `${px(-hw).toFixed(1)},${py(rz).toFixed(1)}`,
        `${px(-hw).toFixed(1)},${py(rz + rh).toFixed(1)}`,
        `${px(hw).toFixed(1)},${py(rz + rh).toFixed(1)}`,
        `${px(hw).toFixed(1)},${py(rz).toFixed(1)}`,
      ].join(' ');
      out += `<polygon points="${boxPts}" fill="${pal.paperBack}" fill-opacity="0.92" stroke="${pal.primary}" stroke-width="1.6" stroke-linejoin="round"/>`;
    } else {
      const triPts = [
        `${px(-hw).toFixed(1)},${py(rz).toFixed(1)}`,
        `${cx.toFixed(1)},${py(rh).toFixed(1)}`,
        `${px(hw).toFixed(1)},${py(rz).toFixed(1)}`,
      ].join(' ');
      out += `<polygon points="${triPts}" fill="${pal.paperBack}" fill-opacity="0.92" stroke="${pal.fail}" stroke-width="1.6" stroke-linejoin="round"/>`;
    }
    ridgeLabel = `~${Math.round(rh)} mm`;
  }

  // Upright dorsal vertical tail fin (Shuttle, Concorde, Eurofighter, X-29)
  if (fp.dorsalFinMm > 1) {
    const finBaseZ = fp.dorsalRidge && fp.dorsalRidge.style === 'box' ? fp.dorsalRidge.heightMm * 0.55 : 0;
    const finTopZ = Math.min(maxUp * 0.94, finBaseZ + fp.dorsalFinMm);
    out += `<line x1="${cx.toFixed(1)}" y1="${py(finBaseZ).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${clampY(py(finTopZ)).toFixed(1)}" stroke="${pal.warn}" stroke-width="2.3" stroke-linecap="round"/>`;
  }

  // Wingtip winglets, mid-wing Z-pleat nacelles/rudders, or inboard V-tails/twin tails
  if (fp.winglets && fp.winglets.heightMm > 1) {
    const wx = fp.winglets.xMm;
    const wz = wx * tanD;
    const cantR = (fp.winglets.cantDeg || 0) * DEG;
    const wh = fp.winglets.heightMm;
    const dx = wh * Math.sin(cantR);
    const dz = wh * Math.cos(cantR);
    out += `<line x1="${px(wx).toFixed(1)}" y1="${py(wz).toFixed(1)}" x2="${px(wx + dx).toFixed(1)}" y2="${clampY(py(wz + dz)).toFixed(1)}" stroke="${pal.primary}" stroke-width="2.0" stroke-linecap="round"/>`;
    out += `<line x1="${px(-wx).toFixed(1)}" y1="${py(wz).toFixed(1)}" x2="${px(-wx - dx).toFixed(1)}" y2="${clampY(py(wz + dz)).toFixed(1)}" stroke="${pal.primary}" stroke-width="2.0" stroke-linecap="round"/>`;
  }

  // 3D motion arrows shown directly on BEFORE Front Profile for vertical shaping steps
  if (frontAction) {
    const arrowYTop = (y) => clamp(y, bandTop + 1, bandBot - 2);
    if (frontAction.kind === 'dorsal_ridge') {
      const hw = Math.min(frontAction.halfW || 18, fp.halfSpanMm * 0.5);
      const yLiftEnd = arrowYTop(py(Math.max(15, (frontAction.heightMm || 8) + 8)));
      const yLiftStart = Math.min(bandBot - 2, py(1.5));
      out += `<line x1="${cx.toFixed(1)}" y1="${yLiftStart.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yLiftEnd.toFixed(1)}" stroke="${pal.fail}" stroke-width="1.9" marker-end="url(#fpr-${idTag})"/>`;
      out += `<text x="${cx.toFixed(1)}" y="${Math.max(yDiv + 20, yLiftEnd - 3).toFixed(1)}" text-anchor="middle" fill="${pal.fail}" font-size="7.2" font-family="monospace">UP</text>`;
      for (const sx of [-1, 1]) {
        const xs = px(sx * hw);
        const yS = arrowYTop(py(hw * tanD + 16));
        const yE = Math.min(bandBot - 2, py(hw * tanD + 2));
        out += `<line x1="${xs.toFixed(1)}" y1="${yS.toFixed(1)}" x2="${xs.toFixed(1)}" y2="${yE.toFixed(1)}" stroke="${pal.primary}" stroke-width="1.6" marker-end="url(#fpb-${idTag})"/>`;
      }
    } else if (frontAction.kind === 'payload_box') {
      const hw = Math.min(frontAction.halfW || 14, fp.halfSpanMm * 0.45);
      const yEnd = arrowYTop(py(Math.max(14, (frontAction.heightMm || 10) + 6)));
      for (const sx of [-1, 1]) {
        const xs = px(sx * hw);
        out += `<line x1="${xs.toFixed(1)}" y1="${py(1.5).toFixed(1)}" x2="${xs.toFixed(1)}" y2="${yEnd.toFixed(1)}" stroke="${pal.flowAccent}" stroke-width="1.8" marker-end="url(#fpc-${idTag})"/>`;
      }
    } else if (frontAction.kind === 'pleat') {
      const wx = frontAction.xMm || fp.halfSpanMm * 0.48;
      const wz = wx * tanD;
      const yEnd = arrowYTop(py(wz + Math.max(14, frontAction.heightMm || 14)));
      for (const sx of [-1, 1]) {
        const x1 = px(sx * (wx + 8));
        const x2 = px(sx * (wx - 2));
        out += `<path d="M ${x1.toFixed(1)},${py(wz + 1).toFixed(1)} Q ${px(sx * (wx + 6)).toFixed(1)},${((py(wz + 1) + yEnd) * 0.5).toFixed(1)} ${x2.toFixed(1)},${yEnd.toFixed(1)}" fill="none" stroke="${pal.flowAccent}" stroke-width="1.8" marker-end="url(#fpc-${idTag})"/>`;
      }
    } else if (frontAction.kind === 'inboard') {
      const wx = frontAction.xMm || fp.halfSpanMm * 0.24;
      const wz = wx * tanD;
      const cantR = (frontAction.cantDeg || 28) * DEG;
      const wh = Math.max(14, frontAction.heightMm || 16);
      for (const sx of [-1, 1]) {
        const x1 = px(sx * (wx + 12));
        const y1 = py(wz + 1);
        const x2 = px(sx * (wx + wh * Math.sin(cantR)));
        const y2 = arrowYTop(py(wz + wh * Math.cos(cantR)));
        out += `<path d="M ${x1.toFixed(1)},${y1.toFixed(1)} Q ${px(sx * (wx + 13)).toFixed(1)},${(y2 + 6).toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" fill="none" stroke="${pal.primary}" stroke-width="1.7" marker-end="url(#fpb-${idTag})"/>`;
      }
    } else if (frontAction.kind === 'tip') {
      const wx = frontAction.xMm || fp.halfSpanMm * 0.85;
      const wz = wx * tanD;
      const yEnd = arrowYTop(py(wz + Math.max(14, frontAction.heightMm || 12)));
      for (const sx of [-1, 1]) {
        const x1 = px(sx * fp.halfSpanMm);
        const y1 = py(tipZ);
        const x2 = px(sx * (wx + 2));
        out += `<path d="M ${x1.toFixed(1)},${y1.toFixed(1)} Q ${px(sx * (fp.halfSpanMm + 2)).toFixed(1)},${(yEnd + 5).toFixed(1)} ${x2.toFixed(1)},${yEnd.toFixed(1)}" fill="none" stroke="${pal.primary}" stroke-width="1.7" marker-end="url(#fpb-${idTag})"/>`;
      }
    }
  }

  if (ridgeLabel) {
    out += `<text x="${W - 14}" y="${yDiv + 11}" text-anchor="end" fill="${pal.fail}" font-size="7.8" font-family="monospace">${ridgeLabel}</text>`;
  }
  return out;
}

/**
 * Render an exact simulated SVG diagram for a step's 'before' or 'after' state.
 * Both phases share one common scale box so paper size never jumps between Before and After.
 */
export function renderSimulatedStepSvg(stepObj, phase, pal) {
  const W = 240;
  const H = 282;
  const yDiv = 204;
  const state = phase === 'before' ? stepObj.beforeState : stepObj.afterState;
  const bFp = stepObj.beforeState.frontProfile || null;
  const aFp = stepObj.afterState.frontProfile || null;
  const hasFront = Boolean(bFp || aFp);

  const b1 = computeStateBounds(stepObj.beforeState);
  const b2 = computeStateBounds(stepObj.afterState);
  const minX = Math.min(b1.minX, b2.minX);
  const maxX = Math.max(b1.maxX, b2.maxX);
  const minY = Math.min(b1.minY, b2.minY);
  const maxY = Math.max(b1.maxY, b2.maxY);

  const spanX = Math.max(40, maxX - minX);
  const spanY = Math.max(40, maxY - minY);
  const padX = 24;
  const padTop = 24;
  const padBot = hasFront ? 90 : 20;
  const topMaxY = H - padBot;
  const scale = Math.min((W - padX * 2) / spanX, (topMaxY - padTop) / spanY);
  const cxW = 0.5 * (minX + maxX);
  const cyW = 0.5 * (minY + maxY);
  const tx = (x) => W * 0.5 + (x - cxW) * scale;
  const ty = (y) => padTop + (topMaxY - padTop) * 0.5 + (y - cyW) * scale;

  const colOf = (key) => pal[key] || pal.primary;
  const halo = pal.bg || (pal.isLight ? '#f5f2eb' : '#111419');
  const idTag = `${phase}-${stepObj.step}`;

  const mkDart = (id, fill) =>
    `<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="7.5" refY="5" orient="auto"><path d="M1,1.5 L8.8,5 L1,8.5 L2.8,5 Z" fill="${fill}"/></marker>`;
  const mkFpDart = (id, fill) =>
    `<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="7.5" markerHeight="7.5" refX="5.8" refY="3.75" orient="auto"><path d="M0.8,1 L6.6,3.75 L0.8,6.5 L2.1,3.75 Z" fill="${fill}"/></marker>`;

  const defs = `<defs>
    <filter id="sh-${idTag}" x="-12%" y="-12%" width="128%" height="128%">
      <feDropShadow dx="0" dy="1.8" stdDeviation="2" flood-color="${pal.isLight ? '#0f172a' : '#000000'}" flood-opacity="${pal.isLight ? '0.13' : '0.45'}"/>
    </filter>
    ${mkDart(`ab-${idTag}`, pal.primary)}
    ${mkDart(`ar-${idTag}`, pal.fail)}
    ${mkDart(`aw-${idTag}`, pal.warn)}
    ${mkDart(`ag-${idTag}`, pal.pass)}
    ${mkDart(`ac-${idTag}`, pal.flowAccent)}
    ${mkDart(`am-${idTag}`, pal.muted)}
    ${mkFpDart(`fpb-${idTag}`, pal.primary)}
    ${mkFpDart(`fpr-${idTag}`, pal.fail)}
    ${mkFpDart(`fpc-${idTag}`, pal.flowAccent)}
  </defs>`;

  // Orientation header cues
  let hud = `<text x="${W * 0.5}" y="13" text-anchor="middle" fill="${pal.muted}" font-size="9.5" font-family="monospace">NOSE ↑</text>`;
  if (state.viewMode === 'half_side') {
    const sx = tx(0);
    hud += `<line x1="${sx.toFixed(1)}" y1="${(ty(minY) - 4).toFixed(1)}" x2="${sx.toFixed(1)}" y2="${(ty(maxY) + 4).toFixed(1)}" stroke="${pal.muted}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3 2"/>`;
    const labelLeft = sx >= 46;
    const lx = labelLeft ? Math.min(W - 4, sx - 4) : Math.max(4, sx + 4);
    hud += `<text x="${lx.toFixed(1)}" y="${(H - 8)}" text-anchor="${labelLeft ? 'end' : 'start'}" fill="${pal.muted}" font-size="8.5" font-family="monospace">SPINE</text>`;
  }

  // Render faces + true contours grouped by ascending z layer so opaque upper paper occludes lower flaps
  const sorted = [...state.faces].sort((a, b) => a.z - b.z);
  const layers = [];
  for (const f of sorted) {
    const last = layers[layers.length - 1];
    if (last && Math.abs(f.z - last.z) < 0.005) {
      last.faces.push(f);
    } else {
      layers.push({ z: f.z, faces: [f] });
    }
  }
  let body = '';
  for (const layer of layers) {
    for (const f of layer.faces) {
      const ptsStr = f.pts.map((p) => `${tx(p[0]).toFixed(1)},${ty(p[1]).toFixed(1)}`).join(' ');
      let fill = f.side === 'front' ? pal.paperFront : pal.paperBack;
      if (f.group === 'dorsal_fin' || f.group === 'lock_tab' || f.group === 'winglet' || f.group === 'keel') {
        fill = pal.paperBack;
      }
      body += `<polygon points="${ptsStr}" fill="${fill}" stroke="none"/>`;

      // Project existing prior crease marks on flat/half_side faces for realistic visual continuity
      if (state.isFlatStep && state.creases.length > 0 && f.group !== 'dorsal_fin') {
        for (const c of state.creases) {
          if (c.fold === 'cut') continue;
          if (phase === 'before' && c.step >= stepObj.step) continue;
          if (phase === 'after' && c.step > stepObj.step) continue;
          const uvSeg = clipSegmentToConvexPoly([c.u1, c.v1], [c.u2, c.v2], f.sheetPts);
          if (!uvSeg) continue;
          const p1 = sheetToPts(f, uvSeg[0]);
          const p2 = sheetToPts(f, uvSeg[1]);
          const isFresh = phase === 'after' && c.step === stepObj.step && stepObj.action === 'fold_unfold';
          body += `<line x1="${tx(p1[0]).toFixed(1)}" y1="${ty(p1[1]).toFixed(1)}" x2="${tx(p2[0]).toFixed(1)}" y2="${ty(p2[1]).toFixed(1)}" stroke="${isFresh ? pal.primary : pal.paperStroke}" stroke-opacity="${isFresh ? 0.9 : 0.22}" stroke-width="${isFresh ? 1.85 : 0.85}" stroke-dasharray="4 3"/>`;
        }
      }
    }
    body += strokeTrueFaceEdges(layer.faces, tx, ty, pal);
  }

  // Highlight raised conical dorsal canopy / stealth pyramid ridge when formed
  if (state.dorsalRidgeOverlay) {
    const { yApex, xShoulderR, yShoulder, ySpineEnd } = state.dorsalRidgeOverlay;
    const ridgePoly = [
      `${tx(0).toFixed(1)},${ty(yApex).toFixed(1)}`,
      `${tx(xShoulderR).toFixed(1)},${ty(yShoulder).toFixed(1)}`,
      `${tx(0).toFixed(1)},${ty(ySpineEnd).toFixed(1)}`,
      `${tx(-xShoulderR).toFixed(1)},${ty(yShoulder).toFixed(1)}`,
    ].join(' ');
    body += `<polygon points="${ridgePoly}" fill="${pal.fail}" fill-opacity="0.16" stroke="${pal.primary}" stroke-opacity="0.72" stroke-width="1.2" stroke-dasharray="4 2" stroke-linejoin="round"/>`;
    body += `<line x1="${tx(0).toFixed(1)}" y1="${ty(yApex).toFixed(1)}" x2="${tx(0).toFixed(1)}" y2="${ty(ySpineEnd).toFixed(1)}" stroke="${pal.fail}" stroke-width="1.85" stroke-dasharray="7 2.5 1.8 2.5" stroke-linecap="round"/>`;
  }

  // Highlight reflexed / flapped trailing edges on After state of trim step
  if (phase === 'after' && state.reflexEdges && state.reflexEdges.length > 0) {
    for (const e of state.reflexEdges) {
      const col = e.up ? pal.pass : pal.fail;
      body += `<line x1="${tx(e.x1).toFixed(1)}" y1="${ty(e.y1).toFixed(1)}" x2="${tx(e.x2).toFixed(1)}" y2="${ty(e.y2).toFixed(1)}" stroke="${col}" stroke-width="3.0" stroke-linecap="round"/>`;
    }
  }

  // Guides strictly on Before phase (high-contrast halos + guaranteed minimum arrow length)
  let overlay = '';
  if (phase === 'before' && stepObj.guides) {
    for (const ln of stepObj.guides.lines || []) {
      const fm = FOLD_META[ln.fold] || FOLD_META.valley;
      const col = colOf(fm.colorKey);
      const x1 = tx(ln.p1[0]).toFixed(1), y1 = ty(ln.p1[1]).toFixed(1);
      const x2 = tx(ln.p2[0]).toFixed(1), y2 = ty(ln.p2[1]).toFixed(1);
      overlay += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${halo}" stroke-opacity="0.82" stroke-width="3.8" stroke-linecap="round"/>`;
      overlay += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="2.1" stroke-dasharray="${fm.dash}" stroke-linecap="round"/>`;
    }
    if (stepObj.guides.cuts && stepObj.guides.cuts.length > 0) {
      for (const ct of stepObj.guides.cuts) {
        const x1 = tx(ct.p1[0]).toFixed(1), y1 = ty(ct.p1[1]).toFixed(1);
        const x2 = tx(ct.p2[0]).toFixed(1), y2 = ty(ct.p2[1]).toFixed(1);
        overlay += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${halo}" stroke-opacity="0.82" stroke-width="3.8" stroke-linecap="round"/>`;
        overlay += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${pal.fail}" stroke-width="2.2" stroke-dasharray="4 3" stroke-linecap="round"/>`;
      }
      const midCut = stepObj.guides.cuts[0];
      const dxC = tx(midCut.p2[0]) - tx(midCut.p1[0]);
      const dyC = ty(midCut.p2[1]) - ty(midCut.p1[1]);
      const lC = Math.max(1, Math.hypot(dxC, dyC));
      const nxC = -dyC / lC;
      const nyC = dxC / lC;
      const scx = clamp(tx(0.5 * (midCut.p1[0] + midCut.p2[0])) + nxC * 11, 14, W - 14);
      const scy = clamp(ty(0.5 * (midCut.p1[1] + midCut.p2[1])) + nyC * 11, 20, topMaxY - 12);
      overlay += drawScissorGlyph(scx, scy, pal.fail, halo);
    }
    for (const ar of stepObj.guides.arrows || []) {
      if (ar.kind === 'flip') {
        const cx = tx(ar.x);
        const cy = ty(ar.y);
        const r = clamp(ar.r * scale * 0.9, 22, 30);
        const dArc = `M ${(cx - r).toFixed(1)},${(cy - 3).toFixed(1)} A ${r.toFixed(1)},${(r * 0.56).toFixed(1)} 0 1,1 ${(cx + r).toFixed(1)},${(cy - 3).toFixed(1)}`;
        overlay += `<path d="${dArc}" fill="none" stroke="${halo}" stroke-opacity="0.82" stroke-width="4.4" stroke-linecap="round"/>`;
        overlay += `<path d="${dArc}" fill="none" stroke="${pal.muted}" stroke-width="2.2" stroke-linecap="round" marker-end="url(#am-${idTag})"/>`;
        overlay += `<text x="${cx.toFixed(1)}" y="${(cy + r * 0.62).toFixed(1)}" text-anchor="middle" fill="${pal.muted}" font-size="8.5" font-family="monospace">FLIP OVER</text>`;
        continue;
      }
      let x1 = tx(ar.from[0]), y1 = ty(ar.from[1]);
      let cx = tx(ar.ctrl[0]), cy = ty(ar.ctrl[1]);
      const x2 = tx(ar.to[0]), y2 = ty(ar.to[1]);
      const dxA = x2 - x1;
      const dyA = y2 - y1;
      const Lpx = Math.hypot(dxA, dyA);
      if (Lpx < 28) {
        const ux = Lpx > 0.5 ? -dxA / Lpx : -1;
        const uy = Lpx > 0.5 ? -dyA / Lpx : 0;
        const nx1 = clamp(x2 + ux * 30, 12, W - 12);
        const ny1 = clamp(y2 + uy * 30, 18, topMaxY - 2);
        if (Math.hypot(x2 - nx1, y2 - ny1) > Lpx) {
          x1 = nx1;
          y1 = ny1;
        }
      }
      const cdx = x2 - x1;
      const cdy = y2 - y1;
      const cLen = Math.max(1, Math.hypot(cdx, cdy));
      const mx = 0.5 * (x1 + x2);
      const my = 0.5 * (y1 + y2);
      const off = ((cx - mx) * (-cdy / cLen) + (cy - my) * (cdx / cLen));
      if (Math.abs(off) < 8) {
        const sign = off < 0 ? -1 : 1;
        cx = mx + (-cdy / cLen) * 9 * sign;
        cy = my + (cdx / cLen) * 9 * sign;
      }

      let col = pal.primary;
      let mk = `ab-${idTag}`;
      if (ar.kind === 'mountain') { col = pal.fail; mk = `ar-${idTag}`; }
      else if (ar.kind === 'reverse') { col = pal.warn; mk = `aw-${idTag}`; }
      else if (ar.kind === 'pleat') { col = pal.flowAccent; mk = `ac-${idTag}`; }
      else if (ar.kind === 'open' || ar.kind === 'trim') { col = pal.pass; mk = `ag-${idTag}`; }
      const dPath = `M ${x1.toFixed(1)},${y1.toFixed(1)} Q ${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
      overlay += `<path d="${dPath}" fill="none" stroke="${halo}" stroke-opacity="0.82" stroke-width="4.4" stroke-linecap="round"/>`;
      overlay += `<path d="${dPath}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linecap="round" marker-end="url(#${mk})"/>`;
      if (ar.kind === 'fold_unfold') {
        const rcy = cy + 26;
        const dRet = `M ${x2.toFixed(1)},${(y2 + 7).toFixed(1)} Q ${cx.toFixed(1)},${rcy.toFixed(1)} ${x1.toFixed(1)},${(y1 + 7).toFixed(1)}`;
        overlay += `<path d="${dRet}" fill="none" stroke="${halo}" stroke-opacity="0.72" stroke-width="3.2" stroke-linecap="round"/>`;
        overlay += `<path d="${dRet}" fill="none" stroke="${col}" stroke-width="1.5" stroke-dasharray="3 3" stroke-linecap="round" marker-end="url(#${mk})"/>`;
      }
    }
    for (const lb of stepObj.guides.labels || []) {
      const lx = clamp(tx(lb.x), 28, W - 28);
      const ly = clamp(ty(lb.y), 20, topMaxY - 8);
      const lCol = colOf(lb.colorKey || 'pass');
      const bw = Math.max(36, lb.text.length * 5.2 + 8);
      overlay += `<rect x="${(lx - bw * 0.5).toFixed(1)}" y="${(ly - 8).toFixed(1)}" width="${bw.toFixed(1)}" height="12" rx="3" fill="${halo}" fill-opacity="0.9" stroke="${lCol}" stroke-opacity="0.6" stroke-width="0.9"/>`;
      overlay += `<text x="${lx.toFixed(1)}" y="${(ly + 1).toFixed(1)}" text-anchor="middle" fill="${lCol}" font-size="7.5" font-family="monospace">${lb.text}</text>`;
    }
  }

  const frontAct = phase === 'before' && stepObj.guides ? stepObj.guides.frontAction || null : null;
  const frontInset = hasFront ? renderFrontProfileInset(state.frontProfile, bFp, aFp, W, yDiv, H, pal, idTag, frontAct) : '';
  return `<svg viewBox="0 0 ${W} ${H}" class="w-full max-w-[290px] h-auto" role="img" aria-label="${phase} step ${stepObj.step}">${defs}${hud}<g filter="url(#sh-${idTag})">${body}</g>${overlay}${frontInset}</svg>`;
}
