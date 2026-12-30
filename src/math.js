/**
 * Pure 3D vector, quaternion, 4x4 column-major matrix, and quad geometry helpers.
 * Coordinate conventions:
 * - Aircraft/physics frame: FRD (+x forward/aft along chord in geometry, +y right, +z down in 6-DOF).
 * - WebGL/rendering frame: Right-handed (+x nose forward, +y up, +z right wing).
 */

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 3D Vector Algebra
export const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sc3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm3 = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit3 = (a) => {
  const n = norm3(a);
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 1, 0];
};

// Panel Quad Geometry
export function quadArea(q) {
  const a1 = 0.5 * norm3(cross3(sub3(q.te_in, q.le_in), sub3(q.le_out, q.le_in)));
  const a2 = 0.5 * norm3(cross3(sub3(q.te_out, q.le_out), sub3(q.te_in, q.le_out)));
  return a1 + a2;
}

export function quadCentroid(q) {
  return [
    0.25 * (q.le_in[0] + q.te_in[0] + q.le_out[0] + q.te_out[0]),
    0.25 * (q.le_in[1] + q.te_in[1] + q.le_out[1] + q.te_out[1]),
    0.25 * (q.le_in[2] + q.te_in[2] + q.le_out[2] + q.te_out[2]),
  ];
}

// Quaternions [x, y, z, w] for 6-DOF attitude integration
export function qNorm(q) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n > 1e-12 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : [0, 0, 0, 1];
}

export function qFromEuler(rollRad, pitchRad, yawRad) {
  const sr = Math.sin(rollRad * 0.5), cr = Math.cos(rollRad * 0.5);
  const sp = Math.sin(pitchRad * 0.5), cp = Math.cos(pitchRad * 0.5);
  const sy = Math.sin(yawRad * 0.5), cy = Math.cos(yawRad * 0.5);
  return qNorm([
    sr * cp * cy - cr * sp * sy,
    cr * sp * cy + sr * cp * sy,
    cr * cp * sy - sr * sp * cy,
    cr * cp * cy + sr * sp * sy,
  ]);
}

export function qRotate(q, v) {
  const [ux, uy, uz, s] = q;
  const uvx = uy * v[2] - uz * v[1];
  const uvy = uz * v[0] - ux * v[2];
  const uvz = ux * v[1] - uy * v[0];
  const uuvx = uy * uvz - uz * uvy;
  const uuvy = uz * uvx - ux * uvz;
  const uuvz = ux * uvy - uy * uvx;
  return [
    v[0] + 2 * (s * uvx + uuvx),
    v[1] + 2 * (s * uvy + uuvy),
    v[2] + 2 * (s * uvz + uuvz),
  ];
}

export function qRotateInv(q, v) {
  return qRotate([-q[0], -q[1], -q[2], q[3]], v);
}

// Column-major 4x4 WebGL Matrices
export function m4Identity() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

export function m4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

export function m4Perspective(fovYRad, aspect, near, far) {
  const f = 1 / Math.tan(fovYRad * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

export function m4LookAt(eye, target, up) {
  const z = unit3(sub3(eye, target));
  const x = unit3(cross3(up, z));
  const y = cross3(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1,
  ]);
}

/**
 * Build a uniform-scale TRS matrix converting an FRD attitude quaternion
 * to the right-handed WebGL frame (+x fwd, +y up, +z right): (qx, -qz, qy, qw).
 */
export function m4FromFrdPose(pos, frdQuat, scale) {
  const qx = frdQuat[0], qy = -frdQuat[2], qz = frdQuat[1], qw = frdQuat[3];
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz;
  const wx = qw * qx, wy = qw * qy, wz = qw * qz;
  return new Float32Array([
    (1 - 2 * (yy + zz)) * scale, 2 * (xy + wz) * scale, 2 * (xz - wy) * scale, 0,
    2 * (xy - wz) * scale, (1 - 2 * (xx + zz)) * scale, 2 * (yz + wx) * scale, 0,
    2 * (xz + wy) * scale, 2 * (yz - wx) * scale, (1 - 2 * (xx + yy)) * scale, 0,
    pos[0], pos[1], pos[2], 1,
  ]);
}

/**
 * Build a column-major 4x4 pitch rotation around +Z_GL (right wing axis) for positive
 * nose-up Angle of Attack `alphaRad` in the horizontal-V∞ wind-tunnel frame.
 * Matches m4FromFrdPose([0,0,0], qFromEuler(0, alphaRad, 0), 1).
 */
export function m4PitchGL(alphaRad) {
  const c = Math.cos(alphaRad);
  const s = Math.sin(alphaRad);
  return new Float32Array([
    c, s, 0, 0,
    -s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

/**
 * Rotate a 3D point from unpitched aircraft GL coords (+x nose fwd, +y up, +z right)
 * into horizontal-V∞ wind-tunnel GL coords for positive nose-up Angle of Attack `alphaRad`.
 */
export function pitchBodyToWindGL(ptGL, alphaRad) {
  const c = Math.cos(alphaRad);
  const s = Math.sin(alphaRad);
  return [
    ptGL[0] * c - ptGL[1] * s,
    ptGL[0] * s + ptGL[1] * c,
    ptGL[2],
  ];
}

/**
 * Rotate a 2D body-section coordinate (dx aft, dz up) into wind-axis coords
 * (x downstream, z up) for positive nose-up Angle of Attack `alphaRad`.
 * Exact 2D equivalent of pitchBodyToWindGL with X_GL = -dx and Y_GL = dz.
 */
export function pitchBodyXZToWindXZ(dx, dz, alphaRad) {
  const c = Math.cos(alphaRad);
  const s = Math.sin(alphaRad);
  return [
    dx * c + dz * s,
    -dx * s + dz * c,
  ];
}

/** Project a 3D world point through a view-projection matrix into 2D canvas pixels. */
export function projectWorld(point, vp, width, height) {
  const x = vp[0] * point[0] + vp[4] * point[1] + vp[8] * point[2] + vp[12];
  const y = vp[1] * point[0] + vp[5] * point[1] + vp[9] * point[2] + vp[13];
  const z = vp[2] * point[0] + vp[6] * point[1] + vp[10] * point[2] + vp[14];
  const w = vp[3] * point[0] + vp[7] * point[1] + vp[11] * point[2] + vp[15];
  if (w <= 0.001) return null;
  return {
    x: (x / w * 0.5 + 0.5) * width,
    y: (-y / w * 0.5 + 0.5) * height,
    z: z / w,
  };
}
