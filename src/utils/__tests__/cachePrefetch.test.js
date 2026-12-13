import { describe, it, expect, beforeEach } from 'vitest';
import { getTrickplayInfo, getTrickplaySheetUrls, getTrickplayStyle } from '../trickplay';
import { jellyfin } from '../../api/jellyfinClient';
import { planIndexPrefetch, planTrickplayPrefetch, estimateBytes, exceedsQuota, formatBytes, overflowWarning, summarizePrefetch, DEFAULT_INDEX_BYTES, DEFAULT_SHEET_BYTES } from '../cachePrefetch';

const MB = 1024 * 1024;
const ID = '0123456789abcdef0123456789abcdef';

// 10x10 一张、每 10s 一格
const movie = (over = {}) => ({
  Id: ID,
  Type: 'Movie',
  RunTimeTicks: 7200 * 10000000,
  Trickplay: { '560': { Width: 560, Height: 314, TileWidth: 10, TileHeight: 10, Interval: 10000 } },
  ...over
});

beforeEach(() => { jellyfin.auth.serverUrl = 'http://192.0.2.10:8096'; jellyfin.auth.token = 'tok'; });

describe('雪碧图地址清单 getTrickplaySheetUrls', () => {
  it('按张数展开，地址与悬停预览用的是同一个（同一缓存键）', () => {
    // 2 小时 / 10s = 720 格 → 8 张（0..7）
    const urls = getTrickplaySheetUrls(movie());
    expect(urls).toHaveLength(8);
    expect(urls[0]).toBe('http://192.0.2.10:8096/Videos/' + ID + '/Trickplay/560/0.jpg?ApiKey=tok&MediaSourceId=' + ID);
    expect(urls[7]).toContain('/Trickplay/560/7.jpg');
    // 悬停到第 75 分钟（第 450 格 → 第 5 张）时拼出的地址就在这份清单里
    const hover = getTrickplayStyle(movie(), 75 * 60).backgroundImage;
    expect(hover).toContain(urls[4]);
  });

  it('清单带 ThumbnailCount：以服务器实际生成的格数为准', () => {
    const urls = getTrickplaySheetUrls(movie({ Trickplay: { '320': { Width: 320, Height: 180, TileWidth: 10, TileHeight: 10, Interval: 10000, ThumbnailCount: 767 } } }));
    expect(urls).toHaveLength(8); // ceil(767/100)，不是按时长算的 720
    expect(urls[0]).toContain('/Trickplay/320/0.jpg');
    expect(getTrickplayInfo(movie({ Trickplay: { '320': { Width: 320, Height: 180, Interval: 10000, ThumbnailCount: 767 } } })).thumbnailCount).toBe(767);
  });

  it('再短的片至少 1 张；没有 trickplay / 没登录 → 空', () => {
    expect(getTrickplaySheetUrls(movie({ RunTimeTicks: 3 * 10000000 }))).toHaveLength(1);
    expect(getTrickplaySheetUrls(movie({ Trickplay: undefined }))).toEqual([]);
    jellyfin.auth.serverUrl = '';
    expect(getTrickplaySheetUrls(movie())).toEqual([]);
  });
});

describe('加载计划', () => {
  it('索引：只收有视频文件的条目，流地址与播放用的是同一个', () => {
    const plan = planIndexPrefetch([
      movie(),
      { Id: 'a'.repeat(32), Type: 'Series' },
      { Id: 'b'.repeat(32), Type: 'Folder' },
      { Id: 'c'.repeat(32), Type: 'Video', MediaSources: [] },
      { Id: 'd'.repeat(32), Type: 'Episode' }
    ]);
    expect(plan.targets.map((t) => t.itemId)).toEqual([ID, 'd'.repeat(32)]);
    expect(plan.targets[0].url).toBe(jellyfin.getStreamUrl(ID));
    expect(plan.skipped).toBe(3);
  });

  it('缩略图：每部的雪碧图依次排开，没有 trickplay 的条目另计', () => {
    const plan = planTrickplayPrefetch([movie(), { Id: 'e'.repeat(32), Type: 'Movie', RunTimeTicks: 600 * 10000000 }]);
    expect(plan.targets).toHaveLength(8);
    expect(plan.withoutTrickplay).toBe(1);
  });
});

describe('估算与确认', () => {
  it('有样本用平均大小，没有样本用经验值', () => {
    expect(estimateBytes(10, 4 * MB, DEFAULT_INDEX_BYTES)).toBe(40 * MB);
    expect(estimateBytes(10, 0, DEFAULT_INDEX_BYTES)).toBe(10 * DEFAULT_INDEX_BYTES);
    expect(estimateBytes(10, NaN, DEFAULT_SHEET_BYTES)).toBe(10 * DEFAULT_SHEET_BYTES);
  });

  it('装不装得下：配额 0 = 不限', () => {
    expect(exceedsQuota(100, 50, 1024)).toBe(false);
    expect(exceedsQuota(1000, 50, 1024)).toBe(true);
    expect(exceedsQuota(1e9, 1e9, 0)).toBe(false);
  });

  it('字节与确认文案', () => {
    expect(formatBytes(0)).toBe('0MB');
    expect(formatBytes(6 * MB)).toBe('6MB');
    expect(formatBytes(1.5 * 1024 * MB)).toBe('1.5GB');
    const text = overflowWarning('index', { estimate: 10.5 * 1024 * MB, used: 150 * MB, quota: 1024 * MB, count: 1763, unit: '部影片' });
    expect(text).toContain('1763 部影片');
    expect(text).toContain('10.5GB');
    expect(text).toContain('索引缓存配额 1.0GB');
  });
});

describe('结果汇总', () => {
  const base = { kind: 'index', total: 5, done: 5, fetched: 0, cached: 0, unsupported: 0, failed: 0, missing: 0, bytes: 0, skipped: 0, cancelled: false };
  it('索引：只列非零项', () => {
    expect(summarizePrefetch({ ...base, fetched: 3, bytes: 20 * MB, cached: 1, unsupported: 1 })).toBe('索引缓存：新缓存 3 部 / 20MB，已有 1 部，不支持 1 部（非 MP4 或索引在文件尾）');
    expect(summarizePrefetch({ ...base, fetched: 0, skipped: 2 })).toBe('索引缓存：新缓存 0 部，跳过 2 部（剧集等没有视频文件）');
  });
  it('缩略图：张数与缺图', () => {
    expect(summarizePrefetch({ ...base, kind: 'trickplay', fetched: 40, bytes: 80 * MB, missing: 2, failed: 1 })).toBe('缩略图缓存：新缓存 40 张 / 80MB，服务器上没有 2 张，失败 1 张');
  });
  it('取消过要标出来', () => {
    expect(summarizePrefetch({ ...base, fetched: 2, cancelled: true })).toBe('索引缓存：新缓存 2 部（已取消）');
  });
});
