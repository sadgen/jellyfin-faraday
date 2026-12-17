import { describe, it, expect, afterEach } from 'vitest';
import { getFloatHost, getFloatClient } from '../floatHost';

describe('floatHost bridge detection', () => {
  afterEach(() => {
    delete window.faradayFloatHost;
    delete window.faradayFloatClient;
  });

  it('普通浏览器没有宿主桥时返回 null（沿用页面内 DOM 浮窗）', () => {
    expect(getFloatHost()).toBeNull();
    expect(getFloatClient()).toBeNull();
  });

  it('宿主桥缺少必要方法时不视为可用', () => {
    window.faradayFloatHost = { publish: () => {} };
    window.faradayFloatClient = { onState: () => {} };
    expect(getFloatHost()).toBeNull();
    expect(getFloatClient()).toBeNull();
  });

  it('完整的宿主桥对象被识别', () => {
    const host = { publish: () => {}, onEvent: () => () => {} };
    const client = { onState: () => () => {}, emit: () => {} };
    window.faradayFloatHost = host;
    window.faradayFloatClient = client;
    expect(getFloatHost()).toBe(host);
    expect(getFloatClient()).toBe(client);
  });
});
