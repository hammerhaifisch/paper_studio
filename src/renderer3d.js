/**
 * 3D rendering engine (WebGL2 -> WebGL1 -> Canvas2D software painter fallback)
 * and procedural geometry builders for the volumetric folded aircraft, red structural
 * stress contour isolines, speed-mapped airflow, force arrows, and flight corridors.
 */

import { add3, clamp, cross3, norm3, sc3, sub3, unit3 } from './math.js?v=20261229-07';
import { DEG } from './config.js?v=20261229-07';
import { evalSectionOffsetAndHalfThick, sampleWingSectionAtSpan, sliceAirframeAtSpan } from './physics.js?v=20261229-07';

export class StudioWebGL {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = null;
    this.mode = '2d';
    const opts = { antialias: true, alpha: true, premultipliedAlpha: false, powerPreference: 'default' };

    const gl2 = canvas.getContext('webgl2', opts);
    if (gl2) {
      const vs2 = `#version 300 es
        precision highp float;
        layout(location=0) in vec3 aPos;
        layout(location=1) in vec3 aNorm;
        layout(location=2) in vec4 aCol;
        uniform mat4 uMVP;
        uniform mat4 uModel;
        out vec3 vNorm;
        out vec4 vCol;
        void main() {
          vec3 wn = mat3(uModel) * aNorm;
          float nl = length(wn);
          vNorm = nl > 1e-5 ? wn / nl : vec3(0.0, 1.0, 0.0);
          vCol = aCol;
          gl_Position = uMVP * vec4(aPos, 1.0);
        }`;
      const fs2 = `#version 300 es
        precision mediump float;
        in vec3 vNorm;
        in vec4 vCol;
        uniform float uShaded;
        out vec4 outCol;
        void main() {
          if (uShaded < 0.5) { outCol = vCol; return; }
          float nl = length(vNorm);
          vec3 n = nl > 1e-5 ? vNorm / nl : vec3(0.0, 1.0, 0.0);
          if (!gl_FrontFacing) n = -n;
          vec3 keyDir = normalize(vec3(0.45, 0.85, 0.55));
          vec3 fillDir = normalize(vec3(-0.55, -0.45, -0.55));
          float diff1 = max(dot(n, keyDir), 0.0);
          float diff2 = max(dot(n, fillDir), 0.0);
          float hemi = 0.5 + 0.5 * n.y;
          float spec = pow(max(dot(n, normalize(keyDir + vec3(0.2, 0.35, 0.9))), 0.0), 22.0) * 0.12;
          vec3 light = vec3(0.44, 0.44, 0.46) + vec3(0.18, 0.19, 0.21) * hemi + vec3(0.42, 0.41, 0.39) * diff1 + vec3(0.18, 0.20, 0.24) * diff2;
          outCol = vec4(min(vCol.rgb * light + vec3(spec), vec3(1.0)), vCol.a);
        }`;
      if (this.initProgram(gl2, vs2, fs2, false)) {
        this.gl = gl2;
        this.mode = 'webgl2';
      }
    }

    if (!this.gl) {
      const gl1 = canvas.getContext('webgl', opts);
      if (gl1) {
        const vs1 = `
          precision highp float;
          attribute vec3 aPos;
          attribute vec3 aNorm;
          attribute vec4 aCol;
          uniform mat4 uMVP;
          uniform mat4 uModel;
          varying vec3 vNorm;
          varying vec4 vCol;
          void main() {
            vec3 wn = vec3(
              uModel[0][0]*aNorm.x + uModel[1][0]*aNorm.y + uModel[2][0]*aNorm.z,
              uModel[0][1]*aNorm.x + uModel[1][1]*aNorm.y + uModel[2][1]*aNorm.z,
              uModel[0][2]*aNorm.x + uModel[1][2]*aNorm.y + uModel[2][2]*aNorm.z
            );
            float nl = length(wn);
            vNorm = nl > 1e-5 ? wn / nl : vec3(0.0, 1.0, 0.0);
            vCol = aCol;
            gl_Position = uMVP * vec4(aPos, 1.0);
          }`;
        const fs1 = `
          precision mediump float;
          varying vec3 vNorm;
          varying vec4 vCol;
          uniform float uShaded;
          void main() {
            if (uShaded < 0.5) { gl_FragColor = vCol; return; }
            float nl = length(vNorm);
            vec3 n = nl > 1e-5 ? vNorm / nl : vec3(0.0, 1.0, 0.0);
            if (!gl_FrontFacing) n = -n;
            vec3 keyDir = normalize(vec3(0.45, 0.85, 0.55));
            vec3 fillDir = normalize(vec3(-0.55, -0.45, -0.55));
            float diff1 = max(dot(n, keyDir), 0.0);
            float diff2 = max(dot(n, fillDir), 0.0);
            float hemi = 0.5 + 0.5 * n.y;
            float spec = pow(max(dot(n, normalize(keyDir + vec3(0.2, 0.35, 0.9))), 0.0), 22.0) * 0.12;
            vec3 light = vec3(0.44, 0.44, 0.46) + vec3(0.18, 0.19, 0.21) * hemi + vec3(0.42, 0.41, 0.39) * diff1 + vec3(0.18, 0.20, 0.24) * diff2;
            gl_FragColor = vec4(min(vCol.rgb * light + vec3(spec), vec3(1.0)), vCol.a);
          }`;
        if (this.initProgram(gl1, vs1, fs1, true)) {
          this.gl = gl1;
          this.mode = 'webgl1';
        }
      }
    }

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gl = null;
      this.mode = '2d';
    }, false);
  }

  initProgram(gl, vsSrc, fsSrc, lookupAttribs) {
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error('WebGL shader compilation failed:', gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return false;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('WebGL program link failed:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return false;
    }

    this.prog = prog;
    this.uMVP = gl.getUniformLocation(prog, 'uMVP');
    this.uModel = gl.getUniformLocation(prog, 'uModel');
    this.uShaded = gl.getUniformLocation(prog, 'uShaded');
    this.locPos = lookupAttribs ? gl.getAttribLocation(prog, 'aPos') : 0;
    this.locNorm = lookupAttribs ? gl.getAttribLocation(prog, 'aNorm') : 1;
    this.locCol = lookupAttribs ? gl.getAttribLocation(prog, 'aCol') : 2;
    this.vbo = gl.createBuffer();
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    return true;
  }

  drawBatch(data, mode, mvp, model, shaded = 1.0) {
    if (!this.gl || !data || data.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.uMVP, false, mvp);
    gl.uniformMatrix4fv(this.uModel, false, model);
    gl.uniform1f(this.uShaded, shaded);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data instanceof Float32Array ? data : new Float32Array(data), gl.DYNAMIC_DRAW);
    const stride = 10 * 4;
    if (this.locPos >= 0) { gl.enableVertexAttribArray(this.locPos); gl.vertexAttribPointer(this.locPos, 3, gl.FLOAT, false, stride, 0); }
    if (this.locNorm >= 0) { gl.enableVertexAttribArray(this.locNorm); gl.vertexAttribPointer(this.locNorm, 3, gl.FLOAT, false, stride, 12); }
    if (this.locCol >= 0) { gl.enableVertexAttribArray(this.locCol); gl.vertexAttribPointer(this.locCol, 4, gl.FLOAT, false, stride, 24); }
    gl.drawArrays(mode, 0, data.length / 10);
  }
}

/**
 * Software 3D painter on Canvas2D used when WebGL is unavailable, context-lost,
 * or when rendering tall mobile Test Flight stacks beyond GPU texture limits.
 */
export function drawScene2D(ctx, w, h, clearRgba, batches) {
  ctx.fillStyle = `rgb(${Math.round(clearRgba[0] * 255)},${Math.round(clearRgba[1] * 255)},${Math.round(clearRgba[2] * 255)})`;
  ctx.fillRect(0, 0, w, h);

  const proj = (x, y, z, m) => {
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.005) return null;
    return [(cx / cw * 0.5 + 0.5) * w, (0.5 - cy / cw * 0.5) * h, cz / cw];
  };

  const keyDir = unit3([0.45, 0.85, 0.55]);
  const fillDir = unit3([-0.55, -0.45, -0.55]);
  const prims = [];

  for (const b of batches) {
    const d = b.data;
    if (!d || !d.length) continue;
    const { mvp, model: mod, shaded } = b;
    if (b.kind === 'lines') {
      for (let i = 0; i < d.length; i += 20) {
        const p0 = proj(d[i], d[i + 1], d[i + 2], mvp);
        const p1 = proj(d[i + 10], d[i + 11], d[i + 12], mvp);
        if (!p0 || !p1) continue;
        prims.push({
          kind: 'l',
          z: 0.5 * (p0[2] + p1[2]),
          x0: p0[0], y0: p0[1], x1: p1[0], y1: p1[1],
          col: `rgba(${Math.round(d[i + 6] * 255)},${Math.round(d[i + 7] * 255)},${Math.round(d[i + 8] * 255)},${d[i + 9].toFixed(2)})`,
        });
      }
    } else {
      for (let i = 0; i < d.length; i += 30) {
        const p0 = proj(d[i], d[i + 1], d[i + 2], mvp);
        const p1 = proj(d[i + 10], d[i + 11], d[i + 12], mvp);
        const p2 = proj(d[i + 20], d[i + 21], d[i + 22], mvp);
        if (!p0 || !p1 || !p2) continue;
        let r = d[i + 6], g = d[i + 7], bl = d[i + 8];
        const a = d[i + 9];
        if (shaded) {
          const nx = mod[0] * d[i + 3] + mod[4] * d[i + 4] + mod[8] * d[i + 5];
          const ny = mod[1] * d[i + 3] + mod[5] * d[i + 4] + mod[9] * d[i + 5];
          const nz = mod[2] * d[i + 3] + mod[6] * d[i + 4] + mod[10] * d[i + 5];
          const n = unit3([nx, ny, nz]);
          const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
          const sgn = area > 0 ? -1 : 1;
          const nn = [n[0] * sgn, n[1] * sgn, n[2] * sgn];
          const d1 = Math.max(0, nn[0] * keyDir[0] + nn[1] * keyDir[1] + nn[2] * keyDir[2]);
          const d2 = Math.max(0, nn[0] * fillDir[0] + nn[1] * fillDir[1] + nn[2] * fillDir[2]);
          const hm = 0.5 + 0.5 * nn[1];
          r = Math.min(1, r * (0.44 + 0.18 * hm + 0.42 * d1 + 0.18 * d2));
          g = Math.min(1, g * (0.44 + 0.19 * hm + 0.41 * d1 + 0.20 * d2));
          bl = Math.min(1, bl * (0.46 + 0.21 * hm + 0.39 * d1 + 0.24 * d2));
        }
        prims.push({
          kind: 't',
          z: (p0[2] + p1[2] + p2[2]) / 3,
          x0: p0[0], y0: p0[1], x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1],
          col: `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(bl * 255)},${a.toFixed(2)})`,
        });
      }
    }
  }

  prims.sort((a, b) => b.z - a.z);
  ctx.lineWidth = 1.25;
  for (const p of prims) {
    if (p.kind === 'l') {
      ctx.beginPath(); ctx.moveTo(p.x0, p.y0); ctx.lineTo(p.x1, p.y1);
      ctx.strokeStyle = p.col; ctx.stroke();
    } else {
      ctx.beginPath(); ctx.moveTo(p.x0, p.y0); ctx.lineTo(p.x1, p.y1); ctx.lineTo(p.x2, p.y2); ctx.closePath();
      ctx.fillStyle = p.col; ctx.fill();
    }
  }
}

function pushTri(arr, p0, p1, p2, col) {
  const n = unit3(cross3(sub3(p1, p0), sub3(p2, p0)));
  arr.push(
    p0[0], p0[1], p0[2], n[0], n[1], n[2], col[0], col[1], col[2], col[3],
    p1[0], p1[1], p1[2], n[0], n[1], n[2], col[0], col[1], col[2], col[3],
    p2[0], p2[1], p2[2], n[0], n[1], n[2], col[0], col[1], col[2], col[3],
  );
}

export function pushQuad(arr, p0, p1, p2, p3, col) {
  pushTri(arr, p0, p1, p2, col);
  pushTri(arr, p0, p2, p3, col);
}

export function pushLine(arr, a, b, col) {
  arr.push(
    a[0], a[1], a[2], 0, 1, 0, col[0], col[1], col[2], col[3],
    b[0], b[1], b[2], 0, 1, 0, col[0], col[1], col[2], col[3],
  );
}

function pushArrow(triArr, base, tip, radius, col) {
  const dir = sub3(tip, base);
  const len = norm3(dir);
  if (len < 1e-4) return;
  const u = sc3(dir, 1 / len);
  const ref = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t1 = unit3(cross3(u, ref));
  const t2 = cross3(u, t1);
  const headLen = Math.min(len * 0.34, radius * 5.2);
  const neck = add3(base, sc3(u, len - headLen));
  const segs = 8;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const r0 = add3(sc3(t1, Math.cos(a0) * radius), sc3(t2, Math.sin(a0) * radius));
    const r1 = add3(sc3(t1, Math.cos(a1) * radius), sc3(t2, Math.sin(a1) * radius));
    pushQuad(triArr, add3(base, r0), add3(base, r1), add3(neck, r1), add3(neck, r0), col);
    pushTri(triArr, add3(neck, sc3(r0, 2.5)), add3(neck, sc3(r1, 2.5)), tip, col);
  }
}

const STRESS_ISO_LEVELS = Object.freeze([0.55, 0.72, 0.88, 1.02, 1.20]);

/**
 * Build the volumetric multi-layer 3D aircraft mesh with Lift ΔCp surface coloring,
 * Marching-Squares red structural stress isolines, elastic wing bending, and brittle cracks.
 */
export function buildVolumetricAircraftBuffers(ir, flutterPhase = 0) {
  const tris = [];
  const lines = [];
  const [cgx, , cgz] = ir.mass.cg;
  const hs = Math.max(0.02, 0.5 * ir.mass.wingSpan);
  const flexM = ir.tunnel.tipFlexM;
  const flutter = (!ir.mat.brittle && ir.tunnel.stressRatio > 0.72)
    ? Math.sin(flutterPhase * 16) * 0.0035 * ir.tunnel.stressRatio
    : 0;
  const buckled = ir.tunnel.failureMode === 'buckled';
  const cracked = ir.tunnel.failureMode === 'cracked';

  const toGL = (gx, gy, gz, sf) => {
    let dzFlex = flexM * sf * sf + flutter * sf * sf;
    if (buckled && sf > 0.30) dzFlex += (sf - 0.30) * 0.042 * Math.sign(flexM || 1);
    return [-(gx - cgx), gz + dzFlex - cgz, gy];
  };

  for (const q of ir.quads) {
    const isCarved = Boolean(ir.isSandbox) && (q.role === 'wing' || q.role === 'tail');
    const nc = isCarved ? (q.role === 'wing' ? 11 : 6) : q.faceted ? (q.role === 'wing' ? 5 : 1) : (q.role === 'wing' || q.role === 'nose_fold') ? 7 : 2;
    const ns = q.faceted ? (q.role === 'wing' ? 3 : 1) : q.role === 'wing' ? 5 : 1;
    const sideSign = q.side < 0 ? -1 : 1;

    const evalSurf = (u, v, sideMul) => {
      const le = [q.le_in[0] * (1 - v) + q.le_out[0] * v, q.le_in[1] * (1 - v) + q.le_out[1] * v, q.le_in[2] * (1 - v) + q.le_out[2] * v];
      const te = [q.te_in[0] * (1 - v) + q.te_out[0] * v, q.te_in[1] * (1 - v) + q.te_out[1] * v, q.te_in[2] * (1 - v) + q.te_out[2] * v];
      const chord = Math.max(0.01, norm3(sub3(te, le)));
      const gx = le[0] + u * (te[0] - le[0]);
      const gy = le[1] + u * (te[1] - le[1]);
      const gz = le[2] + u * (te[2] - le[2]);
      // Evaluate local tangents at interior safe parameters so triangular facets never hit degenerate zero-length cross products
      const uSafe = clamp(u, 0.05, 0.95);
      const vSafe = clamp(v, 0.05, 0.95);
      const leS = [q.le_in[0] * (1 - vSafe) + q.le_out[0] * vSafe, q.le_in[1] * (1 - vSafe) + q.le_out[1] * vSafe, q.le_in[2] * (1 - vSafe) + q.le_out[2] * vSafe];
      const teS = [q.te_in[0] * (1 - vSafe) + q.te_out[0] * vSafe, q.te_in[1] * (1 - vSafe) + q.te_out[1] * vSafe, q.te_in[2] * (1 - vSafe) + q.te_out[2] * vSafe];
      const inS = [q.le_in[0] * (1 - uSafe) + q.te_in[0] * uSafe, q.le_in[1] * (1 - uSafe) + q.te_in[1] * uSafe, q.le_in[2] * (1 - uSafe) + q.te_in[2] * uSafe];
      const outS = [q.le_out[0] * (1 - uSafe) + q.te_out[0] * uSafe, q.le_out[1] * (1 - uSafe) + q.te_out[1] * uSafe, q.le_out[2] * (1 - uSafe) + q.te_out[2] * uSafe];
      // Multiply spanwise edge by sideSign so port (side=-1) and starboard (side=+1) normals mirror cleanly upward (+z)
      let nDir = unit3(cross3(sub3(teS, leS), sc3(sub3(outS, inS), sideSign)));
      const isHoriz = q.role === 'wing' || q.role === 'nose_fold' || q.role === 'tail' || q.role === 'canard';
      // Weld left/right centerline edges vertically so dorsal ridges and flat flying wings show zero seam gap or forward apex poke
      if (isHoriz && Math.abs(gy) < 1e-5) {
        nDir = unit3([u === 0 ? 0 : nDir[0], 0, nDir[2]]);
      }
      const sf = isHoriz
        ? clamp(Math.abs(gy) / hs, 0, 1)
        : (q.role === 'winglet' ? clamp(Math.abs(q.le_in[1]) / hs, 0, 1) : 0.0);
      let dzConform = 0;
      if (q.conformWing) {
        const wingSec = sampleWingSectionAtSpan(ir, sf);
        if (gx >= wingSec.xLe && gx <= wingSec.xTe) {
          const uW = clamp((gx - wingSec.xLe) / Math.max(0.01, wingSec.chordM), 0, 1);
          dzConform = evalSectionOffsetAndHalfThick(uW, wingSec.chordM, {
            role: 'wing',
            camber: wingSec.camber,
            elevRad: wingSec.elevRad,
            layers: wingSec.layers,
            thickM: ir.mass.thickM,
            isSandbox: Boolean(ir.isSandbox),
            keelH: ir.geom.keelH,
            spanFrac: sf,
          }).dzCenter;
        }
      }
      const prof = evalSectionOffsetAndHalfThick(u, chord, {
        role: q.role,
        camber: q.camber,
        elevRad: q.elevRad,
        layers: q.layers,
        thickM: ir.mass.thickM,
        isSandbox: Boolean(ir.isSandbox),
        keelH: ir.geom.keelH,
        spanFrac: sf,
      });
      const off = prof.dzCenter + sideMul * prof.halfThickM;
      return toGL(gx + nDir[0] * off, gy + nDir[1] * off, gz + dzConform + nDir[2] * off, sf);
    };

    const stressAt = (u, v) => {
      if (q.role !== 'wing') return 0;
      const sf = q.span0 + (q.span1 - q.span0) * v;
      const rootFactor = Math.pow(Math.max(0, 1 - 0.85 * sf), 1.32);
      const chordFactor = 0.82 + 0.22 * Math.sin(clamp(u, 0, 1) * Math.PI);
      return ir.tunnel.stressRatio * rootFactor * chordFactor;
    };

    const liftColorFor = (u, v, isEdge) => {
      const sf = q.span0 + (q.span1 - q.span0) * v;
      const layerShade = Math.max(0.80, 1.0 - 0.022 * Math.min(q.layers, 8)) * (isEdge ? 0.82 : 1.0);
      const isLifting = q.role === 'wing' || q.role === 'nose_fold' || q.role === 'canard' || q.role === 'tail';
      const chordWeight = isLifting ? (0.76 + 0.24 * Math.sin(Math.pow(clamp(u, 0.02, 0.98), 0.7) * Math.PI)) : 0.5;
      const roleScale = q.role === 'nose_fold' ? 0.86 : 1.0;
      const load = isLifting
        ? clamp((1 - 0.54 * sf) * chordWeight * (0.42 + 0.58 * clamp(Math.abs(ir.tunnel.cl), 0, 1.25)) * roleScale, 0, 1)
        : 0.18;
      return [
        (0.16 + 0.76 * load) * layerShade,
        (0.46 + 0.34 * (1 - Math.abs(load - 0.5) * 2)) * layerShade,
        (0.90 - 0.70 * load) * layerShade,
        1.0,
      ];
    };

    for (let ic = 0; ic < nc; ic++) {
      const u0 = ic / nc, u1 = (ic + 1) / nc, uMid = 0.5 * (u0 + u1);
      for (let is = 0; is < ns; is++) {
        const v0 = is / ns, v1 = (is + 1) / ns, vMid = 0.5 * (v0 + v1);
        const col = liftColorFor(uMid, vMid, false);
        const t00 = evalSurf(u0, v0, 1), t10 = evalSurf(u1, v0, 1), t11 = evalSurf(u1, v1, 1), t01 = evalSurf(u0, v1, 1);
        const b00 = evalSurf(u0, v0, -1), b10 = evalSurf(u1, v0, -1), b11 = evalSurf(u1, v1, -1), b01 = evalSurf(u0, v1, -1);
        pushQuad(tris, t00, t10, t11, t01, col);
        pushQuad(tris, b00, b01, b11, b10, [col[0] * 0.88, col[1] * 0.88, col[2] * 0.88, 1]);

        const eCol = liftColorFor(uMid, vMid, true);
        if (ic === 0) pushQuad(tris, t00, t01, b01, b00, eCol);
        if (ic === nc - 1) pushQuad(tris, t10, b10, b11, t11, eCol);
        if (is === ns - 1) pushQuad(tris, t01, t11, b11, b01, eCol);
        if (is === 0) pushQuad(tris, t00, b00, b10, t10, eCol);

        // Marching-Squares red structural stress contour isolines
        if (q.role === 'wing' && ir.tunnel.stressRatio >= 0.52) {
          const s00 = stressAt(u0, v0), s10 = stressAt(u1, v0), s11 = stressAt(u1, v1), s01 = stressAt(u0, v1);
          const sMin = Math.min(s00, s10, s11, s01), sMax = Math.max(s00, s10, s11, s01);
          const corners = [[u0, v0, s00], [u1, v0, s10], [u1, v1, s11], [u0, v1, s01]];
          for (const lvl of STRESS_ISO_LEVELS) {
            if (lvl < sMin || lvl > sMax) continue;
            const hits = [];
            for (let e = 0; e < 4; e++) {
              const a = corners[e], b = corners[(e + 1) % 4];
              if ((a[2] <= lvl && b[2] > lvl) || (b[2] <= lvl && a[2] > lvl)) {
                const t = (lvl - a[2]) / (b[2] - a[2]);
                hits.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
              }
            }
            if (hits.length >= 2) {
              const severe = lvl >= 0.85;
              const isoCol = severe ? [0.98, 0.12, 0.14, 0.98] : [0.96, 0.28, 0.16, 0.88];
              pushLine(lines, evalSurf(hits[0][0], hits[0][1], 1.28), evalSurf(hits[1][0], hits[1][1], 1.28), isoCol);
              pushLine(lines, evalSurf(hits[0][0], hits[0][1], -1.28), evalSurf(hits[1][0], hits[1][1], -1.28), isoCol);
              if (severe) {
                pushLine(lines, evalSurf(hits[0][0], hits[0][1], 1.44), evalSurf(hits[1][0], hits[1][1], 1.44), [1.0, 0.08, 0.12, 0.92]);
              }
            }
          }
        }
      }
    }

    // Panel perimeter fold creases
    const cCol = [0.22, 0.27, 0.35, 0.65];
    for (let ic = 0; ic < nc; ic++) {
      const u0 = ic / nc, u1 = (ic + 1) / nc;
      pushLine(lines, evalSurf(u0, 0, 1.12), evalSurf(u1, 0, 1.12), cCol);
      pushLine(lines, evalSurf(u0, 1, 1.12), evalSurf(u1, 1, 1.12), cCol);
    }
    pushLine(lines, evalSurf(0, 0, 1.12), evalSurf(0, 1, 1.12), cCol);
    pushLine(lines, evalSurf(1, 0, 1.12), evalSurf(1, 1, 1.12), cCol);
  }

  // Jagged brittle fracture cracks along the overloaded root crease
  if (cracked) {
    const crackCol = [0.98, 0.14, 0.12, 1.0];
    const g = ir.geom;
    for (const side of [1, -1]) {
      const yC = side * hs * 0.16;
      const zC = Math.abs(yC) * Math.tan(g.dihedDeg * DEG) + 0.003;
      let prev = toGL(g.xLe0 + 0.015, yC, zC, 0.16);
      for (let k = 1; k <= 7; k++) {
        const frac = k / 7;
        const gx = g.xLe0 + 0.015 + frac * (g.xTe0 - g.xLe0 - 0.02);
        const gy = yC + side * (k % 2 === 0 ? 0.008 : -0.006);
        const cur = toGL(gx, gy, zC, Math.abs(gy) / hs);
        pushLine(lines, prev, cur, crackCol);
        pushLine(lines, [prev[0], prev[1] + 0.0012, prev[2]], [cur[0], cur[1] + 0.0012, cur[2]], crackCol);
        prev = cur;
      }
    }
  }

  return { tris: new Float32Array(tris), lines: new Float32Array(lines) };
}

/**
 * Map local airflow speed ratio v/V∞ (0.78 = slower/high pressure -> 1.40 = faster/low pressure)
 * onto a single continuous slate-blue -> sky-blue -> cyan palette.
 */
function flowSpeedColor(vNorm, alpha) {
  const t = clamp((vNorm - 0.78) / 0.62, 0, 1);
  return [0.36 - 0.20 * t, 0.50 + 0.36 * t, 0.74 + 0.20 * t, alpha];
}

/** Build the 3D wind-tunnel test section frame, speed-mapped airflow, force arrows, and active slice cut. */
export function buildWindTunnelOverlays(ir, { wtSpeed, wtAlphaDeg, slicePct, showFlow, showForces, showSlice, simTime }) {
  const tris = [];
  const lines = [];
  const [cgx, , cgz] = ir.mass.cg;
  const len = ir.mass.length;
  const hs = 0.5 * ir.mass.wingSpan;
  const g = ir.geom;

  // Test-section frame and floor reference grid
  const boxCol = [0.46, 0.53, 0.64, 0.20];
  const wx0 = -len * 1.05, wx1 = len * 1.15, wy0 = -hs * 1.65, wy1 = hs * 1.65, wz0 = -0.10, wz1 = 0.13;
  const corners = [
    [wx0, wz0, wy0], [wx1, wz0, wy0], [wx1, wz0, wy1], [wx0, wz0, wy1],
    [wx0, wz1, wy0], [wx1, wz1, wy0], [wx1, wz1, wy1], [wx0, wz1, wy1],
  ];
  [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]].forEach(([a, b]) => {
    pushLine(lines, corners[a], corners[b], boxCol);
  });
  for (let i = -3; i <= 3; i++) {
    const zf = (i / 3) * wy1;
    pushLine(lines, [wx0, wz0, zf], [wx1, wz0, zf], [0.46, 0.53, 0.64, 0.12]);
  }
  for (let i = 0; i <= 6; i++) {
    const xf = wx0 + (i / 6) * (wx1 - wx0);
    pushLine(lines, [xf, wz0, wy0], [xf, wz0, wy1], [0.46, 0.53, 0.64, 0.12]);
  }

  // Speed-mapped volumetric streamlines and wingtip vortices
  if (showFlow) {
    const alphaR = clamp(wtAlphaDeg, -8, 26) * DEG;
    const yFracs = [-1.03, -0.80, -0.50, -0.22, 0.0, 0.22, 0.50, 0.80, 1.03];
    const liftStrength = clamp(ir.tunnel.cl, -0.5, 1.8);
    const inducedSlope = clamp(liftStrength / (Math.PI * Math.max(0.8, ir.mass.ar * ir.derivs.oswaldE)), -0.15, 0.42);
    const wingletDamp = 1.0 - 0.58 * clamp(g.wingletH / Math.max(0.025, hs * 0.30), 0, 1);
    const flowRate = 0.035 + wtSpeed * 0.022;

    const sampleDorsalAboveWing = (gx, absY, zBaseWing) => {
      let maxH = 0;
      const yCut = absY * hs;
      for (const q of ir.quads) {
        if (q.role !== 'nose_fold' || q.side < 0) continue;
        const yMin = Math.min(q.le_in[1], q.te_in[1], q.le_out[1], q.te_out[1]);
        const yMax = Math.max(q.le_in[1], q.te_in[1], q.le_out[1], q.te_out[1]);
        if (yCut < yMin - 0.002 || yCut > yMax + 0.002) continue;
        const v = Math.abs(yMax - yMin) > 1e-5 ? clamp((yCut - yMin) / (yMax - yMin), 0, 1) : 0;
        const x0 = q.le_in[0] * (1 - v) + q.le_out[0] * v;
        const x1 = q.te_in[0] * (1 - v) + q.te_out[0] * v;
        if (gx < x0 - 0.005 || gx > x1 + 0.005) continue;
        const uQ = clamp((gx - x0) / Math.max(0.005, x1 - x0), 0, 1);
        const zIn = q.le_in[2] * (1 - uQ) + q.te_in[2] * uQ;
        const zOut = q.le_out[2] * (1 - uQ) + q.te_out[2] * uQ;
        const zQ = zIn * (1 - v) + zOut * v;
        maxH = Math.max(maxH, zQ - zBaseWing);
      }
      return clamp(maxH, 0, 0.025);
    };

    for (let ci = 0; ci < yFracs.length; ci++) {
      const yf = yFracs[ci];
      const absY = Math.min(1, Math.abs(yf));
      const isTip = Math.abs(yf) > 0.92;
      const secLoc = sampleWingSectionAtSpan(ir, absY);
      const xLeLoc = secLoc.xLe;
      const xTeLoc = secLoc.xTe;
      const chordLoc = Math.max(0.022, secLoc.chordM);
      const xMidLoc = 0.5 * (xLeLoc + xTeLoc);
      const zDihedLoc = secLoc.zBase;
      const zLevels = isTip ? [0.004 + g.wingletH * 0.65] : [-0.014, 0.016];

      for (const zBase of zLevels) {
        let prev = null;
        const pts = [];
        const vSpeeds = [];
        for (let s = 0; s <= 48; s++) {
          const u = s / 48;
          const gx = -0.35 * len + u * (1.78 * len);
          let gy = yf * hs;
          let gz = zBase + zDihedLoc;

          const uWing = (gx - xLeLoc) / chordLoc;
          const overWing = Math.exp(-Math.pow((gx - xMidLoc) / (0.65 * chordLoc), 2));
          gz += (zBase > 0 ? (0.009 + secLoc.camber * 0.24) : -(0.004 + secLoc.camber * 0.06)) * overWing * (0.45 + 0.55 * clamp(liftStrength + 0.3, 0, 1.8));

          let vNorm = 1.0;
          if (!isTip) {
            const liftTerm = clamp(liftStrength, -0.3, 1.5);
            vNorm += (zBase > 0 ? (0.20 * liftTerm + secLoc.camber * 3.8) : -(0.12 * Math.max(0, liftTerm) + 0.06)) * overWing;
          } else if (gx > xLeLoc + 0.25 * chordLoc) {
            vNorm += 0.24 * wingletDamp * clamp(Math.abs(liftStrength), 0.15, 1.4);
          }

          if (zBase < 0 && absY < 0.28 && g.keelH > 0.001 && uWing > -0.1 && uWing < 1.25) {
            const keelEnv = Math.sin(clamp((uWing + 0.1) / 1.35, 0, 1) * Math.PI);
            gz -= g.keelH * 0.72 * (1 - absY / 0.28) * keelEnv;
          }

          const teStart = xLeLoc + 0.72 * chordLoc;
          if (gx > teStart && !isTip) {
            const aftTe = (gx - teStart) / len;
            gz += Math.sin(secLoc.elevRad) * Math.min(0.95, aftTe * 1.55) * 0.058;
          }

          const aft = Math.max(0, (gx - xLeLoc) / len);
          gz -= aft * (Math.sin(Math.max(-0.1, alphaR)) * 0.048 + inducedSlope * 0.14);

          // C-infinity smooth wing & actual compiled dorsal-spine clearance envelope (no sharp kinks)
          if (!isTip && uWing > -0.25 && uWing < 1.25) {
            const uCl = clamp(uWing, 0, 1);
            const envW = Math.exp(-Math.pow(Math.max(0, -uWing, uWing - 1) / 0.14, 2));
            const teBlend = uCl > 0.72 ? clamp((uCl - 0.72) / 0.08, 0, 1) : 0;
            const teSmooth = teBlend * teBlend * (3 - 2 * teBlend);
            const zWing = zDihedLoc + 4.0 * secLoc.camber * chordLoc * uCl * (1 - uCl) + (uCl > 0.72 ? teSmooth * (uCl - 0.72) * chordLoc * Math.sin(secLoc.elevRad) : 0);
            const dorsalBump = zBase > 0 ? sampleDorsalAboveWing(gx, absY, zDihedLoc) : 0;
            const eps = 0.0045;
            if (zBase > 0) {
              const lim = zWing + dorsalBump + 0.008;
              const sm = 0.5 * (gz + lim + Math.sqrt((gz - lim) * (gz - lim) + eps * eps));
              gz = gz * (1 - envW) + sm * envW;
            } else {
              const lim = zWing - 0.007;
              const sm = 0.5 * (gz + lim - Math.sqrt((gz - lim) * (gz - lim) + eps * eps));
              gz = gz * (1 - envW) + sm * envW;
            }
          }

          if (isTip && gx > xLeLoc + 0.25 * chordLoc) {
            const aftTip = (gx - (xLeLoc + 0.25 * chordLoc)) / len;
            const swirl = aftTip * (10.5 * wingletDamp + 3.0) * Math.sign(yf);
            const rad = 0.017 * wingletDamp * Math.min(1, aftTip * 1.25) * clamp(Math.abs(liftStrength), 0.22, 1.5);
            gy += Math.cos(swirl) * rad;
            gz += Math.sin(swirl) * rad;
          }

          const pt = [-(gx - cgx), gz - cgz, gy];
          pts.push(pt);
          vSpeeds.push(vNorm);
          if (prev) {
            const segAlpha = isTip ? 0.30 : (zBase > 0 ? 0.26 : 0.18);
            pushLine(lines, prev, pt, flowSpeedColor(vNorm, segAlpha));
          }
          prev = pt;
        }

        // Slim, semi-transparent directional flow darts moving proportionally to wind speed
        for (let pulse = 0; pulse < 2; pulse++) {
          const ph = (simTime * flowRate + ci * 0.13 + (zBase > 0 ? 0 : 0.37) + pulse * 0.5) % 1;
          const fIdx = ph * (pts.length - 3);
          const i0 = Math.floor(fIdx), frac = fIdx - i0;
          const pA = pts[i0], pB = pts[i0 + 1], pC = pts[i0 + 2];
          const head = [pB[0] + (pC[0] - pB[0]) * frac, pB[1] + (pC[1] - pB[1]) * frac, pB[2] + (pC[2] - pB[2]) * frac];
          const tail = [pA[0] + (pB[0] - pA[0]) * frac, pA[1] + (pB[1] - pA[1]) * frac, pA[2] + (pB[2] - pA[2]) * frac];
          const segDir = sub3(head, tail);
          const segLen = Math.max(1e-5, norm3(segDir));
          const dir = sc3(segDir, 1 / segLen);
          const backPt = sub3(head, sc3(dir, Math.max(segLen * 1.15, 0.013)));
          const refUp = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
          const side = unit3(cross3(dir, refUp));
          const upV = unit3(cross3(side, dir));
          const wSz = 0.00145;
          const vLoc = vSpeeds[i0] + (vSpeeds[i0 + 1] - vSpeeds[i0]) * frac;
          const pCol = flowSpeedColor(vLoc, 0.54);
          pushTri(tris, head, add3(backPt, sc3(side, wSz)), add3(backPt, sc3(side, -wSz)), pCol);
          pushTri(tris, head, add3(backPt, sc3(upV, wSz)), add3(backPt, sc3(upV, -wSz)), pCol);
        }
      }
    }
  }

  // Distributed aerodynamic Lift & Drag vectors across lifting surfaces + Weight at CG
  let anchors = null;
  if (showForces) {
    const fScale = 0.064 / Math.max(0.03, ir.tunnel.weightN);
    const baseLiftLen = clamp(ir.tunnel.liftN * fScale, -0.080, 0.095);
    const baseDragLen = clamp(ir.tunnel.dragN * fScale * 1.85, 0.014, 0.078);
    const wtLen = clamp(ir.tunnel.weightN * fScale, 0.042, 0.082);

    const liftUpCol = [0.12, 0.78, 0.44, 0.44];
    const liftDownCol = [0.92, 0.56, 0.14, 0.43];
    const dragCol = [0.92, 0.56, 0.14, 0.42];
    const wtCol = [0.88, 0.26, 0.24, 0.47];

    const spanFracs = [0.14, 0.32, 0.50, 0.68, 0.86];
    const chordFracs = [
      { u: 0.26, weight: 1.05, reflexSign: 0.0 },
      { u: 0.72, weight: 0.46, reflexSign: -0.58 },
    ];

    let peakLiftTip = [-(ir.derivs.npX - cgx), 0.012 + baseLiftLen, 0];
    let maxLiftY = -Infinity;

    for (const sf of spanFracs) {
      const sec = sampleWingSectionAtSpan(ir, sf);
      const spanLoad = Math.sqrt(Math.max(0.08, 1 - 0.84 * sf * sf));
      const chordScale = clamp(sec.chordRatio, 0.35, 1.0);

      for (const side of [1, -1]) {
        const gy = side * sec.yM;
        for (const cf of chordFracs) {
          const gx = sec.xLe + cf.u * sec.chordM;
          const dzCam = 4.0 * sec.camber * sec.chordM * cf.u * (1 - cf.u);
          const dzElev = cf.u > 0.78 ? (cf.u - 0.78) * sec.chordM * Math.sin(sec.elevRad) : 0;
          const gz = sec.zBase + dzCam + dzElev + 0.0022;

          // Local load reflects spanwise taper, elliptical roll-off, chordwise suction peak, and TE reflex trim
          const reflexShift = cf.reflexSign * Math.sin(sec.elevRad) * 0.065;
          const vecLen = baseLiftLen * spanLoad * chordScale * cf.weight + reflexShift;
          if (Math.abs(vecLen) < 0.006) continue;

          const basePt = [-(gx - cgx), gz - cgz, gy];
          const tipPt = [basePt[0], basePt[1] + vecLen, basePt[2]];
          pushArrow(tris, basePt, tipPt, 0.00105, vecLen >= 0 ? liftUpCol : liftDownCol);
          if (side === 1 && cf.u === 0.26 && tipPt[1] > maxLiftY) {
            maxLiftY = tipPt[1];
            peakLiftTip = tipPt;
          }
        }
      }
    }

    // Also place distributed load arrows on horizontal tails and forward canards when present
    for (const q of ir.quads) {
      if (q.role !== 'tail' && q.role !== 'canard') continue;
      for (const v of [0.32, 0.72]) {
        const leX = q.le_in[0] + v * (q.le_out[0] - q.le_in[0]);
        const teX = q.te_in[0] + v * (q.te_out[0] - q.te_in[0]);
        const gy = q.le_in[1] + v * (q.le_out[1] - q.le_in[1]);
        const gz = q.le_in[2] + v * (q.le_out[2] - q.le_in[2]) + 0.002;
        const gx = leX + 0.35 * (teX - leX);
        const auxScale = q.role === 'canard' ? 0.55 : 0.42;
        const vecLen = baseLiftLen * auxScale - Math.sin(q.elevRad) * 0.055;
        if (Math.abs(vecLen) < 0.005) continue;
        const basePt = [-(gx - cgx), gz - cgz, gy];
        const tipPt = [basePt[0], basePt[1] + vecLen, basePt[2]];
        pushArrow(tris, basePt, tipPt, 0.00095, vecLen >= 0 ? liftUpCol : liftDownCol);
      }
    }

    // Distributed drag vectors trailing aft across the span (center + mid + outer wing)
    let centerDragTip = [-(g.xTe0 - cgx) - baseDragLen, 0.006, 0];
    const dragStations = [0.0, -0.34, 0.34, -0.70, 0.70];
    for (const yf of dragStations) {
      const absSf = Math.abs(yf);
      const sec = sampleWingSectionAtSpan(ir, absSf);
      const gx = sec.xTe + 0.002;
      const gy = yf * hs;
      const gz = sec.zBase + (sec.chordM * 0.22 * Math.sin(sec.elevRad)) + 0.001;
      const dLen = baseDragLen * (0.55 + 0.45 * sec.chordRatio) * (absSf === 0 ? 1.05 : 0.82);
      const basePt = [-(gx - cgx), gz - cgz, gy];
      const tipPt = [basePt[0] - dLen, basePt[1], basePt[2]];
      pushArrow(tris, basePt, tipPt, 0.00105, dragCol);
      if (absSf === 0) centerDragTip = tipPt;
    }

    // Net Weight (gravity) acting downward at the Center of Gravity
    const cgBase = [0, 0.002, 0];
    const wtTip = [0, 0.002 - wtLen, 0];
    pushArrow(tris, cgBase, wtTip, 0.0022, wtCol);

    anchors = { cpBase: cgBase, liftTip: peakLiftTip, dragTip: centerDragTip, cgBase, wtTip };
  }

  // Active spanwise cross-section cut outline on the 3D aircraft (shared SSOT with the 2D Airfoil panel)
  if (showSlice) {
    const sf = clamp(slicePct / 100, 0.05, 0.94);
    const slice = sliceAirframeAtSpan(ir, sf, 22);
    const yS = slice.yM;
    const sliceCol = [0.15, 0.56, 0.99, 0.98];
    const padZ = 0.00075;

    const pushContourLoop = (upperXZ, lowerXZ) => {
      let prevTop = null;
      let prevBot = null;
      const last = upperXZ.length - 1;
      for (let i = 0; i <= last; i++) {
        const pTop = [-(upperXZ[i][0] - cgx), upperXZ[i][1] + padZ - cgz, yS];
        const pBot = [-(lowerXZ[i][0] - cgx), lowerXZ[i][1] - padZ - cgz, yS];
        if (prevTop) {
          pushLine(lines, prevTop, pTop, sliceCol);
          pushLine(lines, prevBot, pBot, sliceCol);
        }
        if (i === 0 || i === last) pushLine(lines, pTop, pBot, sliceCol);
        prevTop = pTop;
        prevBot = pBot;
      }
    };

    pushContourLoop(slice.primary.upperXZ, slice.primary.lowerXZ);
    for (const sec of slice.secondarySlices) {
      pushContourLoop(sec.upperXZ, sec.lowerXZ);
    }
  }

  return { tris: new Float32Array(tris), lines: new Float32Array(lines), anchors };
}

/** Build the 3D ground corridor grid for each Test Flight chamber. */
export function buildCorridorFloor(maxRange) {
  const lines = [];
  const col = [0.48, 0.56, 0.68, 0.28];
  const maj = [0.40, 0.50, 0.65, 0.48];
  for (let x = 0; x <= maxRange + 2; x += 2) {
    pushLine(lines, [x, 0, -4], [x, 0, 4], x % 4 === 0 ? maj : col);
  }
  for (let z = -4; z <= 4; z += 2) {
    pushLine(lines, [0, 0, z], [maxRange + 2, 0, z], z === 0 ? maj : col);
  }
  return new Float32Array(lines);
}
