import { describe, expect, it } from 'vitest';
import { TICKS_PER_YEAR } from '../../../src/sim/clock/worldClock';
import { createWeatherModel, resampleClimate, type WeatherParams } from '../../../src/sim/weather';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import { TEST_PARAMS, syntheticPlanet } from './helpers';

/**
 * Seasonal and annual means of the weather track the climate it is driven by. One simulated year
 * at a coarse step (30 s instead of 1 s: 2560 steps) on the n = 16 test grid. Tolerances (the
 * documented contract, docs/ARCHITECTURE.md "Weather"):
 * - annual global precipitation within 3 %, every season within 5 %;
 * - per-cell annual precipitation correlates with the climate (r > 0.8), median ratio 0.8..1.2;
 * - area-mean temperature within 0.5 C per season, mean |cell bias| under 1.5 C annually.
 */
describe('weather tracks the climate over a year', () => {
  it('seasonal and annual averages', () => {
    const params: WeatherParams = { ...TEST_PARAMS, stepTicks: 300 };
    const planet = syntheticPlanet();
    const grid = createPlanetGrid(params.gridN);
    const climate = resampleClimate(planet, params.gridN);
    const m = createWeatherModel({ seed: 'deity', grid, climate, planet, startStep: 0, params });
    const N = grid.cellCount;
    const stepsPerSeason = TICKS_PER_YEAR / params.stepTicks / 4;
    const annualP = new Float64Array(N);
    const annualCP = new Float64Array(N);
    const annualT = new Float64Array(N);
    const annualCT = new Float64Array(N);
    const area = grid.areas;
    for (let s = 0; s < 4; s++) {
      let p = 0;
      let cp = 0;
      let t = 0;
      let ct = 0;
      let a = 0;
      for (let k = 0; k < stepsPerSeason; k++) {
        m.advance();
        for (let c = 0; c < N; c++) {
          const w = area[c] as number;
          const fp = m.fields.precipitation[c] as number;
          const fcp = m.climatePrecip[c] as number;
          const ft = m.fields.temperature[c] as number;
          const fct = m.climateTemperature[c] as number;
          p += w * fp;
          cp += w * fcp;
          t += w * ft;
          ct += w * fct;
          a += w;
          annualP[c] = (annualP[c] as number) + fp;
          annualCP[c] = (annualCP[c] as number) + fcp;
          annualT[c] = (annualT[c] as number) + ft;
          annualCT[c] = (annualCT[c] as number) + fct;
        }
      }
      expect(Math.abs(p / cp - 1)).toBeLessThan(0.05);
      expect(Math.abs((t - ct) / a)).toBeLessThan(0.5);
    }
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let gp = 0;
    let gcp = 0;
    let bias = 0;
    const ratios: number[] = [];
    for (let c = 0; c < N; c++) {
      const x = annualCP[c] as number;
      const y = annualP[c] as number;
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
      gp += (area[c] as number) * y;
      gcp += (area[c] as number) * x;
      ratios.push(y / x);
      bias += Math.abs((annualT[c] as number) - (annualCT[c] as number));
    }
    const r = (N * sxy - sx * sy) / Math.sqrt((N * sxx - sx * sx) * (N * syy - sy * sy));
    ratios.sort((a, b) => a - b);
    const median = ratios[N >> 1] as number;
    const meanAbsBias = bias / N / (4 * stepsPerSeason);
    expect(Math.abs(gp / gcp - 1)).toBeLessThan(0.03);
    expect(r).toBeGreaterThan(0.8);
    expect(median).toBeGreaterThan(0.8);
    expect(median).toBeLessThan(1.2);
    expect(meanAbsBias).toBeLessThan(1.5);
  }, 60_000);
});
