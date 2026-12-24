import type { LatLon } from './types';
import { DEG2RAD, isValidLatLon } from './geo';

export interface DemTileData {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

const demCache = new Map<string, Promise<DemTileData>>();

export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

export function fetchDemTile(z: number, x: number, y: number): Promise<DemTileData> {
  const maxIndex = 2 ** z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= maxIndex || y < 0 || y >= maxIndex) {
    return Promise.reject(new Error('DEM karo indeksi harita sınırları dışında.'));
  }
  const key = `${z}/${x}/${y}`;
  const cached = demCache.get(key);
  if (cached) return cached;

  const p = new Promise<DemTileData>((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        img.src = '';
        reject(new Error('Yükseklik sunucusu zaman aşımı.'));
      }
    }, 16000);

    img.crossOrigin = 'anonymous';
    img.onload = () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      try {
        if (!img.naturalWidth || !img.naturalHeight) {
          throw new Error('Boş DEM görüntüsü alındı.');
        }
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Tarayıcı canvas bağlamı açılamadı.');
        ctx.drawImage(img, 0, 0);
        resolve({
          w: canvas.width,
          h: canvas.height,
          data: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        });
      } catch {
        reject(new Error('Yükseklik verisi tarayıcıda okunamadı (CORS).'));
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(new Error('Yükseklik katmanı indirilemedi. İnternet bağlantısını kontrol et.'));
    };
    img.src = `https://tiles.mapterhorn.com/${key}.webp`;
  });

  demCache.set(key, p);
  p.catch(() => demCache.delete(key));
  if (demCache.size > 32) {
    const oldest = demCache.keys().next().value;
    if (oldest) demCache.delete(oldest);
  }
  return p;
}

/**
 * Pure bilinear sampling helper (exported for unit tests).
 * Fixes the missing weight normalization bug in the original 02D screenPanel.
 */
export function sampleTileBilinear(tile: DemTileData, fracX: number, fracY: number): number {
  const { w, h, data } = tile;
  const fx = fracX * w - 0.5;
  const fy = fracY * h - 0.5;
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fy);
  const tx = fx - c0;
  const ty = fy - r0;

  let total = 0;
  let wsum = 0;
  for (const [rr, wy] of [
    [r0, 1 - ty],
    [r0 + 1, ty],
  ] as const) {
    const pr = Math.min(h - 1, Math.max(0, rr));
    for (const [cc, wx] of [
      [c0, 1 - tx],
      [c0 + 1, tx],
    ] as const) {
      const pc = Math.min(w - 1, Math.max(0, cc));
      const weight = wy * wx;
      if (weight <= 1e-12) continue;
      const k = (pr * w + pc) * 4;
      if (data[k + 3] === 0) {
        throw new Error('Bu bölgede geçerli DEM verisi yok.');
      }
      total += weight * decodeTerrarium(data[k], data[k + 1], data[k + 2]);
      wsum += weight;
    }
  }
  if (wsum <= 0) throw new Error('Geçerli DEM verisi yok.');
  return total / wsum;
}

export async function sampleDemElevation(p: LatLon, bilinear = true): Promise<number> {
  if (!isValidLatLon(p[0], p[1], 85, true)) {
    throw new Error('DEM harita kapsamı dışında (|enlem| ≤ 85, |boylam| < 180).');
  }
  const z = 12;
  const n = 2 ** z;
  const lat = p[0] * DEG2RAD;
  const xx = ((p[1] + 180) / 360) * n;
  const yy = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n;
  const x = Math.min(n - 1, Math.max(0, Math.floor(xx)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(yy)));
  const tile = await fetchDemTile(z, x, y);

  if (bilinear) {
    return sampleTileBilinear(tile, xx - x, yy - y);
  }
  const px = Math.min(tile.w - 1, Math.floor((xx - x) * tile.w));
  const py = Math.min(tile.h - 1, Math.floor((yy - y) * tile.h));
  const i = (py * tile.w + px) * 4;
  if (tile.data[i + 3] === 0) throw new Error('Bu noktada geçerli DEM verisi yok.');
  return decodeTerrarium(tile.data[i], tile.data[i + 1], tile.data[i + 2]);
}
