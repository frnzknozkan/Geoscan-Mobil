import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {
  BaseView,
  DemAnalysisResult,
  EnvSoilResult,
  FieldRecord,
  HydroResult,
  LatLon,
  LidarPoint,
  MagneticFeature,
  MapMode,
  NdmiResult,
  PointScreenResult,
  ReferenceSignature,
  SimilarityMatch,
  UyduRecord,
} from '../lib/types';
import {
  DEFAULT_CENTER,
  demColor,
  fmtTr,
  HD_CREDIT,
  HD_URL,
  polygonArea,
  samePolygon,
  SAT_CREDIT,
  SAT_URL,
} from '../lib/geo';
import { ndmiColor, uyduFootprint } from '../lib/satellite';
import { cellBoundsLatLon } from '../lib/anomalyStack';
import { anomalyScoreColor } from './AnomalyStackPanel';
import { formatDistanceTr, SOURCE_META, type TargetVector } from '../lib/navigation';
import { WATER_KIND_META, type WaterSource } from '../lib/waterSources';
import type { AnomalyStackResult } from '../lib/types';
import { Crosshair, Layers, LocateFixed, Navigation, RotateCw, Trash2, Undo2, Check, Compass } from 'lucide-react';

export interface MapStageProps {
  activeView: BaseView;
  onChangeView: (v: BaseView) => void;
  mode: MapMode;
  onChangeMode: (m: MapMode) => void;
  point: LatLon | null;
  onPickPoint: (p: LatLon, zoom?: boolean) => void;
  vertices: LatLon[];
  boundary: LatLon[];
  onAddVertex: (p: LatLon) => void;
  onUndoVertex: () => void;
  onFinishBoundary: () => void;
  onClearBoundary: () => void;
  onPickProfilePoint: (p: LatLon) => void;
  profileLine: LatLon[];
  records: FieldRecord[];
  onOpenRecord: (rec: FieldRecord) => void;
  demResult: DemAnalysisResult | null;
  hydroResult: HydroResult | null;
  hydroLayerMode: 'drainage' | 'water' | 'void' | 'off';
  hydroFocusCode: { code: string; ts: number } | null;
  ndmiResult: NdmiResult | null;
  moistOverlay: { visible: boolean; color: string; opacity: number; valueLabel: string; depth: string } | null;
  moistOpacity: number;
  soilGrids: { prop: string; depth: string; opacity: number; on: boolean } | null;
  onSoilGridsStatus: (msg: string) => void;
  wmsConfig: { id: string; layer: string; from: string; to: string; opacity: number; on: boolean } | null;
  onWmsStatus: (msg: string) => void;
  lidarPoints: LidarPoint[];
  lidarFitTrigger: number;
  magneticFeatures: MagneticFeature[];
  magneticVisible: boolean;
  magneticFitTrigger: number;
  stacOutline: GeoJSON.GeoJsonObject | null;
  uyduRecord: UyduRecord | null;
  uyduShowOutline: boolean;
  screenResult: PointScreenResult | null;
  envMarkerData: EnvSoilResult | null;
  envFocusTrigger: number;
  focusTrigger: { point: LatLon; zoom: number; ts: number } | null;
  googleKey: string;
  onGoogleStatus: (msg: string) => void;
  onStatus: (msg: string) => void;
  onGps: () => void;
  onMapReady: (map: L.Map) => void;
  onQuickMoistToggle?: () => void;
  referenceSignatures: ReferenceSignature[];
  similarityMatches: SimilarityMatch[];
  anomalyOverlay?: {
    result: AnomalyStackResult;
    scores: (number | null)[];
    label: string;
    show: boolean;
  } | null;
  guidanceOverlay?: {
    origin: LatLon | null;
    gpsPos: LatLon | null;
    gpsAccuracyM: number | null;
    activeVector: TargetVector | null;
    show: boolean;
  } | null;
  guidanceOpen?: boolean;
  onToggleGuidance?: () => void;
  waterSources?: WaterSource[];
  showWaterSources?: boolean;
  refDraft?: { widthM: number; lengthM: number; depthMinM: number; depthMaxM: number } | null;
  showRefDraft?: boolean;
  viewRefreshKey?: string;
}

function hydroColorRamp(mode: string, v: number): string {
  const stops =
    mode === 'water'
      ? [
          [216, 243, 255],
          [116, 192, 252],
          [28, 126, 214],
          [11, 79, 138],
        ]
      : mode === 'void'
        ? [
            [255, 232, 204],
            [255, 169, 77],
            [232, 89, 12],
            [156, 54, 181],
          ]
        : [
            [255, 243, 191],
            [255, 212, 59],
            [253, 126, 20],
            [201, 42, 42],
          ];
  const t = Math.max(0, Math.min(1, v / 100)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(t));
  const f = t - i;
  const c = stops[i].map((s, k) => Math.round(s + (stops[i + 1][k] - s) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function buildGeoFeatures(point: LatLon | null, vertices: LatLon[]): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  if (point) {
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [point[1], point[0]] }, properties: {} });
  }
  if (vertices.length >= 3) {
    const ring = vertices.map((p) => [p[1], p[0]]);
    ring.push(ring[0]);
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} });
  } else if (vertices.length === 2) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: vertices.map((p) => [p[1], p[0]]) },
      properties: {},
    });
  }
  return { type: 'FeatureCollection', features };
}

type LeafletBaseKind = 'road' | 'sat' | 'sentinel';

const BASE_LABELS: Record<LeafletBaseKind, string> = {
  road: 'Harita (OSM)',
  sat: 'HD Uydu (Esri)',
  sentinel: 'Sentinel-2',
};

function createBaseTileLayer(kind: LeafletBaseKind, onTileError: (label: string) => void): L.TileLayer {
  const opts: L.TileLayerOptions =
    kind === 'road'
      ? {
          maxNativeZoom: 19,
          maxZoom: 21,
          keepBuffer: 2,
          zIndex: 1,
          opacity: 1,
          updateWhenIdle: false,
          attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }
      : kind === 'sat'
        ? {
            // Esri World Imagery returns 2521 B empty placeholder tiles at z>=19 in rural Turkey;
            // capping native zoom at 18 upscales sharp imagery cleanly up to zoom 21.
            maxNativeZoom: 18,
            maxZoom: 21,
            keepBuffer: 2,
            zIndex: 1,
            opacity: 1,
            updateWhenIdle: false,
            attribution: HD_CREDIT,
          }
        : {
            maxNativeZoom: 14,
            maxZoom: 21,
            keepBuffer: 2,
            zIndex: 1,
            opacity: 1,
            updateWhenIdle: false,
            attribution: SAT_CREDIT,
          };

  const url =
    kind === 'road' ? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' : kind === 'sat' ? HD_URL : SAT_URL;
  const layer = L.tileLayer(url, opts);
  layer.on('tileerror', () => onTileError(BASE_LABELS[kind]));
  return layer;
}

export const MapStage: React.FC<MapStageProps> = (props) => {
  const {
    activeView,
    onChangeView,
    mode,
    onChangeMode,
    point,
    onPickPoint,
    vertices,
    boundary,
    onAddVertex,
    onUndoVertex,
    onFinishBoundary,
    onClearBoundary,
    onPickProfilePoint,
    profileLine,
    records,
    onOpenRecord,
    demResult,
    hydroResult,
    hydroLayerMode,
    hydroFocusCode,
    ndmiResult,
    moistOverlay,
    moistOpacity,
    soilGrids,
    onSoilGridsStatus,
    wmsConfig,
    onWmsStatus,
    lidarPoints,
    lidarFitTrigger,
    magneticFeatures,
    magneticVisible,
    magneticFitTrigger,
    stacOutline,
    uyduRecord,
    uyduShowOutline,
    screenResult,
    envMarkerData,
    envFocusTrigger,
    focusTrigger,
    googleKey,
    onGoogleStatus,
    onStatus,
    onGps,
    onMapReady,
    referenceSignatures,
    similarityMatches,
    anomalyOverlay,
    guidanceOverlay,
    guidanceOpen,
    onToggleGuidance,
    waterSources,
    showWaterSources,
    refDraft = null,
    showRefDraft = false,
    viewRefreshKey,
  } = props;

  const mapDivRef = useRef<HTMLDivElement>(null);
  const view3dRef = useRef<HTMLDivElement>(null);
  const googleDivRef = useRef<HTMLDivElement>(null);

  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const baseLayerKeyRef = useRef<LeafletBaseKind | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const polyRef = useRef<L.Polyline | L.Polygon | null>(null);
  const profileRef = useRef<L.Polyline | null>(null);
  const recordsLayerRef = useRef<L.LayerGroup | null>(null);
  const demLayerRef = useRef<L.LayerGroup | null>(null);
  const hydroScoreRef = useRef<L.LayerGroup | null>(null);
  const hydroPathRef = useRef<L.LayerGroup | null>(null);
  const hydroMarkRef = useRef<L.LayerGroup | null>(null);
  const hydroMarkerMapRef = useRef<Record<string, L.CircleMarker>>({});
  const hydroCanvasRef = useRef<L.Canvas | null>(null);
  const ndmiLayerRef = useRef<L.LayerGroup | null>(null);
  const moistPolyRef = useRef<L.Polygon | null>(null);
  const sgLayerRef = useRef<L.TileLayer.WMS | null>(null);
  const wmsLayerRef = useRef<L.TileLayer.WMS | null>(null);
  const lidarLayerRef = useRef<L.LayerGroup | null>(null);
  const magLayerRef = useRef<L.GeoJSON | null>(null);
  const stacLayerRef = useRef<L.GeoJSON | null>(null);
  const uyduLayerRef = useRef<L.LayerGroup | null>(null);
  const refLayerRef = useRef<L.LayerGroup | null>(null);
  const simLayerRef = useRef<L.LayerGroup | null>(null);
  const anomalyLayerRef = useRef<L.LayerGroup | null>(null);
  const guidanceLayerRef = useRef<L.LayerGroup | null>(null);
  const waterLayerRef = useRef<L.LayerGroup | null>(null);
  const envMarkerRef = useRef<L.CircleMarker | null>(null);

  const glRef = useRef<maplibregl.Map | null>(null);
  const glReadyRef = useRef(false);
  const googleScriptRef = useRef<{ key: string; promise: Promise<void> } | null>(null);

  // Refs for latest callbacks inside Leaflet click handler
  const modeRef = useRef(mode);
  const callbacksRef = useRef({ onPickPoint, onAddVertex, onPickProfilePoint });
  modeRef.current = mode;
  callbacksRef.current = { onPickPoint, onAddVertex, onPickProfilePoint };

  const [latInput, setLatInput] = useState(point ? point[0].toFixed(7) : '');
  const [lonInput, setLonInput] = useState(point ? point[1].toFixed(7) : '');

  useEffect(() => {
    if (point) {
      setLatInput(point[0].toFixed(7));
      setLonInput(point[1].toFixed(7));
    }
  }, [point]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;
    const map = L.map(mapDivRef.current, {
      maxZoom: 21,
      fadeAnimation: false,
      zoomAnimation: false,
    }).setView(DEFAULT_CENTER, 17);

    const sat = createBaseTileLayer('sat', (label) =>
      onStatus(`${label} görüntüsü yüklenemedi. İnterneti kontrol et veya başka katman seç.`)
    );
    sat.addTo(map);
    baseLayerRef.current = sat;
    baseLayerKeyRef.current = 'sat';
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

    map.createPane('soilGridsPane').style.zIndex = '350';
    map.getPane('soilGridsPane')!.style.pointerEvents = 'none';
    const mp = map.createPane('parcelMoisture');
    mp.style.zIndex = '460';

    recordsLayerRef.current = L.layerGroup().addTo(map);
    demLayerRef.current = L.layerGroup().addTo(map);
    hydroScoreRef.current = L.layerGroup().addTo(map);
    hydroPathRef.current = L.layerGroup().addTo(map);
    hydroMarkRef.current = L.layerGroup().addTo(map);
    ndmiLayerRef.current = L.layerGroup().addTo(map);
    lidarLayerRef.current = L.layerGroup().addTo(map);
    uyduLayerRef.current = L.layerGroup().addTo(map);
    refLayerRef.current = L.layerGroup().addTo(map);
    simLayerRef.current = L.layerGroup().addTo(map);
    anomalyLayerRef.current = L.layerGroup().addTo(map);
    guidanceLayerRef.current = L.layerGroup().addTo(map);
    waterLayerRef.current = L.layerGroup().addTo(map);
    hydroCanvasRef.current = L.canvas({ padding: 0.5 });

    map.on('click', (e: L.LeafletMouseEvent) => {
      const p: LatLon = [e.latlng.lat, e.latlng.lng];
      if (modeRef.current === 'profile') callbacksRef.current.onPickProfilePoint(p);
      else if (modeRef.current === 'draw') callbacksRef.current.onAddVertex(p);
      else callbacksRef.current.onPickPoint(p, false);
    });

    mapRef.current = map;
    onMapReady(map);

    if (boundary.length >= 3) {
      map.fitBounds(L.latLngBounds(boundary), { padding: [20, 20], maxZoom: 18 });
    }

    return () => {
      baseLayerRef.current = null;
      baseLayerKeyRef.current = null;
      map.remove();
      mapRef.current = null;
      glRef.current?.remove();
      glRef.current = null;
      glReadyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync base layer switching & 3D Terrain
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Tear down WebGL terrain context whenever leaving 3B Arazi so mobile Chrome never fights Leaflet compositing
    if (activeView !== 'terrain' && glRef.current) {
      glRef.current.remove();
      glRef.current = null;
      glReadyRef.current = false;
    }

    if (activeView === 'sat' || activeView === 'road' || activeView === 'sentinel') {
      const needsSwap =
        baseLayerKeyRef.current !== activeView || !baseLayerRef.current || !map.hasLayer(baseLayerRef.current);

      if (needsSwap) {
        if (baseLayerRef.current && map.hasLayer(baseLayerRef.current)) {
          map.removeLayer(baseLayerRef.current);
        }
        const fresh = createBaseTileLayer(activeView, (label) =>
          onStatus(`${label} görüntüsü yüklenemedi. İnterneti kontrol et veya başka katman seç.`)
        );
        fresh.addTo(map);
        baseLayerRef.current = fresh;
        baseLayerKeyRef.current = activeView;
      } else if (baseLayerRef.current) {
        baseLayerRef.current.setZIndex(1);
        baseLayerRef.current.setOpacity(1);
      }

      if (wmsLayerRef.current && map.hasLayer(wmsLayerRef.current)) {
        wmsLayerRef.current.bringToFront();
        if (polyRef.current) polyRef.current.bringToFront();
      }

      const rafId = requestAnimationFrame(() => {
        map.invalidateSize({ animate: false, pan: false });
      });
      return () => cancelAnimationFrame(rafId);
    } else if (activeView === 'terrain') {
      const center = point || [map.getCenter().lat, map.getCenter().lng];
      if (!view3dRef.current) return;
      if (glRef.current) {
        const gl = glRef.current;
        const rafId = requestAnimationFrame(() => {
          gl.resize();
          gl.jumpTo({ center: [center[1], center[0]], zoom: Math.min(19, map.getZoom()), pitch: 55 });
          gl.triggerRepaint();
        });
        return () => cancelAnimationFrame(rafId);
      }
      try {
        maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs');
        const gl = new maplibregl.Map({
          container: view3dRef.current,
          center: [center[1], center[0]],
          zoom: Math.min(19, map.getZoom()),
          pitch: 55,
          maxPitch: 80,
          style: {
            version: 8,
            sources: {
              sat: { type: 'raster', tiles: [HD_URL], tileSize: 256, maxzoom: 18, attribution: HD_CREDIT },
              dem: {
                type: 'raster-dem',
                url: 'https://tiles.mapterhorn.com/tilejson.json',
                tileSize: 512,
                encoding: 'terrarium',
                attribution: '© Mapterhorn / elevation sources',
              },
              field: { type: 'geojson', data: buildGeoFeatures(point, vertices) },
            },
            layers: [
              { id: 'sat', type: 'raster', source: 'sat' },
              {
                id: 'fill',
                type: 'fill',
                source: 'field',
                filter: ['==', '$type', 'Polygon'],
                paint: { 'fill-color': '#a3e670', 'fill-opacity': 0.2 },
              },
              {
                id: 'outline',
                type: 'line',
                source: 'field',
                filter: ['!=', '$type', 'Point'],
                paint: { 'line-color': '#a3e670', 'line-width': 3 },
              },
              {
                id: 'point',
                type: 'circle',
                source: 'field',
                filter: ['==', '$type', 'Point'],
                paint: { 'circle-color': '#38bdf8', 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 },
              },
            ],
            terrain: { source: 'dem', exaggeration: 1 },
          },
        });
        gl.addControl(new maplibregl.NavigationControl({ visualizePitch: true }));
        gl.on('load', () => {
          glReadyRef.current = true;
          onStatus('3B arazi hazır; yükselti verisi yüklenirken görünüm değişebilir.');
        });
        gl.on('error', (e) => {
          const msg = e?.error?.message || '3B harita katmanı yüklenirken hata oluştu.';
          onStatus(msg);
        });
        gl.on('click', (e: maplibregl.MapMouseEvent) => {
          callbacksRef.current.onPickPoint([e.lngLat.lat, e.lngLat.lng], false);
        });
        glRef.current = gl;
        return () => {
          gl.remove();
          if (glRef.current === gl) glRef.current = null;
          glReadyRef.current = false;
        };
      } catch {
        onStatus('3B görüntü başlatılamadı; WebGL desteği gerekebilir.');
        onChangeView('sat');
      }
    } else if (activeView === 'google2' || activeView === 'google3') {
      const key = googleKey.trim();
      if (!key || !googleDivRef.current) return;
      const p: LatLon = point || [map.getCenter().lat, map.getCenter().lng];
      const three = activeView === 'google3';

      const loadScript = () => {
        if (googleScriptRef.current) {
          if (googleScriptRef.current.key !== key) {
            return Promise.reject(new Error('API anahtarı değişti; sayfayı yenileyin.'));
          }
          return googleScriptRef.current.promise;
        }
        const promise = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Google API zaman aşımı.')), 20000);
          (window as any).gm_authFailure = () => {
            clearTimeout(timer);
            onGoogleStatus('Google anahtarı veya alan adı kısıtlaması geçersiz.');
            reject(new Error('Google yetkilendirme hatası.'));
          };
          (window as any).geoGoogleReady = () => {
            clearTimeout(timer);
            resolve();
          };
          const sc = document.createElement('script');
          sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=beta&loading=async&callback=geoGoogleReady`;
          sc.onerror = () => {
            clearTimeout(timer);
            reject(new Error('Google API yüklenemedi.'));
          };
          document.head.appendChild(sc);
        });
        googleScriptRef.current = { key, promise };
        return promise;
      };

      onGoogleStatus('Google Maps yükleniyor…');
      loadScript()
        .then(async () => {
          const host = googleDivRef.current!;
          host.replaceChildren();
          const gmaps = (window as any).google.maps;
          if (three) {
            const { Map3DElement } = await gmaps.importLibrary('maps3d');
            const g3 = new Map3DElement({ center: { lat: p[0], lng: p[1] }, range: 1800, tilt: 55, heading: 0, mode: 'SATELLITE' });
            g3.style.display = 'block';
            g3.style.width = '100%';
            g3.style.height = '100%';
            host.appendChild(g3);
          } else {
            const { Map } = await gmaps.importLibrary('maps');
            new Map(host, {
              center: { lat: p[0], lng: p[1] },
              zoom: 19,
              mapTypeId: 'satellite',
              streetViewControl: false,
              fullscreenControl: false,
            });
          }
          onGoogleStatus('Google görünümü başlatıldı.');
        })
        .catch((e) => {
          onGoogleStatus('Google Maps: ' + (e instanceof Error ? e.message : String(e)));
          onChangeView('sat');
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView]);

  // Sync MapLibre GeoJSON source when point or vertices change
  useEffect(() => {
    if (glReadyRef.current && glRef.current) {
      const src = glRef.current.getSource('field') as maplibregl.GeoJSONSource | undefined;
      src?.setData(buildGeoFeatures(point, vertices));
    }
  }, [point, vertices]);

  // Sync selected marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!point) {
      if (markerRef.current) {
        map.removeLayer(markerRef.current);
        markerRef.current = null;
      }
      return;
    }
    if (markerRef.current) markerRef.current.setLatLng(point);
    else markerRef.current = L.marker(point).addTo(map);
  }, [point]);

  // Sync external focus requests
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTrigger) return;
    map.invalidateSize();
    map.setView(focusTrigger.point, focusTrigger.zoom);
  }, [focusTrigger]);

  // Sync polygon boundary
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (polyRef.current) {
      map.removeLayer(polyRef.current);
      polyRef.current = null;
    }
    if (vertices.length >= 3) {
      polyRef.current = L.polygon(vertices, { color: '#a3e670', fillOpacity: 0.14, weight: 2 }).addTo(map);
    } else if (vertices.length > 0) {
      polyRef.current = L.polyline(vertices, { color: '#a3e670', weight: 2 }).addTo(map);
    }
  }, [vertices]);

  // Sync profile line
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (profileRef.current) {
      map.removeLayer(profileRef.current);
      profileRef.current = null;
    }
    if (profileLine.length > 0) {
      profileRef.current = L.polyline(profileLine, { color: '#f59e0b', weight: 3 }).addTo(map);
    }
  }, [profileLine]);

  // Sync saved field records
  useEffect(() => {
    const lg = recordsLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    records.forEach((r, i) => {
      const m = L.circleMarker([r.lat, r.lon], {
        radius: 6,
        color: '#fff',
        weight: 1.5,
        fillColor: '#4caa71',
        fillOpacity: 1,
      }).addTo(lg);
      const tip = document.createElement('span');
      tip.textContent = r.name || `Nokta ${i + 1}`;
      m.bindTooltip(tip);
      m.on('click', () => onOpenRecord(r));
    });
  }, [records, onOpenRecord]);

  // Sync DEM analysis layer
  useEffect(() => {
    const lg = demLayerRef.current;
    const map = mapRef.current;
    if (!lg || !map) return;
    lg.clearLayers();
    if (!demResult) return;

    for (const s of demResult.samples) {
      L.circleMarker([s.lat, s.lon], {
        radius: 4,
        color: demColor(demResult.range ? (s.elevation_m - demResult.lo) / demResult.range : 0.5),
        fillOpacity: 0.9,
        weight: 1,
      })
        .bindTooltip(`${fmtTr(s.elevation_m)} m`)
        .addTo(lg);
    }
    for (const a of demResult.arrows) {
      L.polyline(a.coords, { color: '#38bdf8', weight: 2, dashArray: '3,4', opacity: 0.85 }).addTo(lg);
      L.circleMarker(a.coords[1], { radius: 2, color: '#38bdf8', fillOpacity: 1, weight: 1 }).addTo(lg);
    }
    for (const c of demResult.contours) {
      L.polyline(c.coords, { color: '#ffffff', weight: 1, opacity: 0.65 }).addTo(lg);
    }
    map.fitBounds(L.latLngBounds(demResult.bounds), { padding: [18, 18], maxZoom: 19 });
  }, [demResult]);

  // Sync Hydro screening layers
  useEffect(() => {
    const sLg = hydroScoreRef.current;
    const pLg = hydroPathRef.current;
    const mLg = hydroMarkRef.current;
    const map = mapRef.current;
    if (!sLg || !pLg || !mLg || !map) return;

    sLg.clearLayers();
    pLg.clearLayers();
    mLg.clearLayers();
    hydroMarkerMapRef.current = {};

    if (!hydroResult) return;

    if (hydroLayerMode !== 'off') {
      const dx = hydroResult.stats.step_x_m;
      const dy = hydroResult.stats.step_y_m;
      for (const c of hydroResult.cells) {
        const val = hydroLayerMode === 'water' ? c.water_score : hydroLayerMode === 'void' ? c.void_score : c.drainage_risk;
        const dLat = dy / 2 / 111320;
        const dLon = dx / 2 / (111320 * Math.cos((c.lat * Math.PI) / 180));
        const rect = L.rectangle(
          [
            [c.lat - dLat, c.lon - dLon],
            [c.lat + dLat, c.lon + dLon],
          ],
          {
            renderer: hydroCanvasRef.current || undefined,
            stroke: true,
            weight: 1,
            opacity: 0.16,
            color: '#fff',
            fill: true,
            fillColor: hydroColorRamp(hydroLayerMode, val),
            fillOpacity: 0.28 + 0.44 * (val / 100),
          }
        );
        const box = document.createElement('div');
        [
          `Drenaj riski: ${fmtTr(c.drainage_risk)} / 100`,
          `Yeraltısuyu skoru: ${fmtTr(c.water_score)} / 100`,
          `Çukurluk ön uyarısı: ${fmtTr(c.void_score)} / 100`,
          `Kot ${fmtTr(c.elevation_m)} m · eğim %${fmtTr(c.slope_pct)} · TWI ${fmtTr(c.twi, 2)}`,
          `Çukurluk ${fmtTr(c.depression_depth_m, 2)} m · katkı ${fmtTr(c.upslope_area_ha, 2)} ha`,
        ].forEach((line, idx) => {
          const d = document.createElement(idx === 0 ? 'strong' : 'div');
          d.textContent = line;
          box.appendChild(d);
        });
        rect.bindPopup(box).addTo(sLg);
      }
    }

    const colors = { water: '#38bdf8', drainage: '#ff922b', void: '#cc5de8' };
    for (const c of hydroResult.candidates.drainage) {
      if (c.natural_flow_path && c.natural_flow_path.length >= 2) {
        L.polyline(c.natural_flow_path, { color: '#38bdf8', weight: 3.5, opacity: 0.92 })
          .bindPopup(
            `${c.code} doğal akış yolu · uzunluk ${fmtTr(c.flow_path_length_m || 0, 0)} m · düşüş ${fmtTr(c.flow_path_drop_m || 0, 2)} m`
          )
          .addTo(pLg);
      }
    }

    (['water', 'drainage', 'void'] as const).forEach((group) => {
      for (const cand of hydroResult.candidates[group]) {
        const m = L.circleMarker([cand.lat, cand.lon], {
          radius: 10,
          color: '#fff',
          weight: 2,
          fillColor: colors[group],
          fillOpacity: 1,
        }).addTo(mLg);
        m.bindTooltip(cand.code, { permanent: true, direction: 'center', className: 'hydro-tip' });
        const box = document.createElement('div');
        const t = document.createElement('strong');
        t.textContent = `${cand.code} · ${cand.label} (${fmtTr(cand.score)}/100)`;
        const f = document.createElement('div');
        f.textContent = 'Faktörler: ' + cand.top_factors.join(' · ');
        const a = document.createElement('div');
        a.style.marginTop = '4px';
        a.textContent = cand.action;
        box.append(t, f, a);
        m.bindPopup(box);
        hydroMarkerMapRef.current[cand.code] = m;
      }
    });
  }, [hydroResult, hydroLayerMode]);

  useEffect(() => {
    if (!hydroFocusCode || !mapRef.current) return;
    const m = hydroMarkerMapRef.current[hydroFocusCode.code];
    if (m) {
      mapRef.current.flyTo(m.getLatLng(), Math.max(mapRef.current.getZoom(), 16));
      setTimeout(() => m.openPopup(), 500);
    }
  }, [hydroFocusCode]);

  // Sync NDMI 20 m layer
  useEffect(() => {
    const lg = ndmiLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    if (!ndmiResult) return;
    for (const c of ndmiResult.cells) {
      const p = L.polygon(c.shape as L.LatLngExpression[][][], {
        pane: 'parcelMoisture',
        color: ndmiColor(c.v),
        weight: 0.4,
        fillColor: ndmiColor(c.v),
        fillOpacity: moistOpacity / 100,
      }).addTo(lg);
      p.bindPopup(
        `NDMI: ${c.v.toFixed(3)} · 20 m piksel<br>${c.scl === 4 ? 'Bitkili' : 'Çıplak/bitkisiz'} · ${ndmiResult.date.slice(0, 10)}`
      );
    }
  }, [ndmiResult, moistOpacity]);

  // Sync regional parcel moisture polygon
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (moistPolyRef.current) {
      map.removeLayer(moistPolyRef.current);
      moistPolyRef.current = null;
    }
    if (moistOverlay?.visible && boundary.length >= 3 && samePolygon(boundary, vertices)) {
      moistPolyRef.current = L.polygon(boundary, {
        pane: 'parcelMoisture',
        stroke: false,
        fill: true,
        fillColor: moistOverlay.color,
        fillOpacity: moistOverlay.opacity / 100,
        interactive: false,
      }).addTo(map);
    }
  }, [moistOverlay, boundary, vertices]);

  // Sync SoilGrids WMS
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (sgLayerRef.current) {
      map.removeLayer(sgLayerRef.current);
      sgLayerRef.current = null;
    }
    if (!soilGrids?.on) return;
    const layerName = `${soilGrids.prop}_${soilGrids.depth}_mean`;
    const url = `https://maps.isric.org/mapserv/${soilGrids.prop}`;
    let loaded = 0;
    let failed = 0;
    const wms = L.tileLayer.wms(url, {
      layers: layerName,
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      pane: 'soilGridsPane',
      opacity: soilGrids.opacity / 100,
      maxNativeZoom: 11,
      maxZoom: 21,
      attribution: '© ISRIC SoilGrids · CC BY 4.0',
    });
    wms.on('tileload', () => {
      loaded++;
      onSoilGridsStatus(`Katman görüntüsü alındı · 250 m bölgesel tahmin.${failed ? ' Bazı karolar eksik.' : ''}`);
    });
    wms.on('tileerror', () => {
      failed++;
      onSoilGridsStatus(loaded ? 'Bazı katman karoları alınamadı.' : 'ISRIC görüntüsü alınamadı. Servis/bağlantıyı kontrol edin.');
    });
    wms.addTo(map);
    sgLayerRef.current = wms;
    if (map.getZoom() > 13) map.setZoom(13);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soilGrids?.on, soilGrids?.prop, soilGrids?.depth]);

  useEffect(() => {
    if (sgLayerRef.current && soilGrids) {
      sgLayerRef.current.setOpacity(soilGrids.opacity / 100);
    }
  }, [soilGrids?.opacity, soilGrids]);

  // Sync Copernicus WMS
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (wmsLayerRef.current) {
      map.removeLayer(wmsLayerRef.current);
      wmsLayerRef.current = null;
    }
    if (!wmsConfig?.on) return;
    const wms = L.tileLayer.wms(`https://sh.dataspace.copernicus.eu/ogc/wms/${encodeURIComponent(wmsConfig.id)}`, {
      layers: wmsConfig.layer,
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      time: `${wmsConfig.from}/${wmsConfig.to}`,
      opacity: wmsConfig.opacity / 100,
      attribution: 'Contains modified Copernicus Sentinel data / Sentinel Hub',
      maxNativeZoom: 19,
      maxZoom: 21,
    } as L.WMSOptions);
    let failed = false;
    wms.on('tileerror', () => {
      failed = true;
      onWmsStatus('Copernicus görüntüsü yüklenemedi. Kimlik, katman adı veya kotayı kontrol edin.');
    });
    wms.on('load', () => {
      if (!failed) onWmsStatus('WMS görüntü istekleri tamamlandı.');
    });
    wms.addTo(map);
    wmsLayerRef.current = wms;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wmsConfig?.on, wmsConfig?.id, wmsConfig?.layer, wmsConfig?.from, wmsConfig?.to]);

  useEffect(() => {
    if (wmsLayerRef.current && wmsConfig) {
      wmsLayerRef.current.setOpacity(wmsConfig.opacity / 100);
    }
  }, [wmsConfig?.opacity, wmsConfig]);

  // Sync LiDAR visible points
  useEffect(() => {
    const lg = lidarLayerRef.current;
    const map = mapRef.current;
    if (!lg || !map) return;
    lg.clearLayers();
    if (!lidarPoints.length) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of lidarPoints) {
      lo = Math.min(lo, p.z);
      hi = Math.max(hi, p.z);
    }
    const renderer = L.canvas({ padding: 0.15 });
    for (const p of lidarPoints) {
      L.circleMarker([p.lat, p.lon], {
        renderer,
        radius: 2.5,
        stroke: false,
        fillColor: demColor(hi === lo ? 0.5 : (p.z - lo) / (hi - lo)),
        fillOpacity: 0.85,
        interactive: false,
      }).addTo(lg);
    }
  }, [lidarPoints]);

  useEffect(() => {
    if (lidarFitTrigger && lidarPoints.length && mapRef.current) {
      mapRef.current.fitBounds(L.latLngBounds(lidarPoints.map((p) => [p.lat, p.lon])), { padding: [20, 20], maxZoom: 20 });
    }
  }, [lidarFitTrigger, lidarPoints]);

  // Sync magnetic field GeoJSON layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (magLayerRef.current) {
      map.removeLayer(magLayerRef.current);
      magLayerRef.current = null;
    }
    if (!magneticFeatures.length || !magneticVisible) return;
    const color = (d: number) => {
      const s = Math.min(1, Math.abs(d) / 20);
      return d < 0 ? `hsl(210 75% ${40 + s * 15}%)` : `hsl(${95 - 75 * s} 70% ${40 + s * 12}%)`;
    };
    const layer = L.geoJSON({ type: 'FeatureCollection', features: magneticFeatures } as GeoJSON.GeoJsonObject, {
      pointToLayer: (f, ll) =>
        L.circleMarker(ll, {
          radius: 7,
          color: '#fff',
          weight: 1,
          fillColor: color((f.properties as any).delta_uT),
          fillOpacity: 0.9,
        }),
      onEachFeature: (f, l) => {
        const p = f.properties as MagneticFeature['properties'];
        const box = document.createElement('div');
        const rows: [string, string][] = [
          ['Manyetik alan', `${p.field_uT.toFixed(2)} µT`],
          ['Sapma', `${p.delta_uT >= 0 ? '+' : ''}${p.delta_uT.toFixed(2)} µT (${Math.round((p.delta_nT ?? p.delta_uT * 1000))} nT)`],
        ];
        if (typeof p.baseline_uT === 'number' && Number.isFinite(p.baseline_uT)) {
          rows.push(['Baz alan', `${p.baseline_uT.toFixed(2)} µT`]);
        }
        if (
          typeof p.bx_uT === 'number' && Number.isFinite(p.bx_uT) &&
          typeof p.by_uT === 'number' && Number.isFinite(p.by_uT) &&
          typeof p.bz_uT === 'number' && Number.isFinite(p.bz_uT)
        ) {
          rows.push(['X / Y / Z', `${p.bx_uT.toFixed(1)} / ${p.by_uT.toFixed(1)} / ${p.bz_uT.toFixed(1)} µT`]);
        }
        rows.push(['GPS doğruluğu', `±${p.gps_accuracy_m.toFixed(1)} m`]);
        if (p.row != null || p.col != null) {
          rows.push(['Satır / sütun', `${p.row ?? '—'} / ${p.col ?? '—'}`]);
        }
        if (p.source === 'phone_magnetometer') rows.push(['Kaynak', 'Telefon manyetometresi']);
        else if (p.source === 'manual_entry') rows.push(['Kaynak', 'Manuel giriş']);
        if (typeof p.note === 'string' && p.note.trim()) rows.push(['Not', p.note.trim()]);
        rows.forEach(([k, v]) => {
          const line = document.createElement('div');
          line.textContent = `${k}: ${v}`;
          box.appendChild(line);
        });
        l.bindPopup(box);
      },
    }).addTo(map);
    magLayerRef.current = layer;
  }, [magneticFeatures, magneticVisible]);

  useEffect(() => {
    if (magneticFitTrigger && magLayerRef.current && mapRef.current) {
      mapRef.current.fitBounds(magLayerRef.current.getBounds(), { maxZoom: 19, padding: [20, 20] });
    }
  }, [magneticFitTrigger]);

  // Sync STAC footprint outline
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (stacLayerRef.current) {
      map.removeLayer(stacLayerRef.current);
      stacLayerRef.current = null;
    }
    if (!stacOutline) return;
    try {
      const layer = L.geoJSON(stacOutline, {
        style: { color: '#38bdf8', weight: 2, dashArray: '7 5', fill: false },
        interactive: false,
      }).addTo(map);
      map.fitBounds(layer.getBounds(), { padding: [20, 20], maxZoom: 14 });
      stacLayerRef.current = layer;
    } catch {
      onStatus('Sahne kapsamı çizilemedi.');
    }
  }, [stacOutline, onStatus]);

  // Sync 02C Uydu outline + 02D screen spot
  useEffect(() => {
    const lg = uyduLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    if (uyduRecord && uyduShowOutline) {
      L.polygon(uyduFootprint(uyduRecord.grid), {
        fill: false,
        weight: 2,
        color: '#fff',
        opacity: 0.92,
        dashArray: '6 5',
        interactive: false,
      }).addTo(lg);
    }
    if (screenResult) {
      L.circleMarker(screenResult.point, {
        radius: 10,
        weight: 3,
        color: '#102421',
        fillColor: screenResult.color,
        fillOpacity: 1,
        interactive: false,
      }).addTo(lg);
      L.circleMarker(screenResult.point, {
        radius: 4,
        weight: 2,
        color: '#fff',
        fillColor: '#172622',
        fillOpacity: 1,
        interactive: false,
      }).addTo(lg);
    }
  }, [uyduRecord, uyduShowOutline, screenResult]);

  // Sync saved reference pits (with exact width×length m footprint) and live draft preview
  useEffect(() => {
    const lg = refLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    if (showRefDraft && point && refDraft && refDraft.widthM > 0 && refDraft.lengthM > 0) {
      const halfLat = refDraft.lengthM / 2 / 111320;
      const halfLon = refDraft.widthM / 2 / (111320 * Math.max(0.05, Math.cos((point[0] * Math.PI) / 180)));
      const tipEl = document.createElement('span');
      tipEl.textContent = `Taslak: ${refDraft.widthM}×${refDraft.lengthM} m (${refDraft.depthMinM}–${refDraft.depthMaxM} m)`;
      L.rectangle(
        [
          [point[0] - halfLat, point[1] - halfLon],
          [point[0] + halfLat, point[1] + halfLon],
        ],
        { color: '#38bdf8', weight: 2.5, dashArray: '5 4', fillColor: '#38bdf8', fillOpacity: 0.2 }
      )
        .bindTooltip(tipEl, { direction: 'top' })
        .addTo(lg);
    }
    for (const r of referenceSignatures) {
      const halfLat = r.lengthM / 2 / 111320;
      const halfLon = r.widthM / 2 / (111320 * Math.max(0.05, Math.cos((r.lat * Math.PI) / 180)));
      const box = document.createElement('div');
      const titleEl = document.createElement('strong');
      titleEl.textContent = r.name;
      const dimEl = document.createElement('div');
      dimEl.textContent = `${r.widthM}×${r.lengthM} m · ${r.depthMinM}–${r.depthMaxM} m`;
      const sigEl = document.createElement('div');
      sigEl.textContent = `VV: ${r.vvDb ?? '—'} dB · VH: ${r.vhDb ?? '—'} dB`;
      box.append(titleEl, dimEl, sigEl);
      L.rectangle(
        [
          [r.lat - halfLat, r.lon - halfLon],
          [r.lat + halfLat, r.lon + halfLon],
        ],
        { color: '#f59e0b', weight: 2, fillColor: '#f59e0b', fillOpacity: 0.2 }
      )
        .bindPopup(box)
        .addTo(lg);
      const tipEl = document.createElement('span');
      tipEl.textContent = `REF: ${r.name}`;
      L.circleMarker([r.lat, r.lon], {
        radius: 6,
        color: '#0b1210',
        weight: 2,
        fillColor: '#f59e0b',
        fillOpacity: 1,
      })
        .bindTooltip(tipEl, { direction: 'top' })
        .addTo(lg);
    }
  }, [referenceSignatures, showRefDraft, point, refDraft]);

  // Force crisp Leaflet redraw whenever active workspace tab switches
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const id = window.setTimeout(() => {
      map.invalidateSize({ animate: false });
    }, 60);
    return () => window.clearTimeout(id);
  }, [viewRefreshKey]);

  // Sync similarity scan matches
  useEffect(() => {
    const lg = simLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    for (const m of similarityMatches) {
      const box = document.createElement('div');
      const titleEl = document.createElement('strong');
      titleEl.textContent = `Benzerlik %${m.similarityPct}`;
      const sumEl = document.createElement('div');
      sumEl.textContent = m.summary;
      const coordEl = document.createElement('div');
      coordEl.textContent = `${m.lat.toFixed(6)}, ${m.lon.toFixed(6)}`;
      box.append(titleEl, sumEl, coordEl);
      L.circleMarker([m.lat, m.lon], {
        radius: 8,
        color: '#0b1210',
        weight: 2,
        fillColor: m.source === 'heat' ? '#f59e0b' : m.source === 'mag' ? '#a3e670' : '#38bdf8',
        fillOpacity: 0.85,
      })
        .bindTooltip(`%${m.similarityPct}`, { permanent: false, direction: 'top' })
        .bindPopup(box)
        .addTo(lg);
    }
  }, [similarityMatches]);

  // Render projected 11x11 multi-sensor anomaly stack overlay on Leaflet map
  useEffect(() => {
    const lg = anomalyLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    if (!anomalyOverlay || !anomalyOverlay.show) return;
    const { result, scores, label } = anomalyOverlay;
    for (let i = 0; i < 121; i++) {
      const score = scores[i];
      if (score === null || !Number.isFinite(score)) continue;
      const row = Math.floor(i / 11);
      const col = i % 11;
      const bounds = cellBoundsLatLon(result.grid, row, col);
      const isCenter = i === 60;
      const fillOpacity = score < 25 ? 0.16 : score < 50 ? 0.34 : score < 72 ? 0.5 : 0.66;
      L.polygon(bounds, {
        color: isCenter ? '#ffffff' : score >= 50 ? '#fef2f2' : '#23332e',
        weight: isCenter ? 2 : score >= 60 ? 1.2 : 0.5,
        fillColor: anomalyScoreColor(score),
        fillOpacity,
      })
        .bindTooltip(`${label}: ${score}/100${isCenter ? ' (Merkez)' : ''}`, { direction: 'top' })
        .addTo(lg);
    }
  }, [anomalyOverlay]);

  // Render live GPS position, accuracy circle, and guidance line to active nearest anomaly
  useEffect(() => {
    const lg = guidanceLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    if (!guidanceOverlay || !guidanceOverlay.show) return;
    const { origin, gpsPos, gpsAccuracyM, activeVector } = guidanceOverlay;

    if (gpsPos) {
      if (gpsAccuracyM !== null && Number.isFinite(gpsAccuracyM) && gpsAccuracyM > 0 && gpsAccuracyM < 500) {
        L.circle(gpsPos, {
          radius: gpsAccuracyM,
          color: '#38bdf8',
          weight: 1,
          fillColor: '#38bdf8',
          fillOpacity: 0.12,
          interactive: false,
        }).addTo(lg);
      }
      L.circleMarker(gpsPos, {
        radius: 7,
        color: '#0b1210',
        weight: 2,
        fillColor: '#38bdf8',
        fillOpacity: 1,
      })
        .bindTooltip(`Canlı GPS (±${gpsAccuracyM !== null ? Math.round(gpsAccuracyM) : '?'} m)`, { direction: 'top' })
        .addTo(lg);
    }

    if (origin && activeVector) {
      const targetLL: LatLon = [activeVector.target.lat, activeVector.target.lon];
      const color = activeVector.distanceM <= 6 ? '#a3e670' : SOURCE_META[activeVector.target.source].color;
      L.polyline([origin, targetLL], {
        color,
        weight: 3,
        dashArray: '8 6',
        opacity: 0.95,
      })
        .bindTooltip(
          `${activeVector.target.label} · ${formatDistanceTr(activeVector.distanceM)} · ${Math.round(activeVector.bearingDeg)}° ${activeVector.cardinalTr}`,
          { permanent: true, direction: 'center', className: 'text-[11px] font-mono bg-[#0b1210] text-[#e8f0ec] border border-[#314740]' }
        )
        .addTo(lg);

      L.circleMarker(targetLL, {
        radius: 11,
        color,
        weight: 2.5,
        fillColor: color,
        fillOpacity: 0.22,
      })
        .bindTooltip(`${activeVector.target.label} (Skor ${activeVector.target.score})`, { direction: 'top' })
        .addTo(lg);
    }
  }, [guidanceOverlay]);

  // Render real OpenStreetMap outdoor water sources (springs, fountains, wells, streams, lakes)
  useEffect(() => {
    const lg = waterLayerRef.current;
    if (!lg) return;
    lg.clearLayers();
    if (!showWaterSources || !waterSources?.length) return;
    for (const w of waterSources) {
      const meta = WATER_KIND_META[w.kind];
      const box = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = w.name;
      const line1 = document.createElement('div');
      line1.textContent = `${w.label} · ${formatDistanceTr(w.distanceM)} (~${w.walkMinutes} dk)`;
      const line2 = document.createElement('div');
      line2.style.marginTop = '4px';
      line2.textContent = w.safetyNote;
      box.append(title, line1, line2);

      L.circleMarker([w.lat, w.lon], {
        radius: 7,
        color: '#0b1210',
        weight: 2,
        fillColor: meta.color,
        fillOpacity: 0.95,
      })
        .bindTooltip(`${w.name} (${formatDistanceTr(w.distanceM)})`, { direction: 'top' })
        .bindPopup(box)
        .addTo(lg);
    }
  }, [waterSources, showWaterSources]);

  // Sync Open-Meteo env marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (envMarkerRef.current) {
      map.removeLayer(envMarkerRef.current);
      envMarkerRef.current = null;
    }
    if (!envMarkerData) return;
    const p: LatLon = [envMarkerData.requested_coordinate.latitude, envMarkerData.requested_coordinate.longitude];
    envMarkerRef.current = L.circleMarker(p, {
      radius: 9,
      color: '#fff',
      weight: 2,
      fillColor: '#38bdf8',
      fillOpacity: 1,
    })
      .bindPopup(`Bölgesel toprak modeli<br>${p[0].toFixed(5)}, ${p[1].toFixed(5)}`)
      .addTo(map);
  }, [envMarkerData]);

  useEffect(() => {
    if (envFocusTrigger && envMarkerRef.current && mapRef.current) {
      mapRef.current.setView(envMarkerRef.current.getLatLng(), Math.min(mapRef.current.getZoom(), 15));
      envMarkerRef.current.openPopup();
    }
  }, [envFocusTrigger]);

  const handleGoCoord = (e: React.FormEvent) => {
    e.preventDefault();
    const parse = (s: string) => {
      const c = s.trim().replace(',', '.').replace(/−/g, '-');
      return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(c) ? Number(c) : NaN;
    };
    const lat = parse(latInput);
    const lon = parse(lonInput);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) >= 180) {
      onStatus('Geçerli enlem (−85..85) ve boylam (−180..180) girin.');
      return;
    }
    onChangeMode('point');
    onPickPoint([lat, lon], true);
  };

  const areaDonum = vertices.length >= 3 ? polygonArea(vertices) / 1000 : null;
  const gmapsPoint = point || DEFAULT_CENTER;

  return (
    <section id="sec-map" className="relative z-0 border border-[#23332e] bg-[#111b18] rounded-xl p-4 flex flex-col gap-3">
      {/* Top Map Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 p-1 bg-[#0b1210] border border-[#23332e] rounded-lg">
          {([
            ['sat', 'HD Uydu'],
            ['road', 'Harita'],
            ['sentinel', 'Sentinel-2'],
            ['terrain', '3B Arazi'],
          ] as [BaseView, string][]).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => onChangeView(k)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === k
                  ? 'bg-[#a3e670] text-[#0c1a0e]'
                  : 'text-[#8ea39a] hover:text-[#e8f0ec]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs text-[#8ea39a]">
          {onToggleGuidance && (
            <button
              type="button"
              onClick={onToggleGuidance}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                guidanceOpen
                  ? 'border-[#a3e670] bg-[#a3e670]/15 text-[#a3e670]'
                  : 'border-[#23332e] bg-[#0b1210] text-[#e8f0ec] hover:border-[#314740]'
              }`}
            >
              <Navigation className="w-3.5 h-3.5" /> Yönlendirme
            </button>
          )}
          <span className="font-mono tabular-nums text-[#e8f0ec]">
            {areaDonum !== null ? `${fmtTr(areaDonum, 2)} dönüm` : '— dönüm'}
          </span>
          <span aria-hidden="true">·</span>
          <a
            href={`https://www.google.com/maps/@?api=1&map_action=map&center=${encodeURIComponent(gmapsPoint.join(','))}&zoom=19&basemap=satellite`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#a3e670] hover:underline whitespace-nowrap shrink-0"
          >
            Google Maps ↗
          </a>
        </div>
      </div>

      {/* Interactive Map Canvas (single Leaflet DOM + conditional 3D/Google mount prevents mobile WebGL/tile conflicts) */}
      <div className="gs-map-host h-[440px] lg:h-[520px] rounded-lg border border-[#23332e]">
        <div
          ref={mapDivRef}
          aria-hidden={!(activeView === 'sat' || activeView === 'road' || activeView === 'sentinel')}
          className={`gs-map-layer ${
            activeView === 'sat' || activeView === 'road' || activeView === 'sentinel'
              ? 'gs-map-layer-active'
              : 'gs-map-layer-inactive'
          }`}
        />
        {activeView === 'terrain' && (
          <div
            ref={view3dRef}
            className="gs-map-layer gs-map-layer-active"
          />
        )}
        {(activeView === 'google2' || activeView === 'google3') && (
          <div
            ref={googleDivRef}
            className="gs-map-layer gs-map-layer-active"
          />
        )}

        {/* Floating 3D Controls */}
        {activeView === 'terrain' && (
          <div className="absolute bottom-3 right-3 z-[450] flex items-center gap-1.5 bg-[#0b1210]/90 border border-[#314740] rounded-lg p-1.5">
            <button
              type="button"
              onClick={() => glRef.current?.easeTo({ pitch: (glRef.current.getPitch() > 40 ? 20 : 65) })}
              className="px-2.5 py-1 text-xs text-[#e8f0ec] hover:text-[#a3e670] rounded cursor-pointer whitespace-nowrap"
            >
              Eğim
            </button>
            <button
              type="button"
              onClick={() => glRef.current?.easeTo({ bearing: (glRef.current.getBearing() + 45) })}
              className="p-1.5 text-[#e8f0ec] hover:text-[#a3e670] rounded cursor-pointer"
              title="Döndür"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const p = point || DEFAULT_CENTER;
                glRef.current?.easeTo({ center: [p[1], p[0]], pitch: 55, bearing: 0, zoom: 18 });
              }}
              className="p-1.5 text-[#e8f0ec] hover:text-[#a3e670] rounded cursor-pointer"
              title="Noktaya dön"
            >
              <Compass className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Active mode indicator text (quiet, non-decorative) */}
        {mode !== 'point' && (
          <div className="absolute top-3 left-14 z-[450] px-2.5 py-1 bg-[#0b1210]/90 border border-[#314740] rounded text-xs text-[#a3e670]">
            {mode === 'draw' ? `Parsel çizimi · ${vertices.length} köşe` : `Kesit modu · ${profileLine.length}/2 nokta`}
          </div>
        )}
      </div>

      {/* Mode & Boundary Controls */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        <button
          type="button"
          onClick={() => onChangeMode('point')}
          className={`flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
            mode === 'point'
              ? 'border-[#a3e670] bg-[#a3e670]/15 text-[#a3e670]'
              : 'border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#314740]'
          }`}
        >
          <Crosshair className="w-3.5 h-3.5" /> Nokta Seç
        </button>
        <button
          type="button"
          onClick={() => {
            if (activeView === 'terrain' || activeView.startsWith('google')) onChangeView('sat');
            onChangeMode('draw');
          }}
          className={`flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
            mode === 'draw'
              ? 'border-[#a3e670] bg-[#a3e670]/15 text-[#a3e670]'
              : 'border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#314740]'
          }`}
        >
          <Layers className="w-3.5 h-3.5" /> Tarla Çiz
        </button>
        <button
          type="button"
          onClick={onGps}
          className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#314740] transition-colors cursor-pointer whitespace-nowrap"
        >
          <LocateFixed className="w-3.5 h-3.5" /> GPS
        </button>
        <button
          type="button"
          onClick={onUndoVertex}
          disabled={!vertices.length}
          className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#314740] disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Undo2 className="w-3.5 h-3.5" /> Geri Al
        </button>
        <button
          type="button"
          onClick={onFinishBoundary}
          disabled={vertices.length < 3}
          className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Check className="w-3.5 h-3.5" /> Sınırı Bitir
        </button>
        <button
          type="button"
          onClick={onClearBoundary}
          disabled={!vertices.length && !boundary.length}
          className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#e8f0ec] hover:border-[#fb7185]/60 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Trash2 className="w-3.5 h-3.5" /> Temizle
        </button>
        <button
          type="button"
          onClick={() => onChangeView('sat')}
          className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#23332e] bg-[#0e1614] text-[#8ea39a] hover:text-[#e8f0ec] transition-colors cursor-pointer whitespace-nowrap"
        >
          Uyduyu Aç
        </button>
      </div>

      {/* Coordinate Jump Row */}
      <form onSubmit={handleGoCoord} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
        <label className="block text-xs text-[#8ea39a]">
          Enlem (WGS84)
          <input
            type="text"
            inputMode="decimal"
            value={latInput}
            onChange={(e) => setLatInput(e.target.value)}
            placeholder="39,6146274"
            className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec] focus:outline-none focus:border-[#a3e670]"
          />
        </label>
        <label className="block text-xs text-[#8ea39a]">
          Boylam (WGS84)
          <input
            type="text"
            inputMode="decimal"
            value={lonInput}
            onChange={(e) => setLonInput(e.target.value)}
            placeholder="30,4168300"
            className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#0b1210] border border-[#23332e] rounded-lg text-[#e8f0ec] focus:outline-none focus:border-[#a3e670]"
          />
        </label>
        <button
          type="submit"
          className="px-4 py-2 text-sm font-semibold rounded-lg border border-[#314740] bg-[#162420] text-[#e8f0ec] hover:border-[#a3e670] transition-colors cursor-pointer whitespace-nowrap h-[38px]"
        >
          Koordinata Git
        </button>
      </form>

      <p className="text-xs text-[#8ea39a]">
        {activeView === 'sat' && 'Esri World Imagery HD · çekim tarihi doğrulanmadı; görsel inceleme içindir.'}
        {activeView === 'sentinel' && 'Sentinel-2 cloudless 2020 · yaklaşık 10 m çözünürlük; güncel çekim değildir.'}
        {activeView === 'road' && 'OpenStreetMap · yol ve yerleşim haritası.'}
        {activeView === 'terrain' && '3B: Esri World Imagery + Mapterhorn yükseklik modeli. Yeraltı görüntüsü değildir.'}
        {activeView.startsWith('google') && 'Google Maps · yalnızca görsel inceleme içindir.'}
        {' · '}1 dönüm = 1.000 m² · Kesişmeyen sınır çizimi otomatik doğrulanır.
      </p>
    </section>
  );
};
