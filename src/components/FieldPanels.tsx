import React, { useEffect, useRef, useState } from 'react';
import type {
  AssessmentItem,
  EnvSoilResult,
  FieldFormData,
  FieldRecord,
  LatLon,
  LidarPoint,
  MagneticFeature,
} from '../lib/types';
import {
  demColor,
  downloadBlob,
  EMPTY_FORM,
  envStampIndex,
  evaluateFieldForm,
  fmtTr,
  insideParcel,
  parcelInterior,
  samePolygon,
} from '../lib/geo';
import { parseCSV, parseLAS, parseMagneticGeoJSON } from '../lib/parsers';

const ENV_FIELDS: [string, string, 'moisture' | 'temp'][] = [
  ['soil_moisture_0_to_1cm', 'Nem · 0–1 cm', 'moisture'],
  ['soil_moisture_1_to_3cm', 'Nem · 1–3 cm', 'moisture'],
  ['soil_moisture_3_to_9cm', 'Nem · 3–9 cm', 'moisture'],
  ['soil_moisture_9_to_27cm', 'Nem · 9–27 cm', 'moisture'],
  ['soil_moisture_27_to_81cm', 'Nem · 27–81 cm', 'moisture'],
  ['soil_temperature_0cm', 'Sıcaklık · yüzey', 'temp'],
  ['soil_temperature_6cm', 'Sıcaklık · 6 cm', 'temp'],
  ['soil_temperature_18cm', 'Sıcaklık · 18 cm', 'temp'],
  ['soil_temperature_54cm', 'Sıcaklık · 54 cm', 'temp'],
];

// ---------- 03. Soil & Moisture ----------

interface SoilPanelProps {
  point: LatLon | null;
  vertices: LatLon[];
  boundary: LatLon[];
  envData: EnvSoilResult | null;
  onEnvData: (d: EnvSoilResult | null) => void;
  onFocusEnvMarker: () => void;
  soilGrids: { prop: string; depth: string; opacity: number; on: boolean };
  onSoilGrids: (sg: { prop: string; depth: string; opacity: number; on: boolean }) => void;
  soilGridsStatus: string;
  onSoilGridsStatus: (msg: string) => void;
}

export const SoilPanel: React.FC<SoilPanelProps> = ({
  point,
  vertices,
  boundary,
  envData,
  onEnvData,
  onFocusEnvMarker,
  soilGrids,
  onSoilGrids,
  soilGridsStatus,
  onSoilGridsStatus,
}) => {
  const [status, setStatus] = useState('Parsel çizmeden seçili noktayı veya merkezi sorgulayabilirsiniz.');
  const [loading, setLoading] = useState(false);

  const runEnv = async () => {
    const finished = boundary.length >= 3 && samePolygon(vertices, boundary);
    const p = finished ? parcelInterior(boundary) : point;
    if (!p || Math.abs(p[0]) > 85 || Math.abs(p[1]) >= 180) {
      setStatus('Önce geçerli koordinat seçin veya parsel çizin.');
      return;
    }
    setLoading(true);
    onEnvData(null);
    setStatus('Bölgesel model sunucusuna bağlanılıyor…');
    try {
      const q = new URLSearchParams({
        latitude: String(p[0]),
        longitude: String(p[1]),
        hourly: ENV_FIELDS.map((f) => f[0]).join(','),
        timezone: 'GMT',
        past_days: '1',
        forecast_days: '1',
        cell_selection: 'land',
      });
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      const idx = envStampIndex(data.hourly?.time || []);
      if (idx < 0) throw new Error('Uygun model saati bulunamadı.');

      const values: EnvSoilResult['values'] = {};
      let count = 0;
      for (const [key, , kind] of ENV_FIELDS) {
        const raw = data.hourly?.[key]?.[idx];
        const unit = data.hourly_units?.[key] || null;
        const ok =
          typeof raw === 'number' &&
          Number.isFinite(raw) &&
          (kind === 'moisture' ? raw >= 0 && raw <= 1 && unit === 'm³/m³' : unit === '°C');
        values[key] = { value: ok ? raw : null, unit };
        if (ok) count++;
      }
      if (!count) throw new Error('Geçerli toprak verisi bulunamadı.');

      const rawTime = String(data.hourly.time[idx]);
      const iso = /Z$|[+-]\d{2}:?\d{2}$/i.test(rawTime) ? rawTime : rawTime + 'Z';
      onEnvData({
        requested_coordinate: { latitude: p[0], longitude: p[1] },
        model_coordinate: { latitude: data.latitude, longitude: data.longitude },
        model_time_utc: new Date(iso).toISOString(),
        retrieved_at: new Date().toISOString(),
        parcel: finished ? boundary : [],
        values,
      });
      setStatus(`Model verileri alındı (${count}/${ENV_FIELDS.length}). Bölgesel tahmindir; saha ölçümü değildir.`);
    } catch (e) {
      setStatus('Veri alınamadı: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold text-[#e8f0ec]">03. Toprak ve Nem Laboratuvarı</h2>
        <p className="text-xs text-[#8ea39a] mt-1">
          Open-Meteo bölgesel toprak nemi/sıcaklığı ve ISRIC SoilGrids 250 m WMS katmanları. Sentinel-1 radar ve Landsat termal kesitleri için 02C modülünü kullanın.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={loading} onClick={runEnv} className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer">
          {loading ? 'Sorgulanıyor…' : 'Toprak Nemi ve Sıcaklığı Sorgula'}
        </button>
        <button type="button" disabled={!envData} onClick={onFocusEnvMarker} className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
          Haritada Göster
        </button>
        <button
          type="button"
          disabled={!envData}
          onClick={() => envData && downloadBlob('GeoScan_toprak_nemi.json', 'application/json', JSON.stringify(envData, null, 2))}
          className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
        >
          JSON İndir
        </button>
      </div>
      <p className="text-xs text-[#f59e0b]">{status}</p>

      {envData && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
          {ENV_FIELDS.map(([k, label, kind]) => {
            const v = envData.values[k]?.value;
            return (
              <div key={k} className="border border-[#23332e] bg-[#0e1614] rounded-lg p-2.5">
                <div className="text-[11px] text-[#8ea39a]">{label}</div>
                <div className="text-base font-mono font-semibold text-[#e8f0ec] mt-0.5">
                  {v !== null && v !== undefined ? (kind === 'moisture' ? `%${fmtTr(v * 100, 1)}` : `${fmtTr(v, 1)} °C`) : '—'}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="pt-3 border-t border-[#23332e] space-y-2">
        <h3 className="text-sm font-semibold text-[#e8f0ec]">SoilGrids · Bölgesel Toprak Katmanları (250 m)</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <select
            value={soilGrids.prop}
            onChange={(e) => onSoilGrids({ ...soilGrids, prop: e.target.value })}
            className="px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
          >
            <option value="clay">Kil (g/kg)</option>
            <option value="sand">Kum (g/kg)</option>
            <option value="silt">Silt (g/kg)</option>
            <option value="phh2o">pH (×10)</option>
            <option value="cfvo">İri parça (cm³/dm³)</option>
          </select>
          <select
            value={soilGrids.depth}
            onChange={(e) => onSoilGrids({ ...soilGrids, depth: e.target.value })}
            className="px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
          >
            {['0-5cm', '5-15cm', '15-30cm', '30-60cm', '60-100cm', '100-200cm'].map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-[#8ea39a]">
            <span>%{soilGrids.opacity}</span>
            <input
              type="range"
              min={10}
              max={100}
              value={soilGrids.opacity}
              onChange={(e) => onSoilGrids({ ...soilGrids, opacity: Number(e.target.value) })}
              className="flex-1 accent-[#a3e670]"
            />
          </label>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              onSoilGridsStatus('ISRIC bölgesel katmanı yükleniyor…');
              onSoilGrids({ ...soilGrids, on: true });
            }}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#314740] bg-[#162420] text-[#e8f0ec] hover:border-[#a3e670] cursor-pointer"
          >
            Toprak Haritasını Göster
          </button>
          <button
            type="button"
            onClick={() => {
              onSoilGrids({ ...soilGrids, on: false });
              onSoilGridsStatus('Katman kapalı.');
            }}
            className="px-3 py-1.5 text-xs rounded-lg border border-[#23332e] bg-[#0e1614] text-[#8ea39a] cursor-pointer"
          >
            Kaldır
          </button>
        </div>
        <p className="text-xs text-[#8ea39a]">{soilGridsStatus}</p>
      </div>
    </section>
  );
};

// ---------- 05. Field Drainage / Kirs Assessment + 04. Saved Records ----------

interface FieldFormPanelProps {
  point: LatLon | null;
  form: FieldFormData;
  onFormChange: (next: FieldFormData) => void;
  records: FieldRecord[];
  onSaveRecord: () => void;
  onOpenRecord: (rec: FieldRecord) => void;
  onExportGeoJson: () => void;
  onRequestWipe: () => void;
}

export const FieldFormPanel: React.FC<FieldFormPanelProps> = ({
  point,
  form,
  onFormChange,
  records,
  onSaveRecord,
  onOpenRecord,
  onExportGeoJson,
  onRequestWipe,
}) => {
  const [assessment, setAssessment] = useState<AssessmentItem[] | null>(null);
  const setField = (k: keyof FieldFormData, v: string) => onFormChange({ ...form, [k]: v });
  const filledCount = (['soil', 'rock', 'slope', 'water', 'hard', 'crop', 'infil'] as const).filter((k) => form[k]).length;

  return (
    <div className="space-y-4">
      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#e8f0ec]">05. Drenaj ve Kirs İncelemesi</h2>
          <p className="text-xs text-[#8ea39a] mt-1">
            Kural tabanlı saha gözlemi değerlendirmesi. Bilinmeyen bilgi risk yok anlamına gelmez.
          </p>
        </div>

        <label className="block text-xs text-[#8ea39a]">
          Tarla / nokta adı
          <input
            value={form.name}
            maxLength={80}
            onChange={(e) => setField('name', e.target.value)}
            placeholder="Örn. kuzey parseli"
            className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block text-xs text-[#8ea39a]">
            Toprak bünyesi
            <select value={form.soil} onChange={(e) => setField('soil', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">Bilinmiyor</option>
              <option value="clay">Killi / ağır</option>
              <option value="loam">Tınlı</option>
              <option value="sand">Kumlu</option>
              <option value="silt">Siltli</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Ana materyal
            <select value={form.rock} onChange={(e) => setField('rock', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">Bilinmiyor</option>
              <option value="marl">Marn / killi kireçtaşı</option>
              <option value="lime">Kireçtaşı / kalkerli</option>
              <option value="clay">Kilce zengin tortul</option>
              <option value="alluvial">Alüvyon</option>
              <option value="other">Diğer kayaç</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Topoğrafik konum
            <select value={form.slope} onChange={(e) => setField('slope', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">Bilinmiyor</option>
              <option value="low">Çukur / su toplama</option>
              <option value="flat">Düz</option>
              <option value="hill">Eğimli</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Su kalma süresi
            <select value={form.water} onChange={(e) => setField('water', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">Gözlem yok</option>
              <option value="none">Birikme görülmedi</option>
              <option value="short">24 saatten az</option>
              <option value="mid">24–72 saat</option>
              <option value="long">72 saatten fazla</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Sert tabaka gözlemi
            <select value={form.hard} onChange={(e) => setField('hard', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">İncelenmedi</option>
              <option value="none">Yok</option>
              <option value="calc">Kalkersi / beyaz sert (kirs)</option>
              <option value="rock">Kaya benzeri sert</option>
              <option value="compact">Sıkışmış toprak</option>
              <option value="unclear">Sert, türü belirsiz</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Tabaka derinliği (cm)
            <input type="number" min={0} max={2000} step="any" value={form.depth} onChange={(e) => setField('depth', e.target.value)} placeholder="Ölçüldüyse" className="mt-1 w-full px-2.5 py-2 text-xs font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Bitki gelişimi
            <select value={form.crop} onChange={(e) => setField('crop', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">Bilinmiyor</option>
              <option value="normal">Normal</option>
              <option value="poor">Yer yer zayıf</option>
              <option value="wet">Su birikimiyle örtüşüyor</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Geçirgenlik gözlemi
            <select value={form.infil} onChange={(e) => setField('infil', e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="">Ölçülmedi</option>
              <option value="slow">Yavaş</option>
              <option value="normal">Normal / hızlı</option>
            </select>
          </label>
        </div>

        <label className="block text-xs text-[#8ea39a]">
          Arazi notları
          <textarea rows={2} maxLength={1500} value={form.notes} onChange={(e) => setField('notes', e.target.value)} placeholder="MTA paftası, burgu gözlemi, yağış tarihi…" className="mt-1 w-full px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
        </label>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setAssessment(evaluateFieldForm(form))} className="flex-1 px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] cursor-pointer">
            Ön Değerlendirme Yap
          </button>
          <button type="button" onClick={onSaveRecord} disabled={!point} className="px-4 py-2 text-xs font-medium rounded-lg border border-[#314740] bg-[#162420] text-[#e8f0ec] hover:border-[#a3e670] disabled:opacity-40 cursor-pointer">
            Noktayı Kaydet
          </button>
          <button type="button" onClick={() => { onFormChange({ ...EMPTY_FORM }); setAssessment(null); }} className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#8ea39a] cursor-pointer">
            Sıfırla
          </button>
        </div>

        {assessment && (
          <div className="space-y-2 pt-2 border-t border-[#23332e]">
            <p className="text-xs text-[#8ea39a]">Veri kapsamı: {filledCount}/7 alan (güven yüzdesi değildir).</p>
            {assessment.map((x) => (
              <div key={x.title} className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-sm text-[#e8f0ec]">{x.title}</strong>
                  <span className={`text-xs ${x.level === 'Belirlenemedi' || x.level === 'Veri yetersiz' ? 'text-[#f59e0b]' : 'text-[#a3e670]'}`}>
                    {x.level}
                  </span>
                </div>
                <p className="text-xs text-[#cbd8d2] mt-1">{x.why}</p>
                <p className="text-xs text-[#8ea39a] mt-1">Sonraki adım: {x.next}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 04. Saved Records */}
      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[#e8f0ec]">04. Saha Kayıtları ({records.length})</h2>
          <div className="flex gap-2">
            <button type="button" onClick={onExportGeoJson} className="px-3 py-1.5 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] hover:border-[#a3e670] cursor-pointer">
              GeoJSON İndir
            </button>
            <button type="button" disabled={!records.length} onClick={onRequestWipe} className="px-3 py-1.5 text-xs border border-[#23332e] rounded-lg text-[#fb7185] hover:border-[#fb7185]/60 disabled:opacity-40 cursor-pointer">
              Tümünü Sil
            </button>
          </div>
        </div>
        {!records.length ? (
          <p className="text-xs text-[#8ea39a]">Henüz yerel kayıt yok.</p>
        ) : (
          <div className="divide-y divide-[#23332e]">
            {records.map((r, i) => (
              <div key={`${r.date}-${i}`} className="py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#e8f0ec] truncate">{r.name || `Nokta ${i + 1}`}</div>
                  <div className="text-xs font-mono text-[#8ea39a]">
                    {r.lat.toFixed(5)}, {r.lon.toFixed(5)} · {new Date(r.date).toLocaleDateString('tr-TR')}
                  </div>
                </div>
                <button type="button" onClick={() => onOpenRecord(r)} className="px-3 py-1.5 text-xs border border-[#23332e] rounded-lg text-[#a3e670] hover:border-[#a3e670] cursor-pointer shrink-0">
                  Aç
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

// ---------- LiDAR & Magnetic Field Import ----------

interface LidarMagPanelProps {
  boundary: LatLon[];
  vertices: LatLon[];
  onLidarVisible: (pts: LidarPoint[]) => void;
  onLidarFit: () => void;
  magneticFeatures: MagneticFeature[];
  onMagneticFeatures: (f: MagneticFeature[]) => void;
  magneticVisible: boolean;
  onMagneticVisible: (v: boolean) => void;
  onMagneticFit: () => void;
}

export const LidarMagPanel: React.FC<LidarMagPanelProps> = ({
  boundary,
  vertices,
  onLidarVisible,
  onLidarFit,
  magneticFeatures,
  onMagneticFeatures,
  magneticVisible,
  onMagneticVisible,
  onMagneticFit,
}) => {
  const [crs, setCrs] = useState('4326');
  const [scopeParcel, setScopeParcel] = useState(false);
  const [groundOnly, setGroundOnly] = useState(false);
  const [allPoints, setAllPoints] = useState<LidarPoint[]>([]);
  const [drawnPoints, setDrawnPoints] = useState<LidarPoint[]>([]);
  const [fileName, setFileName] = useState('');
  const [lidarStatus, setLidarStatus] = useState('Henüz ölçüm dosyası yüklenmedi.');
  const [angle, setAngle] = useState(35);
  const [magStatus, setMagStatus] = useState('Henüz saha verisi yüklenmedi.');
  const fileRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const renderFilter = (source: LidarPoint[], fit: boolean, name = fileName) => {
    if (!source.length) {
      setDrawnPoints([]);
      onLidarVisible([]);
      return;
    }
    const finished = boundary.length >= 3 && samePolygon(boundary, vertices);
    if (scopeParcel && !finished) {
      setLidarStatus('Önce tarla sınırını tamamla veya parsel filtresini kapat.');
      return;
    }
    const filtered = source.filter(
      (p) => (!groundOnly || p.c === 2) && (!scopeParcel || insideParcel([p.lat, p.lon], boundary))
    );
    if (!filtered.length) {
      setDrawnPoints([]);
      onLidarVisible([]);
      setLidarStatus('Seçilen alanda / sınıfta geçerli nokta yok.');
      return;
    }
    const step = Math.max(1, Math.ceil(filtered.length / 16000));
    const draw = filtered.filter((_, i) => i % step === 0);
    setDrawnPoints(draw);
    onLidarVisible(draw);
    setLidarStatus(`${name} · ${filtered.length.toLocaleString('tr-TR')} nokta (${draw.length.toLocaleString('tr-TR')} gösteriliyor).`);
    if (fit) setTimeout(onLidarFit, 60);
  };

  useEffect(() => {
    if (allPoints.length) renderFilter(allPoints, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeParcel, groundOnly]);

  // 3D canvas projection preview
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !drawnPoints.length) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.width;
    const h = c.height;
    ctx.fillStyle = '#0b1210';
    ctx.fillRect(0, 0, w, h);

    const lat0 = drawnPoints[0].lat;
    const lon0 = drawnPoints[0].lon;
    const cs = Math.cos((lat0 * Math.PI) / 180);
    const rad = (angle * Math.PI) / 180;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const projected = drawnPoints.map((p) => {
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
      const px = (p.lon - lon0) * 111320 * cs;
      const py = (p.lat - lat0) * 111320;
      const x = px * Math.cos(rad) - py * Math.sin(rad);
      const y = px * Math.sin(rad) + py * Math.cos(rad);
      return { x, y, z: p.z };
    });
    const pts = projected.map((p) => ({
      u: p.x,
      v: -p.y * 0.45 - (p.z - minZ) * 0.89,
      depth: p.y * 0.89 - (p.z - minZ) * 0.45,
      z: p.z,
    }));
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of pts) {
      minU = Math.min(minU, p.u);
      maxU = Math.max(maxU, p.u);
      minV = Math.min(minV, p.v);
      maxV = Math.max(maxV, p.v);
    }
    const scale = Math.min((w - 28) / Math.max(1, maxU - minU), (h - 28) / Math.max(1, maxV - minV));
    pts.sort((a, b) => a.depth - b.depth);
    for (const p of pts) {
      ctx.fillStyle = demColor(maxZ === minZ ? 0.5 : (p.z - minZ) / (maxZ - minZ));
      ctx.fillRect(w / 2 + (p.u - (minU + maxU) / 2) * scale, h / 2 + (p.v - (minV + maxV) / 2) * scale, 2, 2);
    }
  }, [drawnPoints, angle]);

  const handleLoadLidar = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return setLidarStatus('LAS veya CSV dosyası seçin.');
    if (file.size > 25 * 1024 * 1024) return setLidarStatus('Dosya sınırı 25 MB.');
    try {
      const data = /\.las$/i.test(file.name) ? parseLAS(await file.arrayBuffer(), crs) : parseCSV(await file.text(), crs);
      if (!data.length) throw new Error('Geçerli nokta bulunamadı.');
      setAllPoints(data);
      setFileName(file.name);
      renderFilter(data, true, file.name);
    } catch (e) {
      setLidarStatus('Dosya okunamadı: ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const handleMagFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Dosya 5 MB sınırını aşıyor.');
      const { valid, skipped } = parseMagneticGeoJSON(await file.text());
      onMagneticFeatures(valid);
      onMagneticVisible(true);
      setMagStatus(`${valid.length} ölçüm yüklendi. ${skipped} geçersiz nokta atlandı.`);
      setTimeout(onMagneticFit, 60);
    } catch (err) {
      setMagStatus('Yükleme başarısız: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-4">
      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#e8f0ec]">LiDAR Nokta Bulutu (Yerel LAS / CSV / XYZ)</h2>
          <p className="text-xs text-[#8ea39a] mt-1">
            Noktalı virgüllü Türkçe ondalıklı CSV ve LAS 1.1–1.4 desteklenir. Sıkıştırılmış LAZ önce dönüştürülmelidir.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block text-xs text-[#8ea39a]">
            Dosya (maks. 25 MB)
            <input ref={fileRef} type="file" accept=".las,.csv,.xyz,.txt" className="mt-1 w-full text-xs text-[#e8f0ec] file:mr-2 file:px-3 file:py-1.5 file:rounded file:border-0 file:bg-[#162420] file:text-[#a3e670]" />
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Yatay CRS
            <select value={crs} onChange={(e) => setCrs(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="4326">WGS84 — X: boylam, Y: enlem</option>
              <option value="32635">EPSG:32635 — UTM 35N</option>
              <option value="32636">EPSG:32636 — UTM 36N</option>
              <option value="32637">EPSG:32637 — UTM 37N</option>
              <option value="32638">EPSG:32638 — UTM 38N</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-4 text-xs text-[#8ea39a]">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={scopeParcel} onChange={(e) => setScopeParcel(e.target.checked)} className="accent-[#a3e670]" />
            Yalnız çizilmiş tarla sınırı
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={groundOnly} onChange={(e) => setGroundOnly(e.target.checked)} className="accent-[#a3e670]" />
            Yalnız zemin (LAS sınıf 2)
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleLoadLidar} className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] cursor-pointer">
            Dosyayı Yükle ve Göster
          </button>
          <button type="button" disabled={!drawnPoints.length} onClick={onLidarFit} className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
            Haritada Göster
          </button>
          <button
            type="button"
            onClick={() => {
              setAllPoints([]);
              setDrawnPoints([]);
              onLidarVisible([]);
              setFileName('');
              if (fileRef.current) fileRef.current.value = '';
              setLidarStatus('Temizlendi.');
            }}
            className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#8ea39a] cursor-pointer"
          >
            Temizle
          </button>
        </div>

        <p className="text-xs text-[#f59e0b]">{lidarStatus}</p>

        {drawnPoints.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-[#23332e]">
            <canvas ref={canvasRef} width={640} height={240} className="w-full rounded-lg border border-[#23332e]" />
            <label className="flex items-center gap-3 text-xs text-[#8ea39a]">
              <span>3B Döndür ({angle}°)</span>
              <input type="range" min={0} max={360} value={angle} onChange={(e) => setAngle(Number(e.target.value))} className="flex-1 accent-[#a3e670]" />
            </label>
          </div>
        )}
      </section>

      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#e8f0ec]">GeoScan Field / Manyetik Saha Katmanı</h2>
          <p className="text-xs text-[#8ea39a] mt-1">
            Telefonda ölçülmüş GeoJSON dosyasını aç. Renkler manyetik sapmayı (±20 µT ölçeği) gösterir; sıcaklık veya derinlik ölçmez.
          </p>
        </div>
        <input type="file" accept=".geojson,.json,application/geo+json,application/json" onChange={handleMagFile} className="text-xs text-[#e8f0ec] file:mr-2 file:px-3 file:py-1.5 file:rounded file:border-0 file:bg-[#162420] file:text-[#a3e670]" />
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!magneticFeatures.length} onClick={() => onMagneticVisible(!magneticVisible)} className="px-3 py-1.5 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
            {magneticVisible ? 'Gizle' : 'Göster'}
          </button>
          <button type="button" disabled={!magneticFeatures.length} onClick={onMagneticFit} className="px-3 py-1.5 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
            Ölçümlere Git
          </button>
          <button
            type="button"
            disabled={!magneticFeatures.length}
            onClick={() => {
              onMagneticFeatures([]);
              setMagStatus('Saha katmanı kaldırıldı.');
            }}
            className="px-3 py-1.5 text-xs border border-[#23332e] rounded-lg text-[#8ea39a] disabled:opacity-40 cursor-pointer"
          >
            Kaldır
          </button>
        </div>
        <p className="text-xs text-[#f59e0b]">{magStatus}</p>
      </section>
    </div>
  );
};
