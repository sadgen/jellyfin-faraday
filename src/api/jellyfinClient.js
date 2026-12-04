/**
 * Jellyfin REST API Client (Official Web Client-Style Architecture)
 * High-performance, supports indexed library views, genres, persons, collections, server-side and bulk queries.
 */

import { shellImageBase } from '../utils/shellOrigin';

const STORAGE_KEY = 'jellyfin_faraday_auth';

// 字幕客户端 KV 的 DisplayPreferences id（服务器按 userId+client 存，同账号跨设备共享）
const SUBTITLE_LOG_PREF_ID = '8f3a2b64-1c4d-4e5f-9a6b-7c8d9e0f1a2b';
const SUBTITLE_LOG_PREF_KEY = 'subtitleDownloadLog';
const SUBTITLE_DEFAULTS_PREF_KEY = 'faradaySubtitleDefaults';

export class JellyfinClient {
  constructor() {
    this.auth = this.loadStoredAuth();
    this.deviceId = this.getOrCreateDeviceId();
    this.clientName = 'JellyfinFaraday';
    this.clientVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0';
    this.deviceName = 'Web Browser';
  }

  getOrCreateDeviceId() {
    let id = typeof localStorage !== 'undefined' ? localStorage.getItem('jf_faraday_device_id') : null;
    if (!id) {
      id = 'jf-faraday-' + Math.random().toString(36).substring(2, 15);
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('jf_faraday_device_id', id);
      }
    }
    return id;
  }

  loadStoredAuth() {
    try {
      // Check sessionStorage first (for session-only logins), then localStorage
      const sessionSaved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(STORAGE_KEY) : null;
      if (sessionSaved) {
        return JSON.parse(sessionSaved);
      }
      const localSaved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      if (localSaved) {
        return JSON.parse(localSaved);
      }
    } catch (e) {
      console.warn('Failed to load stored auth:', e);
    }
    return {
      serverUrl: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_JELLYFIN_SERVER_URL) || '',
      token: '',
      userId: '',
      username: '',
      isConfigured: false,
    };
  }

  saveAuth(authData, rememberMe = true) {
    this.auth = {
      ...this.auth,
      ...authData,
      isConfigured: !!(authData.serverUrl && authData.token && authData.userId)
    };
    try {
      if (rememberMe) {
        if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(this.auth));
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY);
      } else {
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this.auth));
        if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
      }
    } catch (e) {
      console.error('Failed to save auth:', e);
    }
    return this.auth;
  }

  clearAuth() {
    this.auth = {
      serverUrl: '',
      token: '',
      userId: '',
      username: '',
      isConfigured: false,
    };
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY);
  }

  getAuthHeaders() {
    const authHeader = `MediaBrowser Client="${this.clientName}", Device="${this.deviceName}", DeviceId="${this.deviceId}", Version="${this.clientVersion}"` +
      (this.auth.token ? `, Token="${this.auth.token}"` : '');
    
    return {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Authorization': authHeader,
      'X-Emby-Authorization': authHeader,
      ...(this.auth.token ? { 'X-MediaBrowser-Token': this.auth.token } : {})
    };
  }

  sanitizeServerUrl(url) {
    if (!url) return '';
    let clean = url.trim().replace(/\/+$/, '');
    const schemeMatch = clean.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(\/\/|[^0-9])/);
    if (schemeMatch) {
      const scheme = schemeMatch[1].toLowerCase();
      if (scheme !== 'http' && scheme !== 'https') {
        throw new Error('仅支持 HTTP 或 HTTPS 协议地址');
      }
    } else {
      clean = 'http://' + clean;
    }
    try {
      const parsed = new URL(clean);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 HTTP 或 HTTPS 协议地址');
      }
      return clean;
    } catch (e) {
      throw new Error(e.message || '无效的服务器地址', { cause: e });
    }
  }

  /**
   * 服务器地址候选列表（协议自动探测）：
   * - 用户显式写了 http(s):// → 只返回该地址，不猜测
   * - 未写协议（如 "jellyfin.example.com:8443"）→ https 优先、http 回退。
   *   背景：公网反代（如 :8443）几乎都是 TLS，而旧版默认补 http:// 会导致
   *   明文请求 TLS 端口被网关拒绝（HTTP 400）或被浏览器按混合内容拦截，
   *   登录请求根本到不了服务器。
   */
  getServerUrlCandidates(serverUrl) {
    if (!serverUrl) return [];
    const clean = serverUrl.trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(clean)) {
      return [this.sanitizeServerUrl(clean)];
    }
    return [
      this.sanitizeServerUrl('https://' + clean),
      this.sanitizeServerUrl('http://' + clean)
    ];
  }

  /**
   * Authenticate user with Username & Password
   */
  async authenticateByName(serverUrl, username, password, rememberMe = true) {
    const candidates = this.getServerUrlCandidates(serverUrl);
    let lastError = null;
    for (const cleanUrl of candidates) {
      try {
        return await this.authenticateByNameOn(cleanUrl, username, password, rememberMe);
      } catch (err) {
        if (err.isAuthError) throw err; // 凭据错误：服务器已可达，换协议无意义
        lastError = err;
      }
    }
    throw lastError || new Error('登录失败');
  }

  async authenticateByNameOn(cleanUrl, username, password, rememberMe = true) {
    const authHeader = `MediaBrowser Client="${this.clientName}", Device="${this.deviceName}", DeviceId="${this.deviceId}", Version="${this.clientVersion}"`;

    let res;
    try {
      res = await fetch(`${cleanUrl}/Users/AuthenticateByName`, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Authorization': authHeader,
          'X-Emby-Authorization': authHeader,
        },
        body: JSON.stringify({
          Username: username,
          Pw: password || ''
        })
      });
    } catch (e) {
      // 网络层失败（协议不匹配 / 混合内容拦截 / 不可达）→ 允许换协议重试
      const err = new Error(`无法连接 ${cleanUrl}`, { cause: e });
      throw err;
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const message = err.message || `登录失败 (HTTP ${res.status})`;
      if (res.status === 401 || res.status === 403) {
        const authErr = new Error(message);
        authErr.isAuthError = true; // 服务器明确拒绝凭据，不重试其他协议
        throw authErr;
      }
      // 400 等：明文打 TLS 端口等协议错位 → 允许换协议重试
      const retryable = new Error(message);
      throw retryable;
    }

    const data = await res.json();
    const authData = {
      serverUrl: cleanUrl,
      token: data.AccessToken,
      userId: data.User.Id,
      username: data.User.Name,
      isConfigured: true,
      serverId: data.ServerId
    };

    return this.saveAuth(authData, rememberMe);
  }

  /**
   * Connect using existing API Key / Token.
   * 多用户安全选择（audit #20）：不再默认取 users[0]。
   * - 单用户：直接落盘登录，返回 { status: 'connected', auth }
   * - 多用户：返回 { status: 'select_user', users }（不写任何状态），
   *   由 UI 展示用户列表，用户点选后调用 completeApiKeyLogin 完成登录
   */
  async connectWithApiKey(serverUrl, apiKey, rememberMe = true) {
    const candidates = this.getServerUrlCandidates(serverUrl);
    let lastError = null;
    for (const cleanUrl of candidates) {
      const authHeader = `MediaBrowser Client="${this.clientName}", Device="${this.deviceName}", DeviceId="${this.deviceId}", Version="${this.clientVersion}", Token="${apiKey}"`;

      let res;
      try {
        res = await fetch(`${cleanUrl}/Users`, {
          headers: {
            'Accept': 'application/json',
            'Authorization': authHeader,
            'X-Emby-Authorization': authHeader,
            'X-MediaBrowser-Token': apiKey
          }
        });
      } catch (e) {
        lastError = new Error(`无法连接 ${cleanUrl}`, { cause: e });
        continue; // 网络层失败 → 换协议重试
      }

      if (res.status === 401 || res.status === 403) {
        const authErr = new Error(`连接失败，API Key 无效 (HTTP ${res.status})`);
        authErr.isAuthError = true;
        throw authErr; // 服务器明确拒绝 Key，不换协议重试
      }

      if (!res.ok) {
        lastError = new Error(`连接失败，请检查服务器地址与 API Key (HTTP ${res.status})`);
        continue;
      }

      const users = await res.json();
      if (!users || users.length === 0) {
        throw new Error('未在服务器上找到可用用户');
      }

      if (users.length > 1) {
        return {
          status: 'select_user',
          serverUrl: cleanUrl,
          users: users.map(u => ({ Id: u.Id, Name: u.Name }))
        };
      }

      const auth = this.completeApiKeyLogin(cleanUrl, apiKey, users[0], rememberMe);
      return { status: 'connected', auth };
    }
    throw lastError || new Error('连接失败');
  }

  /**
   * 用指定用户完成 API Key 登录（第二阶段，落盘凭据）
   */
  completeApiKeyLogin(serverUrl, apiKey, user, rememberMe = true) {
    const authData = {
      serverUrl,
      token: apiKey,
      userId: user.Id,
      username: user.Name,
      isConfigured: true
    };
    return this.saveAuth(authData, rememberMe);
  }

  /**
   * Validate current connection
   */
  async checkConnection() {
    if (!this.auth.serverUrl || !this.auth.token || !this.auth.userId) {
      return false;
    }
    try {
      const res = await fetch(`${this.auth.serverUrl}/System/Info`, {
        headers: this.getAuthHeaders()
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Fetch user top-level library folders / views (< 10ms)
   */
  async getUserViews() {
    if (!this.auth.isConfigured) return [];
    try {
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Views`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch user views:', err);
      return [];
    }
  }

  /**
   * Server-side Paginated / Bulk Query (Official Jellyfin Web Client Pattern)
   * High performance: Server executes indexed query with lightweight fields.
   */
  async queryMediaPage({
    parentId = '',
    searchTerm = '',
    statusFilter = 'all',
    sortMethod = 'date_desc',
    genre = '',
    year = '',
    nameStartsWithOrGreater = '',
    ids = '',
    personIds = '',
    includeItemTypes = '',
    startIndex = 0,
    limit = 0
  } = {}) {
    if (!this.auth.isConfigured) return { Items: [], TotalRecordCount: 0 };

    const query = new URLSearchParams({
      IncludeItemTypes: includeItemTypes || 'Movie,Video,Episode',
      Recursive: 'true',
      // 列表查询只保留卡片渲染与查重所需字段：Path 为轻量直存字段（开销 <0.1s），用于精准去重防误判
      // MediaStreams 供角标判定视频编码（av1 → -a 尾缀），实测全库查询 1.6s→2.7s
      Fields: 'Path,PrimaryImageAspectRatio,UserData,CommunityRating,DateCreated,RunTimeTicks,ProductionYear,OfficialRating,ParentId,ImageTags,Trickplay,ChildCount,RecursiveItemCount,SeriesName,SeasonName,IndexNumber,ParentIndexNumber,MediaStreams',
      EnableImages: 'true',
      StartIndex: startIndex.toString()
    });

    if (limit > 0) {
      query.set('Limit', limit.toString());
    }

    if (parentId && parentId !== 'all') {
      query.set('ParentId', parentId);
    }

    if (ids) {
      query.set('Ids', ids);
    }

    if (personIds) {
      query.set('PersonIds', personIds);
    }

    if (searchTerm && searchTerm.trim()) {
      query.set('SearchTerm', searchTerm.trim());
    }

    if (genre) {
      query.set('Genres', genre);
    }

    if (year) {
      query.set('Years', year.toString());
    }

    if (nameStartsWithOrGreater) {
      if (nameStartsWithOrGreater === '#') {
        query.set('NameLessThan', 'A');
      } else {
        query.set('NameStartsWith', nameStartsWithOrGreater);
      }
    }

    // Status Filters
    if (statusFilter === 'favorites') {
      query.set('Filters', 'IsFavorite');
    } else if (statusFilter === 'unplayed') {
      query.set('Filters', 'IsUnplayed');
    } else if (statusFilter === 'played') {
      query.set('Filters', 'IsPlayed');
    }

    // Sort Mapping
    switch (sortMethod) {
      case 'name_asc':
        query.set('SortBy', 'SortName');
        query.set('SortOrder', 'Ascending');
        break;
      case 'name_desc':
        query.set('SortBy', 'SortName');
        query.set('SortOrder', 'Descending');
        break;
      case 'rating_desc':
        query.set('SortBy', 'CommunityRating,SortName');
        query.set('SortOrder', 'Descending');
        break;
      case 'rating_asc':
        query.set('SortBy', 'CommunityRating,SortName');
        query.set('SortOrder', 'Ascending');
        break;
      case 'playcount_asc':
        query.set('SortBy', 'PlayCount,SortName');
        query.set('SortOrder', 'Ascending');
        break;
      case 'playcount_desc':
        query.set('SortBy', 'PlayCount,SortName');
        query.set('SortOrder', 'Descending');
        break;
      case 'runtime_desc':
        query.set('SortBy', 'Runtime,SortName');
        query.set('SortOrder', 'Descending');
        break;
      case 'year_desc':
        query.set('SortBy', 'ProductionYear,SortName');
        query.set('SortOrder', 'Descending');
        break;
      case 'year_asc':
        query.set('SortBy', 'ProductionYear,SortName');
        query.set('SortOrder', 'Ascending');
        break;
      case 'random':
        query.set('SortBy', 'Random');
        break;
      case 'date_asc':
        query.set('SortBy', 'DateCreated,SortName');
        query.set('SortOrder', 'Ascending');
        break;
      case 'date_desc':
      default:
        query.set('SortBy', 'DateCreated,SortName');
        query.set('SortOrder', 'Descending');
        break;
    }

    const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
      headers: this.getAuthHeaders()
    });

    if (!res.ok) {
      throw new Error(`获取媒体列表失败 (HTTP ${res.status})`);
    }

    return res.json();
  }

  /**
   * 浏览媒体库原始文件夹结构（非递归，返回直接子文件夹与视频文件）
   * 用于"文件夹"标签页按目录树浏览。
   */
  async getFolderChildren(parentId) {
    if (!this.auth.isConfigured || !parentId) return [];
    try {
      const query = new URLSearchParams({
        ParentId: parentId,
        SortBy: 'SortName',
        SortOrder: 'Ascending',
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,ImageTags,ChildCount,MediaSources,Trickplay'
      });
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch folder children:', err);
      return [];
    }
  }

  /**
   * Fetch all genres for current library or global
   */
  async getGenres(parentId = '') {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Recursive: 'true',
        IncludeItemTypes: 'Movie,Video,Episode'
      });
      if (parentId && parentId !== 'all') {
        query.set('parentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Genres?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch genres:', err);
      return [];
    }
  }

  /**
   * Fetch all persons (Actors/Directors) for current library
   */
  async getPersons(parentId = '', limit = 100) {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Recursive: 'true',
        // 只取演员，过滤导演/编剧等幕后人员；固定按名排序，避免服务器返回随机切片
        PersonTypes: 'Actor',
        SortBy: 'SortName',
        SortOrder: 'Ascending',
        Limit: limit.toString()
      });
      if (parentId && parentId !== 'all') {
        query.set('parentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Persons?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch persons:', err);
      return [];
    }
  }

  /**
   * 按文本搜索演员（People），用于全局搜索同时匹配标题和演员名。
   */
  async searchPersons(term, parentId = '', limit = 20) {
    if (!this.auth.isConfigured || !term || !term.trim()) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Recursive: 'true',
        PersonTypes: 'Actor',
        searchTerm: term.trim(),
        Limit: limit.toString()
      });
      if (parentId && parentId !== 'all') {
        query.set('parentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Persons?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to search persons:', err);
      return [];
    }
  }

  /**
   * 拉取媒体库条目（含 People 字段），供演职员页签做全量演员聚合。
   * 分页拉全量：旧版写死 Limit=2000，在“全部媒体库”视图会截断。
   * 列表查询刻意不带 People（该服务器 577 部 5.2s → 2.2s），此接口仅
   * 在演职员页签激活时单独调用一次并缓存。
   */
  async getItemsWithPeople(parentId = '', pageSize = 1000, maxItems = 20000) {
    if (!this.auth.isConfigured) return [];
    const all = [];
    let start = 0;
    let total = Infinity;
    try {
      while (all.length < maxItems && start < total) {
        const query = new URLSearchParams({
          userId: this.auth.userId,
          Recursive: 'true',
          Fields: 'People',
          // 只查有演职员的电影/剧集：根级 Recursive 会先返回音频等无 People
          // 的条目，聚合结果会整体落空
          IncludeItemTypes: 'Movie,Series',
          EnableImages: 'false',
          SortBy: 'SortName',
          SortOrder: 'Ascending',
          StartIndex: start.toString(),
          Limit: pageSize.toString()
        });
        if (parentId && parentId !== 'all') {
          query.set('parentId', parentId);
        }
        const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
          headers: this.getAuthHeaders()
        });
        if (!res.ok) throw new Error(`Items with people failed: ${res.status}`);
        const data = await res.json();
        const batch = data.Items || [];
        total = data.TotalRecordCount ?? (start + batch.length);
        all.push(...batch);
        if (!batch.length) break;
        start += batch.length;
      }
      return all;
    } catch (err) {
      console.warn('Failed to fetch items with people:', err);
      throw err;
    }
  }

  /**
   * 轻量查询当前库条目总数，用于演员聚合缓存的失效检查。
   */
  async getItemCount(parentId = '') {
    if (!this.auth.isConfigured) return null;
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Recursive: 'true',
        IncludeItemTypes: 'Movie,Series',
        EnableImages: 'false',
        Limit: '1'
      });
      if (parentId && parentId !== 'all') {
        query.set('parentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.TotalRecordCount ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Fetch collections (BoxSets)
   */
  async getCollections(parentId = '') {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        IncludeItemTypes: 'BoxSet',
        Recursive: 'true'
      });
      if (parentId && parentId !== 'all') {
        query.set('ParentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch collections:', err);
      return [];
    }
  }

  /**
   * Fast Batch Fetch for Kanban Random Queue
   */
  async queryRandomBatch({
    parentId = '',
    filterMode = 'pure_random',
    limit = 100
  } = {}) {
    if (!this.auth.isConfigured) return [];

    let statusFilter = 'all';
    let sortMethod = 'random';

    if (filterMode === 'favorite_random') {
      statusFilter = 'favorites';
      sortMethod = 'random';
    } else if (filterMode === 'least_played_random') {
      sortMethod = 'playcount_asc';
    } else if (filterMode === 'latest_random') {
      sortMethod = 'date_desc';
    }

    const data = await this.queryMediaPage({
      parentId,
      statusFilter,
      sortMethod,
      startIndex: 0,
      limit
    });

    return data.Items || [];
  }

  /**
   * Fetch full item details for editing/playback (On demand only)
   */
  async getItemDetails(itemId, fields = '') {
    if (!this.auth.isConfigured || !itemId) return null;
    const qs = fields ? `?Fields=${encodeURIComponent(fields)}` : '';
    const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items/${itemId}${qs}`, {
      headers: this.getAuthHeaders()
    });
    if (!res.ok) throw new Error(`获取媒体详情失败 (HTTP ${res.status})`);
    return res.json();
  }

  /**
   * Update item metadata (Name, Overview, Year, Rating, Tags, Genres)
   */
  async updateItemMetadata(itemId, itemData) {
    if (!this.auth.isConfigured || !itemId) return false;
    const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(itemData)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `保存元数据失败 (HTTP ${res.status})`);
    }
    return true;
  }

  /**
   * Trigger refresh metadata on a single item
   * 注意：Jellyfin 12.2 起刷新模式值 Full 已改名 FullRefresh（传 Full 直接 400）
   */
  async refreshItemMetadata(itemId) {
    if (!this.auth.isConfigured || !itemId) return false;
    const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}/Refresh?Recursive=true&MetadataRefreshMode=FullRefresh&ImageRefreshMode=FullRefresh&ReplaceAllMetadata=true&ReplaceAllImages=false`, {
      method: 'POST',
      headers: this.getAuthHeaders()
    });
    return res.ok;
  }

  /**
   * Remote metadata search / scraping for Identify modal
   */
  async searchRemoteMetadata(itemId, searchParams) {
    if (!this.auth.isConfigured || !itemId) return [];
    const res = await fetch(`${this.auth.serverUrl}/Items/RemoteSearch/Movie`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({
        SearchInfo: {
          Name: searchParams.name || '',
          Year: searchParams.year ? parseInt(searchParams.year, 10) : undefined,
          ProviderIds: searchParams.providerIds || {}
        },
        ItemId: itemId
      })
    });
    if (!res.ok) {
      const seriesRes = await fetch(`${this.auth.serverUrl}/Items/RemoteSearch/Series`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({
          SearchInfo: {
            Name: searchParams.name || '',
            Year: searchParams.year ? parseInt(searchParams.year, 10) : undefined
          },
          ItemId: itemId
        })
      });
      if (!seriesRes.ok) return [];
      return seriesRes.json();
    }
    return res.json();
  }

  /**
   * Apply remote search scraped metadata
   */
  async applyRemoteMetadata(itemId, searchResult, replaceAllImages = true) {
    if (!this.auth.isConfigured || !itemId) return false;
    const query = new URLSearchParams({
      ReplaceAllImages: replaceAllImages ? 'true' : 'false'
    });
    const res = await fetch(`${this.auth.serverUrl}/Items/RemoteSearch/Apply/${itemId}?${query.toString()}`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(searchResult)
    });
    return res.ok;
  }

  /**
   * Delete media item from library / disk
   */
  async deleteItem(itemId) {
    if (!this.auth.isConfigured || !itemId) return false;
    const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}`, {
      method: 'DELETE',
      headers: this.getAuthHeaders()
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      const detail = errJson?.detail || errJson?.title || errJson?.message;
      const statusText = detail ? `${detail} (HTTP ${res.status})` : `可能没有管理员/写权限 (HTTP ${res.status})`;
      throw new Error(`删除失败，${statusText}`);
    }
    return true;
  }

  /**
   * 删除外部字幕文件（Jellyfin 原生端点）：仅 IsExternal 的字幕轨可删，
   * 内嵌（MKV 容器）轨道物理上删不了，调用方须先过滤。
   */
  async deleteSubtitle(itemId, streamIndex) {
    if (!this.auth.isConfigured || !itemId || streamIndex === undefined) return false;
    const res = await fetch(`${this.auth.serverUrl}/Videos/${itemId}/Subtitles/${streamIndex}`, {
      method: 'DELETE',
      headers: this.getAuthHeaders()
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      const detail = errJson?.detail || errJson?.title || errJson?.message;
      const statusText = detail ? `${detail} (HTTP ${res.status})` : `可能没有管理员/写权限 (HTTP ${res.status})`;
      throw new Error(`删除字幕失败，${statusText}`);
    }
    return true;
  }

  /**
   * Get direct playable stream URL
   * 多版本条目须带 MediaSourceId 定位具体版本；mediaSourceId 等于 itemId
   * （单版本/主版本）时不带，保持既有 URL 形态逐字节不变
   */
  getStreamUrl(itemId, mediaSourceId = null) {
    if (!this.auth.serverUrl || !itemId) return '';
    let url = `${this.auth.serverUrl}/Videos/${itemId}/stream?static=true&ApiKey=${this.auth.token}&api_key=${this.auth.token}`;
    if (mediaSourceId && mediaSourceId !== itemId) {
      url += `&MediaSourceId=${encodeURIComponent(mediaSourceId)}`;
    }
    return url;
  }

  /**
   * 创建播放会话 ID。
   * 同一条目内切换画质/音轨应复用并在切换前上报 Stopped（携带该 ID），
   * 否则服务器会残留孤儿转码会话持续占用 CPU。
   */
  createPlaySessionId() {
    return 'jf_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8);
  }

  /**
   * Get robust HLS master playlist URL
   * 注意：Jellyfin 10.11.11 动态分片控制器禁止在 master.m3u8 及分片请求中携带 StartTimeTicks
   * （会触发 System.ArgumentException: StartTimeTicks is not allowed 错误）。
   * 起播定位必须由客户端 hls.js 的 startPosition 负责，Jellyfin 会根据请求的分片序号自适应处理 FFmpeg -ss。
   * @param {string} itemId
   * @param {object} opts - { playSessionId, mediaSourceId, audioStreamIndex, subtitleStreamIndex, videoBitrate, audioBitrate, maxStreamingBitrate, videoCodec, audioCodec, segmentContainer, minSegments, segmentLength, requireAvc, transcodingMaxAudioChannels }
   */
  getHlsUrl(itemId, {
    playSessionId = null,
    mediaSourceId = null,
    audioStreamIndex = null,
    subtitleStreamIndex = null,
    videoBitrate = null,
    audioBitrate = null,
    maxStreamingBitrate = null,
    videoCodec = 'h264',
    audioCodec = 'aac,mp3',
    segmentContainer = 'ts',
    minSegments = 1,
    segmentLength = null,
    requireAvc = false,
    transcodingMaxAudioChannels = 2
  } = {}) {
    if (!this.auth.serverUrl || !itemId) return '';
    const maxBitrate = maxStreamingBitrate || videoBitrate || 8000000;
    const query = new URLSearchParams({
      MediaSourceId: mediaSourceId || itemId,
      ApiKey: this.auth.token,
      api_key: this.auth.token,
      DeviceId: 'FaradayWebClient',
      PlaySessionId: playSessionId || this.createPlaySessionId(),
      VideoCodec: videoCodec,
      AudioCodec: audioCodec,
      maxStreamingBitrate: String(maxBitrate),
      TranscodingMaxAudioChannels: String(transcodingMaxAudioChannels),
      RequireAvc: String(requireAvc),
      SegmentContainer: segmentContainer,
      MinSegments: String(minSegments)
    });
    if (videoBitrate) {
      query.set('VideoBitrate', String(videoBitrate));
    }
    if (audioBitrate) {
      query.set('AudioBitrate', String(audioBitrate));
    }
    if (segmentLength) {
      query.set('SegmentLength', String(segmentLength));
    }
    if (audioStreamIndex !== null && audioStreamIndex !== undefined) {
      query.set('AudioStreamIndex', String(audioStreamIndex));
    }
    if (subtitleStreamIndex !== null && subtitleStreamIndex !== undefined) {
      query.set('SubtitleStreamIndex', String(subtitleStreamIndex));
    }
    return `${this.auth.serverUrl}/Videos/${itemId}/master.m3u8?${query.toString()}`;
  }

  /**
   * Get Remux HLS URL（原样串流：-c copy 只转容器不重编码，100% 原画质）
   * 用于外网 HEVC 10-bit 原画与显式「串流」档：<video> 直推缓冲太小易卡死，
   * 串流换取 hls.js 大缓冲垫；服务端 Remux 实测 57x 实时，CPU 近零。
   * 注意：与转码 URL 一样不可带 StartTimeTicks（服务端会抛 ArgumentException），
   * 起播定位由 hls.js startPosition 负责，服务端按分片序号自适应 FFmpeg -ss。
   * @param {string} itemId
   * @param {object} opts - { playSessionId, mediaSourceId, videoCodec }（videoCodec 按源流
   *   传 'hevc'/'h264'/'av1'，Jellyfin 的 VideoCodecCopy 匹配源 codec 才走 copy，不匹配会退化转码）
   */
  getRemuxHlsUrl(itemId, { playSessionId = null, mediaSourceId = null, videoCodec = 'hevc' } = {}) {
    if (!this.auth.serverUrl || !itemId) return '';
    // AV1 不能进 MPEG-TS（ffmpeg 会写成 bin_data，MSE 无法解码），必须 fMP4 分片；
    // Jellyfin 的 SegmentContainer=mp4 才会生成 EXT-X-MAP 与 -hls_segment_type fmp4。
    const segmentContainer = String(videoCodec).toLowerCase() === 'av1' ? 'mp4' : 'ts';
    const query = new URLSearchParams({
      MediaSourceId: mediaSourceId || itemId,
      ApiKey: this.auth.token,
      api_key: this.auth.token,
      DeviceId: 'FaradayWebClient',
      PlaySessionId: playSessionId || this.createPlaySessionId(),
      VideoCodecCopy: videoCodec,
      AudioCodecCopy: 'aac',
      TranscodingMaxAudioChannels: '2',
      RequireAvc: 'false',
      SegmentContainer: segmentContainer,
      MinSegments: '1'
    });
    return `${this.auth.serverUrl}/Videos/${itemId}/master.m3u8?${query.toString()}`;
  }

  /**
   * Get Smooth HLS Transcode URL (Forced bitrate H.264/AAC for 0 frame drops on stuttering / HEVC videos)
   * @param {string} itemId
   * @param {number} maxBitrate
   * @param {object} opts
   */
  getSmoothHlsUrl(itemId, maxBitrate = 4000000, opts = {}) {
    return this.getHlsUrl(itemId, {
      maxStreamingBitrate: maxBitrate,
      videoBitrate: maxBitrate,
      audioBitrate: opts?.audioBitrate || 128000,
      audioCodec: opts?.audioCodec || 'aac',
      minSegments: opts?.minSegments ?? 1,
      segmentLength: opts?.segmentLength ?? 3,
      ...opts
    });
  }

  /**
   * Get Poster/Backdrop Image URL (Optimized for instant decoding)
   */
  getImageUrl(itemId, tag = null, type = 'Primary', maxWidth = 360, quality = 80) {
    if (!this.auth.serverUrl || !itemId) return '';
    // 壳内图片走 faraday-img 缓存通道（磁盘缓存+独立于视频流），非壳环境原样直连
    const base = shellImageBase(this.auth.serverUrl) || this.auth.serverUrl;
    let url = `${base}/Items/${itemId}/Images/${type}?maxWidth=${maxWidth}&quality=${quality}`;
    if (tag) {
      url += `&tag=${tag}`;
    }
    if (this.auth.token) {
      const encodedToken = encodeURIComponent(this.auth.token);
      url += `&ApiKey=${encodedToken}&api_key=${encodedToken}`;
    }
    return url;
  }

  /**
   * 选择条目最佳可用封面 URL。
   * 回退链：Primary（海报/截图封面）→ Thumb → Backdrop；preferBackdrop 时优先 16:9 图源。
   * 最后尝试不带 tag 的 Primary：服务器为无元数据视频自动生成的截图封面，
   * 可能尚未反映在本地缓存的 ImageTags 里（无图时返回 404，由调用方 onError 回退占位图）。
   */
  getBestImageUrl(item, { maxWidth = 360, preferBackdrop = false, quality = 80 } = {}) {
    if (!this.auth.serverUrl || !item?.Id) return '';
    const tags = item.ImageTags || {};
    if (preferBackdrop) {
      if (tags.Backdrop) return this.getImageUrl(item.Id, tags.Backdrop, 'Backdrop', maxWidth, quality);
      if (tags.Thumb) return this.getImageUrl(item.Id, tags.Thumb, 'Thumb', maxWidth, quality);
      if (tags.Primary) return this.getImageUrl(item.Id, tags.Primary, 'Primary', maxWidth, quality);
    } else {
      if (tags.Primary) return this.getImageUrl(item.Id, tags.Primary, 'Primary', maxWidth, quality);
      if (tags.Thumb) return this.getImageUrl(item.Id, tags.Thumb, 'Thumb', maxWidth, quality);
      if (tags.Backdrop) return this.getImageUrl(item.Id, tags.Backdrop, 'Backdrop', maxWidth, quality);
    }
    return this.getImageUrl(item.Id, null, 'Primary', maxWidth, quality);
  }

  /**
   * Toggle favorite status
   */
  async toggleFavorite(itemId, isFavorite) {
    if (!this.auth.isConfigured || !itemId) return false;
    const method = isFavorite ? 'POST' : 'DELETE';
    const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/FavoriteItems/${itemId}`, {
      method,
      headers: this.getAuthHeaders()
    });
    if (!res.ok) {
      throw new Error(`更新收藏状态失败 (HTTP ${res.status})`);
    }
    return true;
  }

  /**
   * Mark item played / unplayed
   */
  async markPlayed(itemId, isPlayed) {
    if (!this.auth.isConfigured || !itemId) return false;
    const method = isPlayed ? 'POST' : 'DELETE';
    const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/PlayedItems/${itemId}`, {
      method,
      headers: this.getAuthHeaders()
    });
    return res.ok;
  }

  /**
   * Report Playback Session progress to Jellyfin server (Increments PlayCount and updates last played)
   * @param {string} itemId
   * @param {number} positionSec
   * @param {boolean} isPaused
   * @param {string} type - 'Started' | 'Progress' | 'Stopped'
   * @param {object} opts - { playSessionId, mediaSourceId, playMethod, canSeek, playbackRate, audioStreamIndex, subtitleStreamIndex, isMuted, volumeLevel }
   */
  async reportPlayback(itemId, positionSec = 0, isPaused = false, type = 'Progress', {
    playSessionId = null,
    mediaSourceId = null,
    playMethod = null,
    canSeek = true,
    playbackRate = null,
    audioStreamIndex = null,
    subtitleStreamIndex = null,
    isMuted = null,
    volumeLevel = null
  } = {}) {
    if (!this.auth.isConfigured || !itemId) return false;
    const endpoint = type === 'Started' ? '' : `/${type}`;
    const url = `${this.auth.serverUrl}/Sessions/Playing${endpoint}`;
    const body = {
      ItemId: itemId,
      PositionTicks: Math.floor(positionSec * 10000000),
      IsPaused: Boolean(isPaused),
      VolumeLevel: (volumeLevel !== null && volumeLevel !== undefined) ? Math.round(volumeLevel) : 100,
      EventName: type
    };
    if (playSessionId) {
      body.PlaySessionId = playSessionId;
    }
    if (mediaSourceId) {
      body.MediaSourceId = mediaSourceId;
    }
    if (playMethod) {
      body.PlayMethod = playMethod;
    }
    if (canSeek !== undefined && canSeek !== null) {
      body.CanSeek = Boolean(canSeek);
    }
    if (playbackRate !== null && playbackRate !== undefined) {
      body.PlaybackRate = Number(playbackRate);
    }
    if (audioStreamIndex !== null && audioStreamIndex !== undefined) {
      body.AudioStreamIndex = Number(audioStreamIndex);
    }
    if (subtitleStreamIndex !== null && subtitleStreamIndex !== undefined) {
      body.SubtitleStreamIndex = Number(subtitleStreamIndex);
    }
    if (isMuted !== null && isMuted !== undefined) {
      body.IsMuted = Boolean(isMuted);
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify(body)
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Explicitly stop an active transcode/playback session on Jellyfin server to release server resources
   */
  async stopTranscoding(itemId, playSessionId, {
    positionSec = 0,
    mediaSourceId = null,
    playMethod = 'Transcode',
    ...rest
  } = {}) {
    if (!this.auth.isConfigured || !itemId || !playSessionId) return false;
    return this.reportPlayback(itemId, positionSec, true, 'Stopped', {
      playSessionId,
      mediaSourceId,
      playMethod,
      ...rest
    });
  }

  /**
   * Get full playback info including MediaSources and MediaStreams (Subtitles, Audio, Video)
   */
  async getItemPlaybackInfo(itemId) {
    if (!this.auth.isConfigured || !itemId) return null;
    try {
      const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}/PlaybackInfo?UserId=${this.auth.userId}`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({
          DeviceProfile: {
            MaxStreamingBitrate: 140000000,
            DirectPlayProfiles: [
              { Container: 'mp4,mkv,webm,mov,avi', Type: 'Video' }
            ],
            SubtitleProfiles: [
              { Format: 'vtt', Method: 'External' },
              { Format: 'srt', Method: 'External' }
            ]
          }
        })
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (err) {
      console.warn('Failed to get playback info:', err);
    }
    // Fallback to getItemDetails
    return await this.getItemDetails(itemId);
  }

  /**
   * Fetch additional parts / multi-part video segments (e.g. part1/part2/part3, CD1/CD2)
   */
  async getAdditionalParts(itemId) {
    if (!this.auth.isConfigured || !itemId) return [];
    try {
      const res = await fetch(`${this.auth.serverUrl}/Videos/${itemId}/AdditionalParts?userId=${this.auth.userId}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch additional parts:', err);
      return [];
    }
  }

  /**
   * 获取 Faraday 独立双源字幕微服务地址（优先本地持久化，其次同源，兜底 .237:8097）
   */
  getSubtitleServiceUrl() {
    const custom = localStorage.getItem('jf_subtitle_service_url');
    if (custom) return custom.replace(/\/$/, '');
    if (typeof window !== 'undefined' && window.location?.hostname) {
      const h = window.location.hostname;
      if (h.startsWith('192.168.')) {
        return `http://${h}:8097`;
      }
    }
    return 'http://192.168.5.237:8097';
  }

  /**
   * LTX 目录改名（2026-12-04）：调用 .237 字幕微服务的 /api/library/rename-ltx。
   * mode='add' 加 " (LTX)" 后缀，'remove' 去掉。改名后 Jellyfin 会重建条目
   * （ItemId=路径哈希），播放记录由服务端后台迁移，trickplay 自动重建。
   */
  async renameItemLtx(itemId, mode = 'add') {
    const serviceUrl = this.getSubtitleServiceUrl();
    const res = await fetch(`${serviceUrl}/api/library/rename-ltx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId, mode }),
    });
    let data = null;
    try { data = await res.json(); } catch { /* 非 JSON 响应 */ }
    if (!data) throw new Error(`服务返回 HTTP ${res.status}`);
    return data;
  }

  /**
   * Search Remote Subtitles
   * 优先通过 Faraday 双源字幕服务（SubtitleCat + 迅雷直连，带人工精校/AI分级），不可达时回退 Jellyfin 插件。
   */
  async searchRemoteSubtitles(itemId, language = 'chi', code = '') {
    if (!itemId) return [];

    // 1. 优先调用 Faraday 独立双源微服务
    const serviceUrl = this.getSubtitleServiceUrl();
    try {
      const q = new URLSearchParams({ itemId, code: code || '' });
      const res = await fetch(`${serviceUrl}/api/subtitles/search?${q.toString()}`, {
        headers: { 'Accept': 'application/json' },
        signal: globalThis.AbortSignal?.timeout ? globalThis.AbortSignal.timeout(25000) : undefined
      });
      if (res.ok) {
        const data = await res.json();
        if (data.results && data.results.length > 0) {
          return data.results.map(r => ({
            Id: r.downloadUrl || r.id,
            Name: r.name,
            ProviderName: r.provider || r.source,
            Format: r.format || 'srt',
            tier: r.tier,
            score: r.score,
            source: r.source,
            downloadUrl: r.downloadUrl,
            isNewEngine: true
          }));
        }
      }
    } catch (err) {
      console.warn('Faraday subtitle service not reachable, falling back to Jellyfin:', err);
    }

    // 2. 回退到 Jellyfin 传统插件
    if (!this.auth.isConfigured) return [];
    try {
      const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}/RemoteSearch/Subtitles/${language}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('Failed to search remote subtitles via Jellyfin plugin:', err);
      return [];
    }
  }

  /**
   * Download and attach Remote Subtitle to media item, then refresh item metadata
   */
  async downloadRemoteSubtitle(itemId, subtitleItem) {
    if (!itemId || !subtitleItem) return false;

    // 1. 如果来自 Faraday 新微服务，直接请求微服务代下并 Base64 上传至 Jellyfin
    if (subtitleItem.isNewEngine && subtitleItem.downloadUrl) {
      const serviceUrl = this.getSubtitleServiceUrl();
      try {
        const res = await fetch(`${serviceUrl}/api/subtitles/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId,
            sub: {
              name: subtitleItem.Name,
              source: subtitleItem.source,
              tier: subtitleItem.tier,
              downloadUrl: subtitleItem.downloadUrl,
              format: subtitleItem.Format || 'srt'
            }
          }),
          signal: globalThis.AbortSignal?.timeout ? globalThis.AbortSignal.timeout(30000) : undefined
        });
        if (res.ok) {
          const data = await res.json();
          // 如果大小与内容完全一致，服务端跳过重复写入，直接返回提示
          if (data.skipped_identical) {
            return { success: true, skippedIdentical: true, message: data.message || data.note };
          }
          if (!data.success) {
            throw new Error(data.error || data.note || '字幕投递失败');
          }
          await this.refreshItemMetadata(itemId).catch(() => {});
          return { success: true, note: data.note };
        }
        // 非 2xx: 读出服务端给出的原因 (毒药包/过小等), 不再静默回退旧通道造成困惑
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || '字幕服务响应异常');
      } catch (err) {
        if (err.skippedExisting) throw err;
        // 超时绝不静默回退旧通道：服务端可能仍在查重/落盘，回退通道再下一次
        // 就是重复轨（「下载重复却显示等待服务器」正是超时回退后走插件通道的表现）
        if (err.name === 'TimeoutError' || /timed?\s*out|timeout/i.test(String(err?.message || ''))) {
          throw new Error('字幕服务处理超时（可能在查重或上游较慢），请稍后重试；若已生成重复字幕可在「现有字幕」页签删除');
        }
        console.warn('Failed to apply subtitle via service, fallback to legacy download:', err);
      }
    }

    // 2. 传统 Jellyfin 插件通道回退
    const subtitleId = subtitleItem.Id || subtitleItem;
    if (!this.auth.isConfigured || !subtitleId) return false;
    try {
      const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}/RemoteSearch/Subtitles/${encodeURIComponent(subtitleId)}`, {
        method: 'POST',
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return false;
      
      // Request Jellyfin to refresh metadata so the new subtitle file is immediately probed into MediaStreams
      await this.refreshItemMetadata(itemId).catch(() => {});
      return true;
    } catch (err) {
      console.warn('Failed to download subtitle:', err);
      return false;
    }
  }

  /**
   * Get Subtitle WebVTT Stream URL
   */
  getSubtitleTrackUrl(itemId, mediaSourceId, subtitleIndex) {
    if (!this.auth.serverUrl || !itemId || subtitleIndex === undefined) return '';
    const srcId = mediaSourceId || itemId;
    return `${this.auth.serverUrl}/Videos/${itemId}/${srcId}/Subtitles/${subtitleIndex}/Stream.vtt?ApiKey=${this.auth.token}&api_key=${this.auth.token}`;
  }

  /**
   * 取字幕轨纯文本内容（Stream.srt 会把 srt/ass/内嵌文本轨统一转成 srt），
   * 供客户端侧下载查重比对。失败返回 null。
   */
  async getSubtitleStreamContent(itemId, mediaSourceId, subtitleIndex) {
    if (!this.auth.isConfigured || !itemId || subtitleIndex === undefined) return null;
    try {
      const srcId = mediaSourceId || itemId;
      const res = await fetch(`${this.auth.serverUrl}/Videos/${itemId}/${srcId}/Subtitles/${subtitleIndex}/Stream.srt?ApiKey=${this.auth.token}&api_key=${this.auth.token}`);
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  }

  /**
   * 用户级 DisplayPreferences 文档（CustomPrefs KV，按 userId+client 存）原始读取。
   * 不可达/未配置返回 null；正常返回 CustomPrefs 对象（可能为空）。
   */
  async getDisplayPrefsCustomPrefs() {
    if (!this.auth.isConfigured || !this.auth.userId) return null;
    try {
      const res = await fetch(`${this.auth.serverUrl}/DisplayPreferences/${SUBTITLE_LOG_PREF_ID}?userId=${this.auth.userId}&client=${this.clientName}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.CustomPrefs || {};
    } catch {
      return null;
    }
  }

  /**
   * 合并写入 CustomPrefs 中的一个 key：读→改→POST 全量，保留同文档其他 key
   * （subtitleDownloadLog 与 faradaySubtitleDefaults 共用一个 pref 文档）。
   */
  async saveDisplayPrefsCustomPrefs(key, value) {
    if (!this.auth.isConfigured || !this.auth.userId) return false;
    try {
      const existing = await this.getDisplayPrefsCustomPrefs();
      const res = await fetch(`${this.auth.serverUrl}/DisplayPreferences/${SUBTITLE_LOG_PREF_ID}?userId=${this.auth.userId}&client=${this.clientName}`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({
          Id: SUBTITLE_LOG_PREF_ID,
          Client: this.clientName,
          UserId: this.auth.userId,
          PageType: 'none',
          SortBy: 'SortName',
          RememberIndexing: false,
          RememberSorting: false,
          CustomPrefs: { ...(existing || {}), [key]: JSON.stringify(value) }
        })
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * 字幕下载记录（时间/来源）存服务端：Jellyfin 本身不记这些信息（文件 mtime 无 API 可读），
   * 在下载时刻由客户端记账，同账号全设备共享。
   * 返回 { itemId: { 字幕文件名或'#index': {ts,name,provider,index} } }，不可达时返回 null。
   */
  async getSubtitleDownloadLog() {
    const prefs = await this.getDisplayPrefsCustomPrefs();
    if (!prefs) return null;
    const raw = prefs[SUBTITLE_LOG_PREF_KEY];
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  async saveSubtitleDownloadLog(log) {
    return this.saveDisplayPrefsCustomPrefs(SUBTITLE_LOG_PREF_KEY, log);
  }

  /**
   * 字幕默认轨 KV：{ itemId: { index, external, language, displayTitle, path, ts } }。
   * 记录流指纹而非裸 index（外部轨=文件名基名、内嵌轨=index+DisplayTitle），
   * 删轨导致 Jellyfin 重编号后仍能对上正确的轨道。不可达时返回 null。
   */
  async getSubtitleDefaults() {
    const prefs = await this.getDisplayPrefsCustomPrefs();
    if (!prefs) return null;
    const raw = prefs[SUBTITLE_DEFAULTS_PREF_KEY];
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  async saveSubtitleDefaults(map) {
    return this.saveDisplayPrefsCustomPrefs(SUBTITLE_DEFAULTS_PREF_KEY, map);
  }

  /**
   * Trigger Jellyfin library rescan & metadata refresh (Scans for newly added movies on disk)
   */
  async refreshLibrary(parentId = '') {
    if (!this.auth.isConfigured) return false;
    try {
      if (parentId && parentId !== 'all') {
        // Refresh specific media folder
        await fetch(`${this.auth.serverUrl}/Items/${parentId}/Refresh?Recursive=true&ImageRefreshMode=Default&MetadataRefreshMode=Default&ReplaceAllImages=false&ReplaceAllMetadata=false`, {
          method: 'POST',
          headers: this.getAuthHeaders()
        }).catch(() => {});
      }
      const res = await fetch(`${this.auth.serverUrl}/Library/Refresh`, {
        method: 'POST',
        headers: this.getAuthHeaders()
      });
      return res.ok;
    } catch (err) {
      console.warn('Failed to trigger library refresh:', err);
      return false;
    }
  }

  /**
   * Fetch all production years for current library (年份标签页)
   */
  async getYears(parentId = '') {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Recursive: 'true',
        IncludeItemTypes: 'Movie,Video,Episode'
      });
      if (parentId && parentId !== 'all') {
        query.set('parentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Years?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      const items = data.Items || [];
      // 按年份倒序排列（新的在前）
      return items.sort((a, b) => (parseInt(b.Name, 10) || 0) - (parseInt(a.Name, 10) || 0));
    } catch (err) {
      console.warn('Failed to fetch years:', err);
      return [];
    }
  }

  /**
   * Fetch similar / recommended items (详情页"相似推荐")
   */
  async getSimilarItems(itemId, limit = 12) {
    if (!this.auth.isConfigured || !itemId) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        limit: String(limit),
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,CommunityRating'
      });
      const res = await fetch(`${this.auth.serverUrl}/Items/${itemId}/Similar?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch similar items:', err);
      return [];
    }
  }

  /**
   * Fetch resumable (partially watched) items (继续观看)
   */
  async getResumeItems(parentId = '', limit = 30) {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        Recursive: 'true',
        Limit: String(limit),
        MediaTypes: 'Video',
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,CommunityRating,DateCreated,SeriesName,ParentIndexNumber,IndexNumber'
      });
      if (parentId && parentId !== 'all') {
        query.set('ParentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items/Resume?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch resume items:', err);
      return [];
    }
  }

  /**
   * Fetch played items sorted by last play date (观看历史)
   */
  async getPlayedHistory(parentId = '', startIndex = 0, limit = 100) {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        IncludeItemTypes: 'Movie,Episode,Video',
        Recursive: 'true',
        Filters: 'IsPlayed',
        SortBy: 'DatePlayed',
        SortOrder: 'Descending',
        StartIndex: String(startIndex),
        Limit: String(limit),
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,CommunityRating,SeriesName,ParentIndexNumber,IndexNumber'
      });
      if (parentId && parentId !== 'all') {
        query.set('ParentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch played history:', err);
      return [];
    }
  }

  /**
   * Fetch media segments (Jellyfin 12 原生分段：Intro/Credits/Recap 等).
   * Intro Skipper 等插件把分析结果写入原生分段存储，比其自有 V1 端点更可靠。
   */
  async getMediaSegments(itemId) {
    if (!this.auth.isConfigured || !itemId) return { Items: [] };
    try {
      const res = await fetch(`${this.auth.serverUrl}/MediaSegments/${itemId}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return { Items: [] };
      return await res.json();
    } catch {
      return { Items: [] };
    }
  }

  /**
   * Fetch intro/credits timestamps from the Intro Skipper plugin (跳过片头/片尾).
   * Returns { Introduction: {IntroStart, IntroEnd}, Credits: {...} } or null
   * when the plugin is not installed / no markers exist for the item.
   */
  async getIntroTimestamps(itemId) {
    if (!this.auth.isConfigured || !itemId) return null;
    try {
      const res = await fetch(`${this.auth.serverUrl}/Episode/${itemId}/IntroTimestamps/V1`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.Result || null;
    } catch {
      return null;
    }
  }

  /**
   * Fetch seasons of a series (电视剧季度列表)
   */
  async getSeasons(seriesId) {
    if (!this.auth.isConfigured || !seriesId) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,CommunityRating,IndexNumber,ChildCount,ImageTags'
      });
      const res = await fetch(`${this.auth.serverUrl}/Shows/${seriesId}/Seasons?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch seasons:', err);
      return [];
    }
  }

  /**
   * Fetch episodes of a series sorted by season/episode (剧集连播 / 按季选集)
   */
  async getEpisodes(seriesId, seasonId = '') {
    if (!this.auth.isConfigured || !seriesId) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,SeriesName,SeasonName,ParentIndexNumber,IndexNumber,Overview,MediaSources,ImageTags,Trickplay',
        SortBy: 'ParentIndexNumber,IndexNumber',
        SortOrder: 'Ascending'
      });
      if (seasonId) {
        query.set('seasonId', seasonId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Shows/${seriesId}/Episodes?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch episodes:', err);
      return [];
    }
  }

  /**
   * Fetch next-up episodes (NextUp 追剧更新视图)
   */
  async getNextUp(parentId = '', limit = 50) {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        userId: this.auth.userId,
        Limit: String(limit),
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,CommunityRating,SeriesName,ParentIndexNumber,IndexNumber,Overview,ImageTags'
      });
      if (parentId && parentId !== 'all') {
        query.set('ParentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Shows/NextUp?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch next-up episodes:', err);
      return [];
    }
  }

  /**
   * Fetch followed/favorite series for current user (追剧关注列表)
   */
  async getFollowedSeries(parentId = '', limit = 100) {
    if (!this.auth.isConfigured) return [];
    try {
      const query = new URLSearchParams({
        Recursive: 'true',
        IncludeItemTypes: 'Series',
        Filters: 'IsFavorite',
        SortBy: 'SortName',
        SortOrder: 'Ascending',
        Limit: String(limit),
        Fields: 'PrimaryImageAspectRatio,UserData,RunTimeTicks,ProductionYear,CommunityRating,ChildCount,ImageTags,Overview'
      });
      if (parentId && parentId !== 'all') {
        query.set('ParentId', parentId);
      }
      const res = await fetch(`${this.auth.serverUrl}/Users/${this.auth.userId}/Items?${query.toString()}`, {
        headers: this.getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.Items || [];
    } catch (err) {
      console.warn('Failed to fetch followed series:', err);
      return [];
    }
  }
}

export const jellyfin = new JellyfinClient();
