/**
 * Global default playback settings (Stream Quality, Playback Speed, Pinned Poster PIP, Auto Refill, Patrol Mode)
 */

// 画质 / 倍速档位统一从 qualityPresets 引用并转发（历史导入路径兼容）
export { QUALITY_OPTIONS, SPEED_PRESETS, PLAYBACK_SPEED_OPTIONS } from './qualityPresets';

const STORAGE_KEY = 'faraday_playback_defaults';

export const PATROL_INTERVALS = [30, 45, 60, 90];

// 陀螺仪灵敏度：全景/环视「扫完整幅」所需的手机转动角度，越小越灵敏；0 = 关闭
export const GYRO_SWEEP_OPTIONS = [
  { id: 'off', label: '关闭', deg: 0 },
  { id: 'low', label: '低', deg: 180 },
  { id: 'medium', label: '中', deg: 120 },
  { id: 'high', label: '高', deg: 90 },
  { id: 'ultra', label: '极灵敏', deg: 30 }
];

export const DEFAULT_GYRO_SWEEP_DEG = 90;

// 0（关闭）是合法值，不能走 `value || 90` 回退：只有缺失/脏值才回落 90
export function normalizeGyroSweepDeg(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_GYRO_SWEEP_DEG;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_GYRO_SWEEP_DEG;
  return Math.max(0, Math.min(360, n));
}

// 手机默认打开方式：点开视频时浮窗默认进入的形态（仅手机端生效）
export const MOBILE_OPEN_MODE_OPTIONS = [
  { id: 'crop', label: '三屏取中铺满' },
  { id: 'float', label: '普通浮窗' }
];

export function getPlaybackDefaults() {
  if (typeof window === 'undefined') {
    return {
      quality: 'direct',
      speed: 1.0,
      showPinnedPoster: true,
      autoRefill: false,
      autoDirectFallback: true,
      patrolMode: false,
      patrolIntervalSeconds: 45,
      gyroSweepDeg: DEFAULT_GYRO_SWEEP_DEG,
      mobileOpenMode: 'crop'
    };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        quality: parsed.quality || 'direct',
        speed: typeof parsed.speed === 'number' ? parsed.speed : 1.0,
        showPinnedPoster: parsed.showPinnedPoster !== undefined ? !!parsed.showPinnedPoster : true,
        autoRefill: !!parsed.autoRefill,
        autoDirectFallback: parsed.autoDirectFallback !== undefined ? !!parsed.autoDirectFallback : true,
        patrolMode: !!parsed.patrolMode,
        patrolIntervalSeconds: Number(parsed.patrolIntervalSeconds) || 45,
        gyroSweepDeg: normalizeGyroSweepDeg(parsed.gyroSweepDeg),
        mobileOpenMode: parsed.mobileOpenMode === 'float' ? 'float' : 'crop'
      };
    }
  } catch {}
  return {
    quality: 'direct',
    speed: 1.0,
    showPinnedPoster: true,
    autoRefill: false,
    autoDirectFallback: true,
    patrolMode: false,
    patrolIntervalSeconds: 45,
    gyroSweepDeg: DEFAULT_GYRO_SWEEP_DEG,
    mobileOpenMode: 'crop'
  };
}

export function setPlaybackDefaults(partial) {
  if (typeof window === 'undefined') return;
  const current = getPlaybackDefaults();
  const next = { ...current, ...partial };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  if (typeof window.CustomEvent === 'function') {
    window.dispatchEvent(new window.CustomEvent('faraday:playback_defaults_changed', { detail: next }));
  }
  return next;
}
