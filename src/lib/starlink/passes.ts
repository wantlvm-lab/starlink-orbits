import { EARTH_KM, type Sat } from "@/lib/starlink/model";

export type Pass = {
  id: number;
  name: string;
  shell: number;
  start: number;
  peak: number;
  end: number;
  maxEl: number;
};

export type Observer = {
  x: number;
  y: number;
  z: number;
  r: number;
  lat: number;
};

const MIN_EL = (10 * Math.PI) / 180;
const WINDOW_MS = 4 * 60 * 60 * 1000;
const COARSE_MS = 60 * 1000;
const FINE_MS = 20 * 1000;
const OMEGA = 7.292115e-5;

export function observerAt(latDeg: number, lonDeg: number): Observer {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cl = Math.cos(lat);
  const x = EARTH_KM * cl * Math.cos(lon);
  const y = EARTH_KM * cl * Math.sin(lon);
  const z = EARTH_KM * Math.sin(lat);
  return { x, y, z, r: Math.hypot(x, y, z), lat: latDeg };
}

function gmst0(ms: number) {
  const jd = ms / 86400000 + 2440587.5;
  const t = (jd - 2451545.0) / 36525;
  let deg =
    280.46061837 +
    360.98564736629 * (jd - 2451545.0) +
    0.000387933 * t * t -
    (t * t * t) / 38710000;
  deg = ((deg % 360) + 360) % 360;
  return (deg * Math.PI) / 180;
}

function canReach(sat: Sat, latDeg: number) {
  const reach = ((Math.acos(EARTH_KM / sat.a) * 180) / Math.PI) + 2;
  return Math.abs(latDeg) <= (sat.inc * 180) / Math.PI + reach;
}

function elevation(sat: Sat, tMs: number, g0: number, t0: number, obs: Observer) {
  const dt = (tMs - sat.epoch) / 1000;
  const e = sat.ecc < 0.2 ? sat.ecc : 0.2;
  let mean = sat.ma + sat.n * dt;
  mean = mean % (Math.PI * 2);
  if (mean < 0) mean += Math.PI * 2;
  let ecc = mean;
  for (let i = 0; i < 3; i++) {
    ecc -= (ecc - e * Math.sin(ecc) - mean) / (1 - e * Math.cos(ecc));
  }
  const cosE = Math.cos(ecc);
  const sinE = Math.sin(ecc);
  const r = sat.a * (1 - e * cosE);
  const nu = Math.atan2(Math.sqrt(1 - e * e) * sinE, cosE - e);
  const cosw = Math.cos(sat.argp);
  const sinw = Math.sin(sat.argp);
  const xp = r * Math.cos(nu);
  const yp = r * Math.sin(nu);
  const xw = xp * cosw - yp * sinw;
  const yw = xp * sinw + yp * cosw;
  const cosi = Math.cos(sat.inc);
  const sini = Math.sin(sat.inc);
  const yi = yw * cosi;
  const zi = yw * sini;
  const cosO = Math.cos(sat.raan);
  const sinO = Math.sin(sat.raan);
  const xi = xw * cosO - yi * sinO;
  const yi2 = xw * sinO + yi * cosO;
  const g = g0 + OMEGA * ((tMs - t0) / 1000);
  const cg = Math.cos(g);
  const sg = Math.sin(g);
  const x = cg * xi + sg * yi2 - obs.x;
  const y = -sg * xi + cg * yi2 - obs.y;
  const z = zi - obs.z;
  const range = Math.hypot(x, y, z);
  const sinEl = (x * obs.x + y * obs.y + z * obs.z) / (range * obs.r);
  return Math.asin(sinEl < -1 ? -1 : sinEl > 1 ? 1 : sinEl);
}

function collect(sat: Sat, obs: Observer, g0: number, t0: number, from: number, to: number, into: Pass[]) {
  let start = 0;
  let peak = from;
  let end = 0;
  let maxEl = -1;
  let up = false;
  const begin = Math.max(t0, from);
  const stop = Math.min(t0 + WINDOW_MS, to);
  for (let t = begin; t <= stop; t += FINE_MS) {
    const el = elevation(sat, t, g0, t0, obs);
    if (el >= MIN_EL) {
      if (!up) {
        start = t;
        up = true;
        maxEl = el;
        peak = t;
      } else if (el > maxEl) {
        maxEl = el;
        peak = t;
      }
      end = t;
    } else if (up) {
      into.push({
        id: sat.id,
        name: sat.name,
        shell: sat.shell,
        start,
        peak,
        end,
        maxEl: (maxEl * 180) / Math.PI,
      });
      up = false;
    }
  }
  if (!up || end <= start) return;
  into.push({
    id: sat.id,
    name: sat.name,
    shell: sat.shell,
    start,
    peak,
    end,
    maxEl: (maxEl * 180) / Math.PI,
  });
}

export function overheadCount(sats: Sat[], obs: Observer, tMs = Date.now()) {
  const g0 = gmst0(tMs);
  let count = 0;
  for (let i = 0; i < sats.length; i++) {
    const sat = sats[i]!;
    if (!canReach(sat, obs.lat)) continue;
    if (elevation(sat, tMs, g0, tMs, obs) >= MIN_EL) count += 1;
  }
  return count;
}

export function passesFor(sat: Sat, obs: Observer, t0: number, g0 = gmst0(t0)): Pass[] {
  if (!canReach(sat, obs.lat)) return [];
  const found: Pass[] = [];
  let rise = -1;
  const stop = t0 + WINDOW_MS;
  for (let t = t0; t <= stop; t += COARSE_MS) {
    const el = elevation(sat, t, g0, t0, obs);
    if (el >= MIN_EL) {
      if (rise < 0) rise = t;
    } else if (rise >= 0) {
      collect(sat, obs, g0, t0, rise - COARSE_MS, t + FINE_MS, found);
      rise = -1;
    }
  }
  if (rise >= 0) collect(sat, obs, g0, t0, rise - COARSE_MS, stop, found);
  return found;
}

export function scanPasses(sats: Sat[], from: number, to: number, obs: Observer, t0: number, g0: number, into: Pass[]) {
  const end = Math.min(to, sats.length);
  for (let i = from; i < end; i++) {
    const batch = passesFor(sats[i]!, obs, t0, g0);
    for (let k = 0; k < batch.length; k++) into.push(batch[k]!);
  }
  return end;
}

export { gmst0, WINDOW_MS };
