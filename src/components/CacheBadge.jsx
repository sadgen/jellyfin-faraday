/**
 * 本地缓存标记（仅桌面壳）：一格「索引」一格「缩略图」，亮 = 那套本地缓存里有这部片。
 * 缩略图指 trickplay 预览图（海报不算，见 utils/localCache.js）。
 * 都有 = 整块绿；只有一样 = 那一格亮（索引蓝 / 缩略图品红）、另一格熄灭；都没有 = 整块熄灭。
 * 两格都写了字，不只靠颜色区分。
 * 手机（<768px）卡片窄，带字的标记占地太大（2026-12-13 用户反馈）：只画两格拼起来的小色块、不写字，
 * 位置不变——左格索引、右格缩略图。
 */
const LIT = { index: 'bg-sky-400/90 text-slate-950', trickplay: 'bg-fuchsia-400/90 text-slate-950' };
const BOTH = 'bg-emerald-400/90 text-slate-950';
const DIM = 'bg-black/55 text-gray-400';
const TITLES = {
  none: '本地缓存里没有这部片（流索引、trickplay 缩略图都不在）',
  index: '流索引已缓存在本地（起播不必重下索引）；trickplay 缩略图不在',
  trickplay: 'trickplay 缩略图已缓存在本地；流索引不在',
  both: '流索引和 trickplay 缩略图都已缓存在本地'
};
const SEGMENTS = [['index', '索引'], ['trickplay', '缩略图']];

export default function CacheBadge({ state, compact = false }) {
  if (!state) return null;
  return (
    <span
      data-cache-state={state}
      title={TITLES[state]}
      className={`inline-flex items-stretch overflow-hidden rounded-[3px] md:rounded font-mono font-bold leading-none shadow-md border border-white/15 md:border-white/10 ${compact ? 'text-[9px]' : 'text-[10px]'}`}
    >
      {SEGMENTS.map(([key, label], i) => {
        const lit = state === 'both' || state === key;
        return (
          <span
            key={key}
            className={`w-2.5 h-1.5 md:w-auto md:h-auto md:px-1.5 md:py-0.5 ${lit ? (state === 'both' ? BOTH : LIT[key]) : DIM} ${i ? 'border-l border-black/30' : ''}`}
          >
            <span className="hidden md:inline">{label}</span>
          </span>
        );
      })}
    </span>
  );
}
