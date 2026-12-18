import { describe, it, expect, beforeEach } from 'vitest';
import {
  getPlaybackDefaults,
  setPlaybackDefaults,
  normalizeGyroSweepDeg,
  QUALITY_OPTIONS,
  SPEED_PRESETS
} from '../playbackDefaults';

describe('playbackDefaults preferences', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('provides sensible defaults on fresh start', () => {
    const defaults = getPlaybackDefaults();
    expect(defaults.quality).toBe('direct');
    expect(defaults.speed).toBe(1.0);
    expect(defaults.showPinnedPoster).toBe(true);
    expect(defaults.autoRefill).toBe(false);
    expect(defaults.patrolMode).toBe(false);
    expect(defaults.patrolIntervalSeconds).toBe(45);
    expect(defaults.mobileOpenMode).toBe('crop');
  });

  it('persists mobileOpenMode and sanitizes unknown values back to crop', () => {
    setPlaybackDefaults({ mobileOpenMode: 'float' });
    expect(getPlaybackDefaults().mobileOpenMode).toBe('float');

    // 未知/脏值回落默认 crop（三屏取中），不浮窗不炸
    localStorage.setItem('faraday_playback_defaults', JSON.stringify({ mobileOpenMode: 'weird' }));
    expect(getPlaybackDefaults().mobileOpenMode).toBe('crop');
  });

  it('updates preferences and persists to localStorage', () => {
    const updated = setPlaybackDefaults({
      quality: '4000000',
      speed: 1.5,
      showPinnedPoster: false,
      autoRefill: true,
      patrolMode: true,
      patrolIntervalSeconds: 60
    });

    expect(updated.quality).toBe('4000000');
    expect(updated.speed).toBe(1.5);
    expect(updated.showPinnedPoster).toBe(false);
    expect(updated.autoRefill).toBe(true);
    expect(updated.patrolMode).toBe(true);
    expect(updated.patrolIntervalSeconds).toBe(60);

    const reloaded = getPlaybackDefaults();
    expect(reloaded.quality).toBe('4000000');
    expect(reloaded.speed).toBe(1.5);
    expect(reloaded.patrolMode).toBe(true);
    expect(reloaded.patrolIntervalSeconds).toBe(60);
  });

  it('has valid quality options and speed presets', () => {
    expect(QUALITY_OPTIONS.length).toBeGreaterThanOrEqual(4);
    expect(SPEED_PRESETS).toContain(1.0);
    expect(SPEED_PRESETS).toContain(1.5);
  });

  it('treats gyroSweepDeg=0 as off (does not fall back to 90)', () => {
    expect(getPlaybackDefaults().gyroSweepDeg).toBe(90);

    setPlaybackDefaults({ gyroSweepDeg: 0 });
    expect(getPlaybackDefaults().gyroSweepDeg).toBe(0);

    setPlaybackDefaults({ gyroSweepDeg: 180 });
    expect(getPlaybackDefaults().gyroSweepDeg).toBe(180);
    setPlaybackDefaults({ gyroSweepDeg: 30 });
    expect(getPlaybackDefaults().gyroSweepDeg).toBe(30);

    // 0 is valid; only missing/blank/NaN falls back to 90
    expect(normalizeGyroSweepDeg(0)).toBe(0);
    expect(normalizeGyroSweepDeg('0')).toBe(0);
    expect(normalizeGyroSweepDeg(undefined)).toBe(90);
    expect(normalizeGyroSweepDeg(null)).toBe(90);
    expect(normalizeGyroSweepDeg('')).toBe(90);
    expect(normalizeGyroSweepDeg('oops')).toBe(90);
  });
});
