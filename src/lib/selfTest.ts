/**
 * Live diagnostic test suite verifying all core GeoScan engines and regression fixes
 * for every bug discovered in the original GeoScan 0.18 HTML file.
 */

import type { LatLon, TestCaseResult } from './types';
import { computeHydro } from './hydroEngine';
import { envStampIndex, evaluateFieldForm, hasSelfIntersection, insideParcel, parseDecimal, parseSciDecimal, polygonArea, sanitizeStoredState } from './geo';
import { sampleTileBilinear } from './dem';
import { buildDateWindow, gridForUyduItem, selectUyduScenes, summarizeUyduChip } from './satellite';
import { computeGprDepth, parseCSV, parseMagneticGeoJSON } from './parsers';
import { analyzeEmProfile, computeWavePhysics, scanRadarSimilarity, UPLOADED_EM_REFERENCE_PRESET } from './reference';
import { buildCommonUtmGrid, buildLayerStats, buildYearWindows, computeCompositeStack, pickEvenlySpacedScenes } from './anomalyStack';
import { cardinalFromBearing, collectGuidanceTargets, forwardBearingDeg, normalizeRelativeAngle, rankGuidanceTargets, turnInstructionFromVector } from './navigation';
import { buildWaterCsv, buildWaterGeoJson, type WaterSource } from './waterSources';
import {
  buildMagnetometerCsv,
  buildMagnetometerFeature,
  buildMagnetometerGeoJson,
  computeMagneticDeltaNt,
  computeMagneticDeltaUt,
  detectAnomalyLevel,
  magnitude3D,
} from './magnetometer';

function makeSyntheticGrid() {
  const rows = 9;
  const cols = 9;
  const z: number[] = [];
  const pts: LatLon[] = [];
  const core: boolean[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const center = r === 4 && c === 4;
      z.push(800 + Math.abs(r - 4) * 0.5 + Math.abs(c - 4) * 0.5 + (center ? -2.0 : 0));
      pts.push([39.7746 + (4 - r) * 0.00027, 30.5268 + (c - 4) * 0.00035]);
      core.push(r >= 1 && r <= 7 && c >= 1 && c <= 7);
    }
  }
  return { rows, cols, dx: 30, dy: 30, z, pts, core };
}

export function runGeoScanSelfTests(): TestCaseResult[] {
  const results: TestCaseResult[] = [];
  const check = (id: string, module: string, title: string, fn: () => string, bugRef?: string) => {
    try {
      const detail = fn();
      results.push({ id, module, title, bugRef, passed: true, detail });
    } catch (e) {
      results.push({
        id,
        module,
        title,
        bugRef,
        passed: false,
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const g = makeSyntheticGrid();

  check(
    'hydro-sink',
    '02B · Hydro',
    'Priority-Flood kapalı çukurluk ve aday üretimi',
    () => {
      const res = computeHydro({ ...g, soil: 'clay', geology: 'karst', rainMm: 50 });
      if (res.stats.closed_basin_count !== 1) throw new Error(`Beklenen 1 havza, bulunan ${res.stats.closed_basin_count}`);
      if (res.stats.max_depression_depth_m < 2) throw new Error('Çukurluk derinliği beklenenden düşük.');
      if (!res.candidates.water.length || !res.candidates.drainage.length || !res.candidates.void.length) {
        throw new Error('Aday listeleri eksik.');
      }
      return `1 havza · maks. dolma ${res.stats.max_depression_depth_m} m · S/D/B adayları tamam`;
    }
  );

  check(
    'hydro-nan-rain',
    '02B · Hydro',
    'Geçersiz/NaN yağış girdisi skorları bozmaz',
    () => {
      const res = computeHydro({ ...g, rainMm: Number.NaN });
      if (!Number.isFinite(res.stats.mean_drainage_risk)) throw new Error('mean_drainage_risk NaN oldu!');
      if (res.stats.rain_mm !== 50) throw new Error(`Varsayılan 50 mm yerine ${res.stats.rain_mm} döndü.`);
      return `NaN güvenli şekilde 50 mm yapıldı · ort. drenaj riski ${res.stats.mean_drainage_risk}`;
    },
    '0.18 hatası: Math.max(0, Math.min(300, NaN)) → NaN yayılımı düzeltildi'
  );

  check(
    'hydro-neg-gw',
    '02B · Hydro',
    'Negatif su tablası derinliği reddedilir',
    () => {
      let threw = false;
      try {
        computeHydro({ ...g, gwDepthM: -10 });
      } catch {
        threw = true;
      }
      if (!threw) throw new Error('Negatif derinlik kabul edildi.');
      return 'Negatif değer doğrulama hatasıyla engellendi';
    },
    '0.18 hatası: -10 m değeri "< 2 m" risk bonusu veriyordu'
  );

  check(
    'hydro-void-mag',
    '02B · Hydro',
    'Çukurluk (B) adayında manyetik faktör dahil edilir',
    () => {
      const res = computeHydro({ ...g, magPoints: [[30.5268, 39.7746, 80]] });
      if (!res.stats.magnetic_used) throw new Error('Manyetik veri kullanılmadı.');
      const flat = {
        ...g,
        z: new Array(g.z.length).fill(800),
        magPoints: [[30.5268, 39.7746, 80]] as [number, number, number][],
      };
      const flatRes = computeHydro(flat);
      const hasMag = flatRes.candidates.void.some((c) => c.top_factors.some((f) => f.includes('Manyetik')));
      if (!hasMag) throw new Error('Manyetik faktör top_factors içinde görünmüyor.');
      return 'Manyetik faktör 5 ağırlık içinde doğru sıralandı';
    },
    '0.18 hatası: voidWeightParts[i].slice(0, 4) 5. faktörü kesiyordu'
  );

  check(
    'uydu-numeric-epsg',
    '02C · Uydu',
    'Sayısal proj:code alanı çökmeden çözülür',
    () => {
      const item = {
        id: 'LC08_L2SP_178033',
        collection: 'landsat-c2-l2',
        properties: {
          'proj:code': 32636,
          'proj:transform': [30, 0, 250000, 0, -30, 4410000],
          'proj:shape': [2000, 2000],
        },
      };
      const grid = gridForUyduItem(item, [39.7746, 30.5268]);
      if (grid.code !== 32636) throw new Error('EPSG kodu yanlış.');
      return `EPSG:${grid.code} · 30 m pencere hizalandı`;
    },
    '0.18 hatası: sayısal proj:code.replace() TypeError veriyordu'
  );

  check(
    'uydu-date-guard',
    '02C · Uydu',
    'Boş/bozuk tarih kontrolü ve ±16 gün penceresi',
    () => {
      let threw = false;
      try {
        buildDateWindow('', false);
      } catch {
        threw = true;
      }
      if (!threw) throw new Error('Boş tarih RangeError öncesi yakalanmadı.');
      const win = buildDateWindow('2026-06-15', true);
      if (!win.startsWith('2026-05-30') || !win.includes('2026-07-01')) throw new Error('Tarih aralığı hatalı: ' + win);
      return '2026-05-30 / 2026-07-01 penceresi doğrulandı';
    },
    '0.18 hatası: boş tarih Invalid time value fırlatıyordu'
  );

  check(
    'uydu-chip-math',
    '02C · Uydu',
    'Landsat sıcaklık (K→°C) ve QA kalite maskeleme',
    () => {
      const raw = new Float32Array(121).fill(45000);
      const qa = new Uint16Array(121).fill(21824);
      const mask = new Uint8Array(121).fill(1);
      const sum = summarizeUyduChip('heat', [raw, qa, mask]);
      const c = sum.heat.cells[60];
      if (c === null || Math.abs(c - 29.6609) > 0.01) throw new Error('Sıcaklık dönüşümü hatalı.');
      const scenes = selectUyduScenes([], 'radar', '2026-06-15', false);
      if (scenes.length !== 0) throw new Error('Boş sahne listesi bekleniyordu.');
      return `Merkez ${c.toFixed(2)} °C · ${sum.heat.count} geçerli komşu`;
    }
  );

  check(
    'poly-self-intersect',
    '01 · Harita',
    'Kendi kendini kesen (papyon) parsel sınırı engellenir',
    () => {
      const bowtie: LatLon[] = [
        [39.77, 30.52],
        [39.78, 30.53],
        [39.77, 30.53],
        [39.78, 30.52],
      ];
      const square: LatLon[] = [
        [39.77, 30.52],
        [39.77, 30.53],
        [39.78, 30.53],
        [39.78, 30.52],
      ];
      if (!hasSelfIntersection(bowtie)) throw new Error('Kesişen sınır tespit edilemedi.');
      if (hasSelfIntersection(square)) throw new Error('Geçerli kare yanlış işaretlendi.');
      if (polygonArea(square) < 100000 || !insideParcel([39.775, 30.525], square)) {
        throw new Error('Alan veya iç nokta hesabı hatalı.');
      }
      return `Papyon yakalandı · kare alan ${(polygonArea(square) / 1000).toFixed(1)} dönüm`;
    },
    '0.18 hatası: "Sınırı bitir" düğmesi kesişen kenarları kontrol etmiyordu'
  );

  check(
    'storage-sanitize',
    '04 · Kayıtlar',
    'Bozuk localStorage kayıtları güvenli filtrelenir',
    () => {
      const clean = sanitizeStoredState({
        records: [{ lat: 'bozuk', lon: 30.4 }, { lat: 39.6, lon: 30.4, name: 'Test' }],
        boundary: [[99, 200], [39.6, 30.4]],
      });
      if (clean.records.length !== 1 || clean.records[0].name !== 'Test') {
        throw new Error('Bozuk kayıt filtrelenemedi.');
      }
      if (clean.boundary.length !== 0) throw new Error('Eksik sınır temizlenmedi.');
      return '1 bozuk kayıt ve 1 geçersiz sınır güvenle ayıklandı';
    },
    '0.18 hatası: bozuk kayıtlar renderRecords() içinde toFixed çökmesi yaratıyordu'
  );

  check(
    'dem-bilinear',
    '02D · DEM',
    'Bilinear Terrarium normalizasyonu',
    () => {
      // 2x2 uniform tile encoding 500 m: 500 + 32768 = 33268 = 129*256 + 244 + 0/256
      const data = new Uint8ClampedArray([
        129, 244, 0, 255, 129, 244, 0, 255,
        129, 244, 0, 255, 129, 244, 0, 255,
      ]);
      const val = sampleTileBilinear({ w: 2, h: 2, data }, 0.37, 0.62);
      if (Math.abs(val - 500) > 1e-6) throw new Error(`Beklenen 500 m, bulunan ${val}`);
      return 'Ağırlık toplamı (wsum) normalizasyonu doğrulandı (500,00 m)';
    },
    '0.18 hatası: 02D bilinear örnekleyicide wsum bölmesi eksikti'
  );

  check(
    'env-timestamp',
    '03 · Toprak',
    'Z veya offset içeren ISO zaman damgası',
    () => {
      const idx = envStampIndex(['2026-01-01T10:00:00Z', '2026-01-01T12:00:00+03:00', '2099-01-01T00:00Z'], Date.parse('2026-01-01T11:00:00Z'));
      if (idx !== 0) throw new Error(`Beklenen indeks 0, bulunan ${idx}`);
      return 'Çift "Z" ekleme hatası olmadan doğru saat seçildi';
    },
    '0.18 hatası: times[i] + "Z" ifadesi TZ bilgisi olan satırlarda NaN dönüyordu'
  );

  check(
    'csv-turkish-decimal',
    'LiDAR / CSV',
    'Noktalı virgüllü Türkçe ondalıklı CSV okunur',
    () => {
      const csv = 'lon;lat;z;class\n30,41683;39,61462;812,5;2';
      const pts = parseCSV(csv, '4326');
      if (pts.length !== 1 || Math.abs(pts[0].z - 812.5) > 1e-6 || pts[0].c !== 2) {
        throw new Error('Türkçe ondalık CSV ayrıştırılamadı.');
      }
      return `1 nokta okundu · Z=${pts[0].z} m · sınıf ${pts[0].c}`;
    },
    '0.18 hatası: /[;,\\s]+/ ayracı Türkçe ondalık virgülü sütun diye bölüyordu'
  );

  check(
    'mag-gpr-form',
    'Field / GPR / 05',
    'Manyetik GeoJSON, GPR derinlik ve 05 değerlendirme',
    () => {
      const mag = parseMagneticGeoJSON(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [30.5268, 39.7746] },
              properties: { kind: 'magnetic_field_measurement', delta_uT: 12.4, field_uT: 46512, gps_accuracy_m: 3.2 },
            },
            { type: 'Feature', geometry: { type: 'Point', coordinates: [999, 0] }, properties: {} },
          ],
        })
      );
      if (mag.valid.length !== 1 || mag.skipped !== 1) throw new Error('Manyetik filtre hatalı.');
      const gpr = computeGprDepth(parseDecimal('40,0'), parseDecimal('0,1'));
      if (Math.abs(gpr.depthM - 2.0) > 1e-6) throw new Error('GPR hesabı hatalı.');
      const evalItems = evaluateFieldForm({
        name: 'Kuzey',
        soil: 'clay',
        rock: 'marl',
        slope: 'low',
        water: 'long',
        hard: 'calc',
        depth: '60',
        crop: 'wet',
        infil: 'slow',
        notes: '',
      });
      if (evalItems.length < 5) throw new Error('Değerlendirme çıktısı eksik.');
      return `Manyetik 1/2 · GPR ${gpr.formatted} · ${evalItems.length} değerlendirme kuralı`;
    }
  );

  check(
    'ref-wave-physics',
    '07 · Referans',
    'Referans hedef için EM dalga boyu ve zayıflama',
    () => {
      const ph = computeWavePhysics({
        widthM: 3,
        lengthM: 3,
        depthMinM: 2,
        depthMaxM: 3,
        epsilonR: 16,
        conductivityMsM: 15,
        frequencyMhz: 250,
      });
      if (Math.abs(ph.velocityMPerNs - 0.074948) > 0.001) throw new Error('Dalga hızı hatalı.');
      if (ph.twtMinNs <= 50 || ph.twtMaxNs <= ph.twtMinNs) throw new Error('TWT aralığı hatalı.');
      if (Math.abs(ph.sarPixelCoveragePct - 9) > 0.01) throw new Error('SAR piksel kapsam oranı hatalı.');
      return `v=${ph.velocityMPerNs.toFixed(3)} m/ns · λ=${ph.wavelengthM.toFixed(2)} m · TWT ${ph.twtMinNs.toFixed(1)}–${ph.twtMaxNs.toFixed(1)} ns`;
    }
  );

  check(
    'ref-radar-similarity',
    '07 · Referans',
    'Referans radar (VV/VH) benzerlik matrisi taraması',
    () => {
      const ref = {
        id: 'r1',
        name: 'Test Ref',
        lat: 39.7746,
        lon: 30.5268,
        widthM: 3,
        lengthM: 3,
        depthMinM: 2,
        depthMaxM: 3,
        coverType: 'concrete' as const,
        soilPreset: 'moist_loam',
        createdAt: new Date().toISOString(),
        vvDb: -10,
        vvDeltaDb: 0,
        vhDb: -16,
        vhDeltaDb: 0,
        vvMinusVhDb: 6,
        radarDate: '2026-06-15',
        lstC: null,
        lstDeltaC: null,
        heatDate: null,
        fieldDeltaUt: null,
        fieldGprTwtNs: null,
        notes: '',
      };
      const vvCells = new Array(121).fill(-20);
      const vhCells = new Array(121).fill(-26);
      vvCells[60] = -10;
      vhCells[60] = -16;
      const mockRec = {
        kind: 'radar' as const,
        grid: {
          left: 278000,
          top: 4389000,
          step: 10,
          code: 32636,
          projection: '+proj=utm +zone=36 +datum=WGS84 +units=m +no_defs',
        },
        item: { id: 'TEST' },
        requested: '2026-06-15',
        summary: {
          vv: { cells: vvCells, median: -20, count: 120 },
          vh: { cells: vhCells, median: -26, count: 120 },
        },
      };
      const scan = scanRadarSimilarity(ref, mockRec, 80);
      if (scan.matches.length !== 1 || scan.matches[0].similarityPct !== 100) {
        throw new Error('Tam eşleşme tespit edilemedi.');
      }
      return `Merkez piksel %${scan.matches[0].similarityPct} eşleşti (uzaklık ${scan.matches[0].distance})`;
    }
  );

  check(
    'anomaly-temporal-stats',
    '08 · Anomali',
    'Çok zamanlı sapma ve eşit aralıklı sahne seçimi',
    () => {
      const picked = pickEvenlySpacedScenes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4);
      if (picked.length !== 4 || picked[0] !== 1 || picked[3] !== 10) {
        throw new Error('İlk ve son sahne korunmadı.');
      }
      const grid = Array(121).fill(-12);
      grid[60] = -8;
      const g1 = [...grid];
      const g2 = [...grid];
      const g3 = Array(121).fill(-12);
      g3[60] = -6;
      const stats = buildLayerStats('vv', [
        { date: '2026-06-01', grid: g1 },
        { date: '2026-08-01', grid: g2 },
        { date: '2026-10-01', grid: g3 },
      ], 0.3);
      if (stats.temporalDelta === null || Math.abs(stats.temporalDelta - 2) > 0.01) {
        throw new Error(`Beklenen temporalDelta +2, bulunan ${stats.temporalDelta}`);
      }
      if ((stats.centerAnomalyScore ?? 0) < 70) {
        throw new Error(`Kalıcı merkez anomali skoru beklenenden düşük: ${stats.centerAnomalyScore}`);
      }
      return `Zaman Δ=+${stats.temporalDelta.toFixed(2)} dB · merkez skor ${stats.centerAnomalyScore}/100`;
    }
  );

  check(
    'anomaly-composite-stack',
    '08 · Anomali',
    'Ortak 10 m UTM ızgarada çok sensörlü katman istifi',
    () => {
      const grid = buildCommonUtmGrid([39.7508142, 30.5431722], 10);
      if (grid.code !== 32636 || grid.step !== 10) throw new Error('UTM ızgarası hatalı.');
      const vvGrid = Array(121).fill(-12);
      vvGrid[60] = -7;
      const ndmiGrid = Array(121).fill(0.05);
      ndmiGrid[60] = -0.25;
      const emptyStats = buildLayerStats('lst', [], 0.3);
      const vv = buildLayerStats('vv', [{ date: '2026-06-01', grid: vvGrid }, { date: '2026-09-01', grid: vvGrid }], 0.3);
      const ndmi = buildLayerStats('ndmi', [{ date: '2026-06-01', grid: ndmiGrid }, { date: '2026-09-01', grid: ndmiGrid }], 0.02);
      const comp = computeCompositeStack({
        point: [39.7508142, 30.5431722],
        grid,
        generatedAt: new Date().toISOString(),
        windowMonths: 120,
        startDate: '2016-01-01',
        endDate: '2026-12-23',
        yearSpan: 10.9,
        orbitFilter: 'same',
        selectedOrbitState: 'ascending',
        radarPasses: [],
        opticalPasses: [],
        thermalPasses: [],
        weatherDays: [],
        layers: { vv, vh: emptyStats, ndmi, ndvi: emptyStats, refl: emptyStats, lst: emptyStats },
        errors: [],
      }, ['vv', 'ndmi']);
      const wins = buildYearWindows('2015-01-01', '2026-12-23');
      if (wins.length !== 12 || !wins[0].startsWith('2015-')) throw new Error('Yıllık arşiv bölme hatalı.');
      if (comp.hotspots[0]?.index !== 60 || comp.activeUsed.length !== 2) {
        throw new Error('İki katmanlı istifte merkez piksel en yüksek çıkmadı.');
      }
      if (!comp.hotspots[0].recommendation?.action || !comp.hotspots[0].recommendation?.reason) {
        throw new Error('Otomatik saha kontrol tavsiyesi üretilmedi.');
      }
      return `EPSG:${grid.code} · ${wins.length} yıl · merkez #1 (${comp.hotspots[0].recommendation.category})`;
    }
  );

  check(
    'guidance-navigation',
    'Yönlendirme',
    'En yakın anomali kerterizi, dönüş açısı ve sıralama',
    () => {
      const origin: LatLon = [39.75, 30.54];
      const brgNorth = forwardBearingDeg(origin, [39.751, 30.54]);
      if (brgNorth > 1 && brgNorth < 359) throw new Error(`Kuzey kerteriz hatalı: ${brgNorth}`);
      if (cardinalFromBearing(90) !== 'D' || cardinalFromBearing(225) !== 'GB') {
        throw new Error('Yön kısaltması hatalı.');
      }
      const rel = normalizeRelativeAngle(10, 350);
      if (Math.abs(rel - 20) > 0.01) throw new Error(`Bağıl dönüş açısı hatalı: ${rel}`);
      const ranked = rankGuidanceTargets(origin, [
        { id: 'far', source: 'stack', label: 'Uzak', score: 90, lat: 39.752, lon: 30.54, detail: '' },
        { id: 'near', source: 'ref', label: 'Yakın', score: 70, lat: 39.7502, lon: 30.54, detail: '' },
      ], 0);
      if (ranked[0].target.id !== 'near') throw new Error('En yakın hedef ilk sıraya gelmedi.');
      if (turnInstructionFromVector(4, 10, 6) !== 'Hedef bölgesine ulaştınız') {
        throw new Error('Varış uyarısı hatalı.');
      }
      return `Kuzey ${brgNorth.toFixed(1)}° · bağıl +${rel.toFixed(0)}° · en yakın ${ranked[0].distanceM.toFixed(1)} m`;
    }
  );

  check(
    'ref-em-profile-units',
    '07 · Referans',
    'EM/IP profil birimleri (εr, v, ASTER SWIR, σ, ΔB, IP, % güven) ve bilimsel gösterim',
    () => {
      const s1 = parseSciDecimal('4,18×10^7');
      const s2 = parseSciDecimal('4.18e7');
      if (!Number.isFinite(s1) || Math.abs(s1 - 4.18e7) > 1 || Math.abs(s2 - 4.18e7) > 1) {
        throw new Error('Bilimsel sayı ayrıştırma hatalı.');
      }
      if (!Number.isNaN(parseSciDecimal('geçersiz'))) {
        throw new Error('Geçersiz metin NaN dönmedi.');
      }
      const findings = analyzeEmProfile(UPLOADED_EM_REFERENCE_PRESET.emField);
      const epsOk = findings.find((f) => f.title.includes('εr=8.95'));
      if (!epsOk || epsOk.level !== 'ok') throw new Error('εr=8.95 / v=0.1002 m/ns tutarlılık kontrolü başarısız.');
      const sigmaWarn = findings.find((f) => f.title.includes('σ vs tenör'));
      const magWarn = findings.find((f) => f.title.includes('-1.3 nT'));
      const swirWarn = findings.find((f) => f.title.includes('ASTER SWIR'));
      const confWarn = findings.find((f) => f.title.includes('%96.8'));
      const ipOk = findings.find((f) => f.title.includes('28.4 mV/V'));
      if (!sigmaWarn || !magWarn || !swirWarn || !confWarn || !ipOk) {
        throw new Error('Beklenen EM/IP analiz bulgularından biri eksik.');
      }
      return `${findings.length} bulgu doğrulandı · εr=8,95 → v=0,1002 m/ns · σ=${s1.toExponential(2)} S/m`;
    }
  );

  check(
    'water-export-and-guidance',
    '09 · Su & Kamp',
    'Su kaynağı GeoJSON/CSV çıktısı ve yönlendirme entegrasyonu',
    () => {
      const sampleWater: WaterSource[] = [
        {
          id: 'node-101',
          kind: 'spring',
          label: 'Doğal Kaynak / Pınar',
          name: 'Çamlık Pınarı',
          lat: 39.7752,
          lon: 30.5275,
          distanceM: 92,
          drinkable: 'unknown',
          seasonal: false,
          safetyNote: 'Filtreleyin veya kaynatın.',
          walkMinutes: 1,
          sourceTag: 'natural=spring',
        },
      ];
      const gj = JSON.parse(buildWaterGeoJson(sampleWater));
      if (gj.features?.length !== 1 || gj.features[0].geometry.coordinates[0] !== 30.5275) {
        throw new Error('Su GeoJSON çıktısı hatalı.');
      }
      const csv = buildWaterCsv(sampleWater);
      if (!csv.startsWith('\uFEFF') || !csv.includes('Çamlık Pınarı')) {
        throw new Error('Su CSV çıktısı hatalı.');
      }
      const targets = collectGuidanceTargets({
        anomalyResult: null,
        anomalyActiveLayers: [],
        stackMinScore: 35,
        references: [
          {
            id: 'ref-em-1',
            name: 'EM Ref Test',
            lat: 39.7749,
            lon: 30.5271,
            widthM: 1.6,
            lengthM: 1.6,
            depthMinM: 2.3,
            depthMaxM: 2.9,
            coverType: 'earth',
            soilPreset: 'dry_loam',
            createdAt: new Date().toISOString(),
            targetType: 'mineral_em',
            emField: UPLOADED_EM_REFERENCE_PRESET.emField,
            vvDb: null,
            vvDeltaDb: null,
            vhDb: null,
            vhDeltaDb: null,
            vvMinusVhDb: null,
            radarDate: null,
            lstC: null,
            lstDeltaC: null,
            heatDate: null,
            fieldDeltaUt: -0.0013,
            fieldGprTwtNs: null,
            notes: '',
          },
        ],
        similarityMatches: [],
        hydroResult: null,
        magneticFeatures: [],
        magMinAbsUt: 8,
        waterSources: sampleWater,
        enabledSources: {
          stack: true,
          ref: true,
          hydro_void: true,
          hydro_water: true,
          hydro_drain: false,
          mag: true,
          water_osm: true,
        },
      });
      if (!targets.some((t) => t.id === 'water-node-101') || !targets.some((t) => t.id === 'saved-ref-ref-em-1')) {
        throw new Error('Su kaynağı veya kayıtlı referans yönlendirme listesine eklenmedi.');
      }
      return `GeoJSON + CSV OK · ${targets.length} yönlendirme hedefi hazır`;
    }
  );

  check(
    'phone-magnetometer',
    'Manyetometre',
    'Telefon manyetometresi |B|, ΔµT/ΔnT, anomali sınıfı ve GeoJSON/CSV uyumluluğu',
    () => {
      const mag = magnitude3D(30, 40, 0);
      if (Math.abs(mag - 50) > 1e-6) throw new Error(`Beklenen 50 µT, bulunan ${mag}`);
      const dUt = computeMagneticDeltaUt(61.5, 46.5);
      if (Math.abs(dUt - 15) > 1e-6) throw new Error(`Beklenen +15 µT, bulunan ${dUt}`);
      const dNt = computeMagneticDeltaNt(dUt);
      if (Math.abs(dNt - 15000) > 1e-6) throw new Error(`Beklenen 15000 nT, bulunan ${dNt}`);
      if (detectAnomalyLevel(dUt).level !== 'moderate') throw new Error('15 µT orta sapma olmalı.');
      if (detectAnomalyLevel(25).level !== 'strong') throw new Error('25 µT güçlü sapma olmalı.');
      const feat = buildMagnetometerFeature({
        coords: [39.7746, 30.5268],
        gpsAccuracyM: 3.5,
        fieldUt: 61.5,
        baselineUt: 46.5,
        x: 30,
        y: 40,
        z: 35.8,
        source: 'phone_magnetometer',
      });
      const parsed = parseMagneticGeoJSON(buildMagnetometerGeoJson([feat]));
      if (parsed.valid.length !== 1 || parsed.skipped !== 0) {
        throw new Error('Üretilen telefon manyetometresi GeoJSON parse edilemedi.');
      }
      const csv = buildMagnetometerCsv([feat]);
      if (!csv.includes('sapma_uT') || !csv.includes('phone_magnetometer')) {
        throw new Error('Manyetik CSV başlığı veya kaynak bilgisi eksik.');
      }
      return `|B| 50,0 µT · ΔB +15,0 µT (+15000 nT) · GeoJSON & CSV OK`;
    }
  );

  return results;
}
