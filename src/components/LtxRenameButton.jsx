import { useState } from 'react';
import { Tag, Loader2, Check, Eraser } from 'lucide-react';
import { jellyfin } from '../api/jellyfinClient';

/**
 * 目录改名（2026-12-04 用户需求：网页上点一下就能改目录名）。
 *
 * 三种动作（按当前目录名自动判断）：
 *   X          → 「重命名为 LTX」    X → X (LTX)
 *   X (LTX)    → 「取消 LTX 后缀」   X (LTX) → X
 *   X (dup)    → 「去掉重复标记」    X (dup) → X（须先删掉另一份，否则目标已存在）
 *
 * 代价：Jellyfin 会重建条目（ItemId=路径哈希）。播放记录由服务端后台迁移，
 *      trickplay 需重新生成。所以这里要二次确认。
 *
 * 只对主库 /data/zfs_jav 的条目显示。
 */
const DUP_RE = /\s*\(dup\d*\)\s*$/i;

export default function LtxRenameButton({ item }) {
  const [state, setState] = useState('idle'); // idle | confirm | busy | ok | error
  const [msg, setMsg] = useState('');

  const path = item?.Path || '';
  if (!path.startsWith('/data/zfs_jav/')) return null;
  const folder = path.split('/').slice(-2, -1)[0] || '';
  if (!folder) return null;

  const isDup = DUP_RE.test(folder);
  const isLtx = folder.includes(' (LTX)');
  const mode = isDup ? 'dedup' : (isLtx ? 'remove' : 'add');

  const preview = isDup
    ? `${folder} → ${folder.replace(DUP_RE, '')}`
    : isLtx
      ? `${folder} → ${folder.replace(' (LTX)', '')}`
      : `${folder} → ${folder} (LTX)`;

  const label = isDup ? '去掉重复标记' : (isLtx ? '取消 LTX 后缀' : '重命名为 LTX');

  const doRename = async () => {
    setState('busy');
    setMsg('');
    try {
      const res = await jellyfin.renameItemLtx(item.Id, mode);
      if (!res?.ok) throw new Error(res?.error || '改名失败');
      setState('ok');
      setMsg(res.newFolder || '');
      // 不改 onUpdateItem：改名后 ItemId 已变，按旧 id 打补丁会把卡片弄成失效条目。
      // 由用户下拉刷新（或下次进入列表）自然拿到新条目。
    } catch (e) {
      setState('error');
      setMsg(String(e?.message || e));
    }
  };

  if (state === 'confirm') {
    return (
      <div className="px-3 py-2 text-[11px] text-amber-200 bg-amber-900/25 rounded">
        <div className="mb-1.5 leading-relaxed">
          改名会让 Jellyfin 重建条目：<b>播放记录自动迁移</b>，trickplay 需重新生成。
          <div className="text-gray-300 mt-0.5">{preview}</div>
          {isDup && (
            <div className="text-gray-400 mt-1">
              提示：另一份没删的话会报「目标目录已存在」，先用 ⋮ → 从磁盘删除 删掉不要的那份。
            </div>
          )}
        </div>
        <div className="flex gap-2">
          <button
            onClick={doRename}
            className="px-2 py-1 bg-amber-500 text-black rounded font-bold"
          >
            确认改名
          </button>
          <button
            onClick={() => setState('idle')}
            className="px-2 py-1 bg-white/10 rounded"
          >
            取消
          </button>
        </div>
      </div>
    );
  }

  const Icon = state === 'busy' ? Loader2 : state === 'ok' ? Check : isDup ? Eraser : Tag;

  return (
    <button
      onClick={() => setState('confirm')}
      disabled={state === 'busy'}
      className={`w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2 disabled:opacity-60 ${
        isDup ? 'text-sky-300' : 'text-emerald-300'
      }`}
    >
      <Icon size={12} className={state === 'busy' ? 'animate-spin' : ''} />
      <span className="truncate">
        {state === 'busy' ? '改名中…'
          : state === 'ok' ? `已改名：${msg}（刷新可见，播放记录后台迁移）`
          : state === 'error' ? `失败：${msg}`
          : label}
      </span>
    </button>
  );
}
