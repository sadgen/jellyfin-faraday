import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rangeSelection, applyRangeSelection, rectIntersects } from '../selection';
import { armLongPress } from '../longPress';

const set = (...ids) => new Set(ids);

describe('Shift 连选范围 rangeSelection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  it('锚点 → 目标之间（含两端），反着点也一样', () => {
    expect([...rangeSelection(order, 'b', 'd')]).toEqual(['b', 'c', 'd']);
    expect([...rangeSelection(order, 'd', 'b')]).toEqual(['b', 'c', 'd']);
    expect([...rangeSelection(order, 'c', 'c')]).toEqual(['c']);
  });
  it('没有锚点、或锚点/目标已不在当前列表（被筛掉、换了页签）→ 当普通点按', () => {
    expect(rangeSelection(order, null, 'c')).toBeNull();
    expect(rangeSelection(['a', 'x', 'c'], 'b', 'c')).toBeNull();
    expect(rangeSelection(order, 'b', 'zzz')).toBeNull();
  });
});

describe('把连选套到现有选择上 applyRangeSelection', () => {
  it('新范围全选上；范围之外原本点选的不动', () => {
    const next = applyRangeSelection(set('z'), set('b', 'c'), set());
    expect([...next].sort()).toEqual(['b', 'c', 'z']);
  });
  it('再 Shift 到别处：上一次那段不在新范围里的撤掉（范围跟着调整，不累加）', () => {
    const first = applyRangeSelection(set('z'), set('b', 'c', 'd'), set());
    const second = applyRangeSelection(first, set('b', 'c'), set('b', 'c', 'd'));
    expect([...second].sort()).toEqual(['b', 'c', 'z']);
    const third = applyRangeSelection(second, set('a', 'b', 'c', 'd', 'e'), set('b', 'c'));
    expect([...third].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'z']);
  });
  it('不改动传进来的 Set', () => {
    const sel = set('z');
    const range = set('b');
    applyRangeSelection(sel, range, set());
    expect([...sel]).toEqual(['z']);
    expect([...range]).toEqual(['b']);
  });
});

describe('框选命中 rectIntersects', () => {
  const card = { left: 100, right: 200, top: 100, bottom: 300 };
  it('有交叠（边界相触也算）', () => {
    expect(rectIntersects(card, { left: 0, right: 150, top: 0, bottom: 50 })).toBe(false);
    expect(rectIntersects(card, { left: 0, right: 150, top: 290, bottom: 400 })).toBe(true);
    expect(rectIntersects(card, { left: 200, right: 300, top: 0, bottom: 50 })).toBe(false);
    expect(rectIntersects(card, { left: 200, right: 300, top: 150, bottom: 250 })).toBe(true); // 边界相触
    expect(rectIntersects(card, { left: 0, right: 400, top: 0, bottom: 400 })).toBe(true);
  });
});

describe('长按计时 armLongPress', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const press = (el, opts = {}) => {
    let fired = 0;
    const cancel = armLongPress(el, () => { fired++; }, 800, opts);
    return { cancel, fired: () => fired };
  };

  it('按住不动满时长触发一次；触发后松手不再触发', () => {
    const el = document.createElement('div');
    const p = press(el);
    vi.advanceTimersByTime(799);
    expect(p.fired()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(p.fired()).toBe(1);
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(5000);
    expect(p.fired()).toBe(1);
  });

  it('鼠标按住滑出卡片、在别处松开：计时作废，不会到点凭空触发', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const p = press(el, { leaveOnExit: true });
    el.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(5000);
    expect(p.fired()).toBe(0);
  });

  it('在元素外松开（元素自己收不到 pointerup）同样作废', () => {
    const el = document.createElement('div');
    const p = press(el);
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(5000);
    expect(p.fired()).toBe(0);
    const q = press(el);
    window.dispatchEvent(new Event('pointercancel'));
    vi.advanceTimersByTime(5000);
    expect(q.fired()).toBe(0);
  });

  it('显式 cancel（移动超过阈值）；没开 leaveOnExit 时离开元素不作废（触摸）', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const p = press(el);
    el.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(800);
    expect(p.fired()).toBe(1);
    const q = press(el);
    q.cancel();
    q.cancel(); // 可重复调用
    vi.advanceTimersByTime(5000);
    expect(q.fired()).toBe(0);
  });
});
