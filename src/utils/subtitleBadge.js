/**
 * JAV 字幕/版本角标判定（2026-10-29 用户拍板的组合规则）
 *
 * 前缀：文件名 -LTX / (LTX) → L；-U / -UC → U
 * 后缀：中文字幕 → 追加 C
 *   - 硬字幕：只能靠文件名后缀 -C / -CH / -UC（含紧贴番号数字的 …ch，如 MIKR-089ch）
 *   - 软字幕：条目存在字幕流（MediaStreams 或 HasSubtitles）
 *   - 新命名把 LTX 放在括号里，判断 C 时先剥掉 " (LTX)"
 * 全空 → Raw
 * 尾缀（2026-11-18）：视频流编码为 av1（批量转码产物）→ 追加 -a，如 LC-a / L-a / Raw-a
 * 基础六种：L / U / LC / UC / C / Raw（-a 为附加尾缀，不单列枚举）
 *
 * 非番号样式条目一律返回 null（8096 剧集/普通电影不误报）。
 * 判定一律以文件名（Path 基名）为准，Name（刮削后为「番号 标题」）仅作缺省兜底。
 */

// 番号样式：字母数字段（须含字母，容纳 FC2 / 300MIUM）+ 可选 -PPV + 连字符 + 2~8 位数字
const JAV_CODE_RE = /^(?=[A-Za-z0-9-]*[A-Za-z])[A-Za-z0-9]{2,10}(?:-PPV)?-\d{2,8}/i;
const SUFFIX_L_RE = /(?:-ltx|\s*\(ltx\))$/i;
const SUFFIX_U_RE = /-(u|uc)$/i;
// 硬字幕：连字符后缀 -C/-CH/-UC，或紧贴数字的 glued ch（MIKR-089ch）
const SUFFIX_C_RE = /-(c|ch|uc)$|\dch$/i;

export const SUBTITLE_BADGE_LABELS = ['L', 'U', 'LC', 'UC', 'C', 'Raw'];

function fileNameOf(item) {
  const raw = item?.Path || item?.Name || '';
  if (!raw) return '';
  return raw.split(/[\\/]/).pop().replace(/\.[A-Za-z0-9]{1,5}$/, '');
}

// 列表接口的 Fields 决定是否带流信息：主网格显式列 @jellyfinClient queryMediaPage，
// 文件夹视图只回 MediaSources[].MediaStreams，故两级都取。
function streamsOf(item) {
  if (Array.isArray(item?.MediaStreams) && item.MediaStreams.length) return item.MediaStreams;
  const nested = item?.MediaSources?.[0]?.MediaStreams;
  return Array.isArray(nested) ? nested : [];
}

export function hasSubtitleStream(item) {
  if (streamsOf(item).some((s) => s?.Type === 'Subtitle')) return true;
  return item?.HasSubtitles === true;
}

// av1 尾缀（-a）：视频流编码为 av1 即命中；无流信息时静默降级为不加
function isAv1Video(item) {
  const v = streamsOf(item).find((s) => s?.Type === 'Video');
  return (v?.Codec || '').toLowerCase() === 'av1';
}

/**
 * @returns {{label: string} | null} null = 非番号条目，不显示角标；label 可带 -a 尾缀
 */
export function getSubtitleBadge(item) {
  const name = fileNameOf(item);
  if (!name || !JAV_CODE_RE.test(name)) return null;

  const prefix = SUFFIX_L_RE.test(name) ? 'L' : SUFFIX_U_RE.test(name) ? 'U' : '';
  // " (LTX)" 在末尾时先剥掉，后面的 -C/-UC 才能被 SUFFIX_C_RE 看到
  const baseName = name.replace(/\s*\(ltx\)$/i, '');
  const hasC = SUFFIX_C_RE.test(baseName) || hasSubtitleStream(item);

  let label;
  if (prefix) label = hasC ? `${prefix}C` : prefix;
  else if (hasC) label = 'C';
  else label = 'Raw';
  if (isAv1Video(item)) label += '-a';
  return { label };
}

// 标签筛选用的可选项：L / U / C / Raw / AV1(-a)，与角标同一套判定。
// 每个标签三态：有（带该标签）/ 非（不带）/ 不限；多个标签之间取交集（有 L + 有 C = LC）。
// 没有角标的条目对每个标签都算「非」：非 L + 非 U + 非 C = Raw 再加上没有角标的条目。
export const BADGE_FILTER_OPTIONS = [
  { key: 'L', label: 'L', title: 'LTX 无码泄漏版' },
  { key: 'U', label: 'U', title: '破解/无码版 (-U/-UC)' },
  { key: 'C', label: 'C', title: '有中文字幕（硬字或字幕流）' },
  { key: 'Raw', label: 'Raw', title: '无 L/U 也无中字（生肉）' },
  { key: 'AV1', label: 'AV1', title: '已转码为 AV1（-a 尾缀）' }
];

export function getBadgeBits(item) {
  const badge = getSubtitleBadge(item);
  if (!badge) return null;
  const isAv1 = badge.label.endsWith('-a');
  const base = isAv1 ? badge.label.slice(0, -2) : badge.label;
  return {
    L: base.startsWith('L'),
    U: base.startsWith('U'),
    C: base.endsWith('C'),
    Raw: base === 'Raw',
    AV1: isAv1
  };
}

/** 点一下标签按钮轮到的下一态：不限 → 有 → 非 → 不限（undefined） */
export function nextBadgeMode(mode) {
  if (mode === undefined) return 'yes';
  return mode === 'yes' ? 'no' : undefined;
}

/**
 * @param {object} item
 * @param {Record<string, 'yes'|'no'>} filter - 键 = BADGE_FILTER_OPTIONS 的 key；
 *   'yes' = 有该标签，'no' = 没有该标签；没写的 key 不限，空对象 = 不筛选
 */
export function matchesBadgeFilter(item, filter = {}) {
  const keys = Object.keys(filter || {});
  if (keys.length === 0) return true;
  // 非番号条目没有角标 = 每个标签都没有：「有 X」下一律不出现，「非 X」下照常留下
  const bits = getBadgeBits(item) || {};
  return keys.every((k) => (filter[k] === 'no' ? bits[k] !== true : bits[k] === true));
}
