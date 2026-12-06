import { useEffect, useRef, type MutableRefObject } from "react";
import { mountGlobe, type GlobeHandle, type SceneStats } from "@/components/globe/mount-globe";
import type { Sat } from "@/lib/starlink/model";

export const CITIES = [
  { lat: 35.68, lon: 139.69 },
  { lat: 39.9, lon: 116.41 },
  { lat: 1.35, lon: 103.82 },
  { lat: 25.2, lon: 55.27 },
  { lat: 51.51, lon: -0.13 },
  { lat: 40.71, lon: -74.01 },
  { lat: 34.05, lon: -118.24 },
  { lat: -33.93, lon: 18.42 },
  { lat: -33.87, lon: 151.21 },
];

export type GlobeApi = {
  appendSats: (batch: Sat[], opts?: { done?: boolean; reserve?: number }) => void;
  replaceSats: (next: Sat[]) => void;
};

export function GlobeView({
  shells,
  showOrbits,
  speed,
  paused,
  selectedId,
  focusToken,
  resetToken,
  onSelect,
  onStats,
  onError,
  bridgeRef,
  cityNames,
  canvasLabel,
  onProgress,
  onReady,
  onPlace,
  activeCity,
}: {
  shells: boolean[];
  showOrbits: boolean;
  speed: number;
  paused: boolean;
  selectedId: number | null;
  focusToken: number;
  resetToken: number;
  onSelect: (id: number | null) => void;
  onStats: (stats: SceneStats) => void;
  onError: (message: string) => void;
  bridgeRef: MutableRefObject<GlobeApi | null>;
  cityNames: string[];
  canvasLabel: string;
  onProgress?: (value: number) => void;
  onReady: () => void;
  onPlace: (index: number) => void;
  activeCity: number | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<GlobeHandle | null>(null);
  const onSelectRef = useRef(onSelect);
  const onStatsRef = useRef(onStats);
  const onErrorRef = useRef(onError);
  const onProgressRef = useRef(onProgress);
  const onReadyRef = useRef(onReady);
  onSelectRef.current = onSelect;
  onStatsRef.current = onStats;
  onErrorRef.current = onError;
  onProgressRef.current = onProgress;
  onReadyRef.current = onReady;

  useEffect(() => {
    const canvas = canvasRef.current;
    const labels = labelsRef.current;
    if (!canvas || !labels) return;
    let handle: GlobeHandle | null = null;
    let cancelled = false;
    const start = window.setTimeout(() => {
      if (cancelled) return;
      handle = mountGlobe(canvas, labels, {
        onSelect: (id) => onSelectRef.current(id),
        onStats: (stats) => onStatsRef.current(stats),
        onError: (message) => onErrorRef.current(message),
        onProgress: (value) => onProgressRef.current?.(value),
        onReady: () => onReadyRef.current(),
      });
      if (cancelled) {
        handle.dispose();
        return;
      }
      handleRef.current = handle;
      bridgeRef.current = {
        appendSats: (batch, opts) => handle?.appendSats(batch, opts),
        replaceSats: (next) => handle?.setSats(next, { orbits: true }),
      };
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(start);
      bridgeRef.current = null;
      handle?.dispose();
      handleRef.current = null;
    };
  }, [bridgeRef]);

  useEffect(() => {
    handleRef.current?.setShells(shells);
  }, [shells]);

  useEffect(() => {
    handleRef.current?.setShowOrbits(showOrbits);
  }, [showOrbits]);

  useEffect(() => {
    handleRef.current?.setSpeed(speed);
  }, [speed]);

  useEffect(() => {
    handleRef.current?.setPaused(paused);
  }, [paused]);

  const seenFocus = useRef(0);
  useEffect(() => {
    const focus = focusToken > 0 && focusToken !== seenFocus.current;
    if (focus) seenFocus.current = focusToken;
    handleRef.current?.selectId(selectedId, focus);
  }, [selectedId, focusToken]);

  useEffect(() => {
    if (resetToken === 0) return;
    handleRef.current?.resetTime();
  }, [resetToken]);

  return (
    <div className="absolute inset-0">
      <canvas ref={canvasRef} className="h-full w-full touch-none" aria-label={canvasLabel} />
      <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden">
        {CITIES.map((city, index) => (
          <div
            key={`${city.lat},${city.lon}`}
            data-lat={city.lat}
            data-lon={city.lon}
            className={`city-label pointer-events-auto absolute top-0 left-0 ${activeCity === index ? "text-accent" : "text-ink"}`}
          >
            <button
              type="button"
              onClick={() => onPlace(index)}
              className="flex min-h-11 items-center gap-1 px-1 text-xs sm:min-h-0 sm:px-0"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-amber" />
              {cityNames[index] ?? ""}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
