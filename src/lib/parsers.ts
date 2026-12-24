/**
 * Local LiDAR (.las / .csv / .xyz / .txt) and GeoScan Field magnetic GeoJSON parsers.
 * Bug fix over GeoScan 0.18:
 *  - Supports Turkish decimal commas in CSV/XYZ when fields are delimited by semicolon (;) or tab.
 *  - Validates GPR speed against speed of light (0.299792458 m/ns).
 */

import proj4 from 'proj4';
import type { LidarPoint, MagneticFeature } from './types';

function projectPoint(x: number, y: number, crs: string): [number, number] {
  if (crs === '4326') return [y, x];
  const zone = Number(crs.slice(-2));
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) {
    throw new Error('Desteklenmeyen UTM bölgesi.');
  }
  const south = crs.startsWith('327');
  const p = proj4(`+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`, 'EPSG:4326', [x, y]);
  return [p[1], p[0]];
}

function makeLidarPoint(x: number, y: number, z: number, c: number | null, crs: string): LidarPoint | null {
  if (![x, y, z].every(Number.isFinite)) return null;
  const [lat, lon] = projectPoint(x, y, crs);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) >= 180) return null;
  return { lat, lon, z, c: c !== null && Number.isInteger(c) && c >= 0 && c <= 255 ? c : null };
}

export function parseLAS(buffer: ArrayBuffer, crs: string): LidarPoint[] {
  const d = new DataView(buffer);
  const n = d.byteLength;
  if (n < 227 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== 'LASF') {
    throw new Error('Geçerli LAS başlığı yok.');
  }
  const major = d.getUint8(24);
  const minor = d.getUint8(25);
  const header = d.getUint16(94, true);
  const offset = d.getUint32(96, true);
  const raw = d.getUint8(104);
  const fmt = raw & 63;
  const len = d.getUint16(105, true);
  const minLens = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67];
  if (major !== 1 || minor > 4 || header < 227 || offset < header || offset > n || fmt > 10 || len < minLens[fmt]) {
    throw new Error('Desteklenmeyen veya bozuk LAS başlığı.');
  }
  if (raw & 192) {
    throw new Error('Sıkıştırılmış LAZ desteklenmiyor; önce LAS veya CSV olarak dönüştür.');
  }
  let count = d.getUint32(107, true);
  if (minor === 4 && header >= 375 && n >= 375) {
    const ext = Number(d.getBigUint64(247, true));
    if (ext) count = ext;
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > (n - offset) / len || count > 1000000) {
    throw new Error('LAS nokta sayısı geçersiz veya 1 milyon sınırını aşıyor.');
  }
  const sc = [131, 139, 147].map((i) => d.getFloat64(i, true));
  const off = [155, 163, 171].map((i) => d.getFloat64(i, true));
  if (!sc.every((v) => Number.isFinite(v) && v > 0) || !off.every(Number.isFinite)) {
    throw new Error('LAS ölçek bilgileri geçersiz.');
  }
  const out: LidarPoint[] = [];
  for (let i = 0; i < count; i++) {
    const k = offset + i * len;
    const xyz = [0, 1, 2].map((j) => d.getInt32(k + j * 4, true) * sc[j] + off[j]);
    const c = fmt < 6 ? d.getUint8(k + 15) & 31 : d.getUint8(k + 16);
    const withheld = fmt < 6 ? d.getUint8(k + 15) & 128 : d.getUint8(k + 15) & 4;
    if (withheld) continue;
    const p = makeLidarPoint(xyz[0], xyz[1], xyz[2], c, crs);
    if (p) out.push(p);
  }
  return out;
}

export function parseCSV(text: string, crs: string): LidarPoint[] {
  const rows = text
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .filter((r) => r.trim() && !r.trim().startsWith('#'));
  if (!rows.length) return [];
  if (rows.length > 1000001) throw new Error('En fazla 1 milyon satır yüklenebilir.');

  // Bug fix: detect semicolon/tab delimiter first so Turkish decimal commas stay intact
  const sample = rows[0];
  const usesSemicolon = sample.includes(';');
  const usesTab = !usesSemicolon && sample.includes('\t');
  const splitRow = (r: string) =>
    usesSemicolon ? r.trim().split(';').map((s) => s.trim()) : usesTab ? r.trim().split('\t').map((s) => s.trim()) : r.trim().split(/[,\s]+/);
  const toNum = (token: string | undefined) => {
    if (!token) return NaN;
    const normalized = usesSemicolon || usesTab ? token.replace(',', '.') : token;
    return Number(normalized);
  };

  const first = splitRow(sample);
  const names = first.map((s) => s.toLowerCase());
  const hasHeader = first.some((v) => !Number.isFinite(toNum(v)));
  let idx = [0, 1, 2, 3];
  if (hasHeader) {
    const find = (a: string[]) => names.findIndex((v) => a.includes(v));
    idx = [
      find(['x', 'lon', 'longitude', 'boylam', 'easting']),
      find(['y', 'lat', 'latitude', 'enlem', 'northing']),
      find(['z', 'elevation', 'elevation_m', 'height', 'yukseklik']),
      find(['class', 'classification', 'sinif']),
    ];
    if (idx.slice(0, 3).some((i) => i < 0)) {
      throw new Error('CSV sütunları x,y,z veya lon,lat,z olmalı.');
    }
    rows.shift();
  }

  const out: LidarPoint[] = [];
  for (const r of rows) {
    const v = splitRow(r);
    const x = idx[0] >= 0 ? toNum(v[idx[0]]) : NaN;
    const y = idx[1] >= 0 ? toNum(v[idx[1]]) : NaN;
    const z = idx[2] >= 0 ? toNum(v[idx[2]]) : NaN;
    const cRaw = idx[3] >= 0 ? toNum(v[idx[3]]) : NaN;
    const p = makeLidarPoint(x, y, z, Number.isFinite(cRaw) ? cRaw : null, crs);
    if (p) out.push(p);
  }
  return out;
}

export function parseMagneticGeoJSON(text: string): { valid: MagneticFeature[]; skipped: number } {
  const d = JSON.parse(text);
  if (d?.type !== 'FeatureCollection' || !Array.isArray(d.features)) {
    throw new Error('GeoJSON FeatureCollection gerekli.');
  }
  if (d.features.length > 10000) {
    throw new Error('En fazla 10.000 nokta yüklenebilir.');
  }
  const valid: MagneticFeature[] = [];
  for (const f of d.features) {
    const c = f?.geometry?.coordinates;
    const p = f?.properties;
    const ok =
      f?.type === 'Feature' &&
      f?.geometry?.type === 'Point' &&
      Array.isArray(c) &&
      c.length >= 2 &&
      Number.isFinite(c[0]) &&
      Math.abs(c[0]) <= 180 &&
      Number.isFinite(c[1]) &&
      Math.abs(c[1]) <= 90 &&
      p?.kind === 'magnetic_field_measurement' &&
      Number.isFinite(p.delta_uT) &&
      Number.isFinite(p.field_uT) &&
      Number.isFinite(p.gps_accuracy_m) &&
      p.gps_accuracy_m >= 0;
    if (ok) valid.push(f as MagneticFeature);
  }
  if (!valid.length) {
    throw new Error('Geçerli GPS ve manyetik ölçüm içeren nokta yok.');
  }
  return { valid, skipped: d.features.length - valid.length };
}

export function computeGprDepth(timeNs: number, speedMPerNs: number): { depthM: number; formatted: string } {
  if (!Number.isFinite(timeNs) || timeNs <= 0) {
    throw new Error('Pozitif bir gidiş dönüş süresi girin.');
  }
  if (!Number.isFinite(speedMPerNs) || speedMPerNs <= 0 || speedMPerNs > 0.299792458) {
    throw new Error('Hızı kontrol edin. Birim m/ns olmalı ve ışık hızını aşmamalı.');
  }
  const depthM = (timeNs * speedMPerNs) / 2;
  const formatted =
    depthM < 0.01 ? '< 0,01 m' : `≈ ${depthM.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} m`;
  return { depthM, formatted };
}
