import React, { useMemo, useRef, useState } from 'react';
import { Droplets, Compass, Download, AlertTriangle, Navigation, StopCircle, MapPin } from 'lucide-react';
import type { LatLon } from '../lib/types';
import { downloadBlob } from '../lib/geo';
import { cardinalFromBearing, formatDistanceTr, forwardBearingDeg } from '../lib/navigation';
import {
  buildWaterCsv,
  buildWaterGeoJson,
  fetchNearbyWaterSources,
  WATER_KIND_META,
  type WaterScanCache,
  type WaterSource,
  type WaterSourceKind,
} from '../lib/waterSources';

interface WaterSourcesPanelProps {
  origin: LatLon | null;
  waterCache: WaterScanCache | null;
  onWaterCache: (cache: WaterScanCache) => void;
  showOnMap: boolean;
  onToggleShowOnMap: (v: boolean) => void;
  onFocusWater: (w: WaterSource) => void;
  onGuideToWater: (w: WaterSource) => void;
  onEnsureSatView: () => void;
}

const ALL_KINDS: WaterSourceKind[] = ['drinking', 'spring', 'well', 'stream', 'lake'];
const RADIUS_OPTIONS = [
  [1000, '1 km'],
  [3000, '3 km'],
  [5000, '5 km'],
  [10000, '10 km'],
] as const;

export const WaterSourcesPanel: React.FC<WaterSourcesPanelProps> = ({
  origin,
  waterCache,
  onWaterCache,
  showOnMap,
  onToggleShowOnMap,
  onFocusWater,
  onGuideToWater,
  onEnsureSatView,
}) => {
  const [radiusM, setRadiusM] = useState<number>(3000);
  const [enabledKinds, setEnabledKinds] = useState<Record<WaterSourceKind, boolean>>({
    drinking: true,
    spring: true,
    well: true,
    stream: true,
    lake: true,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const handleScan = async () => {
    if (!origin) {
      setError('Önce haritadan bir nokta seçin veya canlı GPS konumunu açın.');
      return;
    }
    setError('');
    setLoading(true);
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetchNearbyWaterSources(origin, radiusM, ctrl.signal);
      onWaterCache(res);
      onEnsureSatView();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    const items = waterCache?.items ?? [];
    return items.filter((w) => enabledKinds[w.kind]);
  }, [waterCache, enabledKinds]);

  const nearest = filtered[0] ?? null;
  const countsByKind = useMemo(() => {
    const map: Record<WaterSourceKind, number> = { drinking: 0, spring: 0, well: 0, stream: 0, lake: 0 };
    for (const w of waterCache?.items ?? []) map[w.kind] += 1;
    return map;
  }, [waterCache]);

  const toggleKind = (k: WaterSourceKind) => {
    setEnabledKinds((prev) => ({ ...prev, [k]: !prev[k] }));
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Droplets className="w-4 h-4 text-[#38bdf8]" />
            <h2 className="text-sm font-semibold text-[#e8f0ec]">
              09 · Doğa, Kamp &amp; Su Kaynağı Bulucu (OpenStreetMap)
            </h2>
          </div>
          <p className="text-xs text-[#8ea39a] max-w-2xl">
            Dağcılık, kamp, jeoloji veya tarımsal saha gezisinde GPS/harita noktanızın çevresindeki gerçek çeşme, pınar,
            kuyu, dere, şelale ve gölleri listeler. Son tarama çevrimdışı kullanım için cihazda saklanır.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-[#8ea39a]">
            <input
              type="checkbox"
              checked={showOnMap}
              onChange={(e) => onToggleShowOnMap(e.target.checked)}
              className="accent-[#38bdf8]"
            />
            Haritada göster
          </label>
          <select
            value={radiusM}
            onChange={(e) => setRadiusM(Number(e.target.value))}
            className="px-2.5 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]"
            aria-label="Arama yarıçapı"
          >
            {RADIUS_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>
                {label} yarıçap
              </option>
            ))}
          </select>
          {loading ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#fb7185] text-[#1a0b0e] cursor-pointer"
            >
              <StopCircle className="w-3.5 h-3.5" /> Durdur
            </button>
          ) : (
            <button
              type="button"
              onClick={handleScan}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#38bdf8] text-[#071923] hover:bg-[#5ecbff] transition-colors cursor-pointer"
            >
              <Droplets className="w-3.5 h-3.5" /> En Yakın Su Kaynaklarını Ara
            </button>
          )}
        </div>
      </div>

      {/* Category Filter Chips */}
      <div className="flex flex-wrap items-center gap-2">
        {ALL_KINDS.map((k) => {
          const meta = WATER_KIND_META[k];
          const active = enabledKinds[k];
          return (
            <button
              key={k}
              type="button"
              onClick={() => toggleKind(k)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg border transition-colors cursor-pointer ${
                active
                  ? 'border-[#314740] bg-[#0e1614] text-[#e8f0ec]'
                  : 'border-[#1d2b26] bg-[#0b1210] text-[#8ea39a] opacity-55'
              }`}
            >
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: meta.color }} />
              {meta.shortLabel}
              <span className="font-mono text-[11px] text-[#8ea39a]">{countsByKind[k]}</span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-lg border border-[#fb7185]/40 bg-[#fb7185]/10 px-3.5 py-2.5 text-xs text-[#fecdd3]">
          {error}
        </div>
      )}

      {/* Nearest Water Hero Card */}
      {nearest && origin && (
        <div className="rounded-xl border border-[#38bdf8]/40 bg-[#0b1210] p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-[220px] flex-1">
            <div className="flex items-center gap-2 text-xs text-[#38bdf8] font-medium">
              <Compass className="w-4 h-4" />
              En Yakın Su Kaynağı · {WATER_KIND_META[nearest.kind].label}
            </div>
            <div className="text-base font-semibold text-[#e8f0ec]">{nearest.name}</div>
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-[#e8f0ec]">
              <span className="text-[#a3e670]">{formatDistanceTr(nearest.distanceM)}</span>
              <span>
                {Math.round(forwardBearingDeg(origin, [nearest.lat, nearest.lon]))}°{' '}
                {cardinalFromBearing(forwardBearingDeg(origin, [nearest.lat, nearest.lon]))}
              </span>
              <span className="text-[#8ea39a]">~{nearest.walkMinutes} dk yürüyüş</span>
              {nearest.seasonal && <span className="text-[#f59e0b]">Mevsimsel olabilir</span>}
            </div>
            <p className="text-[11px] text-[#f59e0b] flex items-start gap-1.5 pt-0.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{nearest.safetyNote}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onFocusWater(nearest)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#314740] bg-[#162420] text-[#e8f0ec] hover:border-[#38bdf8] cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5" /> Haritada Gör
            </button>
            <button
              type="button"
              onClick={() => onGuideToWater(nearest)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] cursor-pointer"
            >
              <Navigation className="w-3.5 h-3.5" /> Yönlendir
            </button>
          </div>
        </div>
      )}

      {/* Results List */}
      {waterCache ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8ea39a]">
            <span>
              {filtered.length} / {waterCache.items.length} kayıt gösteriliyor · Yarıçap{' '}
              {(waterCache.radiusM / 1000).toFixed(0)} km · Kayıt:{' '}
              {new Date(waterCache.fetchedAt).toLocaleString('tr-TR')} (çevrimdışı önbellekte)
            </span>
            {filtered.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadBlob('GeoScan_su_kaynaklari.geojson', 'application/geo+json', buildWaterGeoJson(filtered))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[#23332e] text-[#e8f0ec] hover:border-[#38bdf8] cursor-pointer"
                >
                  <Download className="w-3 h-3" /> GeoJSON
                </button>
                <button
                  type="button"
                  onClick={() => downloadBlob('GeoScan_su_kaynaklari.csv', 'text/csv;charset=utf-8', buildWaterCsv(filtered))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[#23332e] text-[#e8f0ec] hover:border-[#38bdf8] cursor-pointer"
                >
                  <Download className="w-3 h-3" /> CSV
                </button>
              </div>
            )}
          </div>

          {filtered.length === 0 ? (
            <p className="text-xs text-[#8ea39a] py-4 text-center border border-dashed border-[#23332e] rounded-lg">
              Bu yarıçap ve filtrede kayıtlı su kaynağı bulunamadı. Yarıçapı büyütüp yeniden arayabilirsiniz.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[#23332e]">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#0b1210] text-[#8ea39a] border-b border-[#23332e]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Kaynak</th>
                    <th className="px-3 py-2 font-medium">Tür</th>
                    <th className="px-3 py-2 font-medium">Mesafe</th>
                    <th className="px-3 py-2 font-medium">Yürüyüş</th>
                    <th className="px-3 py-2 font-medium text-right">İşlem</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1b2924]">
                  {filtered.slice(0, 30).map((w) => {
                    const meta = WATER_KIND_META[w.kind];
                    return (
                      <tr key={w.id} className="hover:bg-[#15221e]">
                        <td className="px-3 py-2">
                          <div className="font-medium text-[#e8f0ec]">{w.name}</div>
                          <div className="text-[11px] text-[#8ea39a]">
                            {w.drinkable === 'yes'
                              ? 'İçme suyu etiketi var'
                              : w.drinkable === 'no'
                                ? 'İçmeye uygun değil'
                                : 'Kullanmadan önce filtre/kaynat'}
                            {w.seasonal ? ' · Mevsimsel' : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-[#e8f0ec]">
                            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: meta.color }} />
                            {meta.shortLabel}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-[#a3e670] whitespace-nowrap">
                          {formatDistanceTr(w.distanceM)}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-[#8ea39a] whitespace-nowrap">
                          ~{w.walkMinutes} dk
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => onFocusWater(w)}
                            className="px-2 py-1 rounded border border-[#23332e] text-[#e8f0ec] hover:border-[#38bdf8] cursor-pointer"
                          >
                            Göster
                          </button>
                          <button
                            type="button"
                            onClick={() => onGuideToWater(w)}
                            className="px-2 py-1 rounded bg-[#a3e670]/15 border border-[#a3e670]/50 text-[#a3e670] hover:bg-[#a3e670]/25 cursor-pointer"
                          >
                            Yönlendir
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-[#23332e] p-5 text-center text-xs text-[#8ea39a]">
          Bulunduğunuz GPS noktasının veya harita işaretinin çevresindeki gerçek su kaynaklarını görmek için{' '}
          <strong className="text-[#e8f0ec]">En Yakın Su Kaynaklarını Ara</strong> düğmesine basın.
        </div>
      )}

      <p className="text-[11px] text-[#8ea39a]">
        Veri kaynağı: OpenStreetMap gönüllü harita kayıtları (Overpass API). Kırsal/yüksek dağlık bölgelerde haritada
        eksik pınarlar olabilir veya kayıtlı kaynaklar yaz aylarında kurumuş olabilir. Doğa yürüyüşünde her zaman yedek
        su ve arıtma ekipmanı taşıyın.
      </p>
    </section>
  );
};
