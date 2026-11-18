export type RaceWhen = "current" | "recent" | "past" | "full";

/** The latest race day, plus the days directly before it. A gap of more than one day starts an older event. */
export function recentRaceDates(dates: string[], today: string): Set<string> {
  const unique = [...new Set(dates)].sort();
  const anchor = unique.includes(today) ? today : unique.filter((date) => date < today).at(-1);
  if (!anchor) return new Set();
  const kept = [anchor];
  for (const date of unique.filter((item) => item < anchor).reverse()) {
    if (dayGap(date, kept[kept.length - 1]) <= 1) kept.push(date);
    else break;
  }
  return new Set(kept);
}

export function nextRaceWhen(current: RaceWhen, raceToday: boolean): RaceWhen {
  const order: RaceWhen[] = raceToday ? ["current", "recent", "past", "full"] : ["recent", "past", "full"];
  const index = order.indexOf(current);
  return order[(index < 0 ? 0 : index + 1) % order.length];
}

export function defaultRaceWhen(raceToday: boolean): RaceWhen {
  return raceToday ? "current" : "recent";
}

function dayGap(earlier: string, later: string): number {
  const [ay, am, ad] = earlier.split("-").map(Number);
  const [by, bm, bd] = later.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}
