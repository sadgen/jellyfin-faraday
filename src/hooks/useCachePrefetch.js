import { useCallback, useEffect, useRef, useState } from 'react';
import { startCachePrefetch, cancelCachePrefetch, getCacheStats, subscribeCachePrefetch } from '../utils/localCache';
import {
  planIndexPrefetch, planTrickplayPrefetch, estimateBytes, exceedsQuota, overflowWarning,
  DEFAULT_INDEX_BYTES, DEFAULT_SHEET_BYTES
} from '../utils/cachePrefetch';

/** 做完后的结果在底栏上挂这么久，然后自己收起 */
const SUMMARY_LINGER_MS = 20000;
const ZERO_PROGRESS = { done: 0, fetched: 0, cached: 0, unsupported: 0, failed: 0, missing: 0, bytes: 0 };

/**
 * 多选底栏「加载索引缓存 / 加载缩略图缓存」的状态：清单在页面整理，下载在桌面壳里跑，
 * 这里只负责开工前估个体积、把壳回报的进度收起来。同一时间只有一个任务。
 *
 * 任务不随多选退出而中断——都是缓存，下完无害；底栏缩成一行进度继续跟着。
 *
 * @param {object} opts
 * @param {boolean} opts.enabled 桌面壳带批量加载通道时才为 true（否则不订阅进度）
 * @param {object[]} opts.items 选中的条目
 * @param {{ indexIds: Set<string> }} opts.localCache 两套本地缓存里各有哪些条目
 */
export function useCachePrefetchJob({ enabled, items, localCache }) {
  const [job, setJob] = useState(null);
  const jobRef = useRef(job);
  jobRef.current = job;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const cacheRef = useRef(localCache);
  cacheRef.current = localCache;

  useEffect(() => {
    if (!enabled) return undefined;
    return subscribeCachePrefetch((progress) => {
      setJob((prev) => (prev && progress && prev.jobId === progress.jobId ? { ...prev, ...progress } : prev));
    });
  }, [enabled]);

  useEffect(() => {
    if (!job?.finished) return undefined;
    const finished = job;
    const timer = setTimeout(() => setJob((prev) => (prev === finished ? null : prev)), SUMMARY_LINGER_MS);
    return () => clearTimeout(timer);
  }, [job]);

  const start = useCallback(async (kind) => {
    const current = jobRef.current;
    if (current && !current.finished) return; // 已有任务在跑（按钮此时已禁用，双保险）
    const selected = itemsRef.current;
    const plan = kind === 'index' ? planIndexPrefetch(selected) : planTrickplayPrefetch(selected);
    if (!plan.targets.length) {
      alert(kind === 'index'
        ? '选中的条目里没有能加载索引的影片（剧集要点进去选具体的集）'
        : '选中的条目在服务器上都没有生成 trickplay 缩略图');
      return;
    }
    // 估算装不装得下：装不下先问一句——否则全库选中会白下载几个 GB，再被后来者挤掉
    try {
      const stats = await getCacheStats();
      const s = kind === 'index' ? stats?.index : stats?.images;
      if (s) {
        // 已有索引的不用再下，不计入
        const pending = kind === 'index'
          ? plan.targets.filter((t) => !cacheRef.current.indexIds.has(String(t.itemId).toLowerCase()))
          : plan.targets;
        const estimate = estimateBytes(
          pending.length,
          kind === 'index' ? s.avgBytes : s.avgTrickplayBytes,
          kind === 'index' ? DEFAULT_INDEX_BYTES : DEFAULT_SHEET_BYTES
        );
        if (pending.length && exceedsQuota(s.usedBytes, estimate, s.quotaBytes)) {
          const go = confirm(overflowWarning(kind, {
            estimate, used: s.usedBytes, quota: s.quotaBytes, count: pending.length,
            unit: kind === 'index' ? '部影片' : '张缩略图'
          }));
          if (!go) return;
        }
      }
    } catch {
      // 拿不到占用数据就不拦，照样加载
    }
    // 桥不可用（invoke 抛错）同样按没启动处理
    const res = await startCachePrefetch(kind, plan.targets).catch(() => null);
    if (!res?.ok) {
      alert(res?.reason === 'busy'
        ? '已有一个加载任务在进行，等它做完再来'
        : '桌面壳的缓存服务没有在运行');
      return;
    }
    setJob({
      jobId: res.jobId,
      kind,
      total: plan.targets.length,
      ...ZERO_PROGRESS,
      skipped: plan.skipped || 0,
      finished: false,
      cancelled: false
    });
  }, []);

  const cancel = useCallback(() => {
    const current = jobRef.current;
    if (current && !current.finished) cancelCachePrefetch(current.jobId);
  }, []);

  const dismiss = useCallback(() => setJob(null), []);

  return { job, start, cancel, dismiss };
}
