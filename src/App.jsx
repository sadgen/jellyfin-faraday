import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { jellyfin } from './api/jellyfinClient';
import {
  loadFullCache,
  saveFullCache,
  updateItemInCache,
  deleteItemFromCache,
  clearLibraryCache
} from './utils/mediaCache';
import { sortMediaItems } from './utils/mediaSorter';
import { getPlaybackDefaults, setPlaybackDefaults } from './utils/playbackDefaults';
import { saveAccount } from './utils/accountStore';
import { suppressPopOnce, pushSentinel, consumeSentinel } from './utils/backSentinel';
import { calculateMiniStyle } from './utils/windowLayout';
import LibraryView from './components/LibraryView';
import FloatingWindowsContainer from './components/FloatingWindowsContainer';
import LoginModal from './components/LoginModal';
import SettingsModal from './components/SettingsModal';
import MetadataEditorModal from './components/MetadataEditorModal';
import IdentifyModal from './components/IdentifyModal';
import VideoPlayerModal from './components/VideoPlayerModal';
import VrPlayerModal from './components/VrPlayerModal';
import ItemDetailModal from './components/ItemDetailModal';
import StatsModal from './components/StatsModal';
import ErrorBoundary from './components/ErrorBoundary';
import { isNativePlayerAvailable } from './utils/nativePlayerBridge';
import { getFloatHost } from './utils/floatHost';
import {
  toggleLinkMembership,
  relayRelativeSeek,
  relayPlayPause
} from './utils/windowLinkGroup';
import { AlertCircle, Loader2, CheckCircle2, XCircle } from 'lucide-react';

const STORAGE_KEY_VIEW = 'jf_last_selected_view';
const STORAGE_KEY_SORT = 'jf_faraday_sort_method';

export default function App() {
  // 浮窗宿主桥（可选）：桌面壳把浮窗托管到壳级浮层；普通浏览器/安卓壳没有 → null，行为不变
  const floatHost = useMemo(() => getFloatHost(), []);
  const [isAuthenticated, setIsAuthenticated] = useState(jellyfin.auth.isConfigured);
  
  // Media items & libraries
  const [mediaItems, setMediaItems] = useState([]);
  const [totalRecordCount, setTotalRecordCount] = useState(0);
  const [userViews, setUserViews] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('jf_cached_views') || '[]');
    } catch {
      return [];
    }
  });
  
  // Synchronously initialize to saved library, defaulting to the「全部」cross-library view
  const [selectedViewId, setSelectedViewId] = useState(() => {
    const saved = localStorage.getItem(STORAGE_KEY_VIEW);
    if (saved) return saved;
    return 'all';
  });

  const [sortMethod, setSortMethod] = useState(() => {
    return localStorage.getItem(STORAGE_KEY_SORT) || 'date_desc';
  });

  const [searchKeyword, setSearchKeyword] = useState('');
  // 固定演员筛选：{ Id, Name }；与文本搜索互斥，由 PersonId 精确过滤
  const [actorFilter, setActorFilter] = useState(null);
  const actorFilterRef = useRef(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedGenre, setSelectedGenre] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [selectedLetter, setSelectedLetter] = useState('');

  // 会话序号：登录 / 切换账号时递增，触发重新水合
  const [sessionSeq, setSessionSeq] = useState(0);

  // Loading state
  const [isLoading, setIsLoading] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [lastSyncTime, setLastSyncTime] = useState(null);

  // Floating 3-Window PIP Preview System (Tampermonkey Multi-Slot Replica)
  const [floatingWindows, setFloatingWindows] = useState([]);

  // Auto refill floating windows when a window is closed
  const [autoRefillFloatingWindows, setAutoRefillFloatingWindows] = useState(() => {
    return getPlaybackDefaults().autoRefill || localStorage.getItem('jf_auto_refill_floating_windows') === 'true';
  });
  const autoRefillFloatingWindowsRef = useRef(autoRefillFloatingWindows);
  useEffect(() => {
    autoRefillFloatingWindowsRef.current = autoRefillFloatingWindows;
  }, [autoRefillFloatingWindows]);

  useEffect(() => {
    const handleDefaultsChange = (e) => {
      if (e.detail && e.detail.autoRefill !== undefined) {
        setAutoRefillFloatingWindows(e.detail.autoRefill);
        autoRefillFloatingWindowsRef.current = e.detail.autoRefill;
      }
    };
    window.addEventListener('faraday:playback_defaults_changed', handleDefaultsChange);
    return () => window.removeEventListener('faraday:playback_defaults_changed', handleDefaultsChange);
  }, []);

  const handleToggleAutoRefill = useCallback((checked) => {
    setAutoRefillFloatingWindows(checked);
    autoRefillFloatingWindowsRef.current = checked;
    localStorage.setItem('jf_auto_refill_floating_windows', String(checked));
    setPlaybackDefaults({ autoRefill: checked });
  }, []);

  // Track current filtered items from LibraryView for auto-refill candidate picking
  const currentFilteredItemsRef = useRef([]);
  const handleFilteredItemsChange = useCallback((items) => {
    currentFilteredItemsRef.current = items || [];
  }, []);

  const mediaItemsRef = useRef(mediaItems);
  useEffect(() => {
    mediaItemsRef.current = mediaItems;
  }, [mediaItems]);

  // Modals
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(!jellyfin.auth.isConfigured);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [identifyingItem, setIdentifyingItem] = useState(null);
  const [modalPlayingItem, setModalPlayingItem] = useState(null);
  const modalPlayingItemRef = useRef(null);
  modalPlayingItemRef.current = modalPlayingItem;
  const [vrPlayingItem, setVrPlayingItem] = useState(null);
  const [detailItem, setDetailItem] = useState(null);
  const detailItemRef = useRef(null);
  detailItemRef.current = detailItem;
  const [showStatsModal, setShowStatsModal] = useState(false);

  // Change View & Persist
  const handleSelectView = (viewId) => {
    actorFilterRef.current = null;
    setActorFilter(null);
    setSearchKeyword('');
    setSelectedViewId(viewId);
    localStorage.setItem(STORAGE_KEY_VIEW, viewId);
  };

  // 路由直达机制：支持外部或油猴通过 ?id=... 或 ?q=... 直达条目/定位
  const targetRouteRef = useRef(null);
  useEffect(() => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const targetId = urlParams.get('id') || urlParams.get('itemId');
      const targetSearch = urlParams.get('q') || urlParams.get('search');
      const playDirectly = urlParams.get('play') === '1' || urlParams.get('play') === 'true';

      if (targetId || targetSearch) {
        targetRouteRef.current = { targetId, targetSearch, playDirectly };
      }
    } catch (e) {
      console.warn('[Faraday Route] URL params parse error:', e);
    }
  }, []);

  // 执行直达路由定位
  useEffect(() => {
    if (!jellyfin.auth.isConfigured || !targetRouteRef.current) return;
    const { targetId, targetSearch, playDirectly } = targetRouteRef.current;
    // 深链只消费一次：mediaItems 后续变化（扫描/播放状态更新）不得重新触发，
    // 否则用户已关闭的详情弹窗会在每次列表刷新时反复重开
    targetRouteRef.current = null;

    if (targetSearch && !searchKeyword) {
      setSearchKeyword(targetSearch);
    }

    if (targetId) {
      jellyfin.getItemDetails(targetId).then(item => {
        if (item?.Id) {
          if (playDirectly) {
            setModalPlayingItem(item);
          } else {
            // 打开条目详情弹窗
            setDetailItem(item);
          }

          // 如果该条目所属的顶级媒体库不是当前选中的库，自动切换到该条目所在的库
          // （视图列表可能尚未加载完成，有界重试等待）
          if (item.ParentId) {
            const attemptViewSwitch = (retries = 10) => {
              if (userViewsRef.current.some(v => v.Id === item.ParentId)) {
                setSelectedViewId(item.ParentId);
              } else if (retries > 0) {
                setTimeout(() => attemptViewSwitch(retries - 1), 500);
              }
            };
            setTimeout(() => attemptViewSwitch(), 600);
          }

          // 定位高亮该卡片
          const attemptScroll = (retries = 5) => {
            const el = document.querySelector(`[data-item-id="${item.Id}"]`);
            if (el) {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              el.classList.add('ring-4', 'ring-cyan-400', 'transition-all');
              setTimeout(() => el.classList.remove('ring-4', 'ring-cyan-400'), 3000);
            } else if (retries > 0) {
              setTimeout(() => attemptScroll(retries - 1), 500);
            }
          };
          setTimeout(() => attemptScroll(), 600);
        }
      }).catch(err => console.warn('[Faraday Route] Direct item locate failed:', err));
    }
  }, [isAuthenticated, sessionSeq, mediaItems]);

  const handleSortMethodChange = (sort) => {
    setSortMethod(sort);
    localStorage.setItem(STORAGE_KEY_SORT, sort);
    setMediaItems(prev => sortMediaItems(prev, sort));
  };

  // 竞态守卫与跨渲染引用（声明在 hydration effect 之前，供其内部读取）
  const fetchRequestIdRef = useRef(0);
  const userViewsRef = useRef(userViews);
  const selectedViewIdRef = useRef(selectedViewId);
  useEffect(() => { userViewsRef.current = userViews; }, [userViews]);
  useEffect(() => { selectedViewIdRef.current = selectedViewId; }, [selectedViewId]);

  // 1. INSTANT LOCAL CACHE HYDRATION & USER VIEWS INITIALIZATION
  // 仅在登录态 / 会话序号变化时执行一次；视图/排序变化不重复触发全量拉取（防启动 3 次重复请求）
  useEffect(() => {
    if (!jellyfin.auth.isConfigured) return;

    const savedViewId = localStorage.getItem(STORAGE_KEY_VIEW) || '';
    let cancelled = false;
    const { serverUrl, userId } = jellyfin.auth;

    loadFullCache(serverUrl, userId).then(cache => {
      if (cancelled) return;
      if (cache.items && cache.items.length > 0) {
        const sortedCached = sortMediaItems(cache.items, sortMethod);
        setMediaItems(sortedCached);
        setTotalRecordCount(cache.count || sortedCached.length);
      }
      if (cache.lastSyncTime) setLastSyncTime(cache.lastSyncTime);
      if (cache.views && cache.views.length > 0) {
        setUserViews(cache.views);
        if (!savedViewId && !selectedViewIdRef.current) {
          const firstId = cache.views[0]?.Id || 'all';
          setSelectedViewId(firstId);
          localStorage.setItem(STORAGE_KEY_VIEW, firstId);
        }
      }
    });

    jellyfin.getUserViews().then(views => {
      if (cancelled) return;
      if (views && views.length > 0) {
        setUserViews(views);
        if (!savedViewId && !selectedViewIdRef.current) {
          // 默认落在「全部」跨库视图
          setSelectedViewId('all');
          localStorage.setItem(STORAGE_KEY_VIEW, 'all');
        }
      }
    }).catch(err => {
      console.warn('Failed to fetch user views:', err);
    });
    return () => { cancelled = true; };
  }, [isAuthenticated, sessionSeq]);

  // 2. Query Media Items & Save to Local Cache
  // 竞态守卫：递增请求序号，慢的旧响应后到时直接丢弃，防止旧视图数据覆盖新状态

  const fetchAllMedia = useCallback(async (viewId, search, status, sort, genre, year, letter, isBackground = false) => {
    if (!jellyfin.auth.isConfigured) return;
    if (!viewId) return;

    const requestId = ++fetchRequestIdRef.current;
    const isStale = () => requestId !== fetchRequestIdRef.current;
    // 缓存指纹：仅当无任何筛选/搜索条件（全量未过滤视图）时才允许覆写全库缓存
    const isUnfilteredQuery = !search && (!status || status === 'all') && !genre && !year && !letter;

    if (!isBackground) setIsLoading(true);
    setErrorText('');

    const targetView = (userViewsRef.current || []).find(v => v.Id === viewId);
    const isTvLibrary = targetView?.CollectionType === 'tvshows';
    const includeItemTypes = isTvLibrary ? 'Series' : (viewId === 'all' ? 'Movie,Series,Video' : 'Movie,Video,Episode');

    try {
      const trimmedSearch = (search || '').trim();
      // 全局搜索同时匹配“标题/简介”和“演员名”：Jellyfin 的 SearchTerm 不索引 People，
      // 所以额外查 Persons，再用 PersonIds 拉这些演员的作品后与标题结果合并去重。
      const personLimit = trimmedSearch.length < 2 ? 5 : 20;
      const personSearchPromise = trimmedSearch
        ? jellyfin.searchPersons(trimmedSearch, viewId, personLimit).catch(() => [])
        : Promise.resolve([]);

      // 一次拉取全量：媒体库条目量级为数百，分页两波（150 + 全量）会让慢服务端的
      // 切库耗时翻倍；单次全量配合前端懒渲染（visibleCount）已足够流畅
      const [data, matchedPersons] = await Promise.all([
        jellyfin.queryMediaPage({
          parentId: viewId,
          searchTerm: search,
          statusFilter: status,
          sortMethod: sort,
          genre,
          year,
          nameStartsWithOrGreater: letter,
          includeItemTypes,
          startIndex: 0,
          limit: 0
        }),
        personSearchPromise
      ]);

      if (isStale()) return; // 已有更新的请求发出，丢弃本次响应

      let merged = data.Items || [];
      if (matchedPersons.length > 0) {
        const term = trimmedSearch.toLowerCase();
        // 精确命中演员名（如 AIKA）时只返回该演员的 PersonId 作品；
        // 不再把 Jellyfin SearchTerm 的模糊标题命中混进来。
        const exactPersons = matchedPersons
          .filter(p => p?.Id && p?.Name && p.Name.toLowerCase() === term)
          .slice(0, 10);
        const personMatches = exactPersons.length > 0
          ? exactPersons
          : matchedPersons
            .filter(p => p?.Id && p?.Name
              && (p.Name.toLowerCase().includes(term) || term.includes(p.Name.toLowerCase())))
            .slice(0, trimmedSearch.length < 2 ? 5 : 10);
        const personIds = personMatches.map(p => p.Id);
        if (personIds.length > 0) {
          if (exactPersons.length > 0) {
            merged = []; // 精确演员名：标题匹配全部丢弃
          }
          try {
            const personData = await jellyfin.queryMediaPage({
              parentId: viewId,
              personIds: personIds.join(','),
              statusFilter: status,
              sortMethod: sort,
              genre,
              year,
              nameStartsWithOrGreater: letter,
              includeItemTypes,
              startIndex: 0,
              limit: 0
            });
            if (isStale()) return;
            const seen = new Set(merged.map(it => it.Id));
            for (const it of personData.Items || []) {
              if (it?.Id && !seen.has(it.Id)) {
                seen.add(it.Id);
                merged.push(it);
              }
            }
          } catch (personErr) {
            // 演员匹配失败不影响标题搜索结果（精确演员模式下则为空，不混入标题噪声）
            console.warn('Person-based search failed:', personErr);
          }
        }
      }

      const items = sortMediaItems(merged, sort);
      setMediaItems(items);
      setTotalRecordCount(items.length);

      // 仅全量未筛选结果才写入全库缓存；筛选/搜索子集只更新内存状态
      if (items.length > 0 && isUnfilteredQuery) {
        saveFullCache(items, userViewsRef.current);
      }
    } catch (err) {
      console.error('Failed to load media items:', err);
      if (!isBackground && !isStale()) {
        setErrorText(err.message || '获取媒体列表失败');
      }
    } finally {
      if (!isBackground && !isStale()) setIsLoading(false);
    }
  }, []);

  // 固定演员筛选：按 PersonId 拉作品，与文本搜索互斥；传入数组时取多人并集
  const fetchActorMedia = useCallback(async (actor) => {
    const personIds = Array.isArray(actor)
      ? actor.map(a => a?.Id).filter(Boolean)
      : (actor?.Ids?.length ? actor.Ids : [actor?.Id].filter(Boolean));
    if (!jellyfin.auth.isConfigured || !selectedViewId || personIds.length === 0) return;
    const requestId = ++fetchRequestIdRef.current;
    setIsLoading(true);
    setErrorText('');
    try {
      const targetView = (userViewsRef.current || []).find(v => v.Id === selectedViewId);
      const isTvLibrary = targetView?.CollectionType === 'tvshows';
      const includeItemTypes = isTvLibrary ? 'Series' : (selectedViewId === 'all' ? 'Movie,Series,Video' : 'Movie,Video,Episode');
      let items = [];
      if (personIds.length <= 60) {
        const data = await jellyfin.queryMediaPage({
          parentId: selectedViewId,
          personIds: personIds.join(','),
          statusFilter: 'all',
          sortMethod,
          includeItemTypes,
          startIndex: 0,
          limit: 0
        });
        items = data.Items || [];
      } else {
        // 全选时 225 个 PersonId 的 URL 约 8.3KB，实测被 Jellyfin 判 414 URI Too Long：
        // 先拉当前库带 People 的轻量列表本地过滤，再按影片 Id 分批取完整卡片数据。
        const withPeople = await jellyfin.getItemsWithPeople(selectedViewId);
        if (requestId !== fetchRequestIdRef.current) return;
        const idSet = new Set(personIds);
        const matchedIds = (withPeople || [])
          .filter(it => (it.People || []).some(p => idSet.has(p.Id)))
          .map(it => it.Id)
          .filter(Boolean);
        for (let i = 0; i < matchedIds.length; i += 150) {
          const data = await jellyfin.queryMediaPage({
            parentId: selectedViewId,
            ids: matchedIds.slice(i, i + 150).join(','),
            statusFilter: 'all',
            sortMethod,
            includeItemTypes,
            startIndex: 0,
            limit: 0
          });
          if (requestId !== fetchRequestIdRef.current) return;
          items = items.concat(data.Items || []);
        }
      }
      if (requestId !== fetchRequestIdRef.current) return;
      const sorted = sortMediaItems(items, sortMethod);
      setMediaItems(sorted);
      setTotalRecordCount(sorted.length);
    } catch (err) {
      if (requestId === fetchRequestIdRef.current) {
        setErrorText(err.message || '获取演员作品失败');
      }
    } finally {
      if (requestId === fetchRequestIdRef.current) setIsLoading(false);
    }
  }, [selectedViewId, sortMethod]);

  const handleActorFilter = useCallback((actor) => {
    if (Array.isArray(actor) ? actor.length === 0 : !actor?.Id) return;
    actorFilterRef.current = actor;
    setActorFilter(actor);
    setSearchKeyword('');
    setStatusFilter('all');
    setSelectedGenre('');
    setSelectedYear('');
    setSelectedLetter('');
    fetchActorMedia(actor);
  }, [fetchActorMedia]);

  const handleClearActorFilter = useCallback(() => {
    actorFilterRef.current = null;
    setActorFilter(null);
    setSearchKeyword('');
  }, []);

  const handleSearchChange = useCallback((value) => {
    if (actorFilterRef.current) {
      actorFilterRef.current = null;
      setActorFilter(null);
    }
    setSearchKeyword(value);
  }, []);

  const clearActorFilterForControl = useCallback(() => {
    if (actorFilterRef.current) {
      actorFilterRef.current = null;
      setActorFilter(null);
      setSearchKeyword('');
    }
  }, []);

  const handleStatusFilterChange = useCallback((value) => {
    clearActorFilterForControl();
    setStatusFilter(value);
  }, [clearActorFilterForControl]);

  const handleGenreChange = useCallback((value) => {
    clearActorFilterForControl();
    setSelectedGenre(value);
  }, [clearActorFilterForControl]);

  const handleYearChange = useCallback((value) => {
    clearActorFilterForControl();
    setSelectedYear(value);
  }, [clearActorFilterForControl]);

  const handleLetterChange = useCallback((value) => {
    clearActorFilterForControl();
    setSelectedLetter(value);
  }, [clearActorFilterForControl]);

  // Debounced search / filter trigger
  const searchTimeoutRef = useRef(null);
  const isFirstMountRef = useRef(true);

  useEffect(() => {
    if (!jellyfin.auth.isConfigured || !selectedViewId) return;
    if (actorFilterRef.current) return; // 固定演员筛选由 handleActorFilter 单独拉取

    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);

    searchTimeoutRef.current = setTimeout(() => {
      const isBg = isFirstMountRef.current && mediaItems.length > 0;
      isFirstMountRef.current = false;

      fetchAllMedia(selectedViewId, searchKeyword, statusFilter, sortMethod, selectedGenre, selectedYear, selectedLetter, isBg);
    }, searchKeyword ? 300 : 0);

    return () => {
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    };
  }, [selectedViewId, searchKeyword, statusFilter, sortMethod, selectedGenre, selectedYear, selectedLetter, actorFilter, fetchAllMedia]);

  // 手机判定：窄屏或触屏设备（横屏手机 innerWidth 超 768 也要默认取中）
  const isPhoneViewport = () =>
    typeof window !== 'undefined' && (window.innerWidth < 768 ||
      (navigator.maxTouchPoints > 1 && window.innerWidth < 1200));

  // 手机单开浮窗是否默认进入三屏取中铺满（全局设置 mobileOpenMode，'float' = 普通浮窗）
  const phoneAutoCrop = () =>
    isPhoneViewport() && getPlaybackDefaults().mobileOpenMode !== 'float';

  // ==================== FLOATING 3-WINDOW PIP SYSTEM ====================
  // 安卓壳 v1 为单实例原生播放：网页浮窗窗格画面会被原生层接管（互相顶替），
  // 多窗同播属 v2 多实例范围，入口直接降级提示
  // 返回窗 id（同一 tick 连开多窗时 ref 镜像同步推导，第二次调用能看到第一次的结果）
  const handleOpenFloatingWindow = useCallback((item, startSecond = null, openOpts = null) => {
    if (!item?.Id) return null;
    const prev = floatingWindowsRef.current;

    const newId = `win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    // openOpts.noAutoCrop：跳过手机默认取中铺满（独占形态挂载即关掉其他窗）
    const noAutoCrop = !!openOpts?.noAutoCrop;
    let next;
    if (prev.length < 3) {
      const occupiedSlots = prev.map(w => w.slotIndex);
      const targetSlot = [0, 1, 2].find(s => !occupiedSlots.includes(s)) ?? prev.length;
      // 手机上单开浮窗默认三屏取中铺满（窗口挂 autoCrop 标记，多窗补齐不触发；
      // 全局设置选「普通浮窗」时不取中）
      const autoCrop = noAutoCrop ? false : phoneAutoCrop();
      next = [
        ...prev,
        {
          id: newId,
          slotIndex: targetSlot,
          item,
          startSecond,
          timestamp: Date.now(),
          autoCrop
        }
      ];
    } else {
      // If all 3 slots full: remove oldest window, shift following windows forward (下一个顶上来), and add new item to tail slot 2
      const sortedByTime = [...prev].sort((a, b) => a.timestamp - b.timestamp);
      const oldest = sortedByTime[0];
      const remaining = prev.filter(w => w.id !== oldest.id);
      const shifted = remaining.map(w => {
        if (w.slotIndex > oldest.slotIndex) {
          return { ...w, slotIndex: w.slotIndex - 1 };
        }
        return w;
      });

      next = [
        ...shifted,
        {
          id: newId,
          slotIndex: 2,
          item,
          startSecond,
          timestamp: Date.now(),
          autoCrop: noAutoCrop ? false : phoneAutoCrop()
        }
      ];
    }
    floatingWindowsRef.current = next;
    setFloatingWindows(next);
    return newId;
  }, []);

  // 桌面壳（desktop-faraday）多窗口入口：按 itemId 打开页面浮窗（浮窗内由页面原生播放）
  useEffect(() => {
    const onOpenFloating = (e) => {
      const itemId = e.detail?.itemId;
      if (!itemId) return;
      const item = mediaItems.find((m) => m.Id === itemId);
      if (item) handleOpenFloatingWindow(item);
    };
    window.addEventListener('faraday:open-floating', onOpenFloating);
    return () => window.removeEventListener('faraday:open-floating', onOpenFloating);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaItems]);

  // ==================== 海报卡迷你浮窗（媒体库卡片右下角播放按钮） ====================
  // 独立于常规三窗系统（slotIndex 100+ 序列，customLayout 定尺寸锚海报卡旁），
  // 互不挤占槽位；最多 2 个，超出逐出最旧。
  const [miniWindows, setMiniWindows] = useState([]);
  const miniSeqRef = useRef(0);

  const handleOpenMiniWindow = useCallback((item, anchorRect, startSecond = null) => {
    if (!item?.Id) return;
    // 该条目已在常规浮窗播放：不另开迷你窗（同条目双会话会被原生互斥顶掉），
    // 重定位到既有浮窗
    if (floatingWindowsRef.current.some(w => w.item.Id === item.Id)) {
      handleOpenFloatingWindow(item, startSecond);
      return;
    }
    setMiniWindows(prev => {
      if (prev.some(w => w.item.Id === item.Id)) return prev; // 已开不重复
      const win = {
        id: `mini-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        slotIndex: 100 + (miniSeqRef.current++),
        item,
        startSecond,
        timestamp: Date.now(),
        mini: true,
        customLayout: calculateMiniStyle(anchorRect)
      };
      const next = [...prev, win];
      return next.length > 2 ? next.slice(1) : next; // 逐出最旧
    });
  }, []);

  const handleCloseMiniWindowByItem = useCallback((itemId) => {
    setMiniWindows(prev => prev.filter(w => w.item.Id !== itemId));
  }, []);

  const handleCloseMiniWindowById = useCallback((winId) => {
    setMiniWindows(prev => prev.filter(w => w.id !== winId));
  }, []);

  // 卡片按钮①的暂停/恢复：翻窗口记录的 cardPaused，FloatingVideoWindow
  // 监听该字段驱动播放；窗内 ⏯ 的实际播放状态经 onPlayingChange 回写保持同步
  const handleToggleMiniPause = useCallback((itemId) => {
    setMiniWindows(prev => prev.map(w => w.item.Id === itemId ? { ...w, cardPaused: !(w.cardPaused === true) } : w));
  }, []);

  const handleMiniPlayingChange = useCallback((itemId, playing) => {
    setMiniWindows(prev => prev.map(w => w.item.Id === itemId ? { ...w, cardPaused: !playing } : w));
  }, []);


  // 影院/VR Modal 上一个·下一个：合并查找域（mediaItems ∪ floatingWindows），
  // 悬浮窗来源的条目不在 mediaItems 时也能定位相邻条目
  const modalNavPool = useMemo(() => {
    const seen = new Set();
    const pool = [];
    for (const it of [...mediaItems, ...floatingWindows.map(w => w.item)]) {
      if (it?.Id && !seen.has(it.Id)) {
        seen.add(it.Id);
        pool.push(it);
      }
    }
    return pool;
  }, [mediaItems, floatingWindows]);

  const navigateModalItem = useCallback((currentItem, direction) => {
    if (!currentItem?.Id || modalNavPool.length === 0) return;
    const idx = modalNavPool.findIndex(it => it.Id === currentItem.Id);
    if (idx === -1) {
      setModalPlayingItem(modalNavPool[0]);
      return;
    }
    const nextIdx = idx + direction;
    if (nextIdx >= 0 && nextIdx < modalNavPool.length) {
      setModalPlayingItem(modalNavPool[nextIdx]);
    }
  }, [modalNavPool]);

  const navigateVrItem = useCallback((currentItem, direction) => {
    if (!currentItem?.Id || modalNavPool.length === 0) return;
    const idx = modalNavPool.findIndex(it => it.Id === currentItem.Id);
    if (idx === -1) {
      setVrPlayingItem(modalNavPool[0]);
      return;
    }
    const nextIdx = idx + direction;
    if (nextIdx >= 0 && nextIdx < modalNavPool.length) {
      setVrPlayingItem(modalNavPool[nextIdx]);
    }
  }, [modalNavPool]);

  // 安卓壳：网页 VR 弹窗拿不到帧（播放由原生接管），VR 入口一律改开
  // 影院弹窗（原生自动检测 VR 内容进 VrPlayerActivity，⋮ 菜单可强制）
  const handlePlayVr = useCallback((item) => {
    if (isNativePlayerAvailable()) {
      setModalPlayingItem(item);
      return;
    }
    setVrPlayingItem(item);
  }, []);

  // Single item playback handler (Direct floating window playback)
  // 返回窗 id（Series 解析失败落详情页等场景返回 null）——双窗联动配对用
  const handlePlaySingleItem = useCallback(async (item, startSecond = null, openOpts = null) => {
    if (!item) return null;
    if (item.Type === 'Series') {
      try {
        const nextUps = await jellyfin.getNextUp(item.Id, 1);
        if (nextUps && nextUps.length > 0 && nextUps[0].SeriesId === item.Id) {
          return handleOpenFloatingWindow(nextUps[0], startSecond, openOpts);
        }
        const eps = await jellyfin.getEpisodes(item.Id);
        if (eps && eps.length > 0) {
          const unplayedEp = eps.find(e => !e.UserData?.Played) || eps[0];
          return handleOpenFloatingWindow(unplayedEp, startSecond, openOpts);
        }
      } catch (e) {
        console.warn('Failed to resolve episode for series playback:', e);
      }
      setDetailItem(item);
      return null;
    }
    return handleOpenFloatingWindow(item, startSecond, openOpts);
  }, [handleOpenFloatingWindow]);

  // Full-screen / modal player playback handler
  const handlePlayModal = useCallback(async (item) => {
    if (!item) return;
    if (item.Type === 'Series') {
      try {
        const nextUps = await jellyfin.getNextUp(item.Id, 1);
        if (nextUps && nextUps.length > 0 && nextUps[0].SeriesId === item.Id) {
          setModalPlayingItem(nextUps[0]);
          return;
        }
        const eps = await jellyfin.getEpisodes(item.Id);
        if (eps && eps.length > 0) {
          const unplayedEp = eps.find(e => !e.UserData?.Played) || eps[0];
          setModalPlayingItem(unplayedEp);
          return;
        }
      } catch (e) {
        console.warn('Failed to resolve episode for modal playback:', e);
      }
      setDetailItem(item);
      return;
    }
    setModalPlayingItem(item);
  }, []);

  // Play a random single video (prioritizes unplayed from current filter pool)
  const handlePlayRandomItem = useCallback(() => {
    const pool = currentFilteredItemsRef.current.length > 0 ? currentFilteredItemsRef.current : mediaItems;
    if (pool.length === 0) return;

    const unplayed = pool.filter(it => !it.UserData?.Played);
    const candidatePool = unplayed.length > 0 ? unplayed : pool;
    const randomItem = candidatePool[Math.floor(Math.random() * candidatePool.length)] || pool[0];

    if (randomItem) {
      handlePlaySingleItem(randomItem);
    }
  }, [mediaItems, handlePlaySingleItem]);

  // Top up floating windows to targetCount with random videos (keeps current windows playing, 缺几补几)
  const handleTopUpFloatingWindows = useCallback((targetCount) => {
    setFloatingWindows(prev => {
      if (prev.length >= targetCount) return prev;
      const pool = currentFilteredItemsRef.current.length > 0 ? currentFilteredItemsRef.current : mediaItemsRef.current;
      if (pool.length === 0) return prev;

      const activeIds = new Set(prev.map(w => w.item.Id));
      const notOpen = pool.filter(it => !activeIds.has(it.Id));
      if (notOpen.length === 0) return prev;

      const unplayed = notOpen.filter(it => !it.UserData?.Played);
      const candidatePool = unplayed.length > 0 ? unplayed : notOpen;

      // Fisher-Yates 均匀洗牌
      const shuffled = [...candidatePool];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const selected = shuffled.slice(0, targetCount - prev.length);

      const now = Date.now();
      // 副窗（非主窗位）一律暂停起播仅缓冲；主窗位照常播放
      return [
        ...prev,
        ...selected.map((it, idx) => ({
          id: `win-${now}-${prev.length + idx}`,
          slotIndex: prev.length + idx,
          item: it,
          timestamp: now + idx,
          startPaused: prev.length + idx > 0
        }))
      ];
    });
  }, []);

  // Top up to 2 random videos (Mobile / Tablet / Desktop; current windows keep playing)
  const handleOpenRandom2Windows = useCallback(() => {
    handleTopUpFloatingWindows(2);
  }, [handleTopUpFloatingWindows]);

  // Top up to 3 random videos (1大+2小; current windows keep playing)
  const handleOpenRandom3Windows = useCallback(() => {
    handleTopUpFloatingWindows(3);
  }, [handleTopUpFloatingWindows]);

  // Close floating window (removes window, subsequent windows shift forward; auto-refills if enabled)
  const handleCloseFloatingWindow = useCallback((targetSlotOrId) => {
    setFloatingWindows(prev => {
      const target = prev.find(w => w.id === targetSlotOrId || w.slotIndex === targetSlotOrId);
      if (!target) return prev;
      const closedSlotIndex = target.slotIndex;
      const remaining = prev.filter(w => w.id !== target.id);
      const shifted = remaining.map(w => {
        if (w.slotIndex > closedSlotIndex) {
          const newSlot = w.slotIndex - 1;
          // 晋升为主窗（slot 0）的暂停副窗自动开始播放（组件监听 startPaused true→false 起播）；
          // 晋升后仍是副窗的保持原暂停状态
          return { ...w, slotIndex: newSlot, ...(newSlot === 0 ? { startPaused: false } : {}) };
        }
        return w;
      });

      // Auto refill if enabled
      if (autoRefillFloatingWindowsRef.current) {
        const pool = currentFilteredItemsRef.current.length > 0
          ? currentFilteredItemsRef.current
          : mediaItemsRef.current;
        if (pool.length > 0) {
          const activeIds = new Set(shifted.map(w => w.item.Id));
          const unplayed = pool.filter(it => !it.UserData?.Played && !activeIds.has(it.Id));
          const candidatePool = unplayed.length > 0 ? unplayed : pool.filter(it => !activeIds.has(it.Id));
          const randomItem = candidatePool[Math.floor(Math.random() * candidatePool.length)] || pool[0];

          if (randomItem && !activeIds.has(randomItem.Id)) {
            const tailSlot = shifted.length;
            return [
              ...shifted,
              {
                id: `win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                slotIndex: tailSlot,
                item: randomItem,
                timestamp: Date.now(),
                autoCrop: !!target.crop,
                // 补位新窗为副窗位，暂停起播仅缓冲（tailSlot 0 = 补主窗位，照常播放）
                startPaused: tailSlot > 0
              }
            ];
          }
        }
      }

      return shifted;
    });
  }, []);

  // Skip video in floating window (destroys current window, shifts next windows forward, and spawns new random item from current filtered pool at tail slot)
  const handleSkipFloatingWindow = useCallback((targetSlotOrId) => {
    setFloatingWindows(prev => {
      const target = prev.find(w => w.id === targetSlotOrId || w.slotIndex === targetSlotOrId);
      if (!target) return prev;
      const skippedSlotIndex = target.slotIndex;

      // 1. Remove current window and shift following windows forward
      const remaining = prev.filter(w => w.id !== target.id);
      const shifted = remaining.map(w => {
        if (w.slotIndex > skippedSlotIndex) {
          const newSlot = w.slotIndex - 1;
          // 与关窗路径同款晋升自动播：播完/跳过换片后晋升到 slot 0 的暂停副窗自动开始播放
          return { ...w, slotIndex: newSlot, ...(newSlot === 0 ? { startPaused: false } : {}) };
        }
        return w;
      });

      // 2. Pick a new random unplayed video from current filtered media pool
      const pool = currentFilteredItemsRef.current.length > 0 
        ? currentFilteredItemsRef.current 
        : mediaItemsRef.current;
      if (pool.length === 0) return shifted;

      const activeIds = new Set(shifted.map(w => w.item.Id));
      const unplayed = pool.filter(it => !it.UserData?.Played && !activeIds.has(it.Id));
      const candidatePool = unplayed.length > 0 ? unplayed : pool.filter(it => !activeIds.has(it.Id));
      const randomItem = candidatePool[Math.floor(Math.random() * candidatePool.length)] || pool[0];

      if (!randomItem) return shifted;

      const tailSlot = shifted.length; // e.g. slot 2 if 2 active, slot 1 if 1 active
      return [
        ...shifted,
        {
          id: `win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          slotIndex: tailSlot,
          item: randomItem,
          timestamp: Date.now(),
          autoCrop: !!target.crop,
          // 换片补位的新窗为副窗位，暂停起播仅缓冲（tailSlot 0 = 顶替主窗位，照常播放）
          startPaused: tailSlot > 0
        }
      ];
    });
  }, []);

  // Raise a floating window above the others (z-index based; 不重排数组，避免 mousedown 时移动 DOM 吞掉后续 click/auxclick)
  const [frontFloatingId, setFrontFloatingId] = useState(null);
  const handleBringFloatingToFront = useCallback((winId) => {
    setFrontFloatingId(prev => (prev === winId ? prev : winId));
  }, []);

  // 铺满模式：目标窗放大到页面可用区域最大，其余浮窗全部关闭。
  // chromeH 为点击瞬间测得的窗内头部+控制条高度，几何一次算到位
  const handleMaximizeFloatingWindow = useCallback((winId, chromeH) => {
    setFloatingWindows(prev => {
      const target = prev.find(w => w.id === winId);
      if (!target) return prev;
      return [{ ...target, isMaximized: true, chromeH }];
    });
  }, []);

  // 三屏取中铺满：仅保留目标窗口（其余窗口关闭，语义同铺满），窗口自身重算竖屏铺满几何
  const handleExclusiveFloatingWindow = useCallback((winId) => {
    setFloatingWindows(prev => {
      const target = prev.find(w => w.id === winId);
      if (!target) return prev;
      return [target];
    });
  }, []);

  // 手机返回手势/返回键：浮窗打开时 push 同 URL 历史态，popstate 关最新浮窗而非退页
  const floatingWindowsRef = useRef([]);
  const prevWinCountRef = useRef(0);
  useEffect(() => { floatingWindowsRef.current = floatingWindows; }, [floatingWindows]);

  // ==================== 浮窗链接组（N 窗联动：播放/暂停 + 相对快进快退） ====================
  // null=无链接组；否则 windowLinkGroup 形态 { ids:[加入顺序，ids[0]=基准窗], seekSeq,
  // seekCmds, playSeq, playCmds }。窗间互不知晓：窗 → App 中继 → 命令字段下发到
  // 其余成员（组件端 seq 去重接收）。规则：第一个点链接的窗不变（成为基准），
  // 后续加入的直接对齐基准窗当前进度；点按钮再取消 = 退出链接组。
  const [syncState, setSyncState] = useState(null);
  // 各窗最近一次上报的播放位置（ref：只读不渲染，加入链接时取基准窗进度用）
  const syncPositionsRef = useRef({});

  // 链接开关（浮窗标题栏链接按钮）：加入/退出链接组
  const handleSyncToggle = useCallback((winId) => {
    setSyncState(prev => toggleLinkMembership(prev, winId, syncPositionsRef.current[prev?.ids[0]]));
  }, []);

  // 链接中各窗的播放位置上报（timeupdate 节流 ~1s，仅链接中上报）
  const handleSyncPosition = useCallback((winId, time) => {
    syncPositionsRef.current[winId] = time;
  }, []);

  const handleSyncSeek = useCallback((fromWinId, fromTime, toTime) => {
    setSyncState(prev => relayRelativeSeek(prev, fromWinId, fromTime, toTime));
  }, []);

  const handleSyncPlay = useCallback((fromWinId, paused) => {
    setSyncState(prev => relayPlayPause(prev, fromWinId, paused));
  }, []);

  // 链接组修剪兜底：任一成员窗消失（关闭/挤掉/删除）即退出链接组，组空即散；
  // ⏭ 换片不改窗 id，链接保留。顺带清理位置表里已消失的窗
  useEffect(() => {
    if (!syncState) return;
    const aliveIds = new Set(floatingWindows.map(w => w.id));
    const alive = syncState.ids.filter(x => aliveIds.has(x));
    if (alive.length !== syncState.ids.length) {
      setSyncState(alive.length ? { ...syncState, ids: alive } : null);
    }
    for (const winId of Object.keys(syncPositionsRef.current)) {
      if (!aliveIds.has(winId)) delete syncPositionsRef.current[winId];
    }
  }, [floatingWindows, syncState]);

  const winHistoryPushedRef = useRef(0);
  const ignoreWinPopRef = useRef(false);
  const closingViaPopRef = useRef(false);
  const miniWindowsRef = useRef([]);
  useEffect(() => { miniWindowsRef.current = miniWindows; }, [miniWindows]);

  // 安卓壳返回手势/按键的网页侧处理器：原生 dispatcher 调它，返回 'exit'
  // 时原生才退出 app。语义与手机浏览器后退一致——关详情页 > 关最新浮窗 >
  // 关迷你窗 > 关影院弹窗 > 关多选层（触发其自身 popstate 流程）> 退出。
  // 浏览器端无人调用，零影响。
  useEffect(() => {
    window.__faradayHandleBack = () => {
      if (window.__faradayLayerActive) {
        window.history.back(); // 多选层的 pushState 条目走其自身 popstate 关闭流程
        return 'consumed';
      }
      // 详情页优先级高于浮窗：海报点进详情后按返回只关详情，绝不退出网页/app
      if (detailItemRef.current) {
        window.history.back(); // 详情哨兵 popstate 回调负责 setDetailItem(null)
        return 'consumed';
      }
      const wins = floatingWindowsRef.current;
      if (wins.length > 0) {
        const newest = [...wins].sort((a, b) => b.timestamp - a.timestamp)[0];
        closingViaPopRef.current = true;
        handleCloseFloatingWindow(newest.id);
        return 'consumed';
      }
      const minis = miniWindowsRef.current;
      if (minis.length > 0) {
        const newestMini = [...minis].sort((a, b) => b.timestamp - a.timestamp)[0];
        handleCloseMiniWindowById(newestMini.id);
        return 'consumed';
      }
      if (modalPlayingItemRef.current) {
        setModalPlayingItem(null);
        return 'consumed';
      }
      return 'exit';
    };
    return () => { delete window.__faradayHandleBack; };
  }, [handleCloseFloatingWindow]);

  useEffect(() => {
    const onPopState = () => {
      // 返回哨兵协调器的程序性 pop（consumeSentinel 的 history.go(-1)）：协调器已
      // 置 __faradaySuppressWinPopOnce，本处理器同样忽略（竞态：多选清场+开双窗
      // 联动时 popstate 落在开窗之后会误关最新窗，2026-11-10）
      if (window.__faradaySuppressWinPopOnce) {
        window.__faradaySuppressWinPopOnce = false;
        return;
      }
      // 详情页哨兵已消费本次后退（backSentinel 监听器先于本处理器执行）：
      // 让出本次 pop，避免一次后退既关详情又顺手关掉正在播放的浮窗
      if (window.__faradayDetailPopHandled) {
        window.__faradayDetailPopHandled = false;
        return;
      }
      if (ignoreWinPopRef.current) {
        ignoreWinPopRef.current = false;
        return;
      }
      // 多选批量栏/操作面板的返回哨兵层激活时，后退归协调器处理（先关多选层）
      if (window.__faradayLayerActive) return;
      const wins = floatingWindowsRef.current;
      if (wins.length > 0) {
        // 后退 = 关闭最新打开的浮窗（一个个退）
        const newest = [...wins].sort((a, b) => b.timestamp - a.timestamp)[0];
        winHistoryPushedRef.current = Math.max(0, winHistoryPushedRef.current - 1);
        closingViaPopRef.current = true;
        handleCloseFloatingWindow(newest.id);
      }
      // 无浮窗时不拦截，浏览器正常后退
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [handleCloseFloatingWindow]);

  // 详情页返回哨兵：与多选层/剧集页共用全局返回协调器。详情打开时压入同 URL 历史态，
  // 手机浏览器后退/安卓壳返回只关详情页，不再退出整个网页（与播放/多选后退语义一致）。
  // 必须声明在下方浮窗历史 effect 之前：详情→开浮窗同批发生时先消费详情历史态、
  // 再压浮窗历史态，保证浏览器历史栈与浮窗计数一一对应。
  const detailActive = !!detailItem;
  const prevDetailActiveRef = useRef(false);
  useEffect(() => {
    const was = prevDetailActiveRef.current;
    if (detailActive && !was) {
      pushSentinel(() => {
        window.__faradayDetailPopHandled = true; // 让 App 的 onPopState 别再关浮窗
        setDetailItem(null);
      });
    } else if (!detailActive && was) {
      consumeSentinel();
    }
    prevDetailActiveRef.current = detailActive;
  }, [detailActive]);

  useEffect(() => {
    const isPhone = window.innerWidth < 768 ||
      (navigator.maxTouchPoints > 1 && window.innerWidth < 1200);
    if (!isPhone) {
      prevWinCountRef.current = floatingWindows.length;
      return;
    }
    const prev = prevWinCountRef.current;
    const curr = floatingWindows.length;
    if (curr > prev) {
      // 每开一窗 push 一个同 URL 历史态（后退手势由此接管）
      for (let i = 0; i < curr - prev; i++) {
        window.history.pushState({ faradayWin: true }, '');
        winHistoryPushedRef.current++;
      }
    } else if (curr < prev) {
      const diff = prev - curr;
      if (closingViaPopRef.current) {
        // popstate 已消费对应历史态，只同步计数
        closingViaPopRef.current = false;
        winHistoryPushedRef.current = Math.max(0, winHistoryPushedRef.current - diff);
      } else {
        // UI 主动关闭（✕/滑关）：消费对应历史态，保持返回键语义同步
        if (winHistoryPushedRef.current >= diff) {
          ignoreWinPopRef.current = true;
          suppressPopOnce(); // 程序性后退：防止返回哨兵协调器误消费多选层
          window.history.go(-diff);
          winHistoryPushedRef.current -= diff;
        }
      }
    }
    prevWinCountRef.current = curr;
  }, [floatingWindows.length]);

  // 窗口形态（是否取中铺满）回报，存到窗口记录上供换片继承
  const handleCropChangeWindow = useCallback((winId, crop) => {
    console.log('[crop-report]', winId, crop);
    setFloatingWindows(prev => prev.map(w => w.id === winId ? { ...w, crop } : w));
  }, []);

  const handleUpdateItem = useCallback((updatedItem) => {
    if (!updatedItem?.Id) return;
    setMediaItems(prev => prev.map(item => item.Id === updatedItem.Id ? { ...item, ...updatedItem } : item));
    setFloatingWindows(prev => prev.map(w => w.item.Id === updatedItem.Id ? { ...w, item: { ...w.item, ...updatedItem } } : w));
    updateItemInCache(updatedItem);
  }, []);

  // 刮削应用后台任务：点「应用」立即关窗，服务器慢慢下载图片/重建元数据，
  // 完成后拉全量详情把新海报标题同步到媒体库与浮窗。完成/失败条目停留数秒后消失。
  const [metadataJobs, setMetadataJobs] = useState([]); // { id, name, status: running|done|failed }
  const metadataJobSeqRef = useRef(0);
  const metadataJobTimersRef = useRef({});
  const handleApplyMetadataBackground = useCallback((item, selectedResult) => {
    if (!item?.Id || !selectedResult) return;
    const jobId = ++metadataJobSeqRef.current;
    const displayName = selectedResult.Name || item.Name || '未知条目';
    setMetadataJobs(prev => [...prev, { id: jobId, name: displayName, status: 'running' }]);
    const settle = (status) => {
      setMetadataJobs(prev => prev.map(j => j.id === jobId ? { ...j, status } : j));
      // 完成提示停留 6s 后移除，避免指示器无限堆积
      metadataJobTimersRef.current[jobId] = setTimeout(() => {
        setMetadataJobs(prev => prev.filter(j => j.id !== jobId));
        delete metadataJobTimersRef.current[jobId];
      }, 6000);
    };
    (async () => {
      try {
        await jellyfin.applyRemoteMetadata(item.Id, selectedResult, true);
        const fresh = await jellyfin.getItemDetails(item.Id).catch(() => null);
        handleUpdateItem(fresh || {
          ...item,
          Name: displayName,
          ProductionYear: selectedResult.ProductionYear || item.ProductionYear
        });
        settle('done');
      } catch (err) {
        console.error('后台应用刮削数据失败:', err);
        settle('failed');
      }
    })();
  }, [handleUpdateItem]);

  const handleDeleteItem = useCallback((deletedId) => {
    setMediaItems(prev => prev.filter(item => item.Id !== deletedId));
    setFloatingWindows(prev => {
      const target = prev.find(w => w.item.Id === deletedId);
      const remaining = prev.filter(w => w.item.Id !== deletedId);
      // 删除的不是打开中的窗：不影响浮窗布局，也不补新窗
      if (!target) return prev;
      // 被删窗空出的位置由后续窗递进补齐（按原顺序重排 slot），晋升到 slot 0 的自动播放（与关窗路径同款）
      const refiled = remaining
        .sort((a, b) => a.slotIndex - b.slotIndex)
        .map((w, idx) => ({ ...w, slotIndex: idx, ...(idx === 0 ? { startPaused: false } : {}) }));
      // 关窗自动补窗（若开启）：补一部到尾位（补的是主窗位时照常播放）
      if (autoRefillFloatingWindowsRef.current) {
        const pool = currentFilteredItemsRef.current.length > 0
          ? currentFilteredItemsRef.current
          : mediaItemsRef.current;
        const activeIds = new Set(refiled.map(w => w.item.Id));
        const notOpen = pool.filter(it => !activeIds.has(it.Id));
        if (notOpen.length > 0) {
          const unplayed = notOpen.filter(it => !it.UserData?.Played);
          const candidatePool = unplayed.length > 0 ? unplayed : notOpen;
          const randomItem = candidatePool[Math.floor(Math.random() * candidatePool.length)] || pool[0];
          if (randomItem && !activeIds.has(randomItem.Id)) {
            const tailSlot = refiled.length;
            return [
              ...refiled,
              {
                id: `win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                slotIndex: tailSlot,
                item: randomItem,
                timestamp: Date.now(),
                autoCrop: !!target.crop,
                startPaused: tailSlot > 0
              }
            ];
          }
        }
      }
      return refiled;
    });
    setTotalRecordCount(prev => Math.max(0, prev - 1));
    deleteItemFromCache(deletedId);
  }, []);

  const handleLoginSuccess = () => {
    // 记住该账号到多账号列表（P14），便于一键切换；
    // 仅当勾选"记住登录状态"（凭据持久化到 localStorage）时才记住服务器
    const persisted = (() => {
      try { return !!localStorage.getItem('jellyfin_faraday_auth'); } catch { return false; }
    })();
    if (persisted) saveAccount(jellyfin.auth);
    setIsAuthenticated(true);
    setIsLoginModalOpen(false);
    setSessionSeq(seq => seq + 1);
    fetchAllMedia(selectedViewId, searchKeyword, statusFilter, sortMethod, selectedGenre, selectedYear, selectedLetter);
  };

  // 多账号一键切换（P14）：写入凭据 → 重置视图状态 → 触发重新水合（IndexedDB 按 服务器+用户 隔离）
  const handleSwitchAccount = useCallback((account) => {
    if (!account?.token || !account?.userId) return;
    fetchRequestIdRef.current++;
    jellyfin.saveAuth({
      serverUrl: account.serverUrl,
      token: account.token,
      userId: account.userId,
      username: account.username,
      isConfigured: true
    }, true);
    saveAccount(jellyfin.auth);

    setFloatingWindows([]);
    setModalPlayingItem(null);
    setVrPlayingItem(null);
    setEditingItem(null);
    setIdentifyingItem(null);
    setDetailItem(null);
    setShowStatsModal(false);
    setIsSettingsModalOpen(false);
    setIsLoginModalOpen(false);
    setIsAuthenticated(true);
    setMediaItems([]);
    setTotalRecordCount(0);
    actorFilterRef.current = null;
    setActorFilter(null);
    setSearchKeyword('');
    setStatusFilter('all');
    setSelectedGenre('');
    setSelectedYear('');
    setSelectedLetter('');
    // 清除视图记忆，避免沿用上一账号的库视图
    localStorage.removeItem(STORAGE_KEY_VIEW);
    setSelectedViewId('');
    isFirstMountRef.current = true;
    setSessionSeq(seq => seq + 1);
  }, []);

  // 影院播放：剧集自动连播 / 下一集按钮切换
  const handleSwitchTheaterItem = useCallback((nextItem) => {
    if (nextItem?.Id) setModalPlayingItem(nextItem);
  }, []);

  // 浮窗：播放完自动切到下一集（替换该窗口的条目，保留窗口位置）
  const handleSwitchWindowItem = useCallback((currentItemId, newItem) => {
    if (!newItem?.Id) return;
    setFloatingWindows(prev => prev.map(w =>
      w.item.Id === currentItemId
        ? { ...w, item: newItem, startSecond: null, timestamp: Date.now() }
        : w
    ));
  }, []);

  // ==================== 浮窗宿主桥（壳级浮层，可选） ====================
  // 宿主存在时浮窗由壳层（如 desktop-faraday 的透明浮层窗口）渲染：本页只做状态控制方，
  // 发布快照并接收浮层回传的交互事件；没有宿主时下面渲染条件成立，原样走页面内 DOM 浮窗。
  const floatHostHandlersRef = useRef(null);
  floatHostHandlersRef.current = {
    'main.closeWindow': (a) => handleCloseFloatingWindow(a[0]),
    'main.skipWindow': (a) => handleSkipFloatingWindow(a[0]),
    'main.expandWindow': (a) => setModalPlayingItem(a[0] || null),
    'main.maximizeWindow': (a) => handleMaximizeFloatingWindow(a[0], a[1]),
    'main.exclusiveWindow': (a) => handleExclusiveFloatingWindow(a[0]),
    'main.cropChangeWindow': (a) => handleCropChangeWindow(a[0], a[1]),
    'main.bringToFront': (a) => handleBringFloatingToFront(a[0]),
    'main.updateItem': (a) => handleUpdateItem(a[0]),
    'main.deleteItem': (a) => handleDeleteItem(a[0]),
    'main.switchItem': (a) => handleSwitchWindowItem(a[0], a[1]),
    'main.syncSeek': (a) => handleSyncSeek(a[0], a[1], a[2]),
    'main.syncPlay': (a) => handleSyncPlay(a[0], a[1]),
    'main.syncToggle': (a) => handleSyncToggle(a[0]),
    'main.syncPosition': (a) => handleSyncPosition(a[0], a[1]),
    'mini.closeWindow': (a) => handleCloseMiniWindowById(a[0]),
    'mini.skipWindow': (a) => handleCloseMiniWindowById(a[0]),
    'mini.expandWindow': (a) => setModalPlayingItem(a[0] || null),
    'mini.updateItem': (a) => handleUpdateItem(a[0]),
    'mini.deleteItem': (a) => handleDeleteItem(a[0]),
    'mini.playingChange': (a) => handleMiniPlayingChange(a[0], a[1])
  };

  useEffect(() => {
    if (!floatHost) return;
    try {
      floatHost.publish({
        mainWindows: floatingWindows,
        miniWindows,
        frontWindowId: frontFloatingId,
        syncedIds: syncState?.ids || null,
        syncSeekCommands: syncState?.seekCmds || null,
        syncPlayCommands: syncState?.playCmds || null
      });
    } catch (err) {
      console.warn('[faraday] float host publish failed:', err);
    }
  }, [floatHost, floatingWindows, miniWindows, frontFloatingId, syncState]);

  useEffect(() => {
    if (!floatHost) return undefined;
    // 页面卸载/重载时清空浮层（防止旧快照残留）
    return () => {
      try {
        floatHost.publish({
          mainWindows: [],
          miniWindows: [],
          frontWindowId: null,
          syncedIds: null,
          syncSeekCommands: null,
          syncPlayCommands: null
        });
      } catch { /* ignore */ }
    };
  }, [floatHost]);

  useEffect(() => {
    if (!floatHost) return undefined;
    return floatHost.onEvent((msg) => {
      if (!msg || typeof msg.kind !== 'string') return;
      const handler = floatHostHandlersRef.current?.[msg.kind];
      if (!handler) return;
      try {
        handler(Array.isArray(msg.args) ? msg.args : []);
      } catch (err) {
        console.warn('[faraday] float host event failed:', msg.kind, err);
      }
    });
  }, [floatHost]);

  const handleLogout = async () => {
    // 递增请求序号使所有在途 fetch 响应失效（登出后不再写入状态/缓存）
    fetchRequestIdRef.current++;
    const prevServer = jellyfin.auth.serverUrl;
    const prevUser = jellyfin.auth.userId;
    jellyfin.clearAuth();
    await clearLibraryCache(prevServer, prevUser);
    setIsAuthenticated(false);
    setMediaItems([]);
    setTotalRecordCount(0);
    actorFilterRef.current = null;
    setActorFilter(null);
    setUserViews([]);
    setFloatingWindows([]);
    localStorage.removeItem(STORAGE_KEY_VIEW);
    setModalPlayingItem(null);
    setVrPlayingItem(null);
    setSelectedViewId('');
    setIsLoginModalOpen(true);
  };

  // Server-side library scan & metadata refresh (Scans disk for newly added movies)
  const handleServerRefreshLibrary = useCallback(async () => {
    setIsLoading(true);
    try {
      await jellyfin.refreshLibrary(selectedViewId);
      await new Promise(r => setTimeout(r, 1200));
      if (actorFilterRef.current) {
        await fetchActorMedia(actorFilterRef.current);
      } else {
        await fetchAllMedia(selectedViewId, searchKeyword, statusFilter, sortMethod, selectedGenre, selectedYear, selectedLetter);
      }
    } catch (err) {
      console.error('Failed to refresh library metadata on server:', err);
    } finally {
      setIsLoading(false);
    }
  }, [selectedViewId, searchKeyword, statusFilter, sortMethod, selectedGenre, selectedYear, selectedLetter, fetchAllMedia, fetchActorMedia]);

  return (
    <ErrorBoundary>
      <div className="relative w-full h-[100dvh] bg-[#080b11] text-gray-100 overflow-hidden flex flex-col">
        
        {/* Global Error Banner */}
        {errorText && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2 rounded-xl bg-red-950/90 border border-red-500/40 text-xs text-red-200 shadow-2xl">
            <AlertCircle size={15} className="text-red-400 flex-shrink-0" />
            <span>{errorText}</span>
            <button
              onClick={() => setIsLoginModalOpen(true)}
              className="ml-2 underline text-white hover:text-cyan-300 font-medium"
            >
              重新连接
            </button>
          </div>
        )}

        {/* Main View Area: Unified Media Library */}
        <div className="flex-1 w-full h-full overflow-hidden">
          <LibraryView
            items={mediaItems}
            totalRecordCount={totalRecordCount}
            userViews={userViews}
            selectedViewId={selectedViewId}
            onSelectView={handleSelectView}
            searchKeyword={searchKeyword}
            onSearchChange={handleSearchChange}
            actorFilter={actorFilter}
            onActorFilter={handleActorFilter}
            onClearActorFilter={handleClearActorFilter}
            statusFilter={statusFilter}
            onStatusFilterChange={handleStatusFilterChange}
            sortMethod={sortMethod}
            onSortMethodChange={handleSortMethodChange}
            selectedGenre={selectedGenre}
            onSelectGenre={handleGenreChange}
            selectedYear={selectedYear}
            onSelectYear={handleYearChange}
            selectedLetter={selectedLetter}
            onSelectLetter={handleLetterChange}
            autoRefillFloatingWindows={autoRefillFloatingWindows}
            onToggleAutoRefill={handleToggleAutoRefill}
            onFilteredItemsChange={handleFilteredItemsChange}
            onOpenRandom2Windows={handleOpenRandom2Windows}
            onOpenRandom3Windows={handleOpenRandom3Windows}
          onOpenSettings={() => setIsSettingsModalOpen(true)}
            onPlayRandomItem={handlePlayRandomItem}
            onPlaySingleItem={handlePlaySingleItem}
            onOpenFloatingWindow={handleOpenFloatingWindow}
            onPlayModal={handlePlayModal}
            onPlayVr={handlePlayVr}
            onUpdateItem={handleUpdateItem}
            onDeleteItem={handleDeleteItem}
            onOpenMetadataEditor={(item) => setEditingItem(item)}
            onOpenIdentify={(item) => setIdentifyingItem(item)}
            onOpenDetail={(item) => setDetailItem(item)}
            onRefreshLibrary={handleServerRefreshLibrary}
            onLogout={handleLogout}
            isRefreshing={isLoading}
            hasFloatingWindows={floatingWindows.length > 0}
            onOpenMiniWindow={handleOpenMiniWindow}
            onCloseMiniWindow={handleCloseMiniWindowByItem}
            onToggleMiniPause={handleToggleMiniPause}
            miniWindows={miniWindows}
          />
        </div>

        {/* 浮窗：宿主存在时由壳级浮层窗口渲染（见 src/floats.jsx）；否则页面内 DOM 渲染 */}
        {!floatHost && (
          <>
            {/* Floating 3-Window PIP Preview System */}
            <FloatingWindowsContainer
              windows={floatingWindows}
              frontWindowId={frontFloatingId}
              onCloseWindow={handleCloseFloatingWindow}
              onSkipWindow={handleSkipFloatingWindow}
              onExpandWindow={(item) => setModalPlayingItem(item)}
              onMaximizeWindow={handleMaximizeFloatingWindow}
              onExclusiveWindow={handleExclusiveFloatingWindow}
              onCropChangeWindow={handleCropChangeWindow}
              onBringToFront={handleBringFloatingToFront}
              onUpdateItem={handleUpdateItem}
              onDeleteItem={handleDeleteItem}
              onSwitchItem={handleSwitchWindowItem}
              syncedIds={syncState?.ids || null}
              syncSeekCommands={syncState?.seekCmds || null}
              syncPlayCommands={syncState?.playCmds || null}
              onSyncSeek={handleSyncSeek}
              onSyncPlay={handleSyncPlay}
              onSyncToggle={handleSyncToggle}
              onSyncPosition={handleSyncPosition}
            />

            {/* 海报卡迷你浮窗（媒体库卡片播放按钮；独立于常规三窗系统） */}
            <FloatingWindowsContainer
              windows={miniWindows}
              frontWindowId={null}
              onCloseWindow={handleCloseMiniWindowById}
              onSkipWindow={handleCloseMiniWindowById}
              onExpandWindow={(item) => setModalPlayingItem(item)}
              onMaximizeWindow={() => {}}
              onExclusiveWindow={() => {}}
              onCropChangeWindow={() => {}}
              onBringToFront={() => {}}
              onUpdateItem={handleUpdateItem}
              onDeleteItem={handleDeleteItem}
              onSwitchItem={() => {}}
              onPlayingChange={handleMiniPlayingChange}
            />
          </>
        )}


        {/* Full-Screen Theater Video Player Modal */}
        {modalPlayingItem && (
          <VideoPlayerModal
            isOpen={true}
            item={modalPlayingItem}
            onClose={() => setModalPlayingItem(null)}
            onNext={() => navigateModalItem(modalPlayingItem, 1)}
            onPrev={() => navigateModalItem(modalPlayingItem, -1)}
            onSwitchItem={handleSwitchTheaterItem}
            onUpdateItem={handleUpdateItem}
            onDeleteItem={handleDeleteItem}
            onOpenVr={handlePlayVr}
          />
        )}

        {/* Three.js VR 180 / 360 SBS 3D Player Modal（壳内不挂载：播放由原生接管，无帧可渲染） */}
        {vrPlayingItem && !isNativePlayerAvailable() && (
          <VrPlayerModal
            isOpen={true}
            item={vrPlayingItem}
            onClose={() => setVrPlayingItem(null)}
            onNext={() => navigateVrItem(vrPlayingItem, 1)}
            onPrev={() => navigateVrItem(vrPlayingItem, -1)}
            onUpdateItem={handleUpdateItem}
          />
        )}

        {/* Login Modal */}
        {isLoginModalOpen && (
          <LoginModal
            isOpen={true}
            onClose={() => setIsLoginModalOpen(false)}
            onLoginSuccess={handleLoginSuccess}
            onQuickLogin={handleSwitchAccount}
          />
        )}

        {/* Settings Modal */}
        {isSettingsModalOpen && (
          <SettingsModal
            isOpen={true}
            onClose={() => setIsSettingsModalOpen(false)}
            onLogout={handleLogout}
            onRefreshLibrary={() => fetchAllMedia(selectedViewId, searchKeyword, statusFilter, sortMethod, selectedGenre, selectedYear, selectedLetter)}
            isRefreshing={isLoading}
            totalItemsCount={totalRecordCount}
            lastSyncTime={lastSyncTime}
            onOpenStats={() => setShowStatsModal(true)}
            onSwitchAccount={handleSwitchAccount}
          />
        )}

        {/* Metadata Editor Modal */}
        {editingItem && (
          <MetadataEditorModal
            isOpen={true}
            item={editingItem}
            onClose={() => setEditingItem(null)}
            onSaved={handleUpdateItem}
          />
        )}

        {/* Identify / Scraper Modal */}
        {identifyingItem && (
          <IdentifyModal
            isOpen={true}
            item={identifyingItem}
            onClose={() => setIdentifyingItem(null)}
            onIdentified={handleUpdateItem}
            onApplyBackground={handleApplyMetadataBackground}
          />
        )}

        {/* Item Detail Modal (P7: 简介/演职员/媒体信息/相似推荐) */}
        {detailItem && (
          <ItemDetailModal
            isOpen={true}
            item={detailItem}
            onClose={() => setDetailItem(null)}
            onPlayTheater={(item) => { setDetailItem(null); setModalPlayingItem(item); }}
            onPlayFloating={(item) => { setDetailItem(null); handleOpenFloatingWindow(item); }}
            onPlayVr={(item) => { setDetailItem(null); handlePlayVr(item); }}
            onUpdateItem={handleUpdateItem}
            onDeleteItem={handleDeleteItem}
            onOpenMetadataEditor={(item) => { setDetailItem(null); setEditingItem(item); }}
            onOpenIdentify={(item) => { setDetailItem(null); setIdentifyingItem(item); }}
            onRefreshMetadata={async (item) => {
              try {
                await jellyfin.refreshItemMetadata(item.Id);
                alert(`已向 Jellyfin 发送刷新「${item.Name}」元数据请求`);
              } catch (err) {
                alert('刷新失败: ' + err.message);
              }
            }}
            onOpenDetail={(item) => setDetailItem(item)}
            onSearchPerson={(name) => { setDetailItem(null); handleSearchChange(name); }}
          />
        )}

        {/* Background metadata apply task indicator: progress and results shown one by one after confirming and closing the identify modal, does not intercept clicks */}
        {metadataJobs.length > 0 && (
          <div className="fixed bottom-3 left-3 z-40 flex flex-col gap-1.5 pointer-events-none max-w-[280px]">
            {metadataJobs.map(job => (
              <div
                key={job.id}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border backdrop-blur-md shadow-lg text-[11px] transition ${
                  job.status === 'running' ? 'bg-slate-950/85 border-cyan-500/25 text-gray-300'
                    : job.status === 'done' ? 'bg-emerald-950/80 border-emerald-500/30 text-emerald-200'
                      : 'bg-red-950/80 border-red-500/30 text-red-200'
                }`}
              >
                {job.status === 'running' && <Loader2 size={12} className="animate-spin text-cyan-400 flex-shrink-0" />}
                {job.status === 'done' && <CheckCircle2 size={12} className="text-emerald-400 flex-shrink-0" />}
                {job.status === 'failed' && <XCircle size={12} className="text-red-400 flex-shrink-0" />}
                <span className="truncate">
                  {job.status === 'running' && `正在应用元数据「${job.name}」...`}
                  {job.status === 'done' && `元数据已应用「${job.name}」`}
                  {job.status === 'failed' && `应用元数据失败「${job.name}」`}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Watch Stats Modal (P11) */}
        <StatsModal
          isOpen={showStatsModal}
          onClose={() => setShowStatsModal(false)}
          items={mediaItems}
        />
      </div>
    </ErrorBoundary>
  );
}
