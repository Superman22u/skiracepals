const PLACE_ZONE: Record<string, string> = {
  "copper mountain": "America/Denver",
  "beaver creek": "America/Denver",
  aspen: "America/Denver",
  vail: "America/Denver",
  killington: "America/New_York",
  tremblant: "America/Toronto",
  "mont tremblant": "America/Toronto",
  "sun valley": "America/Boise",
  "lake louise": "America/Edmonton",
  whistler: "America/Vancouver",
};

const STATE_ZONE: Record<string, string> = {
  co: "America/Denver",
  ut: "America/Denver",
  mt: "America/Denver",
  wy: "America/Denver",
  nm: "America/Denver",
  az: "America/Phoenix",
  id: "America/Boise",
  vt: "America/New_York",
  nh: "America/New_York",
  me: "America/New_York",
  ny: "America/New_York",
  ma: "America/New_York",
  pa: "America/New_York",
  ca: "America/Los_Angeles",
  wa: "America/Los_Angeles",
  or: "America/Los_Angeles",
  nv: "America/Los_Angeles",
  ak: "America/Anchorage",
  qc: "America/Toronto",
  ab: "America/Edmonton",
  bc: "America/Vancouver",
};

function venueKey(place: string): string {
  return place
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** IANA zone when the resort or a US/Canada region is known. Europe stays unset. */
export function venueTimeZone(place: string): string | null {
  const key = venueKey(place);
  if (PLACE_ZONE[key]) return PLACE_ZONE[key];
  const state = key.match(/ ([a-z]{2})$/)?.[1];
  const base = state ? key.slice(0, -(state.length + 1)) : key;
  if (PLACE_ZONE[base]) return PLACE_ZONE[base];
  if (state && STATE_ZONE[state]) return STATE_ZONE[state];
  return null;
}

/** A race outside Europe whose clock we cannot place. */
export function isOverseasPlace(place: string): boolean {
  if (venueTimeZone(place)) return false;
  const key = venueKey(place);
  if (/\b(usa|canada|japan|colorado|vermont|quebec|idaho|california)\b/.test(key)) return true;
  return / (co|ut|mt|wy|nm|az|id|vt|nh|me|ny|ma|pa|ca|wa|or|nv|ak|qc|ab|bc)$/.test(key);
}
