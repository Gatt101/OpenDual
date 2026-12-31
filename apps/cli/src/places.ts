// Finds a time zone from a city or a country, since few people know theirs by its name.
import { timeZoneSchema } from "@opendual/protocol";

const simple = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const cityOf = (zone: string) => zone.slice(zone.lastIndexOf("/") + 1);
const COUNTRY_NAMES: Record<string, string> = { usa: "US", america: "US", england: "GB", scotland: "GB", wales: "GB", holland: "NL", turkey: "TR" };

function countryCode(wanted: string): string | undefined {
  if (COUNTRY_NAMES[wanted]) return COUNTRY_NAMES[wanted];
  const names = new Intl.DisplayNames("en", { type: "region" });
  for (let first = 65; first <= 90; first++) {
    for (let second = 65; second <= 90; second++) {
      const code = String.fromCharCode(first, second);
      if (simple(names.of(code) ?? "") === wanted) return code;
    }
  }
  return undefined;
}

/** The time zones a place may mean, best guess first. Empty when the place is not known. */
export function zonesOf(place: string): string[] {
  const wanted = simple(place);
  if (!wanted) return [];
  const zones = Intl.supportedValuesOf("timeZone");
  if (/\/|^utc$/i.test(place) && timeZoneSchema.safeParse(place).success) return [place.trim()];
  const named = zones.filter((zone) => simple(cityOf(zone)) === wanted);
  if (named.length) return named;
  // A city under its present name, which this list may have under an older one, such as Kolkata and Kyiv.
  const spelled = wanted.split(" ").map((word) => word[0]!.toUpperCase() + word.slice(1)).join("_");
  for (const area of new Set(zones.map((zone) => zone.split("/")[0]!))) {
    if (timeZoneSchema.safeParse(`${area}/${spelled}`).success) return [`${area}/${spelled}`];
  }
  const code = countryCode(wanted);
  // Not in TypeScript's own list yet.
  const inCountry = code === undefined ? undefined : (new Intl.Locale(`und-${code}`) as Intl.Locale & { getTimeZones?(): string[] | undefined }).getTimeZones?.();
  if (inCountry?.length) return inCountry;
  return zones.filter((zone) => simple(cityOf(zone)).includes(wanted));
}
