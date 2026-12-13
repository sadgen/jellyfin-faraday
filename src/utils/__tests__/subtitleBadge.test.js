import { describe, it, expect } from 'vitest';
import { getSubtitleBadge, matchesBadgeFilter, getBadgeBits, nextBadgeMode } from '../subtitleBadge';

const mk = (name, extra = {}) => ({
  Name: name,
  Path: `/media/lib/${name}.mp4`,
  ...extra,
});

describe('getSubtitleBadge 组合规则', () => {
  it('LTX → L / LC（有无字幕流决定）', () => {
    expect(getSubtitleBadge(mk('PPPE-447-LTX')).label).toBe('L');
    expect(getSubtitleBadge(mk('SSNI-865-LTX', { HasSubtitles: true })).label).toBe('LC');
    expect(
      getSubtitleBadge(mk('MIDV-530-LTX', { MediaStreams: [{ Type: 'Subtitle', IsExternal: true }] })).label
    ).toBe('LC');
  });

  it('新命名 (LTX)：独立括号后缀，C/UC 仍要正确叠加', () => {
    expect(getSubtitleBadge(mk('ABC-123 (LTX)')).label).toBe('L');
    expect(getSubtitleBadge(mk('ABC-123-C (LTX)')).label).toBe('LC');
    // UC + LTX 语义矛盾，库里不存在；真出现也按 L 优先，不单列
    expect(getSubtitleBadge(mk('ABC-123 (LTX)', { HasSubtitles: true })).label).toBe('LC');
    expect(getSubtitleBadge(mk('ABC-123-C (LTX)', { HasSubtitles: true })).label).toBe('LC');
  });

  it('U / UC：无码前缀', () => {
    expect(getSubtitleBadge(mk('ABC-123-U')).label).toBe('U');
    expect(getSubtitleBadge(mk('ABC-123-UC')).label).toBe('UC'); // UC 同时给出 U 前缀与硬字幕 C
  });

  it('硬字幕：-C / -ch / glued ch', () => {
    expect(getSubtitleBadge(mk('ABC-123-C')).label).toBe('C');
    expect(getSubtitleBadge(mk('ABC-123-ch')).label).toBe('C');
    expect(getSubtitleBadge(mk('MIKR-089ch')).label).toBe('C');
  });

  it('软字幕：字幕流存在即 C（本库有字幕流=中字）', () => {
    expect(getSubtitleBadge(mk('ABC-123', { HasSubtitles: true })).label).toBe('C');
    expect(
      getSubtitleBadge(mk('ABC-123', { MediaStreams: [{ Type: 'Video' }, { Type: 'Subtitle' }] })).label
    ).toBe('C');
  });

  it('生肉 → Raw', () => {
    expect(getSubtitleBadge(mk('ABC-123')).label).toBe('Raw');
    expect(getSubtitleBadge(mk('FC2-PPV-1234567')).label).toBe('Raw');
  });

  it('非番号条目 → null（普通影视库不误报）', () => {
    expect(getSubtitleBadge(mk('三大队 2023', { HasSubtitles: true }))).toBeNull();
    expect(getSubtitleBadge(mk('Inception 2010', { HasSubtitles: true }))).toBeNull();
    expect(getSubtitleBadge(mk('桃花映江山 S01E02', { HasSubtitles: true }))).toBeNull();
    expect(getSubtitleBadge(null)).toBeNull();
    expect(getSubtitleBadge({})).toBeNull();
  });

  it('判定以 Path 文件名为准（刮削 Name 不带后缀也不影响）', () => {
    expect(
      getSubtitleBadge({ Name: 'ABC-123 漂亮的标题文字', Path: '/x/y/ABC-123-C.mp4' }).label
    ).toBe('C');
    // 无 Path 时退回 Name
    expect(getSubtitleBadge({ Name: 'ABC-123-UC' }).label).toBe('UC');
  });

  it('MediaStreams 为空数组 / HasSubtitles 缺省不算有字幕', () => {
    expect(getSubtitleBadge(mk('ABC-123', { MediaStreams: [] }))).toEqual({ label: 'Raw' });
    expect(getSubtitleBadge(mk('ABC-123-LTX', { MediaStreams: [], HasSubtitles: false })).label).toBe('L');
  });
});

describe('av1 尾缀 -a（2026-11-18 批量转码产物标记）', () => {
  const av1 = { MediaStreams: [{ Type: 'Video', Codec: 'av1' }, { Type: 'Audio', Codec: 'aac' }] };
  const hevc = { MediaStreams: [{ Type: 'Video', Codec: 'hevc' }] };

  it('av1 视频流 → 基础标签追加 -a', () => {
    expect(getSubtitleBadge(mk('ABC-123 (LTX)', { ...av1 })).label).toBe('L-a');
    expect(getSubtitleBadge(mk('ABC-123-C (LTX)', { ...av1 })).label).toBe('LC-a');
    expect(getSubtitleBadge(mk('ABC-123', { ...av1 })).label).toBe('Raw-a');
    expect(getSubtitleBadge(mk('ABC-123-C', { ...av1 })).label).toBe('C-a');
  });

  it('非 av1 编码不加尾缀', () => {
    expect(getSubtitleBadge(mk('ABC-123 (LTX)', { ...hevc })).label).toBe('L');
    expect(getSubtitleBadge(mk('ABC-123', { ...hevc })).label).toBe('Raw');
  });

  it('MediaStreams 缺失 → 静默降级为不加（老数据兜底）', () => {
    expect(getSubtitleBadge(mk('ABC-123 (LTX)')).label).toBe('L');
  });

  it('流信息只存在于 MediaSources[].MediaStreams 时同样识别（文件夹视图）', () => {
    const viaSources = { MediaSources: [{ MediaStreams: [{ Type: 'Video', Codec: 'av1' }] }] };
    expect(getSubtitleBadge(mk('ABC-123 (LTX)', viaSources)).label).toBe('L-a');
    expect(
      getSubtitleBadge(
        mk('ABC-123', {
          MediaSources: [
            {
              MediaStreams: [
                { Type: 'Video', Codec: 'av1' },
                { Type: 'Subtitle', Codec: 'subrip' }
              ]
            }
          ]
        })
      ).label
    ).toBe('C-a');
  });

  it('顶层 MediaStreams 为空数组时回退 MediaSources', () => {
    expect(
      getSubtitleBadge(
        mk('ABC-123-C', {
          MediaStreams: [],
          MediaSources: [{ MediaStreams: [{ Type: 'Video', Codec: 'av1' }] }]
        })
      ).label
    ).toBe('C-a');
  });
});

describe('标签筛选 matchesBadgeFilter（三态：有 / 非 / 不限，多选取交集）', () => {
  const av1 = { MediaStreams: [{ Type: 'Video', Codec: 'av1' }, { Type: 'Subtitle' }] };
  const items = {
    L: mk('ABC-123 (LTX)'),
    LC: mk('ABC-123 (LTX)', { HasSubtitles: true }),
    U: mk('ABC-123-U'),
    UC: mk('ABC-123-UC'),
    C: mk('ABC-123-C'),
    Raw: mk('ABC-123'),
    LCa: mk('ABC-123 (LTX)', { ...av1 }),
    Rawa: mk('ABC-123', { MediaStreams: [{ Type: 'Video', Codec: 'av1' }] })
  };
  const hit = (keys, sel) => matchesBadgeFilter(items[keys], sel);

  it('空选=不过滤', () => {
    for (const k of Object.keys(items)) expect(hit(k, {})).toBe(true);
    expect(matchesBadgeFilter(items.L)).toBe(true); // 不传同样是不筛选
  });

  it('「有」单选 L / U / C / Raw / AV1', () => {
    expect(hit('L', { L: 'yes' })).toBe(true);
    expect(hit('LC', { L: 'yes' })).toBe(true);
    expect(hit('UC', { L: 'yes' })).toBe(false);
    expect(hit('U', { U: 'yes' })).toBe(true);
    expect(hit('C', { C: 'yes' })).toBe(true);
    expect(hit('LCa', { C: 'yes' })).toBe(true);
    expect(hit('L', { C: 'yes' })).toBe(false);
    expect(hit('Raw', { Raw: 'yes' })).toBe(true);
    expect(hit('C', { Raw: 'yes' })).toBe(false);
    expect(hit('LCa', { AV1: 'yes' })).toBe(true);
    expect(hit('L', { AV1: 'yes' })).toBe(false);
    expect(hit('Rawa', { AV1: 'yes' })).toBe(true);
  });

  it('多个「有」取交集：L+C 只剩 LC / LCa；Raw+C 为空', () => {
    expect(hit('LC', { L: 'yes', C: 'yes' })).toBe(true);
    expect(hit('LCa', { L: 'yes', C: 'yes' })).toBe(true);
    expect(hit('L', { L: 'yes', C: 'yes' })).toBe(false);
    expect(hit('C', { L: 'yes', C: 'yes' })).toBe(false);
    expect(hit('LC', { Raw: 'yes', C: 'yes' })).toBe(false);
    expect(hit('LCa', { L: 'yes', C: 'yes', AV1: 'yes' })).toBe(true);
    expect(hit('LC', { L: 'yes', C: 'yes', AV1: 'yes' })).toBe(false);
  });

  it('「非」单选：非 L / 非 C / 非 AV1', () => {
    expect(hit('L', { L: 'no' })).toBe(false);
    expect(hit('LC', { L: 'no' })).toBe(false);
    expect(hit('LCa', { L: 'no' })).toBe(false);
    for (const k of ['U', 'UC', 'C', 'Raw', 'Rawa']) expect(hit(k, { L: 'no' })).toBe(true);

    expect(hit('LC', { C: 'no' })).toBe(false);
    expect(hit('UC', { C: 'no' })).toBe(false);
    expect(hit('LCa', { C: 'no' })).toBe(false);
    for (const k of ['L', 'U', 'Raw']) expect(hit(k, { C: 'no' })).toBe(true);

    for (const k of ['L', 'LC', 'U', 'UC', 'C', 'Raw']) expect(hit(k, { AV1: 'no' })).toBe(true);
    expect(hit('LCa', { AV1: 'no' })).toBe(false);
    expect(hit('Rawa', { AV1: 'no' })).toBe(false);
  });

  it('「有」「非」混用：非 L + 有 C = C / UC；非 L + 非 U + 非 C 与「有 Raw」等价', () => {
    expect(hit('C', { L: 'no', C: 'yes' })).toBe(true);
    expect(hit('UC', { L: 'no', C: 'yes' })).toBe(true);
    expect(hit('LC', { L: 'no', C: 'yes' })).toBe(false);
    expect(hit('L', { L: 'no', C: 'yes' })).toBe(false);
    expect(hit('LCa', { L: 'no', C: 'yes', AV1: 'no' })).toBe(false);

    for (const k of Object.keys(items)) {
      expect(hit(k, { L: 'no', U: 'no', C: 'no' })).toBe(hit(k, { Raw: 'yes' }));
    }
    // 非 Raw = 有 L / U / C 之一
    expect(hit('Raw', { Raw: 'no' })).toBe(false);
    expect(hit('Rawa', { Raw: 'no' })).toBe(false);
    for (const k of ['L', 'LC', 'U', 'UC', 'C', 'LCa']) expect(hit(k, { Raw: 'no' })).toBe(true);
  });

  it('非番号条目：「有」下一律不出现，「非」下照常留下（它不带任何标签）', () => {
    const plain = mk('Inception 2010', { HasSubtitles: true });
    expect(matchesBadgeFilter(plain, { C: 'yes' })).toBe(false);
    expect(matchesBadgeFilter(plain, { Raw: 'yes' })).toBe(false);
    expect(matchesBadgeFilter(mk('Inception 2010'), { Raw: 'yes' })).toBe(false);
    expect(matchesBadgeFilter(plain, { L: 'no' })).toBe(true);
    expect(matchesBadgeFilter(mk('Inception 2010'), { AV1: 'no' })).toBe(true);
  });

  it('getBadgeBits 与角标一致', () => {
    expect(getBadgeBits(items.LCa)).toEqual({ L: true, U: false, C: true, Raw: false, AV1: true });
    expect(getBadgeBits(items.UC)).toEqual({ L: false, U: true, C: true, Raw: false, AV1: false });
    expect(getBadgeBits(mk('Inception 2010'))).toBeNull();
  });
});

describe('标签按钮轮换 nextBadgeMode：不限 → 有 → 非 → 不限', () => {
  it('三态循环', () => {
    expect(nextBadgeMode(undefined)).toBe('yes');
    expect(nextBadgeMode('yes')).toBe('no');
    expect(nextBadgeMode('no')).toBeUndefined();
  });
});
