/**
 * 多选后的批量加载缓存（仅桌面壳）：把选中的条目整理成壳要的清单、估算体积、汇总结果。
 * 纯函数，不碰 DOM；界面在 components/CachePrefetchBar.jsx，壳那头的实现在 desktop-faraday。
 *
 * 两套缓存：
 * - 索引缓存：普通 MP4 的 moov，起播不必重下。清单 = [{ itemId, url }]，url 是流地址——
 *   壳按 itemId + 服务器算缓存键，所以必须和播放时用的是同一个地址
 * - 缩略图缓存：trickplay 雪碧图。清单 = 雪碧图地址数组，和悬停预览用的是同一个地址
 *   → 落进同一个缓存键
 */
import { jellyfin } from '../api/jellyfinClient';
import { getTrickplaySheetUrls } from './trickplay';

const MB = 1024 * 1024;
/** 有视频文件、索引缓存用得上的条目类型。剧集（Series）本身没有文件，要到集才有 */
export const INDEXABLE_TYPES = new Set(['Movie', 'Episode', 'Video']);
/** 缓存里还没有样本时按经验值估：库里 moov 多在 4~8MB，雪碧图（560 档横屏）约 2MB */
export const DEFAULT_INDEX_BYTES = 6 * MB;
export const DEFAULT_SHEET_BYTES = 2 * MB;

/** 选中条目里哪些能加载索引；其余（剧集、文件夹等没有视频文件的）记为 skipped */
export function planIndexPrefetch(items, streamUrlFor = (item) => jellyfin.getStreamUrl(item.Id)) {
  const targets = [];
  let skipped = 0;
  for (const item of items || []) {
    const noMedia = Array.isArray(item.MediaSources) && item.MediaSources.length === 0;
    if (!INDEXABLE_TYPES.has(item.Type) || noMedia) {
      skipped++;
      continue;
    }
    const url = streamUrlFor(item);
    if (!url) {
      skipped++;
      continue;
    }
    targets.push({ itemId: item.Id, url });
  }
  return { targets, skipped };
}

/** 选中条目的全部雪碧图地址；服务器上没生成 trickplay 的条目记为 withoutTrickplay */
export function planTrickplayPrefetch(items, sheetUrlsFor = (item) => getTrickplaySheetUrls(item)) {
  const targets = [];
  let withoutTrickplay = 0;
  for (const item of items || []) {
    const urls = sheetUrlsFor(item) || [];
    if (!urls.length) {
      withoutTrickplay++;
      continue;
    }
    targets.push(...urls);
  }
  return { targets, withoutTrickplay };
}

/** 估算要下载多少：缓存里已有样本就用它的平均大小，没有就用经验值 */
export function estimateBytes(count, avgBytes, fallbackBytes) {
  const per = Number.isFinite(avgBytes) && avgBytes > 0 ? avgBytes : fallbackBytes;
  return Math.max(0, count) * per;
}

/** 装不装得下：配额为 0 = 不限，永远装得下 */
export function exceedsQuota(usedBytes, addBytes, quotaBytes) {
  return quotaBytes > 0 && usedBytes + addBytes > quotaBytes;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0MB';
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1)}GB`;
  return `${Math.max(1, Math.round(bytes / MB))}MB`;
}

/** 超过配额时确认框里的话 */
export function overflowWarning(kind, { estimate, used, quota, count, unit }) {
  const name = kind === 'index' ? '索引缓存' : '缩略图缓存';
  return [
    `选中的 ${count} ${unit}估算要下载约 ${formatBytes(estimate)}。`,
    `${name}配额 ${formatBytes(quota)}（已用 ${formatBytes(used)}），装不下的会把早先缓存的挤掉，最后只留最新的那部分。`,
    '',
    '仍要继续吗？'
  ].join('\n');
}

/** 做完（或取消）后的一句汇总 */
export function summarizePrefetch(job) {
  const tail = job.cancelled ? '（已取消）' : '';
  const size = job.bytes ? ` / ${formatBytes(job.bytes)}` : '';
  if (job.kind === 'index') {
    const parts = [`新缓存 ${job.fetched} 部${size}`];
    if (job.cached) parts.push(`已有 ${job.cached} 部`);
    if (job.unsupported) parts.push(`不支持 ${job.unsupported} 部（非 MP4 或索引在文件尾）`);
    if (job.failed) parts.push(`失败 ${job.failed} 部`);
    if (job.skipped) parts.push(`跳过 ${job.skipped} 部（剧集等没有视频文件）`);
    return `索引缓存：${parts.join('，')}${tail}`;
  }
  const parts = [`新缓存 ${job.fetched} 张${size}`];
  if (job.cached) parts.push(`已有 ${job.cached} 张`);
  if (job.missing) parts.push(`服务器上没有 ${job.missing} 张`);
  if (job.failed) parts.push(`失败 ${job.failed} 张`);
  return `缩略图缓存：${parts.join('，')}${tail}`;
}
