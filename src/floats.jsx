import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import FloatingWindowsContainer from './components/FloatingWindowsContainer';
import ErrorBoundary from './components/ErrorBoundary';
import { getFloatClient } from './utils/floatHost';
import './index.css';
import './floats-host.css';

// 浮层页专有：把页体变透明（透明 BrowserWindow 才能透出下面的影视页/画廊）
document.documentElement.classList.add('faraday-float-host');

window.__FARADAY_BUILD__ = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';

const client = getFloatClient();

// 指针是否落在浮窗/弹窗上（用于按下鼠标时保持交互；DOM 命中比矩形更准）
function isOverFloat(x, y) {
  if (typeof document === 'undefined') return false;
  const el = document.elementFromPoint(x, y);
  if (!el) return false;
  return !!(el.closest('[data-floating-item]') || el.closest('[data-native-overlap="modal"]'));
}

// 上报给主进程的可交互矩形（主进程轮询全局光标判断是否关闭鼠标穿透）：
// 浮窗根节点 + 其内部弹窗/菜单遮罩（弹窗用固定定位会超出浮窗根节点矩形）。
function collectHitRects() {
  const out = [];
  const seen = new Set();
  const add = (el) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0.5 || r.height <= 0.5) return;
    const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push([r.left, r.top, r.width, r.height]);
  };
  document.querySelectorAll('[data-floating-item]').forEach((root) => {
    add(root);
    root.querySelectorAll('[data-native-overlap], .fixed.inset-0').forEach(add);
  });
  return out;
}

function emitMain(kind, ...args) {
  client?.emit(`main.${kind}`, ...args);
}
function emitMini(kind, ...args) {
  client?.emit(`mini.${kind}`, ...args);
}

// 稳定的回调对象：与 App.jsx 里传给两个 FloatingWindowsContainer 的 props 一一对应，
// 只是把处理动作转成事件交给主页面执行（状态仍是主页面那份，单一事实源）。
const mainHandlers = {
  onCloseWindow: (id) => emitMain('closeWindow', id),
  onSkipWindow: (id) => emitMain('skipWindow', id),
  onExpandWindow: (item) => emitMain('expandWindow', item),
  onMaximizeWindow: (winId, chromeH) => emitMain('maximizeWindow', winId, chromeH),
  onExclusiveWindow: (winId) => emitMain('exclusiveWindow', winId),
  onCropChangeWindow: (winId, crop) => emitMain('cropChangeWindow', winId, crop),
  onBringToFront: (winId) => emitMain('bringToFront', winId),
  onUpdateItem: (item) => emitMain('updateItem', item),
  onDeleteItem: (itemId) => emitMain('deleteItem', itemId),
  onSwitchItem: (currentItemId, newItem) => emitMain('switchItem', currentItemId, newItem),
  onSyncSeek: (winId, fromTime, toTime) => emitMain('syncSeek', winId, fromTime, toTime),
  onSyncPlay: (winId, paused) => emitMain('syncPlay', winId, paused),
  onSyncToggle: (winId) => emitMain('syncToggle', winId),
  onSyncPosition: (winId, time) => emitMain('syncPosition', winId, time)
};

const miniHandlers = {
  onCloseWindow: (id) => emitMini('closeWindow', id),
  onSkipWindow: (id) => emitMini('skipWindow', id),
  onExpandWindow: (item) => emitMini('expandWindow', item),
  onMaximizeWindow: () => {},
  onExclusiveWindow: () => {},
  onCropChangeWindow: () => {},
  onBringToFront: () => {},
  onUpdateItem: (item) => emitMini('updateItem', item),
  onDeleteItem: (itemId) => emitMini('deleteItem', itemId),
  onSwitchItem: () => {},
  onPlayingChange: (itemId, playing) => emitMini('playingChange', itemId, playing)
};

function FloatsApp() {
  const [state, setState] = useState(() => (client ? client.getState() : null));

  const lastRectsJsonRef = useRef('');
  const pointerDownRef = useRef(false);

  const reportHitRects = () => {
    if (!client || typeof client.setHitRects !== 'function') return;
    const rects = collectHitRects();
    const json = JSON.stringify(rects);
    if (json === lastRectsJsonRef.current) return;
    lastRectsJsonRef.current = json;
    client.setHitRects(rects);
  };

  useEffect(() => {
    if (!client) return undefined;
    return client.onState((next) => setState(next));
  }, []);

  // 状态更新（浮窗/弹窗挂载卸载）后 DOM 落定再上报命中矩形
  useEffect(() => {
    if (!client) return undefined;
    const raf = requestAnimationFrame(() => reportHitRects());
    return () => cancelAnimationFrame(raf);
  }, [state]);

  useEffect(() => {
    if (!client) return undefined;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        reportHitRects();
      });
    };
    // 拖拽/缩放/最大化改的是组件内部 layout style，不经过 React 状态发布；
    // 用 MutationObserver 跟踪 style 变化更新命中矩形
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', schedule);

    const onDown = (e) => {
      const over = isOverFloat(e.clientX, e.clientY);
      if (over && !pointerDownRef.current) {
        pointerDownRef.current = true;
        client.setPointerDown?.(true);
      } else if (!over && pointerDownRef.current) {
        pointerDownRef.current = false;
        client.setPointerDown?.(false);
      }
    };
    const onUp = () => {
      if (!pointerDownRef.current) return;
      pointerDownRef.current = false;
      reportHitRects();
      client.setPointerDown?.(false);
    };
    const onBlur = () => {
      if (!pointerDownRef.current) return;
      pointerDownRef.current = false;
      client.setPointerDown?.(false);
    };
    const offVisible = client.onVisible?.((visible) => {
      if (!visible) pointerDownRef.current = false;
      else schedule();
    });

    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('blur', onBlur);
    schedule();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('blur', onBlur);
      offVisible?.();
    };
  }, []);

  if (!client) return null;
  const mainWindows = Array.isArray(state?.mainWindows) ? state.mainWindows : [];
  const miniWindows = Array.isArray(state?.miniWindows) ? state.miniWindows : [];

  return (
    <>
      <FloatingWindowsContainer
        windows={mainWindows}
        frontWindowId={state?.frontWindowId ?? null}
        {...mainHandlers}
        syncedIds={state?.syncedIds || null}
        syncSeekCommands={state?.syncSeekCommands || null}
        syncPlayCommands={state?.syncPlayCommands || null}
      />
      <FloatingWindowsContainer
        windows={miniWindows}
        frontWindowId={null}
        {...miniHandlers}
      />
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <FloatsApp />
    </ErrorBoundary>
  </React.StrictMode>
);
