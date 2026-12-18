/**
 * 下载速度 / 剩余时间估算：滑动时间窗口 + 平滑。
 * 每次轮询调用 update({ received, total })，返回 { received, total, ratio, speed, eta }。
 */
export function createMeter({ windowMs = 2800 } = {}) {
  let samples = [];

  return {
    reset() {
      samples = [];
    },
    update({ received, total = 0 }) {
      const now = performance.now();
      const value = Math.max(0, Number(received) || 0);
      samples.push({ now, received: value });
      while (samples.length > 2 && now - samples[0].now > windowMs) samples.shift();

      const head = samples[0];
      const span = (now - head.now) / 1000;
      let speed = span > 0.18 ? (value - head.received) / span : 0;
      if (!Number.isFinite(speed) || speed < 0) speed = 0;

      const totalBytes = Number(total) > 0 ? Number(total) : 0;
      const ratio = totalBytes > 0 ? Math.max(0, Math.min(value / totalBytes, 1)) : 0;
      const eta = totalBytes > 0 && speed > 0 ? Math.max(totalBytes - value, 0) / speed : 0;
      return { received: value, total: totalBytes, ratio, speed, eta };
    }
  };
}
