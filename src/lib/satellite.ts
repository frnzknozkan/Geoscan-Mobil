/**
 * GeoScan Satellite & STAC Module
 * Fixes over GeoScan 0.18:
 *  1) gridFor() safely handles numeric proj:code values without throwing .replace TypeError.
 *  2) dateWindow() validates date strings instead of throwing RangeError: Invalid time value.
 *  3) Uses bundled npm packages (geotiff, proj4, polygon-clipping) — no runtime CDN injection.
 */

import proj4 from 'proj4';
import * as GeoTIFF from 'geotiff';
import polygonClipping from 'polygon-clipping';
import type { LatLon, NdmiCell, NdmiResult, StacRow, UyduGrid, UyduRecord, UyduSummaryBand } from './types';

const PC_BASE = 'https://planetarycomputer.microsoft.com/api/';
const COLLECTIONS = { heat: 'landsat-c2-l2', radar: 'sentinel-1-rtc' } as const;
const ASSETS = { heat: ['lwir11', 'qa_pixel'], radar: ['vv', 'vh'] } as const;
const DAY_MS = 86400000;

export const CAT_PROVIDERS = {
  earth: {
    label: 'Element 84',
    base: 'https://earth-search.aws.element84.com/v1',
    sets: {
      s2: ['sentinel-2-c1-l2a', 'sentinel-2-l2a'],
      s1: ['sentinel-1-grd'],
      landsat: ['landsat-c2-l2'],
      dem: ['cop-dem-glo-30'],
    },
  },
  ms: {
    label: 'Microsoft Planetary Computer',
    base: 'https://planetarycomputer.microsoft.com/api/stac/v1',
    sets: {
      s2: ['sentinel-2-l2a'],
      s1: ['sentinel-1-grd'],
      landsat: ['landsat-c2-l2'],
      dem: ['cop-dem-glo-30'],
    },
  },
} as const;

export const NDMI_COLORS = ['#a34e28', '#e8a34d', '#b7ce66', '#43a5a0', '#235eb7'];

export function ndmiColor(v: number): string {
  return NDMI_COLORS[v < -0.2 ? 0 : v < 0 ? 1 : v < 0.2 ? 2 : v < 0.4 ? 3 : 4];
}

export function cloudCoverVal(item: any): number {
  const v = item?.properties?.['eo:cloud_cover'];
  return typeof v === 'number' && v >= 0 && v <= 100 ? v : 101;
}

function assert(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Error(msg);
}

/** Bug fix: validates ISO date before building datetime window. */
export function buildDateWindow(date: string, nearest: boolean): string {
  const clean = String(date ?? '').trim();
  assert(/^\d{4}-\d{2}-\d{2}$/.test(clean), 'Geçerli YYYY-AA-GG tarihi girin.');
  const start = Date.parse(clean + 'T00:00:00Z');
  assert(Number.isFinite(start), 'Geçersiz tarih değeri.');
  const span = nearest ? 16 * DAY_MS : 0;
  return new Date(start - span).toISOString() + '/' + new Date(start + span + DAY_MS - 1).toISOString();
}

export function summarizeUyduChip(
  kind: 'heat' | 'radar',
  arrays: (ArrayLike<number>)[]
): Record<string, UyduSummaryBand> {
  assert(ASSETS[kind] && arrays.length === 3 && arrays.every((a) => a.length === 121), 'Kesit boyutu hatalı.');
  const [first, second, mask] = arrays;
  const result: Record<string, UyduSummaryBand> = {};
  for (const key of kind === 'heat' ? ['heat'] : ['vv', 'vh']) {
    const raw = key === 'vh' ? second : first;
    const cells: (number | null)[] = Array.from({ length: 121 }, (_, i) => {
      const v = raw[i];
      if (!(mask[i] > 0) || !Number.isFinite(v) || v <= 0) return null;
      if (key !== 'heat') return 10 * Math.log10(v);
      const qa = second[i];
      if (!Number.isInteger(qa) || qa <= 0 || qa > 65535 || (qa & 63) !== 0 || v > 65535) return null;
      return v * 0.00341802 + 149 - 273.15;
    });
    const near = cells.filter((v, i): v is number => v !== null && i !== 60).sort((a, b) => a - b);
    assert(cells[60] !== null, 'Merkez piksel geçersiz veya kalite filtresine takıldı.');
    assert(near.length >= 60, 'Geçerli komşu sayısı 60’ın altında.');
    const mid = near.length / 2;
    result[key] = {
      cells,
      median: (near[Math.floor(mid)] + near[Math.ceil(mid) - 1]) / 2,
      count: near.length,
    };
  }
  return result;
}

/** Bug fix: safely handles both string ("EPSG:32636") and numeric (32636) proj:code. */
export function gridForUyduItem(item: any, point: LatLon): UyduGrid {
  const p = item?.properties || {};
  const rawCode = p['proj:epsg'] ?? p['proj:code'];
  const code =
    typeof rawCode === 'number'
      ? rawCode
      : typeof rawCode === 'string'
        ? Number(rawCode.replace(/^EPSG:/i, ''))
        : NaN;
  const zone = code % 100;
  assert(
    Number.isInteger(code) && [326, 327].includes(Math.floor(code / 100)) && zone >= 1 && zone <= 60,
    'UTM koordinat sistemi doğrulanamadı.'
  );
  const projection = `+proj=utm +zone=${zone}${code >= 32700 ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
  const [step, b, ox, d, dy, oy] = p['proj:transform'] || [];
  const [h, w] = p['proj:shape'] || [];
  const expectedStep = item.collection === COLLECTIONS.heat ? 30 : 10;
  assert(step === expectedStep && dy === -step && b === 0 && d === 0, 'Beklenmeyen piksel ızgarası.');
  const [x, y] = proj4('EPSG:4326', projection, [point[1], point[0]]);
  const col = Math.floor((x - ox) / step);
  const row = Math.floor((oy - y) / step);
  assert(col >= 5 && col + 5 < w && row >= 5 && row + 5 < h, 'Nokta sahne kenarında.');
  return { left: ox + step * (col - 5), top: oy - step * (row - 5), step, code, projection };
}

export function buildUyduQueryURL(item: any, g: UyduGrid): string {
  const kind = item.collection === COLLECTIONS.heat ? 'heat' : 'radar';
  const crs = 'EPSG:' + g.code;
  const params = new URLSearchParams({ collection: item.collection, item: item.id });
  for (const band of ASSETS[kind]) params.append('assets', band);
  params.set('coord_crs', crs);
  params.set('dst_crs', crs);
  params.set('return_mask', 'true');
  return `${PC_BASE}data/v1/item/bbox/${[g.left, g.top - 11 * g.step, g.left + 11 * g.step, g.top].join(',')}/11x11.tif?${params}`;
}

export function selectUyduScenes(features: any[], kind: 'heat' | 'radar', date: string, nearest: boolean): any[] {
  const time = (i: any) => Date.parse(i?.properties?.datetime);
  const day = (i: any) => Math.floor(time(i) / DAY_MS);
  const targetDay = date ? Math.floor(Date.parse(date + 'T00:00:00Z') / DAY_MS) : null;
  const gap = (i: any) => (targetDay !== null && Number.isFinite(targetDay) ? Math.abs(day(i) - targetDay) : 0);

  return (features || [])
    .filter(
      (i) =>
        i?.collection === COLLECTIONS[kind] &&
        Number.isFinite(time(i)) &&
        gap(i) <= (nearest ? 16 : 0) &&
        ASSETS[kind].every((b) => i.assets?.[b]?.href) &&
        (kind !== 'heat' || /^LC0[89]_L2SP/.test(String(i.id || '')))
    )
    .sort((a, b) => gap(a) - gap(b) || time(b) - time(a))
    .slice(0, nearest ? 8 : 4);
}

export function projectToLatLon(projection: string, xy: [number, number]): LatLon {
  const ll = proj4(projection, 'EPSG:4326', xy);
  return [ll[1], ll[0]];
}

export function uyduFootprint(grid: UyduGrid): LatLon[] {
  return [
    [0, 0],
    [11, 0],
    [11, 11],
    [0, 11],
  ].map(([i, j]) => projectToLatLon(grid.projection, [grid.left + i * grid.step, grid.top - j * grid.step]));
}

export function latLonToUyduCell(grid: UyduGrid, lat: number, lon: number): { row: number; col: number; index: number } | null {
  const [x, y] = proj4('EPSG:4326', grid.projection, [lon, lat]);
  const col = Math.floor((x - grid.left) / grid.step);
  const row = Math.floor((grid.top - y) / grid.step);
  if (col < 0 || row < 0 || col > 10 || row > 10) return null;
  return { row, col, index: 11 * row + col };
}

export async function loadUyduMeasurement(
  kind: 'heat' | 'radar',
  point: LatLon,
  date: string,
  signal: AbortSignal,
  nearest: boolean
): Promise<UyduRecord> {
  const [lat, lon] = point;
  const d = 0.00001;
  const params = new URLSearchParams({
    collections: COLLECTIONS[kind],
    bbox: [lon - d, lat - d, lon + d, lat + d].join(','),
    limit: nearest ? '100' : '20',
  });
  if (date) params.set('datetime', buildDateWindow(date, nearest));

  const stacRes = await fetch(`${PC_BASE}stac/v1/search?${params}`, { signal, credentials: 'omit' });
  assert(stacRes.ok, 'Uydu servisi HTTP ' + stacRes.status);
  const catalog = await stacRes.json();
  const scenes = selectUyduScenes(catalog.features, kind, date, nearest);
  assert(scenes.length, nearest ? '16 gün öncesi ve sonrasında uygun çekim yok.' : 'Uygun çekim bulunamadı.');

  let lastErr: unknown = null;
  for (const item of scenes) {
    if (signal.aborted) throw new Error('İptal edildi.');
    try {
      const grid = gridForUyduItem(item, point);
      const dataRes = await fetch(buildUyduQueryURL(item, grid), { signal, credentials: 'omit' });
      assert(dataRes.ok, 'Uydu servisi HTTP ' + dataRes.status);
      const buffer = await dataRes.arrayBuffer();
      const tiff = await GeoTIFF.fromArrayBuffer(buffer);
      const image = await tiff.getImage();
      const [ox, oy] = image.getOrigin();
      const [dx, dy] = image.getResolution();
      assert(
        image.getWidth() === 11 &&
          image.getHeight() === 11 &&
          image.getSamplesPerPixel() === 3 &&
          image.getGeoKeys()?.ProjectedCSTypeGeoKey === grid.code &&
          Math.abs(ox - grid.left) < 0.001 &&
          Math.abs(oy - grid.top) < 0.001 &&
          Math.abs(dx - grid.step) < 0.001 &&
          Math.abs(dy + grid.step) < 0.001,
        'Kesit, kaynak ızgarasıyla eşleşmedi.'
      );
      const rasters = await image.readRasters();
      const bands = (Array.isArray(rasters) ? rasters : [rasters]).map((b) => Array.from(b as ArrayLike<number>));
      return {
        kind,
        grid,
        item,
        requested: date,
        summary: summarizeUyduChip(kind, bands),
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Uydu kesiti okunamadı.');
}

// ---------- Sentinel-2 NDMI 20 m pixel analysis ----------

function ndAssetUrl(asset: any): string {
  let u: string = asset?.href;
  assert(u, 'Uydu bandı eksik');
  if (u.startsWith('s3://')) {
    const parts = u.slice(5).split('/');
    u = `https://${parts.shift()}.s3.amazonaws.com/${parts.join('/')}`;
  }
  assert(u.startsWith('https://'), 'Uygun HTTPS veri adresi yok');
  return u;
}

function ndProj(code: number): string {
  assert(
    Number.isInteger(code) && ((code >= 32601 && code <= 32660) || (code >= 32701 && code <= 32760)),
    'Desteklenmeyen uydu projeksiyonu'
  );
  const south = code >= 32700;
  return `+proj=utm +zone=${code % 100}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`;
}

function ndBand(raw: number, asset: any, item: any): number | null {
  const b = asset?.['raster:bands']?.[0];
  assert(b && Number.isFinite(b.scale) && Number.isFinite(b.offset), 'Yansıtım kalibrasyonu eksik');
  if (raw === 0 || raw === b.nodata || !Number.isFinite(raw)) return null;
  let offset = b.offset;
  if (item.collection === 'sentinel-2-l2a' && item.properties?.['earthsearch:boa_offset_applied'] === true) {
    offset = 0;
  }
  const v = raw * b.scale + offset;
  return v >= 0 && v <= 1.5 ? v : null;
}

function ndPolyArea(r: number[][]): number {
  return (
    Math.abs(
      r.reduce((s, p, i) => {
        const q = r[(i + 1) % r.length];
        return s + (p[0] - r[0][0]) * (q[1] - r[0][1]) - (q[0] - r[0][0]) * (p[1] - r[0][1]);
      }, 0)
    ) / 2
  );
}

function ndMultiArea(m: number[][][][]): number {
  return m.reduce((a, p) => a + ndPolyArea(p[0]) - p.slice(1).reduce((s, r) => s + ndPolyArea(r), 0), 0);
}

export function canAnalyzeNdmi(row: StacRow, family: string, hasRing: boolean): boolean {
  return (
    row.key === 'earth' &&
    family === 's2' &&
    hasRing &&
    ['nir08', 'swir16', 'scl'].every((k) => row.item?.assets?.[k]?.href) &&
    ['nir08', 'swir16'].every((k) => {
      const b = row.item?.assets?.[k]?.['raster:bands']?.[0];
      return Number.isFinite(b?.scale) && Number.isFinite(b?.offset);
    })
  );
}

async function analyzeSingleNdmiScene(item: any, ring: LatLon[], signal: AbortSignal): Promise<NdmiResult> {
  const assets = ['nir08', 'swir16', 'scl'].map((k) => item.assets?.[k]);
  assert(assets.every(Boolean), 'B8A/B11/SCL eksik');

  const images = await Promise.all(
    assets.map(async (a, k) => {
      try {
        const tiff = await GeoTIFF.fromUrl(ndAssetUrl(a), { allowFullFile: false }, signal);
        return await tiff.getImage();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(`${['B8A', 'B11', 'SCL'][k]} bandı açılamadı: ${msg}`);
      }
    })
  );

  const grids = images.map((im) => {
    const g = im.getGeoKeys();
    const o = im.getOrigin();
    const r = im.getResolution();
    const code = g?.ProjectedCSTypeGeoKey;
    assert(typeof code === 'number', 'GeoTIFF projeksiyon anahtarı eksik');
    assert(Math.abs(r[0] - 20) <= 0.01 && Math.abs(r[1] + 20) <= 0.01, 'Beklenen 20 m piksel bulunamadı');
    return { code, x: o[0], y: o[1], w: im.getWidth(), h: im.getHeight() };
  });

  const g = grids[0];
  assert(
    grids.every((q) => q.code === g.code && q.w === g.w && q.h === g.h && Math.abs(q.x - g.x) <= 0.01 && Math.abs(q.y - g.y) <= 0.01),
    'Uydu bantları aynı ızgarada değil'
  );

  const projection = ndProj(g.code);
  const pts = ring.map((p) => proj4('EPSG:4326', projection, [p[1], p[0]]));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const w: [number, number, number, number] = [
    Math.max(0, Math.floor((Math.min(...xs) - g.x) / 20)),
    Math.max(0, Math.floor((g.y - Math.max(...ys)) / 20)),
    Math.min(g.w, Math.ceil((Math.max(...xs) - g.x) / 20)),
    Math.min(g.h, Math.ceil((g.y - Math.min(...ys)) / 20)),
  ];
  const width = w[2] - w[0];
  const height = w[3] - w[1];
  assert(width > 0 && height > 0, 'Görüntü parseli kapsamıyor');
  assert(width * height <= 6000, 'Parsel çok geniş; en çok 6000 piksel kutusu seçin.');

  const parcel: [number, number][][] = [[...pts, pts[0]] as [number, number][]];
  const total = ndPolyArea(pts);
  assert(total > 0, 'Geçersiz parsel');

  const arrays = await Promise.all(
    images.map(async (im) => {
      const r = await im.readRasters({ window: w, samples: [0], interleave: true, signal });
      return r as unknown as ArrayLike<number>;
    })
  );

  const cells: NdmiCell[] = [];
  let covered = 0;
  let weighted = 0;
  let min = Infinity;
  let max = -Infinity;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = row * width + col;
      const scl = arrays[2][i];
      if (scl !== 4 && scl !== 5) continue;
      const a = ndBand(arrays[0][i], assets[0], item);
      const b = ndBand(arrays[1][i], assets[1], item);
      if (a === null || b === null || a + b <= 0) continue;
      const v = (a - b) / (a + b);
      const x = g.x + (w[0] + col) * 20;
      const y = g.y - (w[1] + row) * 20;
      const cell: [number, number][][] = [
        [
          [x, y],
          [x + 20, y],
          [x + 20, y - 20],
          [x, y - 20],
          [x, y],
        ],
      ];
      const clipped = polygonClipping.intersection(parcel, cell);
      if (!clipped.length) continue;
      const ar = ndMultiArea(clipped);
      if (ar < 0.01) continue;
      covered += ar;
      weighted += v * ar;
      min = Math.min(min, v);
      max = Math.max(max, v);
      const shape: LatLon[][][] = clipped.map((poly) =>
        poly.map((r) => r.map((q) => projectToLatLon(projection, [q[0], q[1]])))
      );
      cells.push({ shape, v, scl });
    }
  }

  return {
    cells,
    coverage: Math.min(1, covered / total),
    mean: covered ? weighted / covered : null,
    min,
    max,
    date: item.properties.datetime,
    id: item.id,
    collection: item.collection,
  };
}

async function fetchNdmiCatalog(bbox: number[], start: Date, end: Date, signal: AbortSignal): Promise<any[]> {
  const base = CAT_PROVIDERS.earth.base;
  const datetime =
    start.toISOString().replace(/\.\d{3}Z$/, 'Z') + '/' + end.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const errors: string[] = [];
  let accepted = false;

  for (const collection of ['sentinel-2-c1-l2a', 'sentinel-2-l2a']) {
    const q = new URLSearchParams({ bbox: bbox.join(','), datetime, limit: '30' });
    const search = new URLSearchParams(q);
    search.set('collections', collection);
    const sorted = new URLSearchParams(search);
    sorted.set('sortby', '-properties.datetime');
    const urls = [`${base}/search?${sorted}`, `${base}/search?${search}`, `${base}/collections/${collection}/items?${q}`];

    for (const url of urls) {
      if (signal.aborted) throw new Error('Uydu isteği iptal edildi veya zaman aşımına uğradı');
      try {
        const r = await fetch(url, { signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const d = await r.json();
        if (!Array.isArray(d.features)) throw new Error('Katalog yanıtı geçersiz');
        accepted = true;
        const items = d.features
          .filter(
            (i: any) =>
              i?.properties?.datetime &&
              ['nir08', 'swir16', 'scl'].every((k) => i.assets?.[k]?.href) &&
              ['nir08', 'swir16'].every((k) => {
                const b = i.assets[k]['raster:bands']?.[0];
                return Number.isFinite(b?.scale) && Number.isFinite(b?.offset);
              })
          )
          .sort((a: any, b: any) => String(b.properties.datetime).localeCompare(String(a.properties.datetime)));
        if (items.length) return items;
        break;
      } catch (e) {
        if (signal.aborted) throw e;
        errors.push(`${collection} · ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  if (accepted) throw new Error('Son 60 günde gerekli bantları olan sahne bulunamadı.');
  throw new Error('Katalog: ' + (errors.at(-1) || 'yanıt yok'));
}

export async function runNdmiAnalysis(
  ring: LatLon[],
  chosen: any | null,
  signal: AbortSignal,
  onProgress: (msg: string) => void
): Promise<NdmiResult> {
  const lats = ring.map((p) => p[0]);
  const lons = ring.map((p) => p[1]);
  const bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  const end = new Date();
  const start = new Date(end.getTime() - 60 * DAY_MS);

  onProgress(chosen?.assets ? 'Seçilen Sentinel-2 sahnesi hazırlanıyor…' : 'Son 60 günün Sentinel-2 sahneleri aranıyor…');
  const items = chosen?.assets ? [chosen] : await fetchNdmiCatalog(bbox, start, end, signal);
  if (!chosen) {
    items.sort((a, b) => cloudCoverVal(a) - cloudCoverVal(b) || String(b.properties.datetime).localeCompare(String(a.properties.datetime)));
  }

  let best: NdmiResult | null = null;
  let lastErr = '';
  for (const item of items.slice(0, 8)) {
    if (signal.aborted) break;
    onProgress(`20 m pikseller okunuyor · ${String(item.properties?.datetime || '').slice(0, 10)}…`);
    try {
      const res = await analyzeSingleNdmiScene(item, ring, signal);
      if (!res.cells.length) {
        lastErr = 'Parsel içinde geçerli bitki/toprak pikseli yok (bulut, su, kar veya gölge).';
      } else if (!best || res.coverage > best.coverage) {
        best = res;
      }
      if (res.coverage >= 0.85) {
        best = res;
        break;
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
  }
  if (signal.aborted) throw new Error('Uydu verisi zaman aşımına uğradı veya iptal edildi.');
  if (!best || !best.cells.length) throw new Error('Geçerli bitki/toprak pikseli yok. ' + lastErr);
  return best;
}

// ---------- Dual STAC Catalog Search ----------

export async function searchStacProvider(
  key: 'earth' | 'ms',
  family: 's2' | 's1' | 'landsat' | 'dem',
  bbox: number[],
  datetime: string | null,
  signal: AbortSignal
): Promise<{ key: 'earth' | 'ms'; items: StacRow[]; more: boolean; errors: string[] }> {
  const provider = CAT_PROVIDERS[key];
  const errors: string[] = [];
  let successful = false;

  const fetchJson = async (url: string) => {
    const r = await fetch(url, { signal, headers: { Accept: 'application/geo+json, application/json' } });
    if (!r.ok) {
      const err = new Error('HTTP ' + r.status) as Error & { code?: number };
      err.code = r.status;
      throw err;
    }
    const j = await r.json();
    if (!Array.isArray(j.features)) throw new Error('Geçersiz STAC yanıtı');
    return j;
  };

  for (const c of provider.sets[family]) {
    if (signal.aborted) throw new Error('İptal edildi');
    try {
      const makeUrl = (sorted: boolean) => {
        const p = new URLSearchParams({ collections: c, bbox: bbox.join(','), limit: '20' });
        if (datetime) {
          p.set('datetime', datetime);
          if (sorted) p.set('sortby', '-properties.datetime');
        }
        return `${provider.base}/search?${p}`;
      };
      let j: any;
      try {
        j = await fetchJson(makeUrl(true));
      } catch (e) {
        if (signal.aborted) throw e;
        const code = (e as { code?: number }).code;
        if (!code || ![400, 422].includes(code)) throw e;
        j = await fetchJson(makeUrl(false));
      }
      successful = true;
      const items: StacRow[] = j.features
        .filter((i: any) => typeof i?.id === 'string' && i.assets && (!i.collection || i.collection === c))
        .map((item: any) => ({ key, collection: c, item }));
      if (items.length) {
        return {
          key,
          items,
          more: (j.links || []).some((l: any) => l.rel === 'next'),
          errors,
        };
      }
    } catch (e) {
      if (signal.aborted) throw e;
      errors.push(`${c}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (successful) return { key, items: [], more: false, errors };
  throw new Error(errors.join(' / ') || 'Yanıt alınamadı');
}
