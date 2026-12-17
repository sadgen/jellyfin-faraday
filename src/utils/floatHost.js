/**
 * 浮窗宿主桥（可选能力，能力检测）：
 *
 * 宿主（如桌面壳 desktop-faraday）可提供 window.faradayFloatHost：
 *   publish(snapshot)  主页面发布浮窗状态快照（窗口列表/置顶/链接组命令）
 *   onEvent(cb)        订阅宿主浮层回传的交互事件（main.closeWindow / mini.updateItem ...）
 *
 * 浮层页由宿主加载（如 app://faraday/floats.html），页面里存在 window.faradayFloatClient：
 *   onState(cb) / getState()  订阅主页面发布的快照
 *   emit(kind, ...args)       回传交互事件
 *   setHitRects(rects)        上报浮窗/弹窗的可交互矩形（宿主据此判断鼠标穿透）
 *   setPointerDown(down)      上报鼠标按键按下/松开（拖拽期间保持交互）
 *   onVisible(cb)             浮层显隐通知
 *
 * 普通浏览器没有这两个对象 —— getFloatHost() 返回 null，沿用页面内 DOM 浮窗，行为不变。
 */

export function getFloatHost() {
  if (typeof window === 'undefined') return null;
  const host = window.faradayFloatHost;
  if (!host || typeof host.publish !== 'function' || typeof host.onEvent !== 'function') return null;
  return host;
}

export function getFloatClient() {
  if (typeof window === 'undefined') return null;
  const client = window.faradayFloatClient;
  if (!client || typeof client.onState !== 'function' || typeof client.emit !== 'function') return null;
  return client;
}
