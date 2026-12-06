import type { CatalogPayload } from "@/lib/starlink/model";

const KEY = "starlink-catalog-v1";

let snapshotPromise: Promise<CatalogPayload | null> | null = null;

export function readLocalCatalog(): CatalogPayload | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as CatalogPayload;
    if (!data || !Array.isArray(data.sats) || data.sats.length < 1000 || !data.asOf) return null;
    return data;
  } catch {
    return null;
  }
}

export function writeLocalCatalog(payload: CatalogPayload) {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        source: payload.source,
        fetchedAt: payload.fetchedAt || new Date().toISOString(),
        asOf: payload.asOf,
        sats: payload.sats,
      }),
    );
  } catch {
    // Quota or private mode: the globe still swaps to the fresh set in memory.
  }
}

export function catalogIsFresh(payload: CatalogPayload, maxAgeMs: number) {
  const fetched = Date.parse(payload.fetchedAt);
  return Number.isFinite(fetched) && Date.now() - fetched < maxAgeMs;
}

export function loadBundledSnapshot(): Promise<CatalogPayload | null> {
  if (!snapshotPromise) {
    snapshotPromise = fetch("/starlink-snapshot.json")
      .then((response) => (response.ok ? (response.json() as Promise<CatalogPayload>) : null))
      .catch(() => null);
  }
  return snapshotPromise;
}
