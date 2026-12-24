/**
 * Phone Hardware Magnetometer (W3C Generic Sensor API) integration.
 * Reads real 3-axis magnetic flux density (x, y, z) in microtesla (µT)
 * directly from the device's magnetometer hardware where supported by the browser.
 * Never fabricates µT values from compass heading.
 */

import type { LatLon, MagneticFeature } from './types';
import { parseMagneticGeoJSON } from './parsers';

export const MAG_FEATURES_STORAGE_KEY = 'geoscan_phone_mag_v1';
export const MAG_BASELINE_STORAGE_KEY = 'geoscan_mag_baseline_v1';

export interface MagnetometerReading {
  x: number; // µT
  y: number; // µT
  z: number; // µT
  fieldUt: number; // |B| = sqrt(x^2 + y^2 + z^2) µT
  timestamp: number; // ms epoch
}

export interface MagnetometerCapability {
  secureContext: boolean;
  hasMagnetometerApi: boolean;
  hasDeviceOrientation: boolean;
  isIos: boolean;
  isAndroid: boolean;
  summary: string;
  hint: string;
}

export type MagneticAnomalyLevel = 'normal' | 'mild' | 'moderate' | 'strong';

export interface AnomalyLevelMeta {
  level: MagneticAnomalyLevel;
  label: string;
  color: string;
}

interface RawMagnetometerSensor extends EventTarget {
  x: number | null;
  y: number | null;
  z: number | null;
  timestamp: number | null;
  start: () => void;
  stop: () => void;
}

type MagnetometerCtor = new (opts?: { frequency?: number; referenceFrame?: 'device' | 'screen' }) => RawMagnetometerSensor;

interface AndroidMagBridge {
  isAvailable?: () => boolean;
  getSensorName?: () => string;
  start: () => boolean;
  stop: () => void;
}

interface MagBridgeWindow {
  Magnetometer?: MagnetometerCtor;
  GeoScanAndroidMag?: AndroidMagBridge;
  __geoscanMagReading?: (x: number, y: number, z: number) => void;
  __geoscanMagAccuracy?: (accuracy: number) => void;
}

export function getAndroidMagBridge(): AndroidMagBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as MagBridgeWindow).GeoScanAndroidMag;
  if (!bridge || typeof bridge.start !== 'function' || typeof bridge.stop !== 'function') return null;
  try {
    if (typeof bridge.isAvailable === 'function' && !bridge.isAvailable()) return null;
  } catch {
    return null;
  }
  return bridge;
}

export function getMagnetometerCtor(): MagnetometerCtor | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as MagBridgeWindow).Magnetometer;
  return typeof ctor === 'function' ? ctor : null;
}

export function magnitude3D(x: number, y: number, z: number): number {
  if (![x, y, z].every(Number.isFinite)) return NaN;
  return Math.hypot(x, y, z);
}

export function computeMagneticDeltaUt(fieldUt: number, baselineUt: number | null): number {
  if (!Number.isFinite(fieldUt)) return 0;
  if (baselineUt === null || !Number.isFinite(baselineUt)) return 0;
  return Number((fieldUt - baselineUt).toFixed(3));
}

export function computeMagneticDeltaNt(deltaUt: number): number {
  if (!Number.isFinite(deltaUt)) return 0;
  return Number((deltaUt * 1000).toFixed(1));
}

export function detectAnomalyLevel(absDeltaUt: number): AnomalyLevelMeta {
  const v = Math.abs(Number.isFinite(absDeltaUt) ? absDeltaUt : 0);
  if (v >= 20) return { level: 'strong', label: 'Güçlü Sapma', color: '#fb7185' };
  if (v >= 8) return { level: 'moderate', label: 'Orta Sapma', color: '#f59e0b' };
  if (v >= 3) return { level: 'mild', label: 'Hafif Sapma', color: '#38bdf8' };
  return { level: 'normal', label: 'Normal', color: '#a3e670' };
}

export function averageFieldUt(readings: MagnetometerReading[], lastN = 15): number | null {
  const slice = readings.slice(-Math.max(1, lastN));
  const valid = slice.map((r) => r.fieldUt).filter((v) => Number.isFinite(v) && v > 0);
  if (!valid.length) return null;
  return Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2));
}

export function detectMagnetometerCapability(): MagnetometerCapability {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      secureContext: false,
      hasMagnetometerApi: false,
      hasDeviceOrientation: false,
      isIos: false,
      isAndroid: false,
      summary: 'Tarayıcı ortamı bulunamadı.',
      hint: '',
    };
  }
  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const secureContext = Boolean(window.isSecureContext);
  const androidBridge = getAndroidMagBridge();
  const hasMagnetometerApi = androidBridge !== null || getMagnetometerCtor() !== null;
  const hasDeviceOrientation = 'DeviceOrientationEvent' in window;

  if (androidBridge) {
    const sensorName = (() => {
      try {
        return typeof androidBridge.getSensorName === 'function' ? androidBridge.getSensorName() : '';
      } catch {
        return '';
      }
    })();
    return {
      secureContext: true,
      hasMagnetometerApi: true,
      hasDeviceOrientation,
      isIos,
      isAndroid: true,
      summary: sensorName
        ? `Yerel Android manyetometre hazır (${sensorName}).`
        : 'Yerel Android manyetometre hazır (APK).',
      hint: 'Metal nesnelerden uzak durup telefonu havada ∞ (sekiz) şeklinde çevirerek kalibre edin.',
    };
  }

  if (!secureContext) {
    return {
      secureContext,
      hasMagnetometerApi,
      hasDeviceOrientation,
      isIos,
      isAndroid,
      summary: 'Güvensiz bağlantı (HTTPS gerekli).',
      hint: 'Telefon manyetometresi yalnızca HTTPS veya localhost üzerinden çalışır.',
    };
  }

  if (hasMagnetometerApi) {
    return {
      secureContext,
      hasMagnetometerApi,
      hasDeviceOrientation,
      isIos,
      isAndroid,
      summary: 'Ham 3-eksen Magnetometer API hazır.',
      hint: 'Metal nesnelerden uzak durup telefonu havada ∞ (sekiz) şeklinde çevirerek kalibre edin.',
    };
  }

  if (isIos) {
    return {
      secureContext,
      hasMagnetometerApi,
      hasDeviceOrientation,
      isIos,
      isAndroid,
      summary: 'iOS Safari ham manyetometre (µT) API’sini engelliyor.',
      hint: 'iPhone/iPad tarayıcısı yalnızca pusula açısını verir. Harici bir uygulamadan (ör. Phyphox / Physics Toolbox) µT ölçümü girip veya GeoJSON yükleyerek kaydedebilirsiniz.',
    };
  }

  if (isAndroid) {
    return {
      secureContext,
      hasMagnetometerApi,
      hasDeviceOrientation,
      isIos,
      isAndroid,
      summary: 'Chrome’da ham Magnetometer API henüz açık değil.',
      hint: 'Android Chrome adres çubuğuna chrome://flags/#enable-generic-sensor-extra-classes yazıp "Enabled" seçin ve tarayıcıyı yeniden başlatın. Ardından Başlat’a basın.',
    };
  }

  return {
    secureContext,
    hasMagnetometerApi,
    hasDeviceOrientation,
    isIos,
    isAndroid,
    summary: 'Bu tarayıcıda ham Magnetometer API desteklenmiyor.',
    hint: 'Chromium tabanlı Android tarayıcıda chrome://flags/#enable-generic-sensor-extra-classes ayarını açabilir veya manuel µT / GeoJSON girişi kullanabilirsiniz.',
  };
}

export interface BuildMagFeatureInput {
  coords: LatLon;
  gpsAccuracyM: number | null;
  fieldUt: number;
  baselineUt: number | null;
  x?: number | null;
  y?: number | null;
  z?: number | null;
  source?: 'phone_magnetometer' | 'manual_entry';
  note?: string;
  time?: string;
}

export function buildMagnetometerFeature(input: BuildMagFeatureInput): MagneticFeature {
  const [lat, lon] = input.coords;
  const fieldUt = Number(input.fieldUt.toFixed(2));
  const baselineUt = input.baselineUt !== null && Number.isFinite(input.baselineUt) ? Number(input.baselineUt.toFixed(2)) : fieldUt;
  const deltaUt = computeMagneticDeltaUt(fieldUt, baselineUt);
  const acc = input.gpsAccuracyM !== null && Number.isFinite(input.gpsAccuracyM) && input.gpsAccuracyM >= 0
    ? Number(input.gpsAccuracyM.toFixed(1))
    : 5;

  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      kind: 'magnetic_field_measurement',
      delta_uT: deltaUt,
      delta_nT: computeMagneticDeltaNt(deltaUt),
      field_uT: fieldUt,
      baseline_uT: baselineUt,
      gps_accuracy_m: acc,
      bx_uT: input.x != null && Number.isFinite(input.x) ? Number(input.x.toFixed(2)) : undefined,
      by_uT: input.y != null && Number.isFinite(input.y) ? Number(input.y.toFixed(2)) : undefined,
      bz_uT: input.z != null && Number.isFinite(input.z) ? Number(input.z.toFixed(2)) : undefined,
      source: input.source ?? 'phone_magnetometer',
      note: input.note?.trim() || undefined,
      time: input.time ?? new Date().toISOString(),
    },
  };
}

export function buildMagnetometerGeoJson(features: MagneticFeature[]): string {
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name: 'GeoScan_Phone_Magnetometer',
      features,
    },
    null,
    2
  );
}

export function buildMagnetometerCsv(features: MagneticFeature[]): string {
  const header = 'zaman;enlem;boylam;alan_uT;baz_uT;sapma_uT;sapma_nT;bx_uT;by_uT;bz_uT;gps_m;kaynak;not';
  const fmt = (v: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '';
    return String(v).replace('.', ',');
  };
  const cleanText = (v: unknown) => String(v ?? '').replace(/[;\r\n]+/g, ' ').trim();
  const rows = features.map((f) => {
    const p = f.properties;
    return [
      cleanText(p.time),
      fmt(f.geometry.coordinates[1]),
      fmt(f.geometry.coordinates[0]),
      fmt(p.field_uT),
      fmt(p.baseline_uT),
      fmt(p.delta_uT),
      fmt(p.delta_nT ?? computeMagneticDeltaNt(p.delta_uT)),
      fmt(p.bx_uT),
      fmt(p.by_uT),
      fmt(p.bz_uT),
      fmt(p.gps_accuracy_m),
      cleanText(p.source),
      cleanText(p.note),
    ].join(';');
  });
  return '\uFEFF' + [header, ...rows].join('\n');
}

export function readStoredMagFeatures(): MagneticFeature[] {
  try {
    const raw = localStorage.getItem(MAG_FEATURES_STORAGE_KEY);
    if (!raw) return [];
    const { valid } = parseMagneticGeoJSON(raw);
    return valid;
  } catch {
    return [];
  }
}

export function persistMagFeatures(features: MagneticFeature[]): boolean {
  try {
    if (!features.length) {
      localStorage.removeItem(MAG_FEATURES_STORAGE_KEY);
      return true;
    }
    localStorage.setItem(MAG_FEATURES_STORAGE_KEY, buildMagnetometerGeoJson(features.slice(-5000)));
    return true;
  } catch {
    return false;
  }
}

export function readStoredMagBaseline(): number | null {
  try {
    const raw = localStorage.getItem(MAG_BASELINE_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 && n < 2000 ? n : null;
  } catch {
    return null;
  }
}

export function persistMagBaseline(value: number | null): void {
  try {
    if (value === null || !Number.isFinite(value)) {
      localStorage.removeItem(MAG_BASELINE_STORAGE_KEY);
    } else {
      localStorage.setItem(MAG_BASELINE_STORAGE_KEY, String(Number(value.toFixed(2))));
    }
  } catch {
    // ignore storage quota errors
  }
}

function mapSensorErrorMessage(err: unknown): string {
  const name = (err as { name?: string })?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Manyetometre sensör izni reddedildi veya HTTPS/Permissions-Policy engeli var.';
  }
  if (name === 'NotReadableError') {
    return 'Cihazda okunabilir manyetometre donanımı bulunamadı.';
  }
  if (name === 'ReferenceError') {
    return 'Bu tarayıcıda Magnetometer API etkin değil (Android Chrome’da chrome://flags/#enable-generic-sensor-extra-classes ayarını açın).';
  }
  return `Manyetometre başlatılamadı: ${err instanceof Error ? err.message : String(err)}`;
}

export interface LiveMagnetometerHandle {
  stop: () => void;
}

/**
 * Starts the phone's hardware Magnetometer sensor via W3C Generic Sensor API.
 * Returns a stop() handle cleanly removing listeners and releasing the sensor.
 */
export async function startPhoneMagnetometer(
  onReading: (reading: MagnetometerReading) => void,
  onError: (message: string) => void,
  frequencyHz = 10
): Promise<LiveMagnetometerHandle | null> {
  // Prefer native Android SensorManager bridge when running inside the GeoScan APK
  const androidBridge = getAndroidMagBridge();
  if (androidBridge) {
    const win = window as unknown as MagBridgeWindow;
    let active = true;
    win.__geoscanMagReading = (x: number, y: number, z: number) => {
      if (!active || ![x, y, z].every(Number.isFinite)) return;
      const fieldUt = magnitude3D(x, y, z);
      if (!Number.isFinite(fieldUt)) return;
      onReading({ x, y, z, fieldUt, timestamp: Date.now() });
    };
    const started = androidBridge.start();
    if (!started) {
      active = false;
      delete win.__geoscanMagReading;
      onError('Cihazda okunabilir Android manyetometre donanımı bulunamadı.');
      return null;
    }
    return {
      stop: () => {
        if (!active) return;
        active = false;
        delete win.__geoscanMagReading;
        try {
          androidBridge.stop();
        } catch {
          // ignore stop errors
        }
      },
    };
  }

  const Ctor = getMagnetometerCtor();
  if (!Ctor) {
    const cap = detectMagnetometerCapability();
    onError(`${cap.summary} ${cap.hint}`.trim());
    return null;
  }

  // Soft permission check (not all browsers register 'magnetometer' in Permissions API)
  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      const status = await navigator.permissions.query({ name: 'magnetometer' as PermissionName });
      if (status.state === 'denied') {
        onError('Manyetometre izni tarayıcı ayarlarında engellenmiş. Site ayarlarından Sensörler iznini açın.');
        return null;
      }
    }
  } catch {
    // Proceed — some browsers reject permission query even when Magnetometer works
  }

  let sensor: RawMagnetometerSensor;
  try {
    sensor = new Ctor({ frequency: frequencyHz, referenceFrame: 'device' });
  } catch {
    try {
      sensor = new Ctor({ frequency: frequencyHz });
    } catch (err) {
      onError(mapSensorErrorMessage(err));
      return null;
    }
  }

  let active = true;
  const handleReading = () => {
    if (!active) return;
    const x = sensor.x;
    const y = sensor.y;
    const z = sensor.z;
    if (x === null || y === null || z === null || ![x, y, z].every(Number.isFinite)) return;
    const fieldUt = magnitude3D(x, y, z);
    if (!Number.isFinite(fieldUt)) return;
    onReading({ x, y, z, fieldUt, timestamp: Date.now() });
  };

  const handleError = (ev: Event) => {
    if (!active) return;
    const err = (ev as Event & { error?: unknown }).error ?? ev;
    onError(mapSensorErrorMessage(err));
    stop();
  };

  const stop = () => {
    if (!active) return;
    active = false;
    try {
      sensor.removeEventListener('reading', handleReading);
      sensor.removeEventListener('error', handleError);
      sensor.stop();
    } catch {
      // ignore stop errors
    }
  };

  sensor.addEventListener('reading', handleReading);
  sensor.addEventListener('error', handleError);

  try {
    sensor.start();
    return { stop };
  } catch (err) {
    stop();
    onError(mapSensorErrorMessage(err));
    return null;
  }
}
