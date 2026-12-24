/**
 * GeoScan Hydro Engine — Agricultural water, drainage and subsidence pre-screening.
 * Bug fixes over GeoScan 0.18:
 *  1) Sanitizes NaN / non-finite rainMm to default 50 mm instead of poisoning all scores with NaN.
 *  2) Rejects negative gwDepthM (previously negative depth triggered the "< 2 m" bonus!).
 *  3) Includes magnetic anomaly factor in void candidate top_factors when useMag is active
 *     (previously .slice(0, 4) silently dropped the 5th factor).
 */

import type { HydroCandidate, HydroCell, HydroResult, LatLon } from './types';
import { DEG2RAD, EARTH_R, haversineDist } from './geo';

const SOIL_RUNOFF: Record<string, number> = { clay: 0.95, loam: 0.62, sand: 0.25 };
const SOIL_RECHARGE: Record<string, number> = { clay: 0.25, loam: 0.7, sand: 0.9 };
const RUNOFF_BASE: Record<string, number> = { clay: 0.55, loam: 0.35, sand: 0.15 };
const GEO_WATER: Record<string, number> = { alluvial: 0.7, karst: 0.65, general: 0.5, volcanic: 0.45 };
const GEO_VOID: Record<string, number> = { karst: 1.0, alluvial: 0.35, general: 0.25, volcanic: 0.2 };
const DIRS4: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]];
const DIRS8: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]];

export const HYDRO_DISCLAIMER =
  'Olasılıksal ön taramadır; yeraltı suyu, su cebi, boşluk veya drenaj hattı tespiti değildir. Sondaj için VES/ERT ve hidrojeoloji, boşluk/çökme için GPR/ERT, drenaj tasarımı için infiltrasyon testi ve kot ölçümü ile doğrulama gerekir.';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round = (x: number, d: number) => {
  const p = 10 ** d;
  return Math.round((x + Number.EPSILON) * p) / p;
};

function quantile(vals: number[], q: number): number {
  const s = vals.slice().sort((a, b) => a - b);
  if (!s.length) return 0;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function makeHeap() {
  const a: [number, number][] = [];
  const less = (x: [number, number], y: [number, number]) => x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);
  return {
    get size() {
      return a.length;
    },
    push(item: [number, number]) {
      a.push(item);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(a[i], a[p])) break;
        const t = a[i];
        a[i] = a[p];
        a[p] = t;
        i = p;
      }
    },
    pop(): [number, number] {
      const top = a[0];
      const last = a.pop()!;
      if (a.length) {
        a[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < a.length && less(a[l], a[m])) m = l;
          if (r < a.length && less(a[r], a[m])) m = r;
          if (m === i) break;
          const t = a[i];
          a[i] = a[m];
          a[m] = t;
          i = m;
        }
      }
      return top;
    },
  };
}

function priorityFlood(z: number[], rows: number, cols: number): number[] {
  const n = rows * cols;
  const filled = z.slice();
  const visited = new Array<boolean>(n).fill(false);
  const heap = makeHeap();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 || r === rows - 1 || c === 0 || c === cols - 1) {
        const i = r * cols + c;
        visited[i] = true;
        heap.push([filled[i], i]);
      }
    }
  }
  const eps = 1e-3;
  while (heap.size) {
    const [, i] = heap.pop();
    const r = Math.floor(i / cols);
    const c = i % cols;
    for (const [dr, dc] of DIRS4) {
      const rr = r + dr;
      const cc = c + dc;
      if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
        const j = rr * cols + cc;
        if (!visited[j]) {
          visited[j] = true;
          filled[j] = Math.max(z[j], filled[i] + eps);
          heap.push([filled[j], j]);
        }
      }
    }
  }
  return filled;
}

function traceFlowPath(start: number, recv: number[], pts: LatLon[], z: number[]) {
  const pathIdx = [start];
  const seen = new Set([start]);
  let cur = start;
  for (let step = 0; step < 29; step++) {
    const nxt = recv[cur];
    if (nxt < 0 || seen.has(nxt)) break;
    pathIdx.push(nxt);
    seen.add(nxt);
    cur = nxt;
  }
  const coords: LatLon[] = pathIdx.map((k) => [pts[k][0], pts[k][1]]);
  let length = 0;
  for (let k = 0; k + 1 < coords.length; k++) length += haversineDist(coords[k], coords[k + 1]);
  const drop = z[pathIdx[0]] - z[pathIdx[pathIdx.length - 1]];
  return { coords, length, drop, gradient: length > 1 ? (drop / length) * 100 : 0 };
}

function pickCandidates(coreIdx: number[], scores: number[], pts: LatLon[], sepM: number, limit = 5): number[] {
  const ordered = coreIdx.slice().sort((a, b) => scores[b] - scores[a] || a - b);
  const picked: number[] = [];
  for (const i of ordered) {
    if (picked.every((j) => haversineDist(pts[i], pts[j]) >= sepM)) {
      picked.push(i);
      if (picked.length >= limit) break;
    }
  }
  return picked;
}

export interface HydroComputeOptions {
  z: number[];
  pts: LatLon[];
  rows: number;
  cols: number;
  dx: number;
  dy: number;
  core: boolean[];
  soil?: string;
  geology?: string;
  rainMm?: number;
  gwDepthM?: number | null;
  magPoints?: [number, number, number][];
  ring?: boolean;
}

export function computeHydro(opts: HydroComputeOptions): HydroResult {
  const z = Array.from(opts.z, Number);
  const pts: LatLon[] = opts.pts.map((p) => [Number(p[0]), Number(p[1])]);
  const rows = Number(opts.rows);
  const cols = Number(opts.cols);
  const n = rows * cols;
  const dx = Number(opts.dx);
  const dy = Number(opts.dy);
  const coreMask = Array.from(opts.core, Boolean);

  if (rows < 3 || cols < 3 || z.length !== n || pts.length !== n || coreMask.length !== n) {
    throw new Error('DEM ızgarası boyutları tutarsız.');
  }
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx <= 0 || dy <= 0) {
    throw new Error('Izgara adımı pozitif olmalı.');
  }
  if (!z.every(Number.isFinite)) {
    throw new Error('DEM yüksekliklerinde geçersiz değer var.');
  }

  const coreIdx: number[] = [];
  for (let i = 0; i < n; i++) if (coreMask[i]) coreIdx.push(i);
  if (coreIdx.length < 16) {
    throw new Error('Analiz edilecek alan DEM çözünürlüğüne göre çok küçük (en az 16 iç ızgara noktası gerekli).');
  }

  const soil = opts.soil && Object.prototype.hasOwnProperty.call(SOIL_RUNOFF, opts.soil) ? opts.soil : 'loam';
  const geology = opts.geology && Object.prototype.hasOwnProperty.call(GEO_WATER, opts.geology) ? opts.geology : 'general';

  // BUG FIX #1: guard against NaN rainMm before clamping
  const rawRain = Number(opts.rainMm);
  const rainMm = Number.isFinite(rawRain) ? clamp(rawRain, 0, 300) : 50;

  // BUG FIX #2: reject negative or non-finite groundwater depth
  const gwDepth = opts.gwDepthM === null || opts.gwDepthM === undefined ? null : Number(opts.gwDepthM);
  if (gwDepth !== null && (!Number.isFinite(gwDepth) || gwDepth < 0 || gwDepth > 500)) {
    throw new Error('Yeraltı suyu derinliği 0–500 m arasında geçerli bir sayı olmalı.');
  }

  const magPoints: [number, number, number][] = [];
  for (const m of opts.magPoints || []) {
    const lon = Number(m[0]);
    const lat = Number(m[1]);
    const delta = Number(m[2]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && Number.isFinite(delta)) {
      magPoints.push([lon, lat, delta]);
    }
  }
  const useMag = magPoints.length > 0;

  const filled = priorityFlood(z, rows, cols);
  const depDepth = new Array<number>(n);
  for (let i = 0; i < n; i++) depDepth[i] = Math.max(0, filled[i] - z[i]);

  const recv = new Array<number>(n).fill(-1);
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      const i = r * cols + c;
      let bestDrop = 0;
      for (const [dr, dc] of DIRS8) {
        const j = (r + dr) * cols + (c + dc);
        const dist = Math.hypot(dc * dx, dr * dy);
        const drop = (filled[i] - filled[j]) / dist;
        if (drop > bestDrop) {
          bestDrop = drop;
          recv[i] = j;
        }
      }
    }
  }

  const acc = new Array<number>(n).fill(1);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => filled[b] - filled[a] || a - b);
  for (const i of order) {
    const j = recv[i];
    if (j >= 0) acc[j] += acc[i];
  }

  const slopePct = new Array<number>(n);
  const twi = new Array<number>(n);
  const relief = new Array<number>(n);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const r0 = Math.max(0, r - 1);
      const r1 = Math.min(rows - 1, r + 1);
      const c0 = Math.max(0, c - 1);
      const c1 = Math.min(cols - 1, c + 1);
      const dzdx = (z[r * cols + c1] - z[r * cols + c0]) / ((c1 - c0) * dx);
      const dzdy = (z[r1 * cols + c] - z[r0 * cols + c]) / ((r1 - r0) * dy);
      const st = Math.hypot(dzdx, dzdy);
      slopePct[i] = st * 100;
      twi[i] = Math.log(Math.max(0.05, acc[i] * Math.min(dx, dy)) / Math.max(0.005, st));
      let s = 0;
      let cnt = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
            s += z[rr * cols + cc];
            cnt++;
          }
        }
      }
      relief[i] = z[i] - s / cnt;
    }
  }

  const twiVals = coreIdx.map((i) => twi[i]);
  const twiP10 = quantile(twiVals, 0.1);
  const twiP90 = quantile(twiVals, 0.9);
  const twiSpan = Math.max(1e-6, twiP90 - twiP10);
  const maxAccCore = Math.max(...coreIdx.map((i) => acc[i]));
  const logAccDen = Math.log(Math.max(2, maxAccCore));
  const cellArea = dx * dy;

  const twiN = new Array<number>(n);
  const flowN = new Array<number>(n);
  const depN = new Array<number>(n);
  const lowSlopeN = new Array<number>(n);
  const concavityN = new Array<number>(n);
  const slopeSuit = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    twiN[i] = clamp((twi[i] - twiP10) / twiSpan, 0, 1);
    flowN[i] = acc[i] <= 1 ? 0 : clamp(Math.log(acc[i]) / logAccDen, 0, 1);
    depN[i] = clamp(depDepth[i] / 1.5, 0, 1);
    lowSlopeN[i] = 1 - clamp(slopePct[i] / 8, 0, 1);
    concavityN[i] = clamp(-relief[i] / 0.75, 0, 1);
    slopeSuit[i] = 1 - clamp(Math.abs(slopePct[i] - 3.5) / 12, 0, 1);
  }

  const magN = new Array<number>(n).fill(0);
  if (useMag) {
    const radius = Math.max(150, Math.min(dx, dy) * 4);
    let centerLat = 0;
    for (const i of coreIdx) centerLat += pts[i][0];
    centerLat /= coreIdx.length;
    const latScale = 111320;
    const lonScale = 111320 * Math.cos(centerLat * DEG2RAD);
    const localMag = new Array<number>(n).fill(0);
    for (const i of coreIdx) {
      const lat = pts[i][0];
      const lon = pts[i][1];
      let wsum = 0;
      let accm = 0;
      for (const [mlon, mlat, mdelta] of magPoints) {
        const ex = (mlon - lon) * lonScale;
        const ey = (mlat - lat) * latScale;
        if (Math.abs(ex) > radius * 3 || Math.abs(ey) > radius * 3) continue;
        const d2 = ex * ex + ey * ey;
        if (d2 <= (3 * radius) ** 2) {
          const w = 1 / (1 + d2 / (radius * radius));
          wsum += w;
          accm += w * Math.abs(mdelta);
        }
      }
      localMag[i] = wsum > 0 ? accm / wsum : 0;
    }
    const magScale = quantile(coreIdx.map((i) => localMag[i]), 0.9);
    if (magScale > 1e-9) {
      for (let i = 0; i < n; i++) magN[i] = clamp(localMag[i] / magScale, 0, 1);
    }
  }

  const soilRunoff = SOIL_RUNOFF[soil];
  const soilRecharge = SOIL_RECHARGE[soil];
  const runoffBase = RUNOFF_BASE[soil];
  const geoWater = GEO_WATER[geology];
  const geoVoid = GEO_VOID[geology];
  const rainFactor = clamp(0.65 + 0.7 * (rainMm / 100), 0.5, 1.6);
  const gwAdj = gwDepth === null ? 0 : gwDepth < 2 ? 10 : gwDepth < 6 ? 4 : gwDepth > 12 ? -5 : 0;

  const drainRisk = new Array<number>(n);
  const waterScore = new Array<number>(n);
  const voidScore = new Array<number>(n);
  const runoffM3 = new Array<number>(n);
  const waterWeightParts: [number, number, string][][] = [];
  const voidWeightParts: [number, number, string][][] = [];

  for (let i = 0; i < n; i++) {
    const base = 0.28 * twiN[i] + 0.22 * flowN[i] + 0.22 * depN[i] + 0.13 * lowSlopeN[i] + 0.15 * concavityN[i];
    drainRisk[i] = clamp(100 * base * (0.5 + 0.7 * soilRunoff) * rainFactor + gwAdj, 0, 100);

    const ww: [number, number, string][] = [
      [0.3, flowN[i], 'Yukarı havza su toplama katkısı'],
      [0.25, twiN[i], 'Akış yakınsaması / topografik nem'],
      [0.2, soilRecharge, 'Toprak infiltrasyon uygunluğu'],
      [0.15, slopeSuit[i], 'Eğim ve sızma süresi uygunluğu'],
      [0.05, geoWater, 'Jeoloji bağlamı (kullanıcı seçimi)'],
    ];
    if (useMag) ww.push([0.05, magN[i], 'Manyetik anomali bağlamı (zayıf kanıt)']);
    const wsum = ww.reduce((s, x) => s + x[0], 0);
    waterScore[i] = (100 * ww.reduce((s, x) => s + x[0] * x[1], 0)) / wsum;

    const vw: [number, number, string][] = [
      [0.4, depN[i], 'Kapalı çukurluk dolma derinliği'],
      [0.25, concavityN[i], 'Yerel içbükeylik / çukurluk'],
      [0.2, flowN[i], 'Çukura odaklanan yüzey akışı'],
      [0.1, geoVoid, 'Çökme/dolin bağlamı (kullanıcı seçimi)'],
    ];
    if (useMag) vw.push([0.05, magN[i], 'Manyetik anomali bağlamı (zayıf kanıt)']);
    const vsum = vw.reduce((s, x) => s + x[0], 0);
    voidScore[i] = (100 * vw.reduce((s, x) => s + x[0] * x[1], 0)) / vsum;

    const rc = clamp(runoffBase + 0.008 * (slopePct[i] - 2), 0.05, 0.85);
    runoffM3[i] = acc[i] * cellArea * (rainMm / 1000) * rc;

    waterWeightParts.push(ww);
    voidWeightParts.push(vw);
  }

  const depSeen = new Array<boolean>(n).fill(false);
  let basinCount = 0;
  for (let start = 0; start < n; start++) {
    if (depSeen[start] || depDepth[start] <= 0.05) continue;
    depSeen[start] = true;
    const q = [start];
    let touchesCore = false;
    while (q.length) {
      const u = q.shift()!;
      if (coreMask[u]) touchesCore = true;
      const r = Math.floor(u / cols);
      const c = u % cols;
      for (const [dr, dc] of DIRS4) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
          const j = rr * cols + cc;
          if (!depSeen[j] && depDepth[j] > 0.05) {
            depSeen[j] = true;
            q.push(j);
          }
        }
      }
    }
    if (touchesCore) basinCount++;
  }

  const sepM = clamp(Math.min(dx, dy) * 2.5, 60, 300);
  const wPicks = pickCandidates(coreIdx, waterScore, pts, sepM);
  const dPicks = pickCandidates(coreIdx, drainRisk, pts, sepM);
  const vPicks = pickCandidates(coreIdx, voidScore, pts, sepM);
  const topLabels = (pairs: [number, number, string][]) =>
    pairs
      .slice()
      .sort((a, b) => b[0] * b[1] - a[0] * a[1])
      .map((x) => x[2])
      .slice(0, 2);

  const baseCandidate = (
    i: number,
    category: 'water' | 'drainage' | 'void',
    code: string,
    label: string,
    score: number,
    factors: string[],
    action: string
  ): HydroCandidate => ({
    code,
    category,
    label,
    index: i,
    lat: pts[i][0],
    lon: pts[i][1],
    score: round(score, 2),
    drainage_risk: round(drainRisk[i], 2),
    water_score: round(waterScore[i], 2),
    void_score: round(voidScore[i], 2),
    elevation_m: round(z[i], 2),
    slope_pct: round(slopePct[i], 2),
    twi: round(twi[i], 2),
    depression_depth_m: round(depDepth[i], 3),
    upslope_area_ha: round((acc[i] * cellArea) / 10000, 3),
    storm_runoff_m3: round(runoffM3[i], 1),
    top_factors: factors,
    action,
  });

  const waterCands = wPicks.map((i, k) => {
    const s = waterScore[i];
    const label = s >= 65 ? 'Öncelikli VES/ERT araştırma hattı adayı' : s >= 45 ? 'İkincil araştırma adayı' : 'Düşük öncelikli aday';
    return baseCandidate(
      i,
      'water',
      `S${k + 1}`,
      label,
      s,
      topLabels(waterWeightParts[i]),
      'Sondaj yeri kararı değildir. Önce hidrojeoloji haritası, komşu kuyu kayıtları ve VES/ERT (jeoelektrik) ölçümü; gerekiyorsa ruhsatlı araştırma sondajı planlanmalı.'
    );
  });

  const drainCands = dPicks.map((i, k) => {
    const s = drainRisk[i];
    const path = traceFlowPath(i, recv, pts, z);
    const label = s >= 60 ? 'Yüksek su birikme / drenaj riski' : s >= 40 ? 'Orta drenaj riski' : 'Düşük-orta drenaj riski';
    let action: string;
    if (s >= 60) {
      action =
        soil === 'clay'
          ? 'Killi/ağır toprakta yüzey akışını yönlendiren oluk ve menfez çıkış kotlarını kontrol et; çift halkalı infiltrasyon testi ve gerekiyorsa drenaj borusu (alt drenaj) fizibilitesi için kot ölçümü yaptır.'
          : 'Doğal akış yolunu kesen tarla seti, teras, yol veya menfez darlığını yerinde kontrol et; yüzey drenaj hattı eğimini arazi kotlarıyla doğrula.';
    } else {
      action = 'Yağış sonrası saha gözlemi ve yerel eğim kontrolü ile izle; kesin drenaj projesi için kot ve permeabilite ölçümü gerekir.';
    }
    if (gwDepth !== null && gwDepth < 2) {
      action += ' Bilinen sığ yeraltı suyu (<2 m) su basması ve kök boğulması riskini artırır.';
    }
    const c = baseCandidate(
      i,
      'drainage',
      `D${k + 1}`,
      label,
      s,
      topLabels([
        [0.28, twiN[i], 'Topografik nem indeksi'],
        [0.22, flowN[i], 'Akış birikimi'],
        [0.22, depN[i], 'Kapalı çukurluk'],
        [0.13, lowSlopeN[i], 'Düşük eğimde yavaş drenaj'],
        [0.15, concavityN[i], 'Yerel içbükeylik / çukurluk'],
      ]),
      action
    );
    c.natural_flow_path = path.coords.map((p) => [round(p[0], 7), round(p[1], 7)]);
    c.flow_path_length_m = round(path.length, 1);
    c.flow_path_drop_m = round(path.drop, 2);
    c.flow_path_gradient_pct = round(path.gradient, 2);
    return c;
  });

  // BUG FIX #3: do NOT slice off the 5th (magnetic) factor when useMag is true
  const voidCands = vPicks.map((i, k) => {
    const s = voidScore[i];
    const label = s >= 65 ? 'Yüksek çukurluk/çökme ön uyarısı' : s >= 45 ? 'Orta çukurluk uyarısı' : 'Düşük çukurluk sinyali';
    return baseCandidate(
      i,
      'void',
      `B${k + 1}`,
      label,
      s,
      topLabels(voidWeightParts[i]),
      'Bu skor yeraltı boşluğunu kanıtlamaz; yalnızca yüzey çukurluğu ve çökmeye duyarlı bağlamı gösterir. Makineyle kazımadan veya ağır ekipmanla yaklaşmadan önce alanı işaretle, GPR (yer radarı) ve/veya ERT ile doğrulama yap.'
    );
  });

  const corePoints = coreIdx.length;
  const cells: HydroCell[] = coreIdx.map((i) => ({
    index: i,
    lat: round(pts[i][0], 7),
    lon: round(pts[i][1], 7),
    drainage_risk: round(drainRisk[i], 2),
    water_score: round(waterScore[i], 2),
    void_score: round(voidScore[i], 2),
    elevation_m: round(z[i], 2),
    slope_pct: round(slopePct[i], 2),
    twi: round(twi[i], 2),
    depression_depth_m: round(depDepth[i], 3),
    upslope_area_ha: round((acc[i] * cellArea) / 10000, 3),
    storm_runoff_m3: round(runoffM3[i], 1),
  }));

  return {
    version: '0.18-fixed',
    disclaimer: HYDRO_DISCLAIMER,
    stats: {
      core_points: corePoints,
      grid_rows: rows,
      grid_cols: cols,
      step_x_m: round(dx, 1),
      step_y_m: round(dy, 1),
      elev_min_m: round(Math.min(...coreIdx.map((i) => z[i])), 1),
      elev_max_m: round(Math.max(...coreIdx.map((i) => z[i])), 1),
      closed_basin_count: basinCount,
      max_depression_depth_m: round(Math.max(...coreIdx.map((i) => depDepth[i])), 2),
      mean_drainage_risk: round(coreIdx.reduce((s, i) => s + drainRisk[i], 0) / corePoints, 1),
      high_drainage_share_pct: round((100 * coreIdx.filter((i) => drainRisk[i] >= 60).length) / corePoints, 1),
      max_water_score: round(Math.max(...coreIdx.map((i) => waterScore[i])), 1),
      max_void_score: round(Math.max(...coreIdx.map((i) => voidScore[i])), 1),
      magnetic_used: useMag,
      mag_point_count: magPoints.length,
      soil,
      geology,
      rain_mm: rainMm,
      gw_depth_m: gwDepth,
      ring: Boolean(opts.ring),
    },
    candidates: { water: waterCands, drainage: drainCands, void: voidCands },
    cells,
  };
}
