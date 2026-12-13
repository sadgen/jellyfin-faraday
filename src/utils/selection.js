/**
 * 多选的纯逻辑（不碰 DOM），界面在 LibraryView / MediaCard。
 */

/**
 * Shift 点按的连选范围：从「锚点」到「这一条」之间（按展示顺序）的全部条目。
 * 锚点不在当前列表里（被筛掉 / 换了页签）、或目标不在列表里时返回 null——调用方按普通点按处理。
 *
 * @param {string[]} orderedIds 当前展示顺序的条目 id
 * @param {string|null} anchorId 锚点
 * @param {string} targetId 这次 Shift 点按的条目
 * @returns {Set<string>|null}
 */
export function rangeSelection(orderedIds, anchorId, targetId) {
  if (!anchorId) return null;
  const from = orderedIds.indexOf(anchorId);
  const to = orderedIds.indexOf(targetId);
  if (from === -1 || to === -1) return null;
  const [a, b] = from <= to ? [from, to] : [to, from];
  return new Set(orderedIds.slice(a, b + 1));
}

/**
 * 把一次连选套到现有选择上：新范围全选上，上一次连选的范围里不在新范围内的撤掉
 * （范围跟着 Shift 点按的位置调整，不一段段累加）；范围之外原本单独点选的不动。
 *
 * @param {Set<string>} selection 当前已选
 * @param {Set<string>} ids 新的范围
 * @param {Set<string>} previousRange 上一次连选的范围（没有就传空 Set）
 * @returns {Set<string>} 新的选择（不改动传入的 Set）
 */
export function applyRangeSelection(selection, ids, previousRange) {
  const next = new Set(selection);
  for (const id of previousRange || []) {
    if (!ids.has(id)) next.delete(id);
  }
  for (const id of ids) next.add(id);
  return next;
}

/** 框选命中：卡片矩形与选框有交叠（边界相触也算） */
export function rectIntersects(card, box) {
  return card.right >= box.left && card.left <= box.right && card.bottom >= box.top && card.top <= box.bottom;
}
