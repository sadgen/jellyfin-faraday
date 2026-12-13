import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { syncLocalCache, subscribeLocalCache, getLocalCache, cacheStateOf, hasLocalCacheBridge, CACHE_STATES } from '../localCache';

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
  it('没有壳桥（局域网浏览器/安卓 WebView）：恒为空快照', () => {
    expect(hasLocalCacheBridge()).toBe(false);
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
});
