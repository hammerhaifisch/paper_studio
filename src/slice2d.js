/**
 * 2D canvas renderers for:
 * 1. The 3D Wind Tunnel HUD overlay (force tags, structural failure alert, semi-translucent sculpt handles).
 * 2. The dedicated full-width Side Airfoil Slice panel beneath the 3D Wind Tunnel.
 */

import { add3, clamp, projectWorld, sc3 } from './math.js?v=20261225-7';
import { DEG } from './config.js?v=20261225-7';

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
    drawTag(anchors.dragTip, `D ${ir.tunnel.dragN.toFixed(3)}N`, pal.warn, -34);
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

function samplePolylineY(pts, px) {
  if (px <= pts[0][0]) return pts[0][1];
  const last = pts.length - 1;
  if (px >= pts[last][0]) return pts[last][1];
  for (let i = 0; i < last; i++) {
    const x0 = pts[i][0], x1 = pts[i + 1][0];
    if ((px >= x0 && px <= x1) || (px >= x1 && px <= x0)) {
      const span = x1 - x0;
      const t = Math.abs(span) < 1e-6 ? 0 : (px - x0) / span;
      return pts[i][1] + t * (pts[i + 1][1] - pts[i][1]);
    }
  }
  return pts[last][1];
}

function flowSpeedCss(vNorm, alpha) {
  const t = clamp((vNorm - 0.78) / 0.62, 0, 1);
  const r = Math.round((0.36 - 0.20 * t) * 255);
  const g = Math.round((0.50 + 0.36 * t) * 255);
  const b = Math.round((0.74 + 0.20 * t) * 255);
  return `rgba(${r},${g},${b},${alpha.toFixed(2)})`;
}

/**
 * Pure geometry & body-fitted streamline solver for the Side Airfoil Slice panel.
 * Guarantees exact nose-up pitch convention for positive alpha (horizontal freestream V∞ ->)
 * and strict non-penetration around the airfoil + optional ventral keel polygon.
 */
export function computeAirfoilSliceGeometry(w, h, spec, ir, { wtAlphaDeg, slicePct, simTime }) {
  const compact = w < 440;
  const cx = w * 0.48;
  const cy = h * 0.54;
  const chLen = clamp(w * (compact ? 0.44 : 0.36), 125, 290);
  const aR = clamp(wtAlphaDeg, -12, 28) * DEG;
  const cam = ir.geom.wingCam;
  const elevR = ir.geom.elevDeg * DEG;
  const inducedDown = clamp(ir.tunnel.cl / Math.max(0.8, ir.mass.ar * ir.derivs.oswaldE), -0.35, 1.2);
  const layersAt = slicePct < 30 ? Math.round(ir.mass.noseLayers) : slicePct < 55 ? Math.round(ir.mass.wingLayers) : 1;
  const keelRatio = (spec.mode === 'origami' && slicePct <= 30) ? clamp(ir.geom.keelH / 0.032, 0, 1) * (1 - slicePct / 34) : 0;
  const stepU = clamp(ir.geom.effNoseRatio * 0.95, 0.20, 0.62);

  // Positive alpha pitches the nose (lx < 0) UP (-y on canvas) and trailing edge (lx > 0) DOWN (+y)
  const cosA = Math.cos(aR);
  const sinA = Math.sin(aR);
  const rotPt = (lx, ly) => [
    cx + lx * cosA - ly * sinA,
    cy + lx * sinA + ly * cosA,
  ];

  const segs = 28;
  const upperPts = [];
  const lowerPts = [];
  const baseHalf = (spec.mode === 'sandbox' ? 6.8 : clamp(2.4 + layersAt * 0.85, 2.8, 7.0)) * (compact ? 0.85 : 1.0);

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const lx = -chLen * 0.5 + u * chLen;
    const midY = -4.2 * cam * chLen * u * (1 - u) - (u > 0.74 ? (u - 0.74) * chLen * Math.sin(elevR) * 1.25 : 0);
    const halfT = spec.mode === 'sandbox'
      ? baseHalf * (2.6 * Math.sqrt(Math.max(0.002, u)) - 1.26 * u - 1.15 * u * u)
      : (u < 0.05 ? baseHalf * (0.45 + 11 * u) : u < stepU ? baseHalf : baseHalf * (0.44 + 0.56 * Math.max(0, 1 - (u - stepU) * 5.0)));
    upperPts.push(rotPt(lx, midY - Math.max(1.5, halfT)));
    lowerPts.push(rotPt(lx, midY + Math.max(1.5, halfT * 0.75)));
  }

  let keelPts = null;
  if (keelRatio > 0.08) {
    const kDepthPx = keelRatio * (compact ? 15 : 22);
    keelPts = [
      rotPt(-chLen * 0.42, baseHalf * 0.6),
      rotPt(chLen * 0.48, baseHalf * 0.6),
      rotPt(chLen * 0.48, baseHalf * 0.6 + kDepthPx),
      rotPt(-chLen * 0.22, baseHalf * 0.6 + kDepthPx * 0.35),
    ];
  }

  const xLE = Math.min(upperPts[0][0], lowerPts[0][0]);
  const xTE = Math.max(upperPts[segs][0], lowerPts[segs][0]);
  const yLE = 0.5 * (upperPts[0][1] + lowerPts[0][1]);
  const yTE = 0.5 * (upperPts[segs][1] + lowerPts[segs][1]);

  const yTopAt = (px) => Math.min(samplePolylineY(upperPts, px), samplePolylineY(lowerPts, px));
  const yBotAt = (px) => {
    let yb = Math.max(samplePolylineY(upperPts, px), samplePolylineY(lowerPts, px));
    if (keelPts) {
      // Bottom edge of ventral keel spans keelPts[3] -> keelPts[2] (and front ramp keelPts[0] -> keelPts[3])
      const kMinX = Math.min(keelPts[0][0], keelPts[3][0]);
      const kMaxX = Math.max(keelPts[1][0], keelPts[2][0]);
      if (px >= kMinX && px <= kMaxX) {
        const kBot = px < keelPts[3][0]
          ? samplePolylineY([keelPts[0], keelPts[3]], px)
          : samplePolylineY([keelPts[3], keelPts[2]], px);
        yb = Math.max(yb, kBot);
      }
    }
    return yb;
  };

  // Kutta trailing-edge exit slope computed from the actual rotated + reflexed trailing edge
  const tePrevX = 0.5 * (upperPts[segs - 3][0] + lowerPts[segs - 3][0]);
  const tePrevY = 0.5 * (upperPts[segs - 3][1] + lowerPts[segs - 3][1]);
  const teSlope = clamp((yTE - tePrevY) / Math.max(4, xTE - tePrevX), -0.55, 0.55);
  const farWakeSlope = clamp(Math.sin(aR) * 0.16 + inducedDown * 0.18 - Math.sin(elevR) * 0.14, -0.22, 0.32);
  const upwashPx = clamp(ir.tunnel.cl * 9 + Math.sin(aR) * 12, -12, 18);

  const wakeCenterY = (px) => {
    const dx = Math.max(0, px - xTE);
    const L = chLen * 0.60;
    // Integrate slope smoothly transitioning from Kutta teSlope at xTE to farWakeSlope downstream
    return yTE + farWakeSlope * dx + (teSlope - farWakeSlope) * L * (1 - Math.exp(-dx / L));
  };

  const divUpY = (px) => {
    const dx = Math.max(0, xLE - px);
    return yLE + upwashPx * (1 - Math.exp(-dx / (chLen * 0.55)));
  };

  // Continuous upper and lower body-wrapping reference envelopes across the full tunnel width
  const coreTopY = (px) => {
    if (px < xLE) return divUpY(px) + (upperPts[0][1] - yLE) * Math.exp(-(xLE - px) / (chLen * 0.22));
    if (px <= xTE) return yTopAt(px);
    return wakeCenterY(px) + (upperPts[segs][1] - yTE) * Math.exp(-(px - xTE) / (chLen * 0.24));
  };
  const coreBotY = (px) => {
    if (px < xLE) return divUpY(px) + (lowerPts[0][1] - yLE) * Math.exp(-(xLE - px) / (chLen * 0.22));
    if (px <= xTE) return yBotAt(px);
    return wakeCenterY(px) + (lowerPts[segs][1] - yTE) * Math.exp(-(px - xTE) / (chLen * 0.24));
  };

  const rowStep = compact ? 13 : 16;
  const xStart = compact ? 42 : 56;
  const xSpan = Math.max(80, w - xStart - 16);
  const nPts = 56;
  const liftDrive = clamp(ir.tunnel.cl, -0.4, 1.5);
  const upperBandOffsets = [0.55, 1.45, 2.40, 3.35];
  const lowerBandOffsets = [0.55, 1.45, 2.40, 3.35];

  const buildSide = (offsets, isUpper) => {
    const lines = [];
    for (let bi = 0; bi < offsets.length; bi++) {
      const d = offsets[bi];
      const bodyDecay = Math.exp(-0.34 * (d - 0.55));
      const pts = [];
      const speeds = [];
      for (let i = 0; i <= nPts; i++) {
        const u = i / nPts;
        const px = xStart + u * xSpan;
        const dxNorm = (px - cx) / (chLen * 0.52);
        const overBell = Math.exp(-dxNorm * dxNorm);
        const vNorm = isUpper
          ? clamp(1.0 + (0.24 * liftDrive + cam * 3.8) * overBell * bodyDecay, 0.80, 1.42)
          : clamp(1.0 - (0.14 * Math.max(0, liftDrive) + 0.05) * overBell * bodyDecay, 0.76, 1.15);

        // Bernoulli continuity: faster upper flow narrows streamtubes; slower lower flow widens slightly
        const spacingMul = isUpper
          ? (1 - 0.16 * clamp(liftDrive, 0, 1.3) * overBell)
          : (1 + 0.08 * clamp(liftDrive, 0, 1.3) * overBell);
        const gapFromCore = (isUpper ? -1 : 1) * (3.5 + (d - 0.55) * rowStep * spacingMul + 0.25 * rowStep * spacingMul);

        // Blend inner body-following path with flatter far-field tunnel flow
        const coreY = isUpper ? coreTopY(px) : coreBotY(px);
        const farY = (px < xLE ? divUpY(px) : px <= xTE ? cy : wakeCenterY(px)) + (isUpper ? -1 : 1) * d * rowStep;
        let py = coreY * bodyDecay + farY * (1 - bodyDecay) + gapFromCore * bodyDecay;

        // Gentle post-stall vortex ripple behind upper mid-chord when |alpha| > 19 deg
        if (isUpper && Math.abs(wtAlphaDeg) > 19 && px > cx && px < xTE + chLen * 0.9) {
          const wStall = Math.exp(-Math.max(0, px - xTE) / (chLen * 0.55));
          py += Math.sin((px - cx) * 0.12 - simTime * 5.5) * 3.2 * wStall * bodyDecay;
        }

        // Strict non-penetration & monotonic non-crossing invariants
        if (px >= xLE - 2 && px <= xTE + 2) {
          const pxCl = clamp(px, xLE, xTE);
          const minBodyGap = 4.0 + bi * 5.5;
          if (isUpper) py = Math.min(py, yTopAt(pxCl) - minBodyGap);
          else py = Math.max(py, yBotAt(pxCl) + minBodyGap);
        }
        if (bi > 0) {
          const prevY = lines[bi - 1].pts[i][1];
          const minSep = compact ? 6.5 : 8.0;
          if (isUpper) py = Math.min(py, prevY - minSep);
          else py = Math.max(py, prevY + minSep);
        }

        pts.push([px, py]);
        speeds.push(vNorm);
      }
      lines.push({ isUpper, band: bi, pts, speeds });
    }
    return lines;
  };

  const streamlines = [...buildSide(upperBandOffsets, true), ...buildSide(lowerBandOffsets, false)];
  return {
    compact, cx, cy, chLen, aR, elevR, layersAt, keelRatio, stepU, segs,
    upperPts, lowerPts, keelPts, xLE, xTE, yTopAt, yBotAt, rotPt, streamlines,
  };
}

/**
 * Draw the dedicated wide Side Airfoil Cross-Section panel beneath the 3D Wind Tunnel.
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

  const g2 = computeAirfoilSliceGeometry(w, h, spec, ir, { wtAlphaDeg, slicePct, simTime });
  const { compact, cy, chLen, aR, elevR, layersAt, stepU, segs, upperPts, lowerPts, keelPts, rotPt, streamlines } = g2;

  const teStr = `${ir.geom.elevDeg >= 0 ? '+' : ''}${ir.geom.elevDeg.toFixed(1)}°`;
  const metaTxt = w < 460
    ? `${slicePct}% · ${layersAt}× · α ${wtAlphaDeg.toFixed(0)}° · TE ${teStr} · Cl ${ir.tunnel.cl.toFixed(2)}`
    : `${slicePct}% · ${layersAt}× layers · V∞ ${wtSpeed.toFixed(1)} m/s · α ${wtAlphaDeg.toFixed(1)}° · TE ${teStr} · Cl ${ir.tunnel.cl.toFixed(2)}`;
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

  // Horizontal incoming freestream arrows V∞ (airfoil pitches by alpha against horizontal flow)
  const inX = 14;
  const dyList = compact ? [-24, 0, 24] : [-32, 0, 32];
  for (const dy of dyList) {
    drawArrow2D(ctx, inX, cy + dy, inX + (compact ? 22 : 34), cy + dy, pal.flowAccent, 1.4, 4.8);
  }
  ctx.fillStyle = pal.flowAccent;
  ctx.font = '600 12px monospace';
  ctx.fillText('V∞', inX + 2, cy - (compact ? 32 : 42));

  // Speed-mapped non-penetrating streamlines and slim directional flow darts
  const numDarts = compact ? 3 : 4;
  const sliceFlowRate = 0.040 + wtSpeed * 0.018;
  for (let li = 0; li < streamlines.length; li++) {
    const sl = streamlines[li];
    const pts = sl.pts;
    const speeds = sl.speeds;
    const lineAlpha = sl.isUpper ? 0.36 : 0.24;
    ctx.lineWidth = 1.05;
    for (let i = 0; i < pts.length - 1; i++) {
      ctx.beginPath();
      ctx.moveTo(pts[i][0], pts[i][1]);
      ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
      ctx.strokeStyle = flowSpeedCss(0.5 * (speeds[i] + speeds[i + 1]), lineAlpha);
      ctx.stroke();
    }

    const speedMult = sl.isUpper ? (1.06 + clamp(ir.tunnel.cl, 0, 1.2) * 0.18) : 0.92;
    for (let b = 0; b < numDarts; b++) {
      const uDart = (simTime * sliceFlowRate * speedMult + b / numDarts + li * 0.11) % 1;
      const fIdx = uDart * (pts.length - 2);
      const i0 = Math.floor(fIdx);
      const frac = fIdx - i0;
      const p0 = pts[i0], p1 = pts[i0 + 1];
      const bxPt = p0[0] + (p1[0] - p0[0]) * frac;
      const byPt = p0[1] + (p1[1] - p0[1]) * frac;
      const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
      const vLoc = speeds[i0] + (speeds[i0 + 1] - speeds[i0]) * frac;

      ctx.save();
      ctx.translate(bxPt, byPt);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(4.0, 0);
      ctx.lineTo(-3.0, -1.6);
      ctx.lineTo(-3.0, 1.6);
      ctx.closePath();
      ctx.fillStyle = flowSpeedCss(vLoc, sl.isUpper ? 0.64 : 0.44);
      ctx.fill();
      ctx.restore();
    }
  }

  // Ventral keel profile (when slice is near the centerline)
  if (keelPts) {
    ctx.beginPath();
    ctx.moveTo(keelPts[0][0], keelPts[0][1]);
    ctx.lineTo(keelPts[1][0], keelPts[1][1]);
    ctx.lineTo(keelPts[2][0], keelPts[2][1]);
    ctx.lineTo(keelPts[3][0], keelPts[3][1]);
    ctx.closePath();
    ctx.fillStyle = pal.muted; ctx.globalAlpha = 0.24; ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = pal.muted; ctx.lineWidth = 1.1; ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
  }

  // Filled multi-layer airfoil polygon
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
  ctx.lineWidth = 1.7;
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

  // Surface suction arrows (perpendicular to nose-up pitched upper surface) and L' / D' vectors
  if (showForces) {
    for (const idx of [5, 11, 17, 23]) {
      const up = upperPts[idx];
      const teTerm = idx >= 21 ? -Math.sin(elevR) * 28 : 0;
      const sucLen = clamp((1.15 - idx / segs) * (10 + Math.max(0, ir.tunnel.cl) * 20) + teTerm, -16, 26) * (compact ? 0.8 : 1);
      if (Math.abs(sucLen) > 2.5) {
        const colS = sucLen >= 0 ? pal.flowAccent : pal.warn;
        drawArrow2D(ctx, up[0], up[1] - 2, up[0] + Math.sin(aR) * sucLen, up[1] - Math.cos(aR) * sucLen, colS, 1.35, 4.4);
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
