export type LatLon = [number, number];

export type BaseView = 'sat' | 'road' | 'sentinel' | 'terrain' | 'google2' | 'google3';

export type MapMode = 'point' | 'draw' | 'profile';

export interface FieldFormData {
  name: string;
  soil: string;
  rock: string;
  slope: string;
  water: string;
  hard: string;
  depth: string;
  crop: string;
  infil: string;
  notes: string;
}

export interface FieldRecord extends FieldFormData {
  lat: number;
  lon: number;
  date: string;
}

export interface AssessmentItem {
  title: string;
  level: string;
  why: string;
  next: string;
}

export interface StoredGeoScanState {
  records: FieldRecord[];
  boundary: LatLon[];
}

export interface HydroCandidate {
  code: string;
  category: 'water' | 'drainage' | 'void';
  label: string;
  index: number;
  lat: number;
  lon: number;
  score: number;
  drainage_risk: number;
  water_score: number;
  void_score: number;
  elevation_m: number;
  slope_pct: number;
  twi: number;
  depression_depth_m: number;
  upslope_area_ha: number;
  storm_runoff_m3: number;
  top_factors: string[];
  action: string;
  natural_flow_path?: LatLon[];
  flow_path_length_m?: number;
  flow_path_drop_m?: number;
  flow_path_gradient_pct?: number;
}

export interface HydroCell {
  index: number;
  lat: number;
  lon: number;
  drainage_risk: number;
  water_score: number;
  void_score: number;
  elevation_m: number;
  slope_pct: number;
  twi: number;
  depression_depth_m: number;
  upslope_area_ha: number;
  storm_runoff_m3: number;
}

export interface HydroStats {
  core_points: number;
  grid_rows: number;
  grid_cols: number;
  step_x_m: number;
  step_y_m: number;
  elev_min_m: number;
  elev_max_m: number;
  closed_basin_count: number;
  max_depression_depth_m: number;
  mean_drainage_risk: number;
  high_drainage_share_pct: number;
  max_water_score: number;
  max_void_score: number;
  magnetic_used: boolean;
  mag_point_count: number;
  soil: string;
  geology: string;
  rain_mm: number;
  gw_depth_m: number | null;
  ring: boolean;
}

export interface HydroResult {
  version: string;
  disclaimer: string;
  stats: HydroStats;
  candidates: {
    water: HydroCandidate[];
    drainage: HydroCandidate[];
    void: HydroCandidate[];
  };
  cells: HydroCell[];
}

export interface DemSamplePoint {
  lat: number;
  lon: number;
  elevation_m: number;
  slope_pct: number | null;
  spacing_m: number;
}

export interface DemAnalysisResult {
  samples: DemSamplePoint[];
  contours: { coords: [LatLon, LatLon]; elevation_m: number }[];
  arrows: { coords: [LatLon, LatLon]; slope_pct: number }[];
  features: GeoJSON.Feature[];
  lo: number;
  hi: number;
  range: number;
  meanSlope: number | null;
  step: number;
  count: number;
  isParcel: boolean;
  width: number;
  bounds: LatLon[];
}

export interface ProfileResult {
  distance_m: number;
  points: { lat: number; lon: number; distance_m: number; elevation_m: number }[];
  lo: number;
  hi: number;
  netSlopePct: number;
}

export interface PointScreenResult {
  point: LatLon;
  depth_m: number;
  elevation_m: number;
  slope_pct: number;
  color: string;
  label: string;
  depthText: string;
  gridSize: number;
}

export interface UyduSummaryBand {
  cells: (number | null)[];
  median: number;
  count: number;
}

export interface UyduGrid {
  left: number;
  top: number;
  step: number;
  code: number;
  projection: string;
}

export interface UyduRecord {
  kind: 'heat' | 'radar';
  grid: UyduGrid;
  item: any;
  requested: string;
  summary: Record<string, UyduSummaryBand>;
}

export interface NdmiCell {
  shape: LatLon[][][];
  v: number;
  scl: number;
}

export interface NdmiResult {
  cells: NdmiCell[];
  coverage: number;
  mean: number | null;
  min: number;
  max: number;
  date: string;
  id: string;
  collection: string;
}

export interface LidarPoint {
  lat: number;
  lon: number;
  z: number;
  c: number | null;
}

export interface MagneticFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: {
    kind: 'magnetic_field_measurement';
    delta_uT: number;
    field_uT: number;
    gps_accuracy_m: number;
    row?: string | number;
    col?: string | number;
    time?: string;
    [k: string]: any;
  };
}

export interface StacRow {
  key: 'earth' | 'ms';
  collection: string;
  item: any;
}

export interface EnvSoilResult {
  requested_coordinate: { latitude: number; longitude: number };
  model_coordinate: { latitude: number; longitude: number };
  model_time_utc: string;
  retrieved_at: string;
  parcel: LatLon[];
  values: Record<string, { value: number | null; unit: string | null }>;
}

export interface TestCaseResult {
  id: string;
  module: string;
  title: string;
  bugRef?: string;
  passed: boolean;
  detail: string;
}

export interface GprWavePhysics {
  epsilonR: number;
  conductivityMsM: number;
  frequencyMhz: number;
  velocityMPerNs: number;
  wavelengthM: number;
  verticalResM: number;
  twtMinNs: number;
  twtMaxNs: number;
  attenuationDbPerM: number;
  twoWayLossMinDb: number;
  twoWayLossMaxDb: number;
  fresnelDiameterM: number;
  sarPenetrationNote: string;
  sarPixelCoveragePct: number;
  thermalPixelCoveragePct: number;
}

export interface EmFieldProfile {
  label?: string;
  offsetM?: number | null;
  azimuthDeg?: number | null;
  depthM?: number | null;
  massLabel?: string;
  epsilonR?: number | null;
  velocityMPerNs?: number | null;
  asterSwir?: number | null;
  confidencePct?: number | null;
  tauUs?: number | null;
  gradePpm?: number | null;
  snrRawDb?: number | null;
  snrRecoveredDb?: number | null;
  conductivitySm?: number | null;
  deltaBnT?: number | null;
  ipMvV?: number | null;
  cavityStatus?: string;
}

export interface ReferenceSignature {
  id: string;
  name: string;
  lat: number;
  lon: number;
  widthM: number;
  lengthM: number;
  depthMinM: number;
  depthMaxM: number;
  coverType: 'concrete' | 'earth' | 'stone' | 'metal' | 'wood';
  soilPreset: string;
  createdAt: string;
  targetType?: 'void' | 'mineral_em';
  emField?: EmFieldProfile | null;
  // Real satellite surface measurements at reference coordinate (null if not yet read)
  vvDb: number | null;
  vvDeltaDb: number | null;
  vhDb: number | null;
  vhDeltaDb: number | null;
  vvMinusVhDb: number | null;
  radarDate: string | null;
  lstC: number | null;
  lstDeltaC: number | null;
  heatDate: string | null;
  // Optional real field sensor measurements
  fieldDeltaUt: number | null;
  fieldGprTwtNs: number | null;
  notes: string;
}

export interface SimilarityMatch {
  id: string;
  source: 'sar' | 'heat' | 'mag';
  lat: number;
  lon: number;
  row?: number;
  col?: number;
  similarityPct: number;
  distance: number;
  vvDb?: number | null;
  vhDb?: number | null;
  vvMinusVhDb?: number | null;
  lstC?: number | null;
  deltaUt?: number | null;
  summary: string;
}

export type AnomalyLayerKey = 'vv' | 'vh' | 'ndmi' | 'ndvi' | 'refl' | 'lst';

export interface AnomalyLayerCellStats {
  key: AnomalyLayerKey;
  label: string;
  unit: string;
  // Center pixel latest value and temporal stats
  latestDate: string | null;
  latestCenter: number | null;
  latestNeighborMedian: number | null;
  latestSpatialDelta: number | null;
  pastMedianCenter: number | null;
  temporalDelta: number | null;
  centerZScore: number | null;
  passCount: number;
  // Per-cell (11x11 common 10m grid) normalized spatial anomaly score (0..100) and signed mean delta vs neighbors
  scoreGrid: (number | null)[];
  meanDeltaGrid: (number | null)[];
  validCountGrid: number[];
  centerAnomalyScore: number | null;
}

export interface RadarPassSample {
  id: string;
  date: string;
  orbitState: string;
  relativeOrbit: number | null;
  vvCenter: number | null;
  vvNeighborMedian: number | null;
  vvDelta: number | null;
  vhCenter: number | null;
  vhNeighborMedian: number | null;
  vhDelta: number | null;
  vvMinusVhCenter: number | null;
  vvGrid: (number | null)[];
  vhGrid: (number | null)[];
  rain3dMm: number | null;
  soilMoisture: number | null;
  soilTempC: number | null;
  solarMjM2: number | null;
}

export interface OpticalPassSample {
  id: string;
  date: string;
  cloudCover: number;
  ndmiCenter: number | null;
  ndmiNeighborMedian: number | null;
  ndmiDelta: number | null;
  ndviCenter: number | null;
  ndviNeighborMedian: number | null;
  ndviDelta: number | null;
  reflCenter: number | null;
  reflNeighborMedian: number | null;
  reflDelta: number | null;
  redCenter: number | null;
  nirCenter: number | null;
  swirCenter: number | null;
  ndmiGrid: (number | null)[];
  ndviGrid: (number | null)[];
  reflGrid: (number | null)[];
  rain3dMm: number | null;
  soilMoisture: number | null;
  soilTempC: number | null;
  solarMjM2: number | null;
}

export interface ThermalPassSample {
  id: string;
  date: string;
  cloudCover: number;
  lstCenter: number | null;
  lstNeighborMedian: number | null;
  lstDelta: number | null;
  ndmiCenter: number | null;
  reflCenter: number | null;
  lstGrid10m: (number | null)[];
  rain3dMm: number | null;
  soilMoisture: number | null;
  soilTempC: number | null;
  solarMjM2: number | null;
}

export interface WeatherDaySample {
  date: string;
  precipitationMm: number | null;
  rain3dMm: number | null;
  shortwaveMjM2: number | null;
  temp2mC: number | null;
  soilMoisture07: number | null;
  soilTemp07C: number | null;
}

export interface AnomalyRecommendation {
  priority: 'high' | 'medium' | 'low';
  category: string;
  reason: string;
  action: string;
  isEdgeCell: boolean;
}

export interface AnomalyHotspotCell {
  index: number;
  row: number;
  col: number;
  lat: number;
  lon: number;
  compositeScore: number;
  layerCount: number;
  drivers: string[];
  recommendation: AnomalyRecommendation;
}

export interface AnomalyStackResult {
  point: LatLon;
  grid: UyduGrid; // 11x11, 10 m common UTM grid
  generatedAt: string;
  windowMonths: number;
  startDate: string;
  endDate: string;
  yearSpan: number;
  orbitFilter: 'same' | 'all';
  selectedOrbitState: string | null;
  radarPasses: RadarPassSample[];
  opticalPasses: OpticalPassSample[];
  thermalPasses: ThermalPassSample[];
  weatherDays: WeatherDaySample[];
  layers: Record<AnomalyLayerKey, AnomalyLayerCellStats>;
  errors: string[];
}
