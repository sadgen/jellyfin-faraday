import { useEffect, useState } from 'react';
import { Database, Trash2, Scissors } from 'lucide-react';
import { syncLocalCache, formatCacheBytes, describeCacheAction } from '../utils/localCache';

/** 「清最旧」档位，与 desktop 缓存菜单一致 */
const PRUNE_FRACTIONS = [0.3, 0.6, 0.9];

/**
 * 安卓壳本地缓存管理（对齐 desktop 的缓存菜单：看占用、分别清空、清最旧 30%·60%·90%）。
 * desktop 用应用菜单管缓存、它的桥没有操作面；本面板由 SettingsModal 按 hasLocalCacheManage()
 * 决定挂不挂，这里只管渲染与调用。
 */
function Row({ label, title, hint, value }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-gray-400 flex items-center gap-1.5 min-w-0">
        <Database size={13} className="text-fuchsia-400 flex-shrink-0" />
        <span title={title}>{label}</span>
      </span>
      <span className="font-mono text-white text-[11px] text-right whitespace-nowrap">
        {value}
        {hint && <span className="text-gray-500"> {hint}</span>}
      </span>
    </div>
  );
}

export default function LocalCachePanel() {
  const bridge = typeof window !== 'undefined' ? window.desktopFaradayCache : null;
  const [stats, setStats] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const refresh = async () => {
    try {
      setStats(await bridge.stats());
    } catch {
      setNote('读取缓存状态失败');
    }
  };

  useEffect(() => {
    bridge.stats().then(setStats, () => setNote('读取缓存状态失败'));
  }, [bridge]);

  /** 操作完立刻重拉快照：卡片标记不必等原生的节流通知（最长 1.5 秒） */
  const run = async (kind, action, fraction) => {
    setBusy(true);
    setNote('');
    try {
      const result = await action();
      if (typeof bridge.refresh === 'function') await bridge.refresh().catch(() => {});
      syncLocalCache();
      await refresh();
      setNote(describeCacheAction(kind, result, fraction));
    } catch {
      setNote('操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const quota = (s) => (s && s.quotaBytes ? `/ ${formatCacheBytes(s.quotaBytes)}` : '');
  const index = stats && stats.index;
  const image = stats && stats.image;

  return (
    <div className="bg-black/40 rounded-xl p-4 border border-white/5 flex flex-col gap-2.5 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-gray-400 font-medium flex items-center gap-1.5">
          <Database size={13} className="text-fuchsia-400" />
          <span>本机缓存（流索引 / 图片）</span>
        </span>
        <button
          onClick={refresh}
          disabled={busy}
          className="text-[10px] text-gray-500 hover:text-white transition disabled:opacity-50"
          title="重新读取两套缓存的占用"
        >
          刷新
        </button>
      </div>

      <Row
        label="流索引"
        title="影片的起播索引（ftyp+moov）在本机：起播不必重下索引"
        value={index ? `${index.items} 项 · ${formatCacheBytes(index.bytes)}` : '读取中…'}
        hint={index ? quota(index) : ''}
      />
      <Row
        label="图片"
        title="海报、trickplay 缩略图、头像、字幕"
        value={image ? `${image.items} 项 · ${formatCacheBytes(image.bytes)}` : '读取中…'}
        hint={image ? quota(image) : ''}
      />

      <div className="grid grid-cols-2 gap-2 pt-1">
        <button
          onClick={() => run('clearIndex', () => bridge.clearIndex())}
          disabled={busy || !index || !index.items}
          className="px-2 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-40"
        >
          <Trash2 size={12} />
          <span>清空流索引</span>
        </button>
        <button
          onClick={() => run('clearImage', () => bridge.clearImage())}
          disabled={busy || !image || !image.items}
          className="px-2 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 font-medium flex items-center justify-center gap-1.5 transition disabled:opacity-40"
        >
          <Trash2 size={12} />
          <span>清空图片</span>
        </button>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-gray-500 flex items-center gap-1.5 flex-shrink-0" title="两套缓存各自从最久没用的删起">
          <Scissors size={12} />
          <span>清最旧</span>
        </span>
        <div className="grid grid-cols-3 gap-1.5 flex-1">
          {PRUNE_FRACTIONS.map((f) => (
            <button
              key={f}
              onClick={() => run('prune', () => bridge.pruneOldest(f), f)}
              disabled={busy}
              className="py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 font-mono transition disabled:opacity-40"
            >
              {Math.round(f * 100)}%
            </button>
          ))}
        </div>
      </div>

      <div className="text-[10px] text-gray-500 leading-relaxed">
        两套缓存各有 1024 MB 上限，写满自动淘汰最久没用的；清理不影响正在播放的影片，下次用到会重新下载。
      </div>
      {note && (
        <div role="status" className="text-[11px] text-fuchsia-300 break-words">
          {note}
        </div>
      )}
    </div>
  );
}
