export type Slim = [
  number,
  string,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export type CatalogPayload = {
  source: "live" | "snapshot";
  fetchedAt: string;
  asOf: string;
  sats: Slim[];
};

export type Sat = {
  id: number;
  name: string;
  epoch: number;
  inc: number;
  raan: number;
  ecc: number;
  argp: number;
  ma: number;
  n: number;
  a: number;
  mm: number;
  shell: number;
};

export type Vec3 = { x: number; y: number; z: number };

export type Fix = {
  id: number;
  name: string;
  lat: number;
  lon: number;
  alt: number;
  speed: number;
  inc: number;
  raan: number;
  period: number;
  shell: number;
};

export type Plane = {
  shell: number;
  inc: number;
  raan: number;
  a: number;
  n: number;
};

export const SHELLS = [
  { id: "i43", label: "43°", hint: "低倾角", color: "#7ec8ff" },
  { id: "i53", label: "53°", hint: "主壳层", color: "#3ddec4" },
  { id: "i70", label: "70°", hint: "中倾角", color: "#e8c27a" },
  { id: "i97", label: "97°", hint: "极轨", color: "#ff8a6a" },
] as const;

const MU = 398600.4418;
export const EARTH_KM = 6371;
export const SCALE = 1 / EARTH_KM;
const TAU = Math.PI * 2;

export function shellOf(incDeg: number): number {
  if (incDeg >= 40 && incDeg < 48) return 0;
  if (incDeg >= 48 && incDeg < 62) return 1;
  if (incDeg >= 62 && incDeg < 85) return 2;
  if (incDeg >= 85) return 3;
  return 1;
}

export function inflate(list: Slim[]): Sat[] {
  const out: Sat[] = [];
  for (const t of list) {
    const mm = t[8];
    if (!(mm > 10 && mm < 20)) continue;
    const n = (mm * TAU) / 86400;
    const a = Math.cbrt(MU / (n * n));
    const alt = a - EARTH_KM;
    if (alt < 160 || alt > 900) continue;
    out.push({
      id: t[0],
      name: t[1],
      epoch: t[2],
      inc: (t[3] * Math.PI) / 180,
      raan: (t[4] * Math.PI) / 180,
      ecc: t[5],
      argp: (t[6] * Math.PI) / 180,
      ma: (t[7] * Math.PI) / 180,
      n,
      a,
      mm,
      shell: shellOf(t[3]),
    });
  }
  return out;
}

export function shellCounts(sats: Sat[]): number[] {
  const counts = [0, 0, 0, 0];
  for (const sat of sats) counts[sat.shell] = (counts[sat.shell] ?? 0) + 1;
  return counts;
}

function wrapTau(angle: number): number {
  const m = angle % TAU;
  return m < 0 ? m + TAU : m;
}

export function keplerEci(sat: Pick<Sat, "epoch" | "ma" | "n" | "ecc" | "a" | "argp" | "inc" | "raan">, tMs: number) {
  const dt = (tMs - sat.epoch) / 1000;
  const e = Math.min(Math.max(sat.ecc, 0), 0.2);
  let mean = wrapTau(sat.ma + sat.n * dt);
  let eccAnom = mean;
  for (let i = 0; i < 6; i++) {
    eccAnom -= (eccAnom - e * Math.sin(eccAnom) - mean) / (1 - e * Math.cos(eccAnom));
  }
  const cosE = Math.cos(eccAnom);
  const sinE = Math.sin(eccAnom);
  const r = sat.a * (1 - e * cosE);
  const nu = Math.atan2(Math.sqrt(1 - e * e) * sinE, cosE - e);
  return perifocal(r, nu, sat.argp, sat.inc, sat.raan);
}

export function circleEci(inc: number, raan: number, a: number, segments: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= segments; i++) {
    const nu = (i / segments) * TAU;
    const p = perifocal(a, nu, 0, inc, raan);
    pts.push(p);
  }
  return pts;
}

function perifocal(r: number, nu: number, argp: number, inc: number, raan: number) {
  const cosw = Math.cos(argp);
  const sinw = Math.sin(argp);
  const xp = r * Math.cos(nu);
  const yp = r * Math.sin(nu);
  const xw = xp * cosw - yp * sinw;
  const yw = xp * sinw + yp * cosw;
  const cosi = Math.cos(inc);
  const sini = Math.sin(inc);
  const xi = xw;
  const yi = yw * cosi;
  const zi = yw * sini;
  const cosO = Math.cos(raan);
  const sinO = Math.sin(raan);
  return {
    x: xi * cosO - yi * sinO,
    y: xi * sinO + yi * cosO,
    z: zi,
    r,
  };
}

export function gmstRad(ms: number): number {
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

export function eciToEcef(p: Vec3, g: number): Vec3 {
  const c = Math.cos(g);
  const s = Math.sin(g);
  return { x: c * p.x + s * p.y, y: -s * p.x + c * p.y, z: p.z };
}

export function eciToLocal(p: Vec3, scale = SCALE): Vec3 {
  return { x: p.x * scale, y: p.z * scale, z: -p.y * scale };
}

export function ecefToLocal(p: Vec3, scale = SCALE): Vec3 {
  return { x: p.x * scale, y: p.z * scale, z: -p.y * scale };
}

export function geodetic(ecef: Vec3) {
  const r = Math.hypot(ecef.x, ecef.y, ecef.z);
  return {
    lat: (Math.asin(ecef.z / r) * 180) / Math.PI,
    lon: (Math.atan2(ecef.y, ecef.x) * 180) / Math.PI,
    alt: r - EARTH_KM,
    r,
  };
}

export function speedKms(r: number, a: number) {
  return Math.sqrt(Math.max(0, MU * (2 / r - 1 / a)));
}

export function llLocal(latDeg: number, lonDeg: number, radius: number): Vec3 {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cl = Math.cos(lat);
  return ecefToLocal(
    { x: cl * Math.cos(lon), y: cl * Math.sin(lon), z: Math.sin(lat) },
    radius,
  );
}

export function sunLocal(ms: number): Vec3 {
  const jd = ms / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = ((280.46 + 0.9856474 * n) * Math.PI) / 180;
  const g = ((357.528 + 0.9856003 * n) * Math.PI) / 180;
  const lambda = L + ((1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * Math.PI) / 180;
  const eps = ((23.439 - 0.0000004 * n) * Math.PI) / 180;
  const eci = {
    x: Math.cos(lambda),
    y: Math.cos(eps) * Math.sin(lambda),
    z: Math.sin(eps) * Math.sin(lambda),
  };
  return ecefToLocal(eciToEcef(eci, gmstRad(ms)), 1);
}

export function fixOf(sat: Sat, tMs: number): Fix {
  const eci = keplerEci(sat, tMs);
  const geo = geodetic(eciToEcef(eci, gmstRad(tMs)));
  return {
    id: sat.id,
    name: sat.name,
    lat: geo.lat,
    lon: geo.lon,
    alt: geo.alt,
    speed: speedKms(eci.r, sat.a),
    inc: (sat.inc * 180) / Math.PI,
    raan: ((((sat.raan * 180) / Math.PI) % 360) + 360) % 360,
    period: 1440 / sat.mm,
    shell: sat.shell,
  };
}

export function buildPlanes(sats: Sat[]): Plane[] {
  const bin = (5 * Math.PI) / 180;
  const groups = new Map<
    string,
    { shell: number; sx: number; sy: number; inc: number; a: number; n: number }
  >();
  for (const sat of sats) {
    const alt = sat.a - EARTH_KM;
    if (alt < 320 || alt > 640) continue;
    const ra = wrapTau(sat.raan);
    const key = `${sat.shell}:${Math.round(ra / bin) % 72}`;
    let group = groups.get(key);
    if (!group) {
      group = { shell: sat.shell, sx: 0, sy: 0, inc: 0, a: 0, n: 0 };
      groups.set(key, group);
    }
    group.sx += Math.cos(sat.raan);
    group.sy += Math.sin(sat.raan);
    group.inc += sat.inc;
    group.a += sat.a;
    group.n += 1;
  }
  const planes: Plane[] = [];
  for (const group of groups.values()) {
    if (group.n < 6) continue;
    planes.push({
      shell: group.shell,
      inc: group.inc / group.n,
      raan: Math.atan2(group.sy, group.sx),
      a: group.a / group.n,
      n: group.n,
    });
  }
  return planes;
}
