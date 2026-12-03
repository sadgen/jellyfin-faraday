import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  isAv1VideoStream,
  buildAv1MseCodec,
  canMsePlayVideoStream
} from '../streamRouting';

describe('streamRouting AV1 helpers (2026-12-03 外网 AV1 起播慢)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('isAv1VideoStream matches only av1 (case-insensitive)', () => {
    expect(isAv1VideoStream({ Codec: 'av1' })).toBe(true);
    expect(isAv1VideoStream({ Codec: 'AV1' })).toBe(true);
    expect(isAv1VideoStream({ Codec: 'hevc' })).toBe(false);
    expect(isAv1VideoStream({ Codec: 'h264' })).toBe(false);
    expect(isAv1VideoStream(null)).toBe(false);
    expect(isAv1VideoStream(undefined)).toBe(false);
  });

  it('buildAv1MseCodec uses PlaybackInfo seq_level_idx and bit depth', () => {
    // 成品 AV1：Profile=Main, Level=8（AV1 Level 4.0）, BitDepth=10
    expect(buildAv1MseCodec({ Codec: 'av1', Profile: 'Main', Level: 8, BitDepth: 10 }))
      .toBe('av01.0.08M.10');
    // 8-bit / 低 level
    expect(buildAv1MseCodec({ Codec: 'av1', Profile: 'Main', Level: 4, BitDepth: 8 }))
      .toBe('av01.0.04M.08');
    // Profile / Level / BitDepth 缺失时回落到 Main / Level 4.0 / 8-bit
    expect(buildAv1MseCodec({ Codec: 'av1' })).toBe('av01.0.08M.08');
    // 高位 profile
    expect(buildAv1MseCodec({ Codec: 'av1', Profile: 'High', Level: 8, BitDepth: 10 }))
      .toBe('av01.1.08M.10');
  });

  it('canMsePlayVideoStream feeds AV1 through the av01 codec string (fMP4)', () => {
    const isTypeSupported = vi.fn().mockReturnValue(true);
    vi.stubGlobal('MediaSource', { isTypeSupported });

    expect(canMsePlayVideoStream({ Codec: 'av1', Profile: 'Main', Level: 8, BitDepth: 10 })).toBe(true);
    expect(isTypeSupported).toHaveBeenCalledWith('video/mp4; codecs="av01.0.08M.10"');
  });

  it('canMsePlayVideoStream returns false when the browser cannot decode AV1', () => {
    vi.stubGlobal('MediaSource', { isTypeSupported: vi.fn().mockReturnValue(false) });
    expect(canMsePlayVideoStream({ Codec: 'av1', Profile: 'Main', Level: 8, BitDepth: 10 })).toBe(false);
  });
});
