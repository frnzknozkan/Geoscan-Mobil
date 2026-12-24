import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import type { LatLon, NdmiResult, StacRow, UyduRecord } from '../lib/types';
import { downloadBlob, fmtTr, HD_CREDIT, HD_URL, samePolygon } from '../lib/geo';
import {
  canAnalyzeNdmi,
  CAT_PROVIDERS,
  cloudCoverVal,
  latLonToUyduCell,
  loadUyduMeasurement,
  NDMI_COLORS,
  runNdmiAnalysis,
  searchStacProvider,
  uyduFootprint,
} from '../lib/satellite';

interface SatellitePanelsProps {
  point: LatLon | null;
  vertices: LatLon[];
  boundary: LatLon[];
  uyduRecord: UyduRecord | null;
  onUyduRecord: (rec: UyduRecord | null) => void;
  uyduShowOutline: boolean;
  onUyduShowOutline: (v: boolean) => void;
  onFocusPoint: (p: LatLon, zoom: number) => void;
  onStacOutline: (geom: GeoJSON.GeoJsonObject | null) => void;
  ndmiResult: NdmiResult | null;
  onNdmiResult: (res: NdmiResult | null) => void;
  onEnsureSatView: () => void;
}

export const SatellitePanels: React.FC<SatellitePanelsProps> = ({
  point,
  vertices,
  boundary,
  uyduRecord,
  onUyduRecord,
  uyduShowOutline,
  onUyduShowOutline,
  onFocusPoint,
  onStacOutline,
  ndmiResult,
  onNdmiResult,
  onEnsureSatView,
}) => {
  // 02C Planetary Computer state
  const [records, setRecords] = useState<{ heat?: UyduRecord; radar?: UyduRecord }>({});
  const [activeKey, setActiveKey] = useState<'heat' | 'vv' | 'vh' | null>(null);
  const [heatDate, setHeatDate] = useState('');
  const [radarDate, setRadarDate] = useState('');
  const [uyduStatus, setUyduStatus] = useState('Haritada bir nokta seçin veya koordinat girin.');
  const [pendingKind, setPendingKind] = useState<'heat' | 'radar' | null>(null);
  const [retryKind, setRetryKind] = useState<'heat' | 'radar' | null>(null);
  const [pickedText, setPickedText] = useState('');
  const uyduAbortRef = useRef<AbortController | null>(null);

  const miniDivRef = useRef<HTMLDivElement>(null);
  const miniMapRef = useRef<L.Map | null>(null);
  const miniLayerRef = useRef<L.LayerGroup | null>(null);
  const pickMarkRef = useRef<L.CircleMarker | null>(null);

  // Reset 02C when point changes
  const prevPointKey = useRef<string>('');
  useEffect(() => {
    const key = JSON.stringify(point);
    if (prevPointKey.current && prevPointKey.current !== key) {
      uyduAbortRef.current?.abort();
      setRecords({});
      setActiveKey(null);
      setRetryKind(null);
      setPendingKind(null);
      setPickedText('');
      onUyduRecord(null);
      setUyduStatus(point ? 'Nokta seçildi. Ölçüm için bir uydu seçin.' : 'Haritada bir nokta seçin.');
    }
    prevPointKey.current = key;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [point]);

  // Keep active record synced to parent map outline
  useEffect(() => {
    const rec = activeKey ? records[activeKey === 'heat' ? 'heat' : 'radar'] || null : null;
    onUyduRecord(rec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, records]);

  // Mini locator map
  useEffect(() => {
    if (!point || !miniDivRef.current) return;
    if (!miniMapRef.current) {
      const m = L.map(miniDivRef.current, {
        zoomControl: false,
        attributionControl: true,
        scrollWheelZoom: false,
        maxZoom: 21,
        minZoom: 2,
      });
      L.tileLayer(HD_URL, { maxNativeZoom: 19, maxZoom: 21, attribution: HD_CREDIT }).addTo(m);
      L.control.scale({ imperial: false, maxWidth: 68 }).addTo(m);
      L.control.zoom({ position: 'topright' }).addTo(m);
      miniLayerRef.current = L.layerGroup().addTo(m);
      miniMapRef.current = m;
    }
    const m = miniMapRef.current;
    const lg = miniLayerRef.current!;
    lg.clearLayers();
    pickMarkRef.current = null;

    const rec = activeKey ? records[activeKey === 'heat' ? 'heat' : 'radar'] : undefined;
    if (rec && activeKey) {
      const corners = uyduFootprint(rec.grid);
      L.polygon(corners, { fill: false, weight: 2, color: '#fff', opacity: 0.92, dashArray: '6 5', interactive: false }).addTo(lg);
      m.fitBounds(L.latLngBounds(corners), { padding: [40, 40], animate: false });
      const sum = rec.summary[activeKey];
      const unit = activeKey === 'heat' ? ' °C' : ' dB';
      const cv = sum.cells[60];
      setPickedText(
        cv === null ? 'Merkez · Veri yok' : `Merkez · ${fmtTr(cv, 2)}${unit} · Fark ${cv > sum.median ? '+' : ''}${fmtTr(cv - sum.median, 2)}${unit}`
      );
    } else {
      m.setView(point, 18, { animate: false });
    }
    L.circleMarker(point, { radius: 8, weight: 2, color: '#0b1210', fillColor: '#a3e670', fillOpacity: 1, interactive: false }).addTo(lg);

    m.off('click');
    m.on('click', (e: L.LeafletMouseEvent) => {
      if (!rec || !activeKey) return;
      const cell = latLonToUyduCell(rec.grid, e.latlng.lat, e.latlng.lng);
      if (pickMarkRef.current) lg.removeLayer(pickMarkRef.current);
      if (!cell) {
        setPickedText('Ölçüm alanının içine dokunun.');
        return;
      }
      const sum = rec.summary[activeKey];
      const v = sum.cells[cell.index];
      const unit = activeKey === 'heat' ? ' °C' : ' dB';
      setPickedText(
        `${cell.index === 60 ? 'Merkez' : 'Seçilen piksel'} · ${
          v === null ? 'Veri yok' : `${fmtTr(v, 2)}${unit} · Fark ${v > sum.median ? '+' : ''}${fmtTr(v - sum.median, 2)}${unit}`
        }`
      );
      if (cell.index !== 60) {
        pickMarkRef.current = L.circleMarker(e.latlng, {
          radius: 6,
          color: '#fff',
          weight: 2,
          fillColor: '#38bdf8',
          fillOpacity: 1,
          interactive: false,
        }).addTo(lg);
      }
    });

    setTimeout(() => m.invalidateSize(), 40);
  }, [point, activeKey, records]);

  useEffect(() => {
    return () => {
      miniMapRef.current?.remove();
      miniMapRef.current = null;
      uyduAbortRef.current?.abort();
    };
  }, []);

  const runUydu = async (kind: 'heat' | 'radar', nearest = false) => {
    if (!point || Math.abs(point[0]) > 85 || Math.abs(point[1]) >= 180) {
      setUyduStatus('Önce geçerli bir enlem/boylam seçin.');
      return;
    }
    uyduAbortRef.current?.abort();
    const ctrl = new AbortController();
    uyduAbortRef.current = ctrl;
    const timer = setTimeout(() => ctrl.abort(), 60000);
    const day = kind === 'heat' ? heatDate : radarDate;
    setPendingKind(kind);
    setRetryKind(null);
    setUyduStatus(nearest ? '±16 gün içinde en yakın çekim aranıyor…' : 'Uydu kesiti okunuyor…');
    try {
      const rec = await loadUyduMeasurement(kind, point, day, ctrl.signal, nearest);
      setRecords((prev) => ({ ...prev, [kind]: rec }));
      setActiveKey(kind === 'heat' ? 'heat' : 'vv');
      setUyduStatus(kind === 'heat' ? 'Landsat yüzey sıcaklığı okundu.' : 'VV ve VH aynı geçişten okundu.');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setUyduStatus(`Okuma tamamlanamadı: ${msg}`);
      if (day && !nearest && !ctrl.signal.aborted) setRetryKind(kind);
    } finally {
      clearTimeout(timer);
      setPendingKind(null);
    }
  };

  // ---------- 06. STAC Catalog & Sentinel-2 NDMI ----------
  const today = new Date().toISOString().slice(0, 10);
  const sixtyAgo = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
  const [catSource, setCatSource] = useState<'both' | 'earth' | 'ms'>('both');
  const [catFamily, setCatFamily] = useState<'s2' | 's1' | 'landsat' | 'dem'>('s2');
  const [catFrom, setCatFrom] = useState(sixtyAgo);
  const [catTo, setCatTo] = useState(today);
  const [catRows, setCatRows] = useState<StacRow[]>([]);
  const [catStatus, setCatStatus] = useState('Nokta seç veya tarla çiz ve sorgula.');
  const [catProviderLogs, setCatProviderLogs] = useState<string[]>([]);
  const [catWorking, setCatWorking] = useState(false);
  const [ndmiStatus, setNdmiStatus] = useState('Bitirilmiş parsel için Sentinel-2 NDMI (20 m) analizi.');
  const [ndmiWorking, setNdmiWorking] = useState(false);
  const catAbortRef = useRef<AbortController | null>(null);
  const ndmiAbortRef = useRef<AbortController | null>(null);

  const hasFinishedParcel = boundary.length >= 3 && samePolygon(vertices, boundary);

  const runStac = async () => {
    if (vertices.length >= 3 && !hasFinishedParcel) {
      setCatStatus('Önce tarla sınırını bitir.');
      return;
    }
    let bbox: number[];
    if (hasFinishedParcel) {
      const ys = boundary.map((p) => p[0]);
      const xs = boundary.map((p) => p[1]);
      bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    } else if (point) {
      const d = 0.002;
      bbox = [Math.max(-180, point[1] - d), Math.max(-90, point[0] - d), Math.min(180, point[1] + d), Math.min(90, point[0] + d)];
    } else {
      setCatStatus('Haritada nokta seç veya tarla sınırını tamamla.');
      return;
    }
    if (catFamily !== 'dem' && (!catFrom || !catTo || catFrom > catTo)) {
      setCatStatus('Geçerli başlangıç ve bitiş tarihi seç.');
      return;
    }

    catAbortRef.current?.abort();
    const ctrl = new AbortController();
    catAbortRef.current = ctrl;
    const datetime = catFamily === 'dem' ? null : `${catFrom}T00:00:00Z/${catTo}T23:59:59Z`;
    const keys: ('earth' | 'ms')[] = catSource === 'both' ? ['earth', 'ms'] : [catSource];

    setCatRows([]);
    setCatProviderLogs([]);
    setCatWorking(true);
    setCatStatus('Kataloglar sorgulanıyor…');
    onStacOutline(null);

    const gathered: StacRow[] = [];
    const logs: string[] = [];
    await Promise.allSettled(
      keys.map(async (key) => {
        try {
          const r = await searchStacProvider(key, catFamily, bbox, datetime, ctrl.signal);
          gathered.push(...r.items);
          logs.push(`${CAT_PROVIDERS[key].label}: ${r.items.length} kayıt${r.more ? ' (ilk sayfa)' : ''}`);
        } catch (e) {
          logs.push(`${CAT_PROVIDERS[key].label}: ${e instanceof Error ? e.message : String(e)}`);
        }
      })
    );

    if (ctrl.signal.aborted) return;
    gathered.sort(
      (a, b) =>
        (catFamily === 's2' ? cloudCoverVal(a.item) - cloudCoverVal(b.item) : 0) ||
        String(b.item.properties?.datetime || '').localeCompare(String(a.item.properties?.datetime || ''))
    );
    setCatRows(gathered);
    setCatProviderLogs(logs);
    setCatWorking(false);
    setCatStatus(`${gathered.length} kayıt bulundu.`);
  };

  const runNdmi = async (chosen: any | null = null) => {
    if (!hasFinishedParcel) {
      setNdmiStatus('Önce tarla sınırını çiz ve bitir.');
      return;
    }
    ndmiAbortRef.current?.abort();
    const ctrl = new AbortController();
    ndmiAbortRef.current = ctrl;
    setNdmiWorking(true);
    onNdmiResult(null);
    try {
      const res = await runNdmiAnalysis(boundary, chosen, ctrl.signal, setNdmiStatus);
      onNdmiResult(res);
      onEnsureSatView();
      setNdmiStatus(
        `${res.date.slice(0, 10)} UTC · ${res.cells.length} piksel · kapsam %${Math.round(res.coverage * 100)} · ort. ${fmtTr(res.mean ?? 0, 3)}`
      );
    } catch (e) {
      setNdmiStatus('NDMI hatası: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setNdmiWorking(false);
    }
  };

  const activeRec = activeKey ? records[activeKey === 'heat' ? 'heat' : 'radar'] : null;

  return (
    <div className="space-y-4">
      {/* 02C Panel */}
      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#e8f0ec]">02C. Uydu Ölçümleri (Yüzey Sıcaklığı ve Radar)</h2>
          <p className="text-xs text-[#8ea39a] mt-1">
            Microsoft Planetary Computer üzerinden 11×11 piksel kesiti (Landsat 30 m / Sentinel-1 RTC 10 m).
          </p>
        </div>

        <p className="text-xs text-[#f59e0b]">{uyduStatus}</p>

        {/* Three Tabs */}
        <div className="grid grid-cols-3 gap-2">
          {([
            ['heat', 'Sıcaklık', records.heat?.summary.heat?.cells[60], ' °C'],
            ['vv', 'Radar VV', records.radar?.summary.vv?.cells[60], ' dB'],
            ['vh', 'Radar VH', records.radar?.summary.vh?.cells[60], ' dB'],
          ] as const).map(([key, label, val, unit]) => (
            <button
              key={key}
              type="button"
              disabled={!records[key === 'heat' ? 'heat' : 'radar']}
              onClick={() => setActiveKey(key)}
              className={`p-3 rounded-lg border text-center transition-colors cursor-pointer disabled:opacity-45 ${
                activeKey === key
                  ? 'border-[#a3e670] bg-[#a3e670]/15 text-[#a3e670]'
                  : 'border-[#23332e] bg-[#0e1614] text-[#e8f0ec]'
              }`}
            >
              <div className="text-xs text-[#8ea39a]">{label}</div>
              <div className="text-lg font-mono font-semibold mt-1">{val != null ? `${fmtTr(val, 2)}${unit}` : '—'}</div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3 space-y-2">
            <label className="block text-xs text-[#8ea39a]">
              Landsat günü (UTC, boş = son)
              <input type="date" value={heatDate} onChange={(e) => setHeatDate(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 text-sm bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
            </label>
            <button type="button" disabled={!!pendingKind} onClick={() => runUydu('heat')} className="w-full py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer">
              {pendingKind === 'heat' ? 'Okunuyor…' : 'Sıcaklığı Oku'}
            </button>
          </div>
          <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3 space-y-2">
            <label className="block text-xs text-[#8ea39a]">
              Sentinel-1 günü (UTC, boş = son)
              <input type="date" value={radarDate} onChange={(e) => setRadarDate(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 text-sm bg-[#0b1210] border border-[#23332e] rounded text-[#e8f0ec]" />
            </label>
            <button type="button" disabled={!!pendingKind} onClick={() => runUydu('radar')} className="w-full py-2 text-xs font-semibold rounded-lg bg-[#38bdf8] text-[#071923] hover:bg-[#5ecbff] disabled:opacity-45 cursor-pointer">
              {pendingKind === 'radar' ? 'Okunuyor…' : 'VV ve VH Oku'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {retryKind && !pendingKind && (
            <button type="button" onClick={() => runUydu(retryKind, true)} className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#a3e670] text-[#a3e670] cursor-pointer">
              En yakın çekimi ara (±16 gün)
            </button>
          )}
          {pendingKind && (
            <button type="button" onClick={() => uyduAbortRef.current?.abort()} className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#23332e] text-[#e8f0ec] cursor-pointer">
              İptal
            </button>
          )}
          <label className="inline-flex items-center gap-2 text-xs text-[#8ea39a] ml-auto">
            <input type="checkbox" checked={uyduShowOutline} onChange={(e) => onUyduShowOutline(e.target.checked)} className="accent-[#a3e670]" />
            Ana haritada ölçüm sınırı
          </label>
          <button
            type="button"
            disabled={!point}
            onClick={() => point && onFocusPoint(point, activeKey === 'heat' ? 16 : 18)}
            className="px-3 py-1.5 text-xs border border-[#314740] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
          >
            Haritaya Git
          </button>
        </div>

        {point && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#23332e]">
            <div>
              <div ref={miniDivRef} className="h-[240px] rounded-lg border border-[#23332e] bg-[#0b1210]" />
              {pickedText && <p className="text-xs font-mono text-[#a3e670] mt-1.5">{pickedText}</p>}
            </div>
            {activeRec && activeKey && (
              <div className="text-xs space-y-2">
                <div className="text-sm font-semibold text-[#e8f0ec]">
                  {activeKey === 'heat' ? 'Yüzey Sıcaklığı' : activeKey === 'vv' ? 'Radar VV' : 'Radar VH'}
                </div>
                <div className="text-[#8ea39a] font-mono">{String(activeRec.item.properties?.datetime || '').slice(0, 19).replace('T', ' ')} UTC</div>
                <div className="border-t border-b border-[#23332e] py-2 space-y-1 font-mono">
                  <div className="flex justify-between">
                    <span className="text-[#8ea39a]">Çevre medyanı</span>
                    <span>{fmtTr(activeRec.summary[activeKey].median, 2)}{activeKey === 'heat' ? ' °C' : ' dB'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#8ea39a]">Geçerli komşu</span>
                    <span>{activeRec.summary[activeKey].count} / 120</span>
                  </div>
                </div>
                <div className="text-[11px] font-mono text-[#8ea39a] break-all">{activeRec.item.id}</div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 06. STAC Catalog & NDMI */}
      <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#e8f0ec]">06. Uydu Veri Kataloğu (STAC) ve NDMI</h2>
          <p className="text-xs text-[#8ea39a] mt-1">
            Element 84 ve Microsoft Planetary Computer kataloglarında gerçek sahne arama; bitirilmiş parsel için doğrudan 20 m Sentinel-2 NDMI hesabı.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <label className="block text-xs text-[#8ea39a]">
            Sağlayıcı
            <select value={catSource} onChange={(e) => setCatSource(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="both">Her iki katalog</option>
              <option value="earth">Element 84</option>
              <option value="ms">Microsoft PC</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Veri türü
            <select value={catFamily} onChange={(e) => setCatFamily(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
              <option value="s2">Sentinel-2 · optik</option>
              <option value="s1">Sentinel-1 · radar GRD</option>
              <option value="landsat">Landsat · optik/termal</option>
              <option value="dem">Copernicus DEM · 30 m</option>
            </select>
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Başlangıç (UTC)
            <input type="date" disabled={catFamily === 'dem'} value={catFrom} onChange={(e) => setCatFrom(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Bitiş (UTC)
            <input type="date" disabled={catFamily === 'dem'} value={catTo} onChange={(e) => setCatTo(e.target.value)} className="mt-1 w-full px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={catWorking} onClick={runStac} className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer">
            {catWorking ? 'Aranıyor…' : 'Uydu Verilerini Ara'}
          </button>
          <button type="button" disabled={!catWorking} onClick={() => { catAbortRef.current?.abort(); setCatWorking(false); }} className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
            İptal
          </button>
          <button type="button" onClick={() => onStacOutline(null)} className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] cursor-pointer">
            Kapsamı Kaldır
          </button>
          <button
            type="button"
            disabled={!catRows.length}
            onClick={() => downloadBlob('GeoScan_uydu_katalog.json', 'application/json', JSON.stringify(catRows, null, 2))}
            className="px-3 py-2 text-xs border border-[#23332e] rounded-lg text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
          >
            STAC JSON İndir
          </button>
          <button
            type="button"
            disabled={ndmiWorking || !hasFinishedParcel}
            onClick={() => runNdmi(null)}
            className="ml-auto px-3 py-2 text-xs font-semibold rounded-lg border border-[#38bdf8] text-[#38bdf8] hover:bg-[#38bdf8]/10 disabled:opacity-40 cursor-pointer"
          >
            {ndmiWorking ? 'NDMI Çalışıyor…' : 'Otomatik NDMI (20 m)'}
          </button>
        </div>

        <div className="text-xs space-y-1">
          <div className="text-[#f59e0b]">{catStatus}</div>
          {catProviderLogs.map((l, i) => (
            <div key={i} className="text-[#8ea39a] font-mono">{l}</div>
          ))}
          <div className="text-[#38bdf8]">{ndmiStatus}</div>
        </div>

        {ndmiResult && (
          <div className="flex items-center gap-3 pt-1">
            <div className="flex h-2.5 flex-1 rounded overflow-hidden">
              {NDMI_COLORS.map((c) => (
                <span key={c} className="flex-1" style={{ backgroundColor: c }} />
              ))}
            </div>
            <button type="button" onClick={() => onNdmiResult(null)} className="text-xs text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer">
              NDMI Temizle
            </button>
          </div>
        )}

        {catRows.length > 0 && (
          <div className="max-h-[340px] overflow-y-auto gs-scroll space-y-2 pt-2 border-t border-[#23332e]">
            {catRows.map((row) => (
              <article key={`${row.key}-${row.item.id}`} className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#e8f0ec]">
                    {CAT_PROVIDERS[row.key].label} · {String(row.item.properties?.datetime || '').slice(0, 10) || '—'}
                    {typeof row.item.properties?.['eo:cloud_cover'] === 'number'
                      ? ` · Bulut %${fmtTr(row.item.properties['eo:cloud_cover'], 1)}`
                      : ''}
                  </div>
                  <div className="text-[11px] font-mono text-[#8ea39a] truncate max-w-[420px]">{row.item.id}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!row.item.geometry}
                    onClick={() => onStacOutline(row.item.geometry)}
                    className="px-2.5 py-1 text-xs border border-[#314740] rounded text-[#e8f0ec] hover:border-[#a3e670] disabled:opacity-40 cursor-pointer"
                  >
                    Kapsamı Çiz
                  </button>
                  {canAnalyzeNdmi(row, catFamily, hasFinishedParcel) && (
                    <button
                      type="button"
                      disabled={ndmiWorking}
                      onClick={() => runNdmi(row.item)}
                      className="px-2.5 py-1 text-xs border border-[#38bdf8] rounded text-[#38bdf8] hover:bg-[#38bdf8]/10 cursor-pointer"
                    >
                      NDMI
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
