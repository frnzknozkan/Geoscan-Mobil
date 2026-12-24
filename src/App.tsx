import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type L from 'leaflet';
import type {
  AnomalyLayerKey,
  AnomalyStackResult,
  BaseView,
  DemAnalysisResult,
  EnvSoilResult,
  FieldFormData,
  FieldRecord,
  HydroResult,
  LatLon,
  LidarPoint,
  MagneticFeature,
  MapMode,
  NdmiResult,
  PointScreenResult,
  ProfileResult,
  ReferenceSignature,
  SimilarityMatch,
  UyduRecord,
} from './lib/types';
import {
  DEFAULT_CENTER,
  downloadBlob,
  EMPTY_FORM,
  evaluateFieldForm,
  hasSelfIntersection,
  haversineDist,
  persistState,
  polygonArea,
  readStoredState,
  samePolygon,
} from './lib/geo';
import { sampleDemElevation } from './lib/dem';
import { persistReferences, readStoredReferences } from './lib/reference';
import { MapStage } from './components/MapStage';
import { DiagnosticsTab } from './components/DiagnosticsTab';
import { DemLabPanel, HydroPanel, PointScreenPanel } from './components/TerrainPanels';
import { SatellitePanels } from './components/SatellitePanels';
import { FieldFormPanel, LidarMagPanel, SoilPanel } from './components/FieldPanels';
import { ReferencePanel } from './components/ReferencePanel';
import { AnomalyStackPanel } from './components/AnomalyStackPanel';
import { FieldGuidancePanel } from './components/FieldGuidancePanel';
import { WaterSourcesPanel } from './components/WaterSourcesPanel';
import { MagnetometerPanel } from './components/MagnetometerPanel';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstall';
import { ALL_LAYER_KEYS, computeCompositeStack, LAYER_META } from './lib/anomalyStack';
import { collectGuidanceTargets, rankGuidanceTargets, type GuidanceSource } from './lib/navigation';
import { readWaterCache, type WaterScanCache, type WaterSource } from './lib/waterSources';
import {
  buildMagnetometerFeature,
  computeMagneticDeltaUt,
  detectAnomalyLevel,
  detectMagnetometerCapability,
  persistMagBaseline,
  persistMagFeatures,
  readStoredMagBaseline,
  readStoredMagFeatures,
  startPhoneMagnetometer,
  type LiveMagnetometerHandle,
  type MagnetometerReading,
} from './lib/magnetometer';
import { X, Download } from 'lucide-react';

type ActiveTab = 'anomali' | 'su' | 'referans' | 'manyeto' | 'arazi' | 'uydu' | 'saha' | 'testler';

export default function App() {
  const initial = readStoredState();
  const [activeTab, setActiveTab] = useState<ActiveTab>('anomali');
  const [activeView, setActiveView] = useState<BaseView>('sat');
  const [mode, setMode] = useState<MapMode>('point');
  const [point, setPoint] = useState<LatLon | null>(DEFAULT_CENTER);
  const [vertices, setVertices] = useState<LatLon[]>(initial.boundary);
  const [boundary, setBoundary] = useState<LatLon[]>(initial.boundary);
  const [records, setRecords] = useState<FieldRecord[]>(initial.records);
  const [form, setForm] = useState<FieldFormData>({ ...EMPTY_FORM });

  // Reference pit signatures, live draft footprint & similarity matches
  const [references, setReferences] = useState<ReferenceSignature[]>(() => readStoredReferences());
  const [similarityMatches, setSimilarityMatches] = useState<SimilarityMatch[]>([]);
  const [refDraft, setRefDraft] = useState<{ widthM: number; lengthM: number; depthMinM: number; depthMaxM: number }>({
    widthM: 2,
    lengthM: 2,
    depthMinM: 1,
    depthMaxM: 3,
  });

  // Multi-temporal multi-sensor anomaly stack
  const [anomalyResult, setAnomalyResult] = useState<AnomalyStackResult | null>(null);
  const [anomalyActiveLayers, setAnomalyActiveLayers] = useState<AnomalyLayerKey[]>(ALL_LAYER_KEYS);
  const [anomalyDisplayLayer, setAnomalyDisplayLayer] = useState<'composite' | AnomalyLayerKey>('composite');
  const [anomalyShowOnMap, setAnomalyShowOnMap] = useState(true);

  // Field guidance & live GPS navigation panel
  const [guidanceOpen, setGuidanceOpen] = useState(true);
  const [trackingActive, setTrackingActive] = useState(false);
  const [followGps, setFollowGps] = useState(true);
  const [gpsPos, setGpsPos] = useState<LatLon | null>(null);
  const [gpsAccuracyM, setGpsAccuracyM] = useState<number | null>(null);
  const [gpsHeadingDeg, setGpsHeadingDeg] = useState<number | null>(null);
  const [gpsStatus, setGpsStatus] = useState('');
  const [compassHeadingDeg, setCompassHeadingDeg] = useState<number | null>(null);
  const [compassActive, setCompassActive] = useState(false);
  const [lockedTargetId, setLockedTargetId] = useState<string | null>(null);
  const [visitedIds, setVisitedIds] = useState<string[]>([]);
  const [stackMinScore, setStackMinScore] = useState(35);
  // Outdoor water source finder (mountaineering / camping / fieldwork)
  const [waterCache, setWaterCache] = useState<WaterScanCache | null>(() => readWaterCache());
  const [showWaterSources, setShowWaterSources] = useState(true);

  const [enabledSources, setEnabledSources] = useState<Record<GuidanceSource, boolean>>({
    stack: true,
    ref: true,
    hydro_void: true,
    hydro_water: true,
    hydro_drain: false,
    mag: true,
    water_osm: true,
  });
  const watchIdRef = useRef<number | null>(null);
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);

  // Analysis results
  const [demResult, setDemResult] = useState<DemAnalysisResult | null>(null);
  const [profileLine, setProfileLine] = useState<LatLon[]>([]);
  const [profileResult, setProfileResult] = useState<ProfileResult | null>(null);
  const [hydroResult, setHydroResult] = useState<HydroResult | null>(null);
  const [hydroLayerMode, setHydroLayerMode] = useState<'drainage' | 'water' | 'void' | 'off'>('drainage');
  const [hydroFocusCode, setHydroFocusCode] = useState<{ code: string; ts: number } | null>(null);
  const [ndmiResult, setNdmiResult] = useState<NdmiResult | null>(null);
  const [uyduRecord, setUyduRecord] = useState<UyduRecord | null>(null);
  const [uyduShowOutline, setUyduShowOutline] = useState(true);
  const [screenResult, setScreenResult] = useState<PointScreenResult | null>(null);
  const [envData, setEnvData] = useState<EnvSoilResult | null>(null);
  const [envFocusTrigger, setEnvFocusTrigger] = useState(0);

  // WMS / SoilGrids / Google optional overlays
  const [soilGrids, setSoilGrids] = useState({ prop: 'clay', depth: '0-5cm', opacity: 55, on: false });
  const [soilGridsStatus, setSoilGridsStatus] = useState('Parsel çizmeden de bölgesel katmanı açabilirsiniz.');
  const [wmsId, setWmsId] = useState('');
  const [wmsLayer, setWmsLayer] = useState('TRUE-COLOR');
  const [wmsFrom, setWmsFrom] = useState(() => new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [wmsTo, setWmsTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [wmsOpacity, setWmsOpacity] = useState(85);
  const [wmsOn, setWmsOn] = useState(false);
  const [wmsStatus, setWmsStatus] = useState('');
  const [googleKey, setGoogleKey] = useState('');
  const [googleStatus, setGoogleStatus] = useState('');

  // LiDAR & Magnetic Field overlays (phone magnetometer persists recorded features locally)
  const [lidarPoints, setLidarPoints] = useState<LidarPoint[]>([]);
  const [lidarFitTrigger, setLidarFitTrigger] = useState(0);
  const [magneticFeatures, setMagneticFeatures] = useState<MagneticFeature[]>(() => readStoredMagFeatures());
  const [magneticVisible, setMagneticVisible] = useState(true);
  const [magneticFitTrigger, setMagneticFitTrigger] = useState(0);
  const [stacOutline, setStacOutline] = useState<GeoJSON.GeoJsonObject | null>(null);

  // Live phone hardware magnetometer state (persists across tab switches)
  const [magActive, setMagActive] = useState(false);
  const [magReading, setMagReading] = useState<MagnetometerReading | null>(null);
  const [magHistory, setMagHistory] = useState<MagnetometerReading[]>([]);
  const [magBaselineUt, setMagBaselineUt] = useState<number | null>(() => readStoredMagBaseline());
  const [magStatus, setMagStatus] = useState('');
  const [magAudioOn, setMagAudioOn] = useState(false);
  const [magAutoLog, setMagAutoLog] = useState(false);
  const [magAutoLogMinMeters, setMagAutoLogMinMeters] = useState(3);
  const [prefillDeltaUt, setPrefillDeltaUt] = useState<{ value: number; ts: number } | null>(null);
  const magCapability = useMemo(() => detectMagnetometerCapability(), []);
  const magHandleRef = useRef<LiveMagnetometerHandle | null>(null);
  const magReadingRef = useRef<MagnetometerReading | null>(null);
  const lastAutoLogPosRef = useRef<LatLon | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastBeepTsRef = useRef<number>(0);

  // Map focus, toast & custom confirmation modal (zero window.confirm)
  const [focusTrigger, setFocusTrigger] = useState<{ point: LatLon; zoom: number; ts: number } | null>(null);
  const [toast, setToast] = useState('');
  const [wipeModalOpen, setWipeModalOpen] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 6500);
    return () => clearTimeout(t);
  }, [toast]);

  const ensureSatView = useCallback(() => {
    setActiveView((prev) => (prev === 'sat' || prev === 'road' || prev === 'sentinel' ? prev : 'sat'));
  }, []);

  const handlePickPoint = useCallback(
    (p: LatLon, zoom = false) => {
      if (zoom) ensureSatView();
      setPoint(p);
      setEnvData(null);
      setScreenResult(null);
      if (zoom) setFocusTrigger({ point: p, zoom: 18, ts: Date.now() });
      showToast(`Nokta seçildi: ${p[0].toFixed(6)}, ${p[1].toFixed(6)}`);
    },
    [ensureSatView, showToast]
  );

  // Invalidate boundary-dependent analyses when vertices change
  const invalidateBoundaryResults = useCallback(() => {
    setDemResult(null);
    setHydroResult(null);
    setNdmiResult(null);
    setEnvData(null);
  }, []);

  const handleAddVertex = useCallback(
    (p: LatLon) => {
      invalidateBoundaryResults();
      setVertices((prev) => {
        const next = [...prev, p];
        showToast(`${next.length} köşe seçildi.`);
        return next;
      });
    },
    [invalidateBoundaryResults, showToast]
  );

  const handleUndoVertex = () => {
    invalidateBoundaryResults();
    setVertices((prev) => prev.slice(0, -1));
    showToast('Son köşe kaldırıldı.');
  };

  const handleFinishBoundary = () => {
    if (vertices.length < 3 || polygonArea(vertices) < 1) {
      showToast('Geçerli bir sınır için en az üç farklı köşe gerekir.');
      return;
    }
    // BUG FIX: reject self-intersecting bowtie polygons
    if (hasSelfIntersection(vertices)) {
      showToast('Hata: Tarla sınırı kenarları birbiriyle kesişiyor. Lütfen köşeleri sırayla çizin.');
      return;
    }
    const clean = vertices.slice();
    setBoundary(clean);
    persistState({ records, boundary: clean });
    setMode('point');
    showToast('Tarla sınırı doğrulandı ve kaydedildi.');
  };

  const handleClearBoundary = () => {
    invalidateBoundaryResults();
    setVertices([]);
    setBoundary([]);
    persistState({ records, boundary: [] });
    showToast('Tarla sınırı temizlendi.');
  };

  // Profile two-point picker
  const handlePickProfilePoint = useCallback(
    async (p: LatLon) => {
      const next = [...profileLine, p];
      if (next.length === 1) {
        setProfileLine(next);
        showToast('İkinci kesit noktasını haritada seçin.');
        return;
      }
      const ab = next.slice(0, 2);
      setProfileLine(ab);
      setMode('point');
      const d = haversineDist(ab[0], ab[1]);
      if (d < 60 || d > 20000) {
        showToast('Kesit uzunluğu 60 m–20 km arasında olmalı.');
        return;
      }
      showToast('Kesit yükseklikleri okunuyor…');
      try {
        const n = Math.min(100, Math.max(3, Math.floor(d / 30) + 1));
        const pts: LatLon[] = Array.from({ length: n }, (_, i) => [
          ab[0][0] + (i / (n - 1)) * (ab[1][0] - ab[0][0]),
          ab[0][1] + (i / (n - 1)) * (ab[1][1] - ab[0][1]),
        ]);
        const z = await Promise.all(pts.map((q) => sampleDemElevation(q, true)));
        const lo = Math.min(...z);
        const hi = Math.max(...z);
        setProfileResult({
          distance_m: d,
          points: pts.map((q, i) => ({ lat: q[0], lon: q[1], distance_m: (d * i) / (n - 1), elevation_m: z[i] })),
          lo,
          hi,
          netSlopePct: ((z[n - 1] - z[0]) / d) * 100,
        });
        showToast('Arazi kesiti hazır.');
      } catch (e) {
        showToast('Kesit hatası: ' + (e instanceof Error ? e.message : String(e)));
      }
    },
    [profileLine, showToast]
  );

  const handleGps = () => {
    if (!navigator.geolocation) {
      showToast('Bu tarayıcı GPS desteklemiyor.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        handlePickPoint([pos.coords.latitude, pos.coords.longitude], true);
        showToast(`GPS konumu alındı (±${Math.round(pos.coords.accuracy)} m).`);
      },
      () => showToast('GPS izni verilmedi veya konum alınamadı.'),
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  const handleSaveRecord = () => {
    if (!point) {
      showToast('Önce geçerli bir gözlem noktası seçin.');
      return;
    }
    if (form.depth !== '' && (!Number.isFinite(Number(form.depth)) || Number(form.depth) < 0 || Number(form.depth) > 2000)) {
      showToast('Derinlik 0–2000 cm arasında olmalı.');
      return;
    }
    const next: FieldRecord[] = [
      ...records,
      { ...form, lat: point[0], lon: point[1], date: new Date().toISOString() },
    ];
    setRecords(next);
    const ok = persistState({ records: next, boundary });
    showToast(ok ? 'Saha gözlemi kaydedildi.' : 'Kayıt oturumda tutuldu; yerel depolama başarısız.');
  };

  const handleOpenRecord = useCallback(
    (r: FieldRecord) => {
      setForm({
        name: r.name,
        soil: r.soil,
        rock: r.rock,
        slope: r.slope,
        water: r.water,
        hard: r.hard,
        depth: r.depth,
        crop: r.crop,
        infil: r.infil,
        notes: r.notes,
      });
      handlePickPoint([r.lat, r.lon], true);
      setActiveTab('saha');
    },
    [handlePickPoint]
  );

  const handleExportGeoJson = () => {
    const features: GeoJSON.Feature[] = records.map((r) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [r.lon, r.lat] },
      properties: { ...r, assessment: evaluateFieldForm(r) },
    }));
    if (boundary.length >= 3 && samePolygon(vertices, boundary)) {
      const ring = boundary.map((p) => [p[1], p[0]]);
      ring.push(ring[0]);
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: { name: 'Tarla sınırı', area_m2: polygonArea(boundary) },
      });
    }
    if (!features.length) {
      showToast('Dışa aktarılacak kayıt veya sınır yok.');
      return;
    }
    downloadBlob('GeoScan_saha.geojson', 'application/geo+json', JSON.stringify({ type: 'FeatureCollection', features }, null, 2));
    showToast('GeoJSON dosyası hazırlandı.');
  };

  const handleSaveReference = (ref: ReferenceSignature) => {
    const next = [ref, ...references];
    setReferences(next);
    persistReferences(next);
    showToast(`Referans kaydedildi: ${ref.name}`);
  };

  const handleDeleteReference = (id: string) => {
    const next = references.filter((r) => r.id !== id);
    setReferences(next);
    persistReferences(next);
    showToast('Referans silindi.');
  };

  const anomalyOverlay = useMemo(() => {
    if (!anomalyResult || !anomalyShowOnMap) return null;
    const visible = anomalyShowOnMap && activeTab === 'anomali';
    if (anomalyDisplayLayer === 'composite') {
      const comp = computeCompositeStack(anomalyResult, anomalyActiveLayers);
      return {
        result: anomalyResult,
        scores: comp.compositeGrid,
        label: `Birleşik İstif (${comp.activeUsed.length} katman)`,
        show: visible,
      };
    }
    return {
      result: anomalyResult,
      scores: anomalyResult.layers[anomalyDisplayLayer].scoreGrid,
      label: LAYER_META[anomalyDisplayLayer].shortLabel,
      show: visible,
    };
  }, [anomalyResult, anomalyActiveLayers, anomalyDisplayLayer, anomalyShowOnMap, activeTab]);

  // Live GPS watchPosition tracking for field anomaly navigation
  useEffect(() => {
    if (!trackingActive) {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      return;
    }
    if (!navigator.geolocation) {
      setGpsStatus('Bu tarayıcı canlı GPS desteklemiyor; harita noktası ile yönlendirme aktif.');
      setTrackingActive(false);
      return;
    }
    setGpsStatus('GPS sinyali bekleniyor…');
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const coords: LatLon = [pos.coords.latitude, pos.coords.longitude];
        setGpsPos(coords);
        setGpsAccuracyM(Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null);
        if (typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading) && (pos.coords.speed ?? 0) > 0.4) {
          setGpsHeadingDeg(pos.coords.heading);
        }
        setGpsStatus('');
        if (followGps && mapInstance) {
          mapInstance.panTo(coords, { animate: true, duration: 0.4 });
        }
      },
      (err) => {
        setGpsStatus(
          err.code === 1
            ? 'GPS izni verilmedi. Haritadaki seçili nokta ile yönlendirme devam ediyor.'
            : 'GPS konumu alınamadı; açık alanda tekrar deneyin.'
        );
      },
      { enableHighAccuracy: true, maximumAge: 1500, timeout: 15000 }
    );
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [trackingActive, followGps, mapInstance]);

  // Device compass listener (Android absolute orientation + iOS webkitCompassHeading)
  useEffect(() => {
    if (!compassActive) return;
    const onOrientation = (ev: DeviceOrientationEvent) => {
      const webkit = (ev as DeviceOrientationEvent & { webkitCompassHeading?: number }).webkitCompassHeading;
      if (typeof webkit === 'number' && Number.isFinite(webkit)) {
        setCompassHeadingDeg(((webkit % 360) + 360) % 360);
      } else if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
        setCompassHeadingDeg((360 - ev.alpha) % 360);
      }
    };
    window.addEventListener('deviceorientationabsolute', onOrientation as EventListener, true);
    window.addEventListener('deviceorientation', onOrientation as EventListener, true);
    return () => {
      window.removeEventListener('deviceorientationabsolute', onOrientation as EventListener, true);
      window.removeEventListener('deviceorientation', onOrientation as EventListener, true);
    };
  }, [compassActive]);

  const handleRequestCompass = useCallback(async () => {
    const devOri = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    if (devOri && typeof devOri.requestPermission === 'function') {
      try {
        const perm = await devOri.requestPermission();
        if (perm !== 'granted') {
          showToast('Pusula sensörü izni verilmedi.');
          return;
        }
      } catch {
        showToast('Pusula sensörü etkinleştirilemedi.');
        return;
      }
    }
    setCompassActive(true);
    showToast('Cihaz pusulası etkinleştirildi. Telefonu yatay tutun.');
  }, [showToast]);

  const guidanceOrigin = trackingActive && gpsPos ? gpsPos : point;
  const headingDeg = compassHeadingDeg !== null ? compassHeadingDeg : gpsHeadingDeg;
  const headingSource: 'compass' | 'gps' | 'none' =
    compassHeadingDeg !== null ? 'compass' : gpsHeadingDeg !== null ? 'gps' : 'none';

  // Persist recorded/imported magnetic measurements locally
  const updateMagneticFeatures = useCallback((next: MagneticFeature[] | ((prev: MagneticFeature[]) => MagneticFeature[])) => {
    setMagneticFeatures((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      persistMagFeatures(resolved);
      return resolved;
    });
  }, []);

  const handleSetMagBaseline = useCallback((val: number | null) => {
    setMagBaselineUt(val);
    persistMagBaseline(val);
  }, []);

  // Optional Web Audio pitch-scaled beep when magnetic deviation rises
  const playMagBeep = useCallback((absDeltaUt: number) => {
    if (!magAudioOn || absDeltaUt < 3) return;
    const now = Date.now();
    const minIntervalMs = absDeltaUt >= 20 ? 180 : absDeltaUt >= 8 ? 340 : 650;
    if (now - lastBeepTsRef.current < minIntervalMs) return;
    lastBeepTsRef.current = now;
    try {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtor();
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = Math.min(1200, 320 + absDeltaUt * 28);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.09);
    } catch {
      // ignore audio restrictions
    }
  }, [magAudioOn]);

  // Live phone hardware magnetometer lifecycle
  useEffect(() => {
    if (!magActive) {
      magHandleRef.current?.stop();
      magHandleRef.current = null;
      return;
    }
    let cancelled = false;
    setMagStatus('Manyetometre sensörü başlatılıyor…');
    startPhoneMagnetometer(
      (reading) => {
        if (cancelled) return;
        magReadingRef.current = reading;
        setMagReading(reading);
        setMagHistory((prev) => {
          const next = prev.length >= 80 ? [...prev.slice(-79), reading] : [...prev, reading];
          return next;
        });
        setMagBaselineUt((prev) => {
          if (prev !== null) return prev;
          persistMagBaseline(reading.fieldUt);
          return Number(reading.fieldUt.toFixed(2));
        });
        setMagStatus('');
      },
      (errMsg) => {
        if (cancelled) return;
        setMagStatus(errMsg);
        setMagActive(false);
        showToast(errMsg);
      },
      10
    ).then((handle) => {
      if (cancelled) {
        handle?.stop();
        return;
      }
      magHandleRef.current = handle;
    });
    return () => {
      cancelled = true;
      magHandleRef.current?.stop();
      magHandleRef.current = null;
    };
  }, [magActive, showToast]);

  const magDeltaUt = useMemo(
    () => (magReading ? computeMagneticDeltaUt(magReading.fieldUt, magBaselineUt) : null),
    [magReading, magBaselineUt]
  );
  const magLevel = useMemo(
    () => detectAnomalyLevel(magDeltaUt !== null ? Math.abs(magDeltaUt) : 0),
    [magDeltaUt]
  );

  // Trigger audio beep on live deviation updates
  useEffect(() => {
    if (!magActive || !magAudioOn || magDeltaUt === null) return;
    playMagBeep(Math.abs(magDeltaUt));
  }, [magActive, magAudioOn, magDeltaUt, magReading, playMagBeep]);

  // Auto walk-log: record a phone magnetometer point every N meters walked while GPS tracking is active
  useEffect(() => {
    if (!magAutoLog || !magActive || !trackingActive || !gpsPos || !magReadingRef.current) return;
    const prev = lastAutoLogPosRef.current;
    if (prev && haversineDist(prev, gpsPos) < magAutoLogMinMeters) return;
    lastAutoLogPosRef.current = gpsPos;
    const r = magReadingRef.current;
    const feat = buildMagnetometerFeature({
      coords: gpsPos,
      gpsAccuracyM,
      fieldUt: r.fieldUt,
      baselineUt: magBaselineUt,
      x: r.x,
      y: r.y,
      z: r.z,
      source: 'phone_magnetometer',
      note: 'Otomatik yürüme kaydı',
    });
    updateMagneticFeatures((old) => [...old, feat]);
    setMagneticVisible(true);
  }, [magAutoLog, magActive, trackingActive, gpsPos, gpsAccuracyM, magAutoLogMinMeters, magBaselineUt, updateMagneticFeatures]);

  const handleToggleMag = useCallback(() => {
    setMagActive((prev) => {
      const next = !prev;
      if (next) showToast('Telefon manyetometresi başlatılıyor…');
      else showToast('Telefon manyetometresi durduruldu.');
      return next;
    });
  }, [showToast]);

  const handleQuickLogMag = useCallback(() => {
    if (!magReading) {
      showToast('Kaydedilecek canlı manyetometre okuması yok.');
      return;
    }
    if (!guidanceOrigin) {
      showToast('Önce haritada nokta seçin veya Canlı GPS başlatın.');
      return;
    }
    const feat = buildMagnetometerFeature({
      coords: guidanceOrigin,
      gpsAccuracyM: trackingActive && gpsPos ? gpsAccuracyM : 5,
      fieldUt: magReading.fieldUt,
      baselineUt: magBaselineUt,
      x: magReading.x,
      y: magReading.y,
      z: magReading.z,
      source: 'phone_magnetometer',
    });
    updateMagneticFeatures((prev) => [...prev, feat]);
    setMagneticVisible(true);
    showToast(`Manyetik nokta kaydedildi: ${feat.properties.delta_uT >= 0 ? '+' : ''}${feat.properties.delta_uT.toFixed(2)} µT`);
  }, [magReading, guidanceOrigin, trackingActive, gpsPos, gpsAccuracyM, magBaselineUt, updateMagneticFeatures, showToast]);

  const allGuidanceTargets = useMemo(
    () =>
      collectGuidanceTargets({
        anomalyResult,
        anomalyActiveLayers,
        stackMinScore,
        references,
        similarityMatches,
        hydroResult,
        magneticFeatures,
        magMinAbsUt: 8,
        waterSources: waterCache?.items ?? [],
        enabledSources,
      }),
    [anomalyResult, anomalyActiveLayers, stackMinScore, references, similarityMatches, hydroResult, magneticFeatures, waterCache, enabledSources]
  );

  const visitedSet = useMemo(() => new Set(visitedIds), [visitedIds]);

  const rankedGuidanceTargets = useMemo(() => {
    if (!guidanceOrigin) return [];
    const remaining = allGuidanceTargets.filter((t) => !visitedSet.has(t.id) || t.id === lockedTargetId);
    return rankGuidanceTargets(guidanceOrigin, remaining, headingDeg);
  }, [guidanceOrigin, allGuidanceTargets, visitedSet, lockedTargetId, headingDeg]);

  const activeGuidanceVector = useMemo(() => {
    if (!rankedGuidanceTargets.length) return null;
    if (lockedTargetId) {
      const locked = rankedGuidanceTargets.find((v) => v.target.id === lockedTargetId);
      if (locked) return locked;
    }
    return rankedGuidanceTargets[0];
  }, [rankedGuidanceTargets, lockedTargetId]);

  const guidanceOverlay = useMemo(
    () => ({
      origin: guidanceOrigin,
      gpsPos: trackingActive ? gpsPos : null,
      gpsAccuracyM: trackingActive ? gpsAccuracyM : null,
      activeVector: activeGuidanceVector,
      show: guidanceOpen || trackingActive,
    }),
    [guidanceOrigin, trackingActive, gpsPos, gpsAccuracyM, activeGuidanceVector, guidanceOpen]
  );

  const navItems: { id: ActiveTab; label: string }[] = [
    { id: 'anomali', label: 'Anomali' },
    { id: 'su', label: 'Su & Kamp' },
    { id: 'referans', label: 'Referans' },
    { id: 'manyeto', label: 'Manyetometre' },
    { id: 'arazi', label: 'Arazi' },
    { id: 'uydu', label: 'Uydu' },
    { id: 'saha', label: 'Saha' },
    { id: 'testler', label: 'Testler' },
  ];

  return (
    <div className="min-h-screen bg-[#0b1210] text-[#e8f0ec] flex flex-col">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-50 border-b border-[#23332e] bg-[#0b1210]/95 backdrop-blur-sm no-print">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 h-14 flex items-center justify-between gap-8">
          <a
            href="#sec-map"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="text-lg font-bold tracking-tight text-[#e8f0ec] whitespace-nowrap shrink-0"
          >
            GeoScan
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#8ea39a]">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer pb-0.5 ${
                  activeTab === item.id
                    ? 'text-[#a3e670] border-b border-[#a3e670]'
                    : 'hover:text-[#e8f0ec]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={handleExportGeoJson}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> GeoJSON İndir
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-4 space-y-4">
        {/* Dominant Interactive Map Stage */}
        <MapStage
          activeView={activeView}
          onChangeView={setActiveView}
          mode={mode}
          onChangeMode={setMode}
          point={point}
          onPickPoint={handlePickPoint}
          vertices={vertices}
          boundary={boundary}
          onAddVertex={handleAddVertex}
          onUndoVertex={handleUndoVertex}
          onFinishBoundary={handleFinishBoundary}
          onClearBoundary={handleClearBoundary}
          onPickProfilePoint={handlePickProfilePoint}
          profileLine={profileLine}
          records={records}
          onOpenRecord={handleOpenRecord}
          demResult={demResult}
          hydroResult={hydroResult}
          hydroLayerMode={hydroLayerMode}
          hydroFocusCode={hydroFocusCode}
          ndmiResult={ndmiResult}
          moistOverlay={null}
          moistOpacity={60}
          soilGrids={soilGrids}
          onSoilGridsStatus={setSoilGridsStatus}
          wmsConfig={{ id: wmsId, layer: wmsLayer, from: wmsFrom, to: wmsTo, opacity: wmsOpacity, on: wmsOn }}
          onWmsStatus={setWmsStatus}
          lidarPoints={lidarPoints}
          lidarFitTrigger={lidarFitTrigger}
          magneticFeatures={magneticFeatures}
          magneticVisible={magneticVisible}
          magneticFitTrigger={magneticFitTrigger}
          stacOutline={stacOutline}
          uyduRecord={uyduRecord}
          uyduShowOutline={uyduShowOutline}
          screenResult={screenResult}
          envMarkerData={envData}
          envFocusTrigger={envFocusTrigger}
          focusTrigger={focusTrigger}
          googleKey={googleKey}
          onGoogleStatus={setGoogleStatus}
          onStatus={showToast}
          onGps={handleGps}
          onMapReady={setMapInstance}
          referenceSignatures={references}
          similarityMatches={similarityMatches}
          anomalyOverlay={anomalyOverlay}
          guidanceOverlay={guidanceOverlay}
          guidanceOpen={guidanceOpen}
          onToggleGuidance={() => setGuidanceOpen((o) => !o)}
          waterSources={waterCache?.items ?? []}
          showWaterSources={showWaterSources}
          refDraft={refDraft}
          showRefDraft={activeTab === 'referans'}
          viewRefreshKey={activeTab}
        />

        {/* Field Guidance Panel (visible across all tabs while scanning) */}
        <FieldGuidancePanel
          open={guidanceOpen}
          onClose={() => setGuidanceOpen(false)}
          trackingActive={trackingActive}
          onToggleTracking={() => setTrackingActive((v) => !v)}
          followGps={followGps}
          onToggleFollowGps={() => setFollowGps((v) => !v)}
          gpsPos={gpsPos}
          gpsAccuracyM={gpsAccuracyM}
          gpsStatus={gpsStatus}
          headingDeg={headingDeg}
          headingSource={headingSource}
          onRequestCompass={handleRequestCompass}
          mapPoint={point}
          magActive={magActive}
          onToggleMag={handleToggleMag}
          magFieldUt={magReading?.fieldUt ?? null}
          magDeltaUt={magDeltaUt}
          magLevelColor={magLevel.color}
          onQuickLogMag={handleQuickLogMag}
          onOpenMagTab={() => setActiveTab('manyeto')}
          rankedTargets={rankedGuidanceTargets}
          totalAvailable={allGuidanceTargets.length}
          activeVector={activeGuidanceVector}
          lockedTargetId={lockedTargetId}
          onLockTarget={setLockedTargetId}
          visitedIds={visitedIds}
          onToggleVisited={(id) => {
            setVisitedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
            if (lockedTargetId === id) setLockedTargetId(null);
          }}
          onResetVisited={() => {
            setVisitedIds([]);
            setLockedTargetId(null);
            showToast('Kontrol edildi listesi sıfırlandı.');
          }}
          enabledSources={enabledSources}
          onToggleSource={(src) => setEnabledSources((prev) => ({ ...prev, [src]: !prev[src] }))}
          stackMinScore={stackMinScore}
          onChangeStackMinScore={setStackMinScore}
          onFocusCoords={(p, zoom) => {
            ensureSatView();
            setFocusTrigger({ point: p, zoom: zoom ?? 19, ts: Date.now() });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />

        {/* Workspace Mode Tabs (also visible on mobile where header nav collapses) */}
        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#111b18] border border-[#23332e] rounded-xl w-fit no-print">
          {([
            ['anomali', '08 · Anomali İstifi'],
            ['su', '09 · Su & Kamp'],
            ['referans', '07 · Referans'],
            ['manyeto', 'Manyetometre'],
            ['arazi', '02 · Arazi & Hidroloji'],
            ['uydu', '02C/06 · Uydu & STAC'],
            ['saha', '03–05 · Toprak, Saha & LiDAR'],
            ['testler', 'Hata Test Merkezi'],
          ] as [ActiveTab, string][]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === id
                  ? 'bg-[#a3e670] text-[#0c1a0e] font-semibold'
                  : 'text-[#8ea39a] hover:text-[#e8f0ec]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Active Module Workspace */}
        {activeTab === 'anomali' && (
          <AnomalyStackPanel
            point={point}
            result={anomalyResult}
            onResult={setAnomalyResult}
            activeLayers={anomalyActiveLayers}
            onChangeActiveLayers={setAnomalyActiveLayers}
            mapDisplayLayer={anomalyDisplayLayer}
            onChangeMapDisplayLayer={setAnomalyDisplayLayer}
            showOnMap={anomalyShowOnMap}
            onToggleShowOnMap={setAnomalyShowOnMap}
            onFocusPoint={(p, zoom) => handlePickPoint(p, Boolean(zoom))}
            onFocusMapOnly={(p, zoom) => {
              ensureSatView();
              setFocusTrigger({ point: p, zoom: zoom ?? 19, ts: Date.now() });
            }}
            onEnsureSatView={ensureSatView}
          />
        )}

        {activeTab === 'su' && (
          <WaterSourcesPanel
            origin={guidanceOrigin}
            waterCache={waterCache}
            onWaterCache={(cache) => {
              setWaterCache(cache);
              setShowWaterSources(true);
              showToast(`${cache.items.length} su kaynağı bulundu ve çevrimdışı için kaydedildi.`);
            }}
            showOnMap={showWaterSources}
            onToggleShowOnMap={setShowWaterSources}
            onFocusWater={(w: WaterSource) => {
              ensureSatView();
              setFocusTrigger({ point: [w.lat, w.lon], zoom: 17, ts: Date.now() });
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onGuideToWater={(w: WaterSource) => {
              setShowWaterSources(true);
              setEnabledSources((prev) => ({ ...prev, water_osm: true }));
              setLockedTargetId(`water-${w.id}`);
              setGuidanceOpen(true);
              ensureSatView();
              setFocusTrigger({ point: [w.lat, w.lon], zoom: 16, ts: Date.now() });
              window.scrollTo({ top: 0, behavior: 'smooth' });
              showToast(`Yönlendirme hedefi: ${w.name}`);
            }}
            onEnsureSatView={ensureSatView}
          />
        )}

        {activeTab === 'referans' && (
          <ReferencePanel
            point={point}
            guidanceOrigin={guidanceOrigin}
            references={references}
            onSaveReference={handleSaveReference}
            onDeleteReference={handleDeleteReference}
            onSelectPoint={(p, zoom) => handlePickPoint(p, zoom)}
            onGuideToTarget={(p, targetId, label) => {
              setEnabledSources((prev) => ({ ...prev, ref: true }));
              setLockedTargetId(targetId);
              setGuidanceOpen(true);
              ensureSatView();
              setFocusTrigger({ point: p, zoom: 18, ts: Date.now() });
              window.scrollTo({ top: 0, behavior: 'smooth' });
              showToast(`Referans yönlendirme hedefi: ${label}`);
            }}
            magneticFeatures={magneticFeatures}
            similarityMatches={similarityMatches}
            onSimilarityMatches={setSimilarityMatches}
            onDraftChange={setRefDraft}
            liveMagDeltaUt={magActive ? magDeltaUt : null}
            prefillDeltaUt={prefillDeltaUt}
            onEnsureSatView={ensureSatView}
          />
        )}

        {activeTab === 'manyeto' && (
          <MagnetometerPanel
            active={magActive}
            onToggleActive={handleToggleMag}
            reading={magReading}
            history={magHistory}
            baselineUt={magBaselineUt}
            onSetBaseline={handleSetMagBaseline}
            status={magStatus}
            capability={magCapability}
            audioOn={magAudioOn}
            onToggleAudio={() => setMagAudioOn((v) => !v)}
            autoLog={magAutoLog}
            onToggleAutoLog={() => {
              setMagAutoLog((prev) => {
                const next = !prev;
                if (next) {
                  lastAutoLogPosRef.current = null;
                  if (!trackingActive) showToast('Otomatik yürüme kaydı için Canlı GPS başlatmanız önerilir.');
                }
                return next;
              });
            }}
            autoLogMinMeters={magAutoLogMinMeters}
            onChangeAutoLogMinMeters={setMagAutoLogMinMeters}
            activeCoords={guidanceOrigin}
            coordsSource={trackingActive && gpsPos ? 'gps' : point ? 'map' : 'none'}
            gpsAccuracyM={trackingActive && gpsPos ? gpsAccuracyM : null}
            features={magneticFeatures}
            onRecordFeature={(f) => {
              updateMagneticFeatures((prev) => [...prev, f]);
              setMagneticVisible(true);
            }}
            onClearFeatures={() => {
              updateMagneticFeatures([]);
              lastAutoLogPosRef.current = null;
              showToast('Kaydedilen manyetik ölçümler temizlendi.');
            }}
            onFitMap={() => {
              ensureSatView();
              setMagneticVisible(true);
              setMagneticFitTrigger((n) => n + 1);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onSendToReference={(dUt) => {
              setPrefillDeltaUt({ value: dUt, ts: Date.now() });
              setActiveTab('referans');
              showToast(`ΔB (${dUt >= 0 ? '+' : ''}${dUt.toFixed(3)} µT) Referans paneline aktarıldı.`);
            }}
            onShowToast={showToast}
          />
        )}

        {activeTab === 'arazi' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <div className="space-y-4">
              <DemLabPanel
                point={point}
                vertices={vertices}
                boundary={boundary}
                mode={mode}
                onChangeMode={setMode}
                demResult={demResult}
                onDemResult={setDemResult}
                profileResult={profileResult}
                onClearProfile={() => {
                  setProfileLine([]);
                  setProfileResult(null);
                }}
                onEnsureSatView={ensureSatView}
              />
              <PointScreenPanel
                point={point}
                screenResult={screenResult}
                onScreenResult={setScreenResult}
                onGprDepth={(label) => {
                  if (label) showToast(`GPR tahmini derinlik: ${label}`);
                }}
              />
            </div>
            <HydroPanel
              point={point}
              vertices={vertices}
              boundary={boundary}
              magneticFeatures={magneticFeatures}
              hydroResult={hydroResult}
              onHydroResult={setHydroResult}
              layerMode={hydroLayerMode}
              onLayerMode={(m) => {
                setHydroLayerMode(m);
                if (m !== 'off') ensureSatView();
              }}
              onFocusCandidate={(code) => {
                ensureSatView();
                setHydroFocusCode({ code, ts: Date.now() });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onEnsureSatView={ensureSatView}
            />
          </div>
        )}

        {activeTab === 'uydu' && (
          <div className="space-y-4">
            <SatellitePanels
              point={point}
              vertices={vertices}
              boundary={boundary}
              uyduRecord={uyduRecord}
              onUyduRecord={setUyduRecord}
              uyduShowOutline={uyduShowOutline}
              onUyduShowOutline={setUyduShowOutline}
              onFocusPoint={(p, zoom) => {
                ensureSatView();
                setFocusTrigger({ point: p, zoom, ts: Date.now() });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onStacOutline={setStacOutline}
              ndmiResult={ndmiResult}
              onNdmiResult={setNdmiResult}
              onEnsureSatView={ensureSatView}
            />

            {/* Optional Copernicus WMS & Google Maps Key */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 space-y-2.5">
                <h2 className="text-sm font-semibold text-[#e8f0ec]">Copernicus WMS (İsteğe Bağlı)</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input value={wmsId} onChange={(e) => setWmsId(e.target.value)} placeholder="WMS Instance ID" className="px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
                  <input value={wmsLayer} onChange={(e) => setWmsLayer(e.target.value)} placeholder="Katman (ör. TRUE-COLOR)" className="px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
                  <input type="date" value={wmsFrom} onChange={(e) => setWmsFrom(e.target.value)} className="px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
                  <input type="date" value={wmsTo} onChange={(e) => setWmsTo(e.target.value)} className="px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
                </div>
                <div className="flex items-center gap-2">
                  <input type="range" min={0} max={100} value={wmsOpacity} onChange={(e) => setWmsOpacity(Number(e.target.value))} className="flex-1 accent-[#a3e670]" />
                  <button
                    type="button"
                    onClick={() => {
                      if (!/^[a-zA-Z0-9-]{8,100}$/.test(wmsId.trim()) || !wmsLayer.trim() || wmsFrom > wmsTo) {
                        setWmsStatus('Geçerli WMS kimliği, katman ve tarih aralığı girin.');
                        return;
                      }
                      ensureSatView();
                      setWmsOn(true);
                    }}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] cursor-pointer"
                  >
                    Göster
                  </button>
                  <button type="button" onClick={() => { setWmsOn(false); setWmsStatus('Kaldırıldı.'); }} className="px-3 py-1.5 text-xs border border-[#23332e] rounded-lg text-[#8ea39a] cursor-pointer">
                    Kaldır
                  </button>
                </div>
                {wmsStatus && <p className="text-xs text-[#f59e0b]">{wmsStatus}</p>}
              </section>

              <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 space-y-2.5">
                <h2 className="text-sm font-semibold text-[#e8f0ec]">Google Maps 2B / 3B (Kendi API Anahtarın)</h2>
                <input
                  type="password"
                  autoComplete="off"
                  value={googleKey}
                  onChange={(e) => setGoogleKey(e.target.value)}
                  placeholder="Tarayıcı Google Maps API anahtarı (kaydedilmez)"
                  className="w-full px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!googleKey.trim()) return setGoogleStatus('API anahtarı gerekli.');
                      setActiveView('google2');
                    }}
                    className="px-3 py-1.5 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] cursor-pointer"
                  >
                    Google Uydu
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!googleKey.trim()) return setGoogleStatus('API anahtarı gerekli.');
                      setActiveView('google3');
                    }}
                    className="px-3 py-1.5 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] cursor-pointer"
                  >
                    Google 3B
                  </button>
                </div>
                {googleStatus && <p className="text-xs text-[#f59e0b]">{googleStatus}</p>}
              </section>
            </div>
          </div>
        )}

        {activeTab === 'saha' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <div className="space-y-4">
              <SoilPanel
                point={point}
                vertices={vertices}
                boundary={boundary}
                envData={envData}
                onEnvData={setEnvData}
                onFocusEnvMarker={() => {
                  ensureSatView();
                  setEnvFocusTrigger((n) => n + 1);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                soilGrids={soilGrids}
                onSoilGrids={setSoilGrids}
                soilGridsStatus={soilGridsStatus}
                onSoilGridsStatus={setSoilGridsStatus}
              />
              <LidarMagPanel
                boundary={boundary}
                vertices={vertices}
                onLidarVisible={setLidarPoints}
                onLidarFit={() => {
                  ensureSatView();
                  setLidarFitTrigger((n) => n + 1);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                magneticFeatures={magneticFeatures}
                onMagneticFeatures={updateMagneticFeatures}
                magneticVisible={magneticVisible}
                onMagneticVisible={setMagneticVisible}
                onMagneticFit={() => {
                  ensureSatView();
                  setMagneticFitTrigger((n) => n + 1);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              />
            </div>
            <FieldFormPanel
              point={point}
              form={form}
              onFormChange={setForm}
              records={records}
              onSaveRecord={handleSaveRecord}
              onOpenRecord={handleOpenRecord}
              onExportGeoJson={handleExportGeoJson}
              onRequestWipe={() => setWipeModalOpen(true)}
            />
          </div>
        )}

        {activeTab === 'testler' && <DiagnosticsTab />}
      </main>

      <footer className="border-t border-[#23332e] mt-8 py-5 text-xs text-[#8ea39a] no-print">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 flex flex-wrap items-center justify-between gap-3">
          <span>GeoScan Saha Analiz · Açık veri kaynakları: Mapterhorn DEM, Element 84, Microsoft Planetary Computer, Open-Meteo, ISRIC SoilGrids.</span>
          <div className="flex flex-wrap items-center gap-4">
            <PWAInstallButton />
            <a
              href="/GeoScan_Saha_Analiz.zip"
              download="GeoScan_Saha_Analiz.zip"
              className="inline-flex items-center gap-1.5 text-[#a3e670] hover:text-[#b5ed88] font-medium"
            >
              <Download className="w-3.5 h-3.5" />
              Kaynak Kodu ZIP İndir
            </a>
            <a href="https://yerbilimleri.mta.gov.tr/" target="_blank" rel="noopener noreferrer" className="hover:text-[#a3e670]">MTA Yer Bilimleri</a>
            <a href="https://browser.dataspace.copernicus.eu/" target="_blank" rel="noopener noreferrer" className="hover:text-[#a3e670]">Copernicus Browser</a>
          </div>
        </div>
      </footer>

      <OfflineIndicator />

      {/* Toast notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-4 right-4 max-w-xl mx-auto z-[1000] bg-[#111b18] border border-[#a3e670]/60 rounded-lg px-4 py-3 flex items-center justify-between gap-3 text-xs text-[#e8f0ec]"
        >
          <span>{toast}</span>
          <button type="button" onClick={() => setToast('')} className="text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer" aria-label="Mesajı kapat">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Custom In-App Confirmation Modal (replaces blocked window.confirm) */}
      {wipeModalOpen && (
        <div className="fixed inset-0 z-[1100] bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#111b18] border border-[#314740] rounded-xl p-5 max-w-sm w-full space-y-4">
            <h3 className="text-base font-semibold text-[#e8f0ec]">Tüm saha kayıtları silinsin mi?</h3>
            <p className="text-xs text-[#8ea39a]">
              Bu işlem tarayıcıda saklanan {records.length} nokta kaydını kalıcı olarak kaldırır. Öncesinde GeoJSON yedeği alabilirsiniz.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setWipeModalOpen(false)} className="px-3.5 py-2 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] cursor-pointer">
                Vazgeç
              </button>
              <button
                type="button"
                onClick={() => {
                  setRecords([]);
                  persistState({ records: [], boundary });
                  setWipeModalOpen(false);
                  showToast('Tüm saha kayıtları silindi.');
                }}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#fb7185] text-[#1a0b0e] cursor-pointer"
              >
                Evet, Sil
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
