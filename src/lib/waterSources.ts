/**
 * Real Outdoor Water Source Finder (Mountaineering / Camping / Fieldwork)
 * Queries OpenStreetMap Overpass API (with mirror fallback) for springs,
 * drinking fountains, wells, streams, waterfalls, and lakes around a coordinate.
 * Caches the latest scan in localStorage so outdoor users can keep it offline.
 */

import type { LatLon } from './types';
import { csvCell, haversineDist } from './geo';

export type WaterSourceKind = 'drinking' | 'spring' | 'well' | 'stream' | 'lake';

export interface WaterSource {
  id: string;
  kind: WaterSourceKind;
  label: string;
  name: string;
  lat: number;
  lon: number;
  distanceM: number;
  drinkable: 'yes' | 'no' | 'unknown';
  seasonal: boolean;
  safetyNote: string;
  walkMinutes: number;
  sourceTag: string;
}

export interface WaterScanCache {
  center: LatLon;
  radiusM: number;
  fetchedAt: string;
  mirror: string;
  items: WaterSource[];
}

const STORAGE_KEY = 'geoscan_water_cache_v1';

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

export const WATER_KIND_META: Record<
  WaterSourceKind,
  { label: string; color: string; shortLabel: string; priority: number }
> = {
  drinking: { label: 'Çeşme / İçme Suyu', shortLabel: 'Çeşme', color: '#38bdf8', priority: 1 },
  spring: { label: 'Kaynak / Pınar', shortLabel: 'Pınar', color: '#a3e670', priority: 2 },
  well: { label: 'Kuyu / Sarnıç', shortLabel: 'Kuyu', color: '#f59e0b', priority: 3 },
  stream: { label: 'Dere / Şelale / Akarsu', shortLabel: 'Dere', color: '#60a5fa', priority: 4 },
  lake: { label: 'Göl / Gölet', shortLabel: 'Göl', color: '#818cf8', priority: 5 },
};

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

function classifyWaterTags(tags: Record<string, string>): {
  kind: WaterSourceKind;
  label: string;
  sourceTag: string;
} | null {
  if (tags.amenity === 'drinking_water' || tags.amenity === 'water_point') {
    return { kind: 'drinking', label: 'İçme Suyu / Çeşme', sourceTag: `amenity=${tags.amenity}` };
  }
  if (tags.natural === 'spring') {
    return { kind: 'spring', label: 'Doğal Kaynak / Pınar', sourceTag: 'natural=spring' };
  }
  if (tags.amenity === 'fountain') {
    return {
      kind: tags.drinking_water === 'yes' ? 'drinking' : 'spring',
      label: tags.drinking_water === 'yes' ? 'İçilebilir Çeşme' : 'Çeşme',
      sourceTag: 'amenity=fountain',
    };
  }
  if (tags.man_made === 'water_well' || tags.man_made === 'cistern') {
    return {
      kind: 'well',
      label: tags.man_made === 'cistern' ? 'Sarnıç' : 'Su Kuyusu',
      sourceTag: `man_made=${tags.man_made}`,
    };
  }
  if (tags.waterway === 'waterfall') {
    return { kind: 'stream', label: 'Şelale', sourceTag: 'waterway=waterfall' };
  }
  if (tags.waterway === 'stream' || tags.waterway === 'river') {
    return {
      kind: 'stream',
      label: tags.waterway === 'river' ? 'Nehir / Çay' : 'Dere',
      sourceTag: `waterway=${tags.waterway}`,
    };
  }
  if (tags.natural === 'water') {
    const w = tags.water;
    const label = w === 'reservoir' ? 'Baraj / Gölet' : w === 'pond' ? 'Gölet' : 'Göl / Su Kütlesi';
    return { kind: 'lake', label, sourceTag: w ? `water=${w}` : 'natural=water' };
  }
  return null;
}

function deriveSafety(kind: WaterSourceKind, tags: Record<string, string>): {
  drinkable: 'yes' | 'no' | 'unknown';
  safetyNote: string;
} {
  if (tags.drinking_water === 'no' || tags.drinking_water === 'unsafe') {
    return {
      drinkable: 'no',
      safetyNote: 'Harita etiketine göre içmeye uygun değil; yalnızca kamp/temizlik amaçlı değerlendirin.',
    };
  }
  if (kind === 'drinking' || tags.drinking_water === 'yes') {
    return {
      drinkable: 'yes',
      safetyNote: 'İçme suyu/çeşme olarak etiketli; mevsimsel kuruma ve yerel hijyeni yine sahada kontrol edin.',
    };
  }
  if (kind === 'spring') {
    return {
      drinkable: 'unknown',
      safetyNote: 'Pınar/kaynak suyu olabilir; üst havzada hayvan/tarım izi varsa filtreleyin veya kaynatın.',
    };
  }
  if (kind === 'well') {
    return {
      drinkable: 'unknown',
      safetyNote: 'Kuyu veya sarnıç suyunu doğrudan içmeyin; arıtma/kaynatma uygulayın ve kapak güvenliğine dikkat edin.',
    };
  }
  return {
    drinkable: 'unknown',
    safetyNote: 'Yüzey suyudur; içmeden önce mutlaka filtreleyin veya en az 1 dakika kaynatın.',
  };
}

function buildOverpassQuery(center: LatLon, radiusM: number): string {
  const [lat, lon] = center;
  const r = Math.max(500, Math.min(15000, Math.round(radiusM)));
  return `[out:json][timeout:25];
(
  node["amenity"~"^(drinking_water|water_point|fountain)$"](around:${r},${lat},${lon});
  node["natural"="spring"](around:${r},${lat},${lon});
  node["man_made"~"^(water_well|cistern)$"](around:${r},${lat},${lon});
  node["waterway"="waterfall"](around:${r},${lat},${lon});
  way["waterway"~"^(stream|river)$"](around:${r},${lat},${lon});
  way["natural"="water"](around:${r},${lat},${lon});
  relation["natural"="water"](around:${r},${lat},${lon});
);
out center tags 120;`;
}

export async function fetchNearbyWaterSources(
  center: LatLon,
  radiusM: number,
  signal?: AbortSignal
): Promise<WaterScanCache> {
  const query = buildOverpassQuery(center, radiusM);
  let lastErr: Error | null = null;

  for (const mirror of OVERPASS_MIRRORS) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 22000);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const res = await fetch(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as { elements?: OverpassElement[] };
      const elements = Array.isArray(data.elements) ? data.elements : [];

      const seen = new Set<string>();
      const items: WaterSource[] = [];
      for (const el of elements) {
        const lat = el.lat ?? el.center?.lat;
        const lon = el.lon ?? el.center?.lon;
        const tags = el.tags ?? {};
        if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
          continue;
        }
        const cls = classifyWaterTags(tags);
        if (!cls) continue;

        const key = `${el.type}-${el.id}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const distanceM = haversineDist(center, [lat, lon]);
        const { drinkable, safetyNote } = deriveSafety(cls.kind, tags);
        const name = (tags.name || tags['name:tr'] || cls.label).trim();
        const seasonal = tags.seasonal === 'yes' || tags.intermittent === 'yes';

        items.push({
          id: key,
          kind: cls.kind,
          label: cls.label,
          name,
          lat,
          lon,
          distanceM,
          drinkable,
          seasonal,
          safetyNote,
          // ~4 km/h conservative trail pace (approx. 67 m/min)
          walkMinutes: Math.max(1, Math.round(distanceM / 67)),
          sourceTag: cls.sourceTag,
        });
      }

      // Deduplicate closely overlapping points with the same name/kind (<25 m)
      const deduped: WaterSource[] = [];
      items.sort((a, b) => a.distanceM - b.distanceM);
      for (const item of items) {
        const duplicate = deduped.some(
          (d) =>
            d.kind === item.kind &&
            d.name === item.name &&
            haversineDist([d.lat, d.lon], [item.lat, item.lon]) < 25
        );
        if (!duplicate) deduped.push(item);
      }

      const result: WaterScanCache = {
        center,
        radiusM,
        fetchedAt: new Date().toISOString(),
        mirror,
        items: deduped.slice(0, 80),
      };
      saveWaterCache(result);
      return result;
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('Arama iptal edildi.');
      }
      lastErr = err instanceof Error ? err : new Error(String(err));
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw new Error(
    `Açık su kaynağı sunucusu yanıt vermedi (${lastErr?.message || 'bağlantı hatası'}). Kısa süre sonra tekrar deneyin.`
  );
}

export function saveWaterCache(cache: WaterScanCache): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore quota errors
  }
}

export function readWaterCache(): WaterScanCache | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WaterScanCache>;
    if (
      !parsed ||
      !Array.isArray(parsed.items) ||
      !Array.isArray(parsed.center) ||
      parsed.center.length < 2 ||
      typeof parsed.center[0] !== 'number' ||
      typeof parsed.center[1] !== 'number' ||
      !Number.isFinite(parsed.center[0]) ||
      !Number.isFinite(parsed.center[1])
    ) {
      return null;
    }
    const items = parsed.items.filter(
      (w): w is WaterSource =>
        Boolean(w) &&
        typeof w.id === 'string' &&
        typeof w.name === 'string' &&
        typeof w.lat === 'number' &&
        Number.isFinite(w.lat) &&
        typeof w.lon === 'number' &&
        Number.isFinite(w.lon)
    );
    return {
      center: [parsed.center[0], parsed.center[1]],
      radiusM: typeof parsed.radiusM === 'number' && Number.isFinite(parsed.radiusM) ? parsed.radiusM : 5000,
      fetchedAt: typeof parsed.fetchedAt === 'string' ? parsed.fetchedAt : new Date().toISOString(),
      mirror: typeof parsed.mirror === 'string' ? parsed.mirror : '',
      items,
    };
  } catch {
    return null;
  }
}

export function buildWaterGeoJson(items: WaterSource[]): string {
  const fc: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: items.map((w) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [w.lon, w.lat] },
      properties: {
        id: w.id,
        name: w.name,
        kind: w.kind,
        label: w.label,
        distance_m: Math.round(w.distanceM),
        walk_minutes: w.walkMinutes,
        drinkable: w.drinkable,
        seasonal: w.seasonal,
        safety_note: w.safetyNote,
        osm_tag: w.sourceTag,
      },
    })),
  };
  return JSON.stringify(fc, null, 2);
}

export function buildWaterCsv(items: WaterSource[]): string {
  const header = ['Ad', 'Tür', 'Mesafe_m', 'Tahmini_Dk', 'İçilebilirlik', 'Mevsimsel', 'Enlem', 'Boylam', 'Not'].join(';');
  const rows = items.map((w) =>
    [
      csvCell(w.name),
      csvCell(w.label),
      csvCell(Math.round(w.distanceM)),
      csvCell(w.walkMinutes),
      csvCell(w.drinkable === 'yes' ? 'Etiketli içme suyu' : w.drinkable === 'no' ? 'İçilmez' : 'Doğrulanmalı'),
      csvCell(w.seasonal ? 'Evet' : 'Hayır'),
      csvCell(w.lat.toFixed(6)),
      csvCell(w.lon.toFixed(6)),
      csvCell(w.safetyNote),
    ].join(';')
  );
  return '\uFEFF' + [header, ...rows].join('\n');
}
