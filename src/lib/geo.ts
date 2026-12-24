import type { AssessmentItem, FieldFormData, FieldRecord, LatLon, StoredGeoScanState } from './types';

export const EARTH_R = 6371008.8;
export const DEG2RAD = Math.PI / 180;
export const DEFAULT_CENTER: LatLon = [39.77, 30.52];
export const STORAGE_KEY = 'geoscan01';

export const HD_URL = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const HD_CREDIT =
  'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community · <a href="https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9" target="_blank" rel="noopener">Koşullar / kaynak</a>';
export const SAT_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg';
export const SAT_CREDIT =
  'Sentinel-2 cloudless - <a href="https://s2maps.eu/" target="_blank" rel="noopener">s2maps.eu</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2020)';

export const EMPTY_FORM: FieldFormData = {
  name: '',
  soil: '',
  rock: '',
  slope: '',
  water: '',
  hard: '',
  depth: '',
  crop: '',
  infil: '',
  notes: '',
};

export function fmtTr(x: number, maxDecimals = 1): string {
  if (!Number.isFinite(x)) return '—';
  return x.toLocaleString('tr-TR', { maximumFractionDigits: maxDecimals });
}

export function parseDecimal(text: string): number {
  const s = text.trim().replace(',', '.').replace(/−/g, '-');
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(s) ? Number(s) : NaN;
}

/** Parses standard decimals, Turkish commas, and scientific notation (e.g. 4,18e7 or 4.18×10^7). */
export function parseSciDecimal(text: string): number {
  const cleaned = text
    .trim()
    .replace(/−/g, '-')
    .replace(',', '.')
    .replace(/\s*[×xX*]\s*10\^?\s*/g, 'e');
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned) ? Number(cleaned) : NaN;
}

export function isValidLatLon(lat: number, lon: number, maxLat = 90, strictLon = false): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (Math.abs(lat) > maxLat) return false;
  return strictLon ? Math.abs(lon) < 180 : Math.abs(lon) <= 180;
}

export function haversineDist(a: LatLon, b: LatLon): number {
  const p = (b[0] - a[0]) * DEG2RAD;
  const q = (b[1] - a[1]) * DEG2RAD;
  const h = Math.sin(p / 2) ** 2 + Math.cos(a[0] * DEG2RAD) * Math.cos(b[0] * DEG2RAD) * Math.sin(q / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function offsetLatLon(c: LatLon, eastM: number, northM: number): LatLon {
  const cosLat = Math.max(1e-6, Math.cos(c[0] * DEG2RAD));
  return [c[0] + northM / EARTH_R / DEG2RAD, c[1] + eastM / EARTH_R / DEG2RAD / cosLat];
}

export function polygonArea(v: LatLon[]): number {
  if (v.length < 3) return 0;
  const lat = (v.reduce((a, p) => a + p[0], 0) / v.length) * DEG2RAD;
  const origin = v[0];
  const xy = v.map((p) => [(p[1] - origin[1]) * DEG2RAD * EARTH_R * Math.cos(lat), (p[0] - origin[0]) * DEG2RAD * EARTH_R]);
  return Math.abs(
    xy.reduce((s, p, i) => {
      const q = xy[(i + 1) % xy.length];
      return s + p[0] * q[1] - q[0] * p[1];
    }, 0)
  ) / 2;
}

function segmentsIntersectProperly(a: LatLon, b: LatLon, c: LatLon, d: LatLon): boolean {
  const orient = (p: LatLon, q: LatLon, r: LatLon) => (q[1] - p[1]) * (r[0] - q[0]) - (q[0] - p[0]) * (r[1] - q[1]);
  const onSeg = (p: LatLon, q: LatLon, r: LatLon) =>
    q[0] <= Math.max(p[0], r[0]) + 1e-12 &&
    q[0] >= Math.min(p[0], r[0]) - 1e-12 &&
    q[1] <= Math.max(p[1], r[1]) + 1e-12 &&
    q[1] >= Math.min(p[1], r[1]) - 1e-12;

  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if ((o1 > 1e-13 && o2 < -1e-13 || o1 < -1e-13 && o2 > 1e-13) && (o3 > 1e-13 && o4 < -1e-13 || o3 < -1e-13 && o4 > 1e-13)) {
    return true;
  }
  if (Math.abs(o1) <= 1e-13 && onSeg(a, c, b)) return true;
  if (Math.abs(o2) <= 1e-13 && onSeg(a, d, b)) return true;
  if (Math.abs(o3) <= 1e-13 && onSeg(c, a, d)) return true;
  if (Math.abs(o4) <= 1e-13 && onSeg(c, b, d)) return true;
  return false;
}

/** Detects bowtie / self-intersecting parcel boundaries (bug fix from GeoScan 0.18). */
export function hasSelfIntersection(ring: LatLon[]): boolean {
  const n = ring.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent closing edge
      const c = ring[j];
      const d = ring[(j + 1) % n];
      if (segmentsIntersectProperly(a, b, c, d)) return true;
    }
  }
  return false;
}

export function samePolygon(a: LatLon[], b: LatLon[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  }
  return true;
}

export function insideParcel(p: LatLon, ring: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    const dx = b[1] - a[1];
    const dy = b[0] - a[0];
    const qx = p[1] - a[1];
    const qy = p[0] - a[0];
    const len = Math.hypot(dx, dy);
    if (
      len &&
      Math.abs(dx * qy - dy * qx) <= 1e-11 * len &&
      qx * dx + qy * dy >= -1e-11 * len &&
      qx * dx + qy * dy <= len * len + 1e-11 * len
    ) {
      return true;
    }
    if ((a[0] > p[0]) !== (b[0] > p[0]) && p[1] < ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]) + a[1]) {
      inside = !inside;
    }
  }
  return inside;
}

export function parcelSegments(a: LatLon, b: LatLon, ring: LatLon[] | null): [LatLon, LatLon][] {
  if (!ring) return [[a, b]];
  const dx = b[1] - a[1];
  const dy = b[0] - a[0];
  const len2 = dx * dx + dy * dy;
  if (!len2) return [];
  const ts = [0, 1];
  for (let i = 0; i < ring.length; i++) {
    const c = ring[i];
    const d = ring[(i + 1) % ring.length];
    const ex = d[1] - c[1];
    const ey = d[0] - c[0];
    const qx = c[1] - a[1];
    const qy = c[0] - a[0];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) <= 1e-12 * Math.sqrt(len2) * Math.hypot(ex, ey)) {
      if (Math.abs(qx * dy - qy * dx) <= 1e-11 * Math.sqrt(len2)) {
        for (const v of [c, d]) {
          const t = ((v[1] - a[1]) * dx + (v[0] - a[0]) * dy) / len2;
          if (t > 0 && t < 1) ts.push(t);
        }
      }
      continue;
    }
    const t = (qx * ey - qy * ex) / den;
    const u = (qx * dy - qy * dx) / den;
    if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  const at = (t: number): LatLon => [a[0] + t * dy, a[1] + t * dx];
  const out: [LatLon, LatLon][] = [];
  for (let i = 1; i < ts.length; i++) {
    const l = ts[i - 1];
    const r = ts[i];
    if (r - l > 1e-9 && insideParcel(at((l + r) / 2), ring)) out.push([at(l), at(r)]);
  }
  return out;
}

export function segmentInside(a: LatLon, b: LatLon, ring: LatLon[] | null): boolean {
  if (!ring) return true;
  const parts = parcelSegments(a, b, ring);
  return (
    parts.length > 0 &&
    Math.abs(parts.reduce((v, x) => v + Math.hypot(x[1][0] - x[0][0], x[1][1] - x[0][1]), 0) - Math.hypot(b[0] - a[0], b[1] - a[1])) < 1e-10
  );
}

export function parcelInterior(ring: LatLon[]): LatLon | null {
  const ys = [...new Set(ring.map((p) => p[0]))].sort((a, b) => a - b);
  let best: LatLon | null = null;
  let w = 0;
  for (let i = 1; i < ys.length; i++) {
    const y = (ys[i] + ys[i - 1]) / 2;
    const x: number[] = [];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % ring.length];
      if ((a[0] > y) !== (b[0] > y)) x.push(a[1] + ((y - a[0]) * (b[1] - a[1])) / (b[0] - a[0]));
    }
    x.sort((a, b) => a - b);
    for (let k = 0; k + 1 < x.length; k += 2) {
      if (x[k + 1] - x[k] > w) {
        w = x[k + 1] - x[k];
        best = [y, (x[k] + x[k + 1]) / 2];
      }
    }
  }
  return best;
}

export function parcelGrid(ring: LatLon[] | null, center: LatLon, width: number) {
  if (!ring) {
    const step = width / 9;
    const p: LatLon[] = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        p.push(offsetLatLon(center, (c - 4.5) * step, (4.5 - r) * step));
      }
    }
    return { p, rows: 10, cols: 10, step, mask: p.map(() => true) };
  }
  const lats = ring.map((p) => p[0]);
  const lons = ring.map((p) => p[1]);
  const lat0 = Math.min(...lats);
  const lat1 = Math.max(...lats);
  const lon0 = Math.min(...lons);
  const lon1 = Math.max(...lons);
  const cLat = (lat0 + lat1) / 2;
  const cLon = (lon0 + lon1) / 2;
  const h = (lat1 - lat0) * DEG2RAD * EARTH_R;
  const w = (lon1 - lon0) * DEG2RAD * EARTH_R * Math.cos(cLat * DEG2RAD);
  const step = Math.max(30, Math.max(w, h) / 19);
  const rows = Math.max(1, Math.ceil(h / step));
  const cols = Math.max(1, Math.ceil(w / step));
  const p: LatLon[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      p.push(offsetLatLon([cLat, cLon], (c - (cols - 1) / 2) * step, ((rows - 1) / 2 - r) * step));
    }
  }
  const mask = p.map((q) => insideParcel(q, ring));
  if (!mask.some(Boolean)) {
    const q = parcelInterior(ring);
    if (!q) throw new Error('Parsel geometrisi geçersiz.');
    return { p: [q], rows: 1, cols: 1, step, mask: [true] };
  }
  return { p, rows, cols, step, mask };
}

export function demColor(t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const a = clamped < 0.5 ? [36, 118, 197] : [232, 215, 106];
  const b = clamped < 0.5 ? [232, 215, 106] : [204, 99, 59];
  const f = clamped < 0.5 ? clamped * 2 : (clamped - 0.5) * 2;
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * f)).join(',')})`;
}

/** Validates ISO timestamps with or without timezone suffix (bug fix: avoids appending double Z). */
export function envStampIndex(times: string[], now = Date.now()): number {
  let best = -1;
  let bestTs = -Infinity;
  for (let i = 0; i < times.length; i++) {
    const raw = String(times[i] ?? '').trim();
    if (!raw) continue;
    const hasTz = /Z$|[+-]\d{2}:?\d{2}$/i.test(raw);
    const t = Date.parse(hasTz ? raw : raw + 'Z');
    if (Number.isFinite(t) && t <= now && t > bestTs) {
      best = i;
      bestTs = t;
    }
  }
  return best;
}

/** Sanitizes persisted localStorage payload so corrupted entries cannot crash UI rendering. */
export function sanitizeStoredState(raw: unknown): StoredGeoScanState {
  if (!raw || typeof raw !== 'object') return { records: [], boundary: [] };
  const obj = raw as { records?: unknown; boundary?: unknown };

  const records: FieldRecord[] = Array.isArray(obj.records)
    ? obj.records.filter((r): r is FieldRecord => {
        if (!r || typeof r !== 'object') return false;
        const rec = r as Record<string, unknown>;
        return (
          typeof rec.lat === 'number' &&
          Number.isFinite(rec.lat) &&
          Math.abs(rec.lat) <= 90 &&
          typeof rec.lon === 'number' &&
          Number.isFinite(rec.lon) &&
          Math.abs(rec.lon) <= 180
        );
      }).map((r) => ({
        name: typeof r.name === 'string' ? r.name : '',
        soil: typeof r.soil === 'string' ? r.soil : '',
        rock: typeof r.rock === 'string' ? r.rock : '',
        slope: typeof r.slope === 'string' ? r.slope : '',
        water: typeof r.water === 'string' ? r.water : '',
        hard: typeof r.hard === 'string' ? r.hard : '',
        depth: typeof r.depth === 'string' || typeof r.depth === 'number' ? String(r.depth) : '',
        crop: typeof r.crop === 'string' ? r.crop : '',
        infil: typeof r.infil === 'string' ? r.infil : '',
        notes: typeof r.notes === 'string' ? r.notes : '',
        lat: r.lat,
        lon: r.lon,
        date: typeof r.date === 'string' && Number.isFinite(Date.parse(r.date)) ? r.date : new Date().toISOString(),
      }))
    : [];

  const boundary: LatLon[] = Array.isArray(obj.boundary)
    ? obj.boundary
        .filter((p): p is LatLon => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180)
        .map((p) => [p[0], p[1]])
    : [];

  return { records, boundary: boundary.length >= 3 ? boundary : [] };
}

export function readStoredState(): StoredGeoScanState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { records: [], boundary: [] };
    return sanitizeStoredState(JSON.parse(raw));
  } catch {
    return { records: [], boundary: [] };
  }
}

export function persistState(state: StoredGeoScanState): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function evaluateFieldForm(d: FieldFormData): AssessmentItem[] {
  const wet = ['mid', 'long'].includes(d.water);
  const slow = d.infil === 'slow';
  const hard = ['calc', 'rock', 'unclear'].includes(d.hard);
  const geo = ['marl', 'lime'].includes(d.rock);
  const clay = d.soil === 'clay' || d.rock === 'clay';
  const low = d.slope === 'low';
  const compact = d.hard === 'compact';

  const r: AssessmentItem[] = [];
  if (wet || slow) {
    r.push({
      title: 'Drenaj sorunu',
      level: 'Saha belirtisi var',
      why: [
        wet ? 'Su en az 24 saat kalıyor.' : '',
        slow ? 'Geçirgenlik yavaş.' : '',
        d.crop === 'wet' ? 'Bitki zayıflığı su birikimiyle örtüşüyor.' : '',
      ]
        .filter(Boolean)
        .join(' '),
      next: 'Yağış/sulama miktarı ve suyun çekilme süresini yeniden kaydet.',
    });
  } else {
    r.push({
      title: 'Drenaj sorunu',
      level: d.water === 'none' ? 'Bu gözlemde birikme yok' : 'Veri yetersiz',
      why: 'Tek gözlem tüm mevsimleri temsil etmez.',
      next: 'Yağış sonrası süre ve geçirgenlik gözlemi ekle.',
    });
  }

  if (hard || geo) {
    r.push({
      title: 'Kirs / marn / sığ kaya',
      level: hard ? 'Sert katman gözlendi; türü doğrulanmalı' : 'Bölgesel jeolojik ipucu',
      why: [
        hard ? 'Sert katman bildirildi.' : '',
        geo ? 'Kalkerli veya marnlı ana materyal girildi.' : '',
        d.depth && hard ? `Bildirilen derinlik: ${d.depth} cm.` : '',
        wet ? 'Su birikimi de mevcut; nedensellik kesin değil.' : '',
      ]
        .filter(Boolean)
        .join(' '),
      next: 'Toprak profili ve numune incelemesiyle katmanın bileşimini ve sürekliliğini doğrula.',
    });
  } else {
    r.push({
      title: 'Kirs / marn / sığ kaya',
      level: 'Belirlenemedi',
      why: 'Doğrudan kaya veya kalkerli katman kanıtı yok.',
      next: 'Jeoloji paftası, toprak profili veya burgu gözlemi ekle.',
    });
  }

  if (clay) {
    r.push({
      title: 'Kilce zengin katman',
      level: 'İncelenmeli',
      why: 'Killi bünye veya kilce zengin ana materyal bildirildi.',
      next: 'Farklı derinliklerde tekstür ve geçirgenlik ölçümü.',
    });
  }
  if (compact) {
    r.push({
      title: 'Toprak sıkışması / pulluk tabanı',
      level: 'Saha belirtisi var',
      why: 'Sıkışmış toprak gözlendiği bildirildi.',
      next: 'Benzer nem koşullarında penetrometre ve profil incelemesi.',
    });
  }
  if (low) {
    r.push({
      title: 'Topoğrafik su birikmesi',
      level: 'İncelenmeli',
      why: 'Nokta çukur veya su toplama alanı olarak işaretlendi.',
      next: 'Eğim ve su akış yönlerini arazi ölçümleriyle kontrol et.',
    });
  }
  if (wet) {
    r.push({
      title: 'Taban suyu / sulama etkisi',
      level: 'Alternatif açıklama',
      why: 'Su birikmesi tek başına kirs kanıtı değildir.',
      next: 'Su tablası, sulama ve komşu drenaj koşullarını karşılaştır.',
    });
  }
  return r;
}

export function downloadBlob(filename: string, mime: string, content: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
