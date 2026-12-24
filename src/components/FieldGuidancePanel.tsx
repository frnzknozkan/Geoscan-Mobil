import React, { useEffect, useState } from 'react';
import type { LatLon } from '../lib/types';
import {
  formatDistanceTr,
  SOURCE_META,
  type GuidanceSource,
  type TargetVector,
} from '../lib/navigation';
import {
  Activity,
  CheckCircle2,
  Compass,
  LocateFixed,
  Lock,
  MapPin,
  Navigation,
  RotateCcw,
  Square,
  Unlock,
} from 'lucide-react';

interface FieldGuidancePanelProps {
  open: boolean;
  onClose: () => void;
  // Live tracking state managed in App so MapStage always stays synchronized
  trackingActive: boolean;
  onToggleTracking: () => void;
  followGps: boolean;
  onToggleFollowGps: () => void;
  gpsPos: LatLon | null;
  gpsAccuracyM: number | null;
  gpsStatus: string;
  headingDeg: number | null;
  headingSource: 'compass' | 'gps' | 'none';
  onRequestCompass: () => void;
  mapPoint: LatLon | null;
  // Live magnetometer integration
  magActive?: boolean;
  onToggleMag?: () => void;
  magFieldUt?: number | null;
  magDeltaUt?: number | null;
  magLevelColor?: string;
  onQuickLogMag?: () => void;
  onOpenMagTab?: () => void;
  // Targets & selection
  rankedTargets: TargetVector[];
  totalAvailable: number;
  activeVector: TargetVector | null;
  lockedTargetId: string | null;
  onLockTarget: (id: string | null) => void;
  visitedIds: string[];
  onToggleVisited: (id: string) => void;
  onResetVisited: () => void;
  // Filters
  enabledSources: Record<GuidanceSource, boolean>;
  onToggleSource: (source: GuidanceSource) => void;
  stackMinScore: number;
  onChangeStackMinScore: (val: number) => void;
  onFocusCoords: (p: LatLon, zoom?: number) => void;
}

export const FieldGuidancePanel: React.FC<FieldGuidancePanelProps> = ({
  open,
  onClose,
  trackingActive,
  onToggleTracking,
  followGps,
  onToggleFollowGps,
  gpsPos,
  gpsAccuracyM,
  gpsStatus,
  headingDeg,
  headingSource,
  onRequestCompass,
  mapPoint,
  magActive = false,
  onToggleMag,
  magFieldUt = null,
  magDeltaUt = null,
  magLevelColor = '#a3e670',
  onQuickLogMag,
  onOpenMagTab,
  rankedTargets,
  totalAvailable,
  activeVector,
  lockedTargetId,
  onLockTarget,
  visitedIds,
  onToggleVisited,
  onResetVisited,
  enabledSources,
  onToggleSource,
  stackMinScore,
  onChangeStackMinScore,
  onFocusCoords,
}) => {
  const [showFilters, setShowFilters] = useState(false);
  const visitedSet = new Set(visitedIds);

  // Subtle tick isn't needed; arrow rotates smoothly via CSS transition
  const hasHeading = headingDeg !== null && Number.isFinite(headingDeg);
  const arrowAngle = activeVector
    ? hasHeading && activeVector.relativeAngleDeg !== null
      ? activeVector.relativeAngleDeg
      : activeVector.bearingDeg
    : 0;
  const arrived = activeVector ? activeVector.distanceM <= 6 : false;

  useEffect(() => {
    if (!open) return;
    // Keep UI reactive; no side effects needed
  }, [open]);

  if (!open) return null;

  const originLabel = gpsPos && trackingActive
    ? `GPS (${gpsPos[0].toFixed(6)}, ${gpsPos[1].toFixed(6)} · ±${gpsAccuracyM !== null ? Math.round(gpsAccuracyM) : '?'} m)`
    : mapPoint
      ? `Harita Noktası (${mapPoint[0].toFixed(6)}, ${mapPoint[1].toFixed(6)})`
      : 'Konum seçilmedi';

  return (
    <section
      aria-label="Arazi Yönlendirme Paneli"
      className="border border-[#a3e670]/45 bg-[#111b18] rounded-xl p-4 space-y-4 no-print"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Navigation className="w-4 h-4 text-[#a3e670]" />
          <h2 className="text-sm font-semibold text-[#e8f0ec]">
            Arazi Yönlendirme · En Yakın Anomali Rehberi
          </h2>
          <span className="text-[11px] font-mono tabular-nums text-[#8ea39a]">
            ({rankedTargets.length} aktif / {totalAvailable} toplam)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleTracking}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
              trackingActive
                ? 'bg-[#fb7185] text-[#1a0b0e] hover:opacity-90'
                : 'bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88]'
            }`}
          >
            {trackingActive ? <Square className="w-3 h-3" /> : <LocateFixed className="w-3.5 h-3.5" />}
            {trackingActive ? 'GPS Takibi Durdur' : 'Canlı GPS Başlat'}
          </button>

          {trackingActive && (
            <button
              type="button"
              onClick={onToggleFollowGps}
              className={`px-2.5 py-1.5 text-xs rounded-lg border cursor-pointer transition-colors whitespace-nowrap ${
                followGps
                  ? 'border-[#38bdf8] bg-[#38bdf8]/15 text-[#38bdf8]'
                  : 'border-[#23332e] text-[#8ea39a] hover:text-[#e8f0ec]'
              }`}
            >
              {followGps ? 'Harita Takibi: Açık' : 'Harita Takibi: Kapalı'}
            </button>
          )}

          <button
            type="button"
            onClick={onRequestCompass}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border border-[#23332e] text-[#e8f0ec] hover:border-[#314740] cursor-pointer whitespace-nowrap"
            title="Cihaz pusulası sensörünü etkinleştir"
          >
            <Compass className="w-3.5 h-3.5 text-[#38bdf8]" />
            {headingSource === 'compass'
              ? `Pusula ${Math.round(headingDeg ?? 0)}°`
              : headingSource === 'gps'
                ? `Rota ${Math.round(headingDeg ?? 0)}°`
                : 'Pusulayı Aç'}
          </button>

          {onToggleMag && (
            <button
              type="button"
              onClick={onToggleMag}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border cursor-pointer whitespace-nowrap ${
                magActive
                  ? 'border-[#a3e670]/70 bg-[#a3e670]/15 text-[#a3e670]'
                  : 'border-[#23332e] text-[#e8f0ec] hover:border-[#314740]'
              }`}
              title="Telefonun ham manyetometre sensörünü başlat/durdur"
            >
              <Activity className="w-3.5 h-3.5" />
              {magActive && magFieldUt !== null
                ? `${magFieldUt.toFixed(1)} µT`
                : magActive
                  ? 'Manyetometre…'
                  : 'Manyetometre'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowFilters((s) => !s)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-[#23332e] text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer whitespace-nowrap"
          >
            {showFilters ? 'Filtreyi Gizle' : 'Kaynak Filtreleri'}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-[#23332e] text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer"
          >
            Gizle
          </button>
        </div>
      </div>

      {/* Compact live magnetometer strip when sensor is running */}
      {magActive && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#23332e] bg-[#0b1210] px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1.5 text-[#a3e670] font-sans font-medium">
              <span className="w-2 h-2 rounded-full bg-[#a3e670] animate-pulse" />
              Canlı Manyetometre
            </span>
            <span className="text-[#e8f0ec]">
              |B| {magFieldUt !== null ? `${magFieldUt.toFixed(2)} µT` : '—'}
            </span>
            <span style={{ color: magLevelColor }}>
              ΔB {magDeltaUt !== null ? `${magDeltaUt >= 0 ? '+' : ''}${magDeltaUt.toFixed(2)} µT (${Math.round(magDeltaUt * 1000)} nT)` : '—'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {onQuickLogMag && (
              <button
                type="button"
                disabled={magFieldUt === null}
                onClick={onQuickLogMag}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded bg-[#38bdf8] text-[#082f49] disabled:opacity-40 cursor-pointer"
              >
                <MapPin className="w-3 h-3" /> Nokta Kaydet
              </button>
            )}
            {onOpenMagTab && (
              <button
                type="button"
                onClick={onOpenMagTab}
                className="px-2 py-1 text-[11px] border border-[#314740] rounded text-[#e8f0ec] cursor-pointer"
              >
                Paneli Aç
              </button>
            )}
          </div>
        </div>
      )}

      {/* Optional Source Filters */}
      {showFilters && (
        <div className="bg-[#0b1210] border border-[#23332e] rounded-lg p-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {(Object.keys(SOURCE_META) as GuidanceSource[]).map((src) => (
              <label key={src} className="inline-flex items-center gap-1.5 text-[#cbd5d1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabledSources[src]}
                  onChange={() => onToggleSource(src)}
                  className="accent-[#a3e670]"
                />
                <span className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: SOURCE_META[src].color }} />
                {SOURCE_META[src].label}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#8ea39a]">
            <label className="inline-flex items-center gap-2">
              <span>Anomali İstifi min. skor:</span>
              <input
                type="range"
                min={15}
                max={80}
                step={5}
                value={stackMinScore}
                onChange={(e) => onChangeStackMinScore(Number(e.target.value))}
                className="w-36 accent-[#a3e670]"
              />
              <span className="font-mono tabular-nums text-[#e8f0ec]">{stackMinScore}</span>
            </label>
            {visitedIds.length > 0 && (
              <button
                type="button"
                onClick={onResetVisited}
                className="inline-flex items-center gap-1 text-[#f59e0b] hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> {visitedIds.length} işaretliyi sıfırla
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Guidance Body: Compass Dial + Active Target Details + Nearest Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4 items-stretch">
        {/* Live Compass & Distance HUD */}
        <div
          className={`border rounded-xl p-4 flex flex-col items-center justify-center text-center gap-2 ${
            arrived
              ? 'border-[#a3e670] bg-[#a3e670]/10'
              : 'border-[#23332e] bg-[#0b1210]'
          }`}
        >
          <div className="relative w-32 h-32">
            <svg viewBox="0 0 120 120" className="w-full h-full">
              <circle cx="60" cy="60" r="54" fill="none" stroke="#23332e" strokeWidth="2" />
              <circle cx="60" cy="60" r="46" fill="none" stroke="#182420" strokeDasharray="3 4" />
              {/* Fixed compass rose letters when North-up; rotates only if compass heading is active */}
              <g transform={hasHeading ? `rotate(${-headingDeg} 60 60)` : undefined}>
                <text x="60" y="16" textAnchor="middle" fill="#a3e670" fontSize="10" fontWeight="700" fontFamily="IBM Plex Mono, monospace">K</text>
                <text x="106" y="63.5" textAnchor="middle" fill="#8ea39a" fontSize="9" fontFamily="IBM Plex Mono, monospace">D</text>
                <text x="60" y="111" textAnchor="middle" fill="#8ea39a" fontSize="9" fontFamily="IBM Plex Mono, monospace">G</text>
                <text x="14" y="63.5" textAnchor="middle" fill="#8ea39a" fontSize="9" fontFamily="IBM Plex Mono, monospace">B</text>
              </g>
              {/* Target Guidance Arrow */}
              {activeVector && (
                <g
                  style={{
                    transform: `rotate(${arrowAngle}deg)`,
                    transformOrigin: '60px 60px',
                    transition: 'transform 220ms ease-out',
                  }}
                >
                  <polygon
                    points="60,20 71,72 60,62 49,72"
                    fill={arrived ? '#a3e670' : SOURCE_META[activeVector.target.source].color}
                    stroke="#0b1210"
                    strokeWidth="1.5"
                  />
                </g>
              )}
              <circle cx="60" cy="60" r="4.5" fill="#e8f0ec" />
            </svg>
          </div>

          {activeVector ? (
            <>
              <div className="text-2xl font-bold font-mono tabular-nums text-[#e8f0ec] leading-none">
                {formatDistanceTr(activeVector.distanceM)}
              </div>
              <div className="text-xs font-mono tabular-nums text-[#a3e670]">
                {Math.round(activeVector.bearingDeg)}° {activeVector.cardinalTr}
                {activeVector.relativeAngleDeg !== null && (
                  <span className="text-[#8ea39a]">
                    {' '}· bağıl {activeVector.relativeAngleDeg >= 0 ? '+' : ''}{Math.round(activeVector.relativeAngleDeg)}°
                  </span>
                )}
              </div>
              <div className="text-xs font-medium text-[#cbd5d1]">
                {activeVector.turnInstruction}
              </div>
            </>
          ) : (
            <div className="text-xs text-[#8ea39a] max-w-[190px]">
              Yönlendirilecek aktif hedef yok. Önce <strong>08 · Anomali İstifi</strong>, <strong>07 · Referans</strong>, <strong>09 · Su & Kamp</strong> veya <strong>02B · Hidroloji</strong> taraması çalıştırın.
            </div>
          )}

          <div className="text-[10px] font-mono text-[#8ea39a] pt-1 border-t border-[#1d2b26] w-full truncate">
            {hasHeading
              ? headingSource === 'compass'
                ? 'Yön: Cihaz pusulası (bağıl)'
                : 'Yön: GPS hareket rotası'
              : 'Yön: Gerçek Kuzey yukarı (kerteriz)'}
          </div>
        </div>

        {/* Active Target Actions + Nearest Targets Queue */}
        <div className="flex flex-col gap-3 min-w-0">
          {/* Active Target Card */}
          <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-[#8ea39a] truncate">{originLabel}</div>
              {gpsStatus && (
                <div className="text-[11px] text-[#f59e0b]">{gpsStatus}</div>
              )}
              {activeVector && (
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  <span
                    className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                    style={{ backgroundColor: SOURCE_META[activeVector.target.source].color }}
                  />
                  <span className="text-sm font-semibold text-[#e8f0ec]">
                    {activeVector.target.label}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#8ea39a]">
                    Skor {activeVector.target.score} · {activeVector.target.lat.toFixed(6)}, {activeVector.target.lon.toFixed(6)}
                  </span>
                </div>
              )}
              {activeVector?.target.detail && (
                <div className="text-[11px] text-[#8ea39a] mt-0.5 truncate">
                  {activeVector.target.detail}
                </div>
              )}
            </div>

            {activeVector && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onToggleVisited(activeVector.target.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] cursor-pointer whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {visitedSet.has(activeVector.target.id) ? 'İşareti Kaldır' : 'Kontrol Edildi'}
                </button>
                <button
                  type="button"
                  onClick={() => onLockTarget(lockedTargetId === activeVector.target.id ? null : activeVector.target.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border cursor-pointer whitespace-nowrap ${
                    lockedTargetId === activeVector.target.id
                      ? 'border-[#38bdf8] bg-[#38bdf8]/15 text-[#38bdf8]'
                      : 'border-[#23332e] text-[#cbd5d1] hover:border-[#314740]'
                  }`}
                >
                  {lockedTargetId === activeVector.target.id ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                  {lockedTargetId === activeVector.target.id ? 'En Yakına Geç' : 'Kilitle'}
                </button>
                <button
                  type="button"
                  onClick={() => onFocusCoords([activeVector.target.lat, activeVector.target.lon], 19)}
                  className="px-2.5 py-1.5 text-xs rounded-md border border-[#23332e] text-[#e8f0ec] hover:border-[#a3e670] cursor-pointer whitespace-nowrap"
                >
                  Haritada Gör
                </button>
              </div>
            )}

            {activeVector?.target.action && (
              <div
                className={`w-full border-t pt-2 mt-1 text-[11px] space-y-0.5 ${
                  activeVector.target.priority === 'high'
                    ? 'border-[#fb7185]/40'
                    : activeVector.target.priority === 'medium'
                      ? 'border-[#f59e0b]/40'
                      : 'border-[#1d2b26]'
                }`}
              >
                <div className="font-semibold text-[#e8f0ec]">
                  {activeVector.target.category || 'Saha Kontrol Tavsiyesi'}
                  {activeVector.target.priority && (
                    <span
                      className={`ml-2 font-normal ${
                        activeVector.target.priority === 'high'
                          ? 'text-[#fb7185]'
                          : activeVector.target.priority === 'medium'
                            ? 'text-[#f59e0b]'
                            : 'text-[#a3e670]'
                      }`}
                    >
                      ({activeVector.target.priority === 'high' ? 'Yüksek öncelik' : activeVector.target.priority === 'medium' ? 'Orta öncelik' : 'Düşük öncelik'})
                    </span>
                  )}
                </div>
                {activeVector.target.reason && (
                  <div className="text-[#cbd5d1]"><strong>Neden:</strong> {activeVector.target.reason}</div>
                )}
                <div className="text-[#a3e670]"><strong>Sahada Ne Yapmalı:</strong> {activeVector.target.action}</div>
              </div>
            )}
          </div>

          {/* Nearest Targets List */}
          <div className="border border-[#23332e] bg-[#0b1210] rounded-lg p-2.5 overflow-x-auto flex-1">
            {rankedTargets.length ? (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[#8ea39a] border-b border-[#1d2b26]">
                    <th className="py-1 pr-2 font-medium">Hedef</th>
                    <th className="py-1 pr-2 font-medium">Mesafe</th>
                    <th className="py-1 pr-2 font-medium">Yön</th>
                    <th className="py-1 pr-2 font-medium">Skor</th>
                    <th className="py-1 font-medium text-right">İşlem</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#16221e]">
                  {rankedTargets.slice(0, 6).map((v) => {
                    const isCurrent = activeVector?.target.id === v.target.id;
                    return (
                      <tr key={v.target.id} className={isCurrent ? 'bg-[#a3e670]/8' : ''}>
                        <td className="py-1.5 pr-2 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: SOURCE_META[v.target.source].color }} />
                            <span className="text-[#e8f0ec] font-medium">{v.target.label}</span>
                            {isCurrent && <span className="text-[10px] text-[#a3e670]">(Aktif)</span>}
                          </span>
                        </td>
                        <td className="py-1.5 pr-2 font-mono tabular-nums text-[#e8f0ec]">{formatDistanceTr(v.distanceM)}</td>
                        <td className="py-1.5 pr-2 font-mono tabular-nums text-[#8ea39a]">{Math.round(v.bearingDeg)}° {v.cardinalTr}</td>
                        <td className="py-1.5 pr-2 font-mono tabular-nums text-[#cbd5d1]">{v.target.score}</td>
                        <td className="py-1.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => onLockTarget(v.target.id)}
                            className="text-[#38bdf8] hover:underline cursor-pointer"
                          >
                            Hedefle
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleVisited(v.target.id)}
                            className="text-[#8ea39a] hover:text-[#a3e670] cursor-pointer"
                          >
                            Geç
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="py-3 text-center text-xs text-[#8ea39a]">
                {totalAvailable > 0
                  ? 'Tüm eşleşen anomaliler "Kontrol Edildi" olarak işaretlendi.'
                  : 'Henüz yönlendirilecek anomali yok.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
