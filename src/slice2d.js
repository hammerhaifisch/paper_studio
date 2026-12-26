/**
 * 2D canvas renderers for:
 * 1. The 3D Wind Tunnel HUD overlay (force tags, structural failure alert, semi-translucent sculpt handles).
 * 2. The dedicated full-width Airfoil panel beneath the 3D Wind Tunnel.
 */

import { add3, clamp, projectWorld, sc3 } from './math.js?v=20261225-14';
import { DEG } from './config.js?v=20261225-14';
import { solveAirfoilFlowField } from './panel2d.js?v=20261225-14';
import { sampleWingSectionAtSpan } from './physics.js?v=20261225-14';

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
 * streamlines mapped into canvas pixel coordinates for the Airfoil panel.
 * Places the airfoil at its true longitudinal [xLe, xTe] position within the wing's overall
 * nose-to-tail span, so wing sweep and trailing-edge sawtooth zig-zags move and scale accurately.
 */
export function computeAirfoilSliceGeometry(w, h, spec, ir, { wtAlphaDeg, slicePct }) {
  const compact = w < 440;
  const cy = h * 0.47;
  const sec = sampleWingSectionAtSpan(ir, slicePct / 100);
  const zoneW = clamp(Math.min(w * (compact ? 0.62 : 0.56), h * (compact ? 2.2 : 2.35)), 150, 390);
  const zoneLeft = w * 0.51 - 0.5 * zoneW;
  const zoneRight = zoneLeft + zoneW;
  const wingSpanX = Math.max(0.025, sec.wingSpanX || sec.chordM);
  const minLeX = sec.minLeX ?? sec.xLe;
  const maxTeX = sec.maxTeX ?? sec.xTe;
  const lePx = zoneLeft + ((sec.xLe - minLeX) / wingSpanX) * zoneW;
  const tePx = zoneLeft + ((sec.xTe - minLeX) / wingSpanX) * zoneW;
  const chLen = clamp(tePx - lePx, compact ? 42 : 56, zoneW);
  const cx = clamp(0.5 * (lePx + tePx), zoneLeft + 0.5 * chLen, zoneRight - 0.5 * chLen);

  const aR = clamp(wtAlphaDeg, -12, 28) * DEG;
  const cam = sec.camber;
  const elevR = sec.elevRad;
  const layersAt = slicePct < 24 ? Math.max(Math.round(sec.layers), Math.round(ir.mass.noseLayers)) : Math.max(1, Math.round(sec.layers));
  const stepU = clamp(ir.geom.effNoseRatio * 0.95, 0.20, 0.62);

  const xStartPx = compact ? 42 : 56;
  const xEndPx = w - 14;
  const xStart = (xStartPx - cx) / chLen;
  const xEnd = (xEndPx - cx) / chLen;
  const rowStepChord = (compact ? 13 : 16) / chLen;

  // Cache the panel linear solve + RK4 integration so animation frames cost ~0 ms when geometry/alpha are steady
  const key = [
    Math.round(w / 4),
    Math.round(h / 4),
    Math.round(cx / 3),
    Math.round(chLen / 2),
    spec.mode,
    Math.round(wtAlphaDeg * 20),
    Math.round(cam * 2000),
    Math.round(elevR * 1000),
    layersAt,
    Math.round(stepU * 100),
  ].join('|');

  let solved;
  if (key === cachedPanelKey && cachedPanelResult) {
    solved = cachedPanelResult;
  } else {
    solved = solveAirfoilFlowField({
      alphaRad: aR,
      camber: cam,
      elevRad: elevR,
      isSandbox: spec.mode === 'sandbox',
      layersAt,
      stepU,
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

  const cosA = Math.cos(aR);
  const sinA = Math.sin(aR);
  const rotPt = (lx, ly) => [
    cx + lx * cosA - ly * sinA,
    cy + lx * sinA + ly * cosA,
  ];

  // Project the exact compiled 3D centerline ventral keel polygon at true longitudinal scale and pitch angle,
  // clipped cleanly to the wing's longitudinal reference zone [minLeX, maxTeX] so long nose fuselages stay in-frame.
  // Fade opacity cleanly as Span Cut moves off-centerline instead of squashing its height/angle.
  const keelAlpha = (spec.mode === 'origami' && slicePct <= 26) ? clamp(1 - (slicePct - 5) / 22, 0.12, 1.0) : 0;
  let keelPts = null;
  if (keelAlpha > 0) {
    const keelQuad = ir.quads.find((q) => q.role === 'keel' && q.side > 0 && q.te_out[2] < -0.001);
    if (keelQuad) {
      const pxPerM = chLen / Math.max(0.015, sec.chordM);
      const xMidM = 0.5 * (sec.xLe + sec.xTe);
      const kTopX0 = keelQuad.le_in[0], kTopX1 = keelQuad.te_in[0];
      const kBotX0 = keelQuad.le_out[0], kBotX1 = keelQuad.te_out[0];
      const zBotAt = (xM) => {
        if (xM <= kTopX0) return keelQuad.le_in[2];
        if (xM < kBotX0) {
          const t = (xM - kTopX0) / Math.max(1e-6, kBotX0 - kTopX0);
          return keelQuad.le_in[2] + t * (keelQuad.le_out[2] - keelQuad.le_in[2]);
        }
        const t = clamp((xM - kBotX0) / Math.max(1e-6, kBotX1 - kBotX0), 0, 1);
        return keelQuad.le_out[2] + t * (keelQuad.te_out[2] - keelQuad.le_out[2]);
      };
      const xClip0 = Math.max(kTopX0, minLeX);
      const xClip1 = Math.min(kTopX1, maxTeX);
      if (xClip1 > xClip0 + 0.005) {
        const mapXZ = (xM, zM) => rotPt((xM - xMidM) * pxPerM, -zM * pxPerM);
        const raw = [
          [xClip0, 0],
          [xClip1, 0],
          [xClip1, zBotAt(xClip1)],
        ];
        if (kBotX0 > xClip0 + 0.002 && kBotX0 < xClip1 - 0.002) {
          raw.push([kBotX0, keelQuad.le_out[2]]);
        }
        if (xClip0 > kTopX0 + 0.002) {
          raw.push([xClip0, zBotAt(xClip0)]);
        }
        keelPts = raw.map(([xM, zM]) => mapXZ(xM, zM));
      }
    }
  }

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
    compact, cx, cy, chLen, zoneLeft, zoneRight, lePx: cx - 0.5 * chLen, tePx: cx + 0.5 * chLen,
    chordMm: sec.chordM * 1000, chordRatio: sec.chordRatio,
    xLeMm: sec.xLe * 1000, xTeMm: sec.xTe * 1000,
    aR, elevR, layersAt, keelAlpha, stepU, segs,
    upperPts, lowerPts, keelPts, rotPt, streamlines, flow: solved.flow,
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
  const { compact, cx, cy, chLen, zoneLeft, zoneRight, lePx, tePx, chordMm, layersAt, keelAlpha, stepU, segs, upperPts, lowerPts, keelPts, rotPt, streamlines, flow } = g2;

  const teStr = `${ir.geom.elevDeg >= 0 ? '+' : ''}${ir.geom.elevDeg.toFixed(1)}°`;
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

  // Subtle longitudinal Nose-to-Tail footprint bar showing true LE/TE sweep & sawtooth position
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
  ctx.globalAlpha = 0.85;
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

  // Horizontal incoming freestream arrows V∞ (airfoil pitches by alpha against horizontal flow)
  const inX = 14;
  const dyList = compact ? [-24, 0, 24] : [-32, 0, 32];
  for (const dy of dyList) {
    drawArrow2D(ctx, inX, cy + dy, inX + (compact ? 22 : 34), cy + dy, pal.flowAccent, 1.4, 4.8);
  }
  ctx.fillStyle = pal.flowAccent;
  ctx.font = '600 12px monospace';
  ctx.fillText('V∞', inX + 2, cy - (compact ? 32 : 42));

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

  // Exact 3D centerline ventral V-keel projection (true geometry, fades smoothly off-centerline)
  if (keelPts && keelPts.length >= 3 && keelAlpha > 0) {
    ctx.save();
    ctx.beginPath();
    keelPts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
    ctx.closePath();
    ctx.fillStyle = pal.muted;
    ctx.globalAlpha = 0.22 * keelAlpha;
    ctx.fill();
    ctx.strokeStyle = pal.muted;
    ctx.globalAlpha = 0.68 * keelAlpha;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    // Subtle label anchored near aft keel bottom edge
    let sumX = 0, maxY = -Infinity;
    for (const pt of keelPts) {
      sumX += pt[0];
      if (pt[1] > maxY) maxY = pt[1];
    }
    const kx = sumX / keelPts.length + 12;
    const ky = Math.min(maxY + 10, barY - 6);
    ctx.fillStyle = pal.muted;
    ctx.globalAlpha = 0.72 * keelAlpha;
    ctx.font = '600 9.5px monospace';
    ctx.fillText('Keel', kx, ky);
    ctx.restore();
  }

  // Filled multi-layer airfoil polygon (exact same boundary solved by the Hess-Smith panel method)
  ctx.beginPath();
  upperPts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  for (let i = lowerPts.length - 1; i >= 0; i--) ctx.lineTo(lowerPts[i][0], lowerPts[i][1]);
  ctx.closePath();
  const rgb = ir.mat.rgb;
  ctx.fillStyle = ir.tunnel.failureMode === 'cracked'
    ? 'rgba(220,38,38,0.32)'
    : `rgb(${Math.round(rgb[0] * 242)}, ${Math.round(rgb[1] * 240)}, ${Math.round(rgb[2] * 234)})`;
  ctx.fill();
  ctx.strokeStyle = ir.tunnel.failureMode === 'cracked' ? pal.fail : pal.fg;
  ctx.lineWidth = 1.65;
  ctx.stroke();

  const stepIdx = Math.max(2, Math.min(segs - 2, Math.round(stepU * segs)));
  if (spec.mode === 'origami' && layersAt >= 2) {
    ctx.beginPath();
    for (let i = 1; i <= stepIdx; i++) {
      const p = [0.5 * (upperPts[i][0] + lowerPts[i][0]), 0.5 * (upperPts[i][1] + lowerPts[i][1])];
      if (i === 1) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
    }
    ctx.strokeStyle = pal.muted; ctx.lineWidth = 1.05; ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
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
