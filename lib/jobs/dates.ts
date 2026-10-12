export type DatePreset = "today" | "3d" | "7d" | "14d" | "30d" | "any" | "custom";

export type DateFilter = {
  preset: DatePreset;
  /** Inclusive calendar dates (YYYY-MM-DD) in the user's timezone, for preset "custom". */
  from?: string | null;
  to?: string | null;
  includeUnknown: boolean;
};

export const DATE_PRESETS: { value: DatePreset; label: string; days?: number }[] = [
  { value: "today", label: "Today", days: 1 },
  { value: "3d", label: "Last 3 days", days: 3 },
  { value: "7d", label: "Last 7 days", days: 7 },
  { value: "14d", label: "Last 14 days", days: 14 },
  { value: "30d", label: "Last 30 days", days: 30 },
  { value: "any", label: "Any time" },
  { value: "custom", label: "Custom range" },
];

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: isValidTimeZone(timeZone) ? timeZone : "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The UTC instant at which a calendar date begins in a timezone. */
export function startOfLocalDay(date: string, timeZone: string): Date {
  const tz = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const [y, m, d] = date.split("-").map(Number);
  // Start from UTC midnight and correct by the zone's offset at that moment (twice, to settle DST edges).
  let guess = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(guess));
    const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
    guess -= asUtc - Date.UTC(y, m - 1, d);
  }
  return new Date(guess);
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export type DateRange = { from: Date | null; to: Date | null; includeUnknown: boolean };

/**
 * Converts a filter into UTC instants. Presets count whole calendar days in
 * the user's timezone: "Last 3 days" is today plus the two days before it.
 * `to` is exclusive.
 */
export function resolveDateRange(filter: DateFilter, timeZone: string, now = new Date()): DateRange {
  const includeUnknown = filter.includeUnknown;
  if (filter.preset === "any") return { from: null, to: null, includeUnknown };

  const today = localDate(now, timeZone);
  if (filter.preset === "custom") {
    const isDate = (s?: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
    let from = isDate(filter.from) ? filter.from : null;
    let to = isDate(filter.to) ? filter.to : null;
    if (from && to && from > to) [from, to] = [to, from];
    return {
      from: from ? startOfLocalDay(from, timeZone) : null,
      to: to ? startOfLocalDay(addDays(to, 1), timeZone) : null,
      includeUnknown,
    };
  }

  const days = DATE_PRESETS.find((p) => p.value === filter.preset)?.days ?? 30;
  return { from: startOfLocalDay(addDays(today, -(days - 1)), timeZone), to: null, includeUnknown };
}

/** Filters on the original posting date. Unknown dates pass only if explicitly included. */
export function matchesDateRange(postedAt: string | Date | null | undefined, range: DateRange): boolean {
  if (!postedAt) return range.includeUnknown;
  const t = new Date(postedAt).getTime();
  if (Number.isNaN(t)) return range.includeUnknown;
  if (range.from && t < range.from.getTime()) return false;
  if (range.to && t >= range.to.getTime()) return false;
  return true;
}

/**
 * Parses a source's posting date. Returns null (unknown) for anything that
 * is absent, unparseable, or implausible, instead of inventing a date.
 */
export function parsePostedAt(value: unknown, now = new Date()): string | null {
  if (value == null || value === "") return null;
  let date: Date;
  if (typeof value === "number") {
    date = new Date(value < 1e12 ? value * 1000 : value);
  } else if (typeof value === "string") {
    date = new Date(value);
  } else {
    return null;
  }
  const t = date.getTime();
  if (Number.isNaN(t)) return null;
  if (t > now.getTime() + 36 * 3600 * 1000) return null;
  if (t < Date.UTC(2005, 0, 1)) return null;
  return date.toISOString();
}

export function parseDateFilter(raw: unknown): DateFilter {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const preset = DATE_PRESETS.some((p) => p.value === obj.preset) ? (obj.preset as DatePreset) : "30d";
  return {
    preset,
    from: typeof obj.from === "string" ? obj.from : null,
    to: typeof obj.to === "string" ? obj.to : null,
    includeUnknown: obj.includeUnknown !== false,
  };
}
