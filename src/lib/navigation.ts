/**
 * Field Navigation & Nearest-Anomaly Guidance Math
 * Pure geodesic helpers (Haversine distance, forward bearing, cardinal direction,
 * relative turn angle, target aggregation from all real GeoScan analyses).
 */

import type {
  AnomalyLayerKey,
  AnomalyStackResult,
  HydroResult,
  LatLon,
  MagneticFeature,
  ReferenceSignature,
  SimilarityMatch,
} from './types';
import { haversineDist } from './geo';
import { computeCompositeStack } from './anomalyStack';

import type { WaterSource } from './waterSources';

export type GuidanceSource = 'stack' | 'ref' | 'hydro_void' | 'hydro_water' | 'hydro_drain' | 'mag' | 'water_osm';

export interface GuidanceTarget {
  id: string;
  source: GuidanceSource;
  label: string;
  score: number;
  lat: number;
  lon: number;
  detail: string;
  category?: string;
  reason?: string;
  action?: string;
  priority?: 'high' | 'medium' | 'low';
}

export interface TargetVector {
  target: GuidanceTarget;
  distanceM: number;
  bearingDeg: number; // 0..360 true north clockwise
  cardinalTr: string; // K, KD, D, GD, G, GB, B, KB
  relativeAngleDeg: number | null; // -180..+180 (0 = straight ahead, + = right, - = left)
  turnInstruction: string;
}

const CARDINALS_TR = ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'] as const;

export function forwardBearingDeg(from: LatLon, to: LatLon): number {
  const rad = Math.PI / 180;
  const lat1 = from[0] * rad;
  const lat2 = to[0] * rad;
  const dLon = (to[1] - from[1]) * rad;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export function cardinalFromBearing(bearingDeg: number): string {
  const norm = ((bearingDeg % 360) + 360) % 360;
  return CARDINALS_TR[Math.round(norm / 45) % 8];
}

/**
 * Signed smallest turn angle from current heading to target bearing (-180..+180).
 * Positive = turn right (clockwise), Negative = turn left (counter-clockwise).
 */
export function normalizeRelativeAngle(bearingDeg: number, headingDeg: number): number {
  let diff = ((bearingDeg - headingDeg) % 360 + 540) % 360 - 180;
  if (diff === -180) diff = 180;
  return diff;
}

export function formatDistanceTr(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) return `${meters < 10 ? meters.toFixed(1) : Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

export function turnInstructionFromVector(distanceM: number, relAngle: number | null, arrivalRadiusM = 6): string {
  if (distanceM <= arrivalRadiusM) return 'Hedef bölgesine ulaştınız';
  if (relAngle === null) return 'Kerteriz yönüne ilerleyin';
  const abs = Math.abs(relAngle);
  if (abs <= 15) return 'Düz ilerleyin';
  if (abs <= 45) return relAngle > 0 ? 'Hafif sağa dönün' : 'Hafif sola dönün';
  if (abs <= 125) return relAngle > 0 ? 'Sağa dönün' : 'Sola dönün';
  return 'Geri dönün';
}

export function computeTargetVector(
  origin: LatLon,
  target: GuidanceTarget,
  headingDeg: number | null = null,
  arrivalRadiusM = 6
): TargetVector {
  const distanceM = haversineDist(origin, [target.lat, target.lon]);
  const bearingDeg = forwardBearingDeg(origin, [target.lat, target.lon]);
  const relativeAngleDeg =
    headingDeg !== null && Number.isFinite(headingDeg)
      ? normalizeRelativeAngle(bearingDeg, headingDeg)
      : null;
  return {
    target,
    distanceM,
    bearingDeg,
    cardinalTr: cardinalFromBearing(bearingDeg),
    relativeAngleDeg,
    turnInstruction: turnInstructionFromVector(distanceM, relativeAngleDeg, arrivalRadiusM),
  };
}

export function rankGuidanceTargets(
  origin: LatLon,
  targets: GuidanceTarget[],
  headingDeg: number | null = null,
  arrivalRadiusM = 6
): TargetVector[] {
  return targets
    .map((t) => computeTargetVector(origin, t, headingDeg, arrivalRadiusM))
    .sort((a, b) => a.distanceM - b.distanceM || b.target.score - a.target.score);
}

export const SOURCE_META: Record<GuidanceSource, { label: string; color: string }> = {
  stack: { label: 'Anomali İstifi', color: '#f43f5e' },
  ref: { label: 'Referans Benzerlik', color: '#38bdf8' },
  hydro_void: { label: 'Çukurluk (B)', color: '#c084fc' },
  hydro_water: { label: 'Su (S)', color: '#60a5fa' },
  hydro_drain: { label: 'Drenaj (D)', color: '#f59e0b' },
  mag: { label: 'Manyetik (|ΔμT|)', color: '#a3e670' },
  water_osm: { label: 'Su Kaynağı (OSM)', color: '#38bdf8' },
};

export interface CollectTargetsInput {
  anomalyResult: AnomalyStackResult | null;
  anomalyActiveLayers: AnomalyLayerKey[];
  stackMinScore: number;
  references?: ReferenceSignature[];
  similarityMatches: SimilarityMatch[];
  hydroResult: HydroResult | null;
  magneticFeatures: MagneticFeature[];
  magMinAbsUt: number;
  waterSources?: WaterSource[];
  enabledSources: Record<GuidanceSource, boolean>;
}

export function collectGuidanceTargets(input: CollectTargetsInput): GuidanceTarget[] {
  const out: GuidanceTarget[] = [];
  const {
    anomalyResult,
    anomalyActiveLayers,
    stackMinScore,
    similarityMatches,
    hydroResult,
    magneticFeatures,
    magMinAbsUt,
    enabledSources,
  } = input;

  if (enabledSources.stack && anomalyResult) {
    const comp = computeCompositeStack(anomalyResult, anomalyActiveLayers);
    for (const h of comp.hotspots) {
      if (h.compositeScore < stackMinScore) continue;
      out.push({
        id: `stack-${h.index}`,
        source: 'stack',
        label: `İstif (${h.row},${h.col})`,
        score: h.compositeScore,
        lat: h.lat,
        lon: h.lon,
        detail: h.drivers.join(' · '),
        category: h.recommendation.category,
        reason: h.recommendation.reason,
        action: h.recommendation.action,
        priority: h.recommendation.priority,
      });
    }
  }

  if (enabledSources.ref) {
    for (const m of similarityMatches) {
      out.push({
        id: `ref-${m.id}`,
        source: 'ref',
        label: `Ref. %${m.similarityPct}`,
        score: m.similarityPct,
        lat: m.lat,
        lon: m.lon,
        detail: m.summary,
        category: 'Referans Benzerlik Adayı',
        reason: `Kaydedilen referans imzasına %${m.similarityPct} benzer yüzey/sensör değeri.`,
        action: 'Yüzey örtüsü (beton/toprak/ot), çökme veya kapak izi kontrol edin; eşleşme sürerse 200–400 MHz GPR veya IP/TEM ile çapraz geçiş yapın.',
        priority: m.similarityPct >= 80 ? 'high' : 'medium',
      });
    }
    if (input.references?.length) {
      for (const r of input.references) {
        const emTags = [
          r.emField?.ipMvV != null ? `IP ${r.emField.ipMvV} mV/V` : '',
          r.emField?.tauUs != null ? `τ ${r.emField.tauUs} µs` : '',
          r.emField?.epsilonR != null ? `εr ${r.emField.epsilonR}` : '',
        ].filter(Boolean);
        out.push({
          id: `saved-ref-${r.id}`,
          source: 'ref',
          label: r.name,
          score: r.emField ? 82 : 75,
          lat: r.lat,
          lon: r.lon,
          detail: [`${r.widthM}×${r.lengthM} m`, `${r.depthMinM}–${r.depthMaxM} m`, ...emTags].join(' · '),
          category: r.targetType === 'mineral_em' ? 'Kayıtlı EM/IP Referansı' : 'Kayıtlı Referans Noktası',
          reason: r.notes || 'Kullanıcı tarafından kaydedilen referans koordinatı.',
          action: 'Noktada yüzey koşulları ve saha cihazı (GPR/IP/manyetometre) kalibrasyon ölçümü alın.',
          priority: 'medium',
        });
      }
    }
  }

  if (hydroResult) {
    if (enabledSources.hydro_void) {
      for (const c of hydroResult.candidates.void) {
        out.push({
          id: `hydro-${c.code}`,
          source: 'hydro_void',
          label: `${c.code} · Çukurluk`,
          score: c.score,
          lat: c.lat,
          lon: c.lon,
          detail: c.top_factors.slice(0, 2).join(' · '),
          category: 'Hidroloji / Çukurluk Adayı',
          reason: c.top_factors.join(' · '),
          action: c.action,
          priority: c.score >= 65 ? 'high' : 'medium',
        });
      }
    }
    if (enabledSources.hydro_water) {
      for (const c of hydroResult.candidates.water) {
        out.push({
          id: `hydro-${c.code}`,
          source: 'hydro_water',
          label: `${c.code} · Su`,
          score: c.score,
          lat: c.lat,
          lon: c.lon,
          detail: `TWI ${c.twi} · eğim %${c.slope_pct}`,
          category: 'Su Toplanma Adayı',
          reason: `TWI ${c.twi}, eğim %${c.slope_pct}, dolma derinliği ${c.depression_depth_m} m.`,
          action: c.action,
          priority: c.score >= 65 ? 'high' : 'medium',
        });
      }
    }
    if (enabledSources.hydro_drain) {
      for (const c of hydroResult.candidates.drainage) {
        out.push({
          id: `hydro-${c.code}`,
          source: 'hydro_drain',
          label: `${c.code} · Drenaj`,
          score: c.score,
          lat: c.lat,
          lon: c.lon,
          detail: `Risk ${c.drainage_risk} · akış ${c.storm_runoff_m3} m³`,
          category: 'Drenaj Risk Noktası',
          reason: `Drenaj riski ${c.drainage_risk}/100, akış ${c.storm_runoff_m3} m³.`,
          action: c.action,
          priority: c.score >= 65 ? 'high' : 'medium',
        });
      }
    }
  }

  if (enabledSources.mag && magneticFeatures.length) {
    magneticFeatures.forEach((f, idx) => {
      const abs = Math.abs(f.properties.delta_uT);
      if (abs < magMinAbsUt) return;
      out.push({
        id: `mag-${idx}`,
        source: 'mag',
        label: `Mag ${f.properties.delta_uT >= 0 ? '+' : ''}${f.properties.delta_uT.toFixed(1)} μT`,
        score: Math.min(100, Math.round(abs * 4)),
        lat: f.geometry.coordinates[1],
        lon: f.geometry.coordinates[0],
        detail: `±${f.properties.gps_accuracy_m?.toFixed(1) ?? '?'} m GPS`,
      });
    });
  }

  if (enabledSources.water_osm && input.waterSources?.length) {
    for (const w of input.waterSources) {
      out.push({
        id: `water-${w.id}`,
        source: 'water_osm',
        label: w.name,
        score: w.drinkable === 'yes' ? 95 : w.kind === 'spring' ? 85 : w.kind === 'well' ? 65 : 55,
        lat: w.lat,
        lon: w.lon,
        detail: `${w.label} · ~${w.walkMinutes} dk${w.seasonal ? ' · mevsimsel' : ''}`,
        category: w.label,
        reason: w.drinkable === 'yes' ? 'OpenStreetMap içme suyu/çeşme kaydı.' : `OpenStreetMap ${w.sourceTag} kaydı.`,
        action: w.safetyNote,
        priority: w.drinkable === 'yes' || w.kind === 'spring' ? 'high' : 'medium',
      });
    }
  }

  return out;
}
