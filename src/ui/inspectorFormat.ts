/**
 * Text formatting for the world inspector panel and overlay legend (M2-04). Pure (no DOM), so it
 * is unit-tested; `inspectorPanel.ts` and `overlayControl.ts` render the result.
 */

import { BIOME_FIELD, biomeName, type FieldReading, type PointInspection } from '../world/inspect';
import { DEPOSITS } from '../world/planet/deposits/registry';
import type { DepositSample, FishSample } from '../world/worldQuery';
import { isCelsius, overlayT, rampCss, type OverlaySpec } from '../world/overlay';

/** One panel row. */
export interface InspectorRow {
  readonly label: string;
  readonly value: string;
  /** Units (may be long registry text; shown small and clipped). */
  readonly units?: string;
  /** Tooltip / long description. */
  readonly title?: string;
}

/** Shown for missing or non-finite values. */
export const NO_DATA_TEXT = '\u2014';

/**
 * Compact number: integers up to 6 digits as is, otherwise ~3-4 significant digits, scientific
 * outside [1e-3, 1e6). Never locale-dependent.
 */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return NO_DATA_TEXT;
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) return v.toExponential(2);
  if (Number.isInteger(v)) return String(v);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toPrecision(3);
}

/** `12.35° N, 56.78° W`. */
export function formatLatLon(latDeg: number, lonDeg: number): string {
  const lat = `${Math.abs(latDeg).toFixed(2)}° ${latDeg >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(lonDeg).toFixed(2)}° ${lonDeg >= 0 ? 'E' : 'W'}`;
  return `${lat}, ${lon}`;
}

/** `123 m` / `-45 m (below sea level)`. */
export function formatElevation(metres: number): string {
  const m = Math.round(metres);
  return m < 0 ? `${m} m (below sea level)` : `${m} m`;
}

/** Registry units for display: bare Celsius (`C`) becomes `°C`. */
export function displayUnits(units: string): string {
  return units.trim() === 'C' || (isCelsius(units) && units.length <= 5) ? '°C' : units;
}

/**
 * A field value: integers for integer arrays (cell value; biome ids with their name), compact
 * numbers for Float32.
 */
export function formatFieldValue(reading: FieldReading): string {
  const v = reading.value;
  if (v === null || !Number.isFinite(v)) return NO_DATA_TEXT;
  if (reading.info.array !== 'f32') {
    const id = Math.round(v);
    if (reading.name === BIOME_FIELD) return `${biomeName(id)} (${id})`;
    const name = reading.info.categories?.[id];
    return name !== undefined ? `${name} (${id})` : String(id);
  }
  return formatNumber(v);
}

/** 16-point compass names, clockwise from north. */
const COMPASS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
] as const;

/** Compass direction (16 points) a vector (east, north) points toward. */
export function compassToward(east: number, north: number): string {
  const deg = (Math.atan2(east, north) * 180) / Math.PI;
  const k = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS[k] as string;
}

/**
 * Ocean current summary (M3-03): `0.42 m/s toward WSW, SST +3.1 °C` (speed, direction of flow,
 * sea-surface temperature anomaly); `still water` below 1 cm/s.
 */
export function formatCurrent(east: number, north: number, sstAnomaly: number | null): string {
  const speed = Math.hypot(east, north);
  const flow =
    speed < 0.01 ? 'still water' : `${speed.toFixed(2)} m/s toward ${compassToward(east, north)}`;
  if (sstAnomaly === null || !Number.isFinite(sstAnomaly)) return flow;
  const sign = sstAnomaly >= 0 ? '+' : '-';
  return `${flow}, SST ${sign}${Math.abs(sstAnomaly).toFixed(1)} °C`;
}

/**
 * The raw data of a point, in display order, shown in developer mode only (the player reads
 * `placeCard.ts`). Fields come straight from the registry readings.
 */
export function inspectionRows(p: PointInspection): InspectorRow[] {
  const rows: InspectorRow[] = [
    { label: 'Location', value: formatLatLon(p.latDeg, p.lonDeg) },
    { label: 'Elevation', value: formatElevation(p.elevationM) },
    {
      label: 'Biome',
      value: p.biome,
      title: p.biomeSource === 'planet' ? 'from planet data' : 'from terrain noise',
    },
  ];
  if (p.water) {
    const w = p.water;
    rows.push({
      label: 'Water',
      value: `${w.kind === 'lake' ? 'Lake' : 'River'}, surface ${formatElevation(w.levelM)}, ${w.depthM.toFixed(1)} m deep`,
      title: 'drawn lake or river water over the ground (M2-09)',
    });
  }
  if (p.fields === null) {
    rows.push({ label: 'Planet data', value: 'generating...' });
    return rows;
  }
  if (p.cell !== null) rows.push({ label: 'Cell', value: String(p.cell) });
  // Ocean current (M3-03) at sea points: speed, direction and SST anomaly in one line.
  const reading = (name: string): number | null =>
    p.fields?.find((f) => f.name === name)?.value ?? null;
  const ce = reading('currentEast');
  const cn = reading('currentNorth');
  if (p.elevation < 0 && ce !== null && cn !== null) {
    rows.push({
      label: 'Current',
      value: formatCurrent(ce, cn, reading('sstAnomaly')),
      title: 'annual-mean ocean surface current and the sea-surface temperature anomaly (M3-03)',
    });
  }
  for (const f of p.fields) {
    rows.push({
      label: f.name,
      value: formatFieldValue(f),
      units: displayUnits(f.info.units),
      title: `${f.info.description} (${f.info.units}; stage ${f.info.stage}${
        f.interpolated ? ', interpolated' : ', cell value'
      })`,
    });
  }
  return rows;
}

/** Raw figures of the deposit and the fish of a point (M5-01), where there are any. */
export function resourceRows(
  deposit: DepositSample | null,
  fish: FishSample | null,
): InspectorRow[] {
  const rows: InspectorRow[] = [];
  if (deposit) {
    rows.push({
      label: DEPOSITS[deposit.type]?.name ?? '',
      value: `${formatNumber(Number(deposit.tonnes.toPrecision(2)))} t`,
      title: 'in this planet cell (~0.5 ha), as at the start of the world',
    });
  }
  if (fish) {
    const all = formatNumber(Number(fish.stockKg.toPrecision(3)));
    rows.push({
      label: 'Fish it can hold',
      value: `${formatNumber(fish.kgPerKm2)} kg/km\u00b2, ${all} kg in all`,
      title: `at this point, and in the ${fish.water} here (${formatNumber(fish.areaKm2)} km\u00b2)`,
    });
  }
  return rows;
}

/** Legend content for an overlay. */
export interface LegendModel {
  readonly title: string;
  /** Long units text that does not fit next to the numbers (shown small), if any. */
  readonly unitsNote?: string;
  readonly minText: string;
  readonly maxText: string;
  /** Centre label for diverging / log ramps (value at the ramp midpoint), else undefined. */
  readonly midText?: string;
  /** CSS `linear-gradient(...)` of the ramp, left = min. */
  readonly gradient: string;
}

/** Number of color stops in the legend gradient. */
export const LEGEND_STOPS = 12;

/** Value at ramp position `t` (inverse of `overlayT`). */
export function overlayValueAt(spec: OverlaySpec, t: number): number {
  if (spec.scale === 'log' && spec.min > 0 && spec.max > 0) {
    const lo = Math.log10(spec.min);
    return 10 ** (lo + (Math.log10(spec.max) - lo) * t);
  }
  return spec.min + (spec.max - spec.min) * t;
}

/**
 * Legend of a categorical overlay (M3-01): one hard colour segment per shown category, the first
 * and last names under the bar and all names (in bar order) in the note.
 */
function categoricalLegend(spec: OverlaySpec): LegendModel {
  const colors = spec.categoryColors ?? [];
  const names = spec.categoryNames ?? [];
  const shown: { color: number; name: string }[] = [];
  colors.forEach((c, i) => {
    if (c !== null) shown.push({ color: c, name: names[i] ?? String(i) });
  });
  const css = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
  const stops = shown.flatMap((s, i) => {
    const a = ((i / shown.length) * 100).toFixed(1);
    const b = (((i + 1) / shown.length) * 100).toFixed(1);
    return [`${css(s.color)} ${a}%`, `${css(s.color)} ${b}%`];
  });
  return {
    title: spec.label,
    unitsNote: shown.map((s) => s.name).join(' · '),
    minText: shown[0]?.name ?? '',
    maxText: shown.length > 1 ? (shown.at(-1)?.name ?? '') : '',
    gradient: `linear-gradient(to right, ${stops.join(', ')})`,
  };
}

/**
 * Legend for `spec`: min/max (and mid) in display units, and the ramp gradient. Without `exact` (not
 * in developer mode, M5-56) a log scale, a density of something, reads from few to many.
 */
export function legendModel(spec: OverlaySpec, exact = true): LegendModel {
  if (spec.scale === 'categorical') return categoricalLegend(spec);
  const k = spec.displayScale ?? 1;
  const shown = displayUnits(spec.units);
  const units = shown.length <= 12 ? ` ${shown}` : '';
  const fmt = (v: number): string => `${formatNumber(Number((v * k).toPrecision(4)))}${units}`;
  const stops: string[] = [];
  for (let i = 0; i < LEGEND_STOPS; i++) {
    const t = i / (LEGEND_STOPS - 1);
    stops.push(`${rampCss(spec.ramp, t)} ${(t * 100).toFixed(1)}%`);
  }
  const gradient = `linear-gradient(to right, ${stops.join(', ')})`;
  if (!exact && spec.scale === 'log') {
    return { title: spec.label, minText: 'Few', maxText: 'Many', gradient };
  }
  const mid = overlayValueAt(spec, 0.5);
  const showMid = spec.ramp !== 'viridis' || spec.scale === 'log';
  return {
    title: `${spec.label}${spec.scale === 'log' ? ' (log scale)' : ''}`,
    ...(!units && shown ? { unitsNote: shown } : {}),
    minText: fmt(spec.min),
    maxText: fmt(spec.max),
    ...(showMid && Number.isFinite(overlayT(spec, mid)) ? { midText: fmt(mid) } : {}),
    gradient,
  };
}
