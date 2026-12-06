import type { CatalogPayload, Slim } from "@/lib/starlink/model";

type Omm = {
  OBJECT_NAME?: string;
  EPOCH?: string;
  MEAN_MOTION?: number;
  ECCENTRICITY?: number;
  INCLINATION?: number;
  RA_OF_ASC_NODE?: number;
  ARG_OF_PERICENTER?: number;
  MEAN_ANOMALY?: number;
  NORAD_CAT_ID?: number;
};

export function parseCatalog(text: string): Slim[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const data = JSON.parse(trimmed) as Omm[] | { sats?: Omm[] };
    const rows = Array.isArray(data) ? data : (data.sats ?? []);
    return rows.flatMap(ommToSlim);
  }
  return parseTle(trimmed);
}

export function parseTle(text: string): Slim[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.length > 0);
  const out: Slim[] = [];
  for (let i = 0; i < lines.length - 2; i++) {
    const name = lines[i]?.trim() ?? "";
    const l1 = lines[i + 1] ?? "";
    const l2 = lines[i + 2] ?? "";
    if (!l1.startsWith("1 ") || !l2.startsWith("2 ")) continue;
    if (l1.length < 63 || l2.length < 63) continue;
    const slim = tleToSlim(name, l1, l2);
    if (slim) {
      out.push(slim);
      i += 2;
    }
  }
  return out;
}

function tleToSlim(name: string, l1: string, l2: string): Slim | null {
  const id = Number(l1.slice(2, 7));
  const inc = Number(l2.slice(8, 16));
  const raan = Number(l2.slice(17, 25));
  const ecc = Number(`0.${l2.slice(26, 33).trim()}`);
  const argp = Number(l2.slice(34, 42));
  const ma = Number(l2.slice(43, 51));
  const mm = Number(l2.slice(52, 63));
  const epoch = epochMs(l1);
  if (![id, inc, raan, ecc, argp, ma, mm, epoch].every(Number.isFinite)) return null;
  if (!name || mm < 10 || mm > 20) return null;
  return [id, name, epoch, inc, raan, ecc, argp, ma, mm];
}

function epochMs(l1: string): number {
  const yy = Number(l1.slice(18, 20));
  const day = Number(l1.slice(20, 32));
  if (!Number.isFinite(yy) || !Number.isFinite(day)) return Number.NaN;
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const whole = Math.floor(day);
  const frac = day - whole;
  return Date.UTC(year, 0, 1) + (whole - 1) * 86400000 + frac * 86400000;
}

function ommToSlim(row: Omm): Slim[] {
  const id = Number(row.NORAD_CAT_ID);
  const name = row.OBJECT_NAME?.trim() ?? "";
  const epoch = row.EPOCH ? Date.parse(row.EPOCH) : Number.NaN;
  const inc = Number(row.INCLINATION);
  const raan = Number(row.RA_OF_ASC_NODE);
  const ecc = Number(row.ECCENTRICITY);
  const argp = Number(row.ARG_OF_PERICENTER);
  const ma = Number(row.MEAN_ANOMALY);
  const mm = Number(row.MEAN_MOTION);
  if (![id, epoch, inc, raan, ecc, argp, ma, mm].every(Number.isFinite)) return [];
  if (!name.startsWith("STARLINK")) return [];
  return [[id, name, epoch, inc, raan, ecc, argp, ma, mm]];
}

export function catalogFromSlim(sats: Slim[], source: CatalogPayload["source"]): CatalogPayload {
  let asOf = 0;
  for (const sat of sats) asOf = Math.max(asOf, sat[2]);
  return {
    source,
    fetchedAt: new Date().toISOString(),
    asOf: new Date(asOf).toISOString(),
    sats,
  };
}
