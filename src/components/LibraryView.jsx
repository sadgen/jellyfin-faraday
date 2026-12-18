import { useState, useMemo, useEffect, useLayoutEffect, useRef, useCallback, memo } from 'react';
import { createPortal } from 'react-dom';
import { jellyfin } from '../api/jellyfinClient';
import { getTrickplayStyle, getTrickplayInfo } from '../utils/trickplay';
import { detectDuplicateMedia } from '../utils/duplicateChecker';
import { scanLibraryHealth } from '../utils/healthInspector';
import { aggregateActors } from '../utils/actorAggregator';
import { stackMediaItems } from '../utils/mediaStacking';
import { sortMediaItems, sortMediaItemsByDuplicateGroups } from '../utils/mediaSorter';
import { useViewport } from '../hooks/useViewport';
import { getPlaybackDefaults, setPlaybackDefaults, QUALITY_OPTIONS, SPEED_PRESETS, PATROL_INTERVALS, GYRO_SWEEP_OPTIONS, MOBILE_OPEN_MODE_OPTIONS } from '../utils/playbackDefaults';
import { SEEK_SPEED_OPTIONS, getStoredSeekSpeed, setStoredSeekSpeed } from '../utils/seekSettings';
import { GESTURE_ACTIONS, getGestureSettings, setGestureSettings } from '../utils/gestureSettings';
import { getAutoTrickplayEnabled } from '../utils/trickplaySettings';
import { pushSentinel, consumeSentinel, sentinelDepth } from '../utils/backSentinel';
import MobileActionSheet from './MobileActionSheet';
import DeleteConfirmModal from './DeleteConfirmModal';
import CardContextMenu from './CardContextMenu';
import SubtitleBadgeChip from './SubtitleBadgeChip';
import CacheBadge from './CacheBadge';
import { BADGE_FILTER_OPTIONS, matchesBadgeFilter, nextBadgeMode } from '../utils/subtitleBadge';
import { useLocalCache, cacheStateOf, hasLocalCacheBridge, hasLocalCacheManage, CACHE_STATES, matchesCacheFilter, canPrefetchCache } from '../utils/localCache';
import { rangeSelection, applyRangeSelection, rectIntersects } from '../utils/selection';
import { armLongPress } from '../utils/longPress';
import ServerSwitchMenu from './ServerSwitchMenu';
import SeriesPage from './SeriesPage';
import { CachePrefetchButtons, CachePrefetchStatus } from './CachePrefetchBar';
import { useCachePrefetchJob } from '../hooks/useCachePrefetch';
import {
  Play, Pause, Images, Star, Eye, Search,
  Trash2, Folder, Film,
  ArrowUpDown, X, RefreshCw, Layers, LayoutGrid,
  Grid, List, MoreVertical, Calendar,
  Users, Tag, Check, ChevronRight, ChevronDown,
  SlidersHorizontal, Info, RotateCcw, History, Zap, ShieldAlert, Sparkles, Wand2, Shuffle, Settings, Database } from 'lucide-react';
import { nativePlayerBridge, isNativePlayerAvailable } from '../utils/nativePlayerBridge';

// 桌面壳（preload 在页面脚本之前就暴露了缓存桥）才有本地缓存筛选；浏览器/安卓里不出现
const HAS_CACHE_BRIDGE = hasLocalCacheBridge();
// 多选底栏的「加载索引缓存 / 加载缩略图缓存」：要壳带批量加载通道（旧壳只有快照）
const CAN_PREFETCH_CACHE = canPrefetchCache();
// 安卓壳的桥带管理操作面（看占用/清空/清最旧）；桌面壳的缓存管理在应用菜单里，不显示这个入口
const HAS_CACHE_MANAGE = hasLocalCacheManage();

// 多选态下可以鼠标框选的页签（演职员页签有自己的一套演员框选，不在此列）
const MARQUEE_TABS = ['items', 'duplicates', 'health', 'folder'];
// 框选：按住移动超过这么多像素才算拖动（以内算点按，照常勾选/取消这一张）
const MARQUEE_MIN_DISTANCE = 6;
// 框选：指针停在滚动区上/下边缘这么多像素以内就持续滚屏
const MARQUEE_EDGE = 40;

const isFileEntry = (it) => !it.IsFolder && it.Type !== 'Folder' && it.Type !== 'CollectionFolder';

const SUB_TABS = [
  { id: 'items', label: '影片', icon: Film },
  { id: 'following', label: '追剧关注', icon: Sparkles },
  { id: 'nextup', label: 'NextUp', icon: Zap },
  { id: 'resume', label: '继续观看', icon: RotateCcw },
  { id: 'folder', label: '文件夹', icon: Folder },
  { id: 'history', label: '历史', icon: History },
  { id: 'genres', label: '类型', icon: Tag },
  { id: 'persons', label: '演职员', icon: Users },
  { id: 'years', label: '年份', icon: Calendar },
  { id: 'collections', label: '合集', icon: Layers },
  { id: 'duplicates', label: '查重清理', icon: Layers },
  { id: 'health', label: '损坏排查', icon: ShieldAlert }
];

// A-Z 字母索引（# 代表非字母开头）
const LETTER_INDEXES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#'];

// 其他网格视图（文件夹 / 追剧关注 / 继续观看 / NextUp / 历史 / 演员 / 类型 / 年份 / 合集 / 损坏排查）的默认每行列数
const SECONDARY_GRID_DEFAULT_COLUMNS = {
  folder: 6, following: 6, genres: 6, persons: 5, years: 8, collections: 6, resume: 6, nextup: 6, history: 6, health: 6
};

// 按标签页读取持久化的每行列数（1-12），无记录时使用默认值
function getSecondaryGridColumns(tab) {
  try {
    const saved = parseInt(localStorage.getItem(`jf_library_grid_cols_${tab}`) || '', 10);
    if (!isNaN(saved) && saved >= 1 && saved <= 12) return saved;
  } catch {
    // ignore storage errors
  }
  return SECONDARY_GRID_DEFAULT_COLUMNS[tab] || 6;
}

const STATUS_OPTIONS = [
  { id: 'all', label: '全部' },
  { id: 'unplayed', label: '👀 未播完' },
  { id: 'played', label: '✅ 已播' }
];

const PLAY_COUNT_OPTIONS = [
  { id: 'play_0', label: '0次', title: '未播放过 (0次)' },
  { id: 'play_1', label: '1次', title: '播放过1次' },
  { id: 'play_lte_1', label: '≤1次', title: '0次或1次' },
  { id: 'play_2_5', label: '2-5次', title: '播放 2 至 5 次' },
  { id: 'play_5_10', label: '5-10次', title: '播放 5 至 10 次' },
  { id: 'play_gte_10', label: '10+次', title: '播放 10 次以上' }
];

// 标签筛选三态在筛选条按钮上的样子：不限=灰字原名，有=青色原名，非=琥珀色「非X」
const BADGE_MODE_CLASS = {
  yes: 'bg-slate-700 text-cyan-300 font-bold shadow',
  no: 'bg-slate-700 text-amber-300 font-bold shadow'
};
const badgeFilterLabel = (opt, mode) => (mode === 'no' ? `非${opt.label}` : opt.label);
function badgeFilterTitle(opt, mode) {
  const state = mode === 'yes' ? `有：${opt.title}` : mode === 'no' ? `非：${opt.title} 以外` : opt.title;
  const step = mode === 'yes' ? '再点：切到「非」' : mode === 'no' ? '再点：取消' : '点一下：有；再点：非；再点：取消';
  return `${state}（${step}）`;
}

const SORT_OPTIONS = [
  { id: 'date_desc', label: '添加日期 (最新)' },
  { id: 'date_asc', label: '添加日期 (最早)' },
  { id: 'name_asc', label: '名称 (A-Z)' },
  { id: 'name_desc', label: '名称 (Z-A)' },
  { id: 'rating_desc', label: '社区评分 (最高)' },
  { id: 'rating_asc', label: '社区评分 (最低)' },
  { id: 'year_desc', label: '发行年份 (最新)' },
  { id: 'year_asc', label: '发行年份 (最早)' },
  { id: 'playcount_desc', label: '播放次数 (最多)' },
  { id: 'playcount_asc', label: '播放次数 (最少)' },
  { id: 'runtime_desc', label: '时长 (最长)' },
  { id: 'random', label: '随机乱序' }
];

/**
 * Movie Card with Clean Unmasked Timeline Trickplay
 * - In Poster mode (2:3): Pops up a 480x270 2X-enlarged Trickplay preview
 * - Auto-detects top viewport boundary: pops below card if near top, pops above otherwise!
 */
const MediaCard = memo(function MediaCard({
  item,
  isDuplicate,
  cacheState = null,
  viewLayout = 'poster',
  isSelected = false,
  isSelecting = false,
  isMobileViewport = false,
  belowFloatingWindows = false,
  // LibraryView 的 ref：框选拖动中为 true（ref 身份稳定，不触发卡片重渲染）
  selectDragRef = null,
  onToggleSelect,
  onPlay,
  onPlayModal,
  onPlayVr,
  onToggleFavorite,
  onTogglePlayed,
  onOpenDetail,
  onOpenMetadataEditor,
  onOpenIdentify,
  onRefreshMetadata,
  onDelete,
  onUpdateItem,
  onOpenSeries,
  onOpenActionSheet,
  onOpenMiniWindow,
  onCloseMiniWindow,
  onToggleMiniPause,
  miniState
}) {
  const [isHovered, setIsHovered] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState(null);
  const [trickplayTime, setTrickplayTime] = useState(null);
  const [hoverPercent, setHoverPercent] = useState(0);
  const [isNearTop, setIsNearTop] = useState(false);

  const cardRef = useRef(null);
  // 悬停预览防误碰：鼠标停留 300ms 才真正触发雪碧图加载；快速扫过不下载。
  // 激活后不再对位置更新节流：同一张雪碧图内换帧是纯 CSS background-position，
  // 零网络请求；150ms 节流会把整片时长压成"几分钟一帧"（用户实测 10s 档雪碧图
  // 悬停时像每几分钟才换一张），反而失去悬停擦洗的意义。
  const pendingTrickplayTimeRef = useRef(null);
  const hoverPreviewActiveRef = useRef(false);
  const hoverDwellTimerRef = useRef(null);

  const isBackdrop = viewLayout === 'backdrop';
  // 封面回退链：Primary(海报/截图封面) → Thumb → Backdrop → 无 tag 兜底；
  // 服务端 404 时由 img onError 回退到垫底的占位图标
  const posterUrl = useMemo(() => {
    return jellyfin.getBestImageUrl(item, { maxWidth: isBackdrop ? 500 : 360, preferBackdrop: isBackdrop });
  }, [item, isBackdrop]);

  const isFavorite = !!item.UserData?.IsFavorite;
  const isPlayed = !!item.UserData?.Played;
  const playCount = item.UserData?.PlayCount || 0;
  const isSeries = item.Type === 'Series';
  const unplayedCount = item.UserData?.UnplayedItemCount || 0;

  const durationSec = useMemo(() => {
    return item.RunTimeTicks ? item.RunTimeTicks / 10000000 : 7200;
  }, [item.RunTimeTicks]);

  const durationText = useMemo(() => {
    if (!item.RunTimeTicks) return '';
    const totalMinutes = Math.floor(item.RunTimeTicks / (10000000 * 60));
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours > 0) return `${hours}小时${mins}分`;
    return `${mins}分钟`;
  }, [item.RunTimeTicks]);

  const seriesInfoText = useMemo(() => {
    if (!isSeries) return '';
    const seasons = item.ChildCount;
    if (seasons) return `${seasons} 季`;
    return '电视剧';
  }, [isSeries, item.ChildCount]);

  const formatTime = (seconds) => {
    if (!seconds || isNaN(seconds)) return '00:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const rafIdRef = useRef(null);
  const isLongPressActiveRef = useRef(false);
  const startPosRef = useRef({ x: 0, y: 0 });
  // 在途的长按计时（见 utils/longPress.js）；框选拖动期间为 true，用来暂停悬停预览
  const cancelSelectPressRef = useRef(null);
  // 触摸擦洗会话状态（touchend 重置）：started=已记录起点 / scrubbing=横向擦洗中 /
  // canceled=判定为滚动 / startPercent=擦洗激活瞬间的时间锚点（全屏相对映射基准）
  const touchScrubRef = useRef({ started: false, scrubbing: false, canceled: false, startX: 0, startY: 0, startPercent: 0 });
  // 最近一次提交时的原始触点百分比（迟滞死区的比较基准）
  const touchPercentRef = useRef(0);
  // 最后一次 pointerdown 的来源类型：安卓长按触发 contextmenu 时区分触摸/鼠标右键
  const lastPointerTypeRef = useRef('mouse');

  const handlePointerDown = useCallback((e) => {
    if (e.button !== undefined && e.button !== 0) return;
    // 记录最后 pointer 来源：安卓长按会触发 contextmenu（见 handleCoverContextMenu），
    // 触摸来源的 contextmenu 不启动自动预览
    lastPointerTypeRef.current = e.pointerType || 'mouse';
    startPosRef.current = { x: e.clientX, y: e.clientY };
    isLongPressActiveRef.current = false;
    cancelSelectPressRef.current?.();
    cancelSelectPressRef.current = armLongPress(e.currentTarget, () => {
      isLongPressActiveRef.current = true;
      if (onToggleSelect) {
        onToggleSelect(item.Id);
      }
      // 震动延迟到批量操作栏实际绘制的帧（双 rAF），与视觉反馈同步——
      // 同步震动会早于面板滑入动画约 300ms，手感脱节
      requestAnimationFrame(() => requestAnimationFrame(() => {
        try {
          if (navigator.vibrate) navigator.vibrate(40);
        } catch {
          // ignore
        }
      }));
    }, 800, { leaveOnExit: e.pointerType !== 'touch' });  // 800ms：450ms 会撞上擦洗 trickplay 前手指在触点的犹豫期（300~700ms）造成误多选
  }, [item.Id, onToggleSelect]);

  const handlePointerMove = useCallback((e) => {
    if (!cancelSelectPressRef.current) return;
    const dx = Math.abs(e.clientX - startPosRef.current.x);
    const dy = Math.abs(e.clientY - startPosRef.current.y);
    if (dx > 10 || dy > 10) {
      cancelSelectPressRef.current();
      cancelSelectPressRef.current = null;
    }
  }, []);

  const handlePointerUp = useCallback(() => {
    cancelSelectPressRef.current?.();
    cancelSelectPressRef.current = null;
  }, []);

  // 卸载时作废在途的长按计时（否则计时器到点还会切换一次选中）
  useEffect(() => () => { cancelSelectPressRef.current?.(); }, []);

  // 右键缩略图/海报：从鼠标当前位置开始自动播放 trickplay（再右键一次停止）。
  // 不弹浏览器菜单；自动预览与悬停解耦——鼠标移开继续播，换卡不受影响。
  // 仅限真实鼠标右键：安卓长按也会触发 contextmenu（右键语义），若同样启动
  // 自动预览 = 「长按固定显示 trickplay」，与长按多选 800ms 正面冲突
  // （2026-11-10 用户拍板删除的正是这个；点按预览/横滑擦洗/悬停预览均保留）
  const handleCoverContextMenu = useCallback((e) => {
    e.preventDefault();
    if (lastPointerTypeRef.current === 'touch') return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setIsNearTop(rect.top < 300);
    if (autoPlayingRef.current) {
      setAutoPlaying(false);
      setTrickplayTime(durationSec * percent);
      setHoverPercent(percent);
      return;
    }
    setHoverPercent(percent);
    setTrickplayTime(durationSec * percent);
    setAutoPlaying(true);
  }, [durationSec]);

  // ============ 右下角三按钮：框内播放视频 / 框内 trickplay / 恢复 ============
  // inlineState：背板（缩略图）卡的框内视频状态。桌面浏览器直接播直连流；
  // 安卓壳走原生会话（镜像 rect 驱动 SurfaceView 变换到卡片矩形，零原生改动）
  const [inlineState, setInlineState] = useState(null); // null | 'playing' | 'paused'
  const inlineVideoRef = useRef(null);
  const inlineStateRef = useRef(null);
  inlineStateRef.current = inlineState;
  // 框内视频擦洗松手 seek 要读「此刻」的预览时间（useCallback 闭包会陈旧）
  const trickplayTimeRef = useRef(null);
  trickplayTimeRef.current = trickplayTime;

  // ============ 缩略图模式框内视频：底部悬浮进度条（可拖动 seek） ============
  // 进度条只跟随真实播放进度（timeupdate 驱动；原生壳由 bridge 回推 timeupdate）；
  // 拖动期间用本地预览百分比压住播放进度，松手才 seek（对齐浮窗交互）
  const [inlineProgress, setInlineProgress] = useState(0); // 0-100
  const [inlineDuration, setInlineDuration] = useState(0);
  const [inlineDragPercent, setInlineDragPercent] = useState(null); // 拖动预览 0-1
  const [inlineHoverPercent, setInlineHoverPercent] = useState(null); // 悬停预览 0-1
  const inlineBarRef = useRef(null);
  const inlineDragPercentRef = useRef(null);

  // 卸载时清掉悬停停留计时，避免组件销毁后定时器仍触发预览请求
  useEffect(() => () => {
    if (hoverDwellTimerRef.current) {
      clearTimeout(hoverDwellTimerRef.current);
      hoverDwellTimerRef.current = null;
    }
  }, []);

  const startInlineVideo = useCallback(() => {
    setInlineProgress(0);
    setInlineDragPercent(null);
    setInlineHoverPercent(null);
    inlineDragPercentRef.current = null;
    if (isNativePlayerAvailable()) {
      const mirrorEl = inlineVideoRef.current;
      if (!mirrorEl) return;
      setInlineState('playing');
      nativePlayerBridge.loadStream(
        { jellyfin, videoEl: mirrorEl },
        {
          itemId: item.Id,
          mediaSourceId: item.Id,
          playMethod: 'DirectPlay',
          streamUrl: jellyfin.getStreamUrl(item.Id),
          initialSeekTime: 0,
          floating: true
        }
      );
    } else {
      setInlineState('playing'); // <video autoPlay> 由 JSX 渲染驱动
    }
  }, [item]);

  const toggleInlinePause = useCallback(() => {
    if (isNativePlayerAvailable()) {
      const pause = inlineStateRef.current === 'playing';
      nativePlayerBridge.setPaused(item.Id, pause);
      setInlineState(pause ? 'paused' : 'playing');
    } else {
      const v = inlineVideoRef.current;
      if (!v) return;
      if (v.paused) { v.play().catch(() => {}); setInlineState('playing'); }
      else { v.pause(); setInlineState('paused'); }
    }
  }, [item.Id]);

  const stopInlineVideo = useCallback(() => {
    if (isNativePlayerAvailable()) {
      nativePlayerBridge.notifyClosed(item.Id); // close(floating) → 原生会话结束
    } else {
      const v = inlineVideoRef.current;
      if (v) {
        try { v.pause(); } catch {}
        v.removeAttribute('src');
        try { v.load(); } catch {}
      }
    }
    setInlineState(null);
    setInlineProgress(0);
    setInlineDragPercent(null);
    setInlineHoverPercent(null);
    inlineDragPercentRef.current = null;
  }, [item.Id]);

  // 浏览器模式起播兜底：无手势上下文时 autoplay 可能被策略拦下 → 先试静音重播，
  // 仍失败则标记暂停态（用户点 ▶ 时有真实手势即可播）
  useEffect(() => {
    if (inlineState !== 'playing' || isNativePlayerAvailable()) return;
    const v = inlineVideoRef.current;
    if (!v) return;
    const t = setTimeout(() => {
      if (!v.paused) return;
      v.muted = true;
      v.play().catch(() => setInlineState('paused'));
    }, 250);
    return () => clearTimeout(t);
  }, [inlineState]);

  // 框内视频真实时长：浏览器读 video.duration；原生壳镜像元素 duration 为
  // bridge 影子属性；两者都还没就绪时退回条目的 RunTimeTicks
  const getInlineDurationSec = useCallback(() => {
    const v = inlineVideoRef.current;
    if (v && Number.isFinite(v.duration) && v.duration > 0) return v.duration;
    return item.RunTimeTicks ? item.RunTimeTicks / 10000000 : 0;
  }, [item.RunTimeTicks]);

  // 进度跟随播放（浏览器 timeupdate 原生事件；原生壳 bridge 收到 faradayState 后
  // 在镜像元素上补派 timeupdate）。拖动/悬停预览期间不覆盖本地预览位置
  const handleInlineTimeUpdate = useCallback(() => {
    const v = inlineVideoRef.current;
    if (!v) return;
    const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (item.RunTimeTicks ? item.RunTimeTicks / 10000000 : 0);
    if (d > 0) {
      setInlineDuration(d);
      if (inlineDragPercentRef.current === null) {
        setInlineProgress(Math.max(0, Math.min(100, ((v.currentTime || 0) / d) * 100)));
      }
    }
  }, [item.RunTimeTicks]);

  // 进度条松手 seek：浏览器直接改 currentTime；原生壳转发 bridge.seek
  const seekInlineTo = useCallback((percent) => {
    const d = getInlineDurationSec();
    if (!(d > 0)) return;
    const t = Math.max(0, Math.min(d, d * percent));
    if (isNativePlayerAvailable()) {
      nativePlayerBridge.seek(item.Id, t);
      // 原生壳：镜像元素不设 currentTime（会触发 seeking 转发二次 seek），
      // 位置以原生回推的 faradayState 为准；本地进度先乐观跳到目标
    } else {
      const v = inlineVideoRef.current;
      if (v) { try { v.currentTime = t; } catch {} }
    }
    setInlineProgress(percent * 100);
  }, [getInlineDurationSec, item.Id]);

  const inlinePercentFromClientX = useCallback((clientX) => {
    const bar = inlineBarRef.current;
    if (!bar) return null;
    const rect = bar.getBoundingClientRect();
    if (!rect.width) return null;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handleInlineBarMouseDown = useCallback((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = inlinePercentFromClientX(e.clientX);
    if (p === null) return;
    inlineDragPercentRef.current = p;
    setInlineDragPercent(p);
    setInlineHoverPercent(p);

    const handleMove = (mv) => {
      const np = inlinePercentFromClientX(mv.clientX);
      if (np === null) return;
      inlineDragPercentRef.current = np;
      setInlineDragPercent(np);
      setInlineHoverPercent(np);
    };
    const handleUp = (up) => {
      const np = inlinePercentFromClientX(up.clientX);
      const finalP = np ?? inlineDragPercentRef.current;
      inlineDragPercentRef.current = null;
      setInlineDragPercent(null);
      setInlineHoverPercent(null);
      if (finalP !== null) seekInlineTo(finalP);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  }, [inlinePercentFromClientX, seekInlineTo]);

  const handleInlineBarMouseMove = useCallback((e) => {
    if (inlineDragPercentRef.current !== null) return;
    const p = inlinePercentFromClientX(e.clientX);
    setInlineHoverPercent(p);
  }, [inlinePercentFromClientX]);

  const handleInlineBarMouseLeave = useCallback(() => {
    if (inlineDragPercentRef.current !== null) return;
    setInlineHoverPercent(null);
  }, []);

  const handleInlineBarTouchStart = useCallback((e) => {
    if (e.touches.length !== 1) return;
    e.stopPropagation();
    const p = inlinePercentFromClientX(e.touches[0].clientX);
    if (p === null) return;
    inlineDragPercentRef.current = p;
    setInlineDragPercent(p);
    setInlineHoverPercent(p);
  }, [inlinePercentFromClientX]);

  const handleInlineBarTouchMove = useCallback((e) => {
    if (e.touches.length !== 1 || inlineDragPercentRef.current === null) return;
    e.stopPropagation();
    const p = inlinePercentFromClientX(e.touches[0].clientX);
    if (p === null) return;
    inlineDragPercentRef.current = p;
    setInlineDragPercent(p);
    setInlineHoverPercent(p);
  }, [inlinePercentFromClientX]);

  const handleInlineBarTouchEnd = useCallback((e) => {
    e.stopPropagation();
    const finalP = inlineDragPercentRef.current;
    inlineDragPercentRef.current = null;
    setInlineDragPercent(null);
    setInlineHoverPercent(null);
    if (finalP !== null) seekInlineTo(finalP);
  }, [seekInlineTo]);

  // 框内 trickplay 播放/暂停（复用右键自动预览状态机；暂停=冻结当前帧）

  const handleCardClick = useCallback((e) => {
    if (isLongPressActiveRef.current) {
      isLongPressActiveRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isSelecting) {
      e.preventDefault();
      e.stopPropagation();
      // Shift 点按 = 从锚点连选到这一张（见 LibraryView handleToggleSelect）
      if (onToggleSelect) onToggleSelect(item.Id, { range: e.shiftKey });
      return;
    }
    if (isSeries) {
      (onOpenSeries || onOpenDetail)?.(item);
      return;
    }
    // 框内视频播放中：点卡片 = 暂停/恢复（避免同条目再开浮窗引发会话搬家）
    if (inlineStateRef.current) {
      toggleInlinePause();
      return;
    }
    setAutoPlaying(false); // 起播正片后停掉卡片上的自动预览
    // 用最新指针位置（即使悬停预览还没到 300ms 激活），点哪从哪开始
    const startAt = trickplayTimeRef.current ?? pendingTrickplayTimeRef.current;
    onPlay(item, startAt);
  }, [isSelecting, isSeries, item, onOpenDetail, onPlay, onToggleSelect, toggleInlinePause]);

  // 中键点击海报：从头开始播放（startSecond=0 为显式起播点，忽略续播；
  // 剧集由上层解析为 NextUp/第一集后同样从 0 起播）
  const handleCardAuxClick = useCallback((e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (isLongPressActiveRef.current || isSelecting) return;
    if (e.target.closest('button')) return;
    onPlay(item, 0);
  }, [isSelecting, item, onPlay]);

  const handleCardMouseDown = useCallback((e) => {
    if (e.button === 1) e.preventDefault(); // 阻止中键自动滚动
  }, []);

  const handleCoverMouseMove = useCallback((e) => {
    // 框内视频播放中不弹悬停预览（滑动擦洗预览仍可用，见 touch handlers）
    if (inlineStateRef.current) return;
    // 设置里关掉「悬停自动加载 Trickplay」后，鼠标移动不再写预览时间：
    // tpStyle 保持 null → 不渲染预览窗、不拼雪碧图 URL（零请求）。
    // 右键自动预览 / 右下角按钮 / 手机触摸擦洗都是显式操作，走各自处理器，不受此开关影响。
    if (!getAutoTrickplayEnabled()) return;
    const target = e.currentTarget;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (!rect.width) return;
    const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const time = durationSec * percent;
    // 点击起播位置始终用最新指针位置，不受下面的停留/节流影响
    pendingTrickplayTimeRef.current = time;
    setHoverPercent(percent);

    // 自动预览中鼠标移动 = 直接跳转定位，定时器从新位置继续逐帧前进
    if (autoPlayingRef.current) {
      hoverPreviewActiveRef.current = true;
      setTrickplayTime(time);
      setIsNearTop(rect.top < 300);
      return;
    }

    // 首次进入卡片：指针【停稳】300ms 才激活预览（每次移动都重置计时器）。
    // 误碰一扫而过、横扫整排海报都不会下载 1.7MB 雪碧图；只有停下来看才加载。
    if (!hoverPreviewActiveRef.current) {
      if (hoverDwellTimerRef.current) clearTimeout(hoverDwellTimerRef.current);
      hoverDwellTimerRef.current = setTimeout(() => {
        hoverDwellTimerRef.current = null;
        hoverPreviewActiveRef.current = true;
        setTrickplayTime(pendingTrickplayTimeRef.current);
        setIsNearTop(rect.top < 300);
      }, 300);
      return;
    }

    // 已激活：逐次更新（不节流）。同一张雪碧图内只改 background-position，
    // 不会产生额外请求；跨图时才换 URL（预载层会保留当前+上一张，见 trickplay.js）。
    setTrickplayTime(time);
    setIsNearTop(rect.top < 300);
  }, [durationSec]);

  // 悬停预览按 pointerType 过滤：桌面真实鼠标（pointerType='mouse'）正常悬停预览；
  // 触摸松手后的模拟 mousemove 无对应 pointer 事件，被天然挡掉（否则长按/点按
  // 松手后会残留一张永不关闭的静态预览=「固定显示 trickplay」的一部分）。
  // 同时合并长按位移取消（原独立 onPointerMove={handlePointerMove}）——同 JSX 元素
  // 写两个 onPointerMove 属性会静默后者覆盖前者（esbuild 无警告），曾致悬停预览整体失效
  const handleCoverPointerMove = useCallback((e) => {
    handlePointerMove(e);
    // 框选拖动中不弹悬停预览（鼠标扫过谁谁弹一张 540px 的窗，还会顺手下载雪碧图）
    if (e.pointerType === 'mouse' && !selectDragRef?.current) handleCoverMouseMove(e);
  }, [handlePointerMove, handleCoverMouseMove, selectDragRef]);

  // Touch tracking for mobile devices (trickplay follows finger)
  // 手机手指易颤：竖版海报把整部片长压在一百多像素宽度上，1px 抖动就是几分钟跳帧。
  // 策略：位移<10px 视为点按（保留按位置起播）；垂直位移占优视为滚动网格并取消本次；
  // 进入擦洗后为「隐形全屏进度条」：以按下位置锚定起播时间，横向位移按「整屏宽=全片长」
  // 相对映射（手指滑出海报不受限，屏幕即擦洗轨），叠加半步迟滞过滤微颤、显示原始时间；
  // 触摸隐式捕获保证整根手指的移动都派发给起始海报，松手即收
  const handleCoverTouchMove = useCallback((e) => {
    if (!e.touches || e.touches.length === 0) return;
    const touch = e.touches[0];
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const rawPercent = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));

    const g = touchScrubRef.current;
    if (!g.started) {
      g.started = true;
      g.startX = touch.clientX;
      g.startY = touch.clientY;
    }

    if (!g.scrubbing && !g.canceled) {
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      if (Math.hypot(dx, dy) < 10) {
        // 点按：维持原行为（预览落在触点，供点击按位置起播）；
        // 框内视频播放中不弹预览（点按=暂停/恢复）
        if (!inlineStateRef.current) {
          setHoverPercent(rawPercent);
          setTrickplayTime(durationSec * rawPercent);
          setIsNearTop(rect.top < 240);
        }
        return;
      }
      if (Math.abs(dy) > Math.abs(dx)) {
        // 垂直位移占优 = 滚动网格，收起预览并放弃本次触点的擦洗。
        // 卡片 trickplay 自动播放中不收——收了会把预览时间清空，
        // 自动播放下一拍从头重来（滚动网格也会把预览打回开头）
        g.canceled = true;
        if (!autoPlayingRef.current) {
          setTrickplayTime(null);
          setHoverPercent(0);
        }
        return;
      }
      g.scrubbing = true;
      g.startPercent = rawPercent; // 激活瞬间的时间锚点
      touchPercentRef.current = rawPercent;
    }
    if (g.canceled) return;

    // 相对映射：屏幕宽 = 全片长。半步死区 1px（全步 2px = 片长/屏宽一半）：
    // 手机竖屏 ~400px 宽时一部 2 小时电影有 ~200 个停留点、剧集逐帧可停；
    // 代价是 ±1px 内的手指微颤不再被时间下限兜底，抖动感由真机体验裁决
    const dx = touch.clientX - g.startX;
    const screenW = window.innerWidth || rect.width;
    const mapped = Math.max(0, Math.min(1, g.startPercent + dx / screenW));
    const stepPercent = 2 / screenW;
    if (Math.abs(mapped - touchPercentRef.current) < stepPercent / 2) return;
    touchPercentRef.current = mapped;
    setHoverPercent(mapped);
    setTrickplayTime(durationSec * mapped);
    setIsNearTop(rect.top < 240);
  }, [durationSec, item]);

  const handleCoverTouchEnd = useCallback(() => {
    const wasScrubbing = touchScrubRef.current.scrubbing;
    touchScrubRef.current = { started: false, scrubbing: false, canceled: false, startX: 0, startY: 0, startPercent: 0 };
    // 自动播放中松手：保留擦洗到位的时间，逐帧前进从该处继续
    // （清空会让自动播放下一拍从 0 重来 = 擦洗后跳回开头）
    if (autoPlayingRef.current) return;
    // 框内视频播放中擦洗松手 = 把视频 seek 到擦洗位置（对齐浮窗「松手才 seek」）
    if (inlineStateRef.current && wasScrubbing && trickplayTimeRef.current != null) {
      const t = trickplayTimeRef.current;
      if (Number.isFinite(t) && t > 0) {
        if (isNativePlayerAvailable()) {
          nativePlayerBridge.seek(item.Id, t);
        } else {
          const v = inlineVideoRef.current;
          if (v) { try { v.currentTime = t; } catch {} }
        }
      }
    }
    // 松手立即收起预览（无延迟）
    setTrickplayTime(null);
    setHoverPercent(0);
  }, [item.Id]);

  const handleCoverMouseLeave = useCallback(() => {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    // 自动预览不随鼠标离开而停止（右键再次点击才停），保留画面继续逐帧播放
    if (autoPlayingRef.current) {
      setIsHovered(false);
      setHoverPercent(0);
      return;
    }
    setIsHovered(false);
    setTrickplayTime(null);
    setHoverPercent(0);
    // 离开卡片：清掉停留计时与激活态；误碰的 300ms 内不会发起任何雪碧图请求
    if (hoverDwellTimerRef.current) {
      clearTimeout(hoverDwellTimerRef.current);
      hoverDwellTimerRef.current = null;
    }
    hoverPreviewActiveRef.current = false;
    pendingTrickplayTimeRef.current = null;
    // 不再在这里 cancelTrickplayPreloads：300ms 停留门槛已经保证"误碰不留下载"，
    // 而预览激活后用户是真的在看——刚发起的那张雪碧图必须让它下完并进缓存，
    // 否则每次离开都白下，回头再看还要重新拉（"几分钟才一张图"的元凶）。
    // 播放/seek 的带宽让路由 playbackSessionController 统一取消。
    // 注意：不在这里关闭 Portal 菜单（menuAnchor）——菜单渲染在 body 上，
    // 鼠标移出卡片进入菜单会触发本回调，若在此关闭则菜单无法点击。
    // 菜单的关闭由 CardContextMenu 的外部点击 / Esc / 滚动 / 选中项处理。
  }, []);

  const tpInfo = useMemo(() => getTrickplayInfo(item), [item]);

  // 缩略图模式：自动播放 trickplay（点击按钮后按雪碧图帧间隔逐帧前进，循环播放；
  // 自动播放期间鼠标移动不抢占，再次点击按钮或移出卡片停止）
  const [autoPlaying, setAutoPlaying] = useState(false);
  const autoPlayingRef = useRef(false);
  autoPlayingRef.current = autoPlaying;
  useEffect(() => {
    if (!autoPlaying || !tpInfo.hasTrickplay) return undefined;
    const id = setInterval(() => {
      setTrickplayTime((t) => {
        const next = (t === null ? 0 : t) + Math.max(1, tpInfo.interval);
        return next >= durationSec ? 0 : next;
      });
    }, 280);
    return () => clearInterval(id);
  }, [autoPlaying, tpInfo.hasTrickplay, tpInfo.interval, durationSec]);

  // 自动播放时底部进度条随预览位置同步前进（与鼠标擦洗同款视觉）
  useEffect(() => {
    if (autoPlaying && trickplayTime !== null && durationSec > 0) {
      setHoverPercent(Math.max(0, Math.min(1, trickplayTime / durationSec)));
    }
  }, [autoPlaying, trickplayTime, durationSec]);

  // 卡片滚出视口自动停（避免屏幕外的自动预览空转拉雪碧图）
  useEffect(() => {
    if (!cardRef.current || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) setAutoPlaying(false);
      }
    });
    io.observe(cardRef.current);
    return () => io.disconnect();
  }, []);

  const toggleCardTrickplay = useCallback(() => {
    if (autoPlayingRef.current) {
      setAutoPlaying(false);
    } else {
      setTrickplayTime((t) => (t === null ? 0 : t));
      setAutoPlaying(true);
    }
  }, []);

  // 恢复静态：停视频 / 停 trickplay / 关迷你窗
  const restoreCardStatic = useCallback(() => {
    if (inlineStateRef.current) stopInlineVideo();
    setAutoPlaying(false);
    setTrickplayTime(null);
    if (miniState?.open && onCloseMiniWindow) onCloseMiniWindow(item.Id);
  }, [item.Id, miniState, onCloseMiniWindow, stopInlineVideo]);

  // 海报卡①：开迷你浮窗（桌面锚定卡片旁）；手机直接走普通浮窗
  // 背板卡①：框内视频播放/暂停
  const handlePlayButton = useCallback((e) => {
    e.stopPropagation();
    if (inlineStateRef.current) {
      toggleInlinePause();
      return;
    }
    if (isBackdrop) {
      startInlineVideo();
      return;
    }
    if (miniState?.open) {
      if (onToggleMiniPause) onToggleMiniPause(item.Id);
      return;
    }
    const startAt = trickplayTimeRef.current ?? pendingTrickplayTimeRef.current;
    if (isMobileViewport || !onOpenMiniWindow) {
      setAutoPlaying(false);
      onPlay(item, startAt);
      return;
    }
    const rect = cardRef.current?.getBoundingClientRect();
    if (rect && onOpenMiniWindow) onOpenMiniWindow(item, rect, startAt);
  }, [isBackdrop, isMobileViewport, item, miniState, onOpenMiniWindow, onToggleMiniPause, onPlay, startInlineVideo, toggleInlinePause]);

  // 框内播放时点卡片 = 暂停/恢复（避免同条目再开浮窗引发会话搬家）


  // Trickplay 兜底封面：仅当条目元数据完全没有封面图 tag（Primary/Thumb/Backdrop 均无，
  // 典型如 ScreenGrabber 失败的自制视频）时才用 Trickplay 第 0 帧垫底；
  // 有封面 tag 但图片确认加载失败（404/坏链）的卡片，同样垫雪碧图——
  // 仅该卡触发且 spriteCache 去重 + 代理持久缓存，不会重现整页拖慢。
  const [posterFailed, setPosterFailed] = useState(false);
  useEffect(() => { setPosterFailed(false); }, [posterUrl]);
  const coverTrickplayStyle = useMemo(() => {
    if (!tpInfo.hasTrickplay) return null;
    const tags = item.ImageTags || {};
    if (tags.Primary || tags.Thumb || tags.Backdrop) return posterFailed ? getTrickplayStyle(item, 0) : null;
    return getTrickplayStyle(item, 0);
  }, [item, tpInfo.hasTrickplay, posterFailed]);

  const tpStyle = useMemo(() => {
    if (trickplayTime === null) return null;
    return getTrickplayStyle(item, trickplayTime);
  }, [item, trickplayTime]);

  // 边缘列海报的预览窗居中于卡片、半宽超出屏外——用卡片几何 + 预览窗布局宽
  // 推算理论位置并钳制（offsetWidth 不受 zoom 动画影响、卡片矩形不含子 transform，
  // 与当前平移状态解耦，恒定输出避免「测已平移矩形→算回0→弹回越界」的振荡）
  const previewRef = useRef(null);
  const [previewShift, setPreviewShift] = useState(0);
  useLayoutEffect(() => {
    if (!tpStyle) {
      setPreviewShift(0);
      return;
    }
    const el = previewRef.current;
    const parent = el?.offsetParent;
    if (!el || !parent) return;
    const pr = parent.getBoundingClientRect();
    const w = el.offsetWidth;
    if (!w || !pr.width) return;
    const vw = window.innerWidth;
    const margin = 8;
    const center = pr.left + pr.width / 2;
    const left = center - w / 2;
    const right = left + w;
    let shift = 0;
    if (left < margin) shift = margin - left;
    else if (right > vw - margin) shift = (vw - margin) - right;
    setPreviewShift(shift);
  }, [tpStyle, tpInfo.isVertical]);

  return (
    <div
      ref={cardRef}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={handleCoverMouseLeave}
      data-item-id={item.Id}
      style={{
        // 浮窗打开时悬停卡片抬升上限压到浮窗层（z-40）之下，trickplay 照常显示；
        // 鼠标在浮窗上时事件被浮窗拦截，不会触发下方海报的预览。
        // 多选态仍压制 hover 抬升，但本卡预览窗实际打开时（tpStyle）必须抬升，
        // 否则下方相邻海报（同为 z-1 且 DOM 靠后）会盖住预览
        zIndex: isSelecting && !tpStyle ? 1 : (isHovered || tpStyle) ? (belowFloatingWindows ? 30 : 999) : 1
      }}
      className={`group relative flex flex-col bg-slate-900/50 rounded-xl transition-all duration-150 select-none will-change-transform ${
        isSelected
          ? 'border-2 border-cyan-400 ring-2 ring-cyan-400/40 shadow-xl shadow-cyan-500/25 scale-[0.98]'
          : isDuplicate 
            ? 'border border-red-500/60 shadow-lg shadow-red-500/10 hover:-translate-y-1' 
            : 'border border-white/5 hover:border-cyan-500/40 hover:shadow-xl hover:shadow-cyan-500/10 hover:-translate-y-1'
      }`}
    >
      {/* Selection Checkbox Badge */}
      {(isSelecting || isSelected) && (
        <div 
          onClick={(e) => {
            e.stopPropagation();
            if (onToggleSelect) onToggleSelect(item.Id);
          }}
          className="absolute top-2 left-2 z-30 cursor-pointer p-0.5"
          title={isSelected ? '取消选中' : '选中'}
        >
          <div className={`w-5 h-5 rounded-full flex items-center justify-center transition-all ${
            isSelected 
              ? 'bg-cyan-400 text-slate-950 shadow-md shadow-cyan-400/50 scale-105' 
              : 'bg-black/60 border-2 border-white/60 hover:border-white hover:bg-black/80'
          }`}>
            {isSelected && <Check size={13} className="stroke-[3]" />}
          </div>
        </div>
      )}

      {/* 
        2X-Enlarged Floating Trickplay Preview Window (Poster Mode only)
        - Mobile: 320px-380px 16:9 (enlarged crisp view)
        - Desktop: 480px-540px 16:9 (2X-2.5X enlarged HD view)
        Auto boundary: floats below card if near top, above card otherwise!
      */}
      {!isBackdrop && tpStyle && (
        <div
          ref={previewRef}
          className={`absolute left-1/2 z-50 flex flex-col items-center pointer-events-none animate-in fade-in zoom-in-95 duration-100 ${
            isNearTop ? 'top-[calc(100%+8px)]' : 'bottom-[calc(100%+8px)]'
          }`}
          style={{ transform: `translateX(calc(-50% + ${previewShift}px))` }}
        >
          {/* Upward arrow if positioned below（反向补偿钳制偏移，保持指向海报中心） */}
          {isNearTop && (
            <div
              className="w-0 h-0 border-x-8 border-x-transparent border-b-8 border-b-cyan-400 mb-0.5"
              style={{ transform: `translateX(${-previewShift}px)` }}
            />
          )}

          {/* 2X-Enlarged HD Frame（自适应横屏 16:9 / 竖屏 9:16，避免被硬拉伸） */}
          <div 
            className={`max-w-[92vw] max-h-[72vh] rounded-xl sm:rounded-2xl overflow-hidden bg-black/95 border-2 border-cyan-400 shadow-2xl shadow-cyan-500/40 flex items-center justify-center relative ${
              tpInfo.isVertical 
                ? 'h-[320px] xs:h-[380px] sm:h-[460px]' 
                : 'w-[320px] xs:w-[380px] sm:w-[480px] lg:w-[540px] aspect-video'
            }`}
            style={tpInfo.isVertical ? { aspectRatio: `${tpInfo.aspectRatio}` } : undefined}
          >
            <div className="w-full h-full" style={tpStyle} />
            <div className="absolute bottom-2 sm:bottom-2.5 bg-black/85 backdrop-blur-md px-3 sm:px-3.5 py-0.5 sm:py-1 rounded-full text-xs font-mono font-bold text-cyan-300 border border-white/20 shadow-lg">
              {formatTime(trickplayTime)}
            </div>
          </div>

          {/* Downward arrow if positioned above（反向补偿钳制偏移） */}
          {!isNearTop && (
            <div
              className="w-0 h-0 border-x-8 border-x-transparent border-t-8 border-t-cyan-400 mt-0.5"
              style={{ transform: `translateX(${-previewShift}px)` }}
            />
          )}
        </div>
      )}

      {/* Poster / Backdrop Canvas */}
      <div
        className={`relative w-full bg-black rounded-t-xl overflow-hidden cursor-pointer flex items-center justify-center touch-pan-y ${
          isBackdrop ? 'aspect-video' : 'aspect-[2/3]'
        }`}
        onClick={handleCardClick}
        onAuxClick={handleCardAuxClick}
        onMouseDown={handleCardMouseDown}
        onPointerMove={handleCoverPointerMove}
        onContextMenu={handleCoverContextMenu}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onTouchStart={handleCoverTouchMove}
        onTouchMove={handleCoverTouchMove}
        onTouchEnd={handleCoverTouchEnd}
        onTouchCancel={handleCoverTouchEnd}
      >
        {/* Static Poster Artwork（垫底占位层：完全无封面图 tag 时显示 Trickplay 第 0 帧，
            其余情况显示胶卷图标等待 img 加载覆盖；有封面时不用雪碧图垫底以省流量） */}
        <div className="absolute inset-0 flex items-center justify-center text-gray-600 overflow-hidden bg-black">
          {coverTrickplayStyle ? (
            <div 
              className={`w-full h-full bg-center bg-no-repeat ${
                isBackdrop && tpInfo.isVertical ? 'object-contain h-full' : 'w-full'
              }`}
              style={coverTrickplayStyle}
            />
          ) : (
            <Film size={isBackdrop ? 40 : 32} />
          )}
        </div>
        {posterUrl && (
          <img
            src={posterUrl}
            alt={item.Name}
            loading="lazy"
            draggable={false}
            onContextMenu={(e) => e.preventDefault()}
            onError={(e) => { e.currentTarget.style.display = 'none'; setPosterFailed(true); }}
            className={`relative w-full h-full transition-opacity duration-200 select-none [-webkit-touch-callout:none] ${
              isBackdrop && tpInfo.isVertical ? 'object-contain bg-black/80' : 'object-cover'
            } ${
              isBackdrop && tpStyle ? 'opacity-0' : 'opacity-100'
            }`}
          />
        )}

        {/* BACKDROP MODE: Inline inside 16:9 Card。框内视频播放中同样渲染
            （=擦洗预览：滑动驱动 trickplayTime；data-native-overlap="solid" 让
            原生视频完全让位（实体覆盖，对齐网页版），松手 seek 后
            trickplayTime 清空、本层卸载、视频恢复） */}
        {isBackdrop && tpStyle && (
          <div
            data-native-overlap={inlineState ? 'solid' : undefined}
            className="absolute inset-0 bg-black flex items-center justify-center overflow-hidden pointer-events-none z-20"
          >
            <div
              className={`relative shadow-2xl bg-center bg-no-repeat ${
                tpInfo.isVertical ? 'h-full' : 'w-full aspect-video'
              }`}
              style={tpInfo.isVertical ? { ...tpStyle, aspectRatio: `${tpInfo.aspectRatio}` } : tpStyle}
            />

            {/* 时间徽章：底部中央（避让左下操作按钮组） */}
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
              <div className="px-2 py-0.5 rounded-full bg-black/85 backdrop-blur-md border border-cyan-400/50 text-[10px] font-mono font-bold text-cyan-300 shadow-lg">
                {formatTime(trickplayTime)}
              </div>
            </div>
          </div>
        )}

        {/* Bottom Timeline Progress Line on Hover */}
        {tpStyle && (
          <div className="absolute bottom-0 inset-x-0 h-1.5 bg-white/20 z-20 pointer-events-none">
            <div
              className="h-full bg-cyan-400 shadow-sm shadow-cyan-400 transition-all duration-75"
              style={{ width: `${hoverPercent * 100}%` }}
            />
          </div>
        )}

        {/* 框内视频（背板卡）：桌面浏览器=直连流直接播；安卓壳=镜像元素，
            原生槽位系统把 SurfaceView 变换到本矩形（零原生改动）。
            空闲时 display:none（rect=0，原生槽位循环自动跳过）。
            src 只在起播（inlineState）后才挂：display:none 不阻止浏览器
            预加载带 src 的 video，空闲挂 src 会让整网格同时拉视频流
            （连接池占满→海报/缩略图全排队），曾致剧照布局整页卡顿 */}
        {isBackdrop && (
          <video
            ref={inlineVideoRef}
            src={inlineState && !isNativePlayerAvailable() ? jellyfin.getStreamUrl(item.Id) : undefined}
            preload="none"
            autoPlay={inlineState === 'playing' && !isNativePlayerAvailable()}
            playsInline
            controls={false}
            onTimeUpdate={handleInlineTimeUpdate}
            onDurationChange={handleInlineTimeUpdate}
            onLoadedMetadata={handleInlineTimeUpdate}
            onEnded={stopInlineVideo}
            className={`absolute inset-0 w-full h-full object-contain bg-black z-10 ${inlineState ? '' : 'hidden'}`}
          />
        )}

        {/* 框内视频悬浮进度条（缩略图模式）：贴在缩略图底部、可拖动 seek。
            播放/暂停时显示；拖动期间本地预览、松手才 seek（对齐浮窗交互）。
            外层拦截全部冒泡，避免点进度条连带暂停视频 / 长按多选 / 触摸擦洗 */}
        {isBackdrop && inlineState && (
          <div
            className="absolute inset-x-0 bottom-0 z-30 select-none"
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
            onMouseMove={(e) => e.stopPropagation()}
          >
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-9 bg-gradient-to-t from-black/70 to-transparent" />
            <div className="relative px-2 pb-1">
              {/* 拖动/悬停时间气泡（厘秒位置显示目标时间） */}
              {(inlineDragPercent !== null || inlineHoverPercent !== null) && (
                <div
                  className="absolute -top-4 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/85 backdrop-blur-md border border-cyan-400/50 text-[10px] font-mono font-bold text-cyan-300 whitespace-nowrap pointer-events-none"
                  style={{ left: `${Math.min(92, Math.max(8, (inlineDragPercent ?? inlineHoverPercent) * 100))}%` }}
                >
                  {formatTime((inlineDragPercent ?? inlineHoverPercent) * (inlineDuration > 0 ? inlineDuration : durationSec))}
                </div>
              )}
              <div
                ref={inlineBarRef}
                className="relative w-full py-2 -my-2 cursor-pointer touch-none"
                title="拖动调整播放进度"
                onMouseDown={handleInlineBarMouseDown}
                onMouseMove={handleInlineBarMouseMove}
                onMouseLeave={handleInlineBarMouseLeave}
                onTouchStart={handleInlineBarTouchStart}
                onTouchMove={handleInlineBarTouchMove}
                onTouchEnd={handleInlineBarTouchEnd}
                onTouchCancel={handleInlineBarTouchEnd}
              >
                <div className={`w-full bg-white/25 rounded-full overflow-hidden transition-all ${(inlineDragPercent !== null || inlineHoverPercent !== null) ? 'h-1.5' : 'h-1'}`}>
                  <div
                    className="h-full bg-cyan-400 shadow-sm shadow-cyan-400/50 rounded-full"
                    style={{ width: `${inlineDragPercent !== null ? inlineDragPercent * 100 : inlineProgress}%` }}
                  />
                </div>
                {/* 悬停定位游标（不改变实际进度，只指示将跳转的位置） */}
                {inlineDragPercent === null && inlineHoverPercent !== null && (
                  <div
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-0.5 h-2.5 bg-white/80 rounded-full pointer-events-none"
                    style={{ left: `${inlineHoverPercent * 100}%` }}
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* 右下角三按钮：框内播放视频 / 框内 trickplay / 恢复。
            桌面 hover 显示、移动端常显；激活态恒显。容器拦截全部冒泡
            （防连带长按多选 / 触摸擦洗 / 起播正片 / 右键预览）。
            注意：安卓壳内框内视频播放时本行被原生画面盖住（视觉不可见，
            但触摸穿透原生 SurfaceView 落回 WebView，按钮仍可盲点：
            点卡片本体=暂停/恢复，行内①②③照常工作）——用户已确认接受
            覆盖，勿再尝试让位收缩视频（曾用 bottomInset 缩掉底部 44px
            被否决，视频必须保持原卡片尺寸） */}
        {!isSeries && (
          <div
            className={`absolute bottom-2 right-2 z-40 flex items-center gap-1 transition-opacity duration-200 opacity-100 md:opacity-0 md:group-hover:opacity-100 ${
              (inlineState || autoPlaying || trickplayTime !== null || miniState?.open) ? '!opacity-100' : ''
            }`}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
            onMouseMove={(e) => e.stopPropagation()}
          >
            {/* ① 框内视频：背板卡=框内播放；海报卡=迷你浮窗（手机=普通浮窗）；播放中=暂停/恢复 */}
            <button
              onClick={handlePlayButton}
              className={`p-1.5 rounded-lg backdrop-blur-md border transition ${
                (inlineState || miniState?.open)
                  ? 'bg-cyan-500/90 border-cyan-300 text-slate-950 shadow-lg'
                  : 'bg-black/70 border-white/10 text-gray-300 hover:text-cyan-300'
              }`}
              title={
                isBackdrop
                  ? (inlineState === 'playing' ? '暂停框内视频' : inlineState === 'paused' ? '继续框内视频' : '在框内播放视频')
                  : (miniState?.open ? (miniState.paused ? '继续播放' : '暂停') : '弹窗播放视频')
              }
            >
              {(inlineState === 'playing' || (miniState?.open && !miniState.paused)) ? <Pause size={14} /> : <Play size={14} />}
            </button>

            {/* ② 框内 trickplay（无清单/框内视频播放中禁用；播放中变暂停） */}
            <button
              onClick={(e) => { e.stopPropagation(); toggleCardTrickplay(); }}
              disabled={!tpInfo.hasTrickplay || !!inlineState}
              className={`p-1.5 rounded-lg backdrop-blur-md border transition ${
                autoPlaying ? 'bg-cyan-500/90 border-cyan-300 text-slate-950 shadow-lg' : 'bg-black/70 border-white/10 text-gray-300 hover:text-cyan-300'
              } ${(!tpInfo.hasTrickplay || inlineState) ? 'opacity-40 cursor-not-allowed' : ''}`}
              title={autoPlaying ? '暂停 trickplay' : '框内播放 trickplay'}
            >
              {autoPlaying ? <Pause size={14} /> : <Images size={14} />}
            </button>

            {/* ③ 恢复静态海报/缩略图（仅在播放/预览/迷你窗时出现） */}
            {(inlineState || autoPlaying || trickplayTime !== null || miniState?.open) && (
              <button
                onClick={(e) => { e.stopPropagation(); restoreCardStatic(); }}
                className="p-1.5 rounded-lg bg-black/70 border border-white/10 text-gray-300 hover:text-cyan-300 backdrop-blur-md transition"
                title="恢复海报 / 缩略图"
              >
                <RotateCcw size={14} />
              </button>
            )}
          </div>
        )}

        {/* Top-Right: Played Checkmark / Unplayed Episode Badge */}
        <div className="absolute top-2 right-2 flex items-center gap-1 z-20">
          {/* 移动端更多入口：顶部操作行在触摸端隐藏（其粘性 hover 露出所需的
              点按同时就是起播点按、还会撞滑动擦洗），只常显一个 ⋮ 直达
              Action Sheet。容器拦截冒泡防连带长按多选 / 点按预览 / 起播 */}
          <button
            className="md:hidden p-1.5 rounded-lg bg-black/70 border border-white/10 text-gray-300 active:bg-black/90 backdrop-blur-md transition"
            title="更多操作"
            onClick={(e) => {
              e.stopPropagation();
              if (onOpenActionSheet) {
                onOpenActionSheet(item);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              setMenuAnchor({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
          >
            <MoreVertical size={14} />
          </button>
          {isSeries ? (
            unplayedCount > 0 ? (
              <div 
                onClick={(e) => { e.stopPropagation(); onTogglePlayed(item); }}
                className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-mono font-black shadow-lg backdrop-blur-md cursor-pointer hover:scale-105 transition"
                title={`剩余 ${unplayedCount} 集未看`}
              >
                {unplayedCount} 未看
              </div>
            ) : (
              <div 
                onClick={(e) => { e.stopPropagation(); onTogglePlayed(item); }}
                className="w-5 h-5 rounded-full bg-emerald-500/90 text-white flex items-center justify-center shadow-md backdrop-blur-md cursor-pointer hover:scale-110 transition"
                title="全部已看"
              >
                <Check size={12} className="stroke-[3]" />
              </div>
            )
          ) : isPlayed ? (
            <div 
              onClick={(e) => { e.stopPropagation(); onTogglePlayed(item); }}
              className="w-5 h-5 rounded-full bg-emerald-500/90 text-white flex items-center justify-center shadow-md backdrop-blur-md cursor-pointer hover:scale-110 transition"
              title="已播放"
            >
              <Check size={12} className="stroke-[3]" />
            </div>
          ) : (
            <div 
              onClick={(e) => { e.stopPropagation(); onTogglePlayed(item); }}
              className="w-2.5 h-2.5 rounded-full bg-cyan-400 shadow-md shadow-cyan-400/50 cursor-pointer"
              title="未播放"
            >
            </div>
          )}
        </div>

        {/* Top-Left: Duplicate Badge / Stacked / Health Issue or Play Count */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5 z-20 pointer-events-none flex-wrap max-w-[85%]">
          {/* JAV 字幕/版本角标（L/U/C 组合，非番号条目不渲染）——放行首保证可见 */}
          <SubtitleBadgeChip item={item} />
          {isSeries && (
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/90 backdrop-blur-md text-[10px] font-mono font-black text-slate-950 shadow-md">
              <span>剧集</span>
            </div>
          )}

          {item.healthIssue && (
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-600/95 backdrop-blur-md border border-red-400 text-[10px] font-mono font-bold text-white shadow-lg animate-pulse" title={item.healthReason}>
              <ShieldAlert size={10} />
              <span>损坏</span>
            </div>
          )}

          {item.isStacked && (
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-600/90 backdrop-blur-md border border-cyan-400/50 text-[10px] font-mono font-bold text-white shadow-md">
              <Layers size={10} />
              <span>{item.stackedCount} 段</span>
            </div>
          )}

          {isDuplicate && (
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-600/90 backdrop-blur-md border border-red-400/50 text-[10px] font-mono font-bold text-white shadow-lg animate-pulse">
              <Layers size={10} />
              <span>重复</span>
            </div>
          )}

          {playCount > 0 && (
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-md border border-white/10 text-[10px] font-mono text-cyan-300">
              <Eye size={11} className="text-cyan-400" />
              <span>{playCount}</span>
            </div>
          )}
          <CacheBadge state={cacheState} />
        </div>

        {/* Hover Action Buttons（收藏/详情/刷新/更多）——放海报顶部：底部已被
            右下角三播放按钮 + 时间徽章 + 进度线占满，窄屏放不下两排按钮。
            桌面专属（hidden md:flex）：触摸端没有 hover，靠粘性 hover 露出
            的那一下点按就是起播点按，永远抢不到；移动端改走右上角常显 ⋮。
            顶部仅在悬停显示时与角标短暂重叠（z-30 > z-20），可接受。
            多选模式下左上角是勾选框，整排右移让开（left-10），否则悬停时这排
            盖在勾选框上，点下去成了切收藏而不是切选中 */}
        <div className={`hidden md:flex absolute top-2 z-30 items-center justify-between opacity-0 group-hover:opacity-100 transition-opacity duration-200 ${
          isSelecting ? 'left-10 right-2' : 'inset-x-2'
        }`}>
          <div className="flex items-center gap-1">
            <button
              onClick={(e) => { e.stopPropagation(); onToggleFavorite(item); }}
              className={`p-1.5 rounded-lg backdrop-blur-md border transition ${
                isFavorite
                  ? 'bg-amber-500/30 border-amber-500/50 text-amber-400'
                  : 'bg-black/70 border-white/10 text-gray-300 hover:text-amber-400'
              }`}
              title={isFavorite ? '取消收藏' : '加入最爱'}
            >
              <Star size={14} className={isFavorite ? 'fill-amber-400' : ''} />
            </button>

            {/* 查看详情 / 相似推荐 */}
            {onOpenDetail && (
              <button
                onClick={(e) => { e.stopPropagation(); onOpenDetail(item); }}
                className="p-1.5 rounded-lg bg-black/70 hover:bg-black/90 border border-white/10 text-gray-300 hover:text-cyan-300 backdrop-blur-md transition"
                title="查看详情 / 相似推荐"
              >
                <Info size={14} />
              </button>
            )}

            {/* 刷新元数据（一键直达） */}
            {onRefreshMetadata && (
              <button
                onClick={(e) => { e.stopPropagation(); onRefreshMetadata(item); }}
                className="p-1.5 rounded-lg bg-black/70 hover:bg-black/90 border border-white/10 text-gray-300 hover:text-cyan-300 backdrop-blur-md transition"
                title="刷新媒体信息"
              >
                <RefreshCw size={14} />
              </button>
            )}

            {/* 更多操作（原右下角，为三播放按钮腾位并入左侧组） */}
            <div className="relative">
              <button
                data-contextmenu-trigger
                onClick={(e) => {
                  e.stopPropagation();
                  if (menuAnchor) {
                    setMenuAnchor(null); // 再次点击触发按钮 = 关闭菜单
                    return;
                  }
                  if (isMobileViewport && onOpenActionSheet) {
                    onOpenActionSheet(item);
                  } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setMenuAnchor({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
                  }
                }}
                className="p-1.5 rounded-lg bg-black/70 hover:bg-black/90 border border-white/10 text-gray-300 hover:text-white backdrop-blur-md transition"
                title="更多操作"
              >
                <MoreVertical size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* 卡片操作菜单：Portal 渲染到 body，避免被海报容器 overflow-hidden 裁剪 */}
        <CardContextMenu
          item={item}
          anchorRect={menuAnchor}
          onClose={() => setMenuAnchor(null)}
          onPlayFloating={onPlay}
          onPlayTheater={onPlayModal}
          onPlayVr={onPlayVr}
          onOpenDetail={onOpenDetail}
          onOpenMetadataEditor={onOpenMetadataEditor}
          onOpenIdentify={onOpenIdentify}
          onRefreshMetadata={onRefreshMetadata}
          onDelete={onDelete}
          onUpdateItem={onUpdateItem}
        />
      </div>

      {/* Title & Metadata Footer */}
      <div className="p-2.5 flex flex-col gap-0.5 min-w-0">
        <div
          onClick={(e) => {
            // 多选态：标题区也在卡片里，点了同样是勾选（Shift = 连选），不播放
            if (isSelecting) {
              if (onToggleSelect) onToggleSelect(item.Id, { range: e.shiftKey });
              return;
            }
            isSeries ? ((onOpenSeries || onOpenDetail)?.(item)) : onPlay(item);
          }}
          className="text-xs font-semibold text-white truncate group-hover:text-cyan-300 transition cursor-pointer" 
          title={item.Name}
        >
          {item.Name}
        </div>
        <div className="text-[11px] text-gray-400 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span>{item.ProductionYear || '未知年份'}</span>
            {(isSeries ? seriesInfoText : durationText) && (
              <span className="hidden sm:inline">• {isSeries ? seriesInfoText : durationText}</span>
            )}
          </div>
          {item.OfficialRating && (
            <span className="px-1 py-0.5 bg-white/10 rounded text-[9px] font-mono text-gray-300">
              {item.OfficialRating}
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

/**
 * Detailed List Row View
 */
const MediaListRow = memo(function MediaListRow({
  item,
  isDuplicate,
  cacheState = null,
  isSelected = false,
  isSelecting = false,
  isMobileViewport = false,
  onToggleSelect,
  onPlay,
  onPlayModal,
  onPlayVr,
  onToggleFavorite,
  onTogglePlayed: _onTogglePlayed,
  onOpenDetail,
  onOpenSeries,
  onOpenMetadataEditor,
  onOpenIdentify,
  onRefreshMetadata,
  onDelete,
  onUpdateItem,
  onOpenActionSheet
}) {
  const [menuAnchor, setMenuAnchor] = useState(null);
  const posterUrl = jellyfin.getBestImageUrl(item, { maxWidth: 150 });
  const isFavorite = !!item.UserData?.IsFavorite;
  const playCount = item.UserData?.PlayCount || 0;
  const isSeries = item.Type === 'Series';
  const unplayedCount = item.UserData?.UnplayedItemCount || 0;

  const seriesInfoText = useMemo(() => {
    if (!isSeries) return '';
    const seasons = item.ChildCount;
    if (seasons) return `${seasons} 季`;
    return '电视剧';
  }, [isSeries, item.ChildCount]);

  const durationText = useMemo(() => {
    if (isSeries) return seriesInfoText;
    if (!item.RunTimeTicks) return '-';
    const totalMinutes = Math.floor(item.RunTimeTicks / (10000000 * 60));
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours > 0) return `${hours}小时${mins}分`;
    return `${mins}分钟`;
  }, [isSeries, seriesInfoText, item.RunTimeTicks]);

  const isLongPressActiveRef = useRef(false);
  const cancelSelectPressRef = useRef(null);
  const startPosRef = useRef({ x: 0, y: 0 });

  const handlePointerDown = useCallback((e) => {
    if (e.button !== undefined && e.button !== 0) return;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    isLongPressActiveRef.current = false;
    cancelSelectPressRef.current?.();
    cancelSelectPressRef.current = armLongPress(e.currentTarget, () => {
      isLongPressActiveRef.current = true;
      if (onToggleSelect) onToggleSelect(item.Id);
      // 震动延迟到批量操作栏实际绘制的帧（双 rAF），与视觉反馈同步
      requestAnimationFrame(() => requestAnimationFrame(() => {
        try {
          if (navigator.vibrate) navigator.vibrate(40);
        } catch {
          // ignore
        }
      }));
    }, 800, { leaveOnExit: e.pointerType !== 'touch' });  // 800ms：450ms 会撞上擦洗 trickplay 前手指在触点的犹豫期（300~700ms）造成误多选
  }, [item.Id, onToggleSelect]);

  const handlePointerMove = useCallback((e) => {
    if (!cancelSelectPressRef.current) return;
    const dx = Math.abs(e.clientX - startPosRef.current.x);
    const dy = Math.abs(e.clientY - startPosRef.current.y);
    if (dx > 10 || dy > 10) {
      cancelSelectPressRef.current();
      cancelSelectPressRef.current = null;
    }
  }, []);

  const handlePointerUp = useCallback(() => {
    cancelSelectPressRef.current?.();
    cancelSelectPressRef.current = null;
  }, []);

  // 卸载时作废在途的长按计时
  useEffect(() => () => { cancelSelectPressRef.current?.(); }, []);

  const handleRowClick = useCallback((e) => {
    if (isLongPressActiveRef.current) {
      isLongPressActiveRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isSelecting) {
      e.preventDefault();
      e.stopPropagation();
      // Shift 点按 = 从锚点连选到这一张（见 LibraryView handleToggleSelect）
      if (onToggleSelect) onToggleSelect(item.Id, { range: e.shiftKey });
      return;
    }
    if (isSeries) {
      (onOpenSeries || onOpenDetail)?.(item);
      return;
    }
    onPlay(item);
  }, [isSelecting, isSeries, item, onOpenDetail, onOpenSeries, onPlay, onToggleSelect]);

  // 中键点击：从头开始播放（同海报卡片）
  const handleRowAuxClick = useCallback((e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (isLongPressActiveRef.current || isSelecting) return;
    if (e.target.closest('button')) return;
    onPlay(item, 0);
  }, [isSelecting, item, onPlay]);

  const handleRowMouseDown = useCallback((e) => {
    if (e.button === 1) e.preventDefault(); // 阻止中键自动滚动
  }, []);

  return (
    <div
      onClick={handleRowClick}
      onAuxClick={handleRowAuxClick}
      onMouseDown={handleRowMouseDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      data-item-id={item.Id}
      className={`group flex items-center justify-between p-2.5 px-3 sm:px-4 rounded-xl transition cursor-pointer text-xs select-none ${
        isSelected
          ? 'bg-cyan-950/40 border-2 border-cyan-400 shadow-md shadow-cyan-500/20'
          : isDuplicate 
            ? 'bg-slate-900/40 hover:bg-slate-800/80 border border-red-500/50' 
            : 'bg-slate-900/40 hover:bg-slate-800/80 border border-white/5 hover:border-cyan-500/40'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1 pr-2">
        {/* Selection Checkbox */}
        {(isSelecting || isSelected) && (
          <div 
            onClick={(e) => {
              e.stopPropagation();
              if (onToggleSelect) onToggleSelect(item.Id);
            }}
            className="flex-shrink-0 cursor-pointer"
            title={isSelected ? '取消选中' : '选中'}
          >
            <div className={`w-5 h-5 rounded-full flex items-center justify-center transition-all ${
              isSelected 
                ? 'bg-cyan-400 text-slate-950 shadow-md shadow-cyan-400/50 scale-105' 
                : 'bg-black/60 border-2 border-white/60 hover:border-white'
            }`}>
              {isSelected && <Check size={13} className="stroke-[3]" />}
            </div>
          </div>
        )}

        <div className="relative w-8 h-12 sm:w-9 sm:h-[52px] rounded-lg overflow-hidden bg-black/60 border border-white/10 flex-shrink-0">
          <div className="absolute inset-0 flex items-center justify-center text-gray-600"><Film size={14} /></div>
          {posterUrl && (
            <img
              src={posterUrl}
              alt={item.Name}
              onError={(e) => { e.currentTarget.style.display = 'none'; }}
              className="relative w-full h-full object-cover"
            />
          )}
        </div>

          <div className="flex flex-col min-w-0">
            <div className="font-semibold text-white truncate text-xs sm:text-sm group-hover:text-cyan-300 transition flex items-center gap-1.5" title={item.Name}>
              <SubtitleBadgeChip item={item} />
              <span>{item.Name}</span>
              {isSeries && (
                <span className="px-1.5 py-0.2 rounded bg-amber-500/90 text-slate-950 text-[9px] font-mono font-black flex-shrink-0">
                  剧集
                </span>
              )}
              {isSeries && unplayedCount > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-amber-500 text-slate-950 text-[9px] font-mono font-bold flex-shrink-0">
                  {unplayedCount} 未看
                </span>
              )}
              {item.isStacked && (
                <span className="px-1.5 py-0.2 rounded bg-cyan-600/90 text-[9px] font-mono text-white flex-shrink-0">
                  {item.stackedCount} 段
                </span>
              )}
              {item.healthIssue && (
                <span className="px-1.5 py-0.2 rounded bg-red-600 text-[9px] font-mono text-white flex-shrink-0" title={item.healthReason}>
                  损坏
                </span>
              )}
              <CacheBadge state={cacheState} compact />
            </div>
            <div className="text-[11px] text-gray-400 flex items-center gap-2 mt-0.5">
              <span>{item.ProductionYear || '未知年份'}</span>
              <span>•</span>
              <span>{durationText}</span>
              {item.OfficialRating && <span className="px-1 bg-white/10 rounded text-[9px]">{item.OfficialRating}</span>}
            </div>
          </div>
      </div>

      <div className="hidden md:flex items-center gap-6 text-gray-400">
        <div className="flex items-center gap-1 font-mono text-cyan-300">
          <Eye size={12} />
          <span>{playCount} 次</span>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
        <button
          onClick={() => onToggleFavorite(item)}
          className={`p-1.5 rounded-lg border transition ${
            isFavorite ? 'bg-amber-500/20 border-amber-500/40 text-amber-400' : 'bg-black/40 border-white/5 text-gray-400 hover:text-amber-400'
          }`}
          title={isFavorite ? '取消最爱' : '加入最爱'}
        >
          <Star size={14} className={isFavorite ? 'fill-amber-400' : ''} />
        </button>

        <button
          data-contextmenu-trigger
          onClick={(e) => {
            e.stopPropagation();
            if (menuAnchor) {
              setMenuAnchor(null); // 再次点击触发按钮 = 关闭菜单
              return;
            }
            if (isMobileViewport && onOpenActionSheet) {
              onOpenActionSheet(item);
            } else {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenuAnchor({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
            }
          }}
          className="p-1.5 rounded-lg bg-black/40 hover:bg-white/10 border border-white/5 text-gray-400 hover:text-white transition"
        >
          <MoreVertical size={14} />
        </button>

        <button
          onClick={() => onPlay(item)}
          className="p-1.5 px-2.5 sm:px-3 rounded-lg bg-jf-accent hover:bg-cyan-400 text-white font-medium flex items-center gap-1 transition"
        >
          <Play size={12} className="fill-white" />
          <span className="hidden sm:inline">播放</span>
        </button>
      </div>

      {/* 行操作菜单（与卡片菜单一致，Portal 渲染） */}
      <CardContextMenu
        item={item}
        anchorRect={menuAnchor}
        onClose={() => setMenuAnchor(null)}
        onPlayFloating={onPlay}
        onPlayTheater={onPlayModal}
        onPlayVr={onPlayVr}
        onOpenDetail={onOpenDetail}
        onOpenMetadataEditor={onOpenMetadataEditor}
        onOpenIdentify={onOpenIdentify}
        onRefreshMetadata={onRefreshMetadata}
        onDelete={onDelete}
        onUpdateItem={onUpdateItem}
      />
    </div>
  );
});

export default function LibraryView({
  items = [],
  totalRecordCount: _totalRecordCount = 0,
  userViews = [],
  selectedViewId,
  onSelectView,
  searchKeyword,
  onSearchChange,
  actorFilter = null,
  onActorFilter,
  onClearActorFilter,
  statusFilter,
  onStatusFilterChange,
  sortMethod,
  onSortMethodChange,
  selectedGenre,
  onSelectGenre,
  selectedYear,
  onSelectYear,
  selectedLetter,
  onSelectLetter,
  autoRefillFloatingWindows = false,
  onToggleAutoRefill,
  onOpenRandom2Windows,
  onOpenRandom3Windows,
  onOpenSettings,
  onPlayRandomItem,
  onPlaySingleItem,
  onOpenFloatingWindow,
  onPlayModal,
  onPlayVr,
  onUpdateItem,
  onDeleteItem,
  onOpenMetadataEditor,
  onOpenIdentify,
  onOpenDetail,
  onRefreshLibrary,
  onLogout,
  onFilteredItemsChange,
  isRefreshing,
  hasFloatingWindows = false,
  onOpenMiniWindow,
  onCloseMiniWindow,
  onToggleMiniPause,
  miniWindows = []
}) {
  // 子标签页全局记忆（切换媒体库时保持不变），默认影片视图
  const [activeSubTab, setActiveSubTab] = useState(() => {
    try {
      return localStorage.getItem('jf_library_active_subtab') || 'items';
    } catch {
      return 'items';
    }
  });

  const handleSubTabChange = useCallback((tabId) => {
    setActiveSubTab(tabId);
    try {
      localStorage.setItem('jf_library_active_subtab', tabId);
    } catch {
      // ignore storage errors
    }
  }, []);

  // 视图布局（海报 2:3 / 剧照 16:9 / 列表）按媒体库持久化记忆；
  // 无记录时：自制视频/照片/无刮削库（如 KBJ）智能默认剧照 (backdrop 16:9)，电影/电视剧默认海报 (poster)
  const getInitialViewLayout = useCallback((viewId) => {
    try {
      if (viewId) {
        const saved = localStorage.getItem(`jf_library_view_layout_${viewId}`);
        if (saved && ['poster', 'backdrop', 'list'].includes(saved)) {
          return saved;
        }
      }
      const currentView = (userViews || []).find(v => v.Id === viewId);
      if (currentView) {
        const cType = currentView.CollectionType;
        if (cType === 'homevideos' || cType === 'photos' || !cType || cType === 'None') {
          return 'backdrop';
        }
      }
    } catch {
      // ignore
    }
    return 'poster';
  }, [userViews]);

  const [viewLayout, setViewLayoutState] = useState(() => getInitialViewLayout(selectedViewId));

  useEffect(() => {
    setViewLayoutState(getInitialViewLayout(selectedViewId));
  }, [selectedViewId, getInitialViewLayout]);

  const setViewLayout = useCallback((newLayout) => {
    setViewLayoutState(newLayout);
    try {
      if (selectedViewId) {
        localStorage.setItem(`jf_library_view_layout_${selectedViewId}`, newLayout);
      }
    } catch {
      // ignore
    }
  }, [selectedViewId]);
  const [favoriteFilter, setFavoriteFilter] = useState('all');
  const [playCountFilter, setPlayCountFilter] = useState('all');
  // 角标标签筛选（三态）：{ [key]: 'yes' | 'no' }，没写的 key = 不限；多个条件取交集（有 L + 有 C = 只看 LC）
  const [badgeFilter, setBadgeFilter] = useState({});
  const cycleBadgeFilter = useCallback((key) => {
    setBadgeFilter(prev => {
      const mode = nextBadgeMode(prev[key]);
      const next = { ...prev };
      if (mode) next[key] = mode;
      else delete next[key];
      return next;
    });
  }, []);
  const badgeFilterCount = Object.keys(badgeFilter).length;
  const [showDuplicatesOnly, setShowDuplicatesOnly] = useState(false);
  // 按本地缓存状态筛选（桌面壳的两套缓存；非壳环境没有，筛选入口不出现）：选中的状态，多选取并集
  const [cacheFilter, setCacheFilter] = useState([]);
  const toggleCacheFilter = useCallback((id) => {
    setCacheFilter(prev => (prev.includes(id) ? prev.filter(s => s !== id) : [...prev, id]));
  }, []);
  const localCache = useLocalCache();
  // 非壳环境一律 null：卡片不画标记
  const cacheStateFor = useCallback(
    (id) => (HAS_CACHE_BRIDGE ? cacheStateOf(localCache, id) : null),
    [localCache]
  );
  const [showMobileFilterMenu, setShowMobileFilterMenu] = useState(false);
  const mobileFilterBtnRef = useRef(null);
  const [mobileFilterMenuTop, setMobileFilterMenuTop] = useState(64);
  const toggleMobileFilterMenu = useCallback(() => {
    const el = mobileFilterBtnRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setMobileFilterMenuTop(Math.min(r.bottom + 6, window.innerHeight - 200));
    }
    setShowMobileFilterMenu(prev => !prev);
  }, []);
  const [showMobileSubTabMenu, setShowMobileSubTabMenu] = useState(false);
  const [showMobileLayoutMenu, setShowMobileLayoutMenu] = useState(false);
  const [enableStacking, setEnableStacking] = useState(() => {
    try {
      return localStorage.getItem('jf_enable_media_stacking') !== 'false';
    } catch {
      return true;
    }
  });
  const [selectedItemIds, setSelectedItemIds] = useState(() => new Set());
  const [actionSheetItem, setActionSheetItem] = useState(null);
  const [deleteTargetItem, setDeleteTargetItem] = useState(null);

  // 响应式视口（替代渲染期直读 window.innerWidth）
  const { width: vpWidth } = useViewport();
  const isMobileViewport = vpWidth < 768;
  // 手机判定（含横屏手机）：窄屏或触屏+中等宽度
  const isPhoneLike = typeof navigator !== 'undefined' &&
    (isMobileViewport || (navigator.maxTouchPoints > 1 && vpWidth < 1200));

  // Default Playback Settings State & Quick Popover
  const [showPlaybackDefaultsMenu, setShowPlaybackDefaultsMenu] = useState(false);
  const [playbackDefaults, setPlaybackDefaultsState] = useState(() => getPlaybackDefaults());
  const [seekSpeed, setSeekSpeedState] = useState(() => getStoredSeekSpeed());
  const [gestureCfg, setGestureCfgState] = useState(() => getGestureSettings());
  // 菜单经 Portal 渲染到 body（顶栏 backdrop-blur 的层叠上下文会困住内部 z-index，
  // 被播放浮窗盖住）；坐标按触发按钮定位，z 10000 高于浮窗最高层 9999
  const playbackDefaultsBtnRef = useRef(null);
  const [playbackMenuPos, setPlaybackMenuPos] = useState({ top: 64, right: 8 });
  const togglePlaybackDefaultsMenu = useCallback(() => {
    const el = playbackDefaultsBtnRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPlaybackMenuPos({
        top: Math.min(r.bottom + 8, window.innerHeight - 16),
        right: Math.max(8, window.innerWidth - r.right)
      });
    }
    setShowPlaybackDefaultsMenu(prev => !prev);
  }, []);

  useEffect(() => {
    const handleDefaultsChange = (e) => {
      if (e.detail) setPlaybackDefaultsState(e.detail);
    };
    const handleSeekChange = (e) => {
      if (e.detail) setSeekSpeedState(e.detail);
    };
    window.addEventListener('faraday:playback_defaults_changed', handleDefaultsChange);
    window.addEventListener('faraday:seek_speed_changed', handleSeekChange);
    return () => {
      window.removeEventListener('faraday:playback_defaults_changed', handleDefaultsChange);
      window.removeEventListener('faraday:seek_speed_changed', handleSeekChange);
    };
  }, []);

  // Dynamic Poster Columns Slider State (Persisted separately for Poster vs Backdrop)
  const [gridColumnsPoster, setGridColumnsPoster] = useState(() => {
    const saved = localStorage.getItem('jf_library_grid_cols_poster') || localStorage.getItem('jf_library_grid_cols');
    if (saved) {
      const num = parseInt(saved, 10);
      if (!isNaN(num) && num >= 1 && num <= 12) return num;
    }
    return vpWidth < 640 ? 3 : 6;
  });

  const [gridColumnsBackdrop, setGridColumnsBackdrop] = useState(() => {
    const saved = localStorage.getItem('jf_library_grid_cols_backdrop');
    if (saved) {
      const num = parseInt(saved, 10);
      if (!isNaN(num) && num >= 1 && num <= 12) return num;
    }
    return vpWidth < 640 ? 2 : 4;
  });

  const gridColumns = useMemo(() => {
    const isMobile = vpWidth < 640;
    if (viewLayout === 'backdrop') {
      return isMobile ? Math.min(gridColumnsBackdrop, 2) : gridColumnsBackdrop;
    }
    return isMobile ? Math.min(gridColumnsPoster, 4) : gridColumnsPoster;
  }, [vpWidth, viewLayout, gridColumnsBackdrop, gridColumnsPoster]);

  const handleGridColumnsChange = (val) => {
    const num = parseInt(val, 10);
    if (viewLayout === 'backdrop') {
      setGridColumnsBackdrop(num);
      localStorage.setItem('jf_library_grid_cols_backdrop', String(num));
    } else {
      setGridColumnsPoster(num);
      localStorage.setItem('jf_library_grid_cols_poster', String(num));
    }
  };

  const [secondaryGridColumns, setSecondaryGridColumnsState] = useState(() => getSecondaryGridColumns(activeSubTab));

  useEffect(() => {
    setSecondaryGridColumnsState(getSecondaryGridColumns(activeSubTab));
  }, [activeSubTab]);

  const handleSecondaryGridColumnsChange = (val) => {
    const num = parseInt(val, 10);
    if (isNaN(num) || num < 1 || num > 12) return;
    setSecondaryGridColumnsState(num);
    try {
      localStorage.setItem(`jf_library_grid_cols_${activeSubTab}`, String(num));
    } catch {
      // ignore storage errors
    }
  };

  // 当前子视图实际生效的每行列数与滑块可见性
  const isMediaGridTab = activeSubTab === 'items' || activeSubTab === 'duplicates';
  const effectiveGridColumns = isMediaGridTab ? gridColumns : secondaryGridColumns;
  const showColumnsSlider = isMediaGridTab ? viewLayout !== 'list' : true;

  // 手机端筛选下拉按钮是否处于激活状态（任一筛选生效即高亮）
  const hasActiveMobileFilters =
    (statusFilter || 'all') !== 'all' ||
    favoriteFilter !== 'all' ||
    playCountFilter !== 'all' ||
    badgeFilterCount > 0 ||
    showDuplicatesOnly ||
    cacheFilter.length > 0;
  
  // Secondary metadata state
  const [genresList, setGenresList] = useState([]);
  const [collectionsList, setCollectionsList] = useState([]);
  const [yearsList, setYearsList] = useState([]);
  const [resumeList, setResumeList] = useState([]);
  const [nextUpList, setNextUpList] = useState([]);
  const [followedList, setFollowedList] = useState([]);
  const [historyList, setHistoryList] = useState([]);

  // 原始目录树结构（文件夹浏览）状态
  const [folderItems, setFolderItems] = useState([]);
  const [folderPathStack, setFolderPathStack] = useState([]); // [{ id, name }]

  // 电视剧「进入子页面」：点剧卡片切入 SeriesPage（季筛选 + 集网格），不再弹详情浮层
  const [seriesPageItem, setSeriesPageItem] = useState(null);
  const handleOpenSeries = useCallback((it) => setSeriesPageItem(it), []);
  const seriesPageActive = !!seriesPageItem;
  useEffect(() => {
    // 浏览器/手势返回逐层关闭（复用全局返回哨兵，与多选层同一套协调）
    const prev = window.__faradayLayerActive;
    window.__faradayLayerActive = seriesPageActive;
    if (seriesPageActive && !prev && sentinelDepth() === 0) {
      pushSentinel(() => setSeriesPageItem(null));
    } else if (!seriesPageActive && prev) {
      consumeSentinel();
    }
  }, [seriesPageActive]);
  const [isFolderLoading, setIsFolderLoading] = useState(false);

  // 文件夹视图的随机候选池：当前文件夹（含全部子文件夹）内的视频。
  // 文件夹视图在随机出片语境下视作筛选器 —— displayItems 恒为库级列表，
  // 若不上报文件夹范围，随机 3 窗/跳过换片会从整个媒体库出片。
  const [folderPoolItems, setFolderPoolItems] = useState([]);
  const folderPoolReqIdRef = useRef(0);

  // Duplicate detection across current items
  const { duplicateItemIds, duplicateCount, duplicateGroups } = useMemo(() => {
    return detectDuplicateMedia(items);
  }, [items]);

  // 文件夹视图同样响应顶部排序选择（子文件夹与视频文件分区各自按当前排序展示）
  const sortedFolderItems = useMemo(() => sortMediaItems(folderItems, sortMethod), [folderItems, sortMethod]);

  // 当切换库视图时，重置文件夹面包屑栈
  useEffect(() => {
    if (selectedViewId && selectedViewId !== 'all') {
      const view = userViews.find(v => v.Id === selectedViewId);
      setFolderPathStack([{ id: selectedViewId, name: view?.Name || '根目录' }]);
    } else {
      setFolderPathStack([]);
    }
  }, [selectedViewId, userViews]);

  // 文件夹当前所在的父节点 ID
  const currentFolderNode = folderPathStack[folderPathStack.length - 1];
  const currentFolderId = currentFolderNode?.id || (selectedViewId !== 'all' ? selectedViewId : '');

  // 加载当前文件夹的直接子项（文件夹 + 视频）
  useEffect(() => {
    if (activeSubTab !== 'folder' || !jellyfin.auth.isConfigured) return;

    if (!currentFolderId) {
      // 在"全部"视图且尚未进入任何库：直接展示各顶级库作为文件夹
      setFolderItems(userViews.map(v => ({
        Id: v.Id,
        Name: v.Name,
        IsFolder: true,
        Type: 'Folder',
        ImageTags: v.ImageTags,
        ChildCount: v.ChildCount
      })));
      return;
    }

    setIsFolderLoading(true);
    let cancelled = false;
    jellyfin.getFolderChildren(currentFolderId).then(items => {
      if (!cancelled) {
        setFolderItems(items || []);
        setIsFolderLoading(false);
      }
    }).catch(() => {
      if (!cancelled) setIsFolderLoading(false);
    });

    return () => { cancelled = true; };
  }, [activeSubTab, currentFolderId, userViews]);

  // 递归拉取当前文件夹（含子文件夹）内全部视频作为随机池；快速进出文件夹时按请求序号丢弃旧响应
  useEffect(() => {
    if (activeSubTab !== 'folder' || !currentFolderId || !jellyfin.auth.isConfigured) {
      setFolderPoolItems([]);
      return;
    }
    const reqId = ++folderPoolReqIdRef.current;
    let cancelled = false;
    jellyfin.queryMediaPage({ parentId: currentFolderId, sortMethod: 'date_desc' }).then(data => {
      if (!cancelled && reqId === folderPoolReqIdRef.current) {
        setFolderPoolItems(data.Items || []);
      }
    }).catch(() => { /* 拉取失败时保持空池，随机出片回退到库级列表 */ });

    return () => { cancelled = true; };
  }, [activeSubTab, currentFolderId]);

  // 演职员：固定按“当前库视图”全量聚合，忽略文件夹/搜索/收藏/状态筛选。
  // 只信任服务端全量 People 聚合：不再用当前已过滤的 items 或 /Persons 兜底，
  // 避免出现“当前文件夹 1 部冒充全库 1 部”和没有影片的孤儿 Person。
  const ACTOR_CACHE_VERSION = 2;
  const ACTOR_CACHE_TTL = 15 * 60 * 1000; // 15 分钟
  const [aggregatedActors, setAggregatedActors] = useState([]);
  const actorsCacheRef = useRef({});
  const actorsLibraryRef = useRef(null);
  const [actorsLoading, setActorsLoading] = useState(false);
  const [actorsError, setActorsError] = useState(false);
  const [actorRefreshKey, setActorRefreshKey] = useState(0);
  // 演员页：按出演部数筛选 + 多选演员合集
  const [actorMinCount, setActorMinCount] = useState('');
  const [actorMaxCount, setActorMaxCount] = useState('');
  const [selectedActors, setSelectedActors] = useState([]);

  const visibleActors = useMemo(() => {
    const min = Number.parseInt(actorMinCount, 10);
    const max = Number.parseInt(actorMaxCount, 10);
    return aggregatedActors.filter(p => {
      const c = p.count || 0;
      if (Number.isFinite(min) && c < min) return false;
      if (Number.isFinite(max) && c > max) return false;
      return true;
    });
  }, [aggregatedActors, actorMinCount, actorMaxCount]);

  // 隐形框选：拖过即加入合集，不画选择框（框选过程中的选中描边本身就是反馈）
  const actorGridRef = useRef(null);
  const visibleActorsRef = useRef([]);
  const suppressActorClickRef = useRef(false);
  useEffect(() => { visibleActorsRef.current = visibleActors; }, [visibleActors]);

  const setCountPreset = useCallback((min, max) => {
    setActorMinCount(min == null ? '' : String(min));
    setActorMaxCount(max == null ? '' : String(max));
  }, []);

  const countPresetClass = (min, max) =>
    `px-2 py-0.5 rounded-lg border transition ${
      actorMinCount === (min == null ? '' : String(min)) && actorMaxCount === (max == null ? '' : String(max))
        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
        : 'border-white/10 bg-black/40 text-gray-400 hover:text-cyan-300 hover:border-cyan-500/30'
    }`;

  const toggleActorSelection = useCallback((person) => {
    if (!person?.Id) return;
    setSelectedActors(prev => prev.some(a => a.Id === person.Id)
      ? prev.filter(a => a.Id !== person.Id)
      : [...prev, { Id: person.Id, Name: person.Name, ImageTags: person.ImageTags }]);
  }, []);

  const allVisibleSelected = visibleActors.length > 0 && visibleActors.every(p => selectedActors.some(a => a.Id === p.Id));
  const toggleSelectAllVisible = useCallback(() => {
    setSelectedActors(prev => {
      if (visibleActors.length > 0 && visibleActors.every(p => prev.some(a => a.Id === p.Id))) {
        const ids = new Set(visibleActors.map(p => p.Id));
        return prev.filter(a => !ids.has(a.Id));
      }
      const map = new Map(prev.map(a => [a.Id, a]));
      visibleActors.forEach(p => {
        if (!map.has(p.Id)) map.set(p.Id, { Id: p.Id, Name: p.Name, ImageTags: p.ImageTags });
      });
      return Array.from(map.values());
    });
  }, [visibleActors]);

  const applyActorCollection = useCallback(() => {
    if (!selectedActors.length) return;
    if (onActorFilter) onActorFilter(selectedActors);
    else onSearchChange(selectedActors.map(a => a.Name).join(' '));
    handleSubTabChange('items');
  }, [selectedActors, onActorFilter, onSearchChange, handleSubTabChange]);

  // 换库后已选演员作废，避免把别的库的 PersonId 带进合集
  useEffect(() => { setSelectedActors([]); }, [selectedViewId]);

  // 框选：鼠标按住拖动 / 触屏长按后拖动，矩形扫过的演员依次加入合集；不画选框
  useEffect(() => {
    if (activeSubTab !== 'persons') return;
    const el = actorGridRef.current;
    if (!el) return;
    let down = false, marquee = false, sx = 0, sy = 0, longPressTimer = null, lastKey = '', movedOnce = false;
    const clearLongPress = () => {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    };
    const onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest?.('button, input, a')) return;
      down = true; marquee = false; lastKey = ''; movedOnce = false;
      sx = e.clientX; sy = e.clientY;
      if (e.pointerType !== 'mouse') {
        // 触屏短按/滑动保持原有点击与滚动；长按 350ms 才进入框选
        longPressTimer = setTimeout(() => { if (down) marquee = true; }, 350);
      }
    };
    const onMove = (e) => {
      if (!down) return;
      const dist = Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy);
      if (!marquee) {
        if (e.pointerType !== 'mouse') { clearLongPress(); down = false; return; }
        if (dist < 12) return;
        marquee = true;
      }
      if (e.cancelable) e.preventDefault();
      movedOnce = true;
      const l = Math.min(sx, e.clientX), r = Math.max(sx, e.clientX);
      const t = Math.min(sy, e.clientY), b = Math.max(sy, e.clientY);
      const hitIds = [];
      el.querySelectorAll('[data-actor-id]').forEach(card => {
        const rect = card.getBoundingClientRect();
        if (rect.right >= l && rect.left <= r && rect.bottom >= t && rect.top <= b) {
          hitIds.push(card.getAttribute('data-actor-id'));
        }
      });
      hitIds.sort();
      const key = hitIds.join(',');
      if (key === lastKey) return;
      lastKey = key;
      const hitSet = new Set(hitIds);
      setSelectedActors(prev => {
        const map = new Map(prev.map(a => [a.Id, a]));
        let changed = false;
        hitSet.forEach(id => {
          if (!map.has(id)) {
            const p = visibleActorsRef.current.find(x => x.Id === id);
            if (p) { map.set(id, { Id: p.Id, Name: p.Name, ImageTags: p.ImageTags }); changed = true; }
          }
        });
        return changed ? Array.from(map.values()) : prev;
      });
    };
    const onUp = () => {
      clearLongPress();
      if (marquee && movedOnce) {
        suppressActorClickRef.current = true;
        setTimeout(() => { suppressActorClickRef.current = false; }, 80);
      }
      down = false; marquee = false;
    };
    const onDragStart = (e) => { if (marquee) e.preventDefault(); };
    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    el.addEventListener('dragstart', onDragStart);
    return () => {
      clearLongPress();
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      el.removeEventListener('dragstart', onDragStart);
    };
  }, [activeSubTab]);

  const actorCacheKey = useCallback(
    (libraryId) => `jf_persons_agg_v2_${jellyfin.auth.serverUrl}_${libraryId}`,
    []
  );

  const clearActorCaches = useCallback(() => {
    actorsCacheRef.current = {};
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith('jf_persons_agg_v2_') || k.startsWith('jf_persons_agg_'))) {
          sessionStorage.removeItem(k);
        }
      }
    } catch { /* sessionStorage 不可用时忽略 */ }
  }, []);

  const handleRefreshActors = useCallback(() => {
    if (selectedViewId) {
      delete actorsCacheRef.current[selectedViewId];
      try { sessionStorage.removeItem(actorCacheKey(selectedViewId)); } catch { /* 忽略 */ }
    }
    setActorRefreshKey(v => v + 1);
  }, [selectedViewId, actorCacheKey]);

  // 搜索栏演员联想：输入时查 Persons，回车/点击生成固定演员块（PersonId）
  const searchInputRef = useRef(null);
  const [actorSuggestions, setActorSuggestions] = useState([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIndex, setSuggestIndex] = useState(-1);
  const [suggestRect, setSuggestRect] = useState(null);

  useEffect(() => {
    const term = (searchKeyword || '').trim();
    if (actorFilter || !term) {
      setActorSuggestions([]);
      setSuggestOpen(false);
      setSuggestIndex(-1);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      jellyfin.searchPersons(term, selectedViewId, 8).then(list => {
        if (cancelled) return;
        const lower = term.toLowerCase();
        const filtered = (list || [])
          .filter(p => p?.Id && p?.Name && p.Name.toLowerCase().includes(lower))
          .slice(0, 8);
        const exactIdx = filtered.findIndex(p => p.Name.toLowerCase() === lower);
        setActorSuggestions(filtered);
        setSuggestOpen(filtered.length > 0);
        setSuggestIndex(exactIdx >= 0 ? exactIdx : -1);
      }).catch(() => {
        if (!cancelled) {
          setActorSuggestions([]);
          setSuggestOpen(false);
          setSuggestIndex(-1);
        }
      });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [searchKeyword, selectedViewId, actorFilter]);

  useEffect(() => {
    if (!suggestOpen) return;
    const update = () => {
      const r = searchInputRef.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(Math.max(r.width, 220), window.innerWidth - 16);
      const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
      setSuggestRect({ left, top: r.bottom + 4, width });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [suggestOpen, searchKeyword]);

  const applyActorSuggestion = useCallback((person) => {
    if (!person?.Id) return;
    onActorFilter?.(person);
    setSuggestOpen(false);
    setActorSuggestions([]);
    setSuggestIndex(-1);
  }, [onActorFilter]);

  const handleSearchKeyDown = useCallback((e) => {
    if (e.key === 'Escape') {
      setSuggestOpen(false);
      return;
    }
    if (!suggestOpen || actorSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSuggestIndex(i => Math.min(i + 1, actorSuggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggestIndex(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && suggestIndex >= 0) {
      e.preventDefault();
      applyActorSuggestion(actorSuggestions[suggestIndex]);
    }
  }, [suggestOpen, actorSuggestions, suggestIndex, applyActorSuggestion]);

  // Progressive Lazy Loading (80 initial + 60 on scroll)
  const [visibleCount, setVisibleCount] = useState(80);

  useEffect(() => {
    setVisibleCount(80);
  }, [selectedViewId, statusFilter, favoriteFilter, playCountFilter, badgeFilter, selectedGenre, selectedYear, selectedLetter, showDuplicatesOnly, searchKeyword, activeSubTab]);

  // Health inspection across current items (损坏截断/下载中断坏文件检测)
  const { brokenItems, brokenCount } = useMemo(() => {
    return scanLibraryHealth(items);
  }, [items]);

  const subTabReqIdRef = useRef(0);

  // Load sub-tab data on demand with race-condition guard
  useEffect(() => {
    if (!jellyfin.auth.isConfigured || !selectedViewId) return;

    const reqId = ++subTabReqIdRef.current;

    if (activeSubTab === 'genres') {
      jellyfin.getGenres(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setGenresList(list || []);
      });
    } else if (activeSubTab === 'collections') {
      jellyfin.getCollections(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setCollectionsList(list || []);
      });
    } else if (activeSubTab === 'years') {
      jellyfin.getYears(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setYearsList(list || []);
      });
    } else if (activeSubTab === 'resume') {
      jellyfin.getResumeItems(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setResumeList(list || []);
      });
    } else if (activeSubTab === 'nextup') {
      jellyfin.getNextUp(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setNextUpList(list || []);
      });
    } else if (activeSubTab === 'following') {
      jellyfin.getFollowedSeries(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setFollowedList(list || []);
      });
      jellyfin.getNextUp(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setNextUpList(list || []);
      });
    } else if (activeSubTab === 'history') {
      jellyfin.getPlayedHistory(selectedViewId).then(list => {
        if (reqId === subTabReqIdRef.current) setHistoryList(list || []);
      });
    }
  }, [activeSubTab, selectedViewId]);

  // 演职员全量聚合：固定按当前库视图拉取全量 People，忽略当前过滤条件。
  // 缓存带 TTL + 条目总数校验；切库先清空旧名单，空结果/失败不再沿用旧数据。
  useEffect(() => {
    if (activeSubTab !== 'persons' || !selectedViewId) return;
    const libraryId = selectedViewId;
    const cacheKey = actorCacheKey(libraryId);
    if (actorsLibraryRef.current !== libraryId) {
      actorsLibraryRef.current = libraryId;
      setAggregatedActors([]);
      setActorsError(false);
    }
    let cancelled = false;

    let cached = actorsCacheRef.current[libraryId] || null;
    if (!cached) {
      try {
        const raw = sessionStorage.getItem(cacheKey);
        if (raw) {
          const obj = JSON.parse(raw);
          if (obj && obj.version === ACTOR_CACHE_VERSION
            && Array.isArray(obj.actors) && typeof obj.ts === 'number') {
            cached = obj;
          }
        }
      } catch { /* sessionStorage 不可用时直接走网络 */ }
    }

    if (cached && Date.now() - cached.ts < ACTOR_CACHE_TTL) {
      actorsCacheRef.current[libraryId] = cached;
      setAggregatedActors(cached.actors);
      setActorsLoading(false);
      setActorsError(false);
      // 后台轻量校验总数：库有增删则失效重拉；同数量改名/改元数据由 TTL/手动刷新兜底
      jellyfin.getItemCount(libraryId).then(total => {
        if (cancelled || total == null) return;
        if (total !== cached.total) {
          delete actorsCacheRef.current[libraryId];
          try { sessionStorage.removeItem(cacheKey); } catch { /* 忽略 */ }
          setActorRefreshKey(v => v + 1);
        }
      }).catch(() => { /* 忽略 */ });
      return () => { cancelled = true; };
    }

    setActorsLoading(true);
    setActorsError(false);
    setAggregatedActors([]);
    jellyfin.getItemsWithPeople(libraryId).then(list => {
      if (cancelled) return;
      const actors = aggregateActors(list || []);
      const payload = {
        version: ACTOR_CACHE_VERSION,
        ts: Date.now(),
        total: (list || []).length,
        actors,
      };
      actorsCacheRef.current[libraryId] = payload;
      try { sessionStorage.setItem(cacheKey, JSON.stringify(payload)); } catch { /* 忽略配额错误 */ }
      setAggregatedActors(actors);
      setActorsError(false);
      setActorsLoading(false);
    }).catch(() => {
      if (cancelled) return;
      setAggregatedActors([]);
      setActorsError(true);
      setActorsLoading(false);
    });
    return () => { cancelled = true; };
  }, [activeSubTab, selectedViewId, actorRefreshKey, actorCacheKey, ACTOR_CACHE_VERSION, ACTOR_CACHE_TTL]);

  // 状态/收藏/播放次数筛选：网格视图与文件夹视图共用（文件夹视图作为筛选器时叠加同一套规则）
  const applyCommonFilters = useCallback((list) => {
    let result = list;

    // 1. Playback status filter (unplayed vs played)
    if (statusFilter === 'unplayed') {
      result = result.filter(it => !it.UserData?.Played);
    } else if (statusFilter === 'played') {
      result = result.filter(it => !!it.UserData?.Played);
    }

    // 2. Favorites filter (favorite vs not_favorite)
    if (favoriteFilter === 'favorite') {
      result = result.filter(it => !!it.UserData?.IsFavorite);
    } else if (favoriteFilter === 'not_favorite') {
      result = result.filter(it => !it.UserData?.IsFavorite);
    }

    // 3. Play count filter (mutually exclusive)
    if (playCountFilter === 'play_0') {
      result = result.filter(it => (it.UserData?.PlayCount || 0) === 0 && !it.UserData?.Played);
    } else if (playCountFilter === 'play_1') {
      result = result.filter(it => (it.UserData?.PlayCount || 0) === 1);
    } else if (playCountFilter === 'play_lte_1') {
      result = result.filter(it => (it.UserData?.PlayCount || 0) <= 1);
    } else if (playCountFilter === 'play_2_5') {
      result = result.filter(it => {
        const count = it.UserData?.PlayCount || 0;
        return count >= 2 && count <= 5;
      });
    } else if (playCountFilter === 'play_5_10') {
      result = result.filter(it => {
        const count = it.UserData?.PlayCount || 0;
        return count >= 5 && count <= 10;
      });
    } else if (playCountFilter === 'play_gte_10') {
      result = result.filter(it => (it.UserData?.PlayCount || 0) >= 10);
    }

    // 4. 角标标签筛选（L / U / C / Raw / AV1 各自三态，多个条件取交集）
    if (badgeFilterCount > 0) {
      result = result.filter(it => matchesBadgeFilter(it, badgeFilter));
    }

    // 5. 按本地缓存状态筛选（桌面壳；多选取并集）
    if (cacheFilter.length > 0) {
      result = result.filter(it => matchesCacheFilter(localCache, it.Id, cacheFilter));
    }

    return result;
  }, [statusFilter, favoriteFilter, playCountFilter, badgeFilter, badgeFilterCount, cacheFilter, localCache]);

  // Display items with Play Count and Status filter support
  const displayItems = useMemo(() => {
    let result = items;
    if (activeSubTab === 'duplicates') {
      result = items.filter(it => duplicateItemIds.has(it.Id));
    }

    // 0. 仅显示重复影片（U4：与查重清理标签页同源的判定，可叠加其它筛选）
    if (showDuplicatesOnly && activeSubTab !== 'duplicates') {
      result = result.filter(it => duplicateItemIds.has(it.Id));
    }

    // 1-3. Playback status / favorites / play count filters
    result = applyCommonFilters(result);

    // 4. 健康排查子标签页
    if (activeSubTab === 'health') {
      return sortMediaItems(brokenItems, sortMethod);
    }

    // 5. 自制分段切片智能聚合（在影片主视图且开启聚合时）
    if (activeSubTab === 'items' && enableStacking) {
      result = stackMediaItems(result);
    }

    // 6. 保证最终展示列表严格按当前 sortMethod 排序（解决按演员/关键词搜索时服务端按匹配度打乱排序的问题）；
    //    仅重复筛选视图把重复组当成一个整体块参与日期/年份排序，保证每组紧挨在一起；
    //    普通视图始终走简单排序
    const duplicateOnlyView = activeSubTab === 'duplicates' || showDuplicatesOnly;
    return duplicateOnlyView
      ? sortMediaItemsByDuplicateGroups(result, sortMethod, duplicateGroups)
      : sortMediaItems(result, sortMethod);
  }, [items, activeSubTab, duplicateItemIds, brokenItems, showDuplicatesOnly, applyCommonFilters, enableStacking, sortMethod, duplicateGroups]);

  // 文件夹视图下的随机池 = 当前文件夹（含子文件夹）视频 ∩ 同一套状态/收藏/次数筛选
  const folderFilteredPool = useMemo(
    () => applyCommonFilters(folderPoolItems),
    [folderPoolItems, applyCommonFilters]
  );

  // Sync filtered items to parent container (for auto-refilling floating windows).
  // 文件夹视图下上报文件夹范围内的候选池（列表请求在途时为空，App 端暂回退库级列表）
  useEffect(() => {
    if (!onFilteredItemsChange) return;
    onFilteredItemsChange(activeSubTab === 'folder' && currentFolderId ? folderFilteredPool : displayItems);
  }, [displayItems, folderFilteredPool, activeSubTab, currentFolderId, onFilteredItemsChange]);

  const displayedSlice = useMemo(() => {
    return displayItems.slice(0, visibleCount);
  }, [displayItems, visibleCount]);

  const scrollRafRef = useRef(null);
  const handleScroll = useCallback((e) => {
    const target = e.currentTarget;
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (!target) return;
      const { scrollTop, scrollHeight, clientHeight } = target;
      if (scrollHeight - scrollTop - clientHeight < 1000) {
        setVisibleCount(prev => (prev < displayItems.length ? Math.min(displayItems.length, prev + 60) : prev));
      }
    });
  }, [displayItems.length]);

  // Favorite toggle
  const handleToggleFavorite = useCallback(async (item) => {
    const nextFav = !item.UserData?.IsFavorite;
    if (onUpdateItem) {
      onUpdateItem({
        ...item,
        UserData: { ...item.UserData, IsFavorite: nextFav }
      });
    }
    try {
      await jellyfin.toggleFavorite(item.Id, nextFav);
    } catch (err) {
      console.error('Failed to toggle favorite:', err);
      if (onUpdateItem) {
        onUpdateItem(item);
      }
      alert(err.message || '更新收藏状态失败');
    }
  }, [onUpdateItem]);

  // Played toggle（失败回滚 + 提示，与收藏操作行为一致）
  const handleTogglePlayed = useCallback(async (item) => {
    const nextPlayed = !item.UserData?.Played;
    const playCount = nextPlayed ? (item.UserData?.PlayCount || 0) + 1 : Math.max(0, (item.UserData?.PlayCount || 1) - 1);
    if (onUpdateItem) {
      onUpdateItem({
        ...item,
        UserData: { ...item.UserData, Played: nextPlayed, PlayCount: playCount }
      });
    }
    try {
      await jellyfin.markPlayed(item.Id, nextPlayed);
    } catch (err) {
      console.error('Failed to toggle played:', err);
      if (onUpdateItem) {
        onUpdateItem(item);
      }
      alert(err.message || '更新播放状态失败');
    }
  }, [onUpdateItem]);

  // Refresh metadata
  const handleRefreshMetadata = useCallback(async (item) => {
    try {
      await jellyfin.refreshItemMetadata(item.Id);
      alert(`已向 Jellyfin 发送刷新「${item.Name}」元数据请求`);
    } catch (err) {
      alert('刷新失败: ' + err.message);
    }
  }, []);

  // Multi-select management
  const isSelecting = selectedItemIds.size > 0;

  // Shift 连选按「展示顺序」算范围：影片类页签是筛选/排序后的列表，文件夹页签是视频文件区
  const orderedSelectIds = useMemo(
    () => (activeSubTab === 'folder'
      ? sortedFolderItems.filter(isFileEntry).map((it) => it.Id)
      : displayItems.map((it) => it.Id)),
    [activeSubTab, sortedFolderItems, displayItems]
  );
  const orderedSelectIdsRef = useRef(orderedSelectIds);
  orderedSelectIdsRef.current = orderedSelectIds;
  // 连选的锚点 = 最近一次普通点按 / 长按选中的条目；lastRange = 上一次连选的那段
  const selectAnchorRef = useRef(null);
  const lastRangeRef = useRef(new Set());

  /** 勾选/取消这一条。opts.range（Shift 点按）= 从锚点连选到这里：
   *  再 Shift 点到别处时上一次那段先撤掉——范围跟着调整，不一段段累加；
   *  范围之外原本单独点选的不动。锚点不在当前列表里（被筛掉/换了页签）就当普通点按。 */
  const handleToggleSelect = useCallback((itemId, { range = false } = {}) => {
    const ids = range ? rangeSelection(orderedSelectIdsRef.current, selectAnchorRef.current, itemId) : null;
    if (ids) {
      const previous = lastRangeRef.current;
      lastRangeRef.current = ids;
      setSelectedItemIds((prev) => applyRangeSelection(prev, ids, previous));
      return;
    }
    selectAnchorRef.current = itemId;
    lastRangeRef.current = new Set();
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }, []);

  const resetSelectionRefs = useCallback(() => {
    selectAnchorRef.current = null;
    lastRangeRef.current = new Set();
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedItemIds(new Set());
    resetSelectionRefs();
  }, [resetSelectionRefs]);

  // 最后一条被取消勾选、多选态自己退出时，锚点一并作废
  useEffect(() => {
    if (selectedItemIds.size === 0) resetSelectionRefs();
  }, [selectedItemIds.size, resetSelectionRefs]);

  // Esc 退出多选。输入框（关联想等）、卡片菜单和全屏弹窗这些自己会响应 Esc 的层打开时让给它们
  useEffect(() => {
    if (!isSelecting) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target;
      if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[data-esc-layer], .fixed.inset-0.z-50')) return;
      handleClearSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isSelecting, handleClearSelection]);

  // ---- 鼠标框选（多选态下）：按住拖动画出选框，扫过的卡片全部选中；Ctrl/⌘ 按住拖 = 取消勾选 ----
  // 只认鼠标：触屏有擦洗/滚动手势，长按后逐个点选即可。扫过即选中、拖回来不撤（可反复几笔累加）。
  const gridScrollRef = useRef(null);
  const marqueeBoxRef = useRef(null);
  const selectDragRef = useRef(false);
  const marqueeEnabled = isSelecting && MARQUEE_TABS.includes(activeSubTab) && !seriesPageActive;
  useEffect(() => {
    const el = gridScrollRef.current;
    const box = marqueeBoxRef.current;
    if (!el || !marqueeEnabled) return undefined;
    let drag = null;      // { sx, sy, x, y, active, remove, swept }
    let pending = null;   // 新扫到的卡片攒到下一帧一次性提交（每个 pointermove 都改状态会把整页重渲染拖卡）
    let frame = 0;
    let suppressClick = false;

    const boxRect = () => ({
      left: Math.min(drag.sx, drag.x),
      right: Math.max(drag.sx, drag.x),
      top: Math.min(drag.sy, drag.y),
      bottom: Math.max(drag.sy, drag.y)
    });
    const sweep = () => {
      if (!pending) return;
      const { left, right, top, bottom } = boxRect();
      el.querySelectorAll('[data-item-id]').forEach((card) => {
        const rc = card.getBoundingClientRect();
        if (!rc.width || !rectIntersects(rc, { left, right, top, bottom })) return;
        const id = card.getAttribute('data-item-id');
        if (drag.swept.has(id)) return;
        drag.swept.add(id);
        pending[drag.remove ? 'remove' : 'add'].push(id);
      });
    };
    const flush = () => {
      if (!pending || (!pending.add.length && !pending.remove.length)) return;
      const batch = pending;
      // 提交后换一个空篮子接着攒（不能置空：下一张扫到的卡片还要往里放）
      pending = { add: [], remove: [] };
      setSelectedItemIds((prev) => {
        const next = new Set(prev);
        batch.remove.forEach((id) => next.delete(id));
        batch.add.forEach((id) => next.add(id));
        return next;
      });
    };
    const paint = () => {
      if (!box) return;
      const { left, right, top, bottom } = boxRect();
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${right - left}px`;
      box.style.height = `${bottom - top}px`;
    };
    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (!drag) return;
      // 指针停在滚动区上/下边缘：持续滚屏，新露出的卡片照常框进来
      const base = el.getBoundingClientRect();
      const overBottom = drag.y - (base.bottom - MARQUEE_EDGE);
      const overTop = base.top + MARQUEE_EDGE - drag.y;
      if (overBottom > 0 || overTop > 0) {
        const before = el.scrollTop;
        el.scrollTop = before + (overBottom > 0 ? Math.min(28, overBottom * 0.5) : -Math.min(28, overTop * 0.5));
        if (el.scrollTop !== before) sweep();
      }
      flush();
    };
    const onDown = (e) => {
      suppressClick = false;
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const target = e.target;
      // 卡片上的按钮（收藏/详情/播放/更多…）各管各的事，不从它们起框
      if (!target?.closest || target.closest('button, input, select, textarea, a, [role="button"]')) return;
      if (!target.closest('[data-item-id]')) return;
      drag = { sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, active: false, remove: e.ctrlKey || e.metaKey, swept: new Set() };
    };
    const onMove = (e) => {
      if (!drag) return;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < MARQUEE_MIN_DISTANCE) return;
        drag.active = true;
        selectDragRef.current = true;
        pending = { add: [], remove: [] };
        if (box) box.style.display = 'block';
        frame = requestAnimationFrame(tick);
      }
      if (e.cancelable) e.preventDefault();
      sweep();
      paint();
    };
    const onUp = () => {
      if (!drag) return;
      const wasActive = drag.active;
      drag = null;
      cancelAnimationFrame(frame);
      flush();
      selectDragRef.current = false;
      if (box) box.style.display = 'none';
      if (wasActive) {
        // 松手后浏览器还会补一个 click（落在起按的卡片，或起按/松开两处的公共祖先）：拦掉，
        // 否则会把起按的那张卡反选。click 与 pointerup 同一轮派发，下一轮兜底复位
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
    };
    const onClickCapture = (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopPropagation();
      e.preventDefault();
    };
    const onDragStart = (e) => e.preventDefault();
    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    el.addEventListener('click', onClickCapture, true);
    el.addEventListener('dragstart', onDragStart);
    return () => {
      cancelAnimationFrame(frame);
      selectDragRef.current = false;
      if (box) box.style.display = 'none';
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      el.removeEventListener('click', onClickCapture, true);
      el.removeEventListener('dragstart', onDragStart);
    };
  }, [marqueeEnabled]);

  // 多选底栏的「加载索引缓存 / 加载缩略图缓存」（仅桌面壳；任务在壳里跑，这里只收进度）
  const selectedItems = useMemo(() => items.filter((it) => selectedItemIds.has(it.Id)), [items, selectedItemIds]);
  const cachePrefetch = useCachePrefetchJob({ enabled: CAN_PREFETCH_CACHE, items: selectedItems, localCache });
  // 卡片是 memo 的：回调要保持同一身份，否则 LibraryView 每次重渲染（勾选、框选）整墙卡片都跟着重渲染
  const openActionSheet = useCallback((it) => setActionSheetItem(it), []);

  // 手机返回键接管：多选批量栏或操作面板打开时压入返回哨兵——后退一次
  // 关闭面板并取消选择（与 App 浮窗哨兵共存：层激活期间浮窗后退挂起）
  const selectLayerActive = isMobileViewport && (isSelecting || !!actionSheetItem);
  useEffect(() => {
    const prev = window.__faradayLayerActive;
    window.__faradayLayerActive = selectLayerActive;
    if (selectLayerActive && !prev && sentinelDepth() === 0) {
      pushSentinel(() => {
        setActionSheetItem(null);
        handleClearSelection();
      });
    } else if (!selectLayerActive && prev) {
      consumeSentinel();
    }
  }, [selectLayerActive, actionSheetItem, handleClearSelection]);

  // 左右屏幕边缘滑入：操作面板打开时跟手平移、松手越过阈值斜飞关闭并取消选择
  useEffect(() => {
    if (!selectLayerActive || !actionSheetItem) return;
    let sx = 0, sy = 0, dragging = false, sheetEl = null;
    const start = (e) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX > 30 && t.clientX < window.innerWidth - 30) return;
      sx = t.clientX;
      sy = t.clientY;
      sheetEl = [...document.querySelectorAll('div')].find(d => {
        const cls = (d.className || '').toString();
        return cls.includes('fixed inset-0') && cls.includes('justify-end');
      }) || null;
    };
    const move = (e) => {
      if (!sheetEl) return;
      const t = e.touches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (!dragging) {
        if (Math.hypot(dx, dy) < 12) return;
        if (Math.abs(dx) <= Math.abs(dy)) { sheetEl = null; return; }
        dragging = true;
      }
      e.preventDefault();
      e.stopPropagation();
      sheetEl.style.transition = 'none';
      sheetEl.style.transform = `translateX(${dx * 0.9}px)`;
    };
    const end = (e) => {
      if (!sheetEl) return;
      const dx = e.changedTouches[0].clientX - sx;
      const el = sheetEl;
      dragging = false;
      sheetEl = null;
      if (Math.abs(dx) > window.innerWidth * 0.3) {
        el.style.transition = 'transform 180ms ease';
        el.style.transform = `translateX(${dx > 0 ? window.innerWidth : -window.innerWidth}px)`;
        setTimeout(() => {
          setActionSheetItem(null);
          handleClearSelection();
        }, 160);
      } else {
        el.style.transition = 'transform 200ms ease';
        el.style.transform = '';
      }
    };
    window.addEventListener('touchstart', start, { capture: true, passive: true });
    window.addEventListener('touchmove', move, { capture: true, passive: false });
    window.addEventListener('touchend', end, { capture: true, passive: true });
    return () => {
      window.removeEventListener('touchstart', start, { capture: true });
      window.removeEventListener('touchmove', move, { capture: true });
      window.removeEventListener('touchend', end, { capture: true });
    };
  }, [selectLayerActive, actionSheetItem, handleClearSelection]);

  // 左右屏幕边缘滑入（纯多选模式、无面板）：横滑超过 44px 直接退出多选；
  // 多选态下海报触摸擦洗已禁用（见 MediaCard），此手势无冲突
  useEffect(() => {
    if (!selectLayerActive || actionSheetItem) return;
    let sx = 0, sy = 0, armed = false;
    const start = (e) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      // 14px 窄带：多选态海报擦洗已恢复，带内横滑才判定退出多选（避免与第一列海报擦洗撞车）
      if (t.clientX > 14 && t.clientX < window.innerWidth - 14) return;
      sx = t.clientX;
      sy = t.clientY;
      armed = true;
    };
    const move = (e) => {
      if (!armed) return;
      const t = e.touches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy)) {
        armed = false;
        handleClearSelection();
      }
    };
    window.addEventListener('touchstart', start, { capture: true, passive: true });
    window.addEventListener('touchmove', move, { capture: true, passive: true });
    return () => {
      window.removeEventListener('touchstart', start, { capture: true });
      window.removeEventListener('touchmove', move, { capture: true });
    };
  }, [selectLayerActive, actionSheetItem, handleClearSelection]);

  const isAllVisibleSelected = useMemo(() => {
    if (displayItems.length === 0) return false;
    return displayItems.every(it => selectedItemIds.has(it.Id));
  }, [displayItems, selectedItemIds]);

  const handleSelectAllVisible = useCallback(() => {
    // 整体改了选择：上一次连选的那段不再有效（否则下次 Shift 点按会把它整段撤掉）
    lastRangeRef.current = new Set();
    setSelectedItemIds(prev => {
      const next = new Set(prev);
      if (isAllVisibleSelected) {
        displayItems.forEach(it => next.delete(it.Id));
      } else {
        displayItems.forEach(it => next.add(it.Id));
      }
      return next;
    });
  }, [displayItems, isAllVisibleSelected]);

  // 批量清零播放次数（标记未播放，PlayCount 归零）
  const handleBatchResetPlayCount = useCallback(async () => {
    const targets = items.filter(it => selectedItemIds.has(it.Id));
    if (targets.length === 0) return;
    const results = await Promise.allSettled(targets.map(it => jellyfin.markPlayed(it.Id, false)));
    targets.forEach((it, i) => {
      if (results[i].status === 'fulfilled') {
        onUpdateItem?.({
          ...it,
          UserData: { ...(it.UserData || {}), Played: false, PlayCount: 0 }
        });
      }
    });
  }, [items, selectedItemIds, onUpdateItem]);

  const handleBatchFavorite = useCallback(async (isFav) => {
    const ids = Array.from(selectedItemIds);
    if (ids.length === 0) return;
    const targetItems = ids
      .map(id => items.find(item => item.Id === id))
      .filter(Boolean);

    // Optimistically update local items in UI
    targetItems.forEach(it => {
      if (onUpdateItem) {
        onUpdateItem({
          ...it,
          UserData: { ...it.UserData, IsFavorite: isFav }
        });
      }
    });

    const results = await Promise.allSettled(
      targetItems.map(item => jellyfin.toggleFavorite(item.Id, isFav))
    );
    const failedItems = targetItems.filter((_, index) => results[index].status === 'rejected');

    // Roll back only the items that the server rejected.
    failedItems.forEach(item => {
      if (onUpdateItem) onUpdateItem(item);
    });

    if (failedItems.length > 0) {
      const succeeded = targetItems.length - failedItems.length;
      alert(`批量收藏完成：成功 ${succeeded} 项，失败 ${failedItems.length} 项。失败项目已恢复原状态。`);
    }
  }, [selectedItemIds, items, onUpdateItem]);

  const handleOpenBatchDeleteModal = useCallback(() => {
    const ids = selectedItemIds;
    const targetItems = items.filter(x => ids.has(x.Id));
    if (targetItems.length === 0) return;
    setDeleteTargetItem(targetItems);
  }, [selectedItemIds, items]);

  // Delete item: trigger custom modal
  const handleDelete = useCallback((item) => {
    setDeleteTargetItem(item);
  }, []);

  const handleConfirmDelete = useCallback(async (target) => {
    const list = Array.isArray(target) ? target : [target];
    const results = await Promise.allSettled(list.map(it => jellyfin.deleteItem(it.Id)));
    const succeededItems = list.filter((_, index) => results[index].status === 'fulfilled');
    const failedItems = list.filter((_, index) => results[index].status === 'rejected');

    succeededItems.forEach(item => {
      if (onDeleteItem) onDeleteItem(item.Id);
    });

    // Remove only successful deletions from selection so failed items remain
    // selected and can be retried immediately.
    setSelectedItemIds(prev => {
      const next = new Set(prev);
      succeededItems.forEach(item => next.delete(item.Id));
      return next;
    });

    if (failedItems.length > 0) {
      const failedNames = failedItems.slice(0, 3).map(item => item.Name).join('、');
      const suffix = failedItems.length > 3 ? ` 等 ${failedItems.length} 项` : '';
      alert(`删除完成：成功 ${succeededItems.length} 项，失败 ${failedItems.length} 项（${failedNames}${suffix}）。失败项目仍保持选中，可重试。`);
    }
  }, [onDeleteItem]);

  return (
    <div className="w-full h-full flex flex-col bg-[#080b11] text-gray-100 overflow-hidden">
      
      {/* Top Navigation Bar */}
      <div className="border-b border-white/5 bg-slate-950/90 backdrop-blur-md px-2.5 sm:px-5 py-2 sm:py-2.5 flex flex-col gap-1.5 sm:gap-2 z-30 pt-[max(0.5rem,env(safe-area-inset-top))]">
        
        {/* Row 1: Primary Library Tabs & Random Play Launcher */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto py-0.5 flex-1 min-w-0 no-scrollbar">
            <button
              onClick={() => onSelectView('all')}
              className={`flex items-center gap-1 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-xl text-xs font-medium transition flex-shrink-0 ${
                selectedViewId === 'all'
                  ? 'bg-jf-accent text-white shadow-lg shadow-cyan-500/25'
                  : 'bg-black/40 hover:bg-white/10 text-gray-400 border border-white/5'
              }`}
              title="跨库全量浏览 (全部媒体)"
            >
              <Film size={12} />
              <span>全部</span>
            </button>

            <div className="w-px h-4 bg-white/10 flex-shrink-0 mx-0.5" />

            {userViews.map(view => (
              <button
                key={view.Id}
                onClick={() => onSelectView(view.Id)}
                className={`flex items-center gap-1 px-2.5 sm:px-3.5 py-1 sm:py-1.5 rounded-xl text-xs font-bold transition flex-shrink-0 ${
                  selectedViewId === view.Id
                    ? 'bg-jf-accent text-white shadow-lg shadow-cyan-500/25 scale-[1.02]'
                    : 'bg-black/40 hover:bg-white/10 text-gray-300 border border-white/5'
                }`}
              >
                <Folder size={12} className={selectedViewId === view.Id ? 'text-white' : 'text-cyan-400'} />
                <span>{view.Name}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
            {/* Quick Random Windows Button：补窗语义 —— 保留当前浮窗，随机补齐到 2/3 窗；文案与行为统一由 isMobileViewport 决定 */}
            <button
              onClick={isMobileViewport ? (onOpenRandom2Windows || onPlayRandomItem) : (onOpenRandom3Windows || onPlayRandomItem)}
              className="flex items-center gap-1 px-2 sm:px-3.5 py-1 sm:py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-xs font-bold shadow-lg transition transform hover:scale-[1.02]"
              title={isMobileViewport ? "随机补充悬浮窗至 2 窗 (保留当前窗口，缺几补几)" : "随机补充悬浮窗至 1大+2小 3 窗 (保留当前窗口，缺几补几)"}
            >
              <Shuffle size={13} className="fill-amber-400 text-amber-400" />
              <span className="text-[10px] font-black leading-none">{isMobileViewport ? '2' : '3'}</span>
            </button>

            {onOpenSettings && (
              <button
                onClick={onOpenSettings}
                className="p-1.5 sm:p-2 rounded-xl bg-black/40 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-cyan-300 transition"
                title="设置（含观影统计）"
              >
                <Settings size={13} />
              </button>
            )}

            {/* 本地缓存管理（安卓壳）：设置里那块面板的快捷入口——清空索引/图片、清最旧 */}
            {HAS_CACHE_MANAGE && onOpenSettings && (
              <button
                onClick={onOpenSettings}
                className="p-1.5 sm:p-2 rounded-xl bg-black/40 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-fuchsia-300 transition"
                title="本地缓存管理（流索引 / 图片：看占用、清空、清最旧）"
              >
                <Database size={13} />
              </button>
            )}

            {/* Default Playback Settings Popover (Portal: 浮窗之下会遮罩,见 togglePlaybackDefaultsMenu 注释) */}
            <div className="relative" ref={playbackDefaultsBtnRef}>
              <button
                onClick={togglePlaybackDefaultsMenu}
                className={`flex items-center gap-1 p-1.5 sm:px-3 sm:py-1.5 rounded-xl border text-xs font-bold transition ${
                  showPlaybackDefaultsMenu
                    ? 'bg-cyan-950 border-cyan-400 text-cyan-300 shadow-lg shadow-cyan-500/30'
                    : 'bg-black/40 hover:bg-white/10 border-white/10 text-gray-300 hover:text-cyan-300'
                }`}
                title="设置全局默认播放选项（画质、倍速、海报画中画、快进步长等）"
              >
                <SlidersHorizontal size={13} className="text-cyan-400" />
                <span className="hidden sm:inline">默认播放</span>
              </button>

              {/* Backdrop to close on outside click */}
              {showPlaybackDefaultsMenu && createPortal(
                <div
                  className="fixed inset-0 z-[9990]"
                  onClick={() => setShowPlaybackDefaultsMenu(false)}
                />,
                document.body
              )}

              {/* Solid High-Contrast Dropdown Menu */}
              {showPlaybackDefaultsMenu && createPortal(
                <div
                  className="fixed z-[10000] w-[88vw] max-w-sm sm:w-80 bg-[#0d131f] border-2 border-cyan-400/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_20px_60px_rgba(0,0,0,0.95)] flex flex-col gap-3.5 text-xs animate-in fade-in zoom-in-95 duration-100 max-h-[85vh] overflow-y-auto"
                  style={{ top: playbackMenuPos.top, right: playbackMenuPos.right }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between border-b border-white/15 pb-2">
                    <span className="font-bold text-white text-sm flex items-center gap-1.5">
                      <SlidersHorizontal size={14} className="text-cyan-400" />
                      默认播放偏好设置
                    </span>
                    <button
                      onClick={() => setShowPlaybackDefaultsMenu(false)}
                      className="p-1 rounded-full text-gray-400 hover:text-white hover:bg-white/10 transition"
                    >
                      <X size={14} />
                    </button>
                  </div>

                  {/* 1. Default Quality */}
                  <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] text-cyan-300 font-bold" title="三屏全景平移：转动多少度扫完整幅；VR 视点：高=1:1，低=0.5×，中=0.75×，极灵敏=3×">🧭 陀螺仪灵敏度（三屏全景 / VR 视点；关闭=都停用）</span>
                      <div className="grid grid-cols-5 gap-1">
                        {GYRO_SWEEP_OPTIONS.map(o => (
                          <button
                            key={o.id}
                            onClick={() => setPlaybackDefaultsState(setPlaybackDefaults({ gyroSweepDeg: o.deg }))}
                            className={`py-1 rounded-lg text-[10px] font-bold border transition ${
                              playbackDefaults.gyroSweepDeg === o.deg
                                ? 'bg-cyan-500/30 border-cyan-400 text-cyan-200'
                                : 'bg-black/40 border-white/10 text-gray-400 hover:text-cyan-300'
                            }`}
                          >
                            {o.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] text-cyan-300 font-bold">🎥 默认画质</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {QUALITY_OPTIONS.map(q => (
                        <button
                          key={q.id}
                          onClick={() => {
                            const updated = setPlaybackDefaults({ quality: q.id });
                            setPlaybackDefaultsState(updated);
                          }}
                          className={`py-1.5 rounded-lg text-[11px] text-center transition ${
                            playbackDefaults.quality === q.id
                              ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                              : 'bg-slate-800 hover:bg-slate-700 text-gray-200 border border-white/10 font-medium'
                          }`}
                        >
                          {q.shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 2. Default Speed */}
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] text-cyan-300 font-bold">⚡ 默认播放倍速</span>
                    <div className="grid grid-cols-5 gap-1.5">
                      {SPEED_PRESETS.map(spd => (
                        <button
                          key={spd}
                          onClick={() => {
                            const updated = setPlaybackDefaults({ speed: spd });
                            setPlaybackDefaultsState(updated);
                          }}
                          className={`py-1.5 rounded-lg text-[11px] text-center transition ${
                            playbackDefaults.speed === spd
                              ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                              : 'bg-slate-800 hover:bg-slate-700 text-gray-200 border border-white/10 font-medium'
                          }`}
                        >
                          {spd}x
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 3. Default Pinned Poster PIP */}
                  <div className="flex items-center justify-between py-1 border-t border-white/10">
                    <span className="text-[11px] text-gray-200 font-medium">🖼️ 海报画中画 (PIP)</span>
                    <div className="flex items-center bg-slate-950 p-0.5 rounded-lg border border-white/15 text-[11px]">
                      <button
                        onClick={() => {
                          const updated = setPlaybackDefaults({ showPinnedPoster: true });
                          setPlaybackDefaultsState(updated);
                        }}
                        className={`px-3 py-1 rounded transition ${
                          playbackDefaults.showPinnedPoster
                            ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm'
                            : 'text-gray-400 hover:text-white font-medium'
                        }`}
                      >
                        开启
                      </button>
                      <button
                        onClick={() => {
                          const updated = setPlaybackDefaults({ showPinnedPoster: false });
                          setPlaybackDefaultsState(updated);
                        }}
                        className={`px-3 py-1 rounded transition ${
                          !playbackDefaults.showPinnedPoster
                            ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm'
                            : 'text-gray-400 hover:text-white font-medium'
                        }`}
                      >
                        关闭
                      </button>
                    </div>
                  </div>

                  {/* 3.5 手机默认打开方式（仅手机端点开视频时生效） */}
                  <div className="flex flex-col gap-1.5 pt-1 border-t border-white/10">
                    <span className="text-[11px] text-cyan-300 font-bold">📱 手机默认打开方式（点开视频时浮窗的形态）</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {MOBILE_OPEN_MODE_OPTIONS.map(o => (
                        <button
                          key={o.id}
                          onClick={() => {
                            const updated = setPlaybackDefaults({ mobileOpenMode: o.id });
                            setPlaybackDefaultsState(updated);
                          }}
                          className={`py-1.5 rounded-lg text-[11px] text-center transition ${
                            (playbackDefaults.mobileOpenMode || 'crop') === o.id
                              ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                              : 'bg-slate-800 hover:bg-slate-700 text-gray-200 border border-white/10 font-medium'
                          }`}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                    <span className="text-[9px] text-gray-500">仅手机端生效；「三屏取中铺满」= 三竖屏拼接只看中屏并上下顶满，「普通浮窗」= 常规可拖动小窗（窗内菜单仍可随时切换）</span>
                  </div>

                  {/* 4. Seek Speed Tier */}
                  <div className="flex flex-col gap-1.5 pt-1 border-t border-white/10">
                    <span className="text-[11px] text-cyan-300 font-bold">⏩ 快进快退 / 滚轮寻轨步长</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SEEK_SPEED_OPTIONS.map(opt => (
                        <button
                          key={opt.id}
                          onClick={() => {
                            setStoredSeekSpeed(opt.id);
                            setSeekSpeedState(opt.id);
                          }}
                          className={`py-1.5 rounded-lg text-[11px] text-center transition ${
                            seekSpeed === opt.id
                              ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                              : 'bg-slate-800 hover:bg-slate-700 text-gray-200 border border-white/10 font-medium'
                          }`}
                        >
                          {opt.label.split(' ')[0]} ({opt.shortLabel})
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 4.5 Android Shell Vertical Gesture Binding (swipe up/down on left and right halves) */}
                  <div className="flex flex-col gap-1.5 pt-1 border-t border-white/10">
                    <span className="text-[11px] text-cyan-300 font-bold">📱 Vertical swipe gestures - Android shell (left/right half screen can be the same or different)</span>
                    {[
                      { side: 'left', label: 'Left half screen' },
                      { side: 'right', label: 'Right half screen' }
                    ].map(({ side, label }) => (
                      <div key={side} className="flex items-center gap-2">
                        <span className="text-[11px] text-gray-200 font-medium w-14 flex-shrink-0">{label}</span>
                        <div className="grid grid-cols-3 gap-1.5 flex-1">
                          {GESTURE_ACTIONS.map(act => (
                            <button
                              key={act.id}
                              onClick={() => {
                                const updated = setGestureSettings({ [side]: act.id });
                                setGestureCfgState(updated);
                              }}
                              className={`py-1.5 rounded-lg text-[11px] text-center transition ${
                                gestureCfg[side] === act.id
                                  ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                                  : 'bg-slate-800 hover:bg-slate-700 text-gray-200 border border-white/10 font-medium'
                              }`}
                            >
                              {act.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                    <span className="text-[9px] text-gray-500">↑ Swipe up to increase, swipe down to decrease; takes effect after restart in browser/desktop environments without effect</span>
                  </div>

                  {/* 5. Auto Refill Floating Windows */}
                  <div className="flex items-center justify-between pt-2 border-t border-white/15">
                    <span className="text-[11px] text-gray-200 font-medium">🪟 关窗后自动补充新窗</span>
                    <button
                      onClick={() => {
                        const nextVal = !autoRefillFloatingWindows;
                        if (onToggleAutoRefill) onToggleAutoRefill(nextVal);
                        const updated = setPlaybackDefaults({ autoRefill: nextVal });
                        setPlaybackDefaultsState(updated);
                      }}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold transition ${
                        autoRefillFloatingWindows
                          ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-gray-400 hover:text-white border border-white/15'
                      }`}
                    >
                      {autoRefillFloatingWindows ? '已开启' : '已关闭'}
                    </button>
                  </div>

                  {/* 5.5 原画直推失败自动回退转码（关闭后直推失败停在错误诊断面板，不静默跳档） */}
                  <div className="flex items-center justify-between pt-2 border-t border-white/10">
                    <div className="flex flex-col">
                      <span className="text-[11px] text-gray-200 font-medium">⚠️ 原画直推失败自动回退转码</span>
                      <span className="text-[9px] text-gray-400">浏览器解不动源编码（如 HEVC/DTS）时自动跳 4M 转码并弹提示；关闭则停在错误面板由你手动选档</span>
                    </div>
                    <button
                      onClick={() => {
                        const nextVal = playbackDefaults.autoDirectFallback === false;
                        const updated = setPlaybackDefaults({ autoDirectFallback: nextVal });
                        setPlaybackDefaultsState(updated);
                      }}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold transition ${
                        playbackDefaults.autoDirectFallback === false
                          ? 'bg-slate-800 hover:bg-slate-700 text-gray-400 hover:text-white border border-white/15'
                          : 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                      }`}
                    >
                      {playbackDefaults.autoDirectFallback === false ? '已关闭' : '已开启'}
                    </button>
                  </div>

                  {/* 6. Patrol Mode (霓虹巡更轮播) */}
                  <div className="flex flex-col gap-1.5 pt-1 border-t border-white/10">
                    <div className="flex items-center justify-between">
                      <div className="flex flex-col">
                        <span className="text-[11px] text-cyan-300 font-bold">🚨 霓虹多窗巡更轮巡</span>
                        <span className="text-[9px] text-gray-400">浮窗按设定秒数自动轮换换片，打造多屏监控看板</span>
                      </div>
                      <button
                        onClick={() => {
                          const nextVal = !playbackDefaults.patrolMode;
                          const updated = setPlaybackDefaults({ patrolMode: nextVal });
                          setPlaybackDefaultsState(updated);
                        }}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold transition ${
                          playbackDefaults.patrolMode
                            ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                            : 'bg-slate-800 hover:bg-slate-700 text-gray-400 hover:text-white border border-white/15'
                        }`}
                      >
                        {playbackDefaults.patrolMode ? '已开启' : '已关闭'}
                      </button>
                    </div>
                    {playbackDefaults.patrolMode && (
                      <div className="grid grid-cols-4 gap-1 pt-0.5">
                        {PATROL_INTERVALS.map(sec => (
                          <button
                            key={sec}
                            onClick={() => {
                              const updated = setPlaybackDefaults({ patrolIntervalSeconds: sec });
                              setPlaybackDefaultsState(updated);
                            }}
                            className={`py-1 rounded text-[10px] font-mono font-bold text-center transition ${
                              (playbackDefaults.patrolIntervalSeconds || 45) === sec
                                ? 'bg-cyan-400 text-slate-950 shadow-sm'
                                : 'bg-slate-800 text-gray-300 hover:bg-slate-700'
                            }`}
                          >
                            {sec}秒
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 7. Media Stacking Toggle */}
                  <div className="flex items-center justify-between pt-1 border-t border-white/10">
                    <div className="flex flex-col">
                      <span className="text-[11px] text-gray-200 font-medium">📦 自制切片智能聚合</span>
                      <span className="text-[9px] text-gray-500">将 part1/part2 等切片合并为单张卡片</span>
                    </div>
                    <button
                      onClick={() => {
                        const nextVal = !enableStacking;
                        setEnableStacking(nextVal);
                        localStorage.setItem('jf_enable_media_stacking', String(nextVal));
                      }}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold transition ${
                        enableStacking
                          ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-gray-400 hover:text-white border border-white/15'
                      }`}
                    >
                      {enableStacking ? '已开启' : '已关闭'}
                    </button>
                  </div>
                </div>,
                document.body
              )}
            </div>

            {/* Server Switch / Logout（替换原 Suite 按钮） */}
            <ServerSwitchMenu onLogout={onLogout} />
          </div>
        </div>

        {/* Row 2: Secondary Sub-Tabs + 视图布局切换（桌面端平铺，手机端收拢为下拉菜单） */}
        {isMobileViewport ? (
          <div className="flex items-center justify-between gap-2 border-t border-white/5 pt-1.5 text-xs min-w-0">
            {/* 手机端：子标签页下拉菜单 */}
            <div className="relative flex-1 min-w-0">
              {(() => {
                const currentTab = SUB_TABS.find(t => t.id === activeSubTab) || SUB_TABS[0];
                const Icon = currentTab.icon;
                const isDup = activeSubTab === 'duplicates';
                const isHealth = activeSubTab === 'health';
                return (
                  <button
                    onClick={() => setShowMobileSubTabMenu(prev => !prev)}
                    className="w-full flex items-center justify-between gap-1.5 px-3 py-1.5 rounded-xl bg-black/50 hover:bg-white/10 border border-white/10 text-xs font-bold text-gray-200 shadow-sm transition"
                  >
                    <div className="flex items-center gap-1.5 min-w-0 truncate">
                      <Icon size={13} className={isDup || isHealth ? 'text-red-400' : 'text-cyan-400'} />
                      <span className="truncate">{currentTab.label}</span>
                      {isDup && duplicateCount > 0 && (
                        <span className="px-1 py-0.2 rounded-full bg-red-500 text-[9px] text-white font-mono">
                          {duplicateCount}
                        </span>
                      )}
                      {isHealth && brokenCount > 0 && (
                        <span className="px-1 py-0.2 rounded-full bg-red-500 text-[9px] text-white font-mono">
                          {brokenCount}
                        </span>
                      )}
                    </div>
                    <ChevronDown size={13} className={`text-gray-400 transition-transform ${showMobileSubTabMenu ? 'rotate-180' : ''}`} />
                  </button>
                );
              })()}

              {showMobileSubTabMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowMobileSubTabMenu(false)} />
                  <div
                    className="absolute left-0 top-[calc(100%+6px)] z-50 w-56 bg-[#0d131f] border-2 border-cyan-400/60 rounded-2xl p-2 shadow-[0_20px_60px_rgba(0,0,0,0.95)] flex flex-col gap-1 text-xs animate-in fade-in zoom-in-95 duration-100 max-h-[70vh] overflow-y-auto"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="px-2 py-1 text-[10px] font-bold text-gray-400 border-b border-white/10 mb-0.5">
                      切换子标签页
                    </div>
                    {SUB_TABS.map(tab => {
                      const Icon = tab.icon;
                      const active = activeSubTab === tab.id;
                      const isTabDup = tab.id === 'duplicates';
                      const isTabHealth = tab.id === 'health';
                      return (
                        <button
                          key={tab.id}
                          onClick={() => {
                            handleSubTabChange(tab.id);
                            setShowMobileSubTabMenu(false);
                          }}
                          className={`flex items-center justify-between px-2.5 py-1.5 rounded-xl text-left transition ${
                            active
                              ? 'bg-cyan-400 text-slate-950 font-bold shadow-md shadow-cyan-400/30'
                              : 'text-gray-300 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <Icon size={13} className={active ? 'text-slate-950' : 'text-cyan-400'} />
                            <span>{tab.label}</span>
                          </div>
                          {isTabDup && duplicateCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-[10px] text-white font-mono">
                              {duplicateCount}
                            </span>
                          )}
                          {isTabHealth && brokenCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-[10px] text-white font-mono">
                              {brokenCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* 手机端：视图排版与列数下拉菜单 */}
            <div className="relative flex-shrink-0">
              <button
                onClick={() => setShowMobileLayoutMenu(prev => !prev)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/50 hover:bg-white/10 border border-white/10 text-xs font-bold text-gray-200 shadow-sm transition"
                title="视图与排版选项"
              >
                <LayoutGrid size={13} className="text-cyan-400" />
                <span>{effectiveGridColumns}列 · {viewLayout === 'poster' ? '海报' : viewLayout === 'backdrop' ? '剧照' : '列表'}</span>
                <ChevronDown size={12} className={`text-gray-400 transition-transform ${showMobileLayoutMenu ? 'rotate-180' : ''}`} />
              </button>

              {showMobileLayoutMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowMobileLayoutMenu(false)} />
                  <div
                    className="absolute right-0 top-[calc(100%+6px)] z-50 w-64 bg-[#0d131f] border-2 border-cyan-400/60 rounded-2xl p-3 shadow-[0_20px_60px_rgba(0,0,0,0.95)] flex flex-col gap-3 text-xs animate-in fade-in zoom-in-95 duration-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* 视图布局 */}
                    {['items', 'duplicates'].includes(activeSubTab) && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[10px] text-cyan-300 font-bold">视图布局</span>
                        <div className="grid grid-cols-3 gap-1">
                          {[
                            { id: 'poster', label: '海报 (2:3)', icon: LayoutGrid },
                            { id: 'backdrop', label: '剧照 (16:9)', icon: Grid },
                            { id: 'list', label: '列表', icon: List }
                          ].map(l => (
                            <button
                              key={l.id}
                              onClick={() => {
                                setViewLayout(l.id);
                                setShowMobileLayoutMenu(false);
                              }}
                              className={`py-2 px-1 rounded-lg text-center flex flex-col items-center gap-1 transition ${
                                viewLayout === l.id
                                  ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-md shadow-cyan-400/40'
                                  : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                              }`}
                            >
                              <l.icon size={14} />
                              <span className="text-[10px]">{l.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 每行列数 */}
                    {showColumnsSlider && (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-cyan-300 font-bold">每行显示列数</span>
                          <span className="text-[11px] font-mono text-cyan-400 font-bold">{effectiveGridColumns} 列</span>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {[1, 2, 3, 4].map(cols => (
                            <button
                              key={cols}
                              onClick={() => {
                                if (isMediaGridTab) handleGridColumnsChange(cols);
                                else handleSecondaryGridColumnsChange(cols);
                                setShowMobileLayoutMenu(false);
                              }}
                              className={`py-1.5 rounded-lg text-xs font-bold text-center transition ${
                                effectiveGridColumns === cols
                                  ? 'bg-cyan-400 text-slate-950 shadow-md shadow-cyan-400/30'
                                  : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                              }`}
                            >
                              {cols}列
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 border-t border-white/5 pt-2 text-xs min-w-0">
            <div className="flex items-center gap-1 overflow-x-auto flex-1 min-w-0 no-scrollbar">
              {SUB_TABS.map(tab => {
                const Icon = tab.icon;
                const isDup = tab.id === 'duplicates';
                const isHealth = tab.id === 'health';
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleSubTabChange(tab.id)}
                    className={`flex items-center gap-1 px-2 py-1 sm:px-2.5 rounded-lg font-medium transition flex-shrink-0 text-xs ${
                      activeSubTab === tab.id
                        ? (isDup || isHealth) ? 'bg-red-600/90 text-white shadow' : 'bg-slate-800 text-cyan-300 shadow'
                        : (isDup && duplicateCount > 0) || (isHealth && brokenCount > 0) ? 'text-red-400 hover:bg-red-950/40' : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    <Icon size={12} />
                    <span>{tab.label}</span>
                    {isDup && duplicateCount > 0 && (
                      <span className="px-1 py-0.5 rounded-full bg-red-500 text-[9px] text-white">
                        {duplicateCount}
                      </span>
                    )}
                    {isHealth && brokenCount > 0 && (
                      <span className="px-1 py-0.5 rounded-full bg-red-500 text-[9px] text-white">
                        {brokenCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
              {/* 每行列数滑块（当前网格视图，按标签页独立记忆） */}
              {showColumnsSlider && (
                <div className="flex items-center gap-1.5 bg-black/50 px-2 py-1 rounded-xl border border-white/10 text-xs text-gray-300 flex-shrink-0">
                  <SlidersHorizontal size={12} className="text-cyan-400 flex-shrink-0" />
                  <input
                    type="range"
                    min={1}
                    max={12}
                    step={1}
                    value={effectiveGridColumns}
                    onChange={(e) => isMediaGridTab ? handleGridColumnsChange(e.target.value) : handleSecondaryGridColumnsChange(e.target.value)}
                    className="w-14 sm:w-20 accent-cyan-400 h-1.5 bg-white/20 rounded-lg cursor-pointer appearance-none"
                    title={`拖拽滑块调整当前视图每行数量 (当前: ${effectiveGridColumns} 列)`}
                  />
                  <span className="text-[10px] font-mono text-cyan-300 font-bold min-w-[24px] text-right">
                    {effectiveGridColumns}列
                  </span>
                </div>
              )}

              {/* 视图布局切换：海报 / 剧照缩略图 / 列表（影片/查重视图） */}
              {['items', 'duplicates'].includes(activeSubTab) && (
                <div className="flex items-center bg-black/50 p-0.5 rounded-xl border border-white/10 gap-0.5 flex-shrink-0">
                  <button
                    onClick={() => setViewLayout('poster')}
                    className={`p-1.5 rounded-lg transition ${
                      viewLayout === 'poster' ? 'bg-slate-700 text-cyan-300 shadow' : 'text-gray-400 hover:text-white'
                    }`}
                    title="海报网格 (2:3)"
                  >
                    <LayoutGrid size={13} />
                  </button>

                  <button
                    onClick={() => setViewLayout('backdrop')}
                    className={`p-1.5 rounded-lg transition ${
                      viewLayout === 'backdrop' ? 'bg-slate-700 text-cyan-300 shadow' : 'text-gray-400 hover:text-white'
                    }`}
                    title="剧照缩略图网格 (16:9)"
                  >
                    <Grid size={13} />
                  </button>

                  <button
                    onClick={() => setViewLayout('list')}
                    className={`p-1.5 rounded-lg transition ${
                      viewLayout === 'list' ? 'bg-slate-700 text-cyan-300 shadow' : 'text-gray-400 hover:text-white'
                    }`}
                    title="列表视图"
                  >
                    <List size={13} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Row 2/3: Search, Filters & Sorting Bar: Auto-resizing Search Bar tiling smoothly */}
        <div className="flex items-center gap-1.5 sm:gap-2 text-xs pt-0.5 min-w-0 flex-nowrap overflow-x-auto no-scrollbar">
          {/* Auto-expanding Search Input / 固定演员块 */}
          <div className="relative flex-1 min-w-[120px] sm:min-w-[180px] max-w-full sm:max-w-md flex-shrink">
            {actorFilter ? (
              <div className="flex items-center gap-1.5 min-h-[28px] px-2 py-1 rounded-xl bg-cyan-500/10 border border-cyan-500/40 text-cyan-200">
                <Users size={12} className="flex-shrink-0 text-cyan-300" />
                <span className="text-[9px] uppercase tracking-wide text-cyan-400/80 flex-shrink-0">演员</span>
                <span className="truncate text-xs font-semibold">
                  {Array.isArray(actorFilter)
                    ? (actorFilter.length === 1
                        ? actorFilter[0]?.Name
                        : `已选 ${actorFilter.length} 位：${actorFilter.slice(0, 2).map(a => a.Name).join('、')}${actorFilter.length > 2 ? '…' : ''}`)
                    : actorFilter.Name}
                </span>
                <button
                  onClick={() => onClearActorFilter?.()}
                  className="ml-auto p-0.5 rounded text-cyan-300/80 hover:text-white hover:bg-white/10 transition flex-shrink-0"
                  title="清除演员筛选"
                >
                  <X size={11} />
                </button>
              </div>
            ) : (
              <>
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchKeyword}
                  onChange={(e) => onSearchChange(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  onFocus={() => { if (actorSuggestions.length > 0) setSuggestOpen(true); }}
                  onBlur={() => setTimeout(() => setSuggestOpen(false), 120)}
                  placeholder="搜索视频 / 演员..."
                  className="w-full pl-7 sm:pl-8 pr-6 py-1 sm:py-1.5 rounded-xl bg-black/50 border border-white/10 text-white text-xs placeholder-gray-500 focus:outline-none focus:border-cyan-400 focus:bg-black/80 transition"
                />
                {searchKeyword && (
                  <button
                    onClick={() => { onSearchChange(''); setSuggestOpen(false); }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition"
                  >
                    <X size={11} />
                  </button>
                )}
              </>
            )}
          </div>

          {/* 演员联想浮层：portal 到 body，避免被工具栏 overflow 裁切 */}
          {!actorFilter && suggestOpen && suggestRect && actorSuggestions.length > 0 && createPortal(
            <div
              className="fixed z-[9999] max-h-64 overflow-y-auto rounded-xl border border-white/10 bg-[#0d131f]/95 bg-clip-padding p-1 shadow-2xl backdrop-blur-md"
              style={{ left: suggestRect.left, top: suggestRect.top, width: suggestRect.width }}
            >
              {actorSuggestions.map((p, idx) => {
                const avatar = p.ImageTags?.Primary
                  ? jellyfin.getImageUrl(p.Id, p.ImageTags.Primary, 'Primary', 80, 85)
                  : '';
                return (
                  <button
                    key={p.Id}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyActorSuggestion(p)}
                    className={`w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                      idx === suggestIndex ? 'bg-cyan-500/20 text-cyan-200' : 'text-gray-300 hover:bg-white/5'
                    }`}
                  >
                    <span className="w-7 h-7 rounded-full overflow-hidden bg-black/60 border border-white/10 flex-shrink-0">
                      {avatar ? (
                        <img src={avatar} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <span className="w-full h-full flex items-center justify-center text-gray-500"><Users size={13} /></span>
                      )}
                    </span>
                    <span className="truncate text-xs font-medium">{p.Name}</span>
                    <span className="ml-auto text-[10px] text-gray-500 flex-shrink-0">演员</span>
                  </button>
                );
              })}
            </div>,
            document.body
          )}

          {/* 手机端：筛选下拉菜单（桌面端隐藏，防止按钮过多溢出） */}
          {isPhoneLike ? (
            <div className="relative flex-shrink-0">
              <button
                ref={mobileFilterBtnRef}
                onClick={toggleMobileFilterMenu}
                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition ${
                  hasActiveMobileFilters
                    ? 'bg-cyan-500/30 border-cyan-400/60 text-cyan-300 shadow-sm shadow-cyan-500/30'
                    : 'bg-black/40 border-white/10 text-gray-300 hover:text-cyan-300'
                }`}
                title="筛选"
              >
                <SlidersHorizontal size={12} />
                <span>筛选</span>
                {hasActiveMobileFilters && (
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                )}
              </button>

              {showMobileFilterMenu && createPortal(
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setShowMobileFilterMenu(false)}
                  />
                  <div
                    className="fixed left-0 right-0 mx-auto z-50 w-[88vw] max-w-[270px] bg-[#0d131f] border-2 border-cyan-400/60 rounded-2xl p-2.5 shadow-[0_20px_60px_rgba(0,0,0,0.95)] flex flex-col gap-2 text-xs animate-in fade-in duration-100 max-h-[75vh] overflow-y-auto"
                    style={{ top: mobileFilterMenuTop }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between border-b border-white/15 pb-1.5">
                      <span className="font-bold text-white text-xs flex items-center gap-1.5">
                        <SlidersHorizontal size={12} className="text-cyan-400" />
                        筛选选项
                      </span>
                      <button
                        onClick={() => setShowMobileFilterMenu(false)}
                        className="p-1 rounded-full text-gray-400 hover:text-white hover:bg-white/10 transition"
                      >
                        <X size={12} />
                      </button>
                    </div>

                    {/* 播放状态 */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[9px] text-cyan-300 font-bold">播放状态</span>
                      <div className="grid grid-cols-3 gap-1">
                        {STATUS_OPTIONS.map(f => {
                          const active = (statusFilter || 'all') === f.id;
                          return (
                            <button
                              key={f.id}
                              onClick={() => onStatusFilterChange(active && f.id !== 'all' ? 'all' : f.id)}
                              className={`py-1 rounded-md text-[10px] text-center transition ${
                                active
                                  ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm shadow-cyan-400/40'
                                  : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                              }`}
                            >
                              {f.label.replace(/^[^\u4e00-\u9fa5A-Za-z]+/, '')}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 收藏筛选 */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[9px] text-cyan-300 font-bold">收藏</span>
                      <div className="grid grid-cols-3 gap-1">
                        {[
                          { id: 'all', label: '全部' },
                          { id: 'favorite', label: '最爱' },
                          { id: 'not_favorite', label: '非最爱' }
                        ].map(opt => {
                          const active =
                            (opt.id === 'all' && favoriteFilter === 'all') ||
                            (opt.id === 'favorite' && favoriteFilter === 'favorite') ||
                            (opt.id === 'not_favorite' && favoriteFilter === 'not_favorite');
                          return (
                            <button
                              key={opt.id}
                              onClick={() => setFavoriteFilter(opt.id)}
                              className={`py-1 rounded-md text-[10px] text-center transition ${
                                active
                                  ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm shadow-cyan-400/40'
                                  : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 播放次数 */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[9px] text-cyan-300 font-bold">播放次数</span>
                      <div className="grid grid-cols-3 gap-1">
                        {PLAY_COUNT_OPTIONS.map(opt => {
                          const active = playCountFilter === opt.id;
                          return (
                            <button
                              key={opt.id}
                              onClick={() => setPlayCountFilter(active ? 'all' : opt.id)}
                              className={`py-1 rounded-md text-[10px] text-center transition ${
                                active
                                  ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm shadow-cyan-400/40'
                                  : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 标签筛选（角标 L/C/U/Raw/AV1，三态：点一下 有 → 非 → 清除） */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[9px] text-cyan-300 font-bold flex items-center justify-between">
                        <span>标签（有 → 非 → 清除，多选交集）</span>
                        {badgeFilterCount > 0 && (
                          <button
                            onClick={() => setBadgeFilter({})}
                            className="text-[9px] text-gray-400 hover:text-white font-normal"
                          >
                            清空
                          </button>
                        )}
                      </span>
                      <div className="grid grid-cols-5 gap-1">
                        {BADGE_FILTER_OPTIONS.map(opt => {
                          const mode = badgeFilter[opt.key];
                          return (
                            <button
                              key={opt.key}
                              onClick={() => cycleBadgeFilter(opt.key)}
                              title={badgeFilterTitle(opt, mode)}
                              className={`py-1 rounded-md text-[10px] text-center transition ${
                                mode === 'yes'
                                  ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm shadow-cyan-400/40'
                                  : mode === 'no'
                                    ? 'bg-amber-400 text-slate-950 font-extrabold shadow-sm shadow-amber-400/40'
                                    : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                              }`}
                            >
                              {badgeFilterLabel(opt, mode)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 仅显示重复影片 */}
                    <div className="flex items-center justify-between pt-1 border-t border-white/10">
                      <span className="text-[10px] text-gray-200 font-medium flex items-center gap-1">
                        <Layers size={10} className="text-red-400" />
                        <span>仅重复影片</span>
                      </span>
                      <button
                        onClick={() => setShowDuplicatesOnly(prev => !prev)}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition ${
                          showDuplicatesOnly
                            ? 'bg-red-600 text-white shadow'
                            : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                        }`}
                      >
                        {showDuplicatesOnly ? `开启(${duplicateCount})` : '关闭'}
                      </button>
                    </div>

                    {/* 按本地缓存状态筛选（桌面壳，可多选）；圆点颜色与卡片上的标记对应 */}
                    {HAS_CACHE_BRIDGE && (
                      <div className="flex flex-col gap-1">
                        <span className="text-[9px] text-cyan-300 font-bold flex items-center justify-between">
                          <span>本地缓存（可多选）</span>
                          {cacheFilter.length > 0 && (
                            <button
                              onClick={() => setCacheFilter([])}
                              className="text-[9px] text-gray-400 hover:text-white font-normal"
                            >
                              清空
                            </button>
                          )}
                        </span>
                        <div className="grid grid-cols-4 gap-1">
                          {CACHE_STATES.map(opt => {
                            const active = cacheFilter.includes(opt.id);
                            return (
                              <button
                                key={opt.id}
                                onClick={() => toggleCacheFilter(opt.id)}
                                title={`${opt.title}（可多选；再次点击取消）`}
                                className={`py-1 rounded-md text-[10px] text-center transition flex items-center justify-center gap-1 ${
                                  active
                                    ? 'bg-cyan-400 text-slate-950 font-extrabold shadow-sm shadow-cyan-400/40'
                                    : 'bg-slate-800 text-gray-300 hover:bg-slate-700 border border-white/10'
                                }`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${opt.dot}`} />
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              , document.body)}
            </div>
          ) : (
            <div className="flex items-center bg-black/40 p-0.5 rounded-xl border border-white/5 gap-0.5 sm:gap-1 overflow-x-auto flex-shrink-0">
              {/* Status (Mutually Exclusive: 全部 / 未播完 / 已播) */}
              <div className="flex items-center gap-0.5">
                {STATUS_OPTIONS.map(f => {
                  const active = (statusFilter || 'all') === f.id;
                  return (
                    <button
                      key={f.id}
                      onClick={() => onStatusFilterChange(active && f.id !== 'all' ? 'all' : f.id)}
                      className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs ${
                        active
                          ? 'bg-slate-700 text-cyan-300 font-medium shadow'
                          : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>

              <div className="h-3.5 w-px bg-white/10 mx-0.5 flex-shrink-0" />

              {/* Favorites Filter (Mutually Exclusive Pair: 最爱 / 非最爱) */}
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() => setFavoriteFilter(prev => prev === 'favorite' ? 'all' : 'favorite')}
                  className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs flex items-center gap-1 ${
                    favoriteFilter === 'favorite'
                      ? 'bg-amber-500/25 border border-amber-500/40 text-amber-300 font-medium shadow'
                      : 'text-gray-400 hover:text-amber-300'
                  }`}
                  title="只看最爱视频"
                >
                  <Star size={11} className={favoriteFilter === 'favorite' ? 'fill-amber-400 text-amber-400' : ''} />
                  <span>最爱</span>
                </button>
                <button
                  onClick={() => setFavoriteFilter(prev => prev === 'not_favorite' ? 'all' : 'not_favorite')}
                  className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs flex items-center gap-1 ${
                    favoriteFilter === 'not_favorite'
                      ? 'bg-slate-700 text-cyan-300 font-medium shadow'
                      : 'text-gray-400 hover:text-white'
                  }`}
                  title="只看非最爱视频"
                >
                  <span>非最爱</span>
                </button>
              </div>

              <div className="h-3.5 w-px bg-white/10 mx-0.5 flex-shrink-0" />

              {/* Play Count Filter */}
              <div className="flex items-center gap-0.5">
                {PLAY_COUNT_OPTIONS.map(opt => {
                  const active = playCountFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => setPlayCountFilter(active ? 'all' : opt.id)}
                      className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs ${
                        active
                          ? 'bg-slate-700 text-cyan-300 font-medium shadow'
                          : 'text-gray-400 hover:text-white'
                      }`}
                      title={opt.title}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="h-3.5 w-px bg-white/10 mx-0.5 flex-shrink-0" />

              {/* 仅显示重复影片 (U4) */}
              <button
                onClick={() => setShowDuplicatesOnly(prev => !prev)}
                className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs flex items-center gap-1 ${
                  showDuplicatesOnly
                    ? 'bg-red-600/90 text-white font-bold shadow'
                    : duplicateCount > 0
                      ? 'text-red-400 hover:text-red-300'
                      : 'text-gray-400 hover:text-white'
                }`}
                title={showDuplicatesOnly ? '取消仅显示重复影片' : `仅在当前列表中显示重复影片 (${duplicateCount} 部)`}
              >
                <Layers size={11} />
                <span>仅重复</span>
                {showDuplicatesOnly && duplicateCount > 0 && (
                  <span className="px-1 py-0.5 rounded-full bg-red-500 text-[9px] text-white font-mono">
                    {duplicateCount}
                  </span>
                )}
              </button>

              <div className="h-3.5 w-px bg-white/10 mx-0.5 flex-shrink-0" />

              {/* 角标标签筛选（三态：点一下 有 → 非 → 清除；多个标签取交集） */}
              <div className="flex items-center gap-0.5">
                {BADGE_FILTER_OPTIONS.map(opt => {
                  const mode = badgeFilter[opt.key];
                  return (
                    <button
                      key={opt.key}
                      onClick={() => cycleBadgeFilter(opt.key)}
                      className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs font-mono ${
                        BADGE_MODE_CLASS[mode] || 'text-gray-400 hover:text-white'
                      }`}
                      title={badgeFilterTitle(opt, mode)}
                    >
                      {badgeFilterLabel(opt, mode)}
                    </button>
                  );
                })}
                {badgeFilterCount > 0 && (
                  <button
                    onClick={() => setBadgeFilter({})}
                    className="px-1 py-1 rounded-lg text-gray-500 hover:text-white transition flex-shrink-0"
                    title="清空标签筛选"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>

              {/* 按本地缓存状态筛选（桌面壳；非壳环境无此缓存，入口不出现；可多选）；圆点颜色与卡片上的标记对应 */}
              {HAS_CACHE_BRIDGE && (
                <>
                  <div className="h-3.5 w-px bg-white/10 mx-0.5 flex-shrink-0" />
                  <div className="flex items-center gap-0.5">
                    {CACHE_STATES.map(opt => {
                      const active = cacheFilter.includes(opt.id);
                      return (
                        <button
                          key={opt.id}
                          onClick={() => toggleCacheFilter(opt.id)}
                          className={`px-1.5 sm:px-2 py-1 rounded-lg transition flex-shrink-0 text-xs flex items-center gap-1 ${
                            active
                              ? 'bg-slate-700 text-white font-bold shadow'
                              : 'text-gray-400 hover:text-white'
                          }`}
                          title={`${opt.title}（可多选；再次点击取消）`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${opt.dot}`} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                    {cacheFilter.length > 0 && (
                      <button
                        onClick={() => setCacheFilter([])}
                        className="px-1 py-1 rounded-lg text-gray-500 hover:text-white transition flex-shrink-0"
                        title="清空缓存筛选"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Active Filter Chips（类型 / 年份 / 字母索引） */}
          {(selectedGenre || selectedYear || selectedLetter) && (
            <div className="flex items-center gap-1 flex-shrink-0">
              {selectedGenre && (
                <button
                  onClick={() => onSelectGenre('')}
                  className="flex items-center gap-1 px-2 py-1 rounded-xl bg-cyan-950/60 border border-cyan-500/40 text-cyan-300 text-xs font-medium hover:bg-cyan-900/60 transition"
                  title="清除类型筛选"
                >
                  <Tag size={10} />
                  <span>{selectedGenre}</span>
                  <X size={11} />
                </button>
              )}
              {selectedYear && (
                <button
                  onClick={() => onSelectYear('')}
                  className="flex items-center gap-1 px-2 py-1 rounded-xl bg-cyan-950/60 border border-cyan-500/40 text-cyan-300 text-xs font-medium hover:bg-cyan-900/60 transition"
                  title="清除年份筛选"
                >
                  <Calendar size={10} />
                  <span className="font-mono">{selectedYear}</span>
                  <X size={11} />
                </button>
              )}
              {selectedLetter && (
                <button
                  onClick={() => onSelectLetter('')}
                  className="flex items-center gap-1 px-2 py-1 rounded-xl bg-cyan-950/60 border border-cyan-500/40 text-cyan-300 text-xs font-medium hover:bg-cyan-900/60 transition"
                  title="清除字母索引"
                >
                  <span className="font-mono font-bold">{selectedLetter}</span>
                  <X size={11} />
                </button>
              )}
            </div>
          )}

          {/* Refresh Library（手机端图标按钮，桌面带文字——此前 hidden md:flex
              把手机/安卓壳整个藏掉了） */}
          <button
            onClick={() => {
              clearActorCaches();
              setActorRefreshKey(v => v + 1);
              onRefreshLibrary?.();
            }}
            disabled={isRefreshing}
            className="flex px-2 md:px-2.5 py-1.5 rounded-xl bg-black/40 hover:bg-white/10 border border-white/5 text-gray-300 hover:text-cyan-300 transition disabled:opacity-50 items-center gap-1.5 text-xs font-medium flex-shrink-0"
            title="扫描媒体库 & 刷新元数据"
          >
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin text-cyan-400' : 'text-cyan-400'} />
            <span className="hidden md:inline">{isRefreshing ? '扫描中...' : '刷新'}</span>
          </button>
          {/* Filtered Total Count Badge */}
          <div 
            className="flex items-center gap-1 px-2 py-1 rounded-xl bg-cyan-950/40 border border-cyan-500/30 text-cyan-300 text-xs font-mono font-bold flex-shrink-0"
            title={`当前筛选: ${displayItems.length} 部`}
          >
            <Film size={11} className="text-cyan-400 flex-shrink-0" />
            <span>{displayItems.length}部</span>
          </div>

          {/* Sort Selector */}
          <div className="flex items-center gap-1 bg-black/40 px-1.5 sm:px-2 py-1 rounded-xl border border-white/5 text-gray-300 text-xs flex-shrink-0">
            <ArrowUpDown size={11} className="text-cyan-400" />
            <select
              value={sortMethod}
              onChange={(e) => onSortMethodChange(e.target.value)}
              className="bg-transparent text-gray-200 focus:outline-none cursor-pointer pr-1"
            >
              {SORT_OPTIONS.map(opt => (
                <option key={opt.id} value={opt.id} className="bg-slate-900 text-white">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

        </div>
      </div>

      {/* Main Content Viewport with Infinite Progressive Loading */}
      <div
        ref={gridScrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-1.5 sm:p-2.5 pb-24 md:pb-20"
      >
        {/* 电视剧子页面：保留顶部导航（一级/二级标签、布局切换），仅接管内容区 */}
        {seriesPageItem ? (
          <SeriesPage
            series={seriesPageItem}
            viewLayout={viewLayout}
            isMobileViewport={isMobileViewport}
            onBack={() => setSeriesPageItem(null)}
            onPlay={onPlaySingleItem}
            onOpenDetail={onOpenDetail}
            onToggleFavorite={handleToggleFavorite}
            onTogglePlayed={handleTogglePlayed}
            onRefreshMetadata={handleRefreshMetadata}
            onDelete={handleDelete}
            onUpdateItem={onUpdateItem}
            onOpenActionSheet={(it) => setActionSheetItem(it)}
            renderEpisodeCard={(ep) => (
              <MediaCard
                key={ep.Id}
                cacheState={cacheStateFor(ep.Id)}
                item={ep.IndexNumber ? { ...ep, Name: `第${ep.IndexNumber}集 ${ep.Name || ''}` } : ep}
                viewLayout={viewLayout}
                isMobileViewport={isMobileViewport}
                belowFloatingWindows={hasFloatingWindows}
                miniState={(miniWindows || []).find(w => w.item.Id === seriesPageItem.Id) ? { open: true, paused: !!miniWindows.find(w => w.item.Id === seriesPageItem.Id).cardPaused } : null}
                onOpenMiniWindow={onOpenMiniWindow}
                onCloseMiniWindow={onCloseMiniWindow}
                onToggleMiniPause={onToggleMiniPause}
                onPlay={onPlaySingleItem}
                onToggleFavorite={handleToggleFavorite}
                onTogglePlayed={handleTogglePlayed}
                onOpenDetail={onOpenDetail}
                onRefreshMetadata={handleRefreshMetadata}
                onDelete={handleDelete}
                onUpdateItem={onUpdateItem}
                onOpenActionSheet={(it) => setActionSheetItem(it)}
              />
            )}
          />
        ) : (
          <>
        {/* A-Z 字母索引（仅影片视图；手机版隐藏——用处不大还占屏） */}
        {activeSubTab === 'items' && !isPhoneLike && (
          <div className="flex items-center gap-0.5 flex-wrap mb-2.5 sm:mb-3 bg-black/30 border border-white/5 rounded-xl px-1.5 py-1">
            <button
              onClick={() => onSelectLetter && onSelectLetter('')}
              className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold transition flex-shrink-0 ${
                !selectedLetter ? 'bg-slate-700 text-cyan-300' : 'text-gray-400 hover:text-white'
              }`}
              title="全部 (清除字母索引)"
            >
              全部
            </button>
            {LETTER_INDEXES.map(letter => {
              const active = selectedLetter === letter;
              return (
                <button
                  key={letter}
                  onClick={() => onSelectLetter && onSelectLetter(active ? '' : letter)}
                  className={`w-6 h-5 rounded-md text-[10px] font-mono font-bold transition flex-shrink-0 ${
                    active
                      ? 'bg-jf-accent text-slate-950 shadow'
                      : 'text-gray-400 hover:text-cyan-300 hover:bg-white/10'
                  }`}
                >
                  {letter}
                </button>
              );
            })}
          </div>
        )}

        {/* SUB-VIEW 0: Folder Browser（原始文件夹目录树逐层浏览） */}
        {activeSubTab === 'folder' && (
          <div className="flex flex-col gap-3">
            {/* 面包屑导航栏 */}
            <div className="flex items-center justify-between gap-2 p-2 px-3 rounded-xl bg-slate-900/60 border border-white/10 text-xs">
              <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
                <button
                  onClick={() => {
                    if (selectedViewId && selectedViewId !== 'all') {
                      const root = userViews.find(v => v.Id === selectedViewId);
                      setFolderPathStack([{ id: selectedViewId, name: root?.Name || '根目录' }]);
                    } else {
                      setFolderPathStack([]);
                    }
                  }}
                  className="flex items-center gap-1 text-cyan-400 hover:text-cyan-300 font-bold"
                >
                  <Folder size={14} />
                  <span>{selectedViewId && selectedViewId !== 'all' ? (userViews.find(v => v.Id === selectedViewId)?.Name || '媒体库根目录') : '全部媒体库'}</span>
                </button>

                {folderPathStack.map((node, idx) => (
                  <div key={node.id} className="flex items-center gap-1.5">
                    <ChevronRight size={12} className="text-gray-600" />
                    {idx === folderPathStack.length - 1 ? (
                      <span className="font-bold text-white truncate max-w-[200px]">{node.name}</span>
                    ) : (
                      <button
                        onClick={() => setFolderPathStack(prev => prev.slice(0, idx + 1))}
                        className="text-gray-400 hover:text-cyan-300 truncate max-w-[150px]"
                      >
                        {node.name}
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {folderPathStack.length > (selectedViewId && selectedViewId !== 'all' ? 1 : 0) && (
                <button
                  onClick={() => setFolderPathStack(prev => prev.slice(0, prev.length - 1))}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-gray-200 text-xs font-medium transition flex-shrink-0"
                >
                  <span>返回上一级</span>
                </button>
              )}
            </div>

            {/* 内容区域：加载中 / 空目录 / 目录内容 */}
            {isFolderLoading ? (
              <div className="flex items-center justify-center py-20 text-gray-500 gap-2">
                <RefreshCw size={18} className="animate-spin text-cyan-400" />
                <span>正在加载文件夹内容...</span>
              </div>
            ) : folderItems.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 py-20">
                <Folder size={48} className="text-gray-700" />
                <div className="text-sm">当前文件夹为空</div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {/* 1. 子文件夹区 */}
                {sortedFolderItems.some(it => it.IsFolder || it.Type === 'Folder' || it.Type === 'CollectionFolder') && (
                  <div className="flex flex-col gap-2">
                    <div className="text-[11px] font-bold text-gray-400 flex items-center gap-1.5">
                      <Folder size={12} className="text-cyan-400" />
                      <span>子文件夹 ({sortedFolderItems.filter(it => it.IsFolder || it.Type === 'Folder' || it.Type === 'CollectionFolder').length})</span>
                    </div>
                    <div
                      className="grid gap-0.5 sm:gap-1"
                      style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}
                    >
                      {sortedFolderItems
                        .filter(it => it.IsFolder || it.Type === 'Folder' || it.Type === 'CollectionFolder')
                        .map(folder => {
                          const folderPoster = jellyfin.getBestImageUrl(folder, { maxWidth: 300 });
                          return (
                            <div
                              key={folder.Id}
                              onClick={() => {
                                setFolderPathStack(prev => [...prev, { id: folder.Id, name: folder.Name }]);
                              }}
                              className="group flex flex-col bg-slate-900/50 hover:bg-slate-800/80 rounded-xl overflow-hidden border border-white/5 hover:border-cyan-500/40 hover:-translate-y-0.5 transition cursor-pointer shadow-lg"
                            >
                              <div className="aspect-[16/10] bg-black/60 overflow-hidden relative flex items-center justify-center">
                                {folderPoster ? (
                                  <img
                                    src={folderPoster}
                                    alt={folder.Name}
                                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                                    className="w-full h-full object-cover group-hover:scale-105 transition"
                                  />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center text-cyan-400/70 group-hover:text-cyan-300">
                                    <Folder size={38} />
                                  </div>
                                )}
                                {folder.ChildCount !== undefined && folder.ChildCount !== null && (
                                  <div className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded-full bg-black/80 backdrop-blur-md border border-white/15 text-[10px] font-mono text-cyan-300">
                                    {folder.ChildCount} 项
                                  </div>
                                )}
                              </div>
                              <div className="p-2.5 flex flex-col gap-0.5">
                                <div className="text-xs font-bold text-white truncate group-hover:text-cyan-300 transition" title={folder.Name}>
                                  {folder.Name}
                                </div>
                                <div className="text-[10px] text-gray-500">文件夹</div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* 2. 视频文件区 */}
                {sortedFolderItems.some(it => !it.IsFolder && it.Type !== 'Folder' && it.Type !== 'CollectionFolder') && (
                  <div className="flex flex-col gap-2">
                    <div className="text-[11px] font-bold text-gray-400 flex items-center gap-1.5">
                      <Film size={12} className="text-cyan-400" />
                      <span>视频文件 ({sortedFolderItems.filter(it => !it.IsFolder && it.Type !== 'Folder' && it.Type !== 'CollectionFolder').length})</span>
                    </div>
                    {viewLayout === 'list' ? (
                      <div className="flex flex-col gap-2">
                        {sortedFolderItems
                          .filter(it => !it.IsFolder && it.Type !== 'Folder' && it.Type !== 'CollectionFolder')
                          .map(file => (
                            <MediaListRow
                              key={file.Id}
                              item={file}
                              cacheState={cacheStateFor(file.Id)}
                              isDuplicate={duplicateItemIds.has(file.Id)}
                              isSelected={selectedItemIds.has(file.Id)}
                              isSelecting={isSelecting}
                              isMobileViewport={isMobileViewport}
                              onToggleSelect={handleToggleSelect}
                              onPlay={onPlaySingleItem}
                              onPlayModal={onPlayModal}
                              onPlayVr={onPlayVr}
                              onToggleFavorite={handleToggleFavorite}
                              onTogglePlayed={handleTogglePlayed}
                              onOpenDetail={onOpenDetail}
                              onOpenSeries={handleOpenSeries}
                              onOpenMetadataEditor={onOpenMetadataEditor}
                              onOpenIdentify={onOpenIdentify}
                              onRefreshMetadata={handleRefreshMetadata}
                              onDelete={handleDelete}
                              onOpenActionSheet={openActionSheet}
                            />
                          ))}
                      </div>
                    ) : (
                      <div
                        className="grid gap-0.5 sm:gap-1"
                        style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}
                      >
                        {sortedFolderItems
                          .filter(it => !it.IsFolder && it.Type !== 'Folder' && it.Type !== 'CollectionFolder')
                          .map(file => (
                            <MediaCard
                              key={file.Id}
                              item={file}
                              cacheState={cacheStateFor(file.Id)}
                              isDuplicate={duplicateItemIds.has(file.Id)}
                              viewLayout={viewLayout}
                              isSelected={selectedItemIds.has(file.Id)}
                              isSelecting={isSelecting}
                              isMobileViewport={isMobileViewport}
                              belowFloatingWindows={hasFloatingWindows}
                miniState={(miniWindows || []).find(w => w.item.Id === file.Id) ? { open: true, paused: !!miniWindows.find(w => w.item.Id === file.Id).cardPaused } : null}
                onOpenMiniWindow={onOpenMiniWindow}
                onCloseMiniWindow={onCloseMiniWindow}
                onToggleMiniPause={onToggleMiniPause}
                              onToggleSelect={handleToggleSelect}
                              selectDragRef={selectDragRef}
                              onPlay={onPlaySingleItem}
                              onPlayModal={onPlayModal}
                              onPlayVr={onPlayVr}
                              onToggleFavorite={handleToggleFavorite}
                              onTogglePlayed={handleTogglePlayed}
                              onOpenDetail={onOpenDetail}
                              onOpenSeries={handleOpenSeries}
                              onOpenMetadataEditor={onOpenMetadataEditor}
                              onOpenIdentify={onOpenIdentify}
                              onRefreshMetadata={handleRefreshMetadata}
                              onDelete={handleDelete}
                              onOpenActionSheet={openActionSheet}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
          </div>
        )}

        {/* SUB-VIEW 1: Genres */}
        {activeSubTab === 'genres' && (
          <div className="grid gap-0.5 sm:gap-1" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
            {genresList.map(genre => (
              <div
                key={genre.Id}
                  onClick={() => {
                    onSelectGenre(genre.Name);
                    handleSubTabChange('items');
                  }}
                className="p-3.5 sm:p-4 rounded-xl bg-slate-900/60 hover:bg-slate-800/90 border border-white/5 hover:border-cyan-500/40 flex items-center justify-between cursor-pointer transition shadow-lg"
              >
                <div className="flex items-center gap-2.5">
                  <Tag size={15} className="text-cyan-400" />
                  <span className="font-semibold text-white text-xs sm:text-sm">{genre.Name}</span>
                </div>
                <ChevronRight size={14} className="text-gray-500" />
              </div>
            ))}
          </div>
        )}

        {/* SUB-VIEW 2: Persons（仅演员，按出演数量排序，大图卡片） */}
        {activeSubTab === 'persons' && (
          <div ref={actorGridRef} className="grid gap-2 sm:gap-3 select-none" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
            <div className="col-span-full flex items-center justify-between gap-2 text-[11px] text-gray-500 py-1">
              <span className="flex items-center gap-2">
                {actorsLoading && (
                  <span className="w-3 h-3 border-2 border-cyan-500/30 border-t-cyan-400 rounded-full animate-spin inline-block" />
                )}
                {actorsLoading ? '正在聚合当前库演员...' : (
                  <>
                    {visibleActors.length} / {aggregatedActors.length} 位演员 · 当前库全量
                    <span className="ml-1 hidden sm:inline text-gray-600">· 拖动框选 / 长按多选</span>
                  </>
                )}
              </span>
              <button
                onClick={handleRefreshActors}
                disabled={actorsLoading}
                className="px-2 py-1 rounded-lg border border-white/10 bg-black/40 text-gray-300 hover:text-cyan-300 hover:border-cyan-500/40 disabled:opacity-40 transition"
                title="重新聚合当前库演员"
              >
                刷新
              </button>
            </div>
            {/* 按出演部数筛选演员（只影响名单显示，不影响已选合集） */}
            <div className="col-span-full flex flex-wrap items-center gap-1.5 text-[11px] text-gray-400 pb-1">
              <span className="flex-shrink-0 text-gray-500">影片数</span>
              <button onClick={() => setCountPreset(null, null)} className={countPresetClass(null, null)}>全部</button>
              <button onClick={() => setCountPreset(10, null)} className={countPresetClass(10, null)}>≥10</button>
              <button onClick={() => setCountPreset(5, null)} className={countPresetClass(5, null)}>≥5</button>
              <button onClick={() => setCountPreset(2, null)} className={countPresetClass(2, null)}>≥2</button>
              <button onClick={() => setCountPreset(1, 1)} className={countPresetClass(1, 1)}>仅 1 部</button>
              <span className="flex items-center gap-1 ml-1 flex-shrink-0">
                最少
                <input
                  type="number" min="0" value={actorMinCount}
                  onChange={e => setActorMinCount(e.target.value)}
                  className="w-14 px-1 py-0.5 rounded-lg bg-black/50 border border-white/10 text-center text-white focus:outline-none focus:border-cyan-400"
                  aria-label="最少影片数"
                />
                — 最多
                <input
                  type="number" min="0" value={actorMaxCount}
                  onChange={e => setActorMaxCount(e.target.value)}
                  className="w-14 px-1 py-0.5 rounded-lg bg-black/50 border border-white/10 text-center text-white focus:outline-none focus:border-cyan-400"
                  aria-label="最多影片数"
                />
              </span>
              <button
                onClick={toggleSelectAllVisible}
                disabled={visibleActors.length === 0}
                className={`ml-auto px-2 py-0.5 rounded-lg border transition disabled:opacity-40 ${
                  allVisibleSelected
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-white/10 bg-black/40 text-gray-300 hover:text-cyan-300 hover:border-cyan-500/30'
                }`}
                title="全选/取消全选当前数量筛选下的演员"
              >
                {allVisibleSelected ? '取消全选' : `全选 ${visibleActors.length} 位`}
              </button>
            </div>
            {/* 多选演员：点卡片左上角的圈加入/移出，再点“查看合集”按 PersonId 并集筛选 */}
            {selectedActors.length > 0 && (
              <div className="col-span-full flex flex-wrap items-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-500/5 px-2 py-1.5 text-[11px]">
                <Check size={12} className="text-cyan-300 flex-shrink-0" />
                <span className="text-cyan-200 flex-shrink-0">已选 {selectedActors.length} 位</span>
                <span className="text-gray-400 truncate">{selectedActors.map(a => a.Name).join('、')}</span>
                <button
                  onClick={() => setSelectedActors([])}
                  className="ml-auto px-2 py-0.5 rounded-lg border border-white/10 text-gray-300 hover:text-white hover:border-white/30 transition flex-shrink-0"
                >
                  清空
                </button>
                <button
                  onClick={applyActorCollection}
                  className="px-2 py-0.5 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/30 transition flex-shrink-0"
                >
                  查看合集
                </button>
              </div>
            )}
            {actorsError && !actorsLoading && (
              <div className="col-span-full flex items-center gap-2 text-[11px] text-amber-400/80 py-1">
                演员聚合失败，
                <button onClick={handleRefreshActors} className="underline hover:text-amber-300">重试</button>
              </div>
            )}
            {!actorsLoading && !actorsError && aggregatedActors.length === 0 && (
              <div className="col-span-full text-[11px] text-gray-500 py-1">当前库没有可显示的演员数据</div>
            )}
            {!actorsLoading && !actorsError && aggregatedActors.length > 0 && visibleActors.length === 0 && (
              <div className="col-span-full text-[11px] text-gray-500 py-1">
                没有符合影片数条件的演员，
                <button onClick={() => setCountPreset(null, null)} className="text-cyan-400 hover:underline">清除数量筛选</button>
              </div>
            )}
            {visibleActors.map(person => {
              const imgUrl = jellyfin.getImageUrl(person.Id, person.ImageTags?.Primary, 'Primary', 400, 85);
              const isSelected = selectedActors.some(a => a.Id === person.Id);
              return (
                <div
                  key={person.Id}
                  data-actor-id={person.Id}
                  onClick={(e) => {
                    if (suppressActorClickRef.current) { e.preventDefault(); e.stopPropagation(); return; }
                    if (onActorFilter) onActorFilter(person);
                    else onSearchChange(person.Name);
                    handleSubTabChange('items');
                  }}
                  onAuxClick={(e) => {
                    if (e.button !== 1) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const serverUrl = (jellyfin.auth?.serverUrl || '').replace(/\/+$/, '');
                    if (!serverUrl) return;
                    const serverId = jellyfin.auth?.serverId;
                    const url = serverId
                      ? `${serverUrl}/web/index.html#!/item?id=${encodeURIComponent(person.Id)}&serverId=${encodeURIComponent(serverId)}`
                      : `${serverUrl}/web/#/details?id=${encodeURIComponent(person.Id)}`;
                    window.open(url, '_blank', 'noopener,noreferrer');
                  }}
                  className={`group flex flex-col bg-slate-900/50 rounded-2xl overflow-hidden border hover:border-cyan-500/40 hover:-translate-y-1 hover:shadow-xl hover:shadow-cyan-500/10 transition cursor-pointer ${
                    isSelected ? 'border-cyan-500/60 ring-1 ring-cyan-500/30' : 'border-white/5'
                  }`}
                  title={`查看 ${person.Name} 的作品${person.count ? `（出演 ${person.count} 部）` : ''}；拖动空白处可框选多张卡片，点左上角圆点可单个加入/移出；中键在 Jellyfin 原生页打开演员详情`}
                >
                  <div className="relative aspect-square bg-black/60 overflow-hidden">
                    {imgUrl ? (
                      <img src={imgUrl} alt={person.Name} draggable={false} className="w-full h-full object-cover group-hover:scale-105 transition" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-gray-600"><Users size={36} /></div>
                    )}
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleActorSelection(person); }}
                      onAuxClick={(e) => e.stopPropagation()}
                      title={isSelected ? '从合集移除' : '加入合集（可多选）'}
                      className={`absolute top-1.5 left-1.5 z-10 w-6 h-6 rounded-full border flex items-center justify-center transition shadow-lg ${
                        isSelected
                          ? 'bg-cyan-500 border-cyan-300 text-white'
                          : 'bg-black/70 border-white/30 text-transparent hover:border-cyan-400 hover:text-cyan-300'
                      }`}
                    >
                      <Check size={14} strokeWidth={3} />
                    </button>
                    {person.count > 0 && (
                      <div className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded-full bg-black/80 backdrop-blur-md border border-cyan-500/40 text-[10px] font-mono font-bold text-cyan-300 shadow-lg">
                        {person.count} 部
                      </div>
                    )}
                  </div>
                  <div className="p-2 sm:p-2.5 text-center">
                    <span className="text-xs sm:text-sm font-semibold text-white truncate w-full block group-hover:text-cyan-300 transition">
                      {person.Name}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* SUB-VIEW 3: Collections */}
        {activeSubTab === 'collections' && (
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
            {collectionsList.map(col => {
              const imgUrl = jellyfin.getImageUrl(col.Id, col.ImageTags?.Primary, 'Primary', 300, 80);
              return (
                <div
                  key={col.Id}
                  onClick={() => {
                    onSelectView(col.Id);
                    handleSubTabChange('items');
                  }}
                  className="group flex flex-col bg-slate-900/50 rounded-xl overflow-hidden border border-white/5 hover:border-cyan-500/40 transition cursor-pointer"
                >
                  <div className="aspect-[2/3] bg-black/60 overflow-hidden">
                    {imgUrl ? (
                      <img src={imgUrl} alt={col.Name} className="w-full h-full object-cover group-hover:scale-105 transition" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-gray-600"><Layers size={28} /></div>
                    )}
                  </div>
                  <div className="p-2">
                    <div className="text-xs font-bold text-white truncate group-hover:text-cyan-300">{col.Name}</div>
                    <div className="text-[10px] text-gray-400">合集系列</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* SUB-VIEW 3.5: Years（年份标签页，点击按年份筛选影片） */}
        {activeSubTab === 'years' && (
          yearsList.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 py-20">
              <Calendar size={40} className="text-gray-700" />
              <div className="text-sm">暂无年份数据</div>
            </div>
          ) : (
            <div className="grid gap-0.5 sm:gap-1" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
              {yearsList.map(year => (
                <div
                  key={year.Id}
                  onClick={() => {
                    onSelectYear && onSelectYear(year.Name);
                    handleSubTabChange('items');
                  }}
                  className={`p-3 sm:p-4 rounded-xl border flex items-center justify-between cursor-pointer transition shadow-lg ${
                    String(selectedYear) === String(year.Name)
                      ? 'bg-cyan-950/80 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900/60 hover:bg-slate-800/90 border-white/5 hover:border-cyan-500/40'
                  }`}
                >
                  <span className="font-bold font-mono text-sm sm:text-base text-white">{year.Name}</span>
                  <ChevronRight size={14} className="text-gray-500" />
                </div>
              ))}
            </div>
          )
        )}

        {/* SUB-VIEW 3.6: 继续观看（带进度条的断点续播列表） */}
        {activeSubTab === 'resume' && (
          resumeList.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 py-20">
              <RotateCcw size={40} className="text-gray-700" />
              <div className="text-sm">暂未观看 / 没有看到一半的影片</div>
            </div>
          ) : (
            <div className="grid gap-0.5 sm:gap-1" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
              {resumeList.map(item => {
                const resumePercent = item.UserData?.PlaybackPositionTicks && item.RunTimeTicks
                  ? Math.min(100, (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100)
                  : 0;
                const poster = jellyfin.getBestImageUrl(item, { maxWidth: 360 });
                return (
                  <div
                    key={item.Id}
                    onClick={() => onPlayModal && onPlayModal(item)}
                    className="group cursor-pointer rounded-xl overflow-hidden bg-slate-900/50 border border-white/5 hover:border-cyan-500/40 hover:-translate-y-1 transition"
                    title={`继续播放 ${item.Name}`}
                  >
                    <div className="relative aspect-[2/3] bg-black overflow-hidden">
                      <div className="absolute inset-0 flex items-center justify-center text-gray-600"><Film size={28} /></div>
                      {poster && (
                        <img
                          src={poster}
                          alt={item.Name}
                          loading="lazy"
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                          className="relative w-full h-full object-cover group-hover:scale-105 transition"
                        />
                      )}
                      {/* JAV 字幕/版本角标 / 本地缓存标记（桌面壳） */}
                      <div className="absolute top-1.5 left-1.5 z-10 pointer-events-none flex flex-wrap items-center gap-1">
                        <SubtitleBadgeChip item={item} />
                        <CacheBadge state={cacheStateFor(item.Id)} />
                      </div>
                      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                        <div className="w-10 h-10 rounded-full bg-cyan-500/90 flex items-center justify-center text-white shadow-xl">
                          <Play size={18} className="ml-0.5 fill-white" />
                        </div>
                      </div>
                      {/* Resume Progress Line */}
                      {resumePercent > 0 && (
                        <div className="absolute bottom-0 inset-x-0 h-1.5 bg-white/20">
                          <div className="h-full bg-cyan-400" style={{ width: `${resumePercent}%` }} />
                        </div>
                      )}
                    </div>
                    <div className="p-2">
                      <div className="text-xs font-semibold text-white truncate group-hover:text-cyan-300">{item.Name}</div>
                      <div className="text-[10px] text-cyan-300 font-mono mt-0.5">
                        看到 {Math.round(resumePercent)}%
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* SUB-VIEW 3.65: 追剧关注（收藏剧集网格 + 继续追剧 NextUp 横滑条） */}
        {activeSubTab === 'following' && (
          <div className="flex flex-col gap-5">
            {/* 继续追剧：NextUp 横向滑条（点击海报直接续播下一集） */}
            {nextUpList.length > 0 && (
              <div>
                <div className="flex items-center gap-1.5 mb-2 text-xs font-bold text-amber-300">
                  <Zap size={13} />
                  <span>继续追剧 · 下一集</span>
                </div>
                <div className="flex gap-2.5 overflow-x-auto pb-1.5 no-scrollbar">
                  {nextUpList.map(item => {
                    const thumb = jellyfin.getBestImageUrl(item, { maxWidth: 400, preferBackdrop: true });
                    const epLabel = `${item.ParentIndexNumber !== undefined && item.ParentIndexNumber !== null ? `S${String(item.ParentIndexNumber).padStart(2, '0')}` : ''}${item.IndexNumber !== undefined && item.IndexNumber !== null ? `E${String(item.IndexNumber).padStart(2, '0')}` : ''}`;
                    const progress = item.UserData?.PlayedPercentage || (item.UserData?.PlaybackPositionTicks && item.RunTimeTicks ? (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100 : 0);
                    return (
                      <div
                        key={item.Id}
                        className="group flex-shrink-0 w-44 sm:w-52 cursor-pointer rounded-xl overflow-hidden bg-slate-900/50 border border-white/5 hover:border-amber-500/40 hover:-translate-y-1 transition"
                      >
                        <div className="relative aspect-video bg-black overflow-hidden" onClick={() => onPlayModal && onPlayModal(item)}>
                          <div className="absolute inset-0 flex items-center justify-center text-gray-600"><Film size={24} /></div>
                          {thumb && (
                            <img
                              src={thumb}
                              alt={item.Name}
                              loading="lazy"
                              onError={(e) => { e.currentTarget.style.display = 'none'; }}
                              className="relative w-full h-full object-cover group-hover:scale-105 transition"
                            />
                          )}
                          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                            <div className="w-9 h-9 rounded-full bg-amber-500/95 text-slate-950 flex items-center justify-center shadow-lg">
                              <Play size={16} className="fill-slate-950 ml-0.5" />
                            </div>
                          </div>
                          {epLabel && (
                            <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-amber-500/90 text-slate-950 text-[9px] font-mono font-black">
                              {epLabel}
                            </div>
                          )}
                          {progress > 0 && (
                            <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                              <div className="h-full bg-amber-400" style={{ width: `${progress}%` }} />
                            </div>
                          )}
                        </div>
                        <div className="p-2">
                          <div
                            className="text-[10px] text-amber-300 font-bold truncate hover:underline cursor-pointer"
                            title={`打开《${item.SeriesName || '剧集'}》详情`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (item.SeriesId && onOpenDetail) {
                                onOpenDetail({ Id: item.SeriesId, Name: item.SeriesName, Type: 'Series' });
                              }
                            }}
                          >
                            {item.SeriesName || '剧集'}
                          </div>
                          <div className="text-xs font-semibold text-white truncate group-hover:text-amber-300 mt-0.5" onClick={() => onPlayModal && onPlayModal(item)}>
                            {item.Name}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 我关注的剧集：收藏的 Series 网格，点击进入剧集详情选集 */}
            <div>
              <div className="flex items-center gap-1.5 mb-2 text-xs font-bold text-pink-300">
                <Sparkles size={13} />
                <span>我关注的剧集</span>
                {followedList.length > 0 && <span className="text-[10px] font-mono text-gray-500">{followedList.length} 部</span>}
              </div>
              {followedList.length === 0 ? (
                <div className="h-40 flex flex-col items-center justify-center text-gray-500 gap-3 rounded-xl border border-dashed border-white/10">
                  <Sparkles size={36} className="text-gray-700" />
                  <div className="text-sm text-center px-6">暂无关注的剧集<br /><span className="text-xs text-gray-600">在剧集卡片或详情页点击 ★ 收藏即可追更</span></div>
                </div>
              ) : (
                <div className="grid gap-0.5 sm:gap-1" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
                  {followedList.map(series => {
                    const poster = jellyfin.getBestImageUrl(series, { maxWidth: 360 });
                    const unplayed = series.UserData?.UnplayedItemCount || 0;
                    return (
                      <div
                        key={series.Id}
                        onClick={() => onOpenDetail && onOpenDetail(series)}
                        className="group cursor-pointer rounded-xl overflow-hidden bg-slate-900/50 border border-white/5 hover:border-pink-500/40 hover:-translate-y-1 transition"
                      >
                        <div className="relative aspect-[2/3] bg-black overflow-hidden">
                          <div className="absolute inset-0 flex items-center justify-center text-gray-600"><Film size={28} /></div>
                          {poster && (
                            <img
                              src={poster}
                              alt={series.Name}
                              loading="lazy"
                              onError={(e) => { e.currentTarget.style.display = 'none'; }}
                              className="relative w-full h-full object-cover group-hover:scale-105 transition"
                            />
                          )}
                          {unplayed > 0 ? (
                            <div className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[9px] font-mono font-black shadow" title={`剩余 ${unplayed} 集未看`}>
                              {unplayed} 未看
                            </div>
                          ) : (
                            <div className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-emerald-500/90 text-white flex items-center justify-center shadow">
                              <Check size={10} className="stroke-[3]" />
                            </div>
                          )}
                          {series.UserData?.PlayedPercentage > 0 && (
                            <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                              <div className="h-full bg-pink-400" style={{ width: `${series.UserData.PlayedPercentage}%` }} />
                            </div>
                          )}
                        </div>
                        <div className="p-2">
                          <div className="text-xs font-semibold text-white truncate group-hover:text-pink-300">{series.Name}</div>
                          <div className="text-[10px] text-gray-500 mt-0.5">
                            {series.ProductionYear || ''}{series.ProductionYear && series.ChildCount ? ' · ' : ''}{series.ChildCount ? `${series.ChildCount} 季` : '剧集'}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* SUB-VIEW 3.7: NextUp（下一集待看） */}
        {activeSubTab === 'nextup' && (
          nextUpList.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 py-20">
              <Zap size={40} className="text-gray-700" />
              <div className="text-sm">暂无待看的下一集</div>
            </div>
          ) : (
            <div className="grid gap-0.5 sm:gap-1" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
              {nextUpList.map(item => {
                const poster = jellyfin.getBestImageUrl(item, { maxWidth: 360 });
                const epLabel = `${item.ParentIndexNumber !== undefined && item.ParentIndexNumber !== null ? `S${String(item.ParentIndexNumber).padStart(2, '0')}` : ''}${item.IndexNumber !== undefined && item.IndexNumber !== null ? `E${String(item.IndexNumber).padStart(2, '0')}` : ''}`;
                return (
                  <div
                    key={item.Id}
                    onClick={() => onPlayModal && onPlayModal(item)}
                    className="group cursor-pointer rounded-xl overflow-hidden bg-slate-900/50 border border-white/5 hover:border-amber-500/40 hover:-translate-y-1 transition"
                  >
                    <div className="relative aspect-[2/3] bg-black overflow-hidden">
                      <div className="absolute inset-0 flex items-center justify-center text-gray-600"><Film size={28} /></div>
                      {poster && (
                        <img
                          src={poster}
                          alt={item.Name}
                          loading="lazy"
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                          className="relative w-full h-full object-cover group-hover:scale-105 transition"
                        />
                      )}
                      {epLabel && (
                        <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-amber-500/90 text-slate-950 text-[9px] font-mono font-black">
                          {epLabel}
                        </div>
                      )}
                    </div>
                    <div className="p-2">
                      <div
                        className="text-[10px] text-amber-300 font-bold truncate hover:underline cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (item.SeriesId && onOpenDetail) {
                            onOpenDetail({ Id: item.SeriesId, Name: item.SeriesName, Type: 'Series' });
                          }
                        }}
                      >
                        {item.SeriesName || '剧集'}
                      </div>
                      <div className="text-xs font-semibold text-white truncate group-hover:text-amber-300 mt-0.5">{item.Name}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* SUB-VIEW 3.8: 观看历史（海报模式，按最后播放时间排序） */}
        {activeSubTab === 'history' && (
          historyList.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 py-20">
              <History size={40} className="text-gray-700" />
              <div className="text-sm">暂无观看历史</div>
            </div>
          ) : (
            <div className="grid gap-0.5 sm:gap-1" style={{ gridTemplateColumns: `repeat(${effectiveGridColumns}, minmax(0, 1fr))` }}>
              {historyList.map(item => {
                const lastPlayed = item.UserData?.LastPlayedDate
                  ? new Date(item.UserData.LastPlayedDate)
                  : null;
                const poster = jellyfin.getBestImageUrl(item, { maxWidth: 360 });
                const epLabel = `${item.ParentIndexNumber !== undefined && item.ParentIndexNumber !== null ? `S${String(item.ParentIndexNumber).padStart(2, '0')}` : ''}${item.IndexNumber !== undefined && item.IndexNumber !== null ? `E${String(item.IndexNumber).padStart(2, '0')}` : ''}`;
                const playedText = lastPlayed
                  ? `${lastPlayed.toLocaleDateString()} ${lastPlayed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                  : '';
                const isToday = lastPlayed ? new Date().toDateString() === lastPlayed.toDateString() : false;
                return (
                  <div
                    key={`${item.Id}-${item.UserData?.LastPlayedDate || ''}`}
                    onClick={() => onPlayModal && onPlayModal(item)}
                    className="group cursor-pointer rounded-xl overflow-hidden bg-slate-900/50 border border-white/5 hover:border-cyan-500/40 hover:-translate-y-1 transition"
                    title={`播放 ${item.SeriesName && epLabel ? `${item.SeriesName} ${epLabel} · ${item.Name}` : item.Name}`}
                  >
                    <div className="relative aspect-[2/3] bg-black overflow-hidden">
                      <div className="absolute inset-0 flex items-center justify-center text-gray-600"><Film size={28} /></div>
                      {poster && (
                        <img
                          src={poster}
                          alt={item.Name}
                          loading="lazy"
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                          className="relative w-full h-full object-cover group-hover:scale-105 transition"
                        />
                      )}
                      {epLabel && (
                        <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 border border-cyan-500/40 text-cyan-300 text-[9px] font-mono font-black">
                          {epLabel}
                        </div>
                      )}
                      {/* 悬停播放遮罩 + 最后播放时间 */}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-1.5">
                        <div className="w-10 h-10 rounded-full bg-cyan-500/90 flex items-center justify-center text-white shadow-xl">
                          <Play size={18} className="ml-0.5 fill-white" />
                        </div>
                        {playedText && (
                          <div className="px-2 py-0.5 rounded-full bg-black/85 border border-white/20 text-[9px] font-mono text-cyan-200">
                            {playedText}
                          </div>
                        )}
                      </div>
                      {/* 观看次数角标 */}
                      {(item.UserData?.PlayCount || 0) > 1 && (
                        <div className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/70 border border-white/10 text-[9px] font-mono text-amber-300">
                          {item.UserData.PlayCount}次
                        </div>
                      )}
                    </div>
                    <div className="p-2">
                      <div className="text-xs font-semibold text-white truncate group-hover:text-cyan-300">
                        {item.SeriesName && epLabel ? item.Name : item.Name}
                      </div>
                      <div className="text-[10px] text-gray-400 flex items-center gap-1 mt-0.5">
                        {isToday ? (
                          <span className="text-cyan-300 font-bold">今天看过</span>
                        ) : (
                          <span className="font-mono">{lastPlayed ? lastPlayed.toLocaleDateString() : ''}</span>
                        )}
                        {item.SeriesName && <span className="truncate text-amber-300/80">· {item.SeriesName}</span>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* SUB-VIEW 4: Items Grid / List View / Duplicates / Health */}
        {['items', 'duplicates', 'health'].includes(activeSubTab) && (
          <>
            {displayItems.length === 0 && !isRefreshing ? (
              <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 py-20">
                {activeSubTab === 'health' ? (
                  <>
                    <ShieldAlert size={48} className="text-emerald-500/80" />
                    <div className="text-sm text-emerald-300 font-bold">全库未发现损坏/截断文件，媒体文件均健康！</div>
                  </>
                ) : (
                  <>
                    <Film size={48} className="text-gray-700 animate-pulse" />
                    <div className="text-sm">没有找到符合当前筛选条件的媒体</div>
                  </>
                )}
              </div>
            ) : viewLayout === 'list' ? (
              <div className="flex flex-col gap-2">
                {displayedSlice.map(item => (
                  <MediaListRow
                    key={item.Id}
                    item={item}
                    cacheState={cacheStateFor(item.Id)}
                    isDuplicate={duplicateItemIds.has(item.Id)}
                    isSelected={selectedItemIds.has(item.Id)}
                    isSelecting={isSelecting}
                    isMobileViewport={isMobileViewport}
                    onToggleSelect={handleToggleSelect}
                    onPlay={onPlaySingleItem}
                    onPlayModal={onPlayModal}
                    onPlayVr={onPlayVr}
                    onToggleFavorite={handleToggleFavorite}
                    onTogglePlayed={handleTogglePlayed}
                    onOpenDetail={onOpenDetail}
                    onOpenSeries={handleOpenSeries}
                    onOpenMetadataEditor={onOpenMetadataEditor}
                    onOpenIdentify={onOpenIdentify}
                    onRefreshMetadata={handleRefreshMetadata}
                    onDelete={handleDelete}
                    onUpdateItem={onUpdateItem}
                    onOpenActionSheet={openActionSheet}
                  />
                ))}
              </div>
            ) : (
              <div 
                className="grid gap-0.5 sm:gap-1"
                style={{
                  gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`
                }}
              >
                {displayedSlice.map(item => (
                  <MediaCard
                    key={item.Id}
                    item={item}
                    cacheState={cacheStateFor(item.Id)}
                    isDuplicate={duplicateItemIds.has(item.Id)}
                    viewLayout={viewLayout}
                    isSelected={selectedItemIds.has(item.Id)}
                    isSelecting={isSelecting}
                    isMobileViewport={isMobileViewport}
                    belowFloatingWindows={hasFloatingWindows}
                miniState={(miniWindows || []).find(w => w.item.Id === item.Id) ? { open: true, paused: !!miniWindows.find(w => w.item.Id === item.Id).cardPaused } : null}
                onOpenMiniWindow={onOpenMiniWindow}
                onCloseMiniWindow={onCloseMiniWindow}
                onToggleMiniPause={onToggleMiniPause}
                    onToggleSelect={handleToggleSelect}
                    selectDragRef={selectDragRef}
                    onPlay={onPlaySingleItem}
                    onPlayModal={onPlayModal}
                    onPlayVr={onPlayVr}
                    onToggleFavorite={handleToggleFavorite}
                    onTogglePlayed={handleTogglePlayed}
                    onOpenDetail={onOpenDetail}
                    onOpenSeries={handleOpenSeries}
                    onOpenMetadataEditor={onOpenMetadataEditor}
                    onOpenIdentify={onOpenIdentify}
                    onRefreshMetadata={handleRefreshMetadata}
                    onDelete={handleDelete}
                    onUpdateItem={onUpdateItem}
                    onOpenActionSheet={openActionSheet}
                  />
                ))}
              </div>
            )}
          </>
        )}
        </>
        )}
      </div>

      {/* 框选的选框（位置由框选逻辑直接改样式，不走 React 状态） */}
      <div
        ref={marqueeBoxRef}
        className="hidden fixed z-[9998] pointer-events-none rounded-sm border border-cyan-400/90 bg-cyan-400/10"
      />

      {/* Floating Multi-Select Batch Action Bar
          加载缓存的进度/结果也挂在这条栏上：退出多选后任务还在壳里跑，栏缩成一行进度跟着，做完自己收起 */}
      {(selectedItemIds.size > 0 || cachePrefetch.job) && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[9999] flex items-center gap-2 sm:gap-3 px-4 py-2.5 rounded-2xl bg-slate-950/95 border border-cyan-500/50 shadow-2xl shadow-cyan-500/25 backdrop-blur-xl text-xs animate-in slide-in-from-bottom-5 duration-200 flex-wrap justify-center max-w-[95vw]">
        {selectedItemIds.size > 0 && (
          <>
          
          {/* Selected Count Indicator */}
          <div className="flex items-center gap-2 pr-2 border-r border-white/10 font-bold text-white font-mono">
            <span className="flex items-center justify-center w-5 h-5 rounded-full bg-cyan-400 text-slate-950 text-[11px] font-black">
              {selectedItemIds.size}
            </span>
            <span>已选 {selectedItemIds.size} 部</span>
          </div>

          {/* Quick Select All */}
          <button
            onClick={handleSelectAllVisible}
            className="px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-gray-200 hover:text-white transition font-medium"
          >
            {isAllVisibleSelected ? '取消全选' : `全选当前 (${displayItems.length})`}
          </button>

          {/* Batch Add Favorites */}
          <button
            onClick={() => handleBatchFavorite(true)}
            className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-bold flex items-center gap-1.5 transition shadow-sm"
            title="将选中的所有媒体加入最爱"
          >
            <Star size={13} className="fill-amber-400 text-amber-400" />
            <span>加最爱</span>
          </button>

          {/* Batch Remove Favorites */}
          <button
            onClick={() => handleBatchFavorite(false)}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-gray-300 hover:text-white font-medium flex items-center gap-1.5 transition"
            title="将选中的所有媒体取消最爱"
          >
            <Star size={13} />
            <span>取消最爱</span>
          </button>

          {/* Batch Reset Play Count */}
          <button
            onClick={handleBatchResetPlayCount}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-gray-300 hover:text-cyan-300 font-medium flex items-center gap-1.5 transition"
            title="将选中的所有媒体标记为未播放（播放次数清零）"
          >
            <History size={13} />
            <span>清零次数</span>
          </button>

          {/* 批量加载本地缓存（仅桌面壳）：流索引 / trickplay 缩略图 */}
          {CAN_PREFETCH_CACHE && (
            <CachePrefetchButtons
              job={cachePrefetch.job}
              busy={!!cachePrefetch.job && !cachePrefetch.job.finished}
              onStart={cachePrefetch.start}
              onCancel={cachePrefetch.cancel}
            />
          )}

          {/* Batch Delete */}
          <button
            onClick={handleOpenBatchDeleteModal}
            className="px-3 py-1.5 rounded-xl bg-red-600/90 hover:bg-red-600 text-white font-bold flex items-center gap-1.5 transition shadow-lg shadow-red-600/30"
            title="永久物理删除所有选中的媒体"
          >
            <Trash2 size={13} />
            <span>删除 ({selectedItemIds.size})</span>
          </button>

          {/* Exit / Clear Selection */}
          <button
            onClick={handleClearSelection}
            className="p-1.5 rounded-xl hover:bg-white/10 text-gray-400 hover:text-white transition ml-1"
            title="退出多选模式（Esc）"
          >
            <X size={15} />
          </button>
          </>
        )}

        {/* 加载进度 / 结果（退出多选后只剩这一行） */}
        {cachePrefetch.job && (
          <CachePrefetchStatus job={cachePrefetch.job} onCancel={cachePrefetch.cancel} onDismiss={cachePrefetch.dismiss} />
        )}
        </div>
      )}

      {/* Mobile Action Sheet Drawer */}
      <MobileActionSheet
        isOpen={!!actionSheetItem}
        item={actionSheetItem}
        onClose={() => setActionSheetItem(null)}
        onPlay={onPlayModal || onPlaySingleItem}
        onPlayVr={onPlayVr}
        onOpenFloating={onOpenFloatingWindow || onPlaySingleItem}
        onOpenDetail={onOpenDetail}
        onToggleFavorite={handleToggleFavorite}
        onTogglePlayed={handleTogglePlayed}
        onOpenMetadataEditor={onOpenMetadataEditor}
        onOpenIdentify={onOpenIdentify}
        onRefreshMetadata={handleRefreshMetadata}
        onDelete={handleDelete}
        onUpdateItem={onUpdateItem}
      />

      {/* Custom Safe Delete Modal */}
      <DeleteConfirmModal
        isOpen={!!deleteTargetItem}
        item={deleteTargetItem}
        itemsList={Array.isArray(deleteTargetItem) ? deleteTargetItem : null}
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteTargetItem(null)}
      />
    </div>
  );
}
