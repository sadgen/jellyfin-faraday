import { describe, it, expect, beforeEach } from 'vitest';
import {
  calculateSlotStyle,
  calculateMiniStyle,
  getStoredMiniWindowWidth,
  setStoredMiniWindowWidth
} from '../windowLayout';

function setViewport(width, height) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

describe('windowLayout mini floating window', () => {
  beforeEach(() => {
    localStorage.clear();
    setViewport(1920, 1080);
  });

  it('默认宽度等于三窗布局左侧小窗（slot 1）宽度', () => {
    const smallSlot = calculateSlotStyle(1).width;
    const mini = calculateMiniStyle({ left: 400, top: 400, width: 180, height: 270 });
    expect(mini.width).toBe(smallSlot);
    // 高度 = 视频区(16:9) + chrome
    expect(mini.height).toBe(Math.round(smallSlot * 9 / 16) + 72);
  });

  it('记住手动调整过的宽度并优先使用', () => {
    setStoredMiniWindowWidth(560);
    expect(getStoredMiniWindowWidth()).toBe(560);
    const mini = calculateMiniStyle({ left: 400, top: 400, width: 180, height: 270 });
    expect(mini.width).toBe(560);
  });

  it('记忆宽度超视口时钳制进屏幕（宽/高双约束）', () => {
    setStoredMiniWindowWidth(5000);
    const mini = calculateMiniStyle({ left: 100, top: 300, width: 180, height: 270 });
    expect(mini.width).toBeLessThanOrEqual(1920 - 24);
    expect(mini.height).toBeLessThanOrEqual(1080 - 64 - 12);
    expect(mini.left).toBeGreaterThanOrEqual(12);
    expect(mini.left + mini.width).toBeLessThanOrEqual(1920);
  });

  it('脏/非法记忆值被忽略，回落三窗小窗宽度', () => {
    localStorage.setItem('faraday_mini_window_width', 'abc');
    expect(getStoredMiniWindowWidth()).toBe(null);
    const mini = calculateMiniStyle({ left: 400, top: 400, width: 180, height: 270 });
    expect(mini.width).toBe(calculateSlotStyle(1).width);
  });

  it('窄视口（平板）下默认宽度跟随 slot 1 并完整可见', () => {
    setViewport(900, 700);
    const mini = calculateMiniStyle({ left: 300, top: 200, width: 160, height: 240 });
    expect(mini.width).toBe(calculateSlotStyle(1).width);
    expect(mini.left).toBeGreaterThanOrEqual(12);
    expect(mini.left + mini.width).toBeLessThanOrEqual(900);
  });
});
