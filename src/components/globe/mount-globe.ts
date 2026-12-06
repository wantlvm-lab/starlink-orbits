import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  SCALE,
  SHELLS,
  buildPlanes,
  circleEci,
  eciToLocal,
  fixOf,
  gmstRad,
  keplerEci,
  sunLocal,
  type Fix,
  type Sat,
  type Vec3,
} from "@/lib/starlink/model";

export type SceneStats = {
  simMs: number;
  planes: number;
  visible: number;
  fix: Fix | null;
};

export type GlobeHandle = {
  setSats: (sats: Sat[], opts?: { orbits?: boolean }) => void;
  appendSats: (batch: Sat[], opts?: { done?: boolean; reserve?: number }) => void;
  setShells: (shells: boolean[]) => void;
  setShowOrbits: (value: boolean) => void;
  setSpeed: (value: number) => void;
  setPaused: (value: boolean) => void;
  resetTime: () => void;
  selectId: (id: number | null, focus?: boolean) => void;
  dispose: () => void;
};

const EARTH_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const EARTH_FRAG = /* glsl */ `
uniform sampler2D dayMap;
uniform sampler2D nightMap;
uniform vec3 sunDir;
uniform vec3 uCamera;
uniform float uHasDay;
uniform float uHasNight;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vWorld;
void main() {
  vec3 n = normalize(vNormalW);
  vec3 sun = normalize(sunDir);
  float ndl = dot(n, sun);
  float day = smoothstep(-0.15, 0.18, ndl);
  vec3 ocean = vec3(0.05, 0.16, 0.30);
  vec3 dayTex = texture2D(dayMap, vUv).rgb;
  vec3 dCol = mix(ocean, dayTex, uHasDay);
  vec3 lights = texture2D(nightMap, vUv).rgb;
  vec3 night = dCol * vec3(0.50, 0.58, 0.74) + lights * 0.85;
  vec3 col = mix(night, dCol, day);
  float term = exp(-48.0 * ndl * ndl);
  col += vec3(1.0, 0.50, 0.20) * term * 0.16;
  vec3 viewDir = normalize(uCamera - vWorld);
  float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 2.2);
  col *= 1.0 - fres * 0.06;
  gl_FragColor = vec4(col, 1.0);
}
`;

const ATMOS_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const ATMOS_FRAG = /* glsl */ `
uniform vec3 sunDir;
uniform vec3 uCamera;
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
  vec3 n = normalize(vNormal);
  vec3 viewDir = normalize(uCamera - vWorld);
  float fres = pow(0.62 - max(dot(n, viewDir), 0.0), 2.2);
  float lit = smoothstep(-0.2, 0.45, dot(n, normalize(sunDir)));
  vec3 col = mix(vec3(0.18, 0.36, 0.62), vec3(0.45, 0.82, 1.0), lit);
  gl_FragColor = vec4(col, clamp(fres, 0.0, 1.0) * (0.42 + 0.58 * lit));
}
`;

const POINT_VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aOn;
varying vec3 vColor;
varying float vOn;
void main() {
  vColor = aColor;
  vOn = aOn;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float depth = max(0.4, -mv.z);
  gl_PointSize = aOn < 0.5 ? 0.0 : clamp(140.0 / depth, 2.0, 8.0);
}
`;

const POINT_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vOn;
void main() {
  if (vOn < 0.5) discard;
  vec2 p = gl_PointCoord - vec2(0.5);
  float d = length(p);
  if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.05, d);
  gl_FragColor = vec4(vColor, a);
}
`;

const HALO_VERT = /* glsl */ `
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = 16.0;
}
`;

const HALO_FRAG = /* glsl */ `
void main() {
  vec2 p = gl_PointCoord - vec2(0.5);
  float d = length(p);
  if (d > 0.5 || d < 0.28) discard;
  float a = smoothstep(0.5, 0.34, d);
  gl_FragColor = vec4(0.97, 0.86, 0.58, a);
}
`;

function lineGeometry(points: Vec3[], close = false) {
  const count = points.length;
  const pairs = close ? count : Math.max(0, count - 1);
  const arr = new Float32Array(pairs * 2 * 3);
  for (let i = 0; i < pairs; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % count]!;
    const o = i * 6;
    arr[o] = a.x;
    arr[o + 1] = a.y;
    arr[o + 2] = a.z;
    arr[o + 3] = b.x;
    arr[o + 4] = b.y;
    arr[o + 5] = b.z;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
  return geo;
}

function localOfEci(p: { x: number; y: number; z: number }): Vec3 {
  return eciToLocal(p, SCALE);
}

const ORBIT_SEG = 80;

function writeOrbit(inc: number, raan: number, aKm: number, dst: Float32Array, offset: number) {
  const cosi = Math.cos(inc);
  const sini = Math.sin(inc);
  const cosO = Math.cos(raan);
  const sinO = Math.sin(raan);
  let px = 0;
  let py = 0;
  let pz = 0;
  for (let i = 0; i <= ORBIT_SEG; i++) {
    const nu = (i / ORBIT_SEG) * Math.PI * 2;
    const xp = aKm * Math.cos(nu);
    const yp = aKm * Math.sin(nu);
    const yi = yp * cosi;
    const x = (xp * cosO - yi * sinO) * SCALE;
    const y = yp * sini * SCALE;
    const z = -(xp * sinO + yi * cosO) * SCALE;
    if (i > 0) {
      dst[offset++] = px;
      dst[offset++] = py;
      dst[offset++] = pz;
      dst[offset++] = x;
      dst[offset++] = y;
      dst[offset++] = z;
    }
    px = x;
    py = y;
    pz = z;
  }
  return offset;
}

export function mountGlobe(
  canvas: HTMLCanvasElement,
  labels: HTMLElement,
  hooks: {
    onSelect: (id: number | null) => void;
    onStats: (stats: SceneStats) => void;
    onError: (message: string) => void;
    onProgress?: (value: number) => void;
    onReady?: () => void;
  },
): GlobeHandle {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });
  } catch {
    hooks.onError("webgl");
    return noop();
  }
  if (!renderer.getContext()) {
    hooks.onError("webgl");
    return noop();
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
  renderer.setClearColor(0x04080e, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  hooks.onProgress?.(24);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 200);
  camera.position.set(1.7, 1.15, 2.55);

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 1.28;
  controls.maxDistance = 8;
  controls.rotateSpeed = 0.7;
  controls.zoomSpeed = 0.7;
  controls.autoRotate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  controls.autoRotateSpeed = 0.35;
  controls.target.set(0, 0, 0);

  const inertial = new THREE.Group();
  scene.add(inertial);

  const sun = new THREE.Vector3(1, 0.2, 0.4);
  const cam = new THREE.Vector3();

  const earthUniforms = {
    dayMap: { value: new THREE.Texture() },
    nightMap: { value: new THREE.Texture() },
    sunDir: { value: sun },
    uCamera: { value: cam },
    uHasDay: { value: 0 },
    uHasNight: { value: 0 },
  };
  const earthMat = new THREE.ShaderMaterial({
    uniforms: earthUniforms,
    vertexShader: EARTH_VERT,
    fragmentShader: EARTH_FRAG,
  });
  earthMat.toneMapped = false;
  const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 40), earthMat);
  scene.add(earth);

  const atmosUniforms = {
    sunDir: { value: sun },
    uCamera: { value: cam },
  };
  const atmosMat = new THREE.ShaderMaterial({
    uniforms: atmosUniforms,
    vertexShader: ATMOS_VERT,
    fragmentShader: ATMOS_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  atmosMat.toneMapped = false;
  const atmos = new THREE.Mesh(new THREE.SphereGeometry(1.07, 64, 48), atmosMat);
  scene.add(atmos);

  scene.add(makeGraticule());
  scene.add(makeStars());

  const loader = new THREE.TextureLoader();
  let dayFailed = false;
  let dayRatio = 0;
  let nightRatio = 0;
  const reportTextures = () => {
    hooks.onProgress?.(Math.round(24 + dayRatio * 56 + nightRatio * 12));
  };
  loader.load(
    "/textures/earth-day.jpg",
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 2;
      earthUniforms.dayMap.value = tex;
      earthUniforms.uHasDay.value = 1;
      dayRatio = 1;
      reportTextures();
    },
    (event) => {
      if (event.total > 0) dayRatio = event.loaded / event.total;
      reportTextures();
    },
    () => {
      dayFailed = true;
    },
  );
  loader.load(
    "/textures/earth-night.jpg",
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 2;
      earthUniforms.nightMap.value = tex;
      earthUniforms.uHasNight.value = 1;
      nightRatio = 1;
      reportTextures();
    },
    (event) => {
      if (event.total > 0) nightRatio = event.loaded / event.total;
      reportTextures();
    },
  );

  const pointGeo = new THREE.BufferGeometry();
  const pointMat = new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: POINT_VERT,
    fragmentShader: POINT_FRAG,
    transparent: true,
    depthWrite: false,
  });
  pointMat.toneMapped = false;
  const points = new THREE.Points(pointGeo, pointMat);
  points.frustumCulled = false;
  inertial.add(points);

  const orbitLines: THREE.LineSegments[] = SHELLS.map((shell) => {
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(shell.color),
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    });
    const line = new THREE.LineSegments(new THREE.BufferGeometry(), mat);
    line.frustumCulled = false;
    inertial.add(line);
    return line;
  });

  const selectedMat = new THREE.LineBasicMaterial({
    color: new THREE.Color("#f4d7a1"),
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const selectedOrbit = new THREE.LineSegments(new THREE.BufferGeometry(), selectedMat);
  selectedOrbit.frustumCulled = false;
  selectedOrbit.visible = false;
  inertial.add(selectedOrbit);

  const haloGeo = new THREE.BufferGeometry();
  haloGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
  const haloMat = new THREE.ShaderMaterial({
    vertexShader: HALO_VERT,
    fragmentShader: HALO_FRAG,
    transparent: true,
    depthWrite: false,
  });
  haloMat.toneMapped = false;
  const halo = new THREE.Points(haloGeo, haloMat);
  halo.frustumCulled = false;
  halo.visible = false;
  inertial.add(halo);

  const cityNodes = Array.from(labels.querySelectorAll<HTMLElement>("[data-lat]")).map((el) => {
    const lat = Number(el.dataset.lat);
    const lon = Number(el.dataset.lon);
    const p = latLonVec(lat, lon, 1.012);
    return { el, pos: p };
  });

  let sats: Sat[] = [];
  let shells = [true, true, true, true];
  let showOrbits = true;
  let speed = 1;
  let paused = false;
  let sim = Date.now();
  let selectedId: number | null = null;
  let disposed = false;
  let orbitFrame = 0;
  let capacity = 0;
  let planes = 0;
  let lastEmit = 0;
  let focus: { t: number; dist: number } | null = null;
  const focusStart = new THREE.Vector3();
  const focusGoal = new THREE.Vector3();
  const focusDir = new THREE.Vector3();
  const focusQuat = new THREE.Quaternion();
  const focusPartial = new THREE.Quaternion();
  const worldSat = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const tmp = new THREE.Vector3();
  let pointerDown = { x: 0, y: 0 };

  const resize = () => {
    const parent = canvas.parentElement;
    const width = parent?.clientWidth || window.innerWidth;
    const height = parent?.clientHeight || window.innerHeight;
    if (width < 2 || height < 2) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  resize();
  const observer = new ResizeObserver(resize);
  if (canvas.parentElement) observer.observe(canvas.parentElement);

  const shellRGB = SHELLS.map((shell) => {
    const color = new THREE.Color(shell.color);
    return [color.r, color.g, color.b];
  });

  const ensurePointCapacity = (needed: number) => {
    if (needed <= capacity) return;
    const next = capacity === 0 ? Math.max(needed, 12288) : Math.max(needed, capacity * 2);
    const pos = new Float32Array(next * 3);
    const col = new Float32Array(next * 3);
    const on = new Float32Array(next);
    if (capacity > 0) {
      pos.set((pointGeo.getAttribute("position") as THREE.BufferAttribute).array as Float32Array);
      col.set((pointGeo.getAttribute("aColor") as THREE.BufferAttribute).array as Float32Array);
      on.set((pointGeo.getAttribute("aOn") as THREE.BufferAttribute).array as Float32Array);
    }
    pointGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    pointGeo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    pointGeo.setAttribute("aOn", new THREE.BufferAttribute(on, 1));
    pointGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2.5);
    capacity = next;
  };

  const paintSlice = (start: number) => {
    const posAttr = pointGeo.getAttribute("position") as THREE.BufferAttribute;
    const colAttr = pointGeo.getAttribute("aColor") as THREE.BufferAttribute;
    const onAttr = pointGeo.getAttribute("aOn") as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const col = colAttr.array as Float32Array;
    const on = onAttr.array as Float32Array;
    for (let i = start; i < sats.length; i++) {
      const sat = sats[i]!;
      const rgb = shellRGB[sat.shell] ?? shellRGB[0]!;
      col[i * 3] = rgb[0]!;
      col[i * 3 + 1] = rgb[1]!;
      col[i * 3 + 2] = rgb[2]!;
      on[i] = shells[sat.shell] ? 1 : 0;
      const eci = keplerEci(sat, sim);
      const p = localOfEci(eci);
      pos[i * 3] = p.x;
      pos[i * 3 + 1] = p.y;
      pos[i * 3 + 2] = p.z;
    }
    const added = sats.length - start;
    if (added > 0) {
      posAttr.addUpdateRange(start * 3, added * 3);
      colAttr.addUpdateRange(start * 3, added * 3);
      onAttr.addUpdateRange(start, added);
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      onAttr.needsUpdate = true;
    }
    pointGeo.setDrawRange(0, sats.length);
  };

  const scheduleOrbits = () => {
    const job = ++orbitFrame;
    const built = buildPlanes(sats);
    planes = built.length;
    const byShell: (typeof built)[] = [[], [], [], []];
    for (const plane of built) byShell[plane.shell]?.push(plane);
    let shell = 0;
    const step = () => {
      if (disposed || job !== orbitFrame) return;
      const group = byShell[shell] ?? [];
      const dst = new Float32Array(Math.max(6, group.length * ORBIT_SEG * 6));
      let offset = 0;
      for (const plane of group) offset = writeOrbit(plane.inc, plane.raan, plane.a, dst, offset);
      const line = orbitLines[shell];
      if (line) {
        line.geometry.dispose();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(offset > 6 ? dst.subarray(0, offset) : new Float32Array(6), 3));
        line.geometry = geo;
        line.visible = showOrbits && shells[shell] !== false && offset > 6;
      }
      shell += 1;
      if (shell < orbitLines.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const rebuild = (withOrbits: boolean) => {
    ensurePointCapacity(Math.max(1, sats.length));
    paintSlice(0);
    if (withOrbits) scheduleOrbits();
    else orbitFrame += 1;
    if (selectedId != null && !sats.some((sat) => sat.id === selectedId)) {
      selectedId = null;
      hooks.onSelect(null);
    }
    refreshSelectionGeometry();
  };

  const applyVisibility = () => {
    const on = pointGeo.getAttribute("aOn") as THREE.BufferAttribute | undefined;
    if (!on) return;
    for (let i = 0; i < sats.length; i++) on.setX(i, shells[sats[i]!.shell] ? 1 : 0);
    on.needsUpdate = true;
    const sat = sats.find((item) => item.id === selectedId);
    const showSelected = Boolean(sat && shells[sat.shell]);
    halo.visible = showSelected;
    selectedOrbit.visible = showOrbits && showSelected;
    orbitLines.forEach((line, index) => {
      line.visible = showOrbits && shells[index] !== false && line.geometry.getAttribute("position")?.count > 2;
    });
  };

  const refreshSelectionGeometry = () => {
    const sat = sats.find((item) => item.id === selectedId) ?? null;
    if (!sat) {
      selectedOrbit.visible = false;
      halo.visible = false;
      return;
    }
    const pts = circleEci(sat.inc, sat.raan, sat.a, 140).map(localOfEci);
    selectedOrbit.geometry.dispose();
    selectedOrbit.geometry = lineGeometry(pts, false);
    selectedOrbit.visible = showOrbits;
    halo.visible = true;
  };

  const placeSat = (sat: Sat, into: THREE.Vector3) => {
    const eci = keplerEci(sat, sim);
    const p = localOfEci(eci);
    into.set(p.x, p.y, p.z);
    return eci;
  };

  const stepPositions = () => {
    const attr = pointGeo.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!attr || sats.length === 0) return;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < sats.length; i++) {
      const eci = keplerEci(sats[i]!, sim);
      const p = localOfEci(eci);
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = p.y;
      arr[i * 3 + 2] = p.z;
    }
    attr.clearUpdateRanges();
    attr.needsUpdate = true;
    const sat = sats.find((item) => item.id === selectedId);
    const hpos = haloGeo.getAttribute("position") as THREE.BufferAttribute;
    if (sat && shells[sat.shell]) {
      placeSat(sat, worldSat);
      hpos.setXYZ(0, worldSat.x, worldSat.y, worldSat.z);
      hpos.needsUpdate = true;
      halo.visible = true;
    } else {
      halo.visible = false;
    }
  };

  const projectLabels = () => {
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    const camN = camera.position.clone().normalize();
    for (const city of cityNodes) {
      tmp.copy(city.pos);
      const front = city.pos.dot(camN) > 0.12;
      tmp.project(camera);
      const x = (tmp.x * 0.5 + 0.5) * width;
      const y = (-tmp.y * 0.5 + 0.5) * height;
      city.el.style.transform = `translate(-50%, -120%) translate(${x}px, ${y}px)`;
      city.el.style.opacity = front && tmp.z < 1 ? "1" : "0";
    }
  };

  let last = performance.now();
  let earthShown = false;
  const loop = (now: number) => {
    if (disposed) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!paused) sim += dt * 1000 * speed;
    const g = gmstRad(sim);
    inertial.rotation.y = -g;
    const sunV = sunLocal(sim);
    sun.set(sunV.x, sunV.y, sunV.z).normalize();
    cam.copy(camera.position);
    stepPositions();
    if (focus && selectedId != null) {
      const sat = sats.find((item) => item.id === selectedId);
      if (!sat) {
        focus = null;
      } else {
        placeSat(sat, focusGoal);
        focusGoal.applyAxisAngle(yAxis, inertial.rotation.y);
        if (focusGoal.lengthSq() < 1e-8) {
          focus = null;
        } else {
          focusGoal.normalize();
          focus.t = Math.min(1, focus.t + dt * 1.35);
          const k = 1 - (1 - focus.t) ** 3;
          focusQuat.setFromUnitVectors(focusStart, focusGoal);
          focusPartial.identity().slerp(focusQuat, k);
          focusDir.copy(focusStart).applyQuaternion(focusPartial);
          const len = focusDir.length() || 1;
          camera.position.copy(focusDir).multiplyScalar(focus.dist / len);
          if (focus.t >= 1) focus = null;
        }
      }
    }
    controls.update();
    projectLabels();
    renderer.render(scene, camera);
    if (!earthShown && (earthUniforms.uHasDay.value === 1 || dayFailed)) {
      earthShown = true;
      hooks.onReady?.();
    }
    if (now - lastEmit > 140) {
      lastEmit = now;
      const sat = sats.find((item) => item.id === selectedId) ?? null;
      let visible = 0;
      for (const item of sats) if (shells[item.shell]) visible += 1;
      hooks.onStats({
        simMs: sim,
        planes,
        visible,
        fix: sat ? fixOf(sat, sim) : null,
      });
    }
    requestAnimationFrame(loop);
  };
  loop(performance.now());

  const pick = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    raycaster.params.Points.threshold = 0.012 * camera.position.length();
    const hits = raycaster.intersectObject(points);
    const earthHits = raycaster.intersectObject(earth);
    const earthDist = earthHits[0]?.distance ?? Infinity;
    let bestId: number | null = null;
    let bestRay = Infinity;
    for (const hit of hits) {
      if (hit.index == null) continue;
      const sat = sats[hit.index];
      if (!sat || !shells[sat.shell]) continue;
      if (hit.distance > earthDist + 0.02) continue;
      const ray = hit.distanceToRay ?? hit.distance;
      if (ray < bestRay) {
        bestRay = ray;
        bestId = sat.id;
      }
    }
    if (bestId == null) return;
    selectedId = bestId;
    refreshSelectionGeometry();
    hooks.onSelect(bestId);
  };

  const onPointerDown = (event: PointerEvent) => {
    pointerDown = { x: event.clientX, y: event.clientY };
    focus = null;
    controls.autoRotate = false;
  };
  const onPointerUp = (event: PointerEvent) => {
    const dx = event.clientX - pointerDown.x;
    const dy = event.clientY - pointerDown.y;
    if (dx * dx + dy * dy > 16) return;
    pick(event);
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);

  return {
    setSats(next, opts) {
      sats = next.slice();
      rebuild(opts?.orbits === true);
    },
    appendSats(batch, opts) {
      if (opts?.reserve) ensurePointCapacity(opts.reserve);
      const start = sats.length;
      for (let i = 0; i < batch.length; i++) sats.push(batch[i]!);
      if (sats.length > 0) ensurePointCapacity(sats.length);
      if (batch.length > 0) paintSlice(start);
      if (opts?.done) scheduleOrbits();
    },
    setShells(next) {
      shells = next;
      applyVisibility();
    },
    setShowOrbits(value) {
      showOrbits = value;
      applyVisibility();
      selectedOrbit.visible = value && selectedId != null;
    },
    setSpeed(value) {
      speed = value;
    },
    setPaused(value) {
      paused = value;
    },
    resetTime() {
      sim = Date.now();
    },
    selectId(id, focusCamera) {
      selectedId = id;
      refreshSelectionGeometry();
      if (id == null || !focusCamera) {
        if (id == null) focus = null;
        return;
      }
      const sat = sats.find((item) => item.id === id);
      if (!sat) return;
      focusStart.copy(camera.position);
      if (focusStart.lengthSq() < 1e-8) return;
      focusStart.normalize();
      focus = {
        t: 0,
        dist: THREE.MathUtils.clamp(camera.position.length(), 1.8, 3.2),
      };
      controls.autoRotate = false;
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointerup", onPointerUp);
      controls.dispose();
      renderer.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose?.();
      });
    },
  };
}

function latLonVec(lat: number, lon: number, radius: number) {
  const p = latLon(lat, lon, radius);
  return new THREE.Vector3(p.x, p.y, p.z);
}

function latLon(latDeg: number, lonDeg: number, radius: number): Vec3 {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cl = Math.cos(lat);
  const xe = cl * Math.cos(lon);
  const ye = cl * Math.sin(lon);
  const ze = Math.sin(lat);
  return { x: xe * radius, y: ze * radius, z: -ye * radius };
}

function makeGraticule() {
  const pts: number[] = [];
  const push = (a: Vec3, b: Vec3) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
  for (const lat of [-60, -30, 0, 30, 60]) {
    const seg = 72;
    for (let i = 0; i < seg; i++) {
      const lon0 = (360 * i) / seg;
      const lon1 = (360 * (i + 1)) / seg;
      push(latLon(lat, lon0, 1.004), latLon(lat, lon1, 1.004));
    }
  }
  for (let lon = 0; lon < 360; lon += 30) {
    const seg = 48;
    for (let i = 0; i < seg; i++) {
      const lat0 = -90 + (180 * i) / seg;
      const lat1 = -90 + (180 * (i + 1)) / seg;
      push(latLon(lat0, lon, 1.004), latLon(lat1, lon, 1.004));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  const mat = new THREE.LineBasicMaterial({
    color: new THREE.Color("#7ec8ff"),
    transparent: true,
    opacity: 0.13,
    depthWrite: false,
  });
  return new THREE.LineSegments(geo, mat);
}

function makeStars() {
  const count = 1400;
  const pos = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
    v.multiplyScalar(28 + Math.random() * 18);
    pos[i * 3] = v.x;
    pos[i * 3 + 1] = v.y;
    pos[i * 3 + 2] = v.z;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: new THREE.Color("#c5d4e6"),
    size: 1.15,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
  });
  const stars = new THREE.Points(geo, mat);
  stars.frustumCulled = false;
  return stars;
}

function noop(): GlobeHandle {
  return {
    setSats() {},
    appendSats() {},
    setShells() {},
    setShowOrbits() {},
    setSpeed() {},
    setPaused() {},
    resetTime() {},
    selectId() {},
    dispose() {},
  };
}
