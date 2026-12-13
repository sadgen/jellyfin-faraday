/**
 * 长按计时（卡片 / 列表行的长按多选共用）：按住不动满 ms 触发一次 onFire。
 *
 * 除了调用方显式 cancel()（指针移动超过阈值、在元素上松开），这两种情况也要作废：
 * - 鼠标按住后滑出卡片、在别处松开：元素自己收不到 pointerup，没有兜底的话计时会一直
 *   走到头，800ms 后凭空切换一次选中
 * - 鼠标离开元素（leaveOnExit）：是拖动不是长按。触摸有隐式捕获、一滑就被滚动接管，
 *   不需要这条
 *
 * 返回的 cancel 可重复调用。
 */
export function armLongPress(el, onFire, ms, { leaveOnExit = false } = {}) {
  let timer = null;
  const cancel = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    if (leaveOnExit) el.removeEventListener('pointerleave', cancel);
    window.removeEventListener('pointerup', cancel);
    window.removeEventListener('pointercancel', cancel);
  };
  timer = setTimeout(() => {
    cancel();
    onFire();
  }, ms);
  if (leaveOnExit) el.addEventListener('pointerleave', cancel);
  window.addEventListener('pointerup', cancel);
  window.addEventListener('pointercancel', cancel);
  return cancel;
}
