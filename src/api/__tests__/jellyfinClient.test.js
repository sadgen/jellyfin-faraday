import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { JellyfinClient } from '../jellyfinClient';

describe('JellyfinClient authentication and URL generation', () => {
  let client;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    client = new JellyfinClient();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('sanitizes valid HTTP/HTTPS URLs and rejects invalid protocols', () => {
    expect(client.sanitizeServerUrl('http://192.168.1.100:8096///')).toBe('http://192.168.1.100:8096');
    expect(client.sanitizeServerUrl('https://jellyfin.example.com')).toBe('https://jellyfin.example.com');
    expect(client.sanitizeServerUrl('jellyfin.local:8096')).toBe('http://jellyfin.local:8096');

    expect(() => client.sanitizeServerUrl('javascript:alert(1)')).toThrow();
    expect(() => client.sanitizeServerUrl('file:///etc/passwd')).toThrow();
  });

  it('includes api_key and ApiKey query param in getImageUrl when authenticated', () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };

    const url = client.getImageUrl('item_999', 'tag_abc', 'Primary', 360, 80);
    expect(url).toContain('https://jellyfin.example.com/Items/item_999/Images/Primary');
    expect(url).toContain('tag=tag_abc');
    expect(url).toContain('api_key=secret_token_123');
    expect(url).toContain('ApiKey=secret_token_123');
  });

  it('generates headers with both Authorization and legacy X-Emby-Authorization', () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };

    const headers = client.getAuthHeaders();
    expect(headers['Authorization']).toContain('Token="secret_token_123"');
    expect(headers['X-Emby-Authorization']).toContain('Token="secret_token_123"');
    expect(headers['X-MediaBrowser-Token']).toBe('secret_token_123');
  });

  it('handles rememberMe option (localStorage vs sessionStorage)', () => {
    // 1. rememberMe = true (default)
    client.saveAuth({
      serverUrl: 'https://jellyfin.example.com',
      token: 'token_local',
      userId: 'user_local',
      username: 'Alice'
    }, true);

    expect(localStorage.getItem('jellyfin_faraday_auth')).toBeTruthy();
    expect(sessionStorage.getItem('jellyfin_faraday_auth')).toBeNull();

    // 2. rememberMe = false (session only)
    client.saveAuth({
      serverUrl: 'https://jellyfin.example.com',
      token: 'token_session',
      userId: 'user_session',
      username: 'Bob'
    }, false);

    expect(sessionStorage.getItem('jellyfin_faraday_auth')).toBeTruthy();
    expect(localStorage.getItem('jellyfin_faraday_auth')).toBeNull();

    // 3. clearAuth clears both
    client.clearAuth();
    expect(localStorage.getItem('jellyfin_faraday_auth')).toBeNull();
    expect(sessionStorage.getItem('jellyfin_faraday_auth')).toBeNull();
    expect(client.auth.isConfigured).toBe(false);
  });

  it('rejects favorite updates when the server returns an error', async () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));

    await expect(client.toggleFavorite('item_999', true)).rejects.toThrow('HTTP 403');
  });

  it('builds HLS URLs with a stable play session id, streams, bitrates and NO StartTimeTicks', () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };

    const url = client.getHlsUrl('item_1', {
      playSessionId: 'sess_1',
      audioStreamIndex: 2,
      subtitleStreamIndex: 3,
      mediaSourceId: 'source_abc',
      videoBitrate: 1000000,
      audioBitrate: 128000
    });
    expect(url).toContain('PlaySessionId=sess_1');
    expect(url).toContain('AudioStreamIndex=2');
    expect(url).toContain('SubtitleStreamIndex=3');
    expect(url).toContain('MediaSourceId=source_abc');
    expect(url).toContain('VideoBitrate=1000000');
    expect(url).toContain('AudioBitrate=128000');
    // 回归保护：master.m3u8 绝对不能包含 StartTimeTicks（会导致 Jellyfin 10.11.11 分片控制器拒绝请求）
    expect(url).not.toContain('StartTimeTicks');

    const smooth = client.getSmoothHlsUrl('item_1', 4000000, { playSessionId: 'sess_2' });
    expect(smooth).toContain('PlaySessionId=sess_2');
    expect(smooth).toContain('VideoBitrate=4000000');
    expect(smooth).not.toContain('AudioStreamIndex');
    expect(smooth).not.toContain('StartTimeTicks');

    // 未传会话时自动生成
    expect(client.getHlsUrl('item_1')).toContain('PlaySessionId=');
  });

  it('createPlaySessionId returns unique non-empty ids', () => {
    const a = client.createPlaySessionId();
    const b = client.createPlaySessionId();
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it('getStreamUrl carries MediaSourceId only for non-primary versions', () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };

    // 主版本（mediaSourceId === itemId）：URL 形态逐字节不变
    const primary = client.getStreamUrl('item_1', 'item_1');
    expect(primary).toBe('https://jellyfin.example.com/Videos/item_1/stream?static=true&ApiKey=secret_token_123&api_key=secret_token_123');

    // 单版本旧调用形态（不传 mediaSourceId）
    expect(client.getStreamUrl('item_1')).toBe(primary);

    // 非主版本：追加 MediaSourceId 定位具体版本
    const alt = client.getStreamUrl('item_1', 'source_abc');
    expect(alt).toContain('MediaSourceId=source_abc');
    expect(alt.startsWith('https://jellyfin.example.com/Videos/item_1/stream?static=true')).toBe(true);
  });

  it('reportPlayback includes PlaySessionId, MediaSourceId, PlayMethod and other metadata', async () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };

    let capturedBody = null;
    vi.stubGlobal('fetch', vi.fn(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return { ok: true };
    }));

    await client.reportPlayback('item_1', 12.5, false, 'Progress', {
      playSessionId: 'sess_9',
      mediaSourceId: 'src_custom',
      playMethod: 'Transcode',
      volumeLevel: 65,
      canSeek: true,
      playbackRate: 1.25,
      audioStreamIndex: 1,
      subtitleStreamIndex: 2,
      isMuted: false
    });

    expect(capturedBody.PlaySessionId).toBe('sess_9');
    expect(capturedBody.MediaSourceId).toBe('src_custom');
    expect(capturedBody.PlayMethod).toBe('Transcode');
    expect(capturedBody.VolumeLevel).toBe(65);
    expect(capturedBody.PositionTicks).toBe(125000000);
    expect(capturedBody.CanSeek).toBe(true);
    expect(capturedBody.PlaybackRate).toBe(1.25);
    expect(capturedBody.AudioStreamIndex).toBe(1);
    expect(capturedBody.SubtitleStreamIndex).toBe(2);
    expect(capturedBody.IsMuted).toBe(false);
  });

  it('stopTranscoding sends Stopped event with PlayMethod Transcode', async () => {
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };

    let capturedUrl = null;
    let capturedBody = null;
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      capturedUrl = url;
      capturedBody = JSON.parse(opts.body);
      return { ok: true };
    }));

    await client.stopTranscoding('item_1', 'sess_transcode', { positionSec: 150, mediaSourceId: 'src_1' });

    expect(capturedUrl).toBe('https://jellyfin.example.com/Sessions/Playing/Stopped');
    expect(capturedBody.PlaySessionId).toBe('sess_transcode');
    expect(capturedBody.PlayMethod).toBe('Transcode');
    expect(capturedBody.EventName).toBe('Stopped');
    expect(capturedBody.PositionTicks).toBe(1500000000);
  });
});

describe('JellyfinClient remux HLS URL (AV1 fMP4)', () => {
  let client;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    client = new JellyfinClient();
    client.auth = {
      serverUrl: 'https://jellyfin.example.com',
      token: 'secret_token_123',
      userId: 'user_1',
      isConfigured: true
    };
  });

  it('uses MP4 (fMP4) segments for AV1 because MPEG-TS cannot carry AV1', () => {
    const url = client.getRemuxHlsUrl('item_av1', { videoCodec: 'av1', playSessionId: 'sess_1' });
    const u = new URL(url);
    expect(u.searchParams.get('VideoCodecCopy')).toBe('av1');
    expect(u.searchParams.get('SegmentContainer')).toBe('mp4');
  });

  it('keeps TS segments for HEVC remux', () => {
    const url = client.getRemuxHlsUrl('item_hevc', { videoCodec: 'hevc', playSessionId: 'sess_2' });
    const u = new URL(url);
    expect(u.searchParams.get('VideoCodecCopy')).toBe('hevc');
    expect(u.searchParams.get('SegmentContainer')).toBe('ts');
  });
});
