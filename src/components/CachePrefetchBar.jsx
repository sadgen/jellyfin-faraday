/**
 * 多选底栏里的「加载索引缓存 / 加载缩略图缓存」两个按钮，以及挂在栏上的进度/结果行。
 * 只在桌面壳里出现（没有本地缓存的纯网页版不渲染）；下载由壳执行，见 hooks/useCachePrefetch.js。
 */
import { Zap, Images, X } from 'lucide-react';
import { formatBytes, summarizePrefetch } from '../utils/cachePrefetch';

// 与卡片上的缓存标记同色：索引蓝、缩略图品红
const KIND = {
  index: { label: '索引缓存', short: '索引', icon: Zap, tone: 'border-sky-400/40 text-sky-300 hover:bg-sky-400/20', fill: 'bg-sky-400/25' },
  trickplay: { label: '缩略图缓存', short: '缩略图', icon: Images, tone: 'border-fuchsia-400/40 text-fuchsia-300 hover:bg-fuchsia-400/20', fill: 'bg-fuchsia-400/25' }
};

function PrefetchButton({ kind, job, busy, onStart, onCancel }) {
  const def = KIND[kind];
  const Icon = def.icon;
  const running = job && !job.finished && job.kind === kind ? job : null;
  const pct = running && running.total ? Math.min(100, Math.round((running.done / running.total) * 100)) : 0;
  return (
    <button
      data-cache-prefetch={running ? 'running' : 'idle'}
      onClick={() => (running ? onCancel() : onStart(kind))}
      disabled={!running && busy}
      title={
        running
          ? '点击取消：不再开始新的，正在下载的几项会下完'
          : `${kind === 'index' ? '把选中影片的流索引（MP4 的 moov）下载到本地，之后起播不必重下' : '把选中影片的 trickplay 缩略图下载到本地，之后悬停/拖进度不必重下'}${busy ? '（等当前加载任务做完）' : ''}`
      }
      className={`relative overflow-hidden px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1.5 transition ${def.tone} ${!running && busy ? 'opacity-40 cursor-not-allowed' : ''}`}
    >
      {running && <span className={`absolute inset-y-0 left-0 transition-all duration-300 ${def.fill}`} style={{ width: `${pct}%` }} />}
      <Icon size={13} className="relative" />
      <span className="relative font-mono">
        {running ? `停止 ${def.short} ${running.done}/${running.total}` : def.label}
      </span>
    </button>
  );
}

/** 两个按钮；渲染在多选底栏的按钮行里 */
export function CachePrefetchButtons({ job, busy, onStart, onCancel }) {
  return (
    <>
      <div className="w-px h-5 bg-white/10" />
      <PrefetchButton kind="index" job={job} busy={busy} onStart={onStart} onCancel={onCancel} />
      <PrefetchButton kind="trickplay" job={job} busy={busy} onStart={onStart} onCancel={onCancel} />
    </>
  );
}

/** 进度 / 结果：占底栏的一整行。做完后显示汇总，可关闭；进行中点「停止」= 取消 */
export function CachePrefetchStatus({ job, onCancel, onDismiss }) {
  const running = !job.finished;
  const name = KIND[job.kind]?.short || job.kind;
  return (
    <div
      data-cache-prefetch-status={running ? 'running' : 'done'}
      className="basis-full flex items-center justify-center gap-2 px-1 text-[11px] text-gray-300"
    >
      <span className="font-mono">
        {running
          ? `正在加载${name} ${job.done}/${job.total}${job.kind === 'trickplay' ? ' 张' : ' 部'}${job.bytes ? ` · 已下载 ${formatBytes(job.bytes)}` : ''}`
          : summarizePrefetch(job)}
      </span>
      {running ? (
        <button
          onClick={onCancel}
          className="px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/20 text-gray-200 hover:text-white transition"
          title="不再开始新的；正在下载的几项会下完"
        >
          停止
        </button>
      ) : (
        <button onClick={onDismiss} className="p-1 rounded-lg hover:bg-white/10 text-gray-400 hover:text-white transition" title="关闭">
          <X size={12} />
        </button>
      )}
    </div>
  );
}
