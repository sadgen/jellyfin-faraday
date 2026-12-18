/**
 * 陀螺仪换算工具（三屏取中全景平移 + VR 球面共用）。
 *
 * sweepDeg 语义：手机转动多少度「扫完整幅全景」，越小越灵敏；0 = 关闭。
 * VR 球面没有固定的拼接幅度，以默认档「高（90°）」作为 1:1 体感基准做倍率缩放，
 * 避免把提交流程里原本 1:1 的默认手感改坏：
 *   低 180° → 0.5×，中 120° → 0.75×，高 90° → 1×，极灵敏 30° → 3×
 */
import { normalizeGyroSweepDeg } from './playbackDefaults';

export const VR_GYRO_BASE_SWEEP_DEG = 90;

/** VR 视角旋转倍率；0 = 关闭 */
export function gyroSensitivityFactor(sweepDeg) {
  const sweep = normalizeGyroSweepDeg(sweepDeg);
  if (sweep <= 0) return 0;
  return VR_GYRO_BASE_SWEEP_DEG / sweep;
}

/** 三屏取中：朝向变化 headingDeltaRad（弧度）→ object-position 百分比变化（0 = 关闭） */
export function gyroPanPercentDelta(headingDeltaRad, sweepDeg) {
  const sweep = normalizeGyroSweepDeg(sweepDeg);
  if (sweep <= 0) return 0;
  return headingDeltaRad * (100 / ((sweep * Math.PI) / 180));
}

/**
 * 把四元数表示的旋转角度乘以 factor（轴不变），结果写入 out。
 * q / out 只要带 x/y/z/w 字段即可（THREE.Quaternion 满足）。走最短路径（w >= 0）。
 */
export function scaleQuaternionAngle(q, factor, out) {
  let x = q.x;
  let y = q.y;
  let z = q.z;
  let w = q.w;
  if (w < 0) {
    x = -x;
    y = -y;
    z = -z;
    w = -w;
  }
  const clampedW = Math.min(1, Math.max(-1, w));
  const angle = 2 * Math.acos(clampedW);
  const sinHalf = Math.sin(angle / 2);
  if (angle < 1e-6 || sinHalf < 1e-8) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    out.w = 1;
    return out;
  }
  const nx = x / sinHalf;
  const ny = y / sinHalf;
  const nz = z / sinHalf;
  const half = (angle * factor) / 2;
  const s = Math.sin(half);
  const c = Math.cos(half);
  out.x = nx * s;
  out.y = ny * s;
  out.z = nz * s;
  out.w = c;
  return out;
}
