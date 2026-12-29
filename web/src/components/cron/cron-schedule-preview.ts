export type ScheduleBuilderMode = "interval" | "daily" | "weekly" | "once" | "custom";
export type IntervalUnit = "m" | "h" | "d";
export type CronCatchUpChoice = "default" | "true" | "false";

export type ParsedSchedule =
  | { mode: "interval"; value: number; unit: IntervalUnit }
  | { mode: "daily"; time: string }
  | { mode: "weekly"; weekdays: number[]; time: string }
  | { mode: "once"; date: string; time: string; raw: string }
  | { mode: "custom"; expr: string };

export type SchedulePreviewResult =
  | {
    valid: true;
    summary: string;
    timezone: string;
    timezoneLabel: string;
    nextRuns: Date[];
    nextRunCountdown: string;
  }
  | {
    valid: false;
    error: string;
    timezone: string;
    timezoneLabel: string;
  };

export const WEEKDAY_OPTIONS: ReadonlyArray<{ value: number; label: string; short: string }> = [
  { value: 1, label: "周一", short: "一" },
  { value: 2, label: "周二", short: "二" },
  { value: 3, label: "周三", short: "三" },
  { value: 4, label: "周四", short: "四" },
  { value: 5, label: "周五", short: "五" },
  { value: 6, label: "周六", short: "六" },
  { value: 0, label: "周日", short: "日" },
];

export const INTERVAL_QUICK_OPTIONS: ReadonlyArray<{ label: string; value: number; unit: IntervalUnit; expr: string }> = [
  { label: "15 分钟", value: 15, unit: "m", expr: "every 15m" },
  { label: "30 分钟", value: 30, unit: "m", expr: "every 30m" },
  { label: "1 小时", value: 1, unit: "h", expr: "every 1h" },
  { label: "6 小时", value: 6, unit: "h", expr: "every 6h" },
];

export const COMMON_TIMEZONES: readonly string[] = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Tokyo",
  "Asia/Singapore",
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
];

const WEEKDAY_CHAR: Record<number, string> = {
  0: "日",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

const WEEKDAY_ALIASES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

const MONTH_ALIASES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const CRON_KEYWORDS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const ONCE_PREFIX_RE = /^once\s+at\s+/i;
const INTERVAL_RE = /^(?:every\s+)?(\d*)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i;
const ISO_PARTS_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):?(\d{2}))?)?$/;

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const UNIT_LABEL: Record<string, { singular: string; plural: string }> = {
  m: { singular: "每分钟", plural: "分钟" },
  h: { singular: "每小时", plural: "小时" },
  d: { singular: "每天", plural: "天" },
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function resolveActiveTimezone(jobTimezone?: string | null): string {
  const pinned = typeof jobTimezone === "string" ? jobTimezone.trim() : "";
  if (pinned && isValidTimeZone(pinned)) return pinned;
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (local && isValidTimeZone(local)) return local;
  } catch {
    // Fall through to UTC when host runtime omits time zone metadata.
  }
  return "UTC";
}

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let cached = formatterCache.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, cached);
  }
  return cached;
}

const SHORT_DOW_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dow: number;
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = getPartsFormatter(timeZone).formatToParts(date);
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let dow = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) === 24 ? 0 : Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
    else if (part.type === "weekday") dow = SHORT_DOW_MAP[part.value] ?? 0;
  }
  return { year, month, day, hour, minute, second, dow };
}

function getZoneOffsetMinutes(date: Date, timeZone: string): number {
  const p = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const baseUtc = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
  );
  return Math.round((asUtc - baseUtc) / 60_000);
}

export function formatOffsetIso(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function formatTimezoneLabel(timeZone: string, refDate: Date = new Date()): string {
  const tz = resolveActiveTimezone(timeZone);
  const offsetMinutes = getZoneOffsetMinutes(refDate, tz);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  const gmt = mins === 0 ? `GMT${sign}${hours}` : `GMT${sign}${hours}:${pad2(mins)}`;
  return `${tz} (${gmt})`;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

function zonedWallClockToDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = wallUtc - getZoneOffsetMinutes(new Date(wallUtc), timeZone) * 60_000;
  const refinedOffset = getZoneOffsetMinutes(new Date(guess), timeZone);
  guess = wallUtc - refinedOffset * 60_000;
  return new Date(guess);
}

function parseIsoOneShot(raw: string, timeZone: string, allowOncePrefix = false): Date | null | "invalid" {
  const trimmed = raw.trim();
  const stripped = allowOncePrefix ? trimmed.replace(ONCE_PREFIX_RE, "").trim() : trimmed;
  const match = stripped.match(ISO_PARTS_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return "invalid";
  }
  const offsetToken = match[7];
  if (offsetToken) {
    if (offsetToken === "Z") {
      return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    }
    const sign = match[8] === "-" ? -1 : 1;
    const oh = Number(match[9]);
    const om = Number(match[10]);
    if (oh > 23 || om > 59) return "invalid";
    const offsetMs = sign * (oh * 60 + om) * 60_000;
    return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs);
  }
  return zonedWallClockToDate(year, month, day, hour, minute, second, timeZone);
}

function parseAtom(token: string, min: number, max: number, aliases?: Record<string, number>): number | null {
  const upper = token.toUpperCase();
  if (aliases && upper in aliases) return aliases[upper]!;
  if (!/^\d+$/.test(token)) return null;
  const num = Number(token);
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

function parseCronField(
  field: string,
  min: number,
  max: number,
  aliases?: Record<string, number>,
  normalize?: (value: number) => number,
): Set<number> | null {
  if (!field) return null;
  const result = new Set<number>();
  const segments = field.split(",");
  for (const segment of segments) {
    if (!segment) return null;
    const slashParts = segment.split("/");
    if (slashParts.length > 2) return null;
    const rangeExpr = slashParts[0]!;
    let step = 1;
    if (slashParts.length === 2) {
      if (!/^\d+$/.test(slashParts[1]!)) return null;
      step = Number(slashParts[1]);
      if (!Number.isInteger(step) || step <= 0 || step > max - min + 1) return null;
    }
    let start: number;
    let end: number;
    if (rangeExpr === "*") {
      start = min;
      end = max;
    } else if (rangeExpr.includes("-")) {
      const bounds = rangeExpr.split("-");
      if (bounds.length !== 2) return null;
      const a = parseAtom(bounds[0]!, min, max, aliases);
      const b = parseAtom(bounds[1]!, min, max, aliases);
      if (a === null || b === null || a > b) return null;
      start = a;
      end = b;
    } else {
      const single = parseAtom(rangeExpr, min, max, aliases);
      if (single === null) return null;
      start = single;
      end = slashParts.length === 2 ? max : single;
    }
    for (let v = start; v <= end; v += step) {
      result.add(normalize ? normalize(v) : v);
    }
  }
  return result.size > 0 ? result : null;
}

interface CompiledCron {
  minutes: Set<number>;
  hours: Set<number>;
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
  normalizedParts: [string, string, string, string, string];
}

function compileCron(expr: string, allowKeywords = false): CompiledCron | null {
  const trimmed = expr.trim();
  const expanded = allowKeywords ? (CRON_KEYWORDS[trimmed.toLowerCase()] ?? trimmed) : trimmed;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) return null;
  const [minP, hourP, domP, monP, dowP] = parts as [string, string, string, string, string];
  const minutes = parseCronField(minP, 0, 59);
  const hours = parseCronField(hourP, 0, 23);
  const doms = parseCronField(domP, 1, 31);
  const months = parseCronField(monP, 1, 12, MONTH_ALIASES);
  const dows = parseCronField(dowP, 0, 7, WEEKDAY_ALIASES, (v) => (v === 7 ? 0 : v));
  if (!minutes || !hours || !doms || !months || !dows) return null;
  return {
    minutes,
    hours,
    doms,
    months,
    dows,
    domWildcard: domP === "*",
    dowWildcard: dowP === "*",
    normalizedParts: [minP, hourP, domP, monP, dowP],
  };
}

function matchesDay(spec: CompiledCron, day: number, dow: number): boolean {
  if (!spec.domWildcard && !spec.dowWildcard) {
    return spec.doms.has(day) || spec.dows.has(dow);
  }
  return spec.doms.has(day) && spec.dows.has(dow);
}

function findNextCronRuns(spec: CompiledCron, now: Date, timeZone: string, count: number): Date[] {
  const results: Date[] = [];
  const seenWallClocks = new Set<string>();
  let ts = Math.floor(now.getTime() / 60_000) * 60_000 + 60_000;
  const maxTs = ts + 13 * 366 * 86_400_000;
  let steps = 0;

  while (results.length < count && ts <= maxTs && steps < 120_000) {
    steps += 1;
    const p = getZonedParts(new Date(ts), timeZone);
    if (!spec.months.has(p.month)) {
      if (p.day < 28) {
        ts += 86_400_000;
      } else if (p.hour < 22) {
        ts += 3_600_000;
      } else {
        ts += Math.max(60_000, (30 - (p.minute % 30)) * 60_000);
      }
      continue;
    }
    if (!matchesDay(spec, p.day, p.dow)) {
      if (p.hour < 22) {
        ts += 3_600_000;
      } else {
        ts += Math.max(60_000, (30 - (p.minute % 30)) * 60_000);
      }
      continue;
    }
    if (!spec.hours.has(p.hour)) {
      ts += Math.max(60_000, (30 - (p.minute % 30)) * 60_000);
      continue;
    }
    if (!spec.minutes.has(p.minute)) {
      ts += 60_000;
      continue;
    }
    // Match Core's naive wall-clock croniter semantics: skip the repeated autumn DST minute.
    const wallKey = `${p.year}-${p.month}-${p.day}-${p.hour}-${p.minute}`;
    if (!seenWallClocks.has(wallKey)) {
      seenWallClocks.add(wallKey);
      results.push(new Date(ts));
    }
    ts += 60_000;
  }
  return results;
}

export function formatWeekdayList(dowSet: Iterable<number>): string {
  const ordered = [1, 2, 3, 4, 5, 6, 0].filter((d) => {
    for (const item of dowSet) {
      if ((item === 7 ? 0 : item) === d) return true;
    }
    return false;
  });
  if (ordered.length === 7) return "每天";
  if (ordered.length === 5 && ordered.every((d, i) => d === i + 1)) return "工作日";
  if (ordered.length === 2 && ordered[0] === 6 && ordered[1] === 0) return "周末";
  return `每周${ordered.map((d) => WEEKDAY_CHAR[d]).join("、")}`;
}

export function summarizeCronExpression(expr: string, timeZone?: string | null): string {
  const trimmed = expr.trim();
  const tz = resolveActiveTimezone(timeZone);
  const lower = trimmed.toLowerCase();
  if (lower === "@daily" || lower === "@midnight") return "每天 00:00";
  if (lower === "@hourly") return "每小时";
  if (lower === "@weekly") return "每周日 00:00";
  if (lower === "@monthly") return "每月 1 日 00:00";
  if (lower === "@yearly" || lower === "@annually") return "每年 1 月 1 日 00:00";

  const interval = trimmed.match(INTERVAL_RE);
  if (interval) {
    const amount = interval[1] ? Number(interval[1]) : 1;
    const unit = UNIT_LABEL[interval[2]!.charAt(0).toLowerCase()];
    if (Number.isInteger(amount) && amount > 0 && unit) {
      return amount === 1 ? unit.singular : `每 ${amount} ${unit.plural}`;
    }
  }

  const onceDate = parseIsoOneShot(trimmed, tz, true);
  if (onceDate instanceof Date) {
    const p = getZonedParts(onceDate, tz);
    return `单次 · ${pad2(p.month)}/${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
  }

  const compiled = compileCron(trimmed, true);
  if (!compiled) return trimmed;
  const [minP, hourP, domP, monP, dowP] = compiled.normalizedParts;
  if (monP !== "*") return trimmed;
  if (minP === "*" && hourP === "*" && domP === "*" && dowP === "*") return "每分钟";
  const minStep = minP.match(/^\*\/(\d+)$/);
  if (minStep && hourP === "*" && domP === "*" && dowP === "*") {
    return Number(minStep[1]) === 1 ? "每分钟" : `每 ${Number(minStep[1])} 分钟`;
  }
  const hourStep = hourP.match(/^\*\/(\d+)$/);
  if (/^\d+$/.test(minP) && Number(minP) === 0 && hourStep && domP === "*" && dowP === "*") {
    return Number(hourStep[1]) === 1 ? "每小时" : `每 ${Number(hourStep[1])} 小时`;
  }
  if (/^\d+$/.test(minP) && hourP === "*" && domP === "*" && dowP === "*") {
    return `每小时 :${pad2(Number(minP))}`;
  }
  if (!/^\d+$/.test(minP) || !/^\d+$/.test(hourP)) return trimmed;
  const hhmm = `${pad2(Number(hourP))}:${pad2(Number(minP))}`;
  if (domP === "*" && dowP === "*") return `每天 ${hhmm}`;
  if (domP === "*" && dowP !== "*") {
    if (dowP === "1-5") return `工作日 ${hhmm}`;
    if (dowP === "0,6" || dowP === "6,0" || dowP === "6,7" || dowP === "7,6") return `周末 ${hhmm}`;
    if (/^[0-7](?:,[0-7])*$/.test(dowP)) {
      return `${formatWeekdayList(compiled.dows)} ${hhmm}`;
    }
    const dayPrefix = formatWeekdayList(compiled.dows);
    if (dayPrefix === "工作日" || dayPrefix === "周末" || dayPrefix.startsWith("每周")) {
      return `${dayPrefix} ${hhmm}`;
    }
  }
  if (dowP === "*" && /^\d+$/.test(domP)) {
    return `每月 ${Number(domP)} 日 ${hhmm}`;
  }
  return trimmed;
}

export function formatCountdown(target: Date, now: Date = new Date()): string {
  const diffMs = target.getTime() - now.getTime();
  if (diffMs < 0) return "时间已过";
  if (diffMs < 60_000) return "马上";
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `${mins} 分钟后`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} 小时后`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} 天后`;
  const weeks = Math.round(days / 7);
  return `${weeks} 周后`;
}

export function formatPreviewRunTime(date: Date, timeZone: string): string {
  const tz = resolveActiveTimezone(timeZone);
  const p = getZonedParts(date, tz);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)} 周${WEEKDAY_CHAR[p.dow]}`;
}

export function computeNextRuns(
  expr: string,
  options: { now?: Date; timeZone?: string | null; count?: number } = {},
): SchedulePreviewResult {
  const now = options.now ?? new Date();
  const count = Math.max(1, options.count ?? 3);
  const timezone = resolveActiveTimezone(options.timeZone);
  const timezoneLabel = formatTimezoneLabel(timezone, now);
  const trimmed = expr.trim();

  if (!trimmed || trimmed === "未设置") {
    return { valid: false, error: "请选择频率或填写运行计划。", timezone, timezoneLabel };
  }

  const interval = trimmed.match(INTERVAL_RE);
  if (interval) {
    const amount = interval[1] ? Number(interval[1]) : 1;
    const unitMs = UNIT_MS[interval[2]!.charAt(0).toLowerCase()];
    if (!Number.isInteger(amount) || amount <= 0 || !unitMs) {
      return { valid: false, error: "间隔时间必须是大于 0 的整数。", timezone, timezoneLabel };
    }
    const stepMs = amount * unitMs;
    const nextRuns = Array.from({ length: count }, (_, idx) => new Date(now.getTime() + stepMs * (idx + 1)));
    return {
      valid: true,
      summary: summarizeCronExpression(trimmed, timezone),
      timezone,
      timezoneLabel,
      nextRuns,
      nextRunCountdown: formatCountdown(nextRuns[0]!, now),
    };
  }

  const onceResult = parseIsoOneShot(trimmed, timezone, false);
  if (onceResult === "invalid") {
    return { valid: false, error: "单次执行时间无效，请检查日期、时间和时区偏移。", timezone, timezoneLabel };
  }
  if (onceResult instanceof Date) {
    const isPast = onceResult.getTime() <= now.getTime();
    return {
      valid: true,
      summary: summarizeCronExpression(trimmed, timezone),
      timezone,
      timezoneLabel,
      nextRuns: isPast ? [] : [onceResult],
      nextRunCountdown: isPast ? "时间已过" : formatCountdown(onceResult, now),
    };
  }

  const compiled = compileCron(trimmed, false);
  if (!compiled) {
    return {
      valid: false,
      error: "无效的表达式：请使用 5 段 Cron（分 时 日 月 周）、整数 every 间隔（m/h/d）或 ISO 时间。",
      timezone,
      timezoneLabel,
    };
  }

  const nextRuns = findNextCronRuns(compiled, now, timezone, count);
  if (nextRuns.length === 0) {
    return {
      valid: false,
      error: "未来 13 年内没有符合该规则的执行时间。",
      timezone,
      timezoneLabel,
    };
  }

  return {
    valid: true,
    summary: summarizeCronExpression(trimmed, timezone),
    timezone,
    timezoneLabel,
    nextRuns,
    nextRunCountdown: formatCountdown(nextRuns[0]!, now),
  };
}

export function buildIntervalExpr(value: number, unit: IntervalUnit): string {
  const safeValue = Math.max(1, Math.floor(Number.isFinite(value) ? value : 1));
  return `every ${safeValue}${unit}`;
}

export function buildDailyExpr(time: string): string {
  const match = time.match(/^(\d{2}):(\d{2})$/);
  const hour = match ? Math.min(23, Math.max(0, Number(match[1]))) : 9;
  const minute = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
  return `${minute} ${hour} * * *`;
}

export function buildWeeklyExpr(weekdays: readonly number[], time: string): string {
  const match = time.match(/^(\d{2}):(\d{2})$/);
  const hour = match ? Math.min(23, Math.max(0, Number(match[1]))) : 9;
  const minute = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
  const unique = [...new Set(weekdays.map((d) => (d === 7 ? 0 : d)).filter((d) => d >= 0 && d <= 6))];
  const sorted = unique.length > 0 ? unique.sort((a, b) => a - b) : [1];
  let dow: string;
  if (sorted.length === 5 && sorted.every((d, i) => d === i + 1)) {
    dow = "1-5";
  } else if (sorted.length === 2 && sorted[0] === 0 && sorted[1] === 6) {
    dow = "0,6";
  } else {
    dow = sorted.join(",");
  }
  return `${minute} ${hour} * * ${dow}`;
}

export function buildOnceExpr(date: string, time: string, timeZone?: string | null): string {
  const dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = time.match(/^(\d{2}):(\d{2})$/);
  if (!dateMatch || !timeMatch) return "";
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59) return "";
  const tz = resolveActiveTimezone(timeZone);
  const instant = zonedWallClockToDate(year, month, day, hour, minute, 0, tz);
  const offset = formatOffsetIso(getZoneOffsetMinutes(instant, tz));
  return `${date}T${time}:00${offset}`;
}

export function defaultOnceDateTime(timeZone?: string | null, now: Date = new Date()): { date: string; time: string } {
  const tz = resolveActiveTimezone(timeZone);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const p = getZonedParts(tomorrow, tz);
  return { date: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`, time: "09:00" };
}

export function parseScheduleForBuilder(expr: string, timeZone?: string | null): ParsedSchedule {
  const trimmed = expr.trim();
  if (!trimmed || trimmed === "未设置") return { mode: "custom", expr: "" };

  const intervalMatch = trimmed.match(INTERVAL_RE);
  if (intervalMatch) {
    const value = intervalMatch[1] ? Number(intervalMatch[1]) : 1;
    const unit = intervalMatch[2]!.charAt(0).toLowerCase() as IntervalUnit;
    if (Number.isInteger(value) && value > 0) {
      return { mode: "interval", value, unit };
    }
  }

  const tz = resolveActiveTimezone(timeZone);
  const onceDate = parseIsoOneShot(trimmed, tz, false);
  if (onceDate instanceof Date) {
    const p = getZonedParts(onceDate, tz);
    return {
      mode: "once",
      date: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`,
      time: `${pad2(p.hour)}:${pad2(p.minute)}`,
      raw: trimmed,
    };
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length === 5) {
    const [minP, hourP, domP, monP, dowP] = parts as [string, string, string, string, string];
    if (/^\d+$/.test(minP) && /^\d+$/.test(hourP) && domP === "*" && monP === "*") {
      const minute = Number(minP);
      const hour = Number(hourP);
      if (minute >= 0 && minute <= 59 && hour >= 0 && hour <= 23) {
        const time = `${pad2(hour)}:${pad2(minute)}`;
        if (dowP === "*") {
          return { mode: "daily", time };
        }
        const dows = parseCronField(dowP, 0, 7, WEEKDAY_ALIASES, (v) => (v === 7 ? 0 : v));
        if (dows && dows.size > 0 && dows.size < 7 && !dowP.includes("/")) {
          const weekdays = [1, 2, 3, 4, 5, 6, 0].filter((d) => dows.has(d));
          return { mode: "weekly", weekdays, time };
        }
      }
    }
  }

  return { mode: "custom", expr: trimmed };
}

export function catchUpToForm(value: boolean | null | undefined): CronCatchUpChoice {
  if (value === true) return "true";
  if (value === false) return "false";
  return "default";
}

export function formToCatchUp(choice: CronCatchUpChoice): boolean | null {
  if (choice === "true") return true;
  if (choice === "false") return false;
  return null;
}
