import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Pause, Play, Radio, Satellite } from "lucide-react";
import { CITIES, GlobeView, type GlobeApi } from "@/components/globe/globe-view";
import type { SceneStats } from "@/components/globe/mount-globe";
import { getStarlinkCatalog } from "@/lib/starlink/catalog";
import { readLocalCatalog, writeLocalCatalog, catalogIsFresh, loadBundledSnapshot } from "@/lib/starlink/local-catalog";
import { LANGS, LANG_LABEL, messages, readLang, storeLang, type Lang } from "@/lib/i18n";
import { observerAt, overheadCount } from "@/lib/starlink/passes";
import { searchPlaces } from "@/lib/starlink/geocode";
import {
  SHELLS,
  inflate,
  type CatalogPayload,
  type Sat,
} from "@/lib/starlink/model";

export const Route = createFileRoute("/")({ component: Home });

const SPEEDS = [
  { id: "live", value: 1 },
  { id: "x60", value: 60 },
] as const;

function Home() {
  const [meta, setMeta] = useState<Pick<CatalogPayload, "source" | "asOf"> | null>(null);
  const [syncing, setSyncing] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [globeError, setGlobeError] = useState("");
  const [shells] = useState([true, true, true, true]);
  const [showOrbits, setShowOrbits] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [paused, setPaused] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [focusToken] = useState(0);
  const [place, setPlace] = useState<
    { kind: "city"; index: number } | { kind: "geo"; lat: number; lon: number; name: string } | null
  >(null);
  const [overhead, setOverhead] = useState<number | null>(null);
  const [locError, setLocError] = useState("");
  const [address, setAddress] = useState("");
  const [addressHits, setAddressHits] = useState<{ label: string; lat: number; lon: number }[]>([]);
  const [addressOpen, setAddressOpen] = useState(false);
  const pickedAddress = useRef("");
  const [infoOpen, setInfoOpen] = useState(true);
  const [shownCount, setShownCount] = useState(0);
  const addressBox = useRef<HTMLDivElement>(null);
  const catalogRef = useRef<Sat[]>([]);
  const globeApi = useRef<GlobeApi | null>(null);
  const [stats, setStats] = useState<SceneStats>({
    simMs: Date.now(),
    planes: 0,
    visible: 0,
    fix: null,
  });
  const [resetKey, setResetKey] = useState(0);
  const [lang, setLang] = useState<Lang>("zh");
  const [earthReady, setEarthReady] = useState(false);
  const [bootDone, setBootDone] = useState(false);
  const t = messages(lang);

  useEffect(() => {
    setLang(readLang());
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
    document.title = t.title;
  }, [lang, t.title]);

  useEffect(() => {
    let dead = false;
    let streamId = 0;

    const frame = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });

    const streamIn = async (payload: CatalogPayload) => {
      const id = ++streamId;
      const acc: Sat[] = [];
      const slim = payload.sats;
      let cursor = 0;
      if (!globeApi.current) await frame();
      globeApi.current?.appendSats([], { reserve: Math.min(13000, Math.max(1024, slim.length)) });
      while (cursor < slim.length) {
        if (dead || id !== streamId) return false;
        const started = performance.now();
        const batch: Sat[] = [];
        do {
          const end = Math.min(slim.length, cursor + 220);
          const part = inflate(slim.slice(cursor, end));
          for (let k = 0; k < part.length; k++) {
            const sat = part[k]!;
            batch.push(sat);
          }
          cursor = end;
        } while (cursor < slim.length && batch.length < 1800 && performance.now() - started < 7);
        if (batch.length === 0) break;
        for (let k = 0; k < batch.length; k++) acc.push(batch[k]!);
        globeApi.current?.appendSats(batch);
        catalogRef.current = acc;
        setShownCount(acc.length);
        await frame();
      }
      if (dead || id !== streamId) return false;
      catalogRef.current = acc;
      setMeta({ source: payload.source, asOf: payload.asOf });
      setShownCount(acc.length);
      globeApi.current?.appendSats([], { done: true });
      return true;
    };

    const kick = window.setTimeout(() => {
      void (async () => {
        await frame();
        const cached = readLocalCatalog();
        let shownAsOf = "";
        if (cached) {
          if (await streamIn(cached)) shownAsOf = cached.asOf;
        } else {
          try {
            const snapshot = await loadBundledSnapshot();
            if (!snapshot) throw new Error("snapshot");
            if (!dead && (await streamIn({ ...snapshot, source: "snapshot" }))) {
              shownAsOf = snapshot.asOf;
              const saved = {
                ...snapshot,
                source: "snapshot" as const,
                fetchedAt: new Date().toISOString(),
              };
              const write = () => writeLocalCatalog(saved);
              if (window.requestIdleCallback) window.requestIdleCallback(write, { timeout: 2000 });
              else window.setTimeout(write, 0);
            }
          } catch {
            if (!dead && !shownAsOf) setLoadError("snapshot");
          }
        }
        if (!dead) setSyncing(false);
        if (dead || (cached && catalogIsFresh(cached, 2 * 60 * 60 * 1000))) return;

        await new Promise<void>((resolve) => {
          const idle = window.requestIdleCallback;
          if (idle) idle(() => resolve(), { timeout: 2500 });
          else window.setTimeout(resolve, 2000);
        });
        if (dead) return;
        try {
          const live = await getStarlinkCatalog();
          if (dead || live.sats.length < 1000) return;
          if (shownAsOf && live.asOf <= shownAsOf) return;
          const acc: Sat[] = [];
          const step = 700;
          for (let i = 0; i < live.sats.length; i += step) {
            if (dead) return;
            const started = performance.now();
            acc.push(...inflate(live.sats.slice(i, Math.min(live.sats.length, i + step))));
            if (performance.now() - started > 6) await frame();
          }
          if (dead) return;
          streamId += 1;
          catalogRef.current = acc;
          setShownCount(acc.length);
          setMeta({ source: live.source, asOf: live.asOf });
          globeApi.current?.replaceSats(acc);
          writeLocalCatalog(live);
        } catch {
          // Local catalog stays on screen.
        }
      })();
    }, 0);

    return () => {
      dead = true;
      window.clearTimeout(kick);
    };
  }, []);

  useEffect(() => {
    if (!addressOpen) return;
    const close = (event: PointerEvent) => {
      if (addressBox.current?.contains(event.target as Node)) return;
      setAddressOpen(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [addressOpen]);

  useEffect(() => {
    if (!place || syncing || shownCount < 100) {
      if (!place) setOverhead(null);
      return;
    }
    const lat = place.kind === "city" ? CITIES[place.index]!.lat : place.lat;
    const lon = place.kind === "city" ? CITIES[place.index]!.lon : place.lon;
    const obs = observerAt(lat, lon);
    const tick = () => setOverhead(overheadCount(catalogRef.current, obs));
    tick();
    const id = window.setInterval(tick, 5000);
    return () => window.clearInterval(id);
  }, [place, syncing, shownCount]);

  const chooseLang = (next: Lang) => {
    setLang(next);
    storeLang(next);
  };

  useEffect(() => {
    const q = address.trim();
    if (q.length < 2 || q === pickedAddress.current) {
      setAddressHits([]);
      return;
    }
    let dead = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        let rows: { label: string; lat: number; lon: number }[] = [];
        try {
          rows = await searchPlaces({ data: { q, lang } });
        } catch {
          rows = [];
        }
        if (!rows.length) {
          try {
            const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
            url.searchParams.set("name", q);
            url.searchParams.set("count", "6");
            url.searchParams.set("language", lang);
            url.searchParams.set("format", "json");
            const res = await fetch(url);
            const data = (await res.json()) as {
              results?: { name?: string; admin1?: string; country?: string; latitude?: number; longitude?: number }[];
            };
            rows = (data.results ?? []).flatMap((row) => {
              if (row.latitude == null || row.longitude == null || !row.name) return [];
              const label = [row.name, row.admin1, row.country].filter(Boolean).join(" · ");
              return [{ label, lat: row.latitude, lon: row.longitude }];
            });
          } catch {
            rows = [];
          }
        }
        if (dead) return;
        setAddressHits(rows);
        setAddressOpen(rows.length > 0);
        setLocError(rows.length ? "" : t.noAddress);
      })();
    }, 400);
    return () => {
      dead = true;
      window.clearTimeout(timer);
    };
  }, [address, lang, t.noAddress, t.locDenied]);

  const chooseAddress = (hit: { label: string; lat: number; lon: number }) => {
    pickedAddress.current = hit.label;
    setAddress(hit.label);
    setAddressOpen(false);
    setAddressHits([]);
    setLocError("");
    setPlace({ kind: "geo", lat: hit.lat, lon: hit.lon, name: hit.label });
  };

  const placeName =
    place?.kind === "city" ? (t.cities[place.index] ?? "") : place?.kind === "geo" ? place.name : "";

  return (
    <main className="relative h-dvh overflow-hidden bg-void text-ink">
      <GlobeView
        shells={shells}
        showOrbits={showOrbits}
        speed={speed}
        paused={paused}
        selectedId={selectedId}
        focusToken={focusToken}
        resetToken={resetKey}
        onSelect={setSelectedId}
        onStats={setStats}
        onError={(message) => {
          setGlobeError(message);
          setEarthReady(true);
        }}
        bridgeRef={globeApi}
        cityNames={t.cities.slice()}
        canvasLabel={t.canvas}
        onReady={() => {
          setBootDone(true);
          window.setTimeout(() => setEarthReady(true), 280);
        }}
        onPlace={(index) => {
          setLocError("");
          setPlace({ kind: "city", index });
        }}
        activeCity={place?.kind === "city" ? place.index : null}
      />
      <div className="globe-vignette pointer-events-none absolute inset-0" />

      <div className="hud pointer-events-none absolute inset-0 flex flex-col justify-between p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-5">
        <header className="flex min-h-0 items-start justify-between gap-3">
          <div className="hud-card pointer-events-auto w-full max-w-sm overflow-visible rounded-md border border-line bg-panel/85 p-3 backdrop-blur-md sm:p-4">
            <div className="hud-bar flex items-center gap-1.5 sm:gap-2">
              <Satellite className="text-accent" size={18} />
              <p className="text-xs tracking-widest text-accent">STARLINK</p>
              <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-mist">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60 motion-reduce:hidden" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                </span>
                <span className="hidden truncate sm:inline">{syncing ? t.statusSync : t.statusReady}</span>
              </span>
              <LangSelect lang={lang} onChange={chooseLang} className="sm:hidden" />
              <button
                type="button"
                onClick={() => setInfoOpen((open) => !open)}
                aria-expanded={infoOpen}
                aria-label={infoOpen ? t.collapse : t.expand}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-mist hover:text-ink"
              >
                {infoOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
              </button>
            </div>
            {infoOpen && (
              <>
            <div className="mt-1 flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
              <h1 className="text-xl font-semibold tracking-wide sm:text-2xl">{t.title}</h1>
              <p className="font-num text-xs leading-tight text-mist sm:pt-1 sm:text-right sm:text-sm" suppressHydrationWarning>
                <span className="block text-xs tracking-widest">{t.simTime}</span>
                {formatClock(stats.simMs, t.locale)}
              </p>
            </div>
            <p className="mt-1 hidden text-sm text-mist sm:block">{t.subtitle}</p>
            <dl className="stat-grid mt-3 grid grid-cols-3 gap-2">
              <Stat label={t.inOrbit} value={shownCount ? shownCount.toLocaleString(t.locale) : "—"} />
              <Stat label={t.visible} value={stats.visible ? stats.visible.toLocaleString(t.locale) : "—"} />
              <Stat label={t.planes} value={stats.planes ? String(stats.planes) : "—"} />
            </dl>
            <div ref={addressBox} className="relative mt-3">
              <label className="flex items-center rounded-sm border border-line bg-void/70 px-3">
                <input
                  value={address}
                  onChange={(event) => {
                    pickedAddress.current = "";
                    setAddress(event.target.value);
                    setLocError("");
                  }}
                  onFocus={() => {
                    if (addressHits.length) setAddressOpen(true);
                  }}
                  placeholder={t.address}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && addressHits[0]) {
                      event.preventDefault();
                      chooseAddress(addressHits[0]);
                    }
                  }}
                  className="h-11 w-full min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-mist"
                />
              </label>
              {locError ? <p className="mt-1 text-xs text-coral">{locError}</p> : null}
              {addressOpen && addressHits.length > 0 && (
                <ul className="absolute z-30 mt-2 max-h-52 w-full overflow-auto rounded-sm border border-line bg-panel shadow-lg">
                  {addressHits.map((hit) => (
                    <li key={`${hit.label}-${hit.lat}-${hit.lon}`}>
                      <button
                        type="button"
                        onClick={() => chooseAddress(hit)}
                        className="min-h-11 w-full px-3 text-left text-sm hover:bg-void/80"
                      >
                        <span className="line-clamp-2">{hit.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="mt-2 hidden truncate text-xs text-mist sm:block">
              {meta
                ? `${meta.source === "live" ? t.catalogLive : t.catalogLocal} · ${t.catalogAsOf} ${meta.asOf.replace("T", " ").slice(0, 16)} UTC`
                : t.catalogLoading}
              {loadError ? ` · ${loadError === "snapshot" ? t.snapshotError : loadError}` : ""}
            </p>
              </>
            )}
          </div>

          <div className="pointer-events-auto hidden rounded-md border border-line bg-panel/85 px-3 py-2 backdrop-blur-md sm:block">
            <LangSelect lang={lang} onChange={chooseLang} />
          </div>
        </header>

        <footer className="hud-foot flex max-h-[40dvh] min-h-0 min-w-0 flex-col gap-2 overflow-auto sm:max-h-none sm:flex-row sm:items-end sm:justify-between sm:overflow-visible">
          <div className="pointer-events-auto min-w-0 space-y-2 sm:max-w-xl">
            <div className="hud-controls flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={showOrbits}
                onClick={() => setShowOrbits((value) => !value)}
                className={`min-h-11 rounded-md border px-3 text-sm ${showOrbits ? "border-accent/70 text-accent" : "border-line text-mist"} bg-panel/90`}
              >
                {t.orbits}
              </button>
              <div className="flex overflow-hidden rounded-md border border-line bg-panel/90">
                <button
                  type="button"
                  onClick={() => setPaused((value) => !value)}
                  className="flex min-h-11 min-w-11 items-center justify-center text-ink"
                  aria-label={paused ? t.play : t.pause}
                >
                  {paused ? <Play size={16} /> : <Pause size={16} />}
                </button>
                {SPEEDS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPaused(false);
                      if (item.value === 1) {
                        setSpeed(1);
                        setResetKey((value) => value + 1);
                      } else {
                        setSpeed(item.value);
                      }
                    }}
                    className={`min-h-11 px-3 text-sm ${speed === item.value && !paused ? "bg-accent text-void" : "text-ink"}`}
                  >
                    {item.id === "live" ? t.live : "60×"}
                  </button>
                ))}
              </div>
            </div>
            <p className="hidden text-xs text-mist sm:block">{t.hint}</p>
            {place && (
              <div className="rounded-md border border-line bg-panel/90 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="line-clamp-2 text-sm font-semibold break-words">{placeName}</p>
                    <p className="mt-1 font-num text-3xl">{overhead == null ? "—" : overhead.toLocaleString(t.locale)}</p>
                    <p className="text-xs text-mist">{t.overheadNow}</p>
                  </div>
                  <button type="button" onClick={() => setPlace(null)} className="min-h-11 px-2 text-sm text-mist">
                    {t.close}
                  </button>
                </div>
              </div>
            )}
          </div>

          <SatCard fix={stats.fix} copy={t} onClear={() => setSelectedId(null)} />
        </footer>
      </div>

      {globeError && (
        <p className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-md bg-panel px-4 py-2 text-sm text-coral">
          {globeError === "webgl" ? t.webgl : globeError}
        </p>
      )}

      {!earthReady && <BootScreen done={bootDone} title={t.loadingTitle} hint={t.loadingHint} />}
    </main>
  );
}

function BootScreen({ done, title, hint }: { done: boolean; title: string; hint: string }) {
  const shown = done ? 100 : 8;
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-void px-6">
      <div className="w-full max-w-sm">
        <p className="text-lg font-semibold tracking-wide">{title}</p>
        <p className="mt-1 text-sm text-mist">{hint}</p>
        <div
          className="mt-5 h-2 overflow-hidden rounded-full bg-line"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={shown}
        >
          <div className={`boot-fill h-full rounded-full bg-accent${done ? " is-done" : ""}`} />
        </div>
        <p className={`boot-pct mt-2 font-num text-xs text-mist${done ? " is-done" : ""}`} />
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-sm bg-void/55 px-2 py-1.5">
      <dt className="text-xs text-mist">{label}</dt>
      <dd className="font-num text-sm">{value}</dd>
    </div>
  );
}

function LangSelect({
  lang,
  onChange,
  className = "",
}: {
  lang: Lang;
  onChange: (lang: Lang) => void;
  className?: string;
}) {
  return (
    <select
      aria-label="Language"
      value={lang}
      onChange={(event) => onChange(event.target.value as Lang)}
      className={`h-11 rounded-md border border-line bg-void/80 px-2 text-sm text-ink ${className}`}
    >
      {LANGS.map((id) => (
        <option key={id} value={id}>
          {LANG_LABEL[id]}
        </option>
      ))}
    </select>
  );
}

function SatCard({
  fix,
  copy,
  onClear,
}: {
  fix: SceneStats["fix"];
  copy: ReturnType<typeof messages>;
  onClear: () => void;
}) {
  if (!fix) {
    return (
      <aside className="pointer-events-auto hidden max-w-sm rounded-md border border-line bg-panel/80 px-4 py-3 text-sm text-mist backdrop-blur-md sm:block">
        <span className="inline-flex items-center gap-2">
          <Radio size={14} className="text-accent" />
          {copy.none}
        </span>
      </aside>
    );
  }
  const shell = SHELLS[fix.shell];
  return (
    <aside className="pointer-events-auto w-full rounded-md border border-line bg-panel/90 p-3 backdrop-blur-md sm:w-96 sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-mist">NORAD {fix.id}</p>
          <h2 className="truncate text-base font-semibold sm:text-lg">{fix.name}</h2>
        </div>
        <button type="button" onClick={onClear} className="min-h-11 shrink-0 px-2 text-sm text-mist">
          {copy.close}
        </button>
      </div>
      <p className="mt-1 text-xs" style={{ color: shell?.color }}>
        {shell?.label} {copy.shellHints[fix.shell]}
      </p>
      <dl className="sat-fields mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:mt-3 sm:gap-y-2 sm:text-sm">
        <Field label={copy.lat} value={hem(fix.lat, "N", "S")} />
        <Field label={copy.lon} value={hem(fix.lon, "E", "W")} />
        <Field label={copy.alt} value={`${fix.alt.toFixed(0)} km`} />
        <Field label={copy.speed} value={`${fix.speed.toFixed(2)} km/s`} />
        <Field label={copy.inc} value={`${fix.inc.toFixed(2)}°`} />
        <Field label={copy.period} value={`${fix.period.toFixed(1)} ${copy.min}`} />
      </dl>
    </aside>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-line/70 pb-1">
      <dt className="text-mist">{label}</dt>
      <dd className="font-num">{value}</dd>
    </div>
  );
}

function hem(value: number, pos: string, neg: string) {
  return `${Math.abs(value).toFixed(2)}° ${value >= 0 ? pos : neg}`;
}

function formatClock(ms: number, locale: string) {
  const utc = new Date(ms).toLocaleString(locale, {
    hour12: false,
    timeZone: "UTC",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return `${utc} UTC`;
}
