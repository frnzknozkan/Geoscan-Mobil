/**
 * Multi-Temporal & Multi-Sensor Satellite Anomaly Stack Engine
 * Uses real CORS-enabled open APIs only:
 *  - Microsoft Planetary Computer STAC + Data API (Sentinel-1 RTC, Sentinel-2 L2A, Landsat 8/9 C2 L2)
 *  - Open-Meteo Historical Weather & Soil Archive
 *
 * Aligns radar (10 m), optical/moisture/radiance (10 m), and thermal (30 m -> 10 m lookup)
 * onto a common 11×11 (110×110 m) UTM grid centered on the selected point.
 */

import proj4 from 'proj4';
import * as GeoTIFF from 'geotiff';
import type {
  AnomalyHotspotCell,
  AnomalyLayerCellStats,
  AnomalyLayerKey,
  AnomalyRecommendation,
  AnomalyStackResult,
  LatLon,
  OpticalPassSample,
  RadarPassSample,
  ThermalPassSample,
  UyduGrid,
  WeatherDaySample,
} from './types';
import { projectToLatLon } from './satellite';

const PC_BASE = 'https://planetarycomputer.microsoft.com/api/';
const DAY_MS = 86400000;
const CELLS = 121;
const CENTER = 60;

export const LAYER_META: Record<AnomalyLayerKey, { label: string; shortLabel: string; unit: string; color: string }> = {
  vv: { label: 'Radar VV Geri Saçılım', shortLabel: 'VV (dB)', unit: 'dB', color: '#38bdf8' },
  vh: { label: 'Radar VH Çapraz Pol.', shortLabel: 'VH (dB)', unit: 'dB', color: '#60a5fa' },
  ndmi: { label: 'Yüzey/Bitki Nemi (NDMI)', shortLabel: 'NDMI', unit: 'ind.', color: '#2dd4bf' },
  ndvi: { label: 'Bitki/Mahsul İzi (NDVI)', shortLabel: 'NDVI', unit: 'ind.', color: '#a3e670' },
  refl: { label: 'Optik Yansıtım / Işın (B04+B08)', shortLabel: 'Yansıtım', unit: 'ref.', color: '#e2e8f0' },
  lst: { label: 'Termal Yüzey Sıcaklığı (LST)', shortLabel: 'LST (°C)', unit: '°C', color: '#f59e0b' },
};

export const ALL_LAYER_KEYS: AnomalyLayerKey[] = ['vv', 'vh', 'ndmi', 'ndvi', 'refl', 'lst'];

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function robustSigma(values: number[], floor = 1e-4): number {
  const med = median(values);
  if (med === null) return floor;
  const absDevs = values.map((v) => Math.abs(v - med));
  const mad = median(absDevs) ?? 0;
  const scaled = 1.4826 * mad;
  if (scaled > floor) return scaled;
  // Fallback to std dev if MAD collapses to 0
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.max(floor, Math.sqrt(variance));
}

export function buildCommonUtmGrid(point: LatLon, step = 10): UyduGrid {
  const [lat, lon] = point;
  const zone = Math.max(1, Math.min(60, Math.floor((lon + 180) / 6) + 1));
  const south = lat < 0;
  const code = (south ? 32700 : 32600) + zone;
  const projection = `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
  const [x, y] = proj4('EPSG:4326', projection, [lon, lat]);
  const cx = Math.floor(x / step) * step;
  const cy = Math.floor(y / step) * step;
  return {
    left: cx - 5 * step,
    top: cy + 6 * step,
    step,
    code,
    projection,
  };
}

export function cellCenterLatLon(grid: UyduGrid, row: number, col: number): LatLon {
  return projectToLatLon(grid.projection, [
    grid.left + (col + 0.5) * grid.step,
    grid.top - (row + 0.5) * grid.step,
  ]);
}

export function cellBoundsLatLon(grid: UyduGrid, row: number, col: number): LatLon[] {
  const x0 = grid.left + col * grid.step;
  const y0 = grid.top - row * grid.step;
  return [
    projectToLatLon(grid.projection, [x0, y0]),
    projectToLatLon(grid.projection, [x0 + grid.step, y0]),
    projectToLatLon(grid.projection, [x0 + grid.step, y0 - grid.step]),
    projectToLatLon(grid.projection, [x0, y0 - grid.step]),
  ];
}

/**
 * Picks up to `maxCount` scenes spread evenly across chronological time,
 * always keeping the earliest and latest scenes for maximum wet/dry contrast.
 */
export function pickEvenlySpacedScenes<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount) return items;
  if (maxCount <= 1) return [items[items.length - 1]];
  const out: T[] = [];
  const used = new Set<number>();
  for (let k = 0; k < maxCount; k++) {
    const idx = Math.round((k * (items.length - 1)) / (maxCount - 1));
    if (!used.has(idx)) {
      used.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

function neighborMedian(grid: (number | null)[], excludeIdx = CENTER): number | null {
  const vals: number[] = [];
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (i !== excludeIdx && v !== null && Number.isFinite(v)) vals.push(v);
  }
  return median(vals);
}

/**
 * Builds per-layer spatial & temporal anomaly statistics on the common 11×11 grid.
 * Pure function: easy to unit test in selfTest.ts.
 */
export function buildLayerStats(
  key: AnomalyLayerKey,
  passes: { date: string; grid: (number | null)[] }[],
  sigmaFloor: number
): AnomalyLayerCellStats {
  const meta = LAYER_META[key];
  const sorted = [...passes].sort((a, b) => a.date.localeCompare(b.date));

  // Center time-series for temporal comparison
  const centerSeries = sorted
    .map((p) => ({ date: p.date, v: p.grid[CENTER] }))
    .filter((x): x is { date: string; v: number } => x.v !== null && Number.isFinite(x.v));

  const latestCenterPass = centerSeries.at(-1) ?? null;
  const pastCenters = centerSeries.slice(0, -1).map((x) => x.v);
  const pastMedianCenter = pastCenters.length ? median(pastCenters) : latestCenterPass ? latestCenterPass.v : null;
  const temporalDelta =
    latestCenterPass && pastMedianCenter !== null && pastCenters.length >= 1
      ? latestCenterPass.v - pastMedianCenter
      : null;
  const centerZScore =
    latestCenterPass && pastMedianCenter !== null && pastCenters.length >= 2
      ? (latestCenterPass.v - pastMedianCenter) / robustSigma(pastCenters, sigmaFloor)
      : null;

  // Latest spatial delta at center
  const latestPassWithCenter = [...sorted].reverse().find((p) => p.grid[CENTER] !== null && Number.isFinite(p.grid[CENTER]));
  const latestNeighborMed = latestPassWithCenter ? neighborMedian(latestPassWithCenter.grid) : null;
  const latestSpatialDelta =
    latestPassWithCenter && latestPassWithCenter.grid[CENTER] !== null && latestNeighborMed !== null
      ? (latestPassWithCenter.grid[CENTER] as number) - latestNeighborMed
      : null;

  // Per-cell spatial deltas across every pass (subtracting pass median to cancel seasonal/rain shifts)
  const deltaSums = new Array<number>(CELLS).fill(0);
  const posCounts = new Array<number>(CELLS).fill(0);
  const negCounts = new Array<number>(CELLS).fill(0);
  const validCounts = new Array<number>(CELLS).fill(0);

  for (const pass of sorted) {
    const valid = pass.grid.filter((v): v is number => v !== null && Number.isFinite(v));
    if (valid.length < 15) continue;
    const passMed = median(valid);
    if (passMed === null) continue;
    for (let i = 0; i < CELLS; i++) {
      const v = pass.grid[i];
      if (v === null || !Number.isFinite(v)) continue;
      const d = v - passMed;
      deltaSums[i] += d;
      validCounts[i] += 1;
      if (d > 0) posCounts[i] += 1;
      else if (d < 0) negCounts[i] += 1;
    }
  }

  const meanDeltaGrid: (number | null)[] = deltaSums.map((sum, i) =>
    validCounts[i] > 0 ? sum / validCounts[i] : null
  );

  // Normalize cell |meanDelta| across the 11×11 chip using robust sigma
  const validMeanDeltas = meanDeltaGrid.filter((v): v is number => v !== null && Number.isFinite(v));
  const spatialScale = robustSigma(validMeanDeltas, sigmaFloor);

  const scoreGrid: (number | null)[] = meanDeltaGrid.map((md, i) => {
    const n = validCounts[i];
    if (md === null || n === 0) return null;
    const absZ = Math.abs(md) / spatialScale;
    // Directional persistence: 1.0 when every pass agrees in sign, 0.5 when random 50/50
    const persistence = Math.max(posCounts[i], negCounts[i]) / n;
    // Combine spatial deviation magnitude with temporal persistence into a 0–100 anomaly index
    const magScore = Math.min(1, absZ / 3.2);
    const persistWeight = 0.45 + 0.55 * persistence;
    return Math.round(Math.max(0, Math.min(100, magScore * persistWeight * 100)));
  });

  return {
    key,
    label: meta.label,
    unit: meta.unit,
    latestDate: latestPassWithCenter?.date ?? latestCenterPass?.date ?? null,
    latestCenter: latestPassWithCenter?.grid[CENTER] ?? null,
    latestNeighborMedian: latestNeighborMed,
    latestSpatialDelta,
    pastMedianCenter,
    temporalDelta,
    centerZScore,
    passCount: sorted.length,
    scoreGrid,
    meanDeltaGrid,
    validCountGrid: validCounts,
    centerAnomalyScore: scoreGrid[CENTER],
  };
}

/**
 * Builds plain-language Turkish field inspection recommendation & physical reason
 * for an anomaly cell based on which sensors agree and their signed mean deltas.
 */
export function buildAnomalyRecommendation(
  cellIndex: number,
  row: number,
  col: number,
  compositeScore: number,
  layers: Record<AnomalyLayerKey, AnomalyLayerCellStats>,
  activeUsed: AnomalyLayerKey[]
): AnomalyRecommendation {
  const isEdgeCell = row === 0 || row === 10 || col === 0 || col === 10;
  const scoreOf = (k: AnomalyLayerKey) => (activeUsed.includes(k) ? layers[k].scoreGrid[cellIndex] ?? 0 : 0);
  const deltaOf = (k: AnomalyLayerKey) => layers[k].meanDeltaGrid[cellIndex];

  const strongLayers = activeUsed.filter((k) => (layers[k].scoreGrid[cellIndex] ?? 0) >= 45);
  const vvScore = scoreOf('vv');
  const vhScore = scoreOf('vh');
  const ndmiScore = scoreOf('ndmi');
  const ndviScore = scoreOf('ndvi');
  const reflScore = scoreOf('refl');
  const lstScore = scoreOf('lst');

  const radarStrong = Math.max(vvScore, vhScore) >= 45;
  const moistureStrong = ndmiScore >= 40;
  const vegStrong = ndviScore >= 40;
  const reflStrong = reflScore >= 45;
  const thermalStrong = lstScore >= 40;

  const vvD = deltaOf('vv');
  const ndmiD = deltaOf('ndmi');
  const ndviD = deltaOf('ndvi');
  const lstD = deltaOf('lst');
  const reflD = deltaOf('refl');

  const parts: string[] = [];
  if (radarStrong && vvD !== null) {
    parts.push(
      vvD > 0
        ? `radar VV çevreye göre ort. +${vvD.toFixed(1)} dB daha yüksek (daha pürüzlü/nemli yüzey veya yapı/taş yansıması)`
        : `radar VV çevreye göre ort. ${vvD.toFixed(1)} dB daha düşük (düz/kuru zemin veya sıkışmış/gölgeli yüzey)`
    );
  }
  if (moistureStrong && ndmiD !== null) {
    parts.push(
      ndmiD > 0
        ? `NDMI nem ort. +${ndmiD.toFixed(3)} yüksek (nem birikimi/zayıf drenaj işareti)`
        : `NDMI nem ort. ${ndmiD.toFixed(3)} düşük (çabuk kuruyan veya ince örtü toprağı)`
    );
  }
  if (vegStrong && ndviD !== null) {
    parts.push(
      ndviD > 0
        ? `bitki örtüsü (NDVI) sürekli daha canlı (+${ndviD.toFixed(3)})`
        : `bitki örtüsü (NDVI) sürekli daha zayıf (${ndviD.toFixed(3)})`
    );
  }
  if (thermalStrong && lstD !== null) {
    parts.push(
      lstD > 0
        ? `yüzey sıcaklığı ort. +${lstD.toFixed(1)} °C daha sıcak`
        : `yüzey sıcaklığı ort. ${lstD.toFixed(1)} °C daha serin`
    );
  }
  if (reflStrong && reflD !== null && !vegStrong) {
    parts.push(
      reflD > 0
        ? `yüzey yansıtımı daha açık (+${reflD.toFixed(3)})`
        : `yüzey yansıtımı daha koyu (${reflD.toFixed(3)})`
    );
  }

  let category = 'Düşük / Normal Fark';
  let action = 'Belirgin anomali yok; öncelikli kazı veya cihaz taraması gerekmez, yalnızca kontrol noktası olarak kullanılabilir.';
  let priority: 'high' | 'medium' | 'low' = 'low';

  if (isEdgeCell && compositeScore >= 40) {
    category = 'Sınır / Kenar Etkisi';
    priority = strongLayers.length >= 4 && compositeScore >= 65 ? 'medium' : 'low';
    action =
      'Bu hücre 110×110 m pencerenin kenarında. Önce HD uyduda ve sahada tarla sınırı, yol, çalı/ağaç gölgesi veya duvar geçişi olup olmadığını doğrulayın; doğal kenar farkı yoksa GPR ile çapraz geçiş yapın.';
  } else if (strongLayers.length >= 3 && compositeScore >= 55) {
    category = 'Çok Sensörlü Kalıcı Anomali';
    priority = 'high';
    action =
      'Öncelikli saha kontrolü: Noktayı GPS ile işaretleyip 10×10 m alanda yüzey çökmesi/renk/ot farkı ve ıslaklık izine bakın; el burgusu veya 200–400 MHz GPR (ya da ERT) ile en az iki dik hat üzerinde doğrulayın.';
  } else if (moistureStrong && ndmiD !== null && ndmiD > 0) {
    category = 'Nem & Drenaj Farkı';
    priority = compositeScore >= 40 ? 'medium' : 'low';
    action =
      'Yağıştan 1–2 gün sonra yüzeyde su birikmesi, çamur veya kirs/sert tabaka kontrolü yapın; el burgusuyla 30–80 cm nem profilini komşu sağlam noktayla kıyaslayın.';
  } else if (moistureStrong && ndmiD !== null && ndmiD < 0) {
    category = 'Kuru / İnce Örtü İzi';
    priority = compositeScore >= 40 ? 'medium' : 'low';
    action =
      'Kurak dönemde çevreye göre daha çabuk kuruyan toprak, taş/moloz dolgusu veya olası alt boşluk üstü örtü olabilir. Yüzey sertliğini ve taş yoğunluğunu kontrol edip şüphe sürerse 250–400 MHz GPR geçin.';
  } else if (thermalStrong && compositeScore >= 38) {
    category = 'Termal Kontrast';
    priority = compositeScore >= 52 ? 'medium' : 'low';
    action =
      'Landsat 30 m/100 m pikselinde sürekli sıcaklık farkı var; çatı/beton/nem veya geniş yüzey değişimi olup olmadığını kontrol edin. Küçük hedef teyidi için gün doğumu sonrası termal drone veya GPR önerilir.';
  } else if (radarStrong && compositeScore >= 38) {
    category = 'Radar / Yüzey Pürüzlülüğü';
    priority = compositeScore >= 52 ? 'medium' : 'low';
    action =
      'Sürekli dB sapması çoğunlukla toprak pürüzlülüğü, taş/yapı kalıntısı, sürüm yönü veya nem farkından gelir. Yüzeyde metal/beton/taş/ot kümesi olmadığını doğruladıktan sonra lokal GPR taraması yapın.';
  } else if (vegStrong && compositeScore >= 35) {
    category = 'Bitki / Mahsul İzi';
    priority = 'low';
    action =
      'Çok yıllı bitki farkı eski hendek, drenaj kanalı, toprak derinliği veya gübre/ekim izi olabilir. Ekim döneminde görsel kontrol ve basit toprak derinlik yoklaması yapın.';
  }

  const reason =
    parts.length > 0
      ? parts.join('; ') + (isEdgeCell ? ' (kenar hücresi uyarısı).' : '.')
      : `Ortam medyanına göre belirgin çoklu sensör ayrışması yok (skor ${compositeScore}/100).`;

  return { priority, category, reason, action, isEdgeCell };
}

/**
 * Overlays active sensor layers onto a single 11×11 composite anomaly score (0–100).
 */
export function computeCompositeStack(
  result: AnomalyStackResult,
  activeLayers: AnomalyLayerKey[]
): { compositeGrid: (number | null)[]; hotspots: AnomalyHotspotCell[]; activeUsed: AnomalyLayerKey[] } {
  const activeUsed = activeLayers.filter((k) => result.layers[k].scoreGrid.some((v) => v !== null));
  const compositeGrid: (number | null)[] = new Array(CELLS).fill(null);
  const hotspots: AnomalyHotspotCell[] = [];

  if (!activeUsed.length) {
    return { compositeGrid, hotspots, activeUsed };
  }

  for (let i = 0; i < CELLS; i++) {
    let weightedSum = 0;
    let count = 0;
    const drivers: { label: string; score: number }[] = [];

    for (const k of activeUsed) {
      const s = result.layers[k].scoreGrid[i];
      if (s === null) continue;
      // Slightly higher weight for 10 m sensors than 30 m Landsat thermal resampled onto 10 m
      const w = k === 'lst' ? 0.75 : 1.0;
      weightedSum += s * w;
      count += w;
      drivers.push({ label: `${LAYER_META[k].shortLabel}: ${s}`, score: s });
    }

    if (count > 0) {
      const score = Math.round(weightedSum / count);
      compositeGrid[i] = score;
      const row = Math.floor(i / 11);
      const col = i % 11;
      const ll = cellCenterLatLon(result.grid, row, col);
      drivers.sort((a, b) => b.score - a.score);
      const recommendation = buildAnomalyRecommendation(i, row, col, score, result.layers, activeUsed);
      hotspots.push({
        index: i,
        row,
        col,
        lat: ll[0],
        lon: ll[1],
        compositeScore: score,
        layerCount: drivers.length,
        drivers: drivers.slice(0, 3).map((d) => d.label),
        recommendation,
      });
    }
  }

  hotspots.sort((a, b) => b.compositeScore - a.compositeScore);
  return { compositeGrid, hotspots, activeUsed };
}

// ---------------- Data Fetchers ----------------

const RETRYABLE_STATUSES = new Set([424, 429, 500, 502, 503, 504]);
const anomalyRunCache = new Map<string, AnomalyStackResult>();

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('İptal edildi'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('İptal edildi'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithRetry(url: string, init: RequestInit, signal: AbortSignal, retries = 2): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal.aborted) throw new Error('İptal edildi');
    try {
      const res = await fetch(url, { ...init, signal });
      if (res.ok) return res;
      if (!RETRYABLE_STATUSES.has(res.status) || attempt === retries) {
        return res;
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (signal.aborted) throw err;
      lastErr = err;
      if (attempt === retries) throw err;
    }
    await sleepWithAbort(650 * (attempt + 1) + attempt * 150, signal);
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchWeatherArchive(
  point: LatLon,
  startDate: string,
  endDate: string,
  signal: AbortSignal
): Promise<WeatherDaySample[]> {
  const params = new URLSearchParams({
    latitude: point[0].toFixed(6),
    longitude: point[1].toFixed(6),
    start_date: startDate,
    end_date: endDate,
    daily: 'precipitation_sum,shortwave_radiation_sum,temperature_2m_mean,soil_moisture_0_to_7cm_mean,soil_temperature_0_to_7cm_mean',
    timezone: 'UTC',
  });
  const res = await fetchWithRetry(`https://archive-api.open-meteo.com/v1/archive?${params}`, {}, signal, 2);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const j = await res.json();
  const d = j?.daily;
  if (!d || !Array.isArray(d.time)) throw new Error('Open-Meteo yanıtı geçersiz.');

  const precip: (number | null)[] = d.precipitation_sum || [];
  const rad: (number | null)[] = d.shortwave_radiation_sum || [];
  const temp: (number | null)[] = d.temperature_2m_mean || [];
  const sm: (number | null)[] = d.soil_moisture_0_to_7cm_mean || [];
  const st: (number | null)[] = d.soil_temperature_0_to_7cm_mean || [];

  return d.time.map((date: string, i: number) => {
    let rain3d: number | null = null;
    const pVals = [precip[i], precip[i - 1], precip[i - 2]].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (pVals.length) rain3d = Number(pVals.reduce((a, b) => a + b, 0).toFixed(1));
    return {
      date,
      precipitationMm: typeof precip[i] === 'number' ? precip[i] : null,
      rain3dMm: rain3d,
      shortwaveMjM2: typeof rad[i] === 'number' ? rad[i] : null,
      temp2mC: typeof temp[i] === 'number' ? temp[i] : null,
      soilMoisture07: typeof sm[i] === 'number' ? sm[i] : null,
      soilTemp07C: typeof st[i] === 'number' ? st[i] : null,
    };
  });
}

function matchWeather(weatherMap: Map<string, WeatherDaySample>, dateStr: string): WeatherDaySample | null {
  return weatherMap.get(dateStr.slice(0, 10)) ?? null;
}

function makeBboxQueryUrl(item: any, assets: string[], grid: UyduGrid): string {
  const crs = `EPSG:${grid.code}`;
  const params = new URLSearchParams({ collection: item.collection, item: item.id });
  for (const a of assets) params.append('assets', a);
  params.set('coord_crs', crs);
  params.set('dst_crs', crs);
  params.set('resampling', 'nearest');
  params.set('return_mask', 'true');
  return `${PC_BASE}data/v1/item/bbox/${[
    grid.left,
    grid.top - 11 * grid.step,
    grid.left + 11 * grid.step,
    grid.top,
  ].join(',')}/11x11.tif?${params}`;
}

async function readTiffBands(url: string, signal: AbortSignal): Promise<number[][]> {
  const res = await fetchWithRetry(url, { credentials: 'omit' }, signal, 2);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const tiff = await GeoTIFF.fromArrayBuffer(buf);
  const img = await tiff.getImage();
  const rasters = await img.readRasters();
  const arr = Array.isArray(rasters) ? rasters : [rasters];
  return arr.map((b) => Array.from(b as ArrayLike<number>));
}

function scaleBandValue(raw: number, asset: any, fallbackScale: number, fallbackOffset: number): number | null {
  if (!Number.isFinite(raw) || raw === 0) return null;
  const meta = asset?.['raster:bands']?.[0];
  const scale = Number.isFinite(meta?.scale) ? meta.scale : fallbackScale;
  const offset = Number.isFinite(meta?.offset) ? meta.offset : fallbackOffset;
  if (meta?.nodata !== undefined && raw === meta.nodata) return null;
  return raw * scale + offset;
}

async function runWithConcurrency<T>(tasks: (() => Promise<T>)[], limit: number): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const i = cursor++;
      try {
        results[i] = { status: 'fulfilled', value: await tasks[i]() };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Splits a multi-year ISO date span into annual chunks so STAC queries never
 * truncate older years when searching 5–10+ year archives.
 */
export function buildYearWindows(startStr: string, endStr: string): string[] {
  const sy = Number(startStr.slice(0, 4));
  const ey = Number(endStr.slice(0, 4));
  if (!Number.isFinite(sy) || !Number.isFinite(ey) || ey <= sy) {
    return [`${startStr}T00:00:00Z/${endStr}T23:59:59Z`];
  }
  const windows: string[] = [];
  for (let y = sy; y <= ey; y++) {
    const a = y === sy ? startStr : `${y}-01-01`;
    const b = y === ey ? endStr : `${y}-12-31`;
    windows.push(`${a}T00:00:00Z/${b}T23:59:59Z`);
  }
  return windows;
}

export interface AnomalyStackOptions {
  point: LatLon;
  windowMonths: number;
  startYear?: number | null;
  endYear?: number | null;
  maxPassesPerSensor: number;
  orbitFilter: 'same' | 'all';
  signal: AbortSignal;
  onProgress: (msg: string) => void;
}

export async function runMultiTemporalAnomalyStack(opts: AnomalyStackOptions): Promise<AnomalyStackResult> {
  const { point, windowMonths, startYear, endYear, maxPassesPerSensor, orbitFilter, signal, onProgress } = opts;
  const [lat, lon] = point;
  const grid = buildCommonUtmGrid(point, 10);

  const now = new Date();
  const nowStr = now.toISOString().slice(0, 10);
  const currentYear = now.getUTCFullYear();

  let startStr: string;
  let endStr: string;
  if (startYear && endYear && startYear >= 2013 && endYear >= startYear) {
    startStr = `${startYear}-01-01`;
    endStr = endYear >= currentYear ? nowStr : `${endYear}-12-31`;
  } else {
    const start = new Date(now.getTime() - windowMonths * 30.4 * DAY_MS);
    startStr = start.toISOString().slice(0, 10);
    endStr = nowStr;
  }

  // Clamp Open-Meteo end date (archive lags ~2 days behind real-time)
  const lagLimit = new Date(now.getTime() - 2 * DAY_MS).toISOString().slice(0, 10);
  const endWeatherStr = endStr > lagLimit ? lagLimit : endStr;
  const yearSpan = Math.max(1, Number(((Date.parse(endStr) - Date.parse(startStr)) / (365.25 * DAY_MS)).toFixed(1)));
  const yearWindows = buildYearWindows(startStr, endStr);

  const d = 0.00001;
  const bbox = [lon - d, lat - d, lon + d, lat + d].join(',');
  const errors: string[] = [];

  // Return deterministic cached result if an identical complete (zero-error) run already succeeded today
  const cacheKey = `${lat.toFixed(6)}|${lon.toFixed(6)}|${startStr}|${endStr}|${maxPassesPerSensor}|${orbitFilter}|${nowStr}`;
  const cached = anomalyRunCache.get(cacheKey);
  if (cached) {
    onProgress('Aynı nokta ve aralık için doğrulanmış analiz sonucu önbellekten yüklendi.');
    return cached;
  }

  onProgress(
    yearWindows.length > 2
      ? `Çok yıllı arşiv (${startStr.slice(0, 4)}–${endStr.slice(0, 4)}, ${yearWindows.length} yıl) ve meteoroloji sorgulanıyor…`
      : 'Tarihsel meteoroloji ve uydu katalogları sorgulanıyor…'
  );

  // Query each year window with retry so older years (2015–2020) are never cut off or randomly dropped
  const searchStacYearBalanced = async (collection: string, perWindowLimit: number) => {
    const chunks = yearWindows.length > 10
      ? pickEvenlySpacedScenes(yearWindows, 10)
      : yearWindows;
    const settledChunks = await runWithConcurrency(
      chunks.map((dt) => async () => {
        const p = new URLSearchParams({ collections: collection, bbox, datetime: dt, limit: String(perWindowLimit) });
        const r = await fetchWithRetry(`${PC_BASE}stac/v1/search?${p}`, { credentials: 'omit' }, signal, 2);
        if (!r.ok) throw new Error(`${collection} (${dt.slice(0, 4)}) HTTP ${r.status}`);
        const j = await r.json();
        return Array.isArray(j?.features) ? j.features : [];
      }),
      3
    );
    const byId = new Map<string, any>();
    for (let i = 0; i < settledChunks.length; i++) {
      const s = settledChunks[i];
      if (s.status === 'fulfilled') {
        for (const f of s.value) {
          if (f?.id && !byId.has(f.id)) byId.set(f.id, f);
        }
      } else {
        errors.push(`${collection} (${chunks[i].slice(0, 4)}): ${String(s.reason?.message || s.reason)}`);
      }
    }
    return [...byId.values()].sort((a, b) => {
      const da = String(a?.properties?.datetime || '');
      const db = String(b?.properties?.datetime || '');
      return da.localeCompare(db) || String(a?.id || '').localeCompare(String(b?.id || ''));
    });
  };

  const perYearLimit = 120;

  const [weatherRes, s1ListRes, s2ListRes, lsListRes] = await Promise.allSettled([
    fetchWeatherArchive(point, startStr, endWeatherStr, signal),
    searchStacYearBalanced('sentinel-1-rtc', perYearLimit),
    searchStacYearBalanced('sentinel-2-l2a', perYearLimit),
    searchStacYearBalanced('landsat-c2-l2', perYearLimit),
  ]);

  const weatherDays: WeatherDaySample[] = weatherRes.status === 'fulfilled' ? weatherRes.value : [];
  if (weatherRes.status === 'rejected') errors.push('Open-Meteo: ' + String(weatherRes.reason?.message || weatherRes.reason));
  const weatherMap = new Map(weatherDays.map((w) => [w.date, w]));

  // ---- 1) Select Sentinel-1 Radar scenes ----
  let s1Items: any[] = s1ListRes.status === 'fulfilled' ? s1ListRes.value : [];
  if (s1ListRes.status === 'rejected') errors.push('Sentinel-1 arama: ' + String(s1ListRes.reason?.message || s1ListRes.reason));
  s1Items = s1Items
    .filter((i) => i?.assets?.vv?.href && i?.assets?.vh?.href && i?.properties?.datetime)
    .sort((a, b) => String(a.properties.datetime).localeCompare(String(b.properties.datetime)));

  const dedupeByDate = (items: any[]) => {
    const byDate = new Map<string, any>();
    for (const item of items) {
      const date = String(item?.properties?.datetime || '').slice(0, 10);
      if (!date) continue;
      const existing = byDate.get(date);
      if (!existing) {
        byDate.set(date, item);
        continue;
      }
      const cNew = typeof item?.properties?.['eo:cloud_cover'] === 'number' ? item.properties['eo:cloud_cover'] : 101;
      const cOld = typeof existing?.properties?.['eo:cloud_cover'] === 'number' ? existing.properties['eo:cloud_cover'] : 101;
      if (cNew < cOld) byDate.set(date, item);
    }
    return [...byDate.values()].sort((a, b) => String(a.properties.datetime).localeCompare(String(b.properties.datetime)));
  };

  let selectedOrbitState: string | null = null;
  if (orbitFilter === 'same' && s1Items.length) {
    // Choose the orbit state with the most passes (preferring latest in tie)
    const counts = new Map<string, number>();
    for (const i of s1Items) {
      const st = String(i.properties?.['sat:orbit_state'] || 'unknown');
      counts.set(st, (counts.get(st) || 0) + 1);
    }
    const latestOrbit = String(s1Items[s1Items.length - 1].properties?.['sat:orbit_state'] || 'unknown');
    selectedOrbitState = [...counts.entries()].sort((a, b) => b[1] - a[1] || (b[0] === latestOrbit ? 1 : -1))[0][0];
    const filtered = s1Items.filter((i) => String(i.properties?.['sat:orbit_state'] || 'unknown') === selectedOrbitState);
    if (filtered.length >= 2) s1Items = filtered;
  }
  const s1Picked = pickEvenlySpacedScenes(dedupeByDate(s1Items), maxPassesPerSensor);

  // ---- 2) Select Sentinel-2 Optical scenes (cloud cover < 35%) ----
  let s2Items: any[] = s2ListRes.status === 'fulfilled' ? s2ListRes.value : [];
  if (s2ListRes.status === 'rejected') errors.push('Sentinel-2 arama: ' + String(s2ListRes.reason?.message || s2ListRes.reason));
  s2Items = s2Items
    .filter((i) => {
      const cc = i?.properties?.['eo:cloud_cover'];
      const hasAssets = ['B04', 'B08', 'B8A', 'B11', 'SCL'].every((k) => i?.assets?.[k]?.href);
      return hasAssets && i?.properties?.datetime && (typeof cc !== 'number' || cc <= 35);
    })
    .sort((a, b) => String(a.properties.datetime).localeCompare(String(b.properties.datetime)));
  const s2Picked = pickEvenlySpacedScenes(dedupeByDate(s2Items), maxPassesPerSensor);

  // ---- 3) Select Landsat 8/9 Thermal+Optical scenes (cloud cover < 40%) ----
  let lsItems: any[] = lsListRes.status === 'fulfilled' ? lsListRes.value : [];
  if (lsListRes.status === 'rejected') errors.push('Landsat arama: ' + String(lsListRes.reason?.message || lsListRes.reason));
  lsItems = lsItems
    .filter((i) => {
      const cc = i?.properties?.['eo:cloud_cover'];
      const isL2SP = /^LC0[89]_L2SP/.test(String(i?.id || ''));
      const hasAssets = ['lwir11', 'red', 'nir08', 'swir16', 'qa_pixel'].every((k) => i?.assets?.[k]?.href);
      return isL2SP && hasAssets && i?.properties?.datetime && (typeof cc !== 'number' || cc <= 40);
    })
    .sort((a, b) => String(a.properties.datetime).localeCompare(String(b.properties.datetime)));
  const lsPicked = pickEvenlySpacedScenes(dedupeByDate(lsItems), maxPassesPerSensor);

  const totalScenes = s1Picked.length + s2Picked.length + lsPicked.length;
  let doneScenes = 0;
  const tick = (label: string) => {
    doneScenes++;
    onProgress(`Uydu kesitleri okunuyor (${doneScenes}/${totalScenes}) · ${label}`);
  };

  // Landsat 30 m grid centered on exact same point (so 11x11 = 330x330 m)
  const lsGrid = buildCommonUtmGrid(point, 30);

  // Build tasks
  const radarPasses: RadarPassSample[] = [];
  const opticalPasses: OpticalPassSample[] = [];
  const thermalPasses: ThermalPassSample[] = [];

  const s1Tasks = s1Picked.map((item) => async () => {
    const date = String(item.properties.datetime).slice(0, 10);
    try {
      const bands = await readTiffBands(makeBboxQueryUrl(item, ['vv', 'vh'], grid), signal);
      if (bands.length < 3 || bands[0].length !== CELLS) throw new Error('Boyut uyuşmazlığı');
      const [vvRaw, vhRaw, mask] = bands;
      const vvGrid = vvRaw.map((v, i) => (mask[i] > 0 && Number.isFinite(v) && v > 0 ? 10 * Math.log10(v) : null));
      const vhGrid = vhRaw.map((v, i) => (mask[i] > 0 && Number.isFinite(v) && v > 0 ? 10 * Math.log10(v) : null));
      const vvValidCount = vvGrid.filter((v) => v !== null).length;
      if (vvValidCount < 20) return;

      const vvMed = neighborMedian(vvGrid);
      const vhMed = neighborMedian(vhGrid);
      const vvC = vvGrid[CENTER];
      const vhC = vhGrid[CENTER];
      const wx = matchWeather(weatherMap, date);
      radarPasses.push({
        id: item.id,
        date,
        orbitState: String(item.properties?.['sat:orbit_state'] || '—'),
        relativeOrbit: typeof item.properties?.['sat:relative_orbit'] === 'number' ? item.properties['sat:relative_orbit'] : null,
        vvCenter: vvC,
        vvNeighborMedian: vvMed,
        vvDelta: vvC !== null && vvMed !== null ? vvC - vvMed : null,
        vhCenter: vhC,
        vhNeighborMedian: vhMed,
        vhDelta: vhC !== null && vhMed !== null ? vhC - vhMed : null,
        vvMinusVhCenter: vvC !== null && vhC !== null ? vvC - vhC : null,
        vvGrid,
        vhGrid,
        rain3dMm: wx?.rain3dMm ?? null,
        soilMoisture: wx?.soilMoisture07 ?? null,
        soilTempC: wx?.soilTemp07C ?? null,
        solarMjM2: wx?.shortwaveMjM2 ?? null,
      });
    } finally {
      tick(`S1 ${date}`);
    }
  });

  const s2Tasks = s2Picked.map((item) => async () => {
    const date = String(item.properties.datetime).slice(0, 10);
    try {
      const bands = await readTiffBands(makeBboxQueryUrl(item, ['B04', 'B08', 'B8A', 'B11', 'SCL'], grid), signal);
      if (bands.length < 6 || bands[0].length !== CELLS) throw new Error('Boyut uyuşmazlığı');
      const [b04Raw, b08Raw, b8aRaw, b11Raw, sclRaw, mask] = bands;

      const ndmiGrid: (number | null)[] = new Array(CELLS).fill(null);
      const ndviGrid: (number | null)[] = new Array(CELLS).fill(null);
      const reflGrid: (number | null)[] = new Array(CELLS).fill(null);
      let validCount = 0;

      for (let i = 0; i < CELLS; i++) {
        const scl = Math.round(sclRaw[i]);
        // Only vegetation (4) or bare soil (5); skip clouds, shadows, snow, water
        if (!(mask[i] > 0) || (scl !== 4 && scl !== 5)) continue;
        const r04 = scaleBandValue(b04Raw[i], item.assets.B04, 0.0001, -0.1);
        const r08 = scaleBandValue(b08Raw[i], item.assets.B08, 0.0001, -0.1);
        const r8a = scaleBandValue(b8aRaw[i], item.assets.B8A, 0.0001, -0.1);
        const r11 = scaleBandValue(b11Raw[i], item.assets.B11, 0.0001, -0.1);
        if (r04 !== null && r08 !== null && r04 >= 0 && r08 >= 0 && r04 + r08 > 0.005) {
          ndviGrid[i] = (r08 - r04) / (r08 + r04);
          reflGrid[i] = (r04 + r08) / 2;
        }
        if (r8a !== null && r11 !== null && r8a >= 0 && r11 >= 0 && r8a + r11 > 0.005) {
          ndmiGrid[i] = (r8a - r11) / (r8a + r11);
        }
        if (ndmiGrid[i] !== null || ndviGrid[i] !== null) validCount++;
      }

      if (validCount < 15) return;
      const ndmiMed = neighborMedian(ndmiGrid);
      const ndviMed = neighborMedian(ndviGrid);
      const reflMed = neighborMedian(reflGrid);
      const wx = matchWeather(weatherMap, date);
      opticalPasses.push({
        id: item.id,
        date,
        cloudCover: Number(item.properties?.['eo:cloud_cover'] ?? 0),
        ndmiCenter: ndmiGrid[CENTER],
        ndmiNeighborMedian: ndmiMed,
        ndmiDelta: ndmiGrid[CENTER] !== null && ndmiMed !== null ? (ndmiGrid[CENTER] as number) - ndmiMed : null,
        ndviCenter: ndviGrid[CENTER],
        ndviNeighborMedian: ndviMed,
        ndviDelta: ndviGrid[CENTER] !== null && ndviMed !== null ? (ndviGrid[CENTER] as number) - ndviMed : null,
        reflCenter: reflGrid[CENTER],
        reflNeighborMedian: reflMed,
        reflDelta: reflGrid[CENTER] !== null && reflMed !== null ? (reflGrid[CENTER] as number) - reflMed : null,
        redCenter: scaleBandValue(b04Raw[CENTER], item.assets.B04, 0.0001, -0.1),
        nirCenter: scaleBandValue(b08Raw[CENTER], item.assets.B08, 0.0001, -0.1),
        swirCenter: scaleBandValue(b11Raw[CENTER], item.assets.B11, 0.0001, -0.1),
        ndmiGrid,
        ndviGrid,
        reflGrid,
        rain3dMm: wx?.rain3dMm ?? null,
        soilMoisture: wx?.soilMoisture07 ?? null,
        soilTempC: wx?.soilTemp07C ?? null,
        solarMjM2: wx?.shortwaveMjM2 ?? null,
      });
    } finally {
      tick(`S2 ${date}`);
    }
  });

  const lsTasks = lsPicked.map((item) => async () => {
    const date = String(item.properties.datetime).slice(0, 10);
    try {
      const bands = await readTiffBands(makeBboxQueryUrl(item, ['lwir11', 'red', 'nir08', 'swir16', 'qa_pixel'], lsGrid), signal);
      if (bands.length < 6 || bands[0].length !== CELLS) throw new Error('Boyut uyuşmazlığı');
      const [lwirRaw, redRaw, nirRaw, swirRaw, qaRaw, mask] = bands;

      const lst30: (number | null)[] = new Array(CELLS).fill(null);
      let validCount = 0;
      for (let i = 0; i < CELLS; i++) {
        const qa = Math.round(qaRaw[i]);
        const v = lwirRaw[i];
        if (!(mask[i] > 0) || !Number.isFinite(v) || v <= 0 || v > 65535) continue;
        if (qa <= 0 || qa > 65535 || (qa & 63) !== 0) continue;
        const c = v * 0.00341802 + 149 - 273.15;
        if (c > -40 && c < 85) {
          lst30[i] = c;
          validCount++;
        }
      }
      if (validCount < 15) return;

      // Resample 30 m Landsat grid onto the exact common 10 m grid via UTM lookup
      const lstGrid10m: (number | null)[] = new Array(CELLS).fill(null);
      for (let r10 = 0; r10 < 11; r10++) {
        for (let c10 = 0; c10 < 11; c10++) {
          const x = grid.left + (c10 + 0.5) * grid.step;
          const y = grid.top - (r10 + 0.5) * grid.step;
          const col30 = Math.floor((x - lsGrid.left) / lsGrid.step);
          const row30 = Math.floor((lsGrid.top - y) / lsGrid.step);
          if (col30 >= 0 && col30 < 11 && row30 >= 0 && row30 < 11) {
            lstGrid10m[r10 * 11 + c10] = lst30[row30 * 11 + col30];
          }
        }
      }

      const redC = scaleBandValue(redRaw[CENTER], item.assets.red, 0.0000275, -0.2);
      const nirC = scaleBandValue(nirRaw[CENTER], item.assets.nir08, 0.0000275, -0.2);
      const swirC = scaleBandValue(swirRaw[CENTER], item.assets.swir16, 0.0000275, -0.2);
      const lsMed = neighborMedian(lst30);
      const lsC = lst30[CENTER];
      const wx = matchWeather(weatherMap, date);

      thermalPasses.push({
        id: item.id,
        date,
        cloudCover: Number(item.properties?.['eo:cloud_cover'] ?? 0),
        lstCenter: lsC,
        lstNeighborMedian: lsMed,
        lstDelta: lsC !== null && lsMed !== null ? lsC - lsMed : null,
        ndmiCenter: nirC !== null && swirC !== null && nirC + swirC > 0.005 ? (nirC - swirC) / (nirC + swirC) : null,
        reflCenter: redC !== null && nirC !== null && redC >= 0 && nirC >= 0 ? (redC + nirC) / 2 : null,
        lstGrid10m,
        rain3dMm: wx?.rain3dMm ?? null,
        soilMoisture: wx?.soilMoisture07 ?? null,
        soilTempC: wx?.soilTemp07C ?? null,
        solarMjM2: wx?.shortwaveMjM2 ?? null,
      });
    } finally {
      tick(`LS ${date}`);
    }
  });

  // Execute with bounded concurrency (3) + retry so transient 503/424 responses stop dropping random scenes
  const settled = await runWithConcurrency([...s1Tasks, ...s2Tasks, ...lsTasks], 3);
  for (const r of settled) {
    if (r.status === 'rejected' && !signal.aborted) {
      errors.push(String(r.reason?.message || r.reason));
    }
  }
  if (signal.aborted) throw new Error('Çok zamanlı analiz iptal edildi veya zaman aşımına uğradı.');

  radarPasses.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  opticalPasses.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  thermalPasses.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const layers: Record<AnomalyLayerKey, AnomalyLayerCellStats> = {
    vv: buildLayerStats('vv', radarPasses.map((p) => ({ date: p.date, grid: p.vvGrid })), 0.3),
    vh: buildLayerStats('vh', radarPasses.map((p) => ({ date: p.date, grid: p.vhGrid })), 0.35),
    ndmi: buildLayerStats('ndmi', opticalPasses.map((p) => ({ date: p.date, grid: p.ndmiGrid })), 0.02),
    ndvi: buildLayerStats('ndvi', opticalPasses.map((p) => ({ date: p.date, grid: p.ndviGrid })), 0.025),
    refl: buildLayerStats('refl', opticalPasses.map((p) => ({ date: p.date, grid: p.reflGrid })), 0.01),
    lst: buildLayerStats('lst', thermalPasses.map((p) => ({ date: p.date, grid: p.lstGrid10m })), 0.3),
  };

  const result: AnomalyStackResult = {
    point,
    grid,
    generatedAt: new Date().toISOString(),
    windowMonths,
    startDate: startStr,
    endDate: endStr,
    yearSpan,
    orbitFilter,
    selectedOrbitState,
    radarPasses,
    opticalPasses,
    thermalPasses,
    weatherDays,
    layers,
    errors: errors.slice(0, 8),
  };

  // Cache only complete runs (zero skipped scenes) so repeating the same query always yields identical numbers
  if (errors.length === 0 && (radarPasses.length > 0 || opticalPasses.length > 0 || thermalPasses.length > 0)) {
    if (anomalyRunCache.size > 12) {
      const oldest = anomalyRunCache.keys().next().value;
      if (oldest) anomalyRunCache.delete(oldest);
    }
    anomalyRunCache.set(cacheKey, result);
  }

  return result;
}
