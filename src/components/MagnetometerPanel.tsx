import React, { useEffect, useRef, useState } from 'react';
import type { LatLon, MagneticFeature } from '../lib/types';
import { downloadBlob, parseDecimal } from '../lib/geo';
import {
  averageFieldUt,
  buildMagnetometerCsv,
  buildMagnetometerFeature,
  buildMagnetometerGeoJson,
  computeMagneticDeltaNt,
  computeMagneticDeltaUt,
  detectAnomalyLevel,
  type MagnetometerCapability,
  type MagnetometerReading,
} from '../lib/magnetometer';
import {
  Activity,
  Compass,
  Download,
  MapPin,
  Radio,
  RotateCcw,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface MagnetometerPanelProps {
  active: boolean;
  onToggleActive: () => void;
  reading: MagnetometerReading | null;
  history: MagnetometerReading[];
  baselineUt: number | null;
  onSetBaseline: (val: number | null) => void;
  status: string;
  capability: MagnetometerCapability;
  audioOn: boolean;
  onToggleAudio: () => void;
  autoLog: boolean;
  onToggleAutoLog: () => void;
  autoLogMinMeters: number;
  onChangeAutoLogMinMeters: (m: number) => void;
  activeCoords: LatLon | null;
  coordsSource: 'gps' | 'map' | 'none';
  gpsAccuracyM: number | null;
  features: MagneticFeature[];
  onRecordFeature: (f: MagneticFeature) => void;
  onClearFeatures: () => void;
  onFitMap: () => void;
  onSendToReference: (deltaUt: number) => void;
  onShowToast: (msg: string) => void;
}

export const MagnetometerPanel: React.FC<MagnetometerPanelProps> = ({
  active,
  onToggleActive,
  reading,
  history,
  baselineUt,
  onSetBaseline,
  status,
  capability,
  audioOn,
  onToggleAudio,
  autoLog,
  onToggleAutoLog,
  autoLogMinMeters,
  onChangeAutoLogMinMeters,
  activeCoords,
  coordsSource,
  gpsAccuracyM,
  features,
  onRecordFeature,
  onClearFeatures,
  onFitMap,
  onSendToReference,
  onShowToast,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [baselineInput, setBaselineInput] = useState('');
  const [manualFieldUt, setManualFieldUt] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [showManual, setShowManual] = useState(!capability.hasMagnetometerApi);

  const deltaUt = reading ? computeMagneticDeltaUt(reading.fieldUt, baselineUt) : 0;
  const deltaNt = computeMagneticDeltaNt(deltaUt);
  const level = detectAnomalyLevel(deltaUt);

  // Sync manual baseline box when baselineUt changes from calibration
  useEffect(() => {
    if (baselineUt !== null && Number.isFinite(baselineUt)) {
      setBaselineInput(String(baselineUt));
    }
  }, [baselineUt]);

  // Draw live sparkline chart of |B| deviation around baseline
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#0b1210';
    ctx.fillRect(0, 0, w, h);

    // Subtle grid lines
    ctx.strokeStyle = '#1b2824';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.moveTo(0, h * 0.25);
    ctx.lineTo(w, h * 0.25);
    ctx.moveTo(0, h * 0.75);
    ctx.lineTo(w, h * 0.75);
    ctx.stroke();

    if (history.length < 2) {
      ctx.fillStyle = '#5c7269';
      ctx.font = '12px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(active ? 'Sensör verisi bekleniyor…' : 'Canlı grafik için manyetometreyi başlatın', w / 2, h / 2 + 4);
      return;
    }

    const base = baselineUt ?? averageFieldUt(history, history.length) ?? history[0].fieldUt;
    const deltas = history.map((r) => r.fieldUt - base);
    const maxAbs = Math.max(10, ...deltas.map((d) => Math.abs(d)));
    const scaleY = (h / 2 - 14) / maxAbs;

    // Dashed baseline label
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#314740';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Signal polyline
    const stepX = w / Math.max(1, history.length - 1);
    ctx.lineWidth = 2;
    ctx.strokeStyle = level.color;
    ctx.beginPath();
    deltas.forEach((d, i) => {
      const x = i * stepX;
      const y = Math.max(6, Math.min(h - 6, h / 2 - d * scaleY));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Scale legend
    ctx.fillStyle = '#8ea39a';
    ctx.font = '10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`+${maxAbs.toFixed(0)} µT`, 8, 14);
    ctx.fillText(`−${maxAbs.toFixed(0)} µT`, 8, h - 6);
    ctx.textAlign = 'right';
    ctx.fillText(`Baz: ${base.toFixed(1)} µT`, w - 8, 14);
  }, [history, baselineUt, active, level.color]);

  const handleCalibrate = () => {
    const avg = averageFieldUt(history, 15) ?? reading?.fieldUt ?? null;
    if (avg === null) {
      onShowToast('Kalibrasyon için önce manyetometreyi başlatıp birkaç okuma alın.');
      return;
    }
    onSetBaseline(avg);
    onShowToast(`Baz manyetik alan sıfırlandı: ${avg.toFixed(2)} µT`);
  };

  const handleLogCurrent = () => {
    if (!reading) {
      onShowToast('Kaydedilecek canlı manyetometre okuması yok.');
      return;
    }
    if (!activeCoords) {
      onShowToast('Önce haritada nokta seçin veya Canlı GPS başlatın.');
      return;
    }
    const f = buildMagnetometerFeature({
      coords: activeCoords,
      gpsAccuracyM: coordsSource === 'gps' ? gpsAccuracyM : 5,
      fieldUt: reading.fieldUt,
      baselineUt,
      x: reading.x,
      y: reading.y,
      z: reading.z,
      source: 'phone_magnetometer',
    });
    onRecordFeature(f);
    onShowToast(`Manyetik ölçüm kaydedildi: ${f.properties.delta_uT >= 0 ? '+' : ''}${f.properties.delta_uT.toFixed(2)} µT (${f.properties.field_uT.toFixed(1)} µT)`);
  };

  const handleManualAdd = () => {
    const val = parseDecimal(manualFieldUt);
    if (!Number.isFinite(val) || val <= 0 || val > 2000) {
      onShowToast('Geçerli bir manyetik alan (µT) değeri girin (ör. 46,8).');
      return;
    }
    if (!activeCoords) {
      onShowToast('Önce haritada nokta seçin veya Canlı GPS başlatın.');
      return;
    }
    const f = buildMagnetometerFeature({
      coords: activeCoords,
      gpsAccuracyM: coordsSource === 'gps' ? gpsAccuracyM : 5,
      fieldUt: val,
      baselineUt: baselineUt ?? val,
      source: 'manual_entry',
      note: manualNote,
    });
    if (baselineUt === null) onSetBaseline(val);
    onRecordFeature(f);
    setManualFieldUt('');
    setManualNote('');
    onShowToast(`Manuel ölçüm eklendi: ${val.toFixed(2)} µT`);
  };

  const axisBar = (label: string, val: number | undefined, color: string) => {
    const pct = val != null && Number.isFinite(val) ? Math.min(100, (Math.abs(val) / 100) * 100) : 0;
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
          <span className="text-[#8ea39a]">{label}</span>
          <span className="text-[#e8f0ec]">
            {val != null && Number.isFinite(val) ? `${val >= 0 ? '+' : ''}${val.toFixed(2)} µT` : '—'}
          </span>
        </div>
        <div className="h-1.5 w-full rounded bg-[#0b1210] border border-[#23332e] overflow-hidden">
          <div className="h-full transition-all duration-100" style={{ width: `${pct}%`, backgroundColor: color }} />
        </div>
      </div>
    );
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#a3e670]" />
            <h2 className="text-base font-semibold text-[#e8f0ec]">
              Canlı Telefon Manyetometresi (3-Eksen µT)
            </h2>
          </div>
          <p className="text-xs text-[#8ea39a] mt-1">
            Telefonun donanım manyetometresinden gerçek X/Y/Z manyetik akı yoğunluğunu (µT) okur, baz alana göre sapmayı (ΔµT / ΔnT) hesaplar ve harita, hidroloji ve yönlendirme sistemine canlı işler.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleActive}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
              active
                ? 'bg-[#fb7185] text-[#1a0b0e] hover:opacity-90'
                : 'bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88]'
            }`}
          >
            {active ? <Square className="w-3.5 h-3.5" /> : <Radio className="w-3.5 h-3.5" />}
            {active ? 'Sensörü Durdur' : 'Manyetometreyi Başlat'}
          </button>

          <button
            type="button"
            onClick={onToggleAudio}
            className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs rounded-lg border cursor-pointer ${
              audioOn
                ? 'border-[#a3e670]/60 bg-[#a3e670]/15 text-[#a3e670]'
                : 'border-[#23332e] text-[#8ea39a] hover:text-[#e8f0ec]'
            }`}
            title="Sapma arttıkça sesli bip uyarısı"
          >
            {audioOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            {audioOn ? 'Ses Açık' : 'Ses Kapalı'}
          </button>
        </div>
      </div>

      {/* Capability / Warning banner when sensor API missing or blocked */}
      {!capability.hasMagnetometerApi && (
        <div className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 p-3 text-xs text-[#fde68a] space-y-1">
          <div className="font-semibold">{capability.summary}</div>
          <p className="text-[#fcd34d]/90 leading-relaxed">{capability.hint}</p>
        </div>
      )}

      {/* Primary readout cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-lg border border-[#23332e] bg-[#0b1210] p-3">
          <div className="text-[11px] text-[#8ea39a]">Toplam Alan |B|</div>
          <div className="text-xl font-bold font-mono tabular-nums text-[#e8f0ec] mt-0.5">
            {reading ? reading.fieldUt.toFixed(2) : '—'}
            <span className="text-xs font-normal text-[#8ea39a] ml-1">µT</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#23332e] bg-[#0b1210] p-3">
          <div className="text-[11px] text-[#8ea39a]">Sapma ΔB (µT)</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-0.5" style={{ color: reading ? level.color : '#e8f0ec' }}>
            {reading ? `${deltaUt >= 0 ? '+' : ''}${deltaUt.toFixed(2)}` : '—'}
            <span className="text-xs font-normal text-[#8ea39a] ml-1">µT</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#23332e] bg-[#0b1210] p-3">
          <div className="text-[11px] text-[#8ea39a]">Sapma ΔB (nT)</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-0.5" style={{ color: reading ? level.color : '#e8f0ec' }}>
            {reading ? `${deltaNt >= 0 ? '+' : ''}${deltaNt.toFixed(0)}` : '—'}
            <span className="text-xs font-normal text-[#8ea39a] ml-1">nT</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#23332e] bg-[#0b1210] p-3">
          <div className="text-[11px] text-[#8ea39a]">Durum / Seviye</div>
          <div className="text-sm font-semibold mt-1" style={{ color: reading ? level.color : '#8ea39a' }}>
            {reading ? level.label : active ? 'Bekleniyor…' : 'Hazır'}
          </div>
          <div className="text-[10px] font-mono tabular-nums text-[#8ea39a] mt-0.5">
            Baz: {baselineUt !== null ? `${baselineUt.toFixed(2)} µT` : 'Ayarlanmadı'}
          </div>
        </div>
      </div>

      {/* 3-Axis bars */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {axisBar('X Ekseni (Bx)', reading?.x, '#38bdf8')}
        {axisBar('Y Ekseni (By)', reading?.y, '#a3e670')}
        {axisBar('Z Ekseni (Bz)', reading?.z, '#f59e0b')}
      </div>

      {/* Live Sparkline Canvas */}
      <canvas
        ref={canvasRef}
        width={680}
        height={110}
        className="w-full rounded-lg border border-[#23332e] bg-[#0b1210]"
      />

      {/* Action Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleLogCurrent}
          disabled={!reading || !activeCoords}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#38bdf8] text-[#082f49] hover:opacity-90 disabled:opacity-40 cursor-pointer"
        >
          <MapPin className="w-3.5 h-3.5" />
          Nokta Kaydet ({coordsSource === 'gps' ? 'GPS' : coordsSource === 'map' ? 'Harita' : 'Konum Yok'})
        </button>

        <button
          type="button"
          onClick={handleCalibrate}
          disabled={!reading && history.length === 0}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs rounded-lg border border-[#314740] text-[#e8f0ec] hover:border-[#a3e670]/60 disabled:opacity-40 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Baz Alanı Sıfırla
        </button>

        <button
          type="button"
          onClick={() => {
            if (!reading) return;
            onSendToReference(deltaUt);
          }}
          disabled={!reading}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs rounded-lg border border-[#314740] text-[#a3e670] hover:bg-[#162420] disabled:opacity-40 cursor-pointer"
        >
          <Compass className="w-3.5 h-3.5" />
          ΔB Referansa Aktar
        </button>

        <label className="inline-flex items-center gap-2 px-2.5 py-1.5 text-xs text-[#8ea39a] border border-[#23332e] rounded-lg">
          <input
            type="checkbox"
            checked={autoLog}
            onChange={onToggleAutoLog}
            className="accent-[#a3e670]"
          />
          Otomatik yürüme kaydı
          <select
            value={autoLogMinMeters}
            onChange={(e) => onChangeAutoLogMinMeters(Number(e.target.value))}
            className="bg-[#0b1210] border border-[#23332e] rounded px-1.5 py-0.5 text-[11px] text-[#e8f0ec]"
          >
            <option value={2}>2 m</option>
            <option value={3}>3 m</option>
            <option value={5}>5 m</option>
            <option value={10}>10 m</option>
          </select>
        </label>
      </div>

      {/* Baseline manual tuning & Recorded data export */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#23332e]">
        <div className="flex items-center gap-2 text-xs text-[#8ea39a]">
          <span>Baz (µT):</span>
          <input
            type="text"
            inputMode="decimal"
            value={baselineInput}
            onChange={(e) => setBaselineInput(e.target.value)}
            placeholder="ör. 46,5"
            className="w-24 px-2 py-1 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]"
          />
          <button
            type="button"
            onClick={() => {
              const n = parseDecimal(baselineInput);
              if (Number.isFinite(n) && n > 0 && n < 2000) {
                onSetBaseline(Number(n.toFixed(2)));
                onShowToast(`Baz alan güncellendi: ${n.toFixed(2)} µT`);
              } else {
                onShowToast('Geçerli bir baz (µT) değeri girin.');
              }
            }}
            className="px-2.5 py-1 text-xs border border-[#314740] rounded text-[#e8f0ec] cursor-pointer"
          >
            Uygula
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono tabular-nums text-[#8ea39a]">
            {features.length} kayıt
          </span>
          <button
            type="button"
            disabled={!features.length}
            onClick={onFitMap}
            className="px-2.5 py-1 border border-[#23332e] rounded text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
          >
            Haritada Göster
          </button>
          <button
            type="button"
            disabled={!features.length}
            onClick={() => {
              downloadBlob('GeoScan_manyetik.geojson', 'application/geo+json', buildMagnetometerGeoJson(features));
              onShowToast('Manyetik GeoJSON dışa aktarıldı.');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#314740] rounded text-[#a3e670] disabled:opacity-40 cursor-pointer"
          >
            <Download className="w-3 h-3" /> GeoJSON
          </button>
          <button
            type="button"
            disabled={!features.length}
            onClick={() => {
              downloadBlob('GeoScan_manyetik.csv', 'text/csv;charset=utf-8', buildMagnetometerCsv(features));
              onShowToast('Manyetik CSV dışa aktarıldı.');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#314740] rounded text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
          >
            <Download className="w-3 h-3" /> CSV
          </button>
          <button
            type="button"
            disabled={!features.length}
            onClick={onClearFeatures}
            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#23332e] rounded text-[#8ea39a] hover:text-[#fb7185] disabled:opacity-40 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" /> Temizle
          </button>
        </div>
      </div>

      {/* Collapsible Manual µT fallback entry (useful on iOS Safari or external meters) */}
      <div className="pt-1 border-t border-[#23332e]">
        <button
          type="button"
          onClick={() => setShowManual((v) => !v)}
          className="text-[11px] font-medium text-[#38bdf8] hover:underline cursor-pointer"
        >
          {showManual ? 'Manuel µT ölçüm girişini gizle' : '+ Manuel / harici cihaz µT ölçümü ekle'}
        </button>

        {showManual && (
          <div className="mt-2 grid grid-cols-1 sm:grid-cols-[140px_1fr_auto] gap-2 items-end">
            <label className="block text-[11px] text-[#8ea39a]">
              Toplam Alan (µT)
              <input
                type="text"
                inputMode="decimal"
                value={manualFieldUt}
                onChange={(e) => setManualFieldUt(e.target.value)}
                placeholder="ör. 47,2"
                className="mt-1 w-full px-2.5 py-1.5 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
              />
            </label>
            <label className="block text-[11px] text-[#8ea39a]">
              Not (opsiyonel)
              <input
                type="text"
                value={manualNote}
                onChange={(e) => setManualNote(e.target.value)}
                placeholder="ör. Phyphox ölçümü, metalden uzak"
                className="mt-1 w-full px-2.5 py-1.5 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
              />
            </label>
            <button
              type="button"
              onClick={handleManualAdd}
              disabled={!activeCoords}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              Ölçüm Ekle
            </button>
          </div>
        )}
      </div>

      {status && <p className="text-xs text-[#f59e0b]">{status}</p>}

      <p className="text-[11px] text-[#6d837a] leading-relaxed">
        Not: Telefon manyetometresi yerel manyetik akı yoğunluğunu ve ferromanyetik/demir etkili sapmaları (±0,1–1 µT gürültü) ölçer. Araç, anahtar, hoparlör ve mıknatıslı kılıflardan uzak tutun; derinlik, su veya değerli metal varlığını tek başına kesinleştirmez.
      </p>
    </section>
  );
};
