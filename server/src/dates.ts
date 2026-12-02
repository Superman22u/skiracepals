import { isOverseasPlace, venueTimeZone } from "./venue-time";

/** Betting on race day closes at this time in the race's timezone. Europe uses Zurich. */
export const BETTING_CLOSES_AT = { hour: 9, minute: 30 };
const ZURICH = "Europe/Zurich";
/** Used when a race is overseas and its timezone is not known. */
export const OVERSEAS_CLOSE_EXTRA_MS = 7 * 60 * 60 * 1000;

export function zoneClock(timeZone: string, now = new Date()): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = Number(get("hour"));
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: hour === 24 ? 0 : hour,
    minute: Number(get("minute")),
  };
}

export function zurichClock(now = new Date()): { date: string; hour: number; minute: number } {
  return zoneClock(ZURICH, now);
}

export function zurichToday(now = new Date()): string {
  return zurichClock(now).date;
}

/** Open until 09:30 on race day where the race is held, and never earlier than 09:30 Europe/Zurich. */
export function isBettingOpen(raceDate: string, now = new Date(), place = ""): boolean {
  return now.getTime() < bettingClosesAt(raceDate, place).getTime();
}

/** No bet yet, and the race is today or one of the next two days, while betting is still open. */
export function isBetDue(raceDate: string, hasBet: boolean, now = new Date(), place = ""): boolean {
  if (hasBet || !isBettingOpen(raceDate, now, place)) return false;
  return raceDate <= addCalendarDays(zurichToday(now), 2);
}

export function addCalendarDays(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The day before a race, and the day before that. Race morning is not included. */
export function isReminderWindow(raceDate: string, today = zurichToday()): boolean {
  return raceDate > today && raceDate <= addCalendarDays(today, 2);
}

/** UTC instant of a clock time in a named timezone. */
export function zoneInstant(date: string, hour: number, minute: number, timeZone: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  let utc = Date.UTC(year, month - 1, day, hour, minute);
  for (let step = 0; step < 4; step += 1) {
    const clock = zoneClock(timeZone, new Date(utc));
    const [seenYear, seenMonth, seenDay] = clock.date.split("-").map(Number);
    const seen = Date.UTC(seenYear, seenMonth - 1, seenDay, clock.hour, clock.minute);
    const wanted = Date.UTC(year, month - 1, day, hour, minute);
    if (seen === wanted) return new Date(utc);
    utc += wanted - seen;
  }
  return new Date(utc);
}

/** UTC instant of a clock time in Europe/Zurich. */
export function zurichInstant(date: string, hour: number, minute: number): Date {
  return zoneInstant(date, hour, minute, ZURICH);
}

/** 09:30 at the venue when that is later than 09:30 Zurich. Unknown overseas places close 7 hours later. */
export function bettingClosesAt(raceDate: string, place = ""): Date {
  const zurich = zurichInstant(raceDate, BETTING_CLOSES_AT.hour, BETTING_CLOSES_AT.minute);
  const zone = venueTimeZone(place);
  if (zone) {
    const local = zoneInstant(raceDate, BETTING_CLOSES_AT.hour, BETTING_CLOSES_AT.minute, zone);
    return local.getTime() > zurich.getTime() ? local : zurich;
  }
  if (isOverseasPlace(place)) return new Date(zurich.getTime() + OVERSEAS_CLOSE_EXTRA_MS);
  return zurich;
}

/** Zurich clock time when betting closes, as HH:MM. */
export function closesAtLabel(raceDate: string, place = ""): string {
  const clock = zurichClock(bettingClosesAt(raceDate, place));
  return `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
}

/** From 24 hours before the close, until betting closes. */
export function isDayBeforeFill(raceDate: string, now = new Date(), place = ""): boolean {
  const close = bettingClosesAt(raceDate, place).getTime();
  const time = now.getTime();
  return time >= close - 24 * 60 * 60 * 1000 && time < close;
}

/** Race day in Zurich, from the close onward. */
export function isAfterCloseFill(raceDate: string, now = new Date(), place = ""): boolean {
  if (now.getTime() < bettingClosesAt(raceDate, place).getTime()) return false;
  return zurichClock(now).date === raceDate;
}

/** The 48-hour reminder is the day before the 24-hour reminder. Each ends when the next begins. */
export function isRemindHours(raceDate: string, hours: 24 | 48, now = new Date(), place = ""): boolean {
  const close = bettingClosesAt(raceDate, place).getTime();
  const time = now.getTime();
  const start = close - hours * 60 * 60 * 1000;
  const end = close - (hours === 48 ? 24 : 0) * 60 * 60 * 1000;
  return time >= start && time < end;
}
