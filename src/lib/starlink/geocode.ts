import { createServerFn } from "@tanstack/react-start";

export type PlaceHit = { label: string; lat: number; lon: number };

const LANGS = new Set(["zh", "en", "ko", "ja"]);

function clean(parts: Array<string | undefined>) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const text = part?.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out.join(" · ");
}

async function fromGoogle(q: string, lang: string): Promise<PlaceHit[]> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return [];
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", q);
  url.searchParams.set("language", lang);
  url.searchParams.set("key", key);
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) return [];
  const data = (await response.json()) as {
    results?: { formatted_address?: string; geometry?: { location?: { lat?: number; lng?: number } } }[];
  };
  return (data.results ?? []).flatMap((row) => {
    const lat = row.geometry?.location?.lat;
    const lon = row.geometry?.location?.lng;
    if (!row.formatted_address || lat == null || lon == null) return [];
    return [{ label: row.formatted_address, lat, lon }];
  });
}

async function fromNominatim(q: string, lang: string): Promise<PlaceHit[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", q);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "6");
  url.searchParams.set("accept-language", lang);
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "StarlinkOrbitPreview/1.0",
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) return [];
  const rows = (await response.json()) as {
    display_name?: string;
    lat?: string;
    lon?: string;
    address?: Record<string, string>;
  }[];
  return rows.flatMap((row) => {
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const address = row.address ?? {};
    const label =
      clean([
        address.amenity || address.building || address.road || address.suburb || address.neighbourhood,
        address.city || address.town || address.village || address.municipality || address.state,
        address.country,
      ]) || row.display_name;
    if (!label) return [];
    return [{ label, lat, lon }];
  });
}

async function fromMeteo(q: string, lang: string): Promise<PlaceHit[]> {
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", q);
  url.searchParams.set("count", "6");
  url.searchParams.set("language", lang);
  url.searchParams.set("format", "json");
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) return [];
  const data = (await response.json()) as {
    results?: { name?: string; admin1?: string; country?: string; latitude?: number; longitude?: number }[];
  };
  return (data.results ?? []).flatMap((row) => {
    if (row.latitude == null || row.longitude == null) return [];
    const label = clean([row.name, row.admin1, row.country]);
    if (!label) return [];
    return [{ label, lat: row.latitude, lon: row.longitude }];
  });
}

export const searchPlaces = createServerFn({ method: "POST" })
  .inputValidator((input: { q: string; lang: string }) => ({
    q: input.q.trim().slice(0, 120),
    lang: LANGS.has(input.lang) ? input.lang : "en",
  }))
  .handler(async ({ data }): Promise<PlaceHit[]> => {
    if (data.q.length < 2) return [];
    const google = await fromGoogle(data.q, data.lang).catch(() => []);
    if (google.length) return google.slice(0, 6);
    const named = await fromNominatim(data.q, data.lang).catch(() => []);
    if (named.length) return named;
    return fromMeteo(data.q, data.lang).catch(() => []);
  });
