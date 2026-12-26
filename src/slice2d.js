/**
 * 2D canvas renderers for:
 * 1. The 3D Wind Tunnel HUD overlay (force tags, structural failure alert, semi-translucent sculpt handles).
 * 2. The dedicated full-width Airfoil panel beneath the 3D Wind Tunnel.
 */

import { add3, clamp, projectWorld, sc3 } from './math.js?v=20261225-15';
import { DEG } from './config.js?v=20261225-15';
import { solveAirfoilFlowField } from './panel2d.js?v=20261225-15';
import { sliceAirframeAtSpan } from './physics.js?v=20261225-15';

export function drawArrow2D(ctx, x0, y0, x1, y1, color, width = 2, head = 7) {
  const ang = Math.atan2(y1 - y0, x1 - x0);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - head * Math.cos(ang - 0.42), y1 - head * Math.sin(ang - 0.42));
  ctx.lineTo(x1 - head * Math.cos(ang + 0.42), y1 - head * Math.sin(ang + 0.42));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Draw the 3D Wind Tunnel HUD layer: force labels, structural failure alert badge,
 * and semi-translucent (0.36) sculpt handles that solidify (1.0) on hover or drag.
 */
export function drawHudOverlay(hud, ir, pal, {
  vp,
  anchors,
  showForces,
  showSculpt,
  handles,
  activeHandle,
  hoveredHandle,
  preDraw2D = null,
}) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = hud.clientWidth, h = hud.clientHeight;
  if (w < 10 || h < 10) return;
  if (hud.width !== Math.floor(w * dpr) || hud.height !== Math.floor(h * dpr)) {
    hud.width = Math.floor(w * dpr);
    hud.height = Math.floor(h * dpr);
  }
  const ctx = hud.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (preDraw2D) preDraw2D(ctx, w, h);

  // 1. Live 3D force vector labels
  if (showForces && anchors) {
    const drawTag = (pt3, text, color, yOff) => {
      const p = projectWorld(pt3, vp, w, h);
      if (!p) return;
      ctx.font = '600 12px monospace';
      const tw = ctx.measureText(text).width + 10;
      ctx.fillStyle = pal.card;
      ctx.globalAlpha = 0.92;
      ctx.fillRect(p.x - tw * 0.5, p.y + yOff, tw, 18);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(p.x - tw * 0.5, p.y + yOff, tw, 18);
      ctx.fillStyle = color;
      ctx.fillText(text, p.x - tw * 0.5 + 5, p.y + yOff + 13);
    };
    drawTag(anchors.liftTip, `L ${ir.tunnel.liftN.toFixed(3)}N`, pal.pass, -24);
    drawTag(anchors.dragTip, `D ${ir.tunnel.dragN.toFixed(3)}N`, pal.warn, -30);
    drawTag(anchors.wtTip,   `W ${ir.tunnel.weightN.toFixed(3)}N`, pal.fail, 8);
  }

  // 2. Top-right structural failure alert badge
  if (ir.tunnel.failureMode === 'cracked' || ir.tunnel.failureMode === 'buckled') {
    const msg = ir.tunnel.failureMode === 'cracked'
      ? `⚡ CRACKED (${ir.tunnel.stressMPa.toFixed(1)}/${ir.tunnel.limitMPa} MPa)`
      : `⚠ BUCKLED (${Math.abs(ir.tunnel.tipFlexMm).toFixed(0)} mm flex)`;
    ctx.font = '600 12px monospace';
    const tw = Math.min(w - 24, ctx.measureText(msg).width + 20);
    const bx = w - tw - 12;
    const by = 12;
    ctx.fillStyle = pal.card;
    ctx.fillRect(bx, by, tw, 26);
    ctx.strokeStyle = pal.fail;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(bx, by, tw, 26);
    ctx.fillStyle = pal.fail;
    ctx.fillText(msg, bx + 10, by + 17);
  }

  // 3. Interactive 3D sculpt handles (semi-translucent idle, opaque with axis guides on focus)
  if (showSculpt) {
    const ordered = [...handles].sort((a, b) => {
      const aHi = (activeHandle && activeHandle.id === a.id) || (hoveredHandle && hoveredHandle.id === a.id) ? 1 : 0;
      const bHi = (activeHandle && activeHandle.id === b.id) || (hoveredHandle && hoveredHandle.id === b.id) ? 1 : 0;
      return aHi - bHi;
    });
    for (const hdl of ordered) {
      const p = projectWorld(hdl.pos, vp, w, h);
      if (!p) continue;
      const isAct = activeHandle && activeHandle.id === hdl.id;
      const isHov = hoveredHandle && hoveredHandle.id === hdl.id;
      const isFocus = isAct || isHov;

      ctx.save();
      ctx.globalAlpha = isFocus ? 1.0 : 0.36;

      if (isFocus) {
        for (const ax of hdl.axes) {
          const pa = projectWorld(add3(hdl.pos, sc3(ax.dir, -0.045)), vp, w, h);
          const pb = projectWorld(add3(hdl.pos, sc3(ax.dir, 0.045)), vp, w, h);
          if (pa && pb) {
            ctx.save();
            ctx.strokeStyle = isAct ? pal.warn : pal.primary;
            ctx.lineWidth = 1.6;
            ctx.setLineDash([4, 3]);
            ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
            ctx.restore();
          }
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, 12.5, 0, Math.PI * 2);
        ctx.strokeStyle = isAct ? pal.warn : pal.primary;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, isAct ? 8 : (isHov ? 7 : 5.5), 0, Math.PI * 2);
      ctx.fillStyle = isAct ? pal.warn : pal.primary;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = isFocus ? 2 : 1.5;
      ctx.stroke();

      const labelTxt = isFocus ? hdl.valueText() : hdl.label;
      ctx.font = '600 11.5px sans-serif';
      const tw = ctx.measureText(labelTxt).width + 10;
      const lx = p.x + 11 + tw > w ? p.x - tw - 11 : p.x + 11;
      ctx.fillStyle = pal.card;
      ctx.fillRect(lx, p.y - 9, tw, 18);
      ctx.strokeStyle = isAct ? pal.warn : (isHov ? pal.primary : pal.border);
      ctx.lineWidth = isFocus ? 1.25 : 1;
      ctx.strokeRect(lx, p.y - 9, tw, 18);
      ctx.fillStyle = pal.fg;
      ctx.fillText(labelTxt, lx + 5, p.y + 4);
      ctx.restore();
    }
  }
}

let lastSliceMetaTxt = '';
let cachedPanelKey = '';
let cachedPanelResult = null;

function flowSpeedCss(vNorm, alpha) {
  const t = clamp((vNorm - 0.78) / 0.62, 0, 1);
  const r = Math.round((0.36 - 0.20 * t) * 255);
  const g = Math.round((0.50 + 0.36 * t) * 255);
  const b = Math.round((0.74 + 0.20 * t) * 255);
  return `rgba(${r},${g},${b},${alpha.toFixed(2)})`;
}

/**
 * Sample position, heading, and local speed along an RK4 streamline at normalized physical
 * transit time `uTime` in [0, 1], so flow particles naturally speed up over low-pressure peaks.
 */
function sampleStreamlineByTime(sl, uTime) {
  const { pts, speeds, times, totalTime } = sl;
  const target = clamp(uTime, 0, 1) * totalTime;
  let lo = 0;
  let hi = times.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= target) lo = mid;
    else hi = mid;
  }
  const dt = Math.max(1e-6, times[hi] - times[lo]);
  const f = clamp((target - times[lo]) / dt, 0, 1);
  const p0 = pts[lo], p1 = pts[hi];
  const x = p0[0] + (p1[0] - p0[0]) * f;
  const y = p0[1] + (p1[1] - p0[1]) * f;
  const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  const vLoc = speeds[lo] + (speeds[hi] - speeds[lo]) * f;
  return { x, y, ang, vLoc };
}

/**
 * Compute (and memoize) the exact 2D Hess-Smith potential-flow solution and smooth adaptive RK4
 * streamlines around the true 3D plane intersection Y = slicePct * halfSpan.
 * Projects the primary sliced wing/body contour, any tandem sliced canards or horizontal tails,
 * and the complete centerline fuselage/keel/fin silhouette through one 1:1 isotropic rigid-body transform.
 */
export function computeAirfoilSliceGeometry(w, h, spec, ir, { wtAlphaDeg, slicePct }) {
  const compact = w < 460;
  const nHalf = 26;
  const slice = sliceAirframeAtSpan(ir, slicePct / 100, nHalf);
  const prim = slice.primary;

  const aR = clamp(wtAlphaDeg, -12, 28) * DEG;
  const cosA = Math.cos(aR);
  const sinA = Math.sin(aR);
  const xPivM = 0.5 * (slice.xAircraftMin + slice.xAircraftMax);

  // Evaluate pitched aircraft bounds across normal cruise [-4°, +10°] plus current alpha so scale
  // stays steady across Span Cut and cruise alpha while preventing vertical clipping at high stall angles.
  let xtMin = Infinity;
  let xtMax = -Infinity;
  let ztMin = Infinity;
  let ztMax = -Infinity;
  let zSpanEnvelope = 0.028;
  for (const refA of [-4 * DEG, 10 * DEG, aR]) {
    const c = Math.cos(refA);
    const s = Math.sin(refA);
    let zLo = Infinity;
    let zHi = -Infinity;
    for (const [bx, bz] of slice.bodyVertsXZ) {
      const dx = bx - xPivM;
      const zt = -dx * s + bz * c;
      if (zt < zLo) zLo = zt;
      if (zt > zHi) zHi = zt;
      if (refA === aR) {
        const xt = dx * c + bz * s;
        if (xt < xtMin) xtMin = xt;
        if (xt > xtMax) xtMax = xt;
        if (zt < ztMin) ztMin = zt;
        if (zt > ztMax) ztMax = zt;
      }
    }
    zSpanEnvelope = Math.max(zSpanEnvelope, zHi - zLo);
  }

  const leftMargin = compact ? 52 : 76;
  const rightMargin = compact ? 38 : 54;
  const topPad = 12;
  const barY = h - 10;
  const botLimit = barY - 8;
  const availW = Math.max(150, w - leftMargin - rightMargin);
  const availH = Math.max(52, botLimit - topPad);
  const xSpanEnvelope = Math.max(slice.aircraftLenM, xtMax - xtMin);

  // Strict 1:1 isotropic metric scale (1 m horizontally === 1 m vertically; zero angle or thickness distortion)
  const pxPerM = Math.min(availW / xSpanEnvelope, availH / zSpanEnvelope);
  const pivPxX = leftMargin + 0.5 * availW - 0.5 * (xtMin + xtMax) * pxPerM;
  const pivPxY = topPad + 0.5 * availH + 0.5 * (ztMin + ztMax) * pxPerM;

  const bodyToCanvas = (xM, zM) => {
    const dx = xM - xPivM;
    const xt = dx * cosA + zM * sinA;
    const zt = -dx * sinA + zM * cosA;
    return [pivPxX + xt * pxPerM, pivPxY - zt * pxPerM];
  };

  const xSecMid = 0.5 * (prim.xLe + prim.xTe);
  const [cx, cy] = bodyToCanvas(xSecMid, prim.zMidRef);
  const chLen = Math.max(24, prim.chordM * pxPerM);

  const zoneLeft = pivPxX + (slice.xAircraftMin - xPivM) * pxPerM;
  const zoneRight = pivPxX + (slice.xAircraftMax - xPivM) * pxPerM;
  const lePx = pivPxX + (prim.xLe - xPivM) * pxPerM;
  const tePx = pivPxX + (prim.xTe - xPivM) * pxPerM;

  const xStartPx = compact ? 42 : 56;
  const xEndPx = w - 14;
  const xStart = (xStartPx - cx) / chLen;
  const xEnd = (xEndPx - cx) / chLen;
  const rowStepChord = (compact ? 13 : 16) / chLen;

  // Compact profile signature across 7 chord stations so any 3D shape or span-cut change refreshes the solve
  const profSig = [0, 4, 9, 13, 17, 22, 26]
    .map((idx) => `${Math.round(prim.upperNormY[idx] * 2500)},${Math.round(prim.lowerNormY[idx] * 2500)}`)
    .join(':');
  const key = [
    Math.round(w / 4),
    Math.round(h / 4),
    Math.round(cx / 2),
    Math.round(chLen / 2),
    Math.round(wtAlphaDeg * 20),
    profSig,
  ].join('|');

  let solved;
  if (key === cachedPanelKey && cachedPanelResult) {
    solved = cachedPanelResult;
  } else {
    solved = solveAirfoilFlowField({
      nHalf,
      alphaRad: aR,
      isSandbox: Boolean(ir.isSandbox),
      layersAt: prim.layersAt,
      customProfile: {
        upperNormY: prim.upperNormY,
        lowerNormY: prim.lowerNormY,
      },
      xStart,
      xEnd,
      rowStepChord,
    });
    cachedPanelKey = key;
    cachedPanelResult = solved;
  }

  const toCanvas = (pt) => [cx + pt[0] * chLen, cy - pt[1] * chLen];
  const upperPts = solved.flow.upper.map(toCanvas);
  const lowerPts = solved.flow.lower.map(toCanvas);
  const segs = upperPts.length - 1;
  const seamPts = prim.seamXZ.map(([x, z]) => bodyToCanvas(x, z));

  const rotPt = (lx, ly) => [
    cx + lx * cosA - ly * sinA,
    cy + lx * sinA + ly * cosA,
  ];

  // True-scale centerline side-elevation polygons (ventral keel/boom, dorsal body spine, vertical fin)
  const bodyAlpha = clamp(0.86 - (slicePct - 5) * 0.016, 0.24, 0.86);
  const centerlinePolys = slice.centerlinePolys.map((poly) => ({
    kind: poly.kind,
    label: poly.label,
    pts: poly.ptsXZ.map(([x, z]) => bodyToCanvas(x, z)),
  }));
  const ventralKeelPoly = centerlinePolys.find((p) => p.kind === 'ventral_keel') || null;
  const keelPts = ventralKeelPoly ? ventralKeelPoly.pts : null;

  // Tandem sliced secondary surfaces (forward canards, aft horizontal tails / strakes)
  const secondaryPolys = slice.secondarySlices.map((sec) => ({
    role: sec.role,
    label: sec.role === 'canard' ? 'Canard' : (ir.isSandbox ? 'T-Tail' : 'Tail'),
    upperPts: sec.upperXZ.map(([x, z]) => bodyToCanvas(x, z)),
    lowerPts: sec.lowerXZ.map(([x, z]) => bodyToCanvas(x, z)),
  }));

  const streamlines = solved.streamlines.map((sl) => ({
    isUpper: sl.isUpper,
    band: sl.band,
    pts: sl.pts.map(toCanvas),
    aeroPts: sl.pts,
    speeds: sl.speeds,
    times: sl.times,
    totalTime: sl.totalTime,
  }));

  return {
    compact,
    cx,
    cy,
    pivPxY,
    pxPerM,
    chLen,
    zoneLeft,
    zoneRight,
    lePx,
    tePx,
    chordMm: prim.chordM * 1000,
    xLeMm: prim.xLe * 1000,
    xTeMm: prim.xTe * 1000,
    aR,
    effElevDeg: prim.effElevDeg,
    layersAt: prim.layersAt,
    bodyAlpha,
    segs,
    upperPts,
    lowerPts,
    seamPts,
    centerlinePolys,
    secondaryPolys,
    keelPts,
    rotPt,
    bodyToCanvas,
    streamlines,
    flow: solved.flow,
  };
}

/**
 * Draw the dedicated wide Airfoil cross-section panel beneath the 3D Wind Tunnel.
 */
export function drawAirfoilSlicePanel(cvs, metaEl, spec, ir, pal, {
  wtSpeed,
  wtAlphaDeg,
  slicePct,
  showForces,
  simTime,
}) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = cvs.clientWidth, h = cvs.clientHeight;
  if (w < 20 || h < 20) return;
  if (cvs.width !== Math.floor(w * dpr) || cvs.height !== Math.floor(h * dpr)) {
    cvs.width = Math.floor(w * dpr);
    cvs.height = Math.floor(h * dpr);
  }

  const g2 = computeAirfoilSliceGeometry(w, h, spec, ir, { wtAlphaDeg, slicePct });
  const {
    compact, cx, cy, pivPxY, chLen, zoneLeft, zoneRight, lePx, tePx,
    chordMm, effElevDeg, layersAt, bodyAlpha,
    upperPts, lowerPts, seamPts, centerlinePolys, secondaryPolys,
    rotPt, streamlines, flow,
  } = g2;

  const teStr = `${effElevDeg >= 0 ? '+' : ''}${effElevDeg.toFixed(1)}°`;
  const cStr = `${Math.round(chordMm)} mm`;
  const metaTxt = w < 460
    ? `${slicePct}% · c ${cStr} · ${layersAt}× · α ${wtAlphaDeg.toFixed(0)}° · TE ${teStr}`
    : `${slicePct}% · c ${cStr} · ${layersAt}× · V∞ ${wtSpeed.toFixed(1)} m/s · α ${wtAlphaDeg.toFixed(1)}° · TE ${teStr} · Cl ${ir.tunnel.cl.toFixed(2)}`;
  if (metaEl && metaTxt !== lastSliceMetaTxt) {
    lastSliceMetaTxt = metaTxt;
    metaEl.textContent = metaTxt;
  }

  const ctx = cvs.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Tunnel background and reference grid
  ctx.fillStyle = pal.tunnelBg;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = pal.gridLine;
  ctx.lineWidth = 1;
  const gStep = 32;
  for (let gx = gStep; gx < w; gx += gStep) {
    ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
  }
  for (let gy = gStep; gy < h; gy += gStep) {
    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
  }

  // Full aircraft Nose-to-Tail longitudinal reference bar showing exact sliced section footprint
  const barY = h - 10;
  ctx.save();
  ctx.strokeStyle = pal.muted;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(zoneLeft, barY);
  ctx.lineTo(zoneRight, barY);
  ctx.moveTo(zoneLeft, barY - 3);
  ctx.lineTo(zoneLeft, barY + 3);
  ctx.moveTo(zoneRight, barY - 3);
  ctx.lineTo(zoneRight, barY + 3);
  ctx.stroke();

  ctx.strokeStyle = pal.primary;
  ctx.globalAlpha = 0.88;
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(lePx, barY);
  ctx.lineTo(tePx, barY);
  ctx.stroke();

  ctx.fillStyle = pal.muted;
  ctx.globalAlpha = 0.72;
  ctx.font = '600 9.5px monospace';
  ctx.textAlign = 'right';
  ctx.fillText('NOSE', zoneLeft - 6, barY + 3);
  ctx.textAlign = 'left';
  ctx.fillText('TAIL', zoneRight + 6, barY + 3);
  ctx.restore();

  // Horizontal incoming freestream arrows V∞
  const inX = 12;
  const inMidY = clamp(pivPxY, 44, barY - 36);
  const dyList = compact ? [-22, 0, 22] : [-30, 0, 30];
  for (const dy of dyList) {
    drawArrow2D(ctx, inX, inMidY + dy, inX + (compact ? 20 : 30), inMidY + dy, pal.flowAccent, 1.4, 4.8);
  }
  ctx.fillStyle = pal.flowAccent;
  ctx.font = '600 12px monospace';
  ctx.fillText('V∞', inX + 2, inMidY - (compact ? 30 : 39));

  // Smooth adaptive RK4 streamlines colored and paced by exact local Bernoulli speed V/V∞
  const numDarts = compact ? 3 : 4;
  const sliceFlowRate = 0.042 + wtSpeed * 0.017;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let li = 0; li < streamlines.length; li++) {
    const sl = streamlines[li];
    const pts = sl.pts;
    const speeds = sl.speeds;
    if (pts.length < 2) continue;
    const lineAlpha = sl.isUpper ? 0.36 : 0.24;
    ctx.lineWidth = 1.05;
    for (let i = 0; i < pts.length - 1; i++) {
      ctx.beginPath();
      ctx.moveTo(pts[i][0], pts[i][1]);
      ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
      ctx.strokeStyle = flowSpeedCss(0.5 * (speeds[i] + speeds[i + 1]), lineAlpha);
      ctx.stroke();
    }

    for (let b = 0; b < numDarts; b++) {
      const uTime = (simTime * sliceFlowRate + b / numDarts + li * 0.11) % 1;
      const sample = sampleStreamlineByTime(sl, uTime);
      ctx.save();
      ctx.translate(sample.x, sample.y);
      ctx.rotate(sample.ang);
      ctx.beginPath();
      ctx.moveTo(4.0, 0);
      ctx.lineTo(-3.0, -1.6);
      ctx.lineTo(-3.0, 1.6);
      ctx.closePath();
      ctx.fillStyle = flowSpeedCss(sample.vLoc, sl.isUpper ? 0.64 : 0.44);
      ctx.fill();
      ctx.restore();
    }
  }

  // Ghosted true-scale 3D centerline body silhouette (ventral keel / boom, dorsal fuselage spine, vertical tail fin)
  if (centerlinePolys.length > 0 && bodyAlpha > 0) {
    ctx.save();
    for (const poly of centerlinePolys) {
      if (poly.pts.length < 3) continue;
      ctx.beginPath();
      poly.pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
      ctx.closePath();
      const fillScale = poly.kind === 'dorsal_body' ? 0.14 : 0.22;
      const strokeScale = poly.kind === 'dorsal_body' ? 0.50 : 0.68;
      ctx.fillStyle = pal.muted;
      ctx.globalAlpha = fillScale * bodyAlpha;
      ctx.fill();
      ctx.strokeStyle = pal.muted;
      ctx.globalAlpha = strokeScale * bodyAlpha;
      ctx.lineWidth = 1.05;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      if (poly.label && bodyAlpha >= 0.28) {
        let sumX = 0;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const pt of poly.pts) {
          sumX += pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[1] > maxY) maxY = pt[1];
        }
        const lx = sumX / poly.pts.length + (poly.kind === 'vertical_fin' ? 6 : 10);
        const ly = poly.kind === 'vertical_fin'
          ? Math.max(14, minY + 10)
          : Math.min(maxY + 9, barY - 6);
        ctx.fillStyle = pal.muted;
        ctx.globalAlpha = 0.72 * bodyAlpha;
        ctx.font = '600 9.5px monospace';
        ctx.fillText(poly.label, lx, ly);
      }
    }
    ctx.restore();
  }

  const rgb = ir.mat.rgb;
  const matFill = ir.tunnel.failureMode === 'cracked'
    ? 'rgba(220,38,38,0.32)'
    : `rgb(${Math.round(rgb[0] * 242)}, ${Math.round(rgb[1] * 240)}, ${Math.round(rgb[2] * 234)})`;
  const matStroke = ir.tunnel.failureMode === 'cracked' ? pal.fail : pal.fg;

  // Solid sliced tandem secondary surfaces (forward canards, horizontal T-tails, aft strakes) when intersected
  for (const sec of secondaryPolys) {
    ctx.save();
    ctx.beginPath();
    sec.upperPts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    for (let i = sec.lowerPts.length - 1; i >= 0; i--) ctx.lineTo(sec.lowerPts[i][0], sec.lowerPts[i][1]);
    ctx.closePath();
    ctx.fillStyle = matFill;
    ctx.globalAlpha = 0.92;
    ctx.fill();
    ctx.strokeStyle = matStroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    const secSpanPx = Math.hypot(
      sec.upperPts[sec.upperPts.length - 1][0] - sec.upperPts[0][0],
      sec.upperPts[sec.upperPts.length - 1][1] - sec.upperPts[0][1],
    );
    if (secSpanPx >= 24) {
      ctx.fillStyle = pal.muted;
      ctx.globalAlpha = 0.85;
      ctx.font = '600 9.5px monospace';
      ctx.fillText(sec.label, sec.upperPts[0][0], Math.max(12, sec.upperPts[0][1] - 5));
    }
    ctx.restore();
  }

  // Filled primary sliced wing/body cross-section (exact same boundary solved by the Hess-Smith panel method)
  ctx.beginPath();
  upperPts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  for (let i = lowerPts.length - 1; i >= 0; i--) ctx.lineTo(lowerPts[i][0], lowerPts[i][1]);
  ctx.closePath();
  ctx.fillStyle = matFill;
  ctx.fill();
  ctx.strokeStyle = matStroke;
  ctx.lineWidth = 1.65;
  ctx.stroke();

  // Interior wing-sheet seam line where dorsal nose_fold / stealth facets / nacelles sit atop the wing sheet
  if (seamPts.length >= 2) {
    ctx.save();
    ctx.beginPath();
    seamPts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.strokeStyle = pal.muted;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.0;
    ctx.setLineDash([3, 2]);
    ctx.stroke();
    ctx.restore();
  }

  // Surface pressure arrows from exact Hess-Smith Cp = 1 - (Vt/V∞)^2 along upper panels + L' / D' vectors
  if (showForces) {
    const upperPanels = flow.panels.map((p, idx) => ({ p, cp: flow.cp[idx] })).filter((x) => x.p.isUpper);
    const sampleFracs = [0.22, 0.44, 0.66, 0.86];
    for (const frac of sampleFracs) {
      const item = upperPanels[Math.min(upperPanels.length - 1, Math.floor(frac * upperPanels.length))];
      if (!item) continue;
      const { p, cp } = item;
      const sx = cx + p.mx * chLen;
      const sy = cy - p.my * chLen;
      // Suction (-Cp > 0) pulls outward along +n; positive pressure (Cp > 0, e.g. upturned TE reflex) pushes inward along -n
      const sucPx = clamp(-cp * 16 * (compact ? 0.78 : 1.0), -18, 26);
      if (Math.abs(sucPx) > 2.5) {
        const colS = sucPx >= 0 ? pal.flowAccent : pal.warn;
        // Outward normal in canvas coords is (p.nx, -p.ny)
        const ex = sx + p.nx * sucPx;
        const ey = sy - p.ny * sucPx;
        drawArrow2D(ctx, sx + p.nx * 2, sy - p.ny * 2, ex, ey, colS, 1.35, 4.4);
      }
    }

    const qtr = rotPt(-chLen * 0.22, 0);
    const lLen = clamp((24 + ir.tunnel.cl * 42) * (compact ? 0.78 : 1), -24, compact ? 42 : 56);
    const dLen = clamp((18 + ir.tunnel.cd * 78) * (compact ? 0.78 : 1), 14, compact ? 38 : 50);
    drawArrow2D(ctx, qtr[0], qtr[1], qtr[0], qtr[1] - lLen, pal.pass, 2.4, 6.5);
    drawArrow2D(ctx, qtr[0], qtr[1], qtr[0] + dLen, qtr[1], pal.warn, 2.0, 6);
    ctx.font = '600 12px monospace';
    ctx.fillStyle = pal.card;
    ctx.globalAlpha = 0.88;
    ctx.fillRect(qtr[0] + 6, qtr[1] - lLen - 3, 20, 15);
    ctx.fillRect(qtr[0] + dLen + 4, qtr[1] - 7, 20, 15);
    ctx.globalAlpha = 1;
    ctx.fillStyle = pal.pass;
    ctx.fillText("L'", qtr[0] + 8, qtr[1] - lLen + 9);
    ctx.fillStyle = pal.warn;
    ctx.fillText("D'", qtr[0] + dLen + 6, qtr[1] + 5);
  }
}
