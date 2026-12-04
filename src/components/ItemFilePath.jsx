import { useEffect, useState } from 'react';
import { FolderOpen, Copy, Check, HardDrive } from 'lucide-react';
import { jellyfin } from '../api/jellyfinClient';

/**
 * 原始文件路径展示（三点菜单用）：目录灰、文件名亮，点击整块复制完整路径。
 * 2026-12-04 加文件大小/分辨率/编码一行——重复条目肉眼比大小时靠它判断是否同一文件。
 * 主库列表查询已带 Path（去重用的轻量直存字段）；缺失时（剧集页等）
 * 懒拉单条详情补齐，拉不到（无路径的聚合条目）整块不渲染。
 */
function fmtSize(bytes) {
  if (!bytes || bytes <= 0) return null;
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / 1024 ** 2;
  if (mb >= 1) return `${mb.toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

function mediaSummary(item) {
  const src = (item?.MediaSources || []).slice().sort((a, b) => (b?.Size || 0) - (a?.Size || 0))[0];
  const v = (item?.MediaStreams || []).find((s) => s?.Type === 'Video')
    || (src?.MediaStreams || []).find((s) => s?.Type === 'Video');
  const size = fmtSize(src?.Size);
  const res = v?.Width && v?.Height ? `${v.Width}×${v.Height}` : null;
  const codec = v?.Codec ? String(v.Codec).toUpperCase() : null;
  if (!size && !res && !codec) return null;
  return { size, res, codec };
}

export default function ItemFilePath({ item, label = '文件路径' }) {
  const [path, setPath] = useState(item?.Path || null);
  const [missing, setMissing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [info, setInfo] = useState(() => mediaSummary(item));

  useEffect(() => {
    let cancelled = false;
    setCopied(false);
    setInfo(mediaSummary(item));

    const apply = (d) => {
      if (cancelled || !d) return;
      if (d.Path) setPath(d.Path);
      const sum = mediaSummary(d);
      if (sum) setInfo(sum);
    };

    if (item?.Path) {
      setPath(item.Path);
      setMissing(false);
      // 列表查询一般不带 MediaSources（文件大小），缺大小就补拉一次详情
      if (!mediaSummary(item)?.size && item?.Id) {
        jellyfin.getItemDetails(item.Id, 'MediaSources')
          .then(apply)
          .catch(() => {});
      }
      return () => { cancelled = true; };
    }

    setPath(null);
    setMissing(false);
    if (!item?.Id) return;
    jellyfin.getItemDetails(item.Id, 'MediaSources')
      .then((d) => {
        if (cancelled) return;
        const p = d?.Path || null;
        setPath(p);
        setMissing(!p);
        apply(d);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      });
    return () => { cancelled = true; };
  }, [item?.Id, item?.Path]);

  if (!path || missing) return null;

  // 兼容 Windows 反斜杠路径：取最后一段为文件名
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = slash >= 0 ? path.slice(slash + 1) : path;

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(path);
      } else {
        const ta = document.createElement('textarea');
        ta.value = path;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 复制失败静默（select-all 的文本仍可手动长按复制）
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title="点击复制完整路径"
      className="w-full text-left flex flex-col gap-1 group/path"
    >
      <div className="flex items-center gap-1.5 text-gray-500">
        <FolderOpen size={12} className="flex-shrink-0" />
        <span className={`text-[10px] ${copied ? 'text-emerald-400' : ''}`}>
          {copied ? '已复制' : label}
        </span>
        <span className="flex-1" />
        {copied
          ? <Check size={12} className="text-emerald-400 flex-shrink-0" />
          : <Copy size={12} className="flex-shrink-0 opacity-40" />}
      </div>
      <div className="font-mono text-[10px] leading-relaxed break-all select-all">
        {dir && <span className="text-gray-500">{dir}</span>}
        <span className="text-cyan-300 font-bold">{name}</span>
      </div>
      {info && (
        <div className="flex items-center gap-1.5 text-[10px] text-gray-500 select-none">
          <HardDrive size={11} className="flex-shrink-0" />
          {info.size && <span className="text-amber-300 font-bold">{info.size}</span>}
          {info.res && <span>{info.res}</span>}
          {info.codec && <span>{info.codec}</span>}
        </div>
      )}
    </button>
  );
}
