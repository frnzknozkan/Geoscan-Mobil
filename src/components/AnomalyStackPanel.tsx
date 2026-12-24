import React, { useMemo, useRef, useState } from 'react';
import type {
  AnomalyLayerKey,
  AnomalyStackResult,
  LatLon,
} from '../lib/types';
import { csvCell, downloadBlob, fmtTr, haversineDist } from '../lib/geo';
import {
  ALL_LAYER_KEYS,
  cellBoundsLatLon,
  cellCenterLatLon,
  computeCompositeStack,
  LAYER_META,
  runMultiTemporalAnomalyStack,
} from '../lib/anomalyStack';
import { Activity, Download, Layers, Loader2, MapPin, Square } from 'lucide-react';

interface AnomalyStackPanelProps {
  point: LatLon | null;
  result: AnomalyStackResult | null;
  onResult: (res: AnomalyStackResult | null) => void;
  activeLayers: AnomalyLayerKey[];
  onChangeActiveLayers: (layers: AnomalyLayerKey[]) => void;
  mapDisplayLayer: 'composite' | AnomalyLayerKey;
  onChangeMapDisplayLayer: (layer: 'composite' | AnomalyLayerKey) => void;
  showOnMap: boolean;
  onToggleShowOnMap: (show: boolean) => void;
  onFocusPoint: (p: LatLon, zoom?: number) => void;
  onFocusMapOnly?: (p: LatLon, zoom?: number) => void;
  onEnsureSatView: () => void;
}

export function anomalyScoreColor(score: number): string {
  const t = Math.max(0, Math.min(1, score / 100));
  if (t < 0.25) return '#1a2f2a';
  if (t < 0.5) return '#2d7a78';
  if (t < 0.72) return '#d99b26';
  return '#f43f5e';
}

interface MiniSeriesChartProps {
  title: string;
  unit: string;
  series: { label: string; color: string; points: { date: string; value: number | null }[] }[];
}

const MiniSeriesChart: React.FC<MiniSeriesChartProps> = ({ title, unit, series }) => {
  const allDates = Array.from(
    new Set(series.flatMap((s) => s.points.map((p) => p.date)))
  ).sort();
  const allVals = series.flatMap((s) =>
    s.points.map((p) => p.value).filter((v): v is number => v !== null && Number.isFinite(v))
  );

  if (!allDates.length || !allVals.length) {
    return (
      <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-3.5 text-xs text-[#8ea39a]">
        <div className="font-semibold text-[#e8f0ec] mb-1">{title}</div>
        Geçerli zaman serisi verisi yok.
      </div>
    );
  }

  const minV = Math.min(...allVals);
  const maxV = Math.max(...allVals);
  const pad = Math.max((maxV - minV) * 0.14, 0.01);
  const yLo = minV - pad;
  const yHi = maxV + pad;
  const W = 440;
  const H = 165;
  const L = 44;
  const R = 14;
  const T = 16;
  const B = 28;
  const pw = W - L - R;
  const ph = H - T - B;

  const xOf = (date: string) => {
    const idx = allDates.indexOf(date);
    if (allDates.length === 1) return L + pw / 2;
    return L + (idx / (allDates.length - 1)) * pw;
  };
  const yOf = (val: number) => T + ph - ((val - yLo) / (yHi - yLo)) * ph;

  return (
    <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-3.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#e8f0ec]">{title}</span>
        <div className="flex items-center gap-3 text-[11px] text-[#8ea39a]">
          {series.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1">
              <span className="w-2.5 h-0.5 inline-block" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={title}>
        {/* Horizontal gridlines */}
        {[0, 0.5, 1].map((f) => {
          const val = yLo + f * (yHi - yLo);
          const y = yOf(val);
          return (
            <g key={f}>
              <line x1={L} y1={y} x2={W - R} y2={y} stroke="#1d2b26" strokeDasharray="3 3" />
              <text x={L - 6} y={y + 3.5} textAnchor="end" fill="#8ea39a" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                {Math.abs(val) >= 10 ? val.toFixed(0) : val.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* Lines & points */}
        {series.map((s) => {
          const validPts = s.points.filter((p): p is { date: string; value: number } => p.value !== null && Number.isFinite(p.value));
          const path = validPts
            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(p.date).toFixed(1)} ${yOf(p.value).toFixed(1)}`)
            .join(' ');
          return (
            <g key={s.label}>
              {validPts.length > 1 && (
                <path d={path} fill="none" stroke={s.color} strokeWidth="1.8" strokeLinejoin="round" />
              )}
              {validPts.map((p, idx) => (
                <circle key={`${s.label}-${p.date}-${idx}`} cx={xOf(p.date)} cy={yOf(p.value)} r="3.2" fill={s.color} stroke="#0b1210" strokeWidth="1">
                  <title>{`${s.label} · ${p.date}: ${p.value.toFixed(3)} ${unit}`}</title>
                </circle>
              ))}
            </g>
          );
        })}

        {/* X axis dates (first, middle, last) */}
        {[0, Math.floor((allDates.length - 1) / 2), allDates.length - 1]
          .filter((v, i, a) => a.indexOf(v) === i)
          .map((idx) => (
            <text
              key={allDates[idx]}
              x={xOf(allDates[idx])}
              y={H - 8}
              textAnchor={idx === 0 ? 'start' : idx === allDates.length - 1 ? 'end' : 'middle'}
              fill="#8ea39a"
              fontSize="9"
              fontFamily="IBM Plex Mono, monospace"
            >
              {allDates[idx].slice(2)}
            </text>
          ))}
      </svg>
    </div>
  );
};

export const AnomalyStackPanel: React.FC<AnomalyStackPanelProps> = ({
  point,
  result,
  onResult,
  activeLayers,
  onChangeActiveLayers,
  mapDisplayLayer,
  onChangeMapDisplayLayer,
  showOnMap,
  onToggleShowOnMap,
  onFocusPoint,
  onFocusMapOnly,
  onEnsureSatView,
}) => {
  const [rangeMode, setRangeMode] = useState<'6m' | '1y' | '2y' | '5y' | '10y' | 'all' | 'custom'>('1y');
  const [customStartYear, setCustomStartYear] = useState(2017);
  const [customEndYear, setCustomEndYear] = useState(new Date().getUTCFullYear());
  const [maxPasses, setMaxPasses] = useState(8);
  const [orbitFilter, setOrbitFilter] = useState<'same' | 'all'>('same');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Seçili nokta için geçmiş uydu çekimlerini (2015+ Sentinel-1/2, Landsat) ve meteoroloji arşivini üst üste koyarak anomali verisi ve saha kontrol tavsiyesi üretin.');
  const [selectedCell, setSelectedCell] = useState<number>(60);
  const [passTab, setPassTab] = useState<'s1' | 's2' | 'ls'>('s1');
  const abortRef = useRef<AbortController | null>(null);

  const composite = useMemo(() => {
    if (!result) return null;
    return computeCompositeStack(result, activeLayers);
  }, [result, activeLayers]);

  const handleRun = async () => {
    if (!point || Math.abs(point[0]) > 85 || Math.abs(point[1]) >= 180) {
      setStatus('Önce haritadan geçerli bir nokta seçin.');
      return;
    }
    const thisYear = new Date().getUTCFullYear();
    let windowMonths = 12;
    let startYear: number | null = null;
    let endYear: number | null = null;
    if (rangeMode === '6m') windowMonths = 6;
    else if (rangeMode === '1y') windowMonths = 12;
    else if (rangeMode === '2y') windowMonths = 24;
    else if (rangeMode === '5y') {
      windowMonths = 60;
      startYear = Math.max(2015, thisYear - 5);
      endYear = thisYear;
    } else if (rangeMode === '10y') {
      windowMonths = 120;
      startYear = Math.max(2015, thisYear - 10);
      endYear = thisYear;
    } else if (rangeMode === 'all') {
      windowMonths = (thisYear - 2015) * 12;
      startYear = 2015;
      endYear = thisYear;
    } else if (rangeMode === 'custom') {
      const sy = Math.max(2013, Math.min(thisYear, Math.round(customStartYear)));
      const ey = Math.max(sy, Math.min(thisYear, Math.round(customEndYear)));
      startYear = sy;
      endYear = ey;
      windowMonths = Math.max(12, (ey - sy + 1) * 12);
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const timer = setTimeout(() => ctrl.abort(), 180000);
    setBusy(true);
    setSelectedCell(60);

    try {
      const data = await runMultiTemporalAnomalyStack({
        point,
        windowMonths,
        startYear,
        endYear,
        maxPassesPerSensor: maxPasses,
        orbitFilter,
        signal: ctrl.signal,
        onProgress: setStatus,
      });
      onResult(data);
      onToggleShowOnMap(true);
      onEnsureSatView();
      setStatus(
        `Tamamlandı (${data.startDate.slice(0, 4)}–${data.endDate.slice(0, 4)}): ${data.radarPasses.length} Sentinel-1 · ${data.opticalPasses.length} Sentinel-2 · ${data.thermalPasses.length} Landsat · ${data.weatherDays.length} gün meteoroloji verisi istiflendi.`
      );
    } catch (e) {
      setStatus('Anomali tarama hatası: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setBusy(false);
    setStatus('Tarama kullanıcı tarafından durduruldu.');
  };

  const toggleLayer = (key: AnomalyLayerKey) => {
    if (activeLayers.includes(key)) {
      if (activeLayers.length === 1) return; // keep at least one active
      onChangeActiveLayers(activeLayers.filter((k) => k !== key));
    } else {
      onChangeActiveLayers([...activeLayers, key]);
    }
  };

  const displayedGrid: (number | null)[] | null = useMemo(() => {
    if (!result || !composite) return null;
    return mapDisplayLayer === 'composite' ? composite.compositeGrid : result.layers[mapDisplayLayer].scoreGrid;
  }, [result, composite, mapDisplayLayer]);

  const handleExportGeoJson = () => {
    if (!result || !composite) return;
    const features: GeoJSON.Feature[] = [];
    const hotspotsByIdx = new Map(composite.hotspots.map((h) => [h.index, h]));
    for (let i = 0; i < 121; i++) {
      const row = Math.floor(i / 11);
      const col = i % 11;
      const ring = cellBoundsLatLon(result.grid, row, col).map((p) => [p[1], p[0]]);
      ring.push(ring[0]);
      const rec = hotspotsByIdx.get(i)?.recommendation;
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: {
          row,
          col,
          is_center: i === 60,
          is_edge_cell: rec?.isEdgeCell ?? false,
          composite_score: composite.compositeGrid[i],
          priority: rec?.priority ?? null,
          category: rec?.category ?? null,
          reason: rec?.reason ?? null,
          field_action: rec?.action ?? null,
          vv_score: result.layers.vv.scoreGrid[i],
          vv_mean_delta_db: result.layers.vv.meanDeltaGrid[i],
          vh_score: result.layers.vh.scoreGrid[i],
          vh_mean_delta_db: result.layers.vh.meanDeltaGrid[i],
          ndmi_score: result.layers.ndmi.scoreGrid[i],
          ndmi_mean_delta: result.layers.ndmi.meanDeltaGrid[i],
          ndvi_score: result.layers.ndvi.scoreGrid[i],
          ndvi_mean_delta: result.layers.ndvi.meanDeltaGrid[i],
          refl_score: result.layers.refl.scoreGrid[i],
          refl_mean_delta: result.layers.refl.meanDeltaGrid[i],
          lst_score: result.layers.lst.scoreGrid[i],
          lst_mean_delta_c: result.layers.lst.meanDeltaGrid[i],
        },
      });
    }
    downloadBlob(
      `GeoScan_anomali_istif_${result.point[0].toFixed(5)}_${result.point[1].toFixed(5)}.geojson`,
      'application/geo+json',
      JSON.stringify({
        type: 'FeatureCollection',
        metadata: {
          center: result.point,
          start_date: result.startDate,
          end_date: result.endDate,
          year_span: result.yearSpan,
          window_months: result.windowMonths,
          orbit_filter: result.orbitFilter,
          selected_orbit_state: result.selectedOrbitState,
          active_layers: activeLayers,
          passes: {
            sentinel1: result.radarPasses.length,
            sentinel2: result.opticalPasses.length,
            landsat: result.thermalPasses.length,
          },
          disclaimer: '10-30 m uydu verileriyle üretilmiş dolaylı yüzey/nem/termal/radar anomali istifidir; gömülü 2-3 m boşluk kanıtı değildir.',
        },
        features,
      }, null, 2)
    );
  };

  const handleExportCsv = () => {
    if (!result || !composite) return;
    const hotspotsByIdx = new Map(composite.hotspots.map((h) => [h.index, h]));
    const header = [
      'row', 'col', 'lat', 'lon', 'composite_score', 'priority', 'category', 'reason', 'field_action',
      'vv_score', 'vv_delta_db', 'vh_score', 'vh_delta_db',
      'ndmi_score', 'ndmi_delta', 'ndvi_score', 'ndvi_delta',
      'refl_score', 'refl_delta', 'lst_score', 'lst_delta_c',
    ];
    const rows = [header.join(',')];
    for (let i = 0; i < 121; i++) {
      const r = Math.floor(i / 11);
      const c = i % 11;
      const ll = cellCenterLatLon(result.grid, r, c);
      const rec = hotspotsByIdx.get(i)?.recommendation;
      rows.push([
        r, c, ll[0].toFixed(6), ll[1].toFixed(6), composite.compositeGrid[i] ?? '',
        rec?.priority ?? '', rec?.category ?? '', rec?.reason ?? '', rec?.action ?? '',
        result.layers.vv.scoreGrid[i] ?? '', result.layers.vv.meanDeltaGrid[i]?.toFixed(3) ?? '',
        result.layers.vh.scoreGrid[i] ?? '', result.layers.vh.meanDeltaGrid[i]?.toFixed(3) ?? '',
        result.layers.ndmi.scoreGrid[i] ?? '', result.layers.ndmi.meanDeltaGrid[i]?.toFixed(4) ?? '',
        result.layers.ndvi.scoreGrid[i] ?? '', result.layers.ndvi.meanDeltaGrid[i]?.toFixed(4) ?? '',
        result.layers.refl.scoreGrid[i] ?? '', result.layers.refl.meanDeltaGrid[i]?.toFixed(4) ?? '',
        result.layers.lst.scoreGrid[i] ?? '', result.layers.lst.meanDeltaGrid[i]?.toFixed(2) ?? '',
      ].map(csvCell).join(','));
    }
    downloadBlob(
      `GeoScan_anomali_istif_${result.point[0].toFixed(5)}_${result.point[1].toFixed(5)}.csv`,
      'text/csv;charset=utf-8',
      rows.join('\n')
    );
  };

  const fmtVal = (v: number | null, dec = 2) => (v !== null && Number.isFinite(v) ? fmtTr(v, dec) : '—');
  const fmtSigned = (v: number | null, dec = 2) =>
    v !== null && Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${fmtTr(v, dec)}` : '—';

  const selectedCellRow = Math.floor(selectedCell / 11);
  const selectedCellCol = selectedCell % 11;
  const selectedCellLL = result ? cellCenterLatLon(result.grid, selectedCellRow, selectedCellCol) : null;

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#e8f0ec] flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#a3e670]" />
            08. Çok Zamanlı Anomali ve Uydu Katman İstifi
          </h2>
          <p className="text-xs text-[#8ea39a] mt-1">
            Sentinel-1 (VV/VH dB), Sentinel-2 (NDMI nem, NDVI, yansıtım/ışın), Landsat (LST °C) ve Open-Meteo tarihsel meteoroloji verilerini aynı 10 m ızgarada üst üste bindirerek geçmişle ve çevre piksellerle karşılaştırır.
          </p>
        </div>
        {point && (
          <div className="text-xs font-mono tabular-nums text-[#a3e670] bg-[#0b1210] border border-[#23332e] rounded-lg px-3 py-1.5">
            {point[0].toFixed(7)}, {point[1].toFixed(7)}
          </div>
        )}
      </div>

      {/* Run Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[auto_auto_auto_1fr_auto] gap-2.5 items-end bg-[#0b1210] border border-[#23332e] rounded-lg p-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-[#8ea39a]">
            Geçmiş Pencere
            <select
              value={rangeMode}
              onChange={(e) => setRangeMode(e.target.value as typeof rangeMode)}
              disabled={busy}
              className="mt-1 block w-full px-2.5 py-2 text-xs bg-[#111b18] border border-[#23332e] rounded-lg text-[#e8f0ec]"
            >
              <option value="6m">Son 6 ay</option>
              <option value="1y">Son 1 yıl</option>
              <option value="2y">Son 2 yıl</option>
              <option value="5y">Son 5 yıl</option>
              <option value="10y">Son 10 yıl</option>
              <option value="all">Tüm Arşiv (2015+)</option>
              <option value="custom">Özel Yıl Aralığı</option>
            </select>
          </label>
          {rangeMode === 'custom' && (
            <div className="flex items-end gap-1.5">
              <label className="text-xs text-[#8ea39a]">
                Başlangıç
                <input
                  type="number"
                  min={2013}
                  max={new Date().getUTCFullYear()}
                  value={customStartYear}
                  onChange={(e) => setCustomStartYear(Number(e.target.value))}
                  disabled={busy}
                  className="mt-1 block w-20 px-2 py-2 text-xs font-mono bg-[#111b18] border border-[#23332e] rounded-lg text-[#e8f0ec]"
                />
              </label>
              <label className="text-xs text-[#8ea39a]">
                Bitiş
                <input
                  type="number"
                  min={2013}
                  max={new Date().getUTCFullYear()}
                  value={customEndYear}
                  onChange={(e) => setCustomEndYear(Number(e.target.value))}
                  disabled={busy}
                  className="mt-1 block w-20 px-2 py-2 text-xs font-mono bg-[#111b18] border border-[#23332e] rounded-lg text-[#e8f0ec]"
                />
              </label>
            </div>
          )}
        </div>

        <label className="text-xs text-[#8ea39a]">
          Sensör Başı Çekim
          <select
            value={maxPasses}
            onChange={(e) => setMaxPasses(Number(e.target.value))}
            disabled={busy}
            className="mt-1 block w-full px-2.5 py-2 text-xs bg-[#111b18] border border-[#23332e] rounded-lg text-[#e8f0ec]"
          >
            <option value={6}>6 çekim (Hızlı)</option>
            <option value={8}>8 çekim (Dengeli)</option>
            <option value={12}>12 çekim (Çok yıllı)</option>
            <option value={16}>16 çekim (Derin arşiv)</option>
          </select>
        </label>

        <label className="text-xs text-[#8ea39a]">
          Radar Yörünge
          <select
            value={orbitFilter}
            onChange={(e) => setOrbitFilter(e.target.value as 'same' | 'all')}
            disabled={busy}
            className="mt-1 block w-full px-2.5 py-2 text-xs bg-[#111b18] border border-[#23332e] rounded-lg text-[#e8f0ec]"
          >
            <option value="same">Aynı yön (Önerilen)</option>
            <option value="all">Tüm yörüngeler</option>
          </select>
        </label>

        <div className="text-xs text-[#8ea39a] self-center px-1">
          {busy ? (
            <span className="inline-flex items-center gap-2 text-[#a3e670]">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              {status}
            </span>
          ) : (
            <span>{status}</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {busy ? (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#fb7185] text-[#1a0b0e] hover:opacity-90 cursor-pointer whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5" /> Durdur
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRun}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] cursor-pointer whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5" /> Anomali İstifi Oluştur
            </button>
          )}
        </div>
      </div>

      {/* Results */}
      {result && composite && (
        <div className="space-y-5">
          {point && haversineDist(point, result.point) > 2 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#f59e0b]/45 bg-[#f59e0b]/10 rounded-lg px-3 py-2 text-xs text-[#fde68a]">
              <span>
                Bu istif <strong>{result.point[0].toFixed(6)}, {result.point[1].toFixed(6)}</strong> noktasına ait (seçili noktadan ~{Math.round(haversineDist(point, result.point))} m uzakta).
              </span>
              <button
                type="button"
                onClick={() => (onFocusMapOnly ? onFocusMapOnly(result.point, 18) : onFocusPoint(result.point, 18))}
                className="text-[#a3e670] hover:underline cursor-pointer shrink-0"
              >
                İstif Merkezini Göster
              </button>
            </div>
          )}
          {/* 6 Sensor Comparison Cards (Toggle to include/exclude in stack) */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[#8ea39a]">
                İstife dahil edilecek katmanları seçin · Seçili noktanın en son değeri, geçmiş medyanı ve çevre komşularına göre sapması:
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onToggleShowOnMap(!showOnMap)}
                  className={`px-2.5 py-1 rounded-md border text-xs cursor-pointer transition-colors ${
                    showOnMap
                      ? 'border-[#a3e670] bg-[#a3e670]/15 text-[#a3e670]'
                      : 'border-[#23332e] text-[#8ea39a] hover:text-[#e8f0ec]'
                  }`}
                >
                  {showOnMap ? 'Harita Katmanı: Açık' : 'Harita Katmanı: Kapalı'}
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#23332e] text-[#e8f0ec] hover:border-[#314740] cursor-pointer"
                >
                  <Download className="w-3 h-3" /> CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportGeoJson}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#23332e] text-[#e8f0ec] hover:border-[#314740] cursor-pointer"
                >
                  <Download className="w-3 h-3" /> GeoJSON
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {ALL_LAYER_KEYS.map((key) => {
                const layer = result.layers[key];
                const meta = LAYER_META[key];
                const isIncluded = activeLayers.includes(key);
                const dec = key === 'vv' || key === 'vh' || key === 'lst' ? 2 : 3;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleLayer(key)}
                    className={`text-left border rounded-lg p-3.5 transition-colors cursor-pointer ${
                      isIncluded
                        ? 'border-[#314740] bg-[#0e1614]'
                        : 'border-[#1d2b26] bg-[#0b1210] opacity-55'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="text-xs font-semibold text-[#e8f0ec] inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: isIncluded ? meta.color : '#33413d' }} />
                        {meta.label}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[#8ea39a]">
                        {layer.passCount} çekim
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <div className="text-[#8ea39a]">Son ({layer.latestDate?.slice(5) || '—'})</div>
                        <div className="font-mono tabular-nums text-[#e8f0ec] text-xs font-semibold">
                          {fmtVal(layer.latestCenter, dec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#8ea39a]">Geçmiş Med.</div>
                        <div className="font-mono tabular-nums text-[#cbd5d1]">
                          {fmtVal(layer.pastMedianCenter, dec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#8ea39a]">Merkez Skor</div>
                        <div
                          className="font-mono tabular-nums font-semibold"
                          style={{ color: (layer.centerAnomalyScore ?? 0) >= 60 ? '#fb7185' : (layer.centerAnomalyScore ?? 0) >= 35 ? '#f59e0b' : '#a3e670' }}
                        >
                          {layer.centerAnomalyScore !== null ? `${layer.centerAnomalyScore}/100` : '—'}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2 pt-2 border-t border-[#1d2b26] flex items-center justify-between text-[11px] font-mono tabular-nums text-[#8ea39a]">
                      <span>Zaman Δ: <span className="text-[#e8f0ec]">{fmtSigned(layer.temporalDelta, dec)} {meta.unit}</span></span>
                      <span>Çevre Δ: <span className="text-[#e8f0ec]">{fmtSigned(layer.latestSpatialDelta, dec)}</span></span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 11x11 Interactive Stacked Heatmap + Top Hotspot Ranking */}
          <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-4 items-start">
            <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#e8f0ec]">11×11 Ortak Izgara (110×110 m)</span>
                <select
                  value={mapDisplayLayer}
                  onChange={(e) => onChangeMapDisplayLayer(e.target.value as 'composite' | AnomalyLayerKey)}
                  className="px-2 py-1 text-[11px] bg-[#111b18] border border-[#23332e] rounded text-[#e8f0ec]"
                >
                  <option value="composite">Birleşik İstif (0–100)</option>
                  {ALL_LAYER_KEYS.map((k) => (
                    <option key={k} value={k}>{LAYER_META[k].shortLabel}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-11 gap-0.5 bg-[#080d0b] p-1 rounded border border-[#1d2b26]">
                {(displayedGrid || []).map((val, idx) => {
                  const isCenter = idx === 60;
                  const isSel = idx === selectedCell;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setSelectedCell(idx)}
                      title={`Satır ${Math.floor(idx / 11)}, Sütun ${idx % 11} · Skor: ${val ?? '—'}`}
                      className={`aspect-square rounded-[2px] text-[8px] font-mono tabular-nums flex items-center justify-center cursor-pointer transition-transform ${
                        isSel ? 'ring-2 ring-[#a3e670] z-10 scale-105' : isCenter ? 'ring-1 ring-white' : ''
                      }`}
                      style={{
                        backgroundColor: val !== null ? anomalyScoreColor(val) : '#121917',
                        color: val !== null && val >= 48 ? '#ffffff' : '#94a3b8',
                      }}
                    >
                      {val !== null ? val : ''}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-[10px] font-mono text-[#8ea39a]">
                <span>0 (Normal)</span>
                <div className="h-2 flex-1 mx-2 rounded-sm" style={{ background: 'linear-gradient(90deg, #1a2f2a, #2d7a78, #d99b26, #f43f5e)' }} />
                <span>100 (Yüksek)</span>
              </div>

              {selectedCellLL && (
                <div className="border-t border-[#1d2b26] pt-2.5 text-[11px] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[#e8f0ec] font-medium">
                      Hücre ({selectedCellRow}, {selectedCellCol}) {selectedCell === 60 ? '· Merkez' : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onEnsureSatView();
                        (onFocusMapOnly ?? onFocusPoint)(selectedCellLL, 19);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="inline-flex items-center gap-1 text-[#a3e670] hover:underline cursor-pointer"
                    >
                      <MapPin className="w-3 h-3" /> Haritada Göster
                    </button>
                  </div>
                  <div className="font-mono tabular-nums text-[#8ea39a]">
                    {selectedCellLL[0].toFixed(6)}, {selectedCellLL[1].toFixed(6)} · Birleşik Skor:{' '}
                    <span className="text-[#e8f0ec] font-semibold">{composite.compositeGrid[selectedCell] ?? '—'}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 pt-1 text-[10px] font-mono tabular-nums">
                    {ALL_LAYER_KEYS.map((k) => {
                      const md = result.layers[k].meanDeltaGrid[selectedCell];
                      const sc = result.layers[k].scoreGrid[selectedCell];
                      return (
                        <div key={k} className="bg-[#111b18] border border-[#1d2b26] rounded px-1.5 py-1">
                          <span className="text-[#8ea39a]">{LAYER_META[k].shortLabel}: </span>
                          <span className="text-[#e8f0ec]">{sc ?? '—'}</span>
                          {md !== null && (
                            <div className="text-[#8ea39a]">{fmtSigned(md, k === 'vv' || k === 'vh' || k === 'lst' ? 2 : 3)}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {(() => {
                    const hs = composite.hotspots.find((h) => h.index === selectedCell);
                    if (!hs) return null;
                    const rec = hs.recommendation;
                    const tone =
                      rec.priority === 'high'
                        ? 'border-[#fb7185]/50 bg-[#fb7185]/10'
                        : rec.priority === 'medium'
                          ? 'border-[#f59e0b]/45 bg-[#f59e0b]/10'
                          : 'border-[#23332e] bg-[#111b18]';
                    return (
                      <div className={`border rounded p-2 mt-1 space-y-1 text-[11px] ${tone}`}>
                        <div className="font-semibold text-[#e8f0ec]">
                          {rec.category} ·{' '}
                          <span className={rec.priority === 'high' ? 'text-[#fb7185]' : rec.priority === 'medium' ? 'text-[#f59e0b]' : 'text-[#a3e670]'}>
                            {rec.priority === 'high' ? 'Yüksek öncelik' : rec.priority === 'medium' ? 'Orta öncelik' : 'Düşük öncelik'}
                          </span>
                        </div>
                        <div className="text-[#cbd5d1]"><strong>Neden:</strong> {rec.reason}</div>
                        <div className="text-[#e8f0ec]"><strong>Saha Kontrolü:</strong> {rec.action}</div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* Hotspot Ranking Table */}
            <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#e8f0ec]">
                  En Belirgin Çok Sensörlü Anomali Hücreleri ({composite.activeUsed.length} katman)
                </span>
                {result.selectedOrbitState && (
                  <span className="text-[11px] font-mono text-[#8ea39a]">
                    S1 yörünge: {result.selectedOrbitState}
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#8ea39a] border-b border-[#23332e]">
                      <th className="py-1.5 pr-2 font-medium">#</th>
                      <th className="py-1.5 pr-2 font-medium">Konum</th>
                      <th className="py-1.5 pr-2 font-medium">Skor</th>
                      <th className="py-1.5 pr-2 font-medium">Tür / Öncelik</th>
                      <th className="py-1.5 pr-2 font-medium">Baskın Sinyaller</th>
                      <th className="py-1.5 font-medium text-right">Odak</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2622]">
                    {composite.hotspots.slice(0, 8).map((h, i) => (
                      <tr key={h.index} className={h.index === selectedCell ? 'bg-[#a3e670]/8' : h.index === 60 ? 'bg-[#a3e670]/5' : ''}>
                        <td className="py-1.5 pr-2 font-mono tabular-nums text-[#8ea39a]">{i + 1}</td>
                        <td className="py-1.5 pr-2 font-mono tabular-nums text-[#e8f0ec]">
                          {h.lat.toFixed(5)}, {h.lon.toFixed(5)}
                          {h.index === 60 && <span className="ml-1.5 text-[10px] text-[#a3e670]">(Merkez)</span>}
                        </td>
                        <td className="py-1.5 pr-2 font-mono tabular-nums font-semibold" style={{ color: anomalyScoreColor(h.compositeScore) }}>
                          {h.compositeScore}/100
                        </td>
                        <td className="py-1.5 pr-2 text-[#cbd5d1]">
                          <span>{h.recommendation.category}</span>
                          {h.recommendation.priority === 'high' && <span className="ml-1 text-[10px] text-[#fb7185]">●</span>}
                        </td>
                        <td className="py-1.5 pr-2 text-[#8ea39a]">{h.drivers.join(' · ')}</td>
                        <td className="py-1.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCell(h.index);
                              onEnsureSatView();
                              (onFocusMapOnly ?? onFocusPoint)([h.lat, h.lon], 19);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="text-[#a3e670] hover:underline cursor-pointer"
                          >
                            Git
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-[11px] text-[#8ea39a] pt-1">
                Dönem: <strong className="text-[#e8f0ec] font-mono">{result.startDate} → {result.endDate}</strong> ({result.yearSpan} yıl) · Merkez hücre skoru:{' '}
                <strong className="text-[#e8f0ec]">{composite.compositeGrid[60] ?? '—'}/100</strong>.
                Yüksek skorlu hücreler zaman içinde komşularından sürekli farklılaşan radar/nem/bitki/termal yüzey izlerini gösterir; 2–3 m derinlikteki bir boşluk 10–30 m pikselin yalnızca %4–9’u olduğundan bu veri <strong className="text-[#e8f0ec]">yeraltı boşluğu kanıtı değildir</strong>, GPR/ERT kontrol noktası önceliklendirme içindir.
              </p>
            </div>
          </div>

          {/* Time-Series SVG Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <MiniSeriesChart
              title="Sentinel-1 Radar (VV & VH dB)"
              unit="dB"
              series={[
                { label: 'VV', color: '#38bdf8', points: result.radarPasses.map((p) => ({ date: p.date, value: p.vvCenter })) },
                { label: 'VH', color: '#94a3b8', points: result.radarPasses.map((p) => ({ date: p.date, value: p.vhCenter })) },
              ]}
            />
            <MiniSeriesChart
              title="Sentinel-2 Nem / Bitki / Işın"
              unit="ind."
              series={[
                { label: 'NDMI', color: '#2dd4bf', points: result.opticalPasses.map((p) => ({ date: p.date, value: p.ndmiCenter })) },
                { label: 'NDVI', color: '#a3e670', points: result.opticalPasses.map((p) => ({ date: p.date, value: p.ndviCenter })) },
                { label: 'Yansıtım', color: '#e2e8f0', points: result.opticalPasses.map((p) => ({ date: p.date, value: p.reflCenter })) },
              ]}
            />
            <MiniSeriesChart
              title="Landsat Sıcaklık (LST °C)"
              unit="°C"
              series={[
                { label: 'LST (°C)', color: '#f59e0b', points: result.thermalPasses.map((p) => ({ date: p.date, value: p.lstCenter })) },
                { label: 'Toprak 0-7cm', color: '#fb7185', points: result.thermalPasses.map((p) => ({ date: p.date, value: p.soilTempC })) },
              ]}
            />
          </div>

          {/* Multi-Pass Table with Matched Open-Meteo Context */}
          <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ['s1', `Sentinel-1 Radar (${result.radarPasses.length})`],
                ['s2', `Sentinel-2 Optik & Nem (${result.opticalPasses.length})`],
                ['ls', `Landsat Termal (${result.thermalPasses.length})`],
              ] as ['s1' | 's2' | 'ls', string][]).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPassTab(id)}
                  className={`px-3 py-1.5 text-xs rounded-md cursor-pointer transition-colors ${
                    passTab === id ? 'bg-[#a3e670] text-[#0c1a0e] font-semibold' : 'text-[#8ea39a] hover:text-[#e8f0ec] border border-[#23332e]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto">
              {passTab === 's1' && (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#8ea39a] border-b border-[#23332e]">
                      <th className="py-1.5 pr-3">Tarih</th>
                      <th className="py-1.5 pr-3">Yörünge</th>
                      <th className="py-1.5 pr-3">VV (dB)</th>
                      <th className="py-1.5 pr-3">VV Δ</th>
                      <th className="py-1.5 pr-3">VH (dB)</th>
                      <th className="py-1.5 pr-3">VH Δ</th>
                      <th className="py-1.5 pr-3">3G Yağış</th>
                      <th className="py-1.5 pr-3">Toprak Nemi</th>
                      <th className="py-1.5">Işınım</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2622] font-mono tabular-nums">
                    {result.radarPasses.map((p) => (
                      <tr key={p.id}>
                        <td className="py-1.5 pr-3 text-[#e8f0ec]">{p.date}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a] font-sans">{p.orbitState} {p.relativeOrbit ? `#${p.relativeOrbit}` : ''}</td>
                        <td className="py-1.5 pr-3 text-[#38bdf8]">{fmtVal(p.vvCenter, 2)}</td>
                        <td className="py-1.5 pr-3 text-[#cbd5d1]">{fmtSigned(p.vvDelta, 2)}</td>
                        <td className="py-1.5 pr-3 text-[#60a5fa]">{fmtVal(p.vhCenter, 2)}</td>
                        <td className="py-1.5 pr-3 text-[#cbd5d1]">{fmtSigned(p.vhDelta, 2)}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a]">{p.rain3dMm !== null ? `${fmtTr(p.rain3dMm, 1)} mm` : '—'}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a]">{p.soilMoisture !== null ? fmtTr(p.soilMoisture, 3) : '—'}</td>
                        <td className="py-1.5 text-[#8ea39a]">{p.solarMjM2 !== null ? `${fmtTr(p.solarMjM2, 1)} MJ/m²` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {passTab === 's2' && (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#8ea39a] border-b border-[#23332e]">
                      <th className="py-1.5 pr-3">Tarih</th>
                      <th className="py-1.5 pr-3">Bulut</th>
                      <th className="py-1.5 pr-3">NDMI</th>
                      <th className="py-1.5 pr-3">NDMI Δ</th>
                      <th className="py-1.5 pr-3">NDVI</th>
                      <th className="py-1.5 pr-3">Yansıtım</th>
                      <th className="py-1.5 pr-3">3G Yağış</th>
                      <th className="py-1.5">Işınım</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2622] font-mono tabular-nums">
                    {result.opticalPasses.map((p) => (
                      <tr key={p.id}>
                        <td className="py-1.5 pr-3 text-[#e8f0ec]">{p.date}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a]">%{p.cloudCover.toFixed(1)}</td>
                        <td className="py-1.5 pr-3 text-[#2dd4bf]">{fmtVal(p.ndmiCenter, 3)}</td>
                        <td className="py-1.5 pr-3 text-[#cbd5d1]">{fmtSigned(p.ndmiDelta, 3)}</td>
                        <td className="py-1.5 pr-3 text-[#a3e670]">{fmtVal(p.ndviCenter, 3)}</td>
                        <td className="py-1.5 pr-3 text-[#e2e8f0]">{fmtVal(p.reflCenter, 3)}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a]">{p.rain3dMm !== null ? `${fmtTr(p.rain3dMm, 1)} mm` : '—'}</td>
                        <td className="py-1.5 text-[#8ea39a]">{p.solarMjM2 !== null ? `${fmtTr(p.solarMjM2, 1)} MJ/m²` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {passTab === 'ls' && (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#8ea39a] border-b border-[#23332e]">
                      <th className="py-1.5 pr-3">Tarih</th>
                      <th className="py-1.5 pr-3">Bulut</th>
                      <th className="py-1.5 pr-3">LST (°C)</th>
                      <th className="py-1.5 pr-3">LST Δ (°C)</th>
                      <th className="py-1.5 pr-3">NDMI (30m)</th>
                      <th className="py-1.5 pr-3">Toprak °C</th>
                      <th className="py-1.5 pr-3">3G Yağış</th>
                      <th className="py-1.5">Işınım</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2622] font-mono tabular-nums">
                    {result.thermalPasses.map((p) => (
                      <tr key={p.id}>
                        <td className="py-1.5 pr-3 text-[#e8f0ec]">{p.date}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a]">%{p.cloudCover.toFixed(1)}</td>
                        <td className="py-1.5 pr-3 text-[#f59e0b]">{fmtVal(p.lstCenter, 2)}</td>
                        <td className="py-1.5 pr-3 text-[#cbd5d1]">{fmtSigned(p.lstDelta, 2)}</td>
                        <td className="py-1.5 pr-3 text-[#2dd4bf]">{fmtVal(p.ndmiCenter, 3)}</td>
                        <td className="py-1.5 pr-3 text-[#fb7185]">{fmtVal(p.soilTempC, 1)}</td>
                        <td className="py-1.5 pr-3 text-[#8ea39a]">{p.rain3dMm !== null ? `${fmtTr(p.rain3dMm, 1)} mm` : '—'}</td>
                        <td className="py-1.5 text-[#8ea39a]">{p.solarMjM2 !== null ? `${fmtTr(p.solarMjM2, 1)} MJ/m²` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {result.errors.length > 0 && (
            <div className="border border-[#f59e0b]/40 bg-[#f59e0b]/10 rounded-lg p-3 text-xs text-[#fde68a]">
              Bazı sahneler atlandı: {result.errors.slice(0, 4).join(' · ')}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
