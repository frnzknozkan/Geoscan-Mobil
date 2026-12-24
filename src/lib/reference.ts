/**
 * Reference Pit / Subsurface Calibration & Multi-Channel Similarity Engine.
 * Provides real electromagnetic wave propagation calculations (GPR + C-band SAR penetration limits)
 * and empirical surface similarity matching on real Sentinel-1 RTC / Landsat LST chips
 * and loaded GeoScan Field magnetometer GeoJSON datasets.
 *
 * Scientific honesty guarantee:
 * - Zero synthetic/mock satellite readings are ever generated.
 * - Explicitly computes pixel-area coverage ratios (hedef alanı vs 100 m² SAR / 10.000 m² TIRS)
 *   and realistic soil attenuation (dB/m).
 */

import proj4 from 'proj4';
import type {
  EmFieldProfile,
  GprWavePhysics,
  LatLon,
  MagneticFeature,
  ReferenceSignature,
  SimilarityMatch,
  UyduRecord,
} from './types';

export const REF_STORAGE_KEY = 'geoscan_references_v1';
const C_M_PER_NS = 0.299792458; // speed of light in vacuum (m/ns)

export interface SoilDielectricPreset {
  id: string;
  label: string;
  epsilonR: number;
  conductivityMsM: number; // mS/m
}

export const SOIL_DIELECTRIC_PRESETS: SoilDielectricPreset[] = [
  { id: 'dry_sand', label: 'Kuru kumlu / çakıllı', epsilonR: 4.5, conductivityMsM: 1.0 },
  { id: 'dry_loam', label: 'Kuru tınlı toprak', epsilonR: 9.0, conductivityMsM: 5.0 },
  { id: 'moist_loam', label: 'Nemli tınlı / tarım toprağı', epsilonR: 16.0, conductivityMsM: 15.0 },
  { id: 'dry_clay', label: 'Kuru killi toprak', epsilonR: 12.0, conductivityMsM: 25.0 },
  { id: 'wet_clay', label: 'Islak killi / ağır toprak', epsilonR: 28.0, conductivityMsM: 60.0 },
  { id: 'limestone', label: 'Kireçtaşı / kirs tabakası', epsilonR: 7.0, conductivityMsM: 3.0 },
];

export const COVER_LABELS: Record<ReferenceSignature['coverType'], string> = {
  concrete: 'Beton kapak',
  earth: 'Toprak dolgulu',
  stone: 'Taş kaplama',
  metal: 'Metal kapak',
  wood: 'Ahşap / geçici kapak',
};

export interface EmConsistencyFinding {
  level: 'ok' | 'warn';
  title: string;
  detail: string;
}

/**
 * Analyzed reference template built directly from the user's uploaded reading
 * (IMG-20261205-WA0189: "Elektrum Altın-Gümüş Alaşımı (Au-Ag)").
 * Keeps exact reported values while flagging physical consistency checks.
 */
export const UPLOADED_EM_REFERENCE_PRESET: {
  name: string;
  widthM: number;
  lengthM: number;
  depthMinM: number;
  depthMaxM: number;
  coverType: ReferenceSignature['coverType'];
  soilPreset: string;
  fieldDeltaUt: number;
  notes: string;
  emField: EmFieldProfile;
} = {
  name: 'Referans · İletken / IP Anomali (2,6 m · Au-Ag/Sülfür adayı)',
  widthM: 1.6,
  lengthM: 1.6,
  depthMinM: 2.3,
  depthMaxM: 2.9,
  coverType: 'earth',
  soilPreset: 'dry_loam',
  fieldDeltaUt: -0.0013, // -1.3 nT = -0.0013 µT
  notes:
    'εr=8,95 ve v=0,1002 m/ns kendi içinde tutarlı. ASTER SWIR=0,84 yüzey kil/alterasyon göstergesi olabilir. Kavite: YOK (0–5 m). IP 28,4 mV/V ve τ=645 µs sülfür/iletken zon incelemesi için anlamlı; ancak 8,4 ppm tenör ile 4,18×10⁷ S/m saf metal iletkenliği fiziksel olarak örtüşmez, -1,3 nT sapma telefon manyetometresi gürültüsü altındadır ve %96,8 ticari güven skoru açık uydu verisiyle doğrulanamaz.',
  emField: {
    label: 'Elektrum Altın-Gümüş Alaşımı (Au-Ag)',
    offsetM: 0.8,
    azimuthDeg: 0,
    depthM: 2.6,
    massLabel: 'Yoğun Cevher',
    epsilonR: 8.95,
    velocityMPerNs: 0.1002,
    asterSwir: 0.84,
    confidencePct: 96.8,
    tauUs: 645,
    gradePpm: 8.4,
    snrRawDb: 5,
    snrRecoveredDb: 26,
    conductivitySm: 4.18e7,
    deltaBnT: -1.3,
    ipMvV: 28.4,
    cavityStatus: 'YOK (0–5 m)',
  },
};

export function analyzeEmProfile(em: EmFieldProfile): EmConsistencyFinding[] {
  const findings: EmConsistencyFinding[] = [];

  if (typeof em.epsilonR === 'number' && Number.isFinite(em.epsilonR) && em.epsilonR >= 1) {
    const expectedV = C_M_PER_NS / Math.sqrt(em.epsilonR);
    if (typeof em.velocityMPerNs === 'number' && Number.isFinite(em.velocityMPerNs)) {
      const diff = Math.abs(em.velocityMPerNs - expectedV);
      findings.push({
        level: diff <= 0.003 ? 'ok' : 'warn',
        title: `Dielektrik εr=${em.epsilonR} · v=${em.velocityMPerNs.toFixed(4)} m/ns`,
        detail:
          diff <= 0.003
            ? `Fiziksel olarak tutarlı: c/√εr = ${expectedV.toFixed(4)} m/ns (kuru tınlı/sıkı zemin aralığı; GPR derinlik dönüşümünde doğrudan kullanılabilir).`
            : `Uyumsuzluk: εr=${em.epsilonR} için beklenen hız ${expectedV.toFixed(4)} m/ns (girilen: ${em.velocityMPerNs.toFixed(4)} m/ns).`,
      });
    } else {
      findings.push({
        level: 'ok',
        title: `Dielektrik εr=${em.epsilonR} (v=${expectedV.toFixed(4)} m/ns)`,
        detail: `v = c/√εr bağıntısından hesaplanan teorik dalga hızı ${expectedV.toFixed(4)} m/ns.`,
      });
    }
  }

  if (typeof em.ipMvV === 'number' && Number.isFinite(em.ipMvV)) {
    findings.push({
      level: em.ipMvV >= 15 ? 'ok' : 'warn',
      title: `IP şarj edilebilirlik: ${em.ipMvV} mV/V`,
      detail:
        em.ipMvV >= 15
          ? 'Orta–yüksek IP değeri; dağınık sülfür (pirit/kalkopirit), grafitli şist veya killi mineralize zonlarda gerçekçi ve sahada incelenmeye değer bir işaret.'
          : 'Düşük IP değeri; belirgin sülfür/mineralize zon tepkisi göstermiyor.',
    });
  }

  if (typeof em.tauUs === 'number' && Number.isFinite(em.tauUs)) {
    findings.push({
      level: 'ok',
      title: `CSIRO τ zaman sabiti: ${em.tauUs} µs`,
      detail:
        '0,645 ms sönüm süresi, orta–yüksek iletkenlikli zon veya tuzlu/nemli kil tabakasında görülebilir; ancak tek başına metal türünü (Au/Ag) ayırt edemez.',
    });
  }

  if (typeof em.asterSwir === 'number' && Number.isFinite(em.asterSwir)) {
    findings.push({
      level: 'warn',
      title: `ASTER SWIR indeksi: ${em.asterSwir}`,
      detail:
        'ASTER kısa dalga kızılötesi oranları yalnızca yüzeydeki kil/hidrotermal alterasyon veya nem farkına duyarlıdır (30–90 m piksel); doğrudan gömülü metal veya 0,8 m nokta konumu vermez.',
    });
  }

  if (
    typeof em.conductivitySm === 'number' &&
    typeof em.gradePpm === 'number' &&
    em.conductivitySm > 1e5 &&
    em.gradePpm < 1000
  ) {
    findings.push({
      level: 'warn',
      title: 'Kritik uyumsuzluk: σ vs tenör (ppm)',
      detail:
        `${em.conductivitySm.toExponential(2)} S/m saf/masif metal alaşımı değeridir. ${em.gradePpm} ppm tenörlü kayacın yığın iletkenliği yaklaşık 10⁻³–10⁻¹ S/m olur (~10⁸ kat fark). Tenör (ppm) yalnızca laboratuvar analiziyle belirlenir.`,
    });
  }

  if (typeof em.deltaBnT === 'number' && Number.isFinite(em.deltaBnT)) {
    const absNt = Math.abs(em.deltaBnT);
    findings.push({
      level: absNt >= 50 ? 'ok' : 'warn',
      title: `Manyetik sapma ΔB: ${em.deltaBnT} nT (${(em.deltaBnT / 1000).toFixed(4)} µT)`,
      detail:
        absNt < 50
          ? 'Doğal zemin gürültüsü içindedir ve telefon manyetometresinin (±500–2000 nT) algılama sınırının çok altındadır.'
          : 'Belirgin yerel manyetik sapma; hassas gradiyometre/manyetometre ile çapraz geçiş önerilir.',
    });
  }

  if (typeof em.snrRawDb === 'number' && typeof em.snrRecoveredDb === 'number') {
    const gain = em.snrRecoveredDb - em.snrRawDb;
    findings.push({
      level: gain > 15 ? 'warn' : 'ok',
      title: `SNR kazanımı: ${em.snrRawDb} → +${em.snrRecoveredDb} dB (+${gain} dB)`,
      detail:
        gain > 15
          ? `Bu kadar yüksek kazanç (+${gain} dB) için sahada ~${Math.round(10 ** (gain / 10))}× tekrarlı sinyal yığınlama gerekir; tek uydu geçişiyle elde edilemez.`
          : 'Tekrarlı ölçüm/filtreleme ile makul sinyal iyileştirmesi aralığındadır.',
    });
  }

  if (typeof em.confidencePct === 'number' && Number.isFinite(em.confidencePct) && em.confidencePct >= 90) {
    findings.push({
      level: 'warn',
      title: `Güven skoru etiketi: %${em.confidencePct}`,
      detail:
        'Yüksek ticari güven yüzdesi ("20/20 kaynak uyumlu" vb.) açık uydu/jeofizik kaynaklarıyla bağımsız doğrulanamaz; saha kararı öncesi fiziksel ölçüm gerekir.',
    });
  }

  if (em.cavityStatus) {
    findings.push({
      level: 'ok',
      title: `Kavite (boşluk): ${em.cavityStatus}`,
      detail: 'Bu profil oda/tünel/erime boşluğu değil, iletken/mineralize zon (masif hedef) referansı olarak sınıflandırılmalıdır.',
    });
  }

  return findings;
}

/**
 * Computes real EM / GPR wave parameters for a buried pit of given depth & width.
 * Attenuation formula (low-loss to moderate-loss dielectric approximation):
 *   alpha ≈ 1690 * sigma(S/m) / sqrt(epsilon_r)  [dB/m]
 */
export function computeWavePhysics(opts: {
  widthM: number;
  lengthM: number;
  depthMinM: number;
  depthMaxM: number;
  epsilonR: number;
  conductivityMsM: number;
  frequencyMhz: number;
}): GprWavePhysics {
  const eps = Math.max(1, Number.isFinite(opts.epsilonR) ? opts.epsilonR : 16);
  const sigmaMsM = Math.max(0.05, Number.isFinite(opts.conductivityMsM) ? opts.conductivityMsM : 15);
  const sigmaSm = sigmaMsM / 1000;
  const freqMhz = Math.max(25, Math.min(2000, Number.isFinite(opts.frequencyMhz) ? opts.frequencyMhz : 250));
  const dMin = Math.max(0.1, Number.isFinite(opts.depthMinM) ? opts.depthMinM : 2);
  const dMax = Math.max(dMin, Number.isFinite(opts.depthMaxM) ? opts.depthMaxM : 3);
  const pitArea = Math.max(0.1, (opts.widthM || 3) * (opts.lengthM || 3));

  const velocityMPerNs = C_M_PER_NS / Math.sqrt(eps);
  const freqGhz = freqMhz / 1000;
  const wavelengthM = velocityMPerNs / freqGhz; // m/ns ÷ (1/ns) = m
  const verticalResM = wavelengthM / 4;

  const twtMinNs = (2 * dMin) / velocityMPerNs;
  const twtMaxNs = (2 * dMax) / velocityMPerNs;

  // One-way dielectric attenuation (dB/m), two-way total loss (dB)
  const attenuationDbPerM = (1690 * sigmaSm) / Math.sqrt(eps);
  const twoWayLossMinDb = attenuationDbPerM * 2 * dMin;
  const twoWayLossMaxDb = attenuationDbPerM * 2 * dMax;

  // First Fresnel zone diameter at mean pit depth
  const dMid = (dMin + dMax) / 2;
  const fresnelDiameterM = Math.sqrt(2 * wavelengthM * dMid);

  // Satellite pixel coverage ratios
  const sarPixelCoveragePct = Math.min(100, (pitArea / 100) * 100); // Sentinel-1 RTC 10×10 m = 100 m²
  const thermalPixelCoveragePct = Math.min(100, (pitArea / 10000) * 100); // Landsat TIRS native 100×100 m

  const sarPenetrationNote =
    eps > 20
      ? 'Sentinel-1 C-band (λ ≈ 5,6 cm) ıslak toprakta ~1–2 cm’den derine inmez; 2–3 m derinlikte doğrudan boşluk yansıması alınamaz.'
      : 'Sentinel-1 C-band (λ ≈ 5,6 cm) kuru toprakta ~3–8 cm’ye kadar etkilidir; 2–3 m derinlik yalnızca dolaylı yüzey nem/ısı/kapak farkıyla izlenebilir.';

  return {
    epsilonR: eps,
    conductivityMsM: sigmaMsM,
    frequencyMhz: freqMhz,
    velocityMPerNs,
    wavelengthM,
    verticalResM,
    twtMinNs,
    twtMaxNs,
    attenuationDbPerM,
    twoWayLossMinDb,
    twoWayLossMaxDb,
    fresnelDiameterM,
    sarPenetrationNote,
    sarPixelCoveragePct,
    thermalPixelCoveragePct,
  };
}

/**
 * Extracts real pixel center coordinates for an index inside an 11×11 UyduRecord chip.
 */
function cellCenterLatLon(record: UyduRecord, row: number, col: number): LatLon {
  const { grid } = record;
  const x = grid.left + (col + 0.5) * grid.step;
  const y = grid.top - (row + 0.5) * grid.step;
  const [lon, lat] = proj4(grid.projection, 'EPSG:4326', [x, y]);
  return [lat, lon];
}

/**
 * Scans a real Sentinel-1 RTC 11×11 chip (VV, VH, VV−VH) and computes normalized similarity
 * against a saved ReferenceSignature. Zero synthetic values are created.
 */
export function scanRadarSimilarity(
  ref: ReferenceSignature,
  radarRecord: UyduRecord,
  minSimilarityPct = 65
): { matrix: (number | null)[]; matches: SimilarityMatch[] } {
  const vv = radarRecord.summary.vv;
  const vh = radarRecord.summary.vh;
  if (!vv || !vh || ref.vvDb === null || ref.vhDb === null) {
    return { matrix: new Array(121).fill(null), matches: [] };
  }

  const refDiff = ref.vvMinusVhDb ?? ref.vvDb - ref.vhDb;
  // Standard physical normalization tolerances (dB)
  const scaleVV = 2.5;
  const scaleVH = 2.5;
  const scaleDiff = 2.0;

  const matrix: (number | null)[] = new Array(121).fill(null);
  const matches: SimilarityMatch[] = [];

  for (let row = 0; row < 11; row++) {
    for (let col = 0; col < 11; col++) {
      const idx = row * 11 + col;
      const cvv = vv.cells[idx];
      const cvh = vh.cells[idx];
      if (cvv === null || cvh === null) continue;
      const cdiff = cvv - cvh;
      const d = Math.sqrt(
        ((cvv - ref.vvDb) / scaleVV) ** 2 +
          ((cvh - ref.vhDb) / scaleVH) ** 2 +
          ((cdiff - refDiff) / scaleDiff) ** 2
      );
      const sim = Math.max(0, Math.min(100, Math.round(100 * Math.exp(-d * 0.7))));
      matrix[idx] = sim;

      if (sim >= minSimilarityPct) {
        const [lat, lon] = cellCenterLatLon(radarRecord, row, col);
        matches.push({
          id: `sar-${row}-${col}`,
          source: 'sar',
          lat,
          lon,
          row,
          col,
          similarityPct: sim,
          distance: Number(d.toFixed(3)),
          vvDb: Number(cvv.toFixed(2)),
          vhDb: Number(cvh.toFixed(2)),
          vvMinusVhDb: Number(cdiff.toFixed(2)),
          summary: `VV ${cvv.toFixed(2)} dB · VH ${cvh.toFixed(2)} dB · Δ(VV−VH) ${cdiff.toFixed(2)} dB`,
        });
      }
    }
  }

  matches.sort((a, b) => b.similarityPct - a.similarityPct || a.distance - b.distance);
  return { matrix, matches: matches.slice(0, 20) };
}

/**
 * Scans a real Landsat 11×11 LST chip (°C and delta vs surrounding median).
 */
export function scanHeatSimilarity(
  ref: ReferenceSignature,
  heatRecord: UyduRecord,
  minSimilarityPct = 65
): { matrix: (number | null)[]; matches: SimilarityMatch[] } {
  const heat = heatRecord.summary.heat;
  if (!heat || ref.lstDeltaC === null) {
    return { matrix: new Array(121).fill(null), matches: [] };
  }

  const scaleDelta = 1.5; // °C tolerance relative to neighborhood median
  const matrix: (number | null)[] = new Array(121).fill(null);
  const matches: SimilarityMatch[] = [];

  for (let row = 0; row < 11; row++) {
    for (let col = 0; col < 11; col++) {
      const idx = row * 11 + col;
      const t = heat.cells[idx];
      if (t === null) continue;
      const delta = t - heat.median;
      const d = Math.abs(delta - ref.lstDeltaC) / scaleDelta;
      const sim = Math.max(0, Math.min(100, Math.round(100 * Math.exp(-d * 0.7))));
      matrix[idx] = sim;

      if (sim >= minSimilarityPct) {
        const [lat, lon] = cellCenterLatLon(heatRecord, row, col);
        matches.push({
          id: `heat-${row}-${col}`,
          source: 'heat',
          lat,
          lon,
          row,
          col,
          similarityPct: sim,
          distance: Number(d.toFixed(3)),
          lstC: Number(t.toFixed(2)),
          summary: `LST ${t.toFixed(2)} °C · Çevre farkı ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} °C`,
        });
      }
    }
  }

  matches.sort((a, b) => b.similarityPct - a.similarityPct || a.distance - b.distance);
  return { matrix, matches: matches.slice(0, 20) };
}

/**
 * Scans loaded GeoScan Field magnetometer points against reference ΔµT reading.
 */
export function scanMagneticSimilarity(
  ref: ReferenceSignature,
  features: MagneticFeature[],
  minSimilarityPct = 65
): SimilarityMatch[] {
  if (ref.fieldDeltaUt === null || !features.length) return [];
  const scaleUt = Math.max(5, Math.abs(ref.fieldDeltaUt) * 0.35);
  const matches: SimilarityMatch[] = [];

  features.forEach((f, idx) => {
    const val = f.properties.delta_uT;
    const d = Math.abs(val - ref.fieldDeltaUt!) / scaleUt;
    const sim = Math.max(0, Math.min(100, Math.round(100 * Math.exp(-d * 0.7))));
    if (sim >= minSimilarityPct) {
      matches.push({
        id: `mag-${idx}`,
        source: 'mag',
        lat: f.geometry.coordinates[1],
        lon: f.geometry.coordinates[0],
        similarityPct: sim,
        distance: Number(d.toFixed(3)),
        deltaUt: Number(val.toFixed(2)),
        summary: `Manyetik sapma ${val.toFixed(1)} µT · GPS ±${f.properties.gps_accuracy_m.toFixed(1)} m`,
      });
    }
  });

  matches.sort((a, b) => b.similarityPct - a.similarityPct || a.distance - b.distance);
  return matches.slice(0, 20);
}

export function readStoredReferences(): ReferenceSignature[] {
  try {
    const raw = localStorage.getItem(REF_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (r): r is ReferenceSignature =>
        Boolean(r) &&
        typeof r.id === 'string' &&
        typeof r.lat === 'number' &&
        Number.isFinite(r.lat) &&
        typeof r.lon === 'number' &&
        Number.isFinite(r.lon)
    );
    const cleaned = valid.filter((r) => !/tuvalet/i.test(`${r.name || ''} ${r.notes || ''}`));
    if (cleaned.length !== valid.length) {
      persistReferences(cleaned);
    }
    return cleaned;
  } catch {
    return [];
  }
}

export function persistReferences(refs: ReferenceSignature[]): boolean {
  try {
    localStorage.setItem(REF_STORAGE_KEY, JSON.stringify(refs));
    return true;
  } catch {
    return false;
  }
}
