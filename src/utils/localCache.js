import { useEffect, useSyncExternalStore } from 'react';

/**
 * 壳（桌面 desktop-faraday v0.5+ / 安卓壳）本地缓存状态：流索引缓存与图片缓存里各有哪些条目。
 *
 * 壳暴露 window.desktopFaradayCache.snapshot() → { indexIds, trickplayIds }（桌面在 preload、
 * 安卓在文档起始注入的缓存桥里）；缓存有增删时壳派发 faraday:cache-changed。这里收成一个外部 store，媒体库订阅一次、
 * 把算出来的状态作为 prop 传给 memo 化的卡片——缓存变化时不让整墙卡片重渲染。
 *
 * 图片这边只看 trickplay 缩略图，不看海报：海报一显示卡片就进缓存，拿它当「图片已缓存」
 * 这一格见到就亮，按状态筛选还会边滚边自己变空；缩略图要到悬停 / 拖进度 / 播放才进来。
 *
 * 非壳环境（局域网浏览器）没有这个桥：没有标记也没有筛选。
 *
 * 管理操作（看占用/清空/清最旧）desktop 走应用菜单；安卓壳没有菜单，同一个桥对象上
 * 多挂一层操作面（stats/clearIndex/clearImage/pruneOldest/refresh），由设置面板的
 * LocalCachePanel 调用，下面两个格式化函数是给它拼回执用的。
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
/**
 * 壳的桥是否带管理操作面（安卓壳：stats/clearIndex/clearImage/pruneOldest）。
 * 不能用 stats() 当判据——桌面壳 v0.6 的桥也有 stats（给批量加载估容量），
 * 但它没有 clearIndex/pruneOldest，缓存管理走应用菜单。以清除类方法为准。
 */
export const hasLocalCacheManage = () => {
  if (typeof window === 'undefined') return false;
  const bridge = window.desktopFaradayCache;
  return (
    Boolean(bridge) &&
    typeof bridge.stats === 'function' &&
    typeof bridge.clearIndex === 'function' &&
    typeof bridge.pruneOldest === 'function'
  );
};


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

/** 字节数 → 人读（缓存面板用：MB 一位小数、GB 两位） */
export function formatCacheBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 缓存操作结果 → 一句话回执。
 * @param {string} kind - 'clearIndex' | 'clearImage' | 'prune'
 * @param {object} result - 原生返回：{ items, freedBytes } 或 prune 的 { index: {…}, image: {…} }
 * @param {number} [fraction] - prune 的比例（0.3 → 「30%」）
 */
export function describeCacheAction(kind, result, fraction) {
  const r = result || {};
  if (kind === 'clearIndex') return `已清空流索引：${r.items ?? 0} 项 / ${formatCacheBytes(r.freedBytes)}`;
  if (kind === 'clearImage') return `已清空图片：${formatCacheBytes(r.freedBytes)}`;
  const parts = [];
  if (r.index) parts.push(`流索引 ${r.index.items ?? 0} 项`);
  if (r.image) parts.push(`图片 ${r.image.items ?? 0} 项`);
  return `已清理最旧 ${Math.round((fraction ?? 0) * 100)}%：${parts.join(' · ')}`;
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
