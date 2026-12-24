import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LatLon, MagneticFeature, ReferenceSignature, SimilarityMatch, UyduRecord } from '../lib/types';
import { downloadBlob, fmtTr, haversineDist, parseDecimal, parseSciDecimal } from '../lib/geo';
import { loadUyduMeasurement } from '../lib/satellite';
import {
  analyzeEmProfile,
  computeWavePhysics,
  COVER_LABELS,
  scanHeatSimilarity,
  scanMagneticSimilarity,
  scanRadarSimilarity,
  SOIL_DIELECTRIC_PRESETS,
  UPLOADED_EM_REFERENCE_PRESET,
} from '../lib/reference';
import { Crosshair, Radar, Trash2, Download, Search, BookmarkPlus, AlertTriangle, CheckCircle2, Navigation } from 'lucide-react';

interface ReferencePanelProps {
  point: LatLon | null;
  guidanceOrigin?: LatLon | null;
  references: ReferenceSignature[];
  onSaveReference: (ref: ReferenceSignature) => void;
  onDeleteReference: (id: string) => void;
  onSelectPoint: (p: LatLon, zoom?: boolean) => void;
  onGuideToTarget?: (p: LatLon, targetId: string, label: string) => void;
  magneticFeatures: MagneticFeature[];
  similarityMatches: SimilarityMatch[];
  onSimilarityMatches: (matches: SimilarityMatch[]) => void;
  onDraftChange?: (draft: { widthM: number; lengthM: number; depthMinM: number; depthMaxM: number }) => void;
  liveMagDeltaUt?: number | null;
  prefillDeltaUt?: { value: number; ts: number } | null;
  onEnsureSatView: () => void;
}

export const ReferencePanel: React.FC<ReferencePanelProps> = ({
  point,
  guidanceOrigin,
  references,
  onSaveReference,
  onDeleteReference,
  onSelectPoint,
  onGuideToTarget,
  magneticFeatures,
  similarityMatches,
  onSimilarityMatches,
  onDraftChange,
  liveMagDeltaUt = null,
  prefillDeltaUt = null,
  onEnsureSatView,
}) => {
  const [name, setName] = useState('');
  const [widthM, setWidthM] = useState('2');
  const [lengthM, setLengthM] = useState('2');
  const [depthMinM, setDepthMinM] = useState('1');
  const [depthMaxM, setDepthMaxM] = useState('3');
  const [coverType, setCoverType] = useState<ReferenceSignature['coverType']>('earth');
  const [soilPresetId, setSoilPresetId] = useState('moist_loam');
  const [freqMhz, setFreqMhz] = useState(250);
  const [fieldDeltaUt, setFieldDeltaUt] = useState('');
  const [fieldGprTwt, setFieldGprTwt] = useState('');
  const [notes, setNotes] = useState('');
  // Editable EM/IP & dielectric units (covering all units from the uploaded field card)
  const [epsilonRInput, setEpsilonRInput] = useState('16');
  const [velocityInput, setVelocityInput] = useState('');
  const [tauUsInput, setTauUsInput] = useState('');
  const [gradePpmInput, setGradePpmInput] = useState('');
  const [snrRawInput, setSnrRawInput] = useState('');
  const [snrRecInput, setSnrRecInput] = useState('');
  const [conductivitySmInput, setConductivitySmInput] = useState('');
  const [deltaBnTInput, setDeltaBnTInput] = useState('');
  const [ipMvVInput, setIpMvVInput] = useState('');
  const [asterSwirInput, setAsterSwirInput] = useState('');
  const [offsetMInput, setOffsetMInput] = useState('');
  const [azimuthDegInput, setAzimuthDegInput] = useState('');
  const [confidencePctInput, setConfidencePctInput] = useState('');
  const [cavityStatusInput, setCavityStatusInput] = useState('');

  // Real satellite readings captured at the reference coordinate
  const [refRadar, setRefRadar] = useState<UyduRecord | null>(null);
  const [refHeat, setRefHeat] = useState<UyduRecord | null>(null);
  const [satPoint, setSatPoint] = useState<LatLon | null>(null);
  const [satBusy, setSatBusy] = useState(false);
  const [status, setStatus] = useState('Referans noktasını haritadan seçin.');

  // Apply prefilled ΔB from the live magnetometer panel when user clicks "ΔB Referansa Aktar"
  useEffect(() => {
    if (!prefillDeltaUt || !Number.isFinite(prefillDeltaUt.value)) return;
    const v = prefillDeltaUt.value;
    setFieldDeltaUt(String(Number(v.toFixed(4))));
    setDeltaBnTInput(String(Number((v * 1000).toFixed(1))));
    setStatus(`Canlı manyetometreden ΔB aktarıldı: ${v >= 0 ? '+' : ''}${v.toFixed(3)} µT (${Math.round(v * 1000)} nT).`);
  }, [prefillDeltaUt]);

  // Emit live pit footprint draft so MapStage refreshes immediately on edit
  useEffect(() => {
    if (!onDraftChange) return;
    const w = parseDecimal(widthM);
    const l = parseDecimal(lengthM);
    const d1 = parseDecimal(depthMinM);
    const d2 = parseDecimal(depthMaxM);
    onDraftChange({
      widthM: Number.isFinite(w) && w > 0 ? w : 3,
      lengthM: Number.isFinite(l) && l > 0 ? l : 3,
      depthMinM: Number.isFinite(d1) && d1 > 0 ? d1 : 2,
      depthMaxM: Number.isFinite(d2) && d2 > 0 ? d2 : 3,
    });
  }, [widthM, lengthM, depthMinM, depthMaxM, onDraftChange]);

  // Invalidate previous coordinate's satellite readings when the user selects a different point
  useEffect(() => {
    if (!satPoint || !point) return;
    if (haversineDist(point, satPoint) > 0.5) {
      abortRef.current?.abort();
      setRefRadar(null);
      setRefHeat(null);
      setSatPoint(null);
      setScanMatrix(null);
      onSimilarityMatches([]);
      setStatus('Seçili nokta değişti; bu nokta için yeniden "Gerçek Uydu İmzası Oku" çalıştırın.');
    }
  }, [point, satPoint, onSimilarityMatches]);

  // Similarity scanner state
  const [activeRefId, setActiveRefId] = useState<string>('');
  const [scanThreshold, setScanThreshold] = useState(65);
  const [scanMatrix, setScanMatrix] = useState<(number | null)[] | null>(null);
  const [scanSourceLabel, setScanSourceLabel] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const preset = SOIL_DIELECTRIC_PRESETS.find((s) => s.id === soilPresetId) || SOIL_DIELECTRIC_PRESETS[2];
  const parsedEps = parseDecimal(epsilonRInput);
  const effectiveEps = Number.isFinite(parsedEps) && parsedEps >= 1 ? parsedEps : preset.epsilonR;

  const physics = useMemo(
    () =>
      computeWavePhysics({
        widthM: parseDecimal(widthM) || 3,
        lengthM: parseDecimal(lengthM) || 3,
        depthMinM: parseDecimal(depthMinM) || 2,
        depthMaxM: parseDecimal(depthMaxM) || 3,
        epsilonR: effectiveEps,
        conductivityMsM: preset.conductivityMsM,
        frequencyMhz: freqMhz,
      }),
    [widthM, lengthM, depthMinM, depthMaxM, effectiveEps, preset.conductivityMsM, freqMhz]
  );

  const parseOpt = (s: string, sci = false): number | null => {
    if (!s.trim()) return null;
    const n = sci ? parseSciDecimal(s) : parseDecimal(s);
    return Number.isFinite(n) ? n : null;
  };

  const buildCurrentEmField = (): ReferenceSignature['emField'] => {
    const epsVal = parseOpt(epsilonRInput);
    const velVal = parseOpt(velocityInput);
    const tauVal = parseOpt(tauUsInput);
    const gradeVal = parseOpt(gradePpmInput);
    const snrRawVal = parseOpt(snrRawInput);
    const snrRecVal = parseOpt(snrRecInput);
    const sigmaVal = parseOpt(conductivitySmInput, true);
    const dBVal = parseOpt(deltaBnTInput);
    const ipVal = parseOpt(ipMvVInput);
    const swirVal = parseOpt(asterSwirInput);
    const offVal = parseOpt(offsetMInput);
    const azVal = parseOpt(azimuthDegInput);
    const confVal = parseOpt(confidencePctInput);
    const cavVal = cavityStatusInput.trim();
    const hasAny =
      [tauVal, gradeVal, snrRawVal, snrRecVal, sigmaVal, dBVal, ipVal, swirVal, offVal, azVal, confVal].some(
        (v) => v !== null
      ) || Boolean(cavVal) || velVal !== null;
    if (!hasAny) return null;
    return {
      offsetM: offVal,
      azimuthDeg: azVal,
      depthM: parseOpt(depthMinM) !== null && parseOpt(depthMaxM) !== null
        ? Number((((parseOpt(depthMinM) ?? 0) + (parseOpt(depthMaxM) ?? 0)) / 2).toFixed(2))
        : null,
      epsilonR: epsVal,
      velocityMPerNs: velVal ?? Number(physics.velocityMPerNs.toFixed(4)),
      asterSwir: swirVal,
      confidencePct: confVal,
      tauUs: tauVal,
      gradePpm: gradeVal,
      snrRawDb: snrRawVal,
      snrRecoveredDb: snrRecVal,
      conductivitySm: sigmaVal,
      deltaBnT: dBVal,
      ipMvV: ipVal,
      cavityStatus: cavVal || undefined,
    };
  };

  const liveEmField = useMemo(
    () => buildCurrentEmField(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      epsilonRInput, velocityInput, tauUsInput, gradePpmInput, snrRawInput, snrRecInput,
      conductivitySmInput, deltaBnTInput, ipMvVInput, asterSwirInput, offsetMInput,
      azimuthDegInput, confidencePctInput, cavityStatusInput, depthMinM, depthMaxM,
      physics.velocityMPerNs,
    ]
  );

  const pickBestGuideMatch = (matches: SimilarityMatch[]): SimilarityMatch | null => {
    if (!matches.length) return null;
    const origin = guidanceOrigin ?? point;
    if (!origin) return matches[0];
    return [...matches].sort(
      (a, b) =>
        haversineDist(origin, [a.lat, a.lon]) - haversineDist(origin, [b.lat, b.lon]) ||
        b.similarityPct - a.similarityPct
    )[0];
  };

  const captureSatelliteAtPoint = async () => {
    if (!point || Math.abs(point[0]) > 85 || Math.abs(point[1]) >= 180) {
      setStatus('Önce haritada referans noktasını seçin.');
      return;
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const timer = setTimeout(() => ctrl.abort(), 60000);
    setSatBusy(true);
    setStatus('Planetary Computer üzerinden gerçek Sentinel-1 (VV/VH dB) ve Landsat LST (°C) okunuyor…');

    let radarOk = false;
    let heatOk = false;
    const errs: string[] = [];

    await Promise.allSettled([
      loadUyduMeasurement('radar', point, '', ctrl.signal, false)
        .then((rec) => {
          setRefRadar(rec);
          radarOk = true;
        })
        .catch((e) => errs.push('Radar: ' + (e instanceof Error ? e.message : String(e)))),
      loadUyduMeasurement('heat', point, '', ctrl.signal, false)
        .then((rec) => {
          setRefHeat(rec);
          heatOk = true;
        })
        .catch((e) => errs.push('Termal: ' + (e instanceof Error ? e.message : String(e)))),
    ]);

    clearTimeout(timer);
    setSatBusy(false);

    if (radarOk || heatOk) {
      setSatPoint(point);
      setStatus(
        `Gerçek uydu verisi alındı (${radarOk ? 'Sentinel-1 VV/VH ✓' : 'Sentinel-1 ✗'} · ${heatOk ? 'Landsat LST ✓' : 'Landsat ✗'}).${
          errs.length ? ' ' + errs.join(' · ') : ''
        }`
      );
    } else {
      setStatus('Uydu verisi okunamadı: ' + errs.join(' · '));
    }
  };

  const handleSave = () => {
    if (!point) {
      setStatus('Kaydetmek için önce haritada referans noktasını seçin.');
      return;
    }
    const w = parseDecimal(widthM);
    const l = parseDecimal(lengthM);
    const d1 = parseDecimal(depthMinM);
    const d2 = parseDecimal(depthMaxM);
    if (![w, l, d1, d2].every((v) => Number.isFinite(v) && v > 0) || d2 < d1) {
      setStatus('Boyutlar ve derinlik aralığı (min ≤ maks) pozitif olmalı.');
      return;
    }

    const vvBand = refRadar?.summary.vv;
    const vhBand = refRadar?.summary.vh;
    const heatBand = refHeat?.summary.heat;
    const vvDb = vvBand?.cells[60] ?? null;
    const vhDb = vhBand?.cells[60] ?? null;
    const lstC = heatBand?.cells[60] ?? null;

    const sig: ReferenceSignature = {
      id: `ref-${Date.now()}`,
      name: name.trim() || `Referans ${references.length + 1}`,
      lat: point[0],
      lon: point[1],
      widthM: w,
      lengthM: l,
      depthMinM: d1,
      depthMaxM: d2,
      coverType,
      soilPreset: soilPresetId,
      createdAt: new Date().toISOString(),
      targetType: liveEmField ? 'mineral_em' : 'void',
      emField: liveEmField,
      vvDb: vvDb !== null ? Number(vvDb.toFixed(2)) : null,
      vvDeltaDb: vvDb !== null && vvBand ? Number((vvDb - vvBand.median).toFixed(2)) : null,
      vhDb: vhDb !== null ? Number(vhDb.toFixed(2)) : null,
      vhDeltaDb: vhDb !== null && vhBand ? Number((vhDb - vhBand.median).toFixed(2)) : null,
      vvMinusVhDb: vvDb !== null && vhDb !== null ? Number((vvDb - vhDb).toFixed(2)) : null,
      radarDate: refRadar ? String(refRadar.item.properties?.datetime || '').slice(0, 10) : null,
      lstC: lstC !== null ? Number(lstC.toFixed(2)) : null,
      lstDeltaC: lstC !== null && heatBand ? Number((lstC - heatBand.median).toFixed(2)) : null,
      heatDate: refHeat ? String(refHeat.item.properties?.datetime || '').slice(0, 10) : null,
      fieldDeltaUt: fieldDeltaUt.trim()
        ? (Number.isFinite(parseDecimal(fieldDeltaUt)) ? parseDecimal(fieldDeltaUt) : null)
        : (deltaBnTInput.trim() && Number.isFinite(parseDecimal(deltaBnTInput)) ? parseDecimal(deltaBnTInput) / 1000 : null),
      fieldGprTwtNs: fieldGprTwt.trim() ? (Number.isFinite(parseDecimal(fieldGprTwt)) ? parseDecimal(fieldGprTwt) : null) : null,
      notes: notes.trim(),
    };

    onSaveReference(sig);
    setActiveRefId(sig.id);
    setStatus(`"${sig.name}" referans imzası kaydedildi. Şimdi benzerlik taraması yapabilirsiniz.`);
  };

  const activeRef = references.find((r) => r.id === activeRefId) || references[0] || null;

  const runSimilarityScan = (source: 'sar' | 'heat' | 'mag') => {
    if (!activeRef) {
      setStatus('Önce bir referans noktası kaydedin.');
      return;
    }

    if (source === 'sar') {
      if (!refRadar) {
        setStatus('Önce "Gerçek Uydu İmzası Oku" ile Sentinel-1 (VV/VH) kesitini indirin.');
        return;
      }
      if (activeRef.vvDb === null || activeRef.vhDb === null) {
        setStatus('Seçili referansta Sentinel-1 VV/VH kaydı yok.');
        return;
      }
      const { matrix, matches } = scanRadarSimilarity(activeRef, refRadar, scanThreshold);
      setScanMatrix(matrix);
      setScanSourceLabel(`Sentinel-1 RTC (10 m · VV/VH/Δ)`);
      onSimilarityMatches(matches);
      onEnsureSatView();
      const best = pickBestGuideMatch(matches);
      if (best && onGuideToTarget) {
        onGuideToTarget([best.lat, best.lon], `ref-${best.id}`, `Ref. %${best.similarityPct}`);
        setStatus(`Radar benzerlik taraması: ${matches.length} eşleşme bulundu. En yakın noktaya (%${best.similarityPct}) yönlendirme başlatıldı.`);
      } else {
        setStatus(`Radar benzerlik taraması tamamlandı: ≥%${scanThreshold} eşleşen ${matches.length} piksel.`);
      }
    } else if (source === 'heat') {
      if (!refHeat) {
        setStatus('Önce "Gerçek Uydu İmzası Oku" ile Landsat termal kesitini indirin.');
        return;
      }
      if (activeRef.lstDeltaC === null) {
        setStatus('Seçili referansta Landsat LST kaydı yok.');
        return;
      }
      const { matrix, matches } = scanHeatSimilarity(activeRef, refHeat, scanThreshold);
      setScanMatrix(matrix);
      setScanSourceLabel(`Landsat TIRS (30 m ızgara · LST Δ°C)`);
      onSimilarityMatches(matches);
      onEnsureSatView();
      const best = pickBestGuideMatch(matches);
      if (best && onGuideToTarget) {
        onGuideToTarget([best.lat, best.lon], `ref-${best.id}`, `Ref. %${best.similarityPct}`);
        setStatus(`Termal benzerlik taraması: ${matches.length} eşleşme bulundu. En yakın noktaya (%${best.similarityPct}) yönlendirme başlatıldı.`);
      } else {
        setStatus(`Termal benzerlik taraması tamamlandı: ≥%${scanThreshold} eşleşen ${matches.length} piksel.`);
      }
    } else {
      if (!magneticFeatures.length) {
        setStatus('Önce LiDAR/Saha bölümünden GeoScan Field manyetik GeoJSON dosyası yükleyin.');
        return;
      }
      if (activeRef.fieldDeltaUt === null) {
        setStatus('Seçili referansa saha manyetik sapma (µT) değeri girilmemiş.');
        return;
      }
      const matches = scanMagneticSimilarity(activeRef, magneticFeatures, scanThreshold);
      setScanMatrix(null);
      setScanSourceLabel(`GeoScan Field Manyetik (±µT)`);
      onSimilarityMatches(matches);
      onEnsureSatView();
      const best = pickBestGuideMatch(matches);
      if (best && onGuideToTarget) {
        onGuideToTarget([best.lat, best.lon], `ref-${best.id}`, `Ref. %${best.similarityPct}`);
        setStatus(`Manyetik benzerlik taraması: ${matches.length} eşleşme bulundu. En yakın noktaya (%${best.similarityPct}) yönlendirme başlatıldı.`);
      } else {
        setStatus(`Manyetik benzerlik taraması: ≥%${scanThreshold} eşleşen ${matches.length} saha ölçümü.`);
      }
    }
  };

  const exportReferences = () => {
    downloadBlob('GeoScan_Referans_Imzalari.json', 'application/json', JSON.stringify({ references, wavePhysics: physics }, null, 2));
  };

  const vvCenter = refRadar?.summary.vv?.cells[60] ?? null;
  const vhCenter = refRadar?.summary.vh?.cells[60] ?? null;
  const lstCenter = refHeat?.summary.heat?.cells[60] ?? null;

  return (
    <div className="space-y-4">
      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#e8f0ec]">07. Referans Nokta ve EM/IP İmzası Analizi</h2>
            <p className="text-xs text-[#8ea39a] mt-1 max-w-3xl">
              Seçili saha referans noktaları için fiziksel elektromanyetik dalga boyu / zayıflama (dB) hesabı, EM/IP ölçüm birimleri ve gerçek Sentinel-1 / Landsat yüzey imzası kaydı.
            </p>
          </div>
          <button
            type="button"
            disabled={!references.length}
            onClick={exportReferences}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] hover:border-[#a3e670] disabled:opacity-40 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Referansları İndir
          </button>
        </div>

        {/* Honest scientific limitation banner */}
        <div className="border border-[#f59e0b]/30 bg-[#f59e0b]/5 rounded-lg p-3.5 text-xs text-[#e8d5a8] space-y-1">
          <div className="font-semibold text-[#f59e0b]">Fiziksel ve uydu çözünürlük sınırı (önemli)</div>
          <p>{physics.sarPenetrationNote}</p>
          <p className="font-mono text-[11px] text-[#f59e0b]/90">
            Alan oranı: {fmtTr((parseDecimal(widthM) || 3) * (parseDecimal(lengthM) || 3), 1)} m² çukur = Sentinel-1 (10 m) pikselinin %{fmtTr(physics.sarPixelCoveragePct, 1)}’i · Landsat termal (100 m doğal) pikselinin %{fmtTr(physics.thermalPixelCoveragePct, 2)}’i.
          </p>
          <p className="text-[#cbd8d2]">
            Bu nedenle uydu benzerlik taraması yalnızca <strong>dolaylı yüzey benzerliğini</strong> (nem, kapak malzemesi, ısı farkı) gösterir. 2–3 m yeraltındaki boşluğu kesin doğrulamak için aşağıdaki GPR dalga penceresiyle saha kalibrasyonu gerekir.
          </p>
        </div>

        {/* Uploaded EM/IP Reading Analysis & One-Click Reference Template */}
        <div className="border border-[#38bdf8]/35 bg-[#0b1210] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#38bdf8]">
                Yüklenen Saha / EM-IP Profili Analizi · Elektrüm Altın-Gümüş (Au-Ag) Etiketli Okuma
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[#e8f0ec]">
                <span>εr: 8,95</span>
                <span>v: 0,1002 m/ns</span>
                <span>ASTER SWIR: 0,84</span>
                <span>0,8 m · K (000°)</span>
                <span>Derinlik: 2,6 m</span>
                <span>τ: 645 µs</span>
                <span>Tenör: 8,4 ppm</span>
                <span>SNR: 5 → +26 dB</span>
                <span>σ: 4,18×10⁷ S/m</span>
                <span>ΔB: −1,3 nT</span>
                <span>IP: 28,4 mV/V</span>
                <span className="text-[#f59e0b]">Güven: %96,8</span>
                <span className="text-[#a3e670]">Kavite: YOK</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const p = UPLOADED_EM_REFERENCE_PRESET;
                const em = p.emField;
                setName(p.name);
                setWidthM(String(p.widthM));
                setLengthM(String(p.lengthM));
                setDepthMinM(String(p.depthMinM));
                setDepthMaxM(String(p.depthMaxM));
                setCoverType(p.coverType);
                setSoilPresetId(p.soilPreset);
                setEpsilonRInput(String(em.epsilonR ?? 8.95));
                setVelocityInput(String(em.velocityMPerNs ?? 0.1002));
                setAsterSwirInput(String(em.asterSwir ?? 0.84));
                setConfidencePctInput(String(em.confidencePct ?? 96.8));
                setTauUsInput(String(em.tauUs ?? 645));
                setGradePpmInput(String(em.gradePpm ?? 8.4));
                setSnrRawInput(String(em.snrRawDb ?? 5));
                setSnrRecInput(String(em.snrRecoveredDb ?? 26));
                setConductivitySmInput(String(em.conductivitySm ?? '4.18e7'));
                setDeltaBnTInput(String(em.deltaBnT ?? -1.3));
                setFieldDeltaUt(String(p.fieldDeltaUt));
                setIpMvVInput(String(em.ipMvV ?? 28.4));
                setOffsetMInput(String(em.offsetM ?? 0.8));
                setAzimuthDegInput(String(em.azimuthDeg ?? 0));
                setCavityStatusInput(em.cavityStatus ?? 'YOK (0–5 m)');
                setNotes(p.notes);
                setStatus('Tüm ölçüm birimleri (εr, v, ASTER SWIR, τ, IP, σ, ΔB, SNR, ppm, kavite) forma aktarıldı. Koordinatı seçip kaydedebilirsiniz.');
              }}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#38bdf8] text-[#071923] hover:bg-[#5ecbff] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Referans Şablonunu Forma Aktar
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
            {analyzeEmProfile(liveEmField ?? UPLOADED_EM_REFERENCE_PRESET.emField).map((f) => (
              <div
                key={f.title}
                className={`rounded-lg border p-2.5 text-[11px] space-y-1 ${
                  f.level === 'warn'
                    ? 'border-[#f59e0b]/35 bg-[#f59e0b]/5 text-[#e8d5a8]'
                    : 'border-[#23332e] bg-[#111b18] text-[#cbd8d2]'
                }`}
              >
                <div className={`font-semibold flex items-center gap-1.5 ${f.level === 'warn' ? 'text-[#f59e0b]' : 'text-[#a3e670]'}`}>
                  {f.level === 'warn' ? <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> : <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                  <span>{f.title}</span>
                </div>
                <p className="leading-relaxed">{f.detail}</p>
              </div>
            ))}
          </div>
          {liveEmField && (
            <div className="text-[11px] text-[#a3e670] flex items-center justify-between gap-2 pt-1 border-t border-[#23332e]">
              <span>Aşağıdaki ölçüm birimleri kaydedeceğiniz yeni referansa eklenecek (uydu okuması yine seçilen noktadan canlı alınır).</span>
              <button
                type="button"
                onClick={() => {
                  setVelocityInput('');
                  setAsterSwirInput('');
                  setConfidencePctInput('');
                  setTauUsInput('');
                  setGradePpmInput('');
                  setSnrRawInput('');
                  setSnrRecInput('');
                  setConductivitySmInput('');
                  setDeltaBnTInput('');
                  setIpMvVInput('');
                  setOffsetMInput('');
                  setAzimuthDegInput('');
                  setCavityStatusInput('');
                }}
                className="text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer shrink-0"
              >
                EM/IP Alanlarını Temizle
              </button>
            </div>
          )}
        </div>

        {/* Geometry & Soil Dielectric Parameters */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-4">
          <div className="space-y-3">
            <label className="block text-xs text-[#8ea39a]">
              Referans adı
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ör. Saha referans noktası" className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
            </label>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="block text-xs text-[#8ea39a]">
                En (m)
                <input type="text" inputMode="decimal" value={widthM} onChange={(e) => setWidthM(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Boy (m)
                <input type="text" inputMode="decimal" value={lengthM} onChange={(e) => setLengthM(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Derinlik Min (m)
                <input type="text" inputMode="decimal" value={depthMinM} onChange={(e) => setDepthMinM(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Derinlik Maks (m)
                <input type="text" inputMode="decimal" value={depthMaxM} onChange={(e) => setDepthMaxM(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="block text-xs text-[#8ea39a]">
                Üst kapak tipi
                <select value={coverType} onChange={(e) => setCoverType(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
                  {Object.entries(COVER_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Toprak dielektrik modeli
                <select
                  value={soilPresetId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSoilPresetId(id);
                    const found = SOIL_DIELECTRIC_PRESETS.find((s) => s.id === id);
                    if (found) setEpsilonRInput(String(found.epsilonR));
                  }}
                  className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
                >
                  {SOIL_DIELECTRIC_PRESETS.map((s) => (
                    <option key={s.id} value={s.id}>{s.label} (εr={s.epsilonR})</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs text-[#8ea39a]">
                GPR Anten Frekansı
                <select value={freqMhz} onChange={(e) => setFreqMhz(Number(e.target.value))} className="mt-1 w-full px-2.5 py-2 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
                  <option value={100}>100 MHz (derin)</option>
                  <option value={200}>200 MHz (dengeli)</option>
                  <option value={250}>250 MHz (önerilen)</option>
                  <option value={400}>400 MHz (detaylı)</option>
                  <option value={500}>500 MHz (sığ)</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="block text-xs text-[#8ea39a]">
                Dielektrik (εr)
                <input type="text" inputMode="decimal" value={epsilonRInput} onChange={(e) => setEpsilonRInput(e.target.value)} placeholder="ör. 8,95" className="mt-1 w-full px-2.5 py-2 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Dalga hızı v (m/ns)
                <input type="text" inputMode="decimal" value={velocityInput} onChange={(e) => setVelocityInput(e.target.value)} placeholder={physics.velocityMPerNs.toFixed(4)} className="mt-1 w-full px-2.5 py-2 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Saha ΔµT
                <input
                  type="text"
                  inputMode="decimal"
                  value={fieldDeltaUt}
                  onChange={(e) => {
                    const v = e.target.value;
                    setFieldDeltaUt(v);
                    const n = parseDecimal(v);
                    if (Number.isFinite(n)) setDeltaBnTInput(String(Number((n * 1000).toFixed(2))));
                    else if (!v.trim()) setDeltaBnTInput('');
                  }}
                  placeholder="ör. -0,0013"
                  className="mt-1 w-full px-2.5 py-2 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
                />
              </label>
              <label className="block text-xs text-[#8ea39a]">
                Manyetik ΔB (nT)
                <input
                  type="text"
                  inputMode="decimal"
                  value={deltaBnTInput}
                  onChange={(e) => {
                    const v = e.target.value;
                    setDeltaBnTInput(v);
                    const n = parseDecimal(v);
                    if (Number.isFinite(n)) setFieldDeltaUt(String(Number((n / 1000).toFixed(6))));
                    else if (!v.trim()) setFieldDeltaUt('');
                  }}
                  placeholder="ör. -1,3"
                  className="mt-1 w-full px-2.5 py-2 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
                />
              </label>
            </div>

            {liveMagDeltaUt !== null && Number.isFinite(liveMagDeltaUt) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#a3e670]/35 bg-[#0e1614] px-3 py-1.5 text-[11px]">
                <span className="font-mono tabular-nums text-[#cbd8d2]">
                  Canlı sensör ΔB: {liveMagDeltaUt >= 0 ? '+' : ''}{liveMagDeltaUt.toFixed(3)} µT ({Math.round(liveMagDeltaUt * 1000)} nT)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setFieldDeltaUt(String(Number(liveMagDeltaUt.toFixed(4))));
                    setDeltaBnTInput(String(Number((liveMagDeltaUt * 1000).toFixed(1))));
                    setStatus(`Canlı manyetometreden ΔB forma aktarıldı (${liveMagDeltaUt.toFixed(3)} µT).`);
                  }}
                  className="px-2 py-0.5 rounded bg-[#a3e670] text-[#0c1a0e] font-semibold cursor-pointer"
                >
                  Sensörden Al
                </button>
              </div>
            )}

            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3 space-y-2">
              <div className="text-[11px] font-semibold text-[#cbd8d2]">
                Gelişmiş Ölçüm Birimleri (opsiyonel · görseldeki tüm birimler)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="block text-[11px] text-[#8ea39a]">
                  CSIRO τ (µs)
                  <input type="text" inputMode="decimal" value={tauUsInput} onChange={(e) => setTauUsInput(e.target.value)} placeholder="ör. 645" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  IP (mV/V)
                  <input type="text" inputMode="decimal" value={ipMvVInput} onChange={(e) => setIpMvVInput(e.target.value)} placeholder="ör. 28,4" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  İletkenlik σ (S/m)
                  <input type="text" value={conductivitySmInput} onChange={(e) => setConductivitySmInput(e.target.value)} placeholder="ör. 4.18e7" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  ASTER SWIR
                  <input type="text" inputMode="decimal" value={asterSwirInput} onChange={(e) => setAsterSwirInput(e.target.value)} placeholder="ör. 0,84" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  Tenör (ppm)
                  <input type="text" inputMode="decimal" value={gradePpmInput} onChange={(e) => setGradePpmInput(e.target.value)} placeholder="ör. 8,4" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  SNR Ham (dB)
                  <input type="text" inputMode="decimal" value={snrRawInput} onChange={(e) => setSnrRawInput(e.target.value)} placeholder="ör. 5" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  SNR Kurt. (dB)
                  <input type="text" inputMode="decimal" value={snrRecInput} onChange={(e) => setSnrRecInput(e.target.value)} placeholder="ör. 26" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  GPR TWT (ns)
                  <input type="text" inputMode="decimal" value={fieldGprTwt} onChange={(e) => setFieldGprTwt(e.target.value)} placeholder={`${fmtTr(physics.twtMinNs, 0)}–${fmtTr(physics.twtMaxNs, 0)}`} className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  Ofset (m)
                  <input type="text" inputMode="decimal" value={offsetMInput} onChange={(e) => setOffsetMInput(e.target.value)} placeholder="ör. 0,8" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  Yön / Azimut (°)
                  <input type="text" inputMode="decimal" value={azimuthDegInput} onChange={(e) => setAzimuthDegInput(e.target.value)} placeholder="000" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  Güven etiketi (%)
                  <input type="text" inputMode="decimal" value={confidencePctInput} onChange={(e) => setConfidencePctInput(e.target.value)} placeholder="ör. 96,8" className="mt-1 w-full px-2 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
                </label>
                <label className="block text-[11px] text-[#8ea39a]">
                  Kavite
                  <select value={cavityStatusInput} onChange={(e) => setCavityStatusInput(e.target.value)} className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]">
                    <option value="">Belirtilmedi</option>
                    <option value="YOK (0–5 m)">YOK (0–5 m)</option>
                    <option value="OLASI">OLASI</option>
                    <option value="VAR">VAR</option>
                  </select>
                </label>
              </div>
            </div>

            <label className="block text-xs text-[#8ea39a]">
              Notlar
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Kapak kalınlığı, su seviyesi, çevre beton/ağaç durumu…" className="mt-1 w-full px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
            </label>
          </div>

          {/* Expected Wave Physics Schematic & Table */}
          <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3.5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#e8f0ec]">Beklenen EM / GPR Dalga Parametreleri</span>
              <span className="text-[11px] font-mono text-[#8ea39a]">{freqMhz} MHz · εr={fmtTr(effectiveEps, 2)}</span>
            </div>

            <PitCrossSectionSvg
              widthM={parseDecimal(widthM) || 3}
              depthMinM={parseDecimal(depthMinM) || 2}
              depthMaxM={parseDecimal(depthMaxM) || 3}
              twtMin={physics.twtMinNs}
              twtMax={physics.twtMaxNs}
              wavelength={physics.wavelengthM}
            />

            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs font-mono">
              <div className="flex justify-between border-b border-[#23332e] pb-1">
                <span className="text-[#8ea39a]">Dalga hızı (v)</span>
                <span className="text-[#e8f0ec]">{physics.velocityMPerNs.toFixed(3)} m/ns</span>
              </div>
              <div className="flex justify-between border-b border-[#23332e] pb-1">
                <span className="text-[#8ea39a]">Dalga boyu (λ)</span>
                <span className="text-[#e8f0ec]">{physics.wavelengthM.toFixed(2)} m</span>
              </div>
              <div className="flex justify-between border-b border-[#23332e] pb-1">
                <span className="text-[#8ea39a]">Düşey çözünürlük</span>
                <span className="text-[#e8f0ec]">~{physics.verticalResM.toFixed(2)} m</span>
              </div>
              <div className="flex justify-between border-b border-[#23332e] pb-1">
                <span className="text-[#8ea39a]">Yansıma (TWT)</span>
                <span className="text-[#a3e670]">{fmtTr(physics.twtMinNs, 1)}–{fmtTr(physics.twtMaxNs, 1)} ns</span>
              </div>
              <div className="flex justify-between border-b border-[#23332e] pb-1">
                <span className="text-[#8ea39a]">Zayıflama (α)</span>
                <span className="text-[#e8f0ec]">{fmtTr(physics.attenuationDbPerM, 1)} dB/m</span>
              </div>
              <div className="flex justify-between border-b border-[#23332e] pb-1">
                <span className="text-[#8ea39a]">Gidiş-dönüş kayıp</span>
                <span className="text-[#f59e0b]">{fmtTr(physics.twoWayLossMinDb, 1)}–{fmtTr(physics.twoWayLossMaxDb, 1)} dB</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8ea39a]">Fresnel çapı</span>
                <span className="text-[#e8f0ec]">{fmtTr(physics.fresnelDiameterM, 2)} m</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8ea39a]">İletkenlik (σ)</span>
                <span className="text-[#e8f0ec]">{preset.conductivityMsM} mS/m</span>
              </div>
            </div>
          </div>
        </div>

        {/* Capture Real Satellite Reading & Save Reference */}
        <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[#8ea39a]">
              Seçili nokta:{' '}
              <span className="font-mono text-[#e8f0ec]">
                {point ? `${point[0].toFixed(6)}, ${point[1].toFixed(6)}` : 'Seçilmedi'}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={satBusy || !point}
                onClick={captureSatelliteAtPoint}
                className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#38bdf8] text-[#071923] hover:bg-[#5ecbff] disabled:opacity-45 cursor-pointer"
              >
                <Radar className="w-3.5 h-3.5" /> {satBusy ? 'Uydu Okunuyor…' : 'Gerçek Uydu İmzası Oku'}
              </button>
              <button
                type="button"
                disabled={!point}
                onClick={handleSave}
                className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer"
              >
                <BookmarkPlus className="w-3.5 h-3.5" /> Referans Olarak Kaydet
              </button>
            </div>
          </div>

          {(refRadar || refHeat) && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[#23332e] font-mono text-xs">
              <div>
                <div className="text-[#8ea39a]">Sentinel-1 VV</div>
                <div className="text-sm text-[#e8f0ec]">{vvCenter !== null ? `${fmtTr(vvCenter, 2)} dB` : '—'}</div>
              </div>
              <div>
                <div className="text-[#8ea39a]">Sentinel-1 VH</div>
                <div className="text-sm text-[#e8f0ec]">{vhCenter !== null ? `${fmtTr(vhCenter, 2)} dB` : '—'}</div>
              </div>
              <div>
                <div className="text-[#8ea39a]">Çapraz Fark VV−VH</div>
                <div className="text-sm text-[#38bdf8]">
                  {vvCenter !== null && vhCenter !== null ? `${fmtTr(vvCenter - vhCenter, 2)} dB` : '—'}
                </div>
              </div>
              <div>
                <div className="text-[#8ea39a]">Landsat LST</div>
                <div className="text-sm text-[#f59e0b]">{lstCenter !== null ? `${fmtTr(lstCenter, 2)} °C` : '—'}</div>
              </div>
            </div>
          )}

          <p className="text-xs text-[#f59e0b]">{status}</p>
        </div>

        {/* Saved References & Similarity Scanner */}
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.1fr] gap-4 pt-2 border-t border-[#23332e]">
          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-[#e8f0ec]">Kayıtlı Referans Noktaları ({references.length})</h3>
            {!references.length ? (
              <p className="text-xs text-[#8ea39a]">Henüz kaydedilmiş referans yok. Yukarıdan nokta seçip kaydedin.</p>
            ) : (
              <div className="space-y-2 max-h-[300px] overflow-y-auto gs-scroll pr-1">
                {references.map((r) => (
                  <div
                    key={r.id}
                    className={`border rounded-lg p-3 transition-colors ${
                      activeRef?.id === r.id ? 'border-[#a3e670] bg-[#a3e670]/5' : 'border-[#23332e] bg-[#0e1614]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button type="button" onClick={() => setActiveRefId(r.id)} className="text-left cursor-pointer min-w-0">
                        <div className="text-sm font-medium text-[#e8f0ec] truncate">{r.name}</div>
                        <div className="text-[11px] font-mono text-[#8ea39a]">
                          {r.lat.toFixed(5)}, {r.lon.toFixed(5)} · {r.widthM}×{r.lengthM} m · {r.depthMinM}–{r.depthMaxM} m
                        </div>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        {onGuideToTarget && (
                          <button
                            type="button"
                            onClick={() => onGuideToTarget([r.lat, r.lon], `saved-ref-${r.id}`, r.name)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-[#a3e670]/45 text-[#a3e670] hover:bg-[#a3e670]/10 cursor-pointer"
                            title="Bu referans noktasına yönlendir"
                          >
                            <Navigation className="w-3 h-3" /> Yönlendir
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectPoint([r.lat, r.lon], true)}
                          className="p-1.5 text-[#8ea39a] hover:text-[#a3e670] cursor-pointer"
                          title="Haritada göster"
                        >
                          <Crosshair className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteReference(r.id)}
                          className="p-1.5 text-[#8ea39a] hover:text-[#fb7185] cursor-pointer"
                          title="Sil"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-1.5 text-[11px] font-mono text-[#cbd8d2] flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>VV {r.vvDb !== null ? `${r.vvDb} dB` : '—'}</span>
                      <span>VH {r.vhDb !== null ? `${r.vhDb} dB` : '—'}</span>
                      <span>LST {r.lstC !== null ? `${r.lstC} °C` : '—'}</span>
                      {r.fieldDeltaUt !== null && <span>ΔµT {r.fieldDeltaUt}</span>}
                      {r.emField?.epsilonR != null && <span className="text-[#cbd8d2]">εr {r.emField.epsilonR}</span>}
                      {r.emField?.velocityMPerNs != null && <span className="text-[#cbd8d2]">v {r.emField.velocityMPerNs.toFixed(4)} m/ns</span>}
                      {r.emField?.asterSwir != null && <span className="text-[#f59e0b]">SWIR {r.emField.asterSwir}</span>}
                      {r.emField?.ipMvV != null && <span className="text-[#38bdf8]">IP {r.emField.ipMvV} mV/V</span>}
                      {r.emField?.tauUs != null && <span className="text-[#a3e670]">τ {r.emField.tauUs} µs</span>}
                      {r.emField?.deltaBnT != null && <span className="text-[#8ea39a]">ΔB {r.emField.deltaBnT} nT</span>}
                      {r.emField?.conductivitySm != null && <span className="text-[#f59e0b]">σ {r.emField.conductivitySm.toExponential(2)} S/m</span>}
                      {r.emField?.cavityStatus && <span className="text-[#f59e0b]">Kavite: {r.emField.cavityStatus}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#e8f0ec]">Benzer Yüzey Taraması</h3>
              <label className="flex items-center gap-2 text-xs text-[#8ea39a] font-mono">
                Eşik %{scanThreshold}
                <input
                  type="range"
                  min={40}
                  max={95}
                  value={scanThreshold}
                  onChange={(e) => setScanThreshold(Number(e.target.value))}
                  className="w-24 accent-[#a3e670]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                disabled={!activeRef || !refRadar}
                onClick={() => runSimilarityScan('sar')}
                className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#38bdf8] text-[#38bdf8] hover:bg-[#38bdf8]/10 disabled:opacity-40 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" /> Radar Tara
              </button>
              <button
                type="button"
                disabled={!activeRef || !refHeat}
                onClick={() => runSimilarityScan('heat')}
                className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#f59e0b] text-[#f59e0b] hover:bg-[#f59e0b]/10 disabled:opacity-40 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" /> Termal Tara
              </button>
              <button
                type="button"
                disabled={!activeRef || !magneticFeatures.length}
                onClick={() => runSimilarityScan('mag')}
                className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#a3e670] text-[#a3e670] hover:bg-[#a3e670]/10 disabled:opacity-40 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" /> Manyetik Tara
              </button>
            </div>

            {/* 11x11 similarity heatmap matrix */}
            {scanMatrix && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#8ea39a]">
                  <span>11×11 Benzerlik Matrisi · {scanSourceLabel}</span>
                  <button type="button" onClick={() => { setScanMatrix(null); onSimilarityMatches([]); }} className="hover:text-[#e8f0ec] cursor-pointer">
                    Haritadan Temizle
                  </button>
                </div>
                <div className="grid grid-cols-11 gap-0.5 bg-[#0b1210] p-1.5 rounded-lg border border-[#23332e] max-w-[260px]">
                  {scanMatrix.map((val, i) => {
                    const isCenter = i === 60;
                    const bg =
                      val === null
                        ? '#172320'
                        : `rgba(56, 189, 248, ${Math.max(0.08, (val / 100) * 0.9)})`;
                    return (
                      <div
                        key={i}
                        title={val === null ? 'Veri yok' : `Piksel (${Math.floor(i / 11)},${i % 11}): %${val} benzer`}
                        className={`aspect-square rounded-[2px] ${isCenter ? 'ring-1 ring-[#a3e670]' : ''}`}
                        style={{ backgroundColor: bg }}
                      />
                    );
                  })}
                </div>
              </div>
            )}

            {/* Matches List */}
            {similarityMatches.length > 0 && (
              <div className="space-y-2 pt-1">
                {onGuideToTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      const best = pickBestGuideMatch(similarityMatches);
                      if (best) onGuideToTarget([best.lat, best.lon], `ref-${best.id}`, `Ref. %${best.similarityPct}`);
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] cursor-pointer"
                  >
                    <Navigation className="w-3.5 h-3.5" /> En Yakın Eşleşmeye Yönlendir ({similarityMatches.length} nokta)
                  </button>
                )}
                <div className="max-h-[190px] overflow-y-auto gs-scroll space-y-1.5">
                  {similarityMatches.map((m) => (
                    <div key={m.id} className="border border-[#23332e] bg-[#0e1614] rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-mono text-[#e8f0ec]">
                          <span className="text-[#38bdf8] font-semibold mr-2">%{m.similarityPct}</span>
                          {m.lat.toFixed(5)}, {m.lon.toFixed(5)}
                        </div>
                        <div className="text-[11px] text-[#8ea39a] truncate">{m.summary}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {onGuideToTarget && (
                          <button
                            type="button"
                            onClick={() => onGuideToTarget([m.lat, m.lon], `ref-${m.id}`, `Ref. %${m.similarityPct}`)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-[#a3e670]/45 text-[#a3e670] hover:bg-[#a3e670]/10 cursor-pointer"
                          >
                            <Navigation className="w-3 h-3" /> Yönlendir
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectPoint([m.lat, m.lon], true)}
                          className="text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer"
                        >
                          Git
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};

const PitCrossSectionSvg: React.FC<{
  widthM: number;
  depthMinM: number;
  depthMaxM: number;
  twtMin: number;
  twtMax: number;
  wavelength: number;
}> = ({ widthM, depthMinM, depthMaxM, twtMin, twtMax, wavelength }) => {
  return (
    <svg viewBox="0 0 380 155" className="w-full h-auto rounded bg-[#0b1210] border border-[#23332e]">
      {/* Ground line */}
      <line x1="20" y1="42" x2="360" y2="42" stroke="#6f877d" strokeWidth="1.5" />
      <text x="26" y="34" fill="#8ea39a" fontSize="9" fontFamily="IBM Plex Mono">Yüzey (0 m)</text>

      {/* Pit cover */}
      <rect x="125" y="38" width="130" height="7" fill="#9fb2aa" rx="1" />
      <text x="190" y="30" textAnchor="middle" fill="#a3e670" fontSize="9.5" fontFamily="IBM Plex Mono">
        Kapak · {widthM}×{widthM} m
      </text>

      {/* Buried void chamber */}
      <rect x="130" y="78" width="120" height="52" fill="rgba(56, 189, 248, 0.14)" stroke="#38bdf8" strokeDasharray="4 3" strokeWidth="1.4" />
      <text x="190" y="101" textAnchor="middle" fill="#e8f0ec" fontSize="10" fontFamily="IBM Plex Mono">
        Çukur / Boşluk
      </text>
      <text x="190" y="116" textAnchor="middle" fill="#38bdf8" fontSize="9" fontFamily="IBM Plex Mono">
        {depthMinM}–{depthMaxM} m
      </text>

      {/* GPR Wave pulse arrow down and back */}
      <path d="M 176 44 Q 166 60 176 76" fill="none" stroke="#f59e0b" strokeWidth="1.5" />
      <path d="M 204 76 Q 214 60 204 44" fill="none" stroke="#a3e670" strokeWidth="1.5" />
      <text x="224" y="64" fill="#a3e670" fontSize="9" fontFamily="IBM Plex Mono">
        TWT {fmtTr(twtMin, 0)}–{fmtTr(twtMax, 0)} ns
      </text>
      <text x="32" y="64" fill="#f59e0b" fontSize="9" fontFamily="IBM Plex Mono">
        λ ≈ {wavelength.toFixed(2)} m
      </text>

      {/* C-band SAR penetration line */}
      <line x1="20" y1="49" x2="115" y2="49" stroke="#fb7185" strokeWidth="1" strokeDasharray="2 2" />
      <text x="26" y="143" fill="#fb7185" fontSize="8.5" fontFamily="IBM Plex Mono">
        C-band SAR penetrasyonu ≈ 1–8 cm (yalnızca yüzey)
      </text>
    </svg>
  );
};
