// 带时区的时间戳按实际时点比较；valid_to 不包含终止时刻（半开区间）。
export function instant(value) {
  if (value === null || value === undefined) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new Error(`无法解析的时间戳: ${String(value)}`);
  }
  return ms;
}

// at 时刻授权是否有效：valid_from <= at < valid_to（valid_to 不含终止时刻）。
export function withinWindow(at, validFrom, validTo) {
  const t = instant(at);
  return instant(validFrom) <= t && t < instant(validTo);
}
