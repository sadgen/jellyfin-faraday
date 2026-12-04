import { useState } from 'react';
import { Tag, Loader2, Check } from 'lucide-react';
import { jellyfin } from '../api/jellyfinClient';

/**
 * LTX 目录改名（2026-12-04 用户需求：网页上点一下就能加/去 LTX 后缀）。
 *
 * 行为：把片目录改成「番号 (LTX)」，目录内视频/字幕等同名文件一起改名，
 *      保持「目录名 == 主文件名」的约定（转码脚本按 $BASE.mp4 找文件）。
 * 代价：Jellyfin 会重建条目（ItemId=路径哈希）。播放记录由服务端后台迁移，
 *      trickplay 需重新生成。所以这里要二次确认。
 *
 * 只对主库 /data/zfs_jav 的条目显示；重复条目（(dup)）不显示。
 */
export default function LtxRenameButton({ item, onDone }) {
  const [state, setState] = useState('idle'); // idle | confirm | busy | ok | error
  const [msg, setMsg] = useState('');

  const path = item?.Path || '';
  if (!path.startsWith('/data/zfs_jav/')) return null;
  const folder = path.split('/').slice(-2, -1)[0] || '';
  if (!folder || folder.includes('(dup')) return null;

  const isLtx = folder.includes(' (LTX)');
  const mode = isLtx ? 'remove' : 'add';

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
          <div className="text-gray-300 mt-0.5">
            {isLtx ? `去掉后缀：${folder}` : `加后缀：${folder} → ${folder} (LTX)`}
          </div>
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

  return (
    <button
      onClick={() => setState('confirm')}
      disabled={state === 'busy'}
      className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2 text-emerald-300 disabled:opacity-60"
    >
      {state === 'busy' ? <Loader2 size={12} className="animate-spin" />
        : state === 'ok' ? <Check size={12} /> : <Tag size={12} />}
      <span className="truncate">
        {state === 'busy' ? '改名中…'
          : state === 'ok' ? `已改名：${msg}（刷新可见，播放记录后台迁移）`
          : state === 'error' ? `失败：${msg}`
          : isLtx ? '取消 LTX 后缀' : '重命名为 LTX'}
      </span>
    </button>
  );
}
