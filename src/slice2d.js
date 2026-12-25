/**
 * 2D canvas renderers for:
 * 1. The 3D Wind Tunnel HUD overlay (force tags, structural failure alert, semi-translucent sculpt handles).
 * 2. The dedicated full-width Side Airfoil Slice panel beneath the 3D Wind Tunnel.
 */

import { add3, clamp, projectWorld, sc3 } from './math.js';
import { DEG } from './config.js';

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

  const layersAt = slicePct < 30 ? Math.round(ir.mass.noseLayers) : slicePct < 55 ? Math.round(ir.mass.wingLayers) : 1;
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

  const compact = w < 440;
  const cx = w * 0.48;
  const cy = h * 0.56;
  const chLen = clamp(w * (compact ? 0.46 : 0.38), 130, 310);
  const aR = wtAlphaDeg * DEG;
  const cam = ir.geom.wingCam;
  const elevR = ir.geom.elevDeg * DEG;
  const inducedDown = clamp(ir.tunnel.cl / Math.max(0.8, ir.mass.ar * ir.derivs.oswaldE), -0.35, 1.2);
  const keelRatio = (spec.mode === 'origami' && slicePct <= 30) ? clamp(ir.geom.keelH / 0.032, 0, 1) * (1 - slicePct / 34) : 0;
  const stepU = clamp(ir.geom.effNoseRatio * 0.95, 0.20, 0.62);

  // Incoming freestream arrows at angle of attack
  const inX = 14;
  const dyList = compact ? [-24, 0, 24] : [-32, 0, 32];
  for (const dy of dyList) {
    drawArrow2D(ctx, inX, cy + dy + Math.sin(aR) * 14, inX + (compact ? 22 : 34), cy + dy - Math.sin(aR) * 14, pal.flowAccent, 1.4, 4.8);
  }
  ctx.fillStyle = pal.flowAccent;
  ctx.font = '600 12px monospace';
  ctx.fillText('V∞', inX + 2, cy - (compact ? 32 : 42));

  // Full-width streamlines and slim directional flow darts
  const rowStep = compact ? 14 : 17;
  const xStart = compact ? 42 : 56;
  const xSpan = Math.max(80, w - xStart - 16);
  const sampleStreamY = (k, u) => {
    const px = xStart + u * xSpan;
    const dx = (px - cx) / (chLen * 0.54);
    const prox = Math.exp(-Math.abs(k) * 0.22);
    const effLiftDrive = Math.max(-0.5, ir.tunnel.cl);
    const upBump = Math.exp(-dx * dx) * (k <= 0 ? -(11 + cam * 250 + effLiftDrive * 12) : (4.5 + effLiftDrive * 5.8));
    const stepBump = (k <= 0 && spec.mode === 'origami') ? -Math.exp(-Math.pow((dx + 0.35) / 0.45, 2)) * Math.min(6, layersAt * 0.85) : 0;
    const keelBump = (k > 0 && keelRatio > 0.05) ? Math.exp(-Math.pow((dx - 0.05) / 0.72, 2)) * keelRatio * (compact ? 14 : 20) : 0;
    const teDist = dx - 0.35;
    const teEnvelope = teDist > -0.35 ? 1 / (1 + Math.exp(-(teDist + 0.05) * 4.2)) : 0;
    const reflexWake = -Math.sin(elevR) * teEnvelope * (compact ? 24 : 36) * (1 + Math.max(0, Math.min(1.6, teDist)) * 0.42);
    const downwash = dx > 0.20 ? Math.min(1.8, dx - 0.20) * (Math.sin(aR) * 15 + inducedDown * (compact ? 12 : 18)) : 0;
    const stallWave = (Math.abs(wtAlphaDeg) > 19 && dx > 0.42 && k <= 0) ? Math.sin(dx * 9 - simTime * 6) * 3.8 : 0;
    return [px, cy + k * rowStep + (upBump + stepBump + keelBump + reflexWake) * prox + downwash + stallWave];
  };

  const numDarts = compact ? 3 : 4;
  const sliceFlowRate = 0.040 + wtSpeed * 0.018;
  for (let k = -3; k <= 3; k++) {
    ctx.beginPath();
    const nPts = 48;
    for (let i = 0; i <= nPts; i++) {
      const [px, py] = sampleStreamY(k, i / nPts);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = k <= 0 ? pal.flowAccent : pal.muted;
    ctx.globalAlpha = k <= 0 ? 0.34 : 0.20;
    ctx.lineWidth = 1.05;
    ctx.stroke();

    const speedMult = k <= 0 ? (1.08 + clamp(ir.tunnel.cl, 0, 1.2) * 0.20) : 0.90;
    for (let b = 0; b < numDarts; b++) {
      const uDart = (simTime * sliceFlowRate * speedMult + b / numDarts + (k + 3) * 0.11) % 1;
      const [bxPt, byPt] = sampleStreamY(k, uDart);
      const [bxPrev, byPrev] = sampleStreamY(k, Math.max(0, uDart - 0.016));
      const ang = Math.atan2(byPt - byPrev, bxPt - bxPrev);
      ctx.save();
      ctx.translate(bxPt, byPt);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(4.2, 0);
      ctx.lineTo(-3.2, -1.7);
      ctx.lineTo(-3.2, 1.7);
      ctx.closePath();
      ctx.fillStyle = k <= 0 ? pal.flowAccent : pal.muted;
      ctx.globalAlpha = k <= 0 ? 0.62 : 0.36;
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;

  // Multi-layer filled airfoil polygon rotated by pitch angle alpha
  const segs = 28;
  const upperPts = [], lowerPts = [];
  const baseHalf = (spec.mode === 'sandbox' ? 8.2 : clamp(3.2 + layersAt * 1.5, 3.6, 10.6)) * (compact ? 0.85 : 1.0);
  const rotPt = (lx, ly) => [
    cx + lx * Math.cos(-aR) - ly * Math.sin(-aR),
    cy + lx * Math.sin(-aR) + ly * Math.cos(-aR),
  ];

  if (keelRatio > 0.08) {
    const kDepthPx = keelRatio * (compact ? 16 : 24);
    const k0 = rotPt(-chLen * 0.42, baseHalf * 0.6);
    const k1 = rotPt(chLen * 0.48, baseHalf * 0.6);
    const k2 = rotPt(chLen * 0.48, baseHalf * 0.6 + kDepthPx);
    const k3 = rotPt(-chLen * 0.22, baseHalf * 0.6 + kDepthPx * 0.35);
    ctx.beginPath();
    ctx.moveTo(k0[0], k0[1]); ctx.lineTo(k1[0], k1[1]); ctx.lineTo(k2[0], k2[1]); ctx.lineTo(k3[0], k3[1]); ctx.closePath();
    ctx.fillStyle = pal.muted; ctx.globalAlpha = 0.24; ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = pal.muted; ctx.lineWidth = 1.1; ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
  }

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const lx = -chLen * 0.5 + u * chLen;
    const midY = -4.2 * cam * chLen * u * (1 - u) - (u > 0.74 ? (u - 0.74) * chLen * Math.sin(elevR) * 1.25 : 0);
    const halfT = spec.mode === 'sandbox'
      ? baseHalf * (2.6 * Math.sqrt(Math.max(0.002, u)) - 1.26 * u - 1.15 * u * u)
      : (u < 0.05 ? baseHalf * (0.45 + 11 * u) : u < stepU ? baseHalf : baseHalf * (0.42 + 0.58 * Math.max(0, 1 - (u - stepU) * 5.0)));
    upperPts.push(rotPt(lx, midY - Math.max(1.8, halfT)));
    lowerPts.push(rotPt(lx, midY + Math.max(1.8, halfT * 0.75)));
  }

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
  ctx.lineWidth = 1.8;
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

  // Surface suction arrows and section Lift (L') / Drag (D') vectors
  if (showForces) {
    for (const idx of [5, 11, 17, 23]) {
      const up = upperPts[idx];
      const teTerm = idx >= 21 ? -Math.sin(elevR) * 30 : 0;
      const sucLen = clamp((1.15 - idx / segs) * (10 + Math.max(0, ir.tunnel.cl) * 20) + teTerm, -18, 28) * (compact ? 0.8 : 1);
      if (Math.abs(sucLen) > 2.5) {
        const colS = sucLen >= 0 ? pal.flowAccent : pal.warn;
        drawArrow2D(ctx, up[0], up[1] - 2, up[0] - Math.sin(aR) * sucLen, up[1] - Math.cos(aR) * sucLen, colS, 1.35, 4.4);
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
