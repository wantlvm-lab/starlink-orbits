import { createServerFn } from "@tanstack/react-start";
import { catalogFromSlim, parseCatalog } from "@/lib/starlink/parse";
import type { CatalogPayload } from "@/lib/starlink/model";

const SOURCES = [
  "https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=tle",
  "https://huggingface.co/datasets/juliensimon/starlink-tle-latest/resolve/main/data/starlink.tle",
];

let cache: { at: number; payload: CatalogPayload } | null = null;

const FRESH_MS = 2 * 60 * 60 * 1000;

async function pull(url: string): Promise<CatalogPayload | null> {
  try {
    const response = await fetch(url, {
      headers: {
        accept: "text/plain, application/json",
        "user-agent": "StarlinkOrbitPreview/1.0",
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const text = await response.text();
    const sats = parseCatalog(text);
    if (sats.length < 1000) return null;
    return catalogFromSlim(sats, "live");
  } catch {
    return null;
  }
}

function firstGood(urls: string[]): Promise<CatalogPayload | null> {
  return new Promise((resolve) => {
    let pending = urls.length;
    let settled = false;
    const finish = (value: CatalogPayload | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    for (const url of urls) {
      void pull(url).then((value) => {
        if (value) finish(value);
        else if (--pending === 0) finish(null);
      });
    }
  });
}

export const getStarlinkCatalog = createServerFn({ method: "GET" }).handler(async () => {
  const now = Date.now();
  if (cache && now - cache.at < FRESH_MS) return cache.payload;

  const best = await firstGood(SOURCES);
  if (!best) {
    return { source: "snapshot" as const, fetchedAt: "", asOf: "", sats: [] };
  }
  cache = { at: now, payload: best };
  return best;
});
