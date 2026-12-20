/**
 * Per-cell coast classification (M3-02): a pure rule on a shore cell's slope, wave exposure,
 * temperature and river mouth. Tested on synthetic inputs. See docs/ARCHITECTURE.md, "Coasts".
 */

import { CoastType, DEFAULT_COAST_PARAMS, type CoastParams } from './params';

/** What the rule reads at one coastal land cell. */
export interface CoastInputs {
  /** Coastal slope, rise over run (dimensionless). */
  readonly slope: number;
  /** Wave exposure in [0, 1] (open fetch along the prevailing wind + openness). */
  readonly exposure: number;
  /** Annual mean temperature, C. */
  readonly meanC: number;
  /** Coldest season temperature, C. */
  readonly coldestC: number;
  /**
   * Discharge (km^2-equivalent) of a river mouth on or next to the cell (largest), 0 if none.
   */
  readonly mouthDischarge: number;
}

/**
 * The coast class, first match wins:
 * 1. **marsh / delta** at a river mouth with discharge >= `deltaMinDischarge` unless the coast
 *    is a cliff by slope alone (rivers cut gorges through cliffs instead);
 * 2. **cliff**: slope >= `cliffSlope`, or >= `exposedCliffSlope` where exposure >= `cliffExposure`
 *    (wave-cut cliffs);
 * 3. **marsh**: sheltered (exposure < `marshMaxExposure`), flat (slope < `marshMaxSlope`), not
 *    frozen (mean > `marshMinC`): salt marshes, mangroves, mud flats;
 * 4. **coral shallows**: mean >= `coralMeanC` and coldest season >= `coralColdestC`;
 * 5. **rocky**: slope >= `rockySlope`, or >= `exposedRockySlope` where exposure >= `rockyExposure`,
 *    or ice-scoured (mean < `coldRockyC` and slope >= `coldRockySlope`);
 * 6. otherwise **beach**.
 */
export function classifyCoast(i: CoastInputs, p: CoastParams = DEFAULT_COAST_PARAMS): CoastType {
  const steep = i.slope >= p.cliffSlope;
  if (i.mouthDischarge >= p.deltaMinDischarge && !steep) return CoastType.Marsh;
  if (steep || (i.slope >= p.exposedCliffSlope && i.exposure >= p.cliffExposure)) {
    return CoastType.Cliff;
  }
  if (i.exposure < p.marshMaxExposure && i.slope < p.marshMaxSlope && i.meanC > p.marshMinC) {
    return CoastType.Marsh;
  }
  if (i.meanC >= p.coralMeanC && i.coldestC >= p.coralColdestC) return CoastType.Coral;
  if (
    i.slope >= p.rockySlope ||
    (i.slope >= p.exposedRockySlope && i.exposure >= p.rockyExposure) ||
    (i.meanC < p.coldRockyC && i.slope >= p.coldRockySlope)
  ) {
    return CoastType.Rocky;
  }
  return CoastType.Beach;
}

/**
 * Priority of a class when an ocean shore cell takes the class of its land neighbours (ties of
 * the vote): marsh / delta > cliff > coral > rocky > beach.
 */
export const COAST_PRIORITY: readonly number[] = [0, 1, 4, 2, 5, 3];
