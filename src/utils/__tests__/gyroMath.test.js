import { describe, it, expect } from 'vitest';
import {
  VR_GYRO_BASE_SWEEP_DEG,
  gyroSensitivityFactor,
  gyroPanPercentDelta,
  scaleQuaternionAngle
} from '../gyroMath';

describe('gyroMath', () => {
  it('VR sensitivity factor follows sweep option, 0 disables', () => {
    expect(VR_GYRO_BASE_SWEEP_DEG).toBe(90);
    expect(gyroSensitivityFactor(0)).toBe(0);
    expect(gyroSensitivityFactor(180)).toBeCloseTo(0.5, 6);
    expect(gyroSensitivityFactor(120)).toBeCloseTo(0.75, 6);
    expect(gyroSensitivityFactor(90)).toBeCloseTo(1, 6);
    expect(gyroSensitivityFactor(30)).toBeCloseTo(3, 6);
  });

  it('crop pan delta scales 1/sweep and is 0 when off', () => {
    const halfTurn = Math.PI;
    expect(gyroPanPercentDelta(halfTurn, 180)).toBeCloseTo(100, 6);
    expect(gyroPanPercentDelta(halfTurn, 90)).toBeCloseTo(200, 6);
    expect(gyroPanPercentDelta(Math.PI / 2, 90)).toBeCloseTo(100, 6);
    expect(gyroPanPercentDelta(1, 30)).toBeCloseTo(100 / (Math.PI / 6), 6);
    expect(gyroPanPercentDelta(1, 0)).toBe(0);
  });

  it('scaleQuaternionAngle scales rotation angle around the same axis', () => {
    // 60° about Y
    const q = { x: 0, y: Math.sin(Math.PI / 6), z: 0, w: Math.cos(Math.PI / 6) };
    const out = {};
    scaleQuaternionAngle(q, 0.5, out); // 30°
    expect(out.x).toBeCloseTo(0, 6);
    expect(out.y).toBeCloseTo(Math.sin(Math.PI / 12), 6);
    expect(out.z).toBeCloseTo(0, 6);
    expect(out.w).toBeCloseTo(Math.cos(Math.PI / 12), 6);

    scaleQuaternionAngle(q, 3, out); // 180°
    expect(out.y).toBeCloseTo(1, 6);
    expect(out.w).toBeCloseTo(0, 6);

    const identity = { x: 0, y: 0, z: 0, w: 1 };
    scaleQuaternionAngle(identity, 2, out);
    expect(out).toEqual({ x: 0, y: 0, z: 0, w: 1 });
  });

  it('scaleQuaternionAngle takes shortest path when w is negative', () => {
    // Same 60° about Y, represented with negative w
    const q = { x: 0, y: -Math.sin(Math.PI / 6), z: 0, w: -Math.cos(Math.PI / 6) };
    const out = {};
    scaleQuaternionAngle(q, 0.5, out);
    expect(out.y).toBeCloseTo(Math.sin(Math.PI / 12), 6);
    expect(out.w).toBeCloseTo(Math.cos(Math.PI / 12), 6);
  });
});
