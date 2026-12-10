import { AD_SCHEDULE_DAYS, AD_STARTS_PER_DAY, HttpError } from "../config.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type AdDayAvailability = {
  date: string;
  startsBooked: number;
  startsRemaining: number;
  state: "available" | "full";
};

export function utcTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function parseAdStartDateUtc(raw: unknown): string {
  if (typeof raw !== "string" || !ISO_DATE.test(raw.trim())) {
    throw new HttpError(400, "startDate must be YYYY-MM-DD (UTC)");
  }
  const date = raw.trim();
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) throw new HttpError(400, "Invalid startDate");
  return date;
}

export function assertAdStartDateInWindow(startDate: string): void {
  const today = utcTodayIso();
  const last = addUtcDays(today, AD_SCHEDULE_DAYS - 1);
  if (startDate < today || startDate > last) {
    throw new HttpError(
      400,
      `Choose a start date between ${today} and ${last} (UTC). Bookings are limited to the next ${AD_SCHEDULE_DAYS} days.`,
    );
  }
}

export function addUtcDays(isoDate: string, days: number): string {
  const base = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (!Number.isFinite(base)) throw new HttpError(400, "Invalid date");
  return new Date(base + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function adScheduleWindowUtc(): { today: string; lastDate: string; daysAhead: number } {
  const today = utcTodayIso();
  return {
    today,
    lastDate: addUtcDays(today, AD_SCHEDULE_DAYS - 1),
    daysAhead: AD_SCHEDULE_DAYS,
  };
}

export function midnightUtcIso(startDate: string): string {
  parseAdStartDateUtc(startDate);
  return `${startDate}T00:00:00.000Z`;
}

type BookingDayRow = {
  starts_on: string | null;
  status: string;
  expires_at: string | null;
};

export function countBookingsForDay(rows: BookingDayRow[], date: string, nowMs = Date.now()): number {
  return rows.filter((row) => {
    if (row.starts_on !== date) return false;
    if (row.status === "active" || row.status === "queued" || row.status === "scheduled") return true;
    if (row.status === "reserved") {
      if (!row.expires_at) return false;
      return Date.parse(row.expires_at) > nowMs;
    }
    return false;
  }).length;
}

export function buildAdAvailability(days: AdDayAvailability[], today: string): {
  days: AdDayAvailability[];
  todayFull: boolean;
  message: string | null;
} {
  const todayRow = days.find((d) => d.date === today);
  const todayFull = todayRow?.state === "full";
  const anyAvailable = days.some((d) => d.state === "available");
  let message: string | null = null;
  if (todayFull && anyAvailable) {
    message = "No space today (UTC). Pick another day below — openings are only within the next 7 days.";
  } else if (!anyAvailable) {
    message = "Fully booked for the next 7 days (UTC). Check back when a day opens.";
  } else if (todayFull) {
    message = "No space today (UTC).";
  }
  return { days, todayFull, message };
}

export function toAdDayAvailability(date: string, startsBooked: number): AdDayAvailability {
  const remaining = Math.max(0, AD_STARTS_PER_DAY - startsBooked);
  return {
    date,
    startsBooked,
    startsRemaining: remaining,
    state: remaining > 0 ? "available" : "full",
  };
}

export { AD_SCHEDULE_DAYS, AD_STARTS_PER_DAY };