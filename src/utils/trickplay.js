/**
 * Jellyfin Trickplay Engine & Parser
 * Supports Jellyfin 10.9+ Trickplay Manifests (sprite sheets).
 */

import { jellyfin } from '../api/jellyfinClient';
import { shellImageBase } from './shellOrigin';

// 图片统一走壳内 faraday-img 缓存通道（不与视频流抢连接池）；非壳环境为 '' 原样回退
function imageBase() {
  return shellImageBase(jellyfin.auth.serverUrl) || jellyfin.auth.serverUrl;
}

/**
 * Parse Trickplay info from item details or MediaSources
 * preferredWidth 缺省为 null = 使用清单中实际存在的最高档位
 * （服务端多档时任意场景都拿最清晰的档；单档服务器自动回退到唯一档）
 * preferredSourceId = 多版本条目的当前版本：trickplay 资产按版本各自的
 * MediaSource 生成，切换版本后清单与 URL 都必须跟随该版本
 */
export function getTrickplayInfo(item, { preferredWidth = null, preferredSourceId = null } = {}) {
  const defaultAr = (item?.Width && item?.Height && item.Height > 0)
    ? (item.Width / item.Height)
    : (item?.PrimaryImageAspectRatio && item.PrimaryImageAspectRatio > 0 ? item.PrimaryImageAspectRatio : (16 / 9));
  const defaultIsVertical = defaultAr < 0.9;

  const defaultRet = {
    width: preferredWidth,
    height: Math.round(preferredWidth / defaultAr),
    aspectRatio: defaultAr,
    isVertical: defaultIsVertical,
    interval: 10,
    id: item?.Id || null,
    cols: 10,
    rows: 10,
    hasTrickplay: false,
    // 服务器实际生成了多少格缩略图（清单带 ThumbnailCount 时）；没有这个字段的老服务器为 null
    thumbnailCount: null
  };

  if (!item) return defaultRet;

  const mediaSource =
    (preferredSourceId && (item.MediaSources || []).find(s => s?.Id === preferredSourceId)) ||
    item.MediaSources?.[0];
  const manifests = mediaSource?.Trickplay || mediaSource?.TrickPlay || mediaSource?.trickplay || item.Trickplay || item.TrickPlay;
  const id = mediaSource?.Id || item.Id || null;

  if (!manifests || typeof manifests !== 'object') {
    // If item has width info or default fallback
    return { ...defaultRet, id, hasTrickplay: false };
  }

  let config = manifests;
  const keys = Object.keys(manifests);

  // 多版本条目：Jellyfin 把清单按 MediaSourceId 分组
  // （{srcA: {560: {...}}, srcB: {560: {...}}}）。必须按当前版本取一层，
  // 否则两个 UUID 键会被当成「没有数字宽度档位」→ hasTrickplay=false，
  // 整个条目的进度条/海报预览全部消失（实测加 cq40 第二版本后必现）。
  const SOURCE_KEY_RE = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const sourceKeyed = keys.length > 0 && keys.every(k => SOURCE_KEY_RE.test(k));
  if (sourceKeyed) {
    config = (id && manifests[id] && typeof manifests[id] === 'object')
      ? manifests[id]
      : manifests[keys[0]];
  } else if (keys.length === 1 && manifests[keys[0]] && typeof manifests[keys[0]] === 'object' && !manifests.Width && !manifests[320] && !manifests[640]) {
    // 老格式：{MediaSourceId: {...}} 单键嵌套
    config = manifests[keys[0]];
  }

  // 两条分支（config.Width 单档 / 数字键多档）都会完整赋值 width
  let width;
  let height = 180;
  let interval = 10;
  let cols = 10;
  let rows = 10;
  let thumbnailCount = null;

  if (config.Width && !config[config.Width]) {
    width = config.Width;
    if (config.Height) height = config.Height;
    if (Number.isFinite(config.ThumbnailCount) && config.ThumbnailCount > 0) thumbnailCount = config.ThumbnailCount;
    let rawInterval = config.Interval || 10000;
    if (rawInterval > 1000000) interval = rawInterval / 10000000;
    else if (rawInterval > 100) interval = rawInterval / 1000;
    else interval = rawInterval;

    if (config.TileWidth && config.TileWidth <= 20) {
      cols = config.TileWidth;
      rows = config.TileHeight || config.TileWidth;
    } else if (config.ThumbnailWidth && config.Width > config.ThumbnailWidth) {
      cols = Math.round(config.Width / config.ThumbnailWidth);
      rows = Math.round(config.Height / config.ThumbnailHeight);
    }
  } else {
    const widths = Object.keys(config).map(Number).filter(n => !isNaN(n));
    // 清单里没有任何数字宽度档位（空嵌套对象）：视为无 Trickplay，
    // 避免拼出指向 404 的 URL 渲染出黑框
    if (widths.length === 0) {
      return { ...defaultRet, id, hasTrickplay: false };
    }
    // preferredWidth 未指定 = 取实际存在的最高档（清晰度优先）
    if (widths.includes(preferredWidth)) {
      width = preferredWidth;
    } else if (preferredWidth === null) {
      width = Math.max(...widths);
    } else {
      width = widths.reduce((prev, curr) => Math.abs(curr - preferredWidth) < Math.abs(prev - preferredWidth) ? curr : prev);
    }
    const m = config[width.toString()] || config[width];
    if (m) {
      if (m.Height) height = m.Height;
      if (Number.isFinite(m.ThumbnailCount) && m.ThumbnailCount > 0) thumbnailCount = m.ThumbnailCount;
      let rawInterval = m.Interval || 10000;
      if (rawInterval > 1000000) interval = rawInterval / 10000000;
      else if (rawInterval > 100) interval = rawInterval / 1000;
      else interval = rawInterval;

      if (m.TileWidth && m.TileWidth <= 20) {
        cols = m.TileWidth;
        rows = m.TileHeight || m.TileWidth;
      } else if (m.ThumbnailWidth && m.Width > m.ThumbnailWidth) {
        cols = Math.round(m.Width / m.ThumbnailWidth);
        rows = Math.round(m.Height / m.ThumbnailHeight);
      }
    }
  }

  let aspectRatio = null;
  if (width && height && height > 0) {
    aspectRatio = width / height;
  }
  if ((!aspectRatio || isNaN(aspectRatio)) && item.Width && item.Height && item.Height > 0) {
    aspectRatio = item.Width / item.Height;
  }
  if ((!aspectRatio || isNaN(aspectRatio)) && item.PrimaryImageAspectRatio && item.PrimaryImageAspectRatio > 0) {
    aspectRatio = item.PrimaryImageAspectRatio;
  }
  if (!aspectRatio || isNaN(aspectRatio)) {
    aspectRatio = 16 / 9;
  }

  const isVertical = aspectRatio < 0.9;

  return {
    width,
    height,
    aspectRatio,
    isVertical,
    interval: Math.max(1, interval),
    id,
    cols: Math.max(1, cols),
    rows: Math.max(1, rows),
    hasTrickplay: true,
    thumbnailCount
  };
}

/**
 * 条目全部雪碧图的地址，按播放顺序 0..n-1（批量加载缩略图缓存用）。
 * 张数优先用清单里的 ThumbnailCount（服务器实际生成了多少格），没有这个字段的按
 * 时长 ÷ 间隔推算；至少 1 张（再短的片也有第 0 帧）。
 * 地址与 getTrickplayStyle 拼的是同一个 → 壳内落进同一个缓存键，之后悬停/拖进度直接命中。
 */
export function getTrickplaySheetUrls(item, { preferredSourceId = null } = {}) {
  if (!item || !jellyfin.auth.serverUrl) return [];
  const tp = getTrickplayInfo(item, { preferredSourceId });
  if (!tp.hasTrickplay) return [];
  const targetId = tp.id || item.Id;
  const isSprite = tp.cols > 1 && tp.rows > 1;
  const tilesPerSheet = isSprite ? tp.cols * tp.rows : 1;
  let tiles = tp.thumbnailCount;
  if (!tiles) {
    const durationSec = item.RunTimeTicks ? item.RunTimeTicks / 10000000 : 0;
    tiles = Math.floor(durationSec / tp.interval);
  }
  const count = Math.max(1, Math.ceil(tiles / tilesPerSheet));
  const urls = [];
  for (let i = 0; i < count; i++) {
    urls.push(`${imageBase()}/Videos/${targetId}/Trickplay/${tp.width}/${i}.jpg?ApiKey=${jellyfin.auth.token}&MediaSourceId=${targetId}`);
  }
  return urls;
}

const spriteCache = new Set();

// 海报可见即预热：进入视口的卡片预载第 0 张雪碧图（悬停首帧零等待）；
// 没缓存就会经代理下载落盘，有缓存则浏览器/代理直接去重，代价为零
const prefetchSeen = new Set();
let posterObserver = null;

export function prefetchTrickplayFirstSheet(item) {
  if (!item || !jellyfin.auth.serverUrl) return;
  const key = item.Id;
  if (prefetchSeen.has(key)) return;
  prefetchSeen.add(key);
  const tp = getTrickplayInfo(item);
  if (!tp.hasTrickplay) return;
  const targetId = tp.id || item.Id;
  preloadTrickplaySprite(
    `${imageBase()}/Videos/${targetId}/Trickplay/${tp.width}/0.jpg?ApiKey=${jellyfin.auth.token}&MediaSourceId=${targetId}`,
    { background: true }
  );
}

export function observePosterPrefetch(el, item) {
  if (!el || !item || typeof IntersectionObserver === 'undefined') return () => {};
  if (!posterObserver) {
    posterObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        posterObserver.unobserve(entry.target);
        const it = entry.target.__prefetchItem;
        if (it) prefetchTrickplayFirstSheet(it);
      }
    }, { rootMargin: '300px' });
  }
  el.__prefetchItem = item;
  posterObserver.observe(el);
  return () => posterObserver.unobserve(el);
}

// 最近请求过的前台雪碧图（新 → 旧）。保留当前与上一张的在途下载：
// 鼠标划过时会连续跨过多张雪碧图，若每张都掐掉上一张，任何一张都来不及下完，
// 预览只能停在旧图上（表现为"每张雪碧图只闪一下第一帧"）。保留上一张还能让
// 来回擦洗直接命中缓存。
const FOREGROUND_KEEP = 2;
let foregroundPreloadUrls = [];

function abortPreload(url) {
  const img = preloadImages.get(url);
  if (img) {
    try {
      img.onload = null;
      img.onerror = null;
      img.src = ''; // 中止在途请求
    } catch {}
    preloadImages.delete(url);
  }
  spriteCache.delete(url);
}

/**
 * 单张雪碧图预载。
 * foreground（默认）：当前鼠标正停留/正在擦洗的那一张——清掉排队并只保留
 *   最近两张在途（当前 + 上一张），更早的游离散图（误碰其他海报留下的）掐掉；
 *   不掐上一张，保证跨图时至少有一张能下完并进入浏览器缓存。
 * background：低优先级预热（当前仅旧的整片预载使用）。
 */
export function preloadTrickplaySprite(imageUrl, { background = false } = {}) {
  if (!imageUrl || typeof Image === 'undefined') return;
  if (!background) {
    preloadQueue.length = 0;
    foregroundPreloadUrls = [imageUrl, ...foregroundPreloadUrls.filter(url => url !== imageUrl)]
      .slice(0, FOREGROUND_KEEP);
    for (const url of [...preloadImages.keys()]) {
      if (!foregroundPreloadUrls.includes(url)) abortPreload(url);
    }
  }
  if (spriteCache.has(imageUrl)) return;
  spriteCache.add(imageUrl);
  const img = new Image();
  preloadImages.set(imageUrl, img);
  const done = () => { preloadImages.delete(imageUrl); };
  img.onload = done;
  img.onerror = () => { preloadImages.delete(imageUrl); spriteCache.delete(imageUrl); };
  try { img.fetchPriority = 'low'; } catch {}
  img.src = imageUrl;
}

// 整片预载走低并发队列：同源 HTTP/1.1 连接池只有 6 条，不限流时新片
// MISS 风暴会占满连接池，把视频流/API/已缓存图的请求全部堵在队列里
// （表现为：滑到未缓存帧后，连已缓存帧也显示不出来，直到整批下完）。
// 2 并发在慢链路上总吞吐不变（带宽才是瓶颈），但随时留出余量通道。
const PRELOAD_CONCURRENCY = 2;
const preloadQueue = [];
const preloadImages = new Map(); // url -> Image（播放开始时用于取消在途预载）
let preloadActive = 0;

function pumpPreloadQueue() {
  while (preloadActive < PRELOAD_CONCURRENCY && preloadQueue.length) {
    const url = preloadQueue.shift();
    if (spriteCache.has(url)) continue;
    spriteCache.add(url);
    preloadActive++;
    const img = new Image();
    preloadImages.set(url, img);
    const done = () => {
      preloadImages.delete(url);
      preloadActive--;
      pumpPreloadQueue();
    };
    img.onload = done;
    img.onerror = done;
    img.src = url;
  }
}

/**
 * 取消所有 trickplay 预载（排队 + 在途）。
 * 播放/seek 开始时必须调用：10Mbps 上行下，几十张雪碧图（每张数百 KB）
 * 会和视频流抢带宽/HTTP 连接池，表现为"起播要等 trickplay 下载完"。
 * 取消后 spriteCache 同步移除，用户真正拖动进度条时仍可按需重新加载。
 */
export function cancelTrickplayPreloads() {
  preloadQueue.length = 0;
  for (const url of [...preloadImages.keys()]) abortPreload(url);
  foregroundPreloadUrls = [];
  preloadActive = 0;
}

/**
 * 整片雪碧图预热（jellow「缩略图全部预切到内存」的 web 等价）。
 * ⚠️ 不要在播放开始时调用：实测 40 张、2 并发会占满 10Mbps 上行带宽，
 * 视频起播要等这批雪碧图下完（用户体感"播放被 trickplay 卡住"）。
 * 当前 FloatingVideoWindow 已移除该调用，保留按需加载；
 * 如未来要用，必须在首帧稳定后且仅在内网/高速链路启用。
 */
export function preloadAllTrickplaySprites(item) {
  if (!item || typeof Image === 'undefined' || !jellyfin.auth.serverUrl) return;
  const tp = getTrickplayInfo(item);
  if (!tp.hasTrickplay) return;
  const durationSec = item.RunTimeTicks ? item.RunTimeTicks / 10000000 : 0;
  if (!durationSec) return;
  const targetId = tp.id || item.Id;
  const totalTiles = Math.floor(durationSec / tp.interval);
  const isSprite = tp.cols > 1 && tp.rows > 1;
  const tilesPerSheet = Math.max(1, tp.cols * tp.rows);
  const sheetCount = isSprite ? Math.ceil(totalTiles / tilesPerSheet) : totalTiles + 1;
  const count = Math.min(sheetCount, 40);
  preloadQueue.length = 0; // 换片：旧条目剩余预载不再排队（在途/已缓存照常生效）
  for (let i = 0; i < count; i++) {
    const url = `${imageBase()}/Videos/${targetId}/Trickplay/${tp.width}/${i}.jpg?ApiKey=${jellyfin.auth.token}&MediaSourceId=${targetId}`;
    if (!spriteCache.has(url)) preloadQueue.push(url);
  }
  pumpPreloadQueue();
}

/**
 * Calculate sprite URL and CSS background coordinates for a given playback time in seconds
 */
export function getTrickplayStyle(item, timeInSeconds, options = {}) {
  if (!item || !jellyfin.auth.serverUrl) return null;

  const tp = getTrickplayInfo(item, options);
  // 无 Trickplay 清单时不返回样式（组件回退显示"无 Trickplay 帧"提示），
  // 避免拼出指向 404 的 URL 显示坏图
  if (!tp.hasTrickplay) return null;

  const targetId = tp.id || item.Id;
  const time = Math.max(0, timeInSeconds || 0);

  const totalTiles = Math.floor(time / tp.interval);
  const isSprite = tp.cols > 1 && tp.rows > 1;
  const tilesPerSheet = tp.cols * tp.rows;
  const spriteIdx = isSprite ? Math.floor(totalTiles / tilesPerSheet) : totalTiles;

  const imageUrl = `${imageBase()}/Videos/${targetId}/Trickplay/${tp.width}/${spriteIdx}.jpg?ApiKey=${jellyfin.auth.token}&MediaSourceId=${targetId}`;

  preloadTrickplaySprite(imageUrl);

  if (isSprite) {
    const tileIdx = totalTiles % tilesPerSheet;
    const colIdx = tileIdx % tp.cols;
    const rowIdx = Math.floor(tileIdx / tp.cols);
    
    const posX = tp.cols > 1 ? (colIdx / (tp.cols - 1)) * 100 : 0;
    const posY = tp.rows > 1 ? (rowIdx / (tp.rows - 1)) * 100 : 0;

    return {
      backgroundImage: `url("${imageUrl}")`,
      backgroundSize: `${tp.cols * 100}% ${tp.rows * 100}%`,
      backgroundPosition: `${posX}% ${posY}%`,
      backgroundRepeat: 'no-repeat',
      aspectRatio: `${tp.aspectRatio}`
    };
  }

  return {
    backgroundImage: `url("${imageUrl}")`,
    backgroundSize: 'contain',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
    aspectRatio: `${tp.aspectRatio}`
  };
}
