import React, { useRef, useState } from 'react';
import type {
  DemAnalysisResult,
  HydroResult,
  LatLon,
  MagneticFeature,
  MapMode,
  PointScreenResult,
  ProfileResult,
} from '../lib/types';
import {
  csvCell,
  DEG2RAD,
  downloadBlob,
  EARTH_R,
  fmtTr,
  haversineDist,
  insideParcel,
  offsetLatLon,
  parcelGrid,
  parcelSegments,
  parseDecimal,
  samePolygon,
  segmentInside,
} from '../lib/geo';
import { sampleDemElevation } from '../lib/dem';
import { computeHydro } from '../lib/hydroEngine';
import { computeGprDepth } from '../lib/parsers';

// ---------- 02. DEM Lab ----------

interface DemPanelProps {
  point: LatLon | null;
  vertices: LatLon[];
  boundary: LatLon[];
  mode: MapMode;
  onChangeMode: (m: MapMode) => void;
  demResult: DemAnalysisResult | null;
  onDemResult: (res: DemAnalysisResult | null) => void;
  profileResult: ProfileResult | null;
  onClearProfile: () => void;
  onEnsureSatView: () => void;
}

export const DemLabPanel: React.FC<DemPanelProps> = ({
  point,
  vertices,
  boundary,
  mode,
  onChangeMode,
  demResult,
  onDemResult,
  profileResult,
  onClearProfile,
  onEnsureSatView,
}) => {
  const [width, setWidth] = useState(720);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState('');
  const genRef = useRef(0);

  const runScan = async () => {
    if (!samePolygon(vertices, boundary)) {
      setStatus('Önce çizdiğin sınırı bitir ve kaydet.');
      return;
    }
    const ring = boundary.length >= 3 ? boundary : null;
    if (!point && !ring) {
      setStatus('Önce haritadan nokta seç veya tarla sınırını bitir.');
      return;
    }
    const g = ++genRef.current;
    setWorking(true);
    onChangeMode('point');
    onClearProfile();
    onDemResult(null);

    try {
      const { p, rows, cols, step, mask } = parcelGrid(ring, point || boundary[0], width);
      const count = mask.filter(Boolean).length;
      setStatus(`${count} alan içi DEM örneği okunuyor…`);
      const z = await Promise.all(p.map((q, i) => (mask[i] ? sampleDemElevation(q, false) : Promise.resolve(null))));
      if (g !== genRef.current) return;

      const values = z.filter((v): v is number => v !== null);
      const lo = Math.min(...values);
      const hi = Math.max(...values);
      const range = hi - lo;
      const slopes: number[] = [];
      const samples: DemAnalysisResult['samples'] = [];
      const arrows: DemAnalysisResult['arrows'] = [];
      const contours: DemAnalysisResult['contours'] = [];
      const features: GeoJSON.Feature[] = [];

      const pushSeg = (a: LatLon, b: LatLon, kind: string, props: Record<string, unknown>) => {
        const parts = parcelSegments(a, b, ring);
        for (const [u, v] of parts) {
          features.push({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: [[u[1], u[0]], [v[1], v[0]]] },
            properties: { source: 'Mapterhorn terrain / Copernicus DEM baseline', kind, ...props },
          });
        }
        return parts;
      };

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const q = p[i];
          const zi = z[i];
          if (!mask[i] || zi === null) continue;
          let slope: number | null = null;
          if (
            r > 0 &&
            c > 0 &&
            r < rows - 1 &&
            c < cols - 1 &&
            [i - 1, i + 1, i - cols, i + cols].every((j) => mask[j] && z[j] !== null && segmentInside(q, p[j], ring))
          ) {
            const dx = ((z[i + 1] as number) - (z[i - 1] as number)) / (2 * step);
            const dy = ((z[i + cols] as number) - (z[i - cols] as number)) / (2 * step);
            slope = Math.hypot(dx, dy) * 100;
            slopes.push(slope);
          }
          samples.push({ lat: q[0], lon: q[1], elevation_m: zi, slope_pct: slope, spacing_m: step });
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [q[1], q[0]] },
            properties: { source: 'Mapterhorn DEM', elevation_m: zi, slope_pct: slope, kind: 'dem_sample', spacing_m: step },
          });

          let best: { j: number; drop: number } | null = null;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if ((!dr && !dc) || r + dr < 0 || r + dr >= rows || c + dc < 0 || c + dc >= cols) continue;
              const j = (r + dr) * cols + (c + dc);
              const zj = z[j];
              if (!mask[j] || zj === null || !segmentInside(q, p[j], ring)) continue;
              const drop = (zi - zj) / (step * Math.hypot(dr, dc));
              if (drop > 0.01 && (!best || drop > best.drop)) best = { j, drop };
            }
          }
          if (best) {
            const end: LatLon = [q[0] + (p[best.j][0] - q[0]) * 0.65, q[1] + (p[best.j][1] - q[1]) * 0.65];
            const parts = pushSeg(q, end, 'local_downslope_direction', { slope_pct: best.drop * 100 });
            for (const part of parts) arrows.push({ coords: part, slope_pct: best.drop * 100 });
          }
        }
      }

      const interval = range > 150 ? 25 : range > 60 ? 10 : range > 20 ? 5 : 2;
      if (range >= 2) {
        for (let level = Math.ceil(lo / interval) * interval; level < hi; level += interval) {
          for (let r = 0; r < rows - 1; r++) {
            for (let c = 0; c < cols - 1; c++) {
              const ids = [r * cols + c, r * cols + c + 1, (r + 1) * cols + c + 1, (r + 1) * cols + c];
              if (!ids.every((id, k) => mask[id] && z[id] !== null && segmentInside(p[id], p[ids[(k + 1) % 4]], ring))) continue;
              const hits: LatLon[] = [];
              for (let k = 0; k < 4; k++) {
                const a = ids[k];
                const b = ids[(k + 1) % 4];
                const za = z[a] as number;
                const zb = z[b] as number;
                if ((za < level && zb >= level) || (zb < level && za >= level)) {
                  const t = (level - za) / (zb - za);
                  hits.push([p[a][0] + t * (p[b][0] - p[a][0]), p[a][1] + t * (p[b][1] - p[a][1])]);
                }
              }
              if (hits.length === 2) {
                const parts = pushSeg(hits[0], hits[1], 'approx_contour', { elevation_m: level });
                for (const part of parts) contours.push({ coords: part, elevation_m: level });
              }
            }
          }
        }
      }

      onEnsureSatView();
      onDemResult({
        samples,
        contours,
        arrows,
        features,
        lo,
        hi,
        range,
        meanSlope: slopes.length ? slopes.reduce((a, b) => a + b, 0) / slopes.length : null,
        step,
        count,
        isParcel: Boolean(ring),
        width,
        bounds: ring || p,
      });
      setStatus(`Analiz tamamlandı: ${count} ${ring ? 'parsel içi' : 'çevresel'} örnek.`);
    } catch (e) {
      if (g === genRef.current) {
        onDemResult(null);
        setStatus('Analiz başarısız: ' + (e instanceof Error ? e.message : String(e)));
      }
    } finally {
      if (g === genRef.current) setWorking(false);
    }
  };

  const exportGeoJson = () => {
    const feats: GeoJSON.Feature[] = [...(demResult?.features || [])];
    if (profileResult) {
      for (const pt of profileResult.points) {
        feats.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [pt.lon, pt.lat] },
          properties: { kind: 'profile_sample', elevation_m: pt.elevation_m, distance_m: pt.distance_m },
        });
      }
    }
    if (!feats.length) {
      setStatus('Önce sayısal arazi analizi veya kesit oluştur.');
      return;
    }
    downloadBlob('GeoScan_DEM.geojson', 'application/geo+json', JSON.stringify({ type: 'FeatureCollection', features: feats }, null, 2));
    setStatus('GeoJSON dosyası hazırlandı.');
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold text-[#e8f0ec]">02. Sayısal Arazi Laboratuvarı</h2>
        <p className="text-xs text-[#8ea39a] mt-1">
          Gerçek sayısal yüzey modeli (Mapterhorn DEM, ~30 m). Bitirilmiş parsel sınırı varsa içi, yoksa seçilen noktanın çevresi taranır.
        </p>
      </div>

      <label className="block text-xs text-[#8ea39a]">
        Sınır yoksa çevresel tarama genişliği
        <select
          value={width}
          onChange={(e) => setWidth(Number(e.target.value))}
          className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec] focus:outline-none focus:border-[#a3e670]"
        >
          <option value={360}>360 m · 40 m örnek aralığı</option>
          <option value={720}>720 m · 80 m örnek aralığı</option>
          <option value={1440}>1.440 m · 160 m örnek aralığı</option>
        </select>
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          disabled={working}
          onClick={runScan}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer"
        >
          {working ? 'Taranıyor…' : 'Yükseklik ve Eğimi Analiz Et'}
        </button>
        <button
          type="button"
          onClick={() => {
            onEnsureSatView();
            onClearProfile();
            onChangeMode('profile');
            setStatus('Haritada kesitin ilk noktasını seçin.');
          }}
          className={`px-4 py-2 text-xs font-medium rounded-lg border cursor-pointer ${
            mode === 'profile'
              ? 'border-[#f59e0b] bg-[#f59e0b]/15 text-[#f59e0b]'
              : 'border-[#314740] bg-[#0e1614] text-[#e8f0ec] hover:border-[#a3e670]'
          }`}
        >
          İki Nokta Seç · Serbest Kesit
        </button>
        <button
          type="button"
          onClick={() => {
            genRef.current++;
            setWorking(false);
            onDemResult(null);
            onClearProfile();
            onChangeMode('point');
            setStatus('Analiz temizlendi.');
          }}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#314740] cursor-pointer"
        >
          Katmanı Temizle
        </button>
        <button
          type="button"
          onClick={exportGeoJson}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#314740] cursor-pointer"
        >
          Analizi GeoJSON İndir
        </button>
      </div>

      {status && <p className="text-xs text-[#f59e0b]">{status}</p>}

      {demResult && (
        <div className="space-y-3 pt-2 border-t border-[#23332e]">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
              <div className="text-xs text-[#8ea39a]">En Düşük / Yüksek</div>
              <div className="text-lg font-mono font-semibold text-[#a3e670] mt-0.5">
                {fmtTr(demResult.lo)} / {fmtTr(demResult.hi)} m
              </div>
            </div>
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
              <div className="text-xs text-[#8ea39a]">Yükseklik Farkı</div>
              <div className="text-lg font-mono font-semibold text-[#e8f0ec] mt-0.5">{fmtTr(demResult.range)} m</div>
            </div>
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
              <div className="text-xs text-[#8ea39a]">Ort. İç Eğim</div>
              <div className="text-lg font-mono font-semibold text-[#e8f0ec] mt-0.5">
                {demResult.meanSlope !== null ? `${fmtTr(demResult.meanSlope)} %` : 'Yetersiz'}
              </div>
            </div>
          </div>
          <div>
            <div className="h-2.5 rounded" style={{ background: 'linear-gradient(90deg,#2476c5,#e8d76a,#cc633b)' }} />
            <p className="text-xs text-[#8ea39a] mt-1">
              Mavi: alçak · sarı: orta · turuncu: yüksek · beyaz çizgi: yaklaşık eş yükselti · kesikli mavi: yerel düşüş yönü ({demResult.count} örnek, {fmtTr(demResult.step)} m aralık).
            </p>
          </div>
        </div>
      )}

      {profileResult && (
        <div className="pt-3 border-t border-[#23332e] space-y-2">
          <div className="flex items-center justify-between text-xs text-[#8ea39a]">
            <strong className="text-[#e8f0ec] text-sm">Arazi Kesiti · {fmtTr(profileResult.distance_m, 0)} m</strong>
            <span className="font-mono">Net eğim %{fmtTr(profileResult.netSlopePct)}</span>
          </div>
          <ElevationProfileSvg profile={profileResult} />
          <p className="text-xs text-[#8ea39a] font-mono">
            Min {fmtTr(profileResult.lo)} m · Maks {fmtTr(profileResult.hi)} m · {profileResult.points.length} örnek
          </p>
        </div>
      )}
    </section>
  );
};

const ElevationProfileSvg: React.FC<{ profile: ProfileResult }> = ({ profile }) => {
  const w = 640;
  const h = 190;
  const padL = 48;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const span = Math.max(1, profile.hi - profile.lo);
  const pts = profile.points;

  const xOf = (i: number) => padL + (i / Math.max(1, pts.length - 1)) * innerW;
  const yOf = (z: number) => padT + innerH - ((z - profile.lo) / span) * innerH;
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(p.elevation_m).toFixed(1)}`).join(' ');
  const area = `${line} L${xOf(pts.length - 1).toFixed(1)},${padT + innerH} L${padL},${padT + innerH} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto rounded-lg bg-[#0b1210] border border-[#23332e]">
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const y = padT + innerH - t * innerH;
        return (
          <g key={t}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#23332e" strokeWidth={1} />
            <text x={padL - 6} y={y + 3.5} textAnchor="end" fill="#8ea39a" fontSize={10} fontFamily="IBM Plex Mono">
              {fmtTr(profile.lo + t * span, 0)}
            </text>
          </g>
        );
      })}
      <path d={area} fill="rgba(163, 230, 112, 0.14)" />
      <path d={line} fill="none" stroke="#a3e670" strokeWidth={2.2} />
      <text x={padL} y={h - 8} fill="#8ea39a" fontSize={10} fontFamily="IBM Plex Mono">0 m</text>
      <text x={w - padR} y={h - 8} textAnchor="end" fill="#8ea39a" fontSize={10} fontFamily="IBM Plex Mono">
        {fmtTr(profile.distance_m, 0)} m
      </text>
    </svg>
  );
};

// ---------- 02B. Hydro Screening Panel ----------

interface HydroPanelProps {
  point: LatLon | null;
  vertices: LatLon[];
  boundary: LatLon[];
  magneticFeatures: MagneticFeature[];
  hydroResult: HydroResult | null;
  onHydroResult: (res: HydroResult | null) => void;
  layerMode: 'drainage' | 'water' | 'void' | 'off';
  onLayerMode: (m: 'drainage' | 'water' | 'void' | 'off') => void;
  onFocusCandidate: (code: string) => void;
  onEnsureSatView: () => void;
}

export const HydroPanel: React.FC<HydroPanelProps> = ({
  point,
  vertices,
  boundary,
  magneticFeatures,
  hydroResult,
  onHydroResult,
  layerMode,
  onLayerMode,
  onFocusCandidate,
  onEnsureSatView,
}) => {
  const [width, setWidth] = useState(1200);
  const [grid, setGrid] = useState(33);
  const [soil, setSoil] = useState('loam');
  const [geology, setGeology] = useState('general');
  const [rain, setRain] = useState('50');
  const [gwDepth, setGwDepth] = useState('');
  const [useMag, setUseMag] = useState('1');
  const [working, setWorking] = useState(false);
  const [rainLoading, setRainLoading] = useState(false);
  const [status, setStatus] = useState('Henüz su/drenaj ön analizi çalıştırılmadı.');
  const genRef = useRef(0);

  const getScope = () => {
    const finished = boundary.length >= 3 && samePolygon(vertices, boundary);
    if (vertices.length >= 3 && !finished) {
      throw new Error('Önce çizdiğin parsel sınırını bitir.');
    }
    const ring = finished ? boundary : null;
    if (ring) {
      const lats = ring.map((p) => p[0]);
      const lons = ring.map((p) => p[1]);
      const cLat = (Math.min(...lats) + Math.max(...lats)) / 2;
      const cLon = (Math.min(...lons) + Math.max(...lons)) / 2;
      return {
        ring,
        cLat,
        cLon,
        innerW: Math.max(1, (Math.max(...lons) - Math.min(...lons)) * DEG2RAD * EARTH_R * Math.cos(cLat * DEG2RAD)),
        innerH: Math.max(1, (Math.max(...lats) - Math.min(...lats)) * DEG2RAD * EARTH_R),
      };
    }
    if (!point || Math.abs(point[0]) > 85 || Math.abs(point[1]) >= 180) {
      throw new Error('Parsel sınırı yok; haritada bir nokta seçin veya koordinat girin.');
    }
    return { ring: null, cLat: point[0], cLon: point[1], innerW: width, innerH: width };
  };

  const runAnalysis = async () => {
    if (working) return;
    const g = ++genRef.current;
    setWorking(true);
    try {
      const sc = getScope();
      const marginM = Math.max(120, Math.max(sc.innerW, sc.innerH) * 0.25);
      const outerX = sc.innerW + 2 * marginM;
      const outerY = sc.innerH + 2 * marginM;
      let step = Math.max(30, Math.max(outerX, outerY) / (grid - 1));
      let rows = Math.ceil(outerY / step) + 1;
      let cols = Math.ceil(outerX / step) + 1;
      while (rows * cols > 1800) {
        step *= 1.05;
        rows = Math.ceil(outerY / step) + 1;
        cols = Math.ceil(outerX / step) + 1;
      }
      const dx = outerX / (cols - 1);
      const dy = outerY / (rows - 1);
      const latTop = sc.cLat + outerY / 2 / EARTH_R / DEG2RAD;
      const latBottom = sc.cLat - outerY / 2 / EARTH_R / DEG2RAD;
      const lonLeft = sc.cLon - outerX / 2 / EARTH_R / DEG2RAD / Math.cos(sc.cLat * DEG2RAD);
      const lonRight = sc.cLon + outerX / 2 / EARTH_R / DEG2RAD / Math.cos(sc.cLat * DEG2RAD);

      const pts: LatLon[] = [];
      const core: boolean[] = [];
      for (let r = 0; r < rows; r++) {
        const lat = latTop + (r / (rows - 1)) * (latBottom - latTop);
        for (let c = 0; c < cols; c++) {
          const lon = lonLeft + (c / (cols - 1)) * (lonRight - lonLeft);
          pts.push([lat, lon]);
          core.push(
            sc.ring
              ? insideParcel([lat, lon], sc.ring)
              : Math.abs(lat - sc.cLat) <= sc.innerH / 2 / EARTH_R / DEG2RAD &&
                Math.abs(lon - sc.cLon) <= sc.innerW / 2 / EARTH_R / DEG2RAD / Math.cos(sc.cLat * DEG2RAD)
          );
        }
      }

      setStatus(`Mapterhorn DEM karoları indiriliyor (${rows}×${cols})…`);
      const z = await Promise.all(pts.map((p) => sampleDemElevation(p, true)));
      if (g !== genRef.current) return;

      const magPoints: [number, number, number][] = [];
      if (useMag === '1' && magneticFeatures.length) {
        const pad = 0.03;
        for (const f of magneticFeatures) {
          const [lon, lat] = f.geometry.coordinates;
          if (Math.abs(lat - sc.cLat) <= sc.innerH / 2 / 111320 + pad && Math.abs(lon - sc.cLon) <= sc.innerW / 2 / 111320 + pad) {
            magPoints.push([lon, lat, f.properties.delta_uT]);
          }
        }
      }

      const result = computeHydro({
        z,
        pts,
        rows,
        cols,
        dx,
        dy,
        core,
        soil,
        geology,
        rainMm: parseDecimal(rain),
        gwDepthM: gwDepth.trim() === '' ? null : parseDecimal(gwDepth),
        magPoints,
        ring: Boolean(sc.ring),
      });

      onHydroResult(result);
      onEnsureSatView();
      setStatus('Ön inceleme tamamlandı. Sonuçlar olasılıksaldır.');
    } catch (e) {
      if (g === genRef.current) {
        setStatus('Analiz başarısız: ' + (e instanceof Error ? e.message : String(e)));
      }
    } finally {
      if (g === genRef.current) setWorking(false);
    }
  };

  const fetchRain = async () => {
    setRainLoading(true);
    try {
      const sc = getScope();
      setStatus('Open-Meteo yağış verisi sorgulanıyor…');
      const q = new URLSearchParams({
        latitude: sc.cLat.toFixed(5),
        longitude: sc.cLon.toFixed(5),
        hourly: 'precipitation',
        past_days: '3',
        forecast_days: '1',
        timezone: 'auto',
      });
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const arr: number[] = d?.hourly?.precipitation || [];
      if (arr.length < 24) throw new Error('Yağış serisi eksik geldi.');
      let best = 0;
      for (let i = 23; i < arr.length; i++) {
        let sum = 0;
        for (let k = i - 23; k <= i; k++) sum += Number(arr[k]) || 0;
        if (sum > best) best = sum;
      }
      setRain(String(Math.round(best * 10) / 10));
      setStatus(`Son günlerin en yüksek 24s yağışı: ${fmtTr(best, 1)} mm.`);
    } catch (e) {
      setStatus('Yağış verisi alınamadı: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRainLoading(false);
    }
  };

  const exportGeo = () => {
    if (!hydroResult) return;
    const features: GeoJSON.Feature[] = [];
    (['water', 'drainage', 'void'] as const).forEach((group) => {
      for (const c of hydroResult.candidates[group]) {
        const props: Record<string, unknown> = { ...c, kind: group, scientific_note: hydroResult.disclaimer };
        delete props.natural_flow_path;
        features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] }, properties: props });
      }
    });
    for (const c of hydroResult.candidates.drainage) {
      if (c.natural_flow_path && c.natural_flow_path.length >= 2) {
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: c.natural_flow_path.map((p) => [p[1], p[0]]) },
          properties: { kind: 'dem_natural_flow_path', candidate_code: c.code, length_m: c.flow_path_length_m },
        });
      }
    }
    downloadBlob('GeoScan_Su_Drenaj_Adaylari.geojson', 'application/geo+json', JSON.stringify({ type: 'FeatureCollection', features }, null, 2));
  };

  const exportCsv = () => {
    if (!hydroResult) return;
    const rows: unknown[][] = [
      ['kod', 'kategori', 'etiket', 'lat', 'lon', 'skor', 'drenaj_riski', 'su_skoru', 'cukurluk_skoru', 'yukseklik_m', 'egim_pct', 'oneri'],
    ];
    (['water', 'drainage', 'void'] as const).forEach((group) => {
      for (const c of hydroResult.candidates[group]) {
        rows.push([
          c.code,
          c.category,
          c.label,
          c.lat,
          c.lon,
          c.score,
          c.drainage_risk,
          c.water_score,
          c.void_score,
          c.elevation_m,
          c.slope_pct,
          c.action,
        ]);
      }
    });
    downloadBlob('GeoScan_Su_Drenaj_Adaylari.csv', 'text/csv;charset=utf-8', '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\n'));
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold text-[#e8f0ec]">02B. Su Kaynağı, Boşluk ve Drenaj Ön İnceleme</h2>
        <p className="text-xs text-[#f59e0b] mt-1 border border-[#f59e0b]/25 bg-[#f59e0b]/5 rounded-lg px-3 py-2">
          Bilimsel sınır: Uydu DEM veya manyetometre yeraltındaki su cebini ya da boşluğu doğrudan ölçmez. Çıktılar olasılıksal ön taramadır; su için VES/ERT, boşluk için GPR/ERT doğrulaması gerekir.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label className="block text-xs text-[#8ea39a]">
          Parsel yoksa genişlik
          <select value={width} onChange={(e) => setWidth(Number(e.target.value))} className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
            <option value={600}>600 m</option>
            <option value={1200}>1.200 m</option>
            <option value={2400}>2.400 m</option>
            <option value={4000}>4.000 m</option>
          </select>
        </label>
        <label className="block text-xs text-[#8ea39a]">
          Izgara yoğunluğu
          <select value={grid} onChange={(e) => setGrid(Number(e.target.value))} className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
            <option value={25}>25 · hızlı</option>
            <option value={33}>33 · dengeli</option>
            <option value={41}>41 · detaylı</option>
          </select>
        </label>
        <label className="block text-xs text-[#8ea39a]">
          Toprak dokusu
          <select value={soil} onChange={(e) => setSoil(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
            <option value="loam">Tınlı / balçıklı</option>
            <option value="clay">Killi / ağır toprak</option>
            <option value="sand">Kumlu / gevşek</option>
          </select>
        </label>
        <label className="block text-xs text-[#8ea39a]">
          Jeoloji bağlamı
          <select value={geology} onChange={(e) => setGeology(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
            <option value="general">Bilinmiyor / genel</option>
            <option value="alluvial">Alüvyal ova / dolgu</option>
            <option value="karst">Karstik / kireçtaşı</option>
            <option value="volcanic">Volkanik / kırıklı</option>
          </select>
        </label>
        <label className="block text-xs text-[#8ea39a]">
          Yağış (24s, mm)
          <input type="text" inputMode="decimal" value={rain} onChange={(e) => setRain(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
        </label>
        <label className="block text-xs text-[#8ea39a]">
          Bilinen su tablası (m, ops.)
          <input type="text" inputMode="decimal" value={gwDepth} onChange={(e) => setGwDepth(e.target.value)} placeholder="0–500 m" className="mt-1 w-full px-3 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button type="button" onClick={fetchRain} disabled={rainLoading} className="px-3 py-2 text-xs font-medium rounded-lg border border-[#314740] bg-[#0e1614] text-[#e8f0ec] hover:border-[#a3e670] disabled:opacity-45 cursor-pointer">
          {rainLoading ? 'Sorgulanıyor…' : 'Son Günlerin 24s Yağışını Getir'}
        </button>
        <select value={useMag} onChange={(e) => setUseMag(e.target.value)} className="px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
          <option value="1">Manyetik GeoJSON dahil (zayıf kanıt)</option>
          <option value="0">Manyetik veriyi kullanma</option>
        </select>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={working} onClick={runAnalysis} className="flex-1 min-w-[180px] px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer">
          {working ? 'Hesaplanıyor…' : 'Ön Analizi Çalıştır'}
        </button>
        <button
          type="button"
          disabled={!working}
          onClick={() => {
            genRef.current++;
            setWorking(false);
            setStatus('Analiz iptal edildi.');
          }}
          className="px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
        >
          İptal
        </button>
        <button
          type="button"
          onClick={() => {
            genRef.current++;
            setWorking(false);
            onHydroResult(null);
            setStatus('Katmanlar temizlendi.');
          }}
          className="px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] cursor-pointer"
        >
          Temizle
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <select value={layerMode} onChange={(e) => onLayerMode(e.target.value as any)} className="px-3 py-2 text-xs bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]">
          <option value="drainage">Drenaj / su birikme riski</option>
          <option value="water">Yeraltısuyu skoru</option>
          <option value="void">Çukurluk ön uyarısı</option>
          <option value="off">Kareleri gizle</option>
        </select>
        <button type="button" disabled={!hydroResult} onClick={exportGeo} className="px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
          GeoJSON İndir
        </button>
        <button type="button" disabled={!hydroResult} onClick={exportCsv} className="px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] disabled:opacity-40 cursor-pointer">
          CSV İndir
        </button>
      </div>

      <p className="text-xs text-[#f59e0b]">{status}</p>

      {hydroResult && (
        <div className="space-y-4 pt-3 border-t border-[#23332e]">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-2.5">
              <div className="text-[11px] text-[#8ea39a]">Ort. Drenaj Riski</div>
              <div className="text-lg font-mono font-semibold text-[#e8f0ec]">%{fmtTr(hydroResult.stats.mean_drainage_risk, 0)}</div>
            </div>
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-2.5">
              <div className="text-[11px] text-[#8ea39a]">Kapalı Havza</div>
              <div className="text-lg font-mono font-semibold text-[#e8f0ec]">{hydroResult.stats.closed_basin_count}</div>
            </div>
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-2.5">
              <div className="text-[11px] text-[#8ea39a]">Maks. Su Skoru</div>
              <div className="text-lg font-mono font-semibold text-[#38bdf8]">{fmtTr(hydroResult.stats.max_water_score)}</div>
            </div>
            <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-2.5">
              <div className="text-[11px] text-[#8ea39a]">Maks. Çukurluk</div>
              <div className="text-lg font-mono font-semibold text-[#f59e0b]">{fmtTr(hydroResult.stats.max_depression_depth_m, 2)} m</div>
            </div>
          </div>

          {(['water', 'drainage', 'void'] as const).map((group) => {
            const title =
              group === 'water'
                ? 'Yeraltısuyu Araştırma Adayları (S)'
                : group === 'drainage'
                  ? 'Drenaj / Su Birikme Odakları (D)'
                  : 'Yüzey Çukurluğu Ön Uyarıları (B)';
            const list = hydroResult.candidates[group];
            return (
              <div key={group} className="space-y-2">
                <h3 className="text-xs font-semibold text-[#8ea39a] uppercase tracking-wider">{title}</h3>
                {list.map((c) => (
                  <div key={c.code} className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3 flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-sm text-[#e8f0ec]">
                        <span className="font-mono text-[#a3e670] mr-1.5">{c.code}</span>
                        {c.label}
                      </strong>
                      <span className="text-xs font-mono text-[#e8f0ec]">{fmtTr(c.score)} / 100</span>
                    </div>
                    <div className="text-xs text-[#8ea39a] font-mono">
                      {c.lat.toFixed(5)}, {c.lon.toFixed(5)} · Kot {fmtTr(c.elevation_m)} m · Eğim %{fmtTr(c.slope_pct)}
                    </div>
                    <div className="text-xs text-[#cbd8d2]">Baskın: {c.top_factors.join(' · ')}</div>
                    <button
                      type="button"
                      onClick={() => onFocusCandidate(c.code)}
                      className="self-start mt-1 text-xs text-[#a3e670] hover:underline cursor-pointer"
                    >
                      Haritada göster →
                    </button>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

// ---------- 02D. Point Screening & GPR ----------

interface ScreenPanelProps {
  point: LatLon | null;
  screenResult: PointScreenResult | null;
  onScreenResult: (res: PointScreenResult | null) => void;
  onGprDepth: (label: string | null) => void;
}

export const PointScreenPanel: React.FC<ScreenPanelProps> = ({ point, screenResult, onScreenResult, onGprDepth }) => {
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState('Henüz analiz yapılmadı.');
  const [gprTime, setGprTime] = useState('');
  const [gprSpeed, setGprSpeed] = useState('');
  const [gprStatus, setGprStatus] = useState('GPR ölçümü girilmedi.');
  const genRef = useRef(0);

  const runScreen = async () => {
    if (!point || Math.abs(point[0]) > 85 || Math.abs(point[1]) >= 180) {
      setStatus('DEM kapsamındaki bir nokta seçin.');
      return;
    }
    const g = ++genRef.current;
    setWorking(true);
    onScreenResult(null);
    setStatus('Seçilen noktanın çevresindeki 33×33 yükseklikler okunuyor…');
    try {
      const half = 16;
      const size = 33;
      const spacing = 30;
      const pts: LatLon[] = [];
      const core: boolean[] = [];
      for (let r = -half; r <= half; r++) {
        for (let c = -half; c <= half; c++) {
          pts.push(offsetLatLon(point, c * spacing, -r * spacing));
          core.push(Math.abs(r) <= 10 && Math.abs(c) <= 10);
        }
      }
      const z = await Promise.all(pts.map((p) => sampleDemElevation(p, true)));
      if (g !== genRef.current) return;
      const { cells } = computeHydro({ z, pts, core, rows: size, cols: size, dx: spacing, dy: spacing });
      const center = cells.find((c) => c.index === half * size + half);
      const depth = center?.depression_depth_m;
      if (depth === undefined || !Number.isFinite(depth)) throw new Error('Kot farkı hesaplanamadı.');

      const color = depth <= 0.05 ? '#a9c4da' : depth < 1.5 ? '#ffc45b' : '#ff8173';
      const label =
        depth <= 0.05
          ? 'Modelde belirgin yüzey çukurluğu yok'
          : depth < 1.5
            ? 'Modelde sığ yüzey çukurluğu'
            : 'Modelde belirgin yüzey çukurluğu';
      const depthText =
        depth <= 0.05 ? 'Eşik altında' : depth < 0.1 ? '< 0,1 m' : depth >= 1.45 && depth < 1.5 ? '1,4–1,5 m' : `≈ ${fmtTr(depth)} m`;

      onScreenResult({
        point,
        depth_m: depth,
        elevation_m: center!.elevation_m,
        slope_pct: center!.slope_pct,
        color,
        label,
        depthText,
        gridSize: size,
      });
      setStatus('Nokta incelendi (33×33 normalize bilinear DEM örneği).');
    } catch (e) {
      if (g === genRef.current) setStatus('Sonuç üretilemedi: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      if (g === genRef.current) setWorking(false);
    }
  };

  const handleGpr = (e: React.FormEvent) => {
    e.preventDefault();
    if (!point) {
      setGprStatus('Önce ölçümü aldığınız noktayı seçin.');
      return;
    }
    try {
      const { formatted } = computeGprDepth(parseDecimal(gprTime), parseDecimal(gprSpeed));
      setGprStatus(`Tahmini yansıma derinliği ${formatted} · Boşluk doğrulanmadı.`);
      onGprDepth(formatted);
    } catch (err) {
      setGprStatus(err instanceof Error ? err.message : 'Geçersiz GPR girdisi.');
      onGprDepth(null);
    }
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold text-[#e8f0ec]">02D. Seçili Noktada Yüzey Çukurluğu ve GPR</h2>
        <p className="text-xs text-[#8ea39a] mt-1">
          Noktanın çevresindeki yaklaşık 960×960 m alanı parsel sınırından bağımsız inceler. Bilinear ağırlık normalizasyonu düzeltilmiştir.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={working} onClick={runScreen} className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-45 cursor-pointer">
          {working ? 'İnceleniyor…' : 'Noktayı İncele'}
        </button>
        <button
          type="button"
          disabled={!screenResult}
          onClick={() => {
            genRef.current++;
            setWorking(false);
            onScreenResult(null);
            setStatus('Temizlendi.');
          }}
          className="px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] disabled:opacity-40 cursor-pointer"
        >
          Temizle
        </button>
      </div>
      <p className="text-xs text-[#f59e0b]">{status}</p>

      {screenResult && (
        <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3.5 space-y-1">
          <div className="text-sm font-semibold" style={{ color: screenResult.color }}>
            {screenResult.label}
          </div>
          <div className="text-2xl font-mono font-semibold text-[#e8f0ec]">{screenResult.depthText}</div>
          <div className="text-xs text-[#8ea39a] font-mono">
            Yüzey kotu ≈ {fmtTr(screenResult.elevation_m)} m · Eğim %{fmtTr(screenResult.slope_pct)}
          </div>
        </div>
      )}

      <div className="pt-3 border-t border-[#23332e] space-y-2">
        <h3 className="text-sm font-semibold text-[#e8f0ec]">Yer Radarı (GPR) Yansıma Derinliği</h3>
        <form onSubmit={handleGpr} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="block text-xs text-[#8ea39a]">
            Gidiş dönüş süresi (ns)
            <input type="text" inputMode="decimal" value={gprTime} onChange={(e) => setGprTime(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
          </label>
          <label className="block text-xs text-[#8ea39a]">
            Kalibre edilmiş hız (m/ns)
            <input type="text" inputMode="decimal" value={gprSpeed} onChange={(e) => setGprSpeed(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm font-mono bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec]" />
          </label>
          <button type="submit" className="px-4 py-2 text-xs font-semibold rounded-lg border border-[#314740] bg-[#162420] text-[#e8f0ec] hover:border-[#a3e670] cursor-pointer">
            Derinliği Hesapla
          </button>
          <button
            type="button"
            onClick={() => {
              setGprTime('');
              setGprSpeed('');
              setGprStatus('GPR ölçümü girilmedi.');
              onGprDepth(null);
            }}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#8ea39a] cursor-pointer"
          >
            Sil
          </button>
        </form>
        <p className="text-xs text-[#f59e0b]">{gprStatus}</p>
      </div>
    </section>
  );
};
