import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { syncLocalCache, subscribeLocalCache, getLocalCache, cacheStateOf, matchesCacheFilter, hasLocalCacheBridge, hasLocalCacheManage, CACHE_STATES, formatCacheBytes, describeCacheAction } from '../localCache';

// 壳的 preload 在页面里暴露的桥；测试里用桩替换
function installBridge(indexIds = [], trickplayIds = []) {
  window.desktopFaradayCache = { snapshot: () => ({ indexIds, trickplayIds }) };
}

// 模块级状态跨用例共享：每个用例前后都清回空快照、拆掉桥
function reset() {
  installBridge([], []);
  syncLocalCache();
  delete window.desktopFaradayCache;
}
beforeEach(reset);
afterEach(reset);

describe('本地缓存状态 localCache', () => {
  it('没有壳桥（局域网浏览器）：恒为空快照', () => {
    expect(hasLocalCacheBridge()).toBe(false);
    expect(hasLocalCacheManage()).toBe(false);
    expect(() => syncLocalCache()).not.toThrow();
    expect(getLocalCache().indexIds.size).toBe(0);
    expect(getLocalCache().trickplayIds.size).toBe(0);
  });

  it('有壳桥：从桥读入两套 id，统一成小写', () => {
    installBridge(['817E0C2A-aaaa'], ['0460BF56']);
    expect(hasLocalCacheBridge()).toBe(true);
    syncLocalCache();
    expect(getLocalCache().indexIds.has('817e0c2a-aaaa')).toBe(true);
    expect(getLocalCache().trickplayIds.has('0460bf56')).toBe(true);
  });

  it('快照没变不重复通知；任何一套变了才通知', () => {
    // store 只发「变了」的信号不带载荷：收到通知时再读当前快照
    const seen = [];
    const unsubscribe = subscribeLocalCache(() => seen.push(getLocalCache()));
    try {
      installBridge(['a'], ['x']);
      syncLocalCache();
      syncLocalCache(); // 同一批
      installBridge(['a'], ['x']);
      syncLocalCache();
      expect(seen.length).toBe(1);

      installBridge(['a'], ['x', 'y']); // 只有缩略图这套变了
      syncLocalCache();
      expect(seen.length).toBe(2);
      expect(seen[1].trickplayIds.has('y')).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('监听壳派发的变更事件（缓存有增删）', () => {
    installBridge(['a'], []);
    syncLocalCache();
    installBridge(['a'], ['d']);
    window.dispatchEvent(new window.CustomEvent('faraday:cache-changed'));
    expect(getLocalCache().trickplayIds.has('d')).toBe(true);
  });

  it('管理操作面只有安卓壳的桥有（desktop 的桥没有清除类方法，走应用菜单）', () => {
    installBridge(['a'], []);
    expect(hasLocalCacheBridge()).toBe(true);
    expect(hasLocalCacheManage()).toBe(false); // 只有 snapshot
    // desktop v0.6 的桥也有 stats（给批量加载估容量），不能当判据
    window.desktopFaradayCache.stats = async () => ({});
    expect(hasLocalCacheManage()).toBe(false);
    window.desktopFaradayCache.clearIndex = async () => ({});
    window.desktopFaradayCache.pruneOldest = async () => ({});
    expect(hasLocalCacheManage()).toBe(true);
  });

  it('缓存状态四种情况', () => {
    const cache = { indexIds: new Set(['both', 'index']), trickplayIds: new Set(['both', 'trickplay']) };
    expect(cacheStateOf(cache, 'none')).toBe('none');
    expect(cacheStateOf(cache, 'index')).toBe('index');
    expect(cacheStateOf(cache, 'trickplay')).toBe('trickplay');
    expect(cacheStateOf(cache, 'both')).toBe('both');
    expect(cacheStateOf(cache, 'BOTH')).toBe('both'); // id 大小写不敏感
  });

  it('筛选项与状态一一对应', () => {
    expect(CACHE_STATES.map((s) => s.id).sort()).toEqual(['both', 'index', 'none', 'trickplay']);
  });

  it('按状态筛选可多选（取并集）；空选 = 不筛选', () => {
    const cache = { indexIds: new Set(['both', 'index']), trickplayIds: new Set(['both', 'trickplay']) };
    const ids = ['none', 'index', 'trickplay', 'both'];
    const shown = (selected) => ids.filter((id) => matchesCacheFilter(cache, id, selected));

    expect(shown([])).toEqual(ids);
    expect(ids.filter((id) => matchesCacheFilter(cache, id))).toEqual(ids); // 不传同样是不筛选
    // 只勾一个 = 原来的单选
    expect(shown(['index'])).toEqual(['index']);
    expect(shown(['none'])).toEqual(['none']);
    // 勾「仅索引」+「都有」= 凡是有流索引的；勾「未缓存」+「仅缩略图」= 凡是没有流索引的
    expect(shown(['index', 'both'])).toEqual(['index', 'both']);
    expect(shown(['none', 'trickplay'])).toEqual(['none', 'trickplay']);
    expect(shown(['none', 'index', 'trickplay', 'both'])).toEqual(ids);
    expect(shown(['none', 'both'])).toEqual(['none', 'both']);
  });
});

describe('缓存管理回执（安卓壳设置面板用）', () => {
  it('字节数：MB 一位小数、GB 两位、非法与非正数按 0', () => {
    const MB = 1024 * 1024;
    expect(formatCacheBytes(0)).toBe('0 MB');
    expect(formatCacheBytes(-5)).toBe('0 MB');
    expect(formatCacheBytes(undefined)).toBe('0 MB');
    expect(formatCacheBytes(58.25 * MB)).toBe('58.3 MB');
    expect(formatCacheBytes('2048')).toBe('0.0 MB');
    expect(formatCacheBytes(1.5 * 1024 * MB)).toBe('1.50 GB');
  });

  it('清空流索引 / 清空图片', () => {
    expect(describeCacheAction('clearIndex', { items: 12, freedBytes: 611000000 })).toBe('已清空流索引：12 项 / 582.7 MB');
    expect(describeCacheAction('clearImage', { freedBytes: 0 })).toBe('已清空图片：0 MB');
    expect(describeCacheAction('clearIndex', undefined)).toBe('已清空流索引：0 项 / 0 MB');
  });

  it('清最旧：两套各报删掉几项，比例写成百分数', () => {
    expect(describeCacheAction('prune', { index: { items: 4, freedBytes: 1 }, image: { items: 71, freedBytes: 2 } }, 0.3))
      .toBe('已清理最旧 30%：流索引 4 项 · 图片 71 项');
    expect(describeCacheAction('prune', { index: { items: 0, freedBytes: 0 }, image: { items: 0, freedBytes: 0 } }, 0.9))
      .toBe('已清理最旧 90%：流索引 0 项 · 图片 0 项');
    expect(describeCacheAction('prune', {}, 0.6)).toBe('已清理最旧 60%：');
  });
});
