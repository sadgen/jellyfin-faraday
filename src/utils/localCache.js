import { useEffect, useSyncExternalStore } from 'react';

/**
 * 桌面壳（desktop-faraday v0.5+）本地缓存状态：流索引缓存与图片缓存里各有哪些条目。
 *
 * 壳的 preload 暴露 window.desktopFaradayCache.snapshot() → { indexIds, trickplayIds }；
 * 缓存有增删时壳派发 faraday:cache-changed。这里收成一个外部 store，媒体库订阅一次、
 * 把算出来的状态作为 prop 传给 memo 化的卡片——缓存变化时不让整墙卡片重渲染。
 *
 * 图片这边只看 trickplay 缩略图，不看海报：海报一显示卡片就进缓存，拿它当「图片已缓存」
 * 这一格见到就亮，按状态筛选还会边滚边自己变空；缩略图要到悬停 / 拖进度 / 播放才进来。
 *
 * 非壳环境（局域网浏览器/安卓 WebView）没有这个桥：没有标记也没有筛选。
 */

const EMPTY = { indexIds: new Set(), trickplayIds: new Set() };
let snapshot = EMPTY;
const listeners = new Set();

/**
 * 条目是否落在选中的缓存状态里（多选取并集：勾「仅索引」+「都有」= 凡是有流索引的）
 * @param {string[]} selected - CACHE_STATES 的 id 子集；空数组 = 不筛选
 */
export function matchesCacheFilter(cache, itemId, selected = []) {
  if (!Array.isArray(selected) || selected.length === 0) return true;
  return selected.includes(cacheStateOf(cache, itemId));
}

/** 按缓存状态筛选的选项；dot 与卡片上标记的颜色对应 */
export const CACHE_STATES = [
  { id: 'none', label: '未缓存', title: '两套本地缓存里都没有的影片', dot: 'bg-gray-500' },
  { id: 'index', label: '仅索引', title: '只有流索引在本地（起播不必重下索引）', dot: 'bg-sky-400' },
  { id: 'trickplay', label: '仅缩略图', title: '只有 trickplay 缩略图在本地（拖进度时的预览图）；海报不算', dot: 'bg-fuchsia-400' },
  { id: 'both', label: '都有', title: '流索引和 trickplay 缩略图都在本地', dot: 'bg-emerald-400' }
];

export function subscribeLocalCache(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLocalCache() {
  return snapshot;
}

function sameIds(a, b) {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** 从壳桥拉一次快照；两套 id 都没变就不通知 */
export function syncLocalCache() {
  const bridge = typeof window !== 'undefined' ? window.desktopFaradayCache : null;
  if (!bridge) return;
  const next = bridge.snapshot() || {};
  const toSet = (list) => new Set((Array.isArray(list) ? list : []).map((id) => String(id).toLowerCase()));
  const nextSnapshot = { indexIds: toSet(next.indexIds), trickplayIds: toSet(next.trickplayIds) };
  if (sameIds(nextSnapshot.indexIds, snapshot.indexIds) && sameIds(nextSnapshot.trickplayIds, snapshot.trickplayIds)) return;
  snapshot = nextSnapshot;
  for (const listener of [...listeners]) listener();
}

export const hasLocalCacheBridge = () =>
  typeof window !== 'undefined' && Boolean(window.desktopFaradayCache);

// ---- 批量加载缓存：多选后把清单交给壳，壳逐个回源落盘、每完成一项回报一次进度 ----

/** 这版壳支不支持批量加载（早期壳的桥只有快照） */
export const canPrefetchCache = () =>
  hasLocalCacheBridge() &&
  typeof window.desktopFaradayCache.prefetch === 'function' &&
  typeof window.desktopFaradayCache.stats === 'function';

/**
 * 两套缓存的占用与配额（开始加载前估算装不装得下）：
 * { index: { usedBytes, quotaBytes, count, avgBytes } | null, images: { usedBytes, quotaBytes, avgTrickplayBytes } | null }
 */
export function getCacheStats() {
  return window.desktopFaradayCache.stats();
}

/**
 * 开始一个加载任务，同一时间只能跑一个。
 * targets：kind='index' 是 [{ itemId, url }]（流地址，壳按它算缓存键）；
 *          kind='trickplay' 是雪碧图地址数组（faraday-img://…，与悬停预览同一个地址）。
 * → Promise<{ ok: true, jobId } | { ok: false, reason: 'busy' | 'unavailable' | 'empty' }>
 */
export function startCachePrefetch(kind, targets) {
  return window.desktopFaradayCache.prefetch({ kind, targets });
}

/** 取消：不再开始新的，在途的那几项下完为止（都是缓存，下完无害） */
export function cancelCachePrefetch(jobId) {
  try {
    window.desktopFaradayCache.cancelPrefetch?.(jobId);
  } catch {
    // 桥不可用时忽略
  }
}

/**
 * 进度：壳每完成一项推一次
 * { jobId, kind, total, done, fetched, cached, unsupported, failed, missing, bytes, finished, cancelled }
 */
export function subscribeCachePrefetch(listener) {
  const handler = (e) => listener(e.detail);
  window.addEventListener('faraday:cache-prefetch', handler);
  return () => window.removeEventListener('faraday:cache-prefetch', handler);
}

/** 条目的缓存状态：'none' | 'index' | 'trickplay' | 'both' */
export function cacheStateOf(cache, itemId) {
  const id = String(itemId).toLowerCase();
  const index = cache.indexIds.has(id);
  const trickplay = cache.trickplayIds.has(id);
  if (index && trickplay) return 'both';
  if (index) return 'index';
  if (trickplay) return 'trickplay';
  return 'none';
}

export function useLocalCache() {
  // 桥的首批数据异步到达，可能早于本模块挂上监听：挂载时补拉一次
  useEffect(() => { syncLocalCache(); }, []);
  return useSyncExternalStore(subscribeLocalCache, getLocalCache);
}

syncLocalCache();
if (typeof window !== 'undefined') {
  window.addEventListener('faraday:cache-changed', syncLocalCache);
}
