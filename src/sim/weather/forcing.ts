/**
 * Stochastic forcing of the weather (M2-10), a pure function of (seed, time): no state, so the
 * forcing at any step is the same however the steps are batched.
 *
 * - **Background noise**: 2-octave simplex noise on the sphere whose pattern drifts east/west
 *   with the steering wind of its latitude (sampled at the longitude it came from), cross-faded
 *   between independent patterns every `noiseEpoch` (`cos/sin` weights keep the variance), and
 *   normalised to zero mean and unit variance over the planet at every key frame.
 * - **Storms**: discrete systems, one possible spawn per `stormSlot` seconds (hash of seed and
 *   slot index): uniform position on the sphere, lifetime, peak and radius from the hash; they
 *   grow over the first quarter of their life, decay over the second half and drift with the
 *   steering wind of their latitude. Their forcing is a gaussian bump.
 * Key frames every `forcingPeriod` seconds; the model interpolates linearly between two.
 */

import { hash32, hashString, hashToUnit } from '../../shared/rng';
import { createSimplex3, type Noise3 } from '../../world/noise';
import { prevailingWind } from '../../world/planet/climate/wind';
import { type WeatherParams, RAD_PER_SIM_SECOND_PER_MPS } from './params';
import type { WeatherStencils } from './stencils';

/** Eastward angular drift (rad of longitude per sim second) of the steering flow at `lat`. */
export function zonalDrift(lat: number, params: WeatherParams): number {
  const w = [0, 0];
  prevailingWind((lat * 180) / Math.PI, w);
  return (
    ((w[0] as number) * params.steeringFactor * RAD_PER_SIM_SECOND_PER_MPS) /
    Math.max(0.2, Math.cos(lat))
  );
}

/** One active storm at a time. */
export interface StormState {
  /** Unique id: the storm's slot index. */
  readonly id: number;
  /** Center (unit vector) now. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Forcing amplitude now (peak x life envelope). */
  readonly amplitude: number;
  /** Gaussian radius (rad). */
  readonly sigma: number;
  /** Fraction of the lifetime elapsed, in [0, 1). */
  readonly age: number;
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Life envelope: grows over the first quarter, decays over the second half. */
export function stormEnvelope(age: number): number {
  return smooth(0, 0.25, age) * (1 - smooth(0.5, 1, age));
}

/** Storms alive at time `t` (sim seconds since tick 0), in slot order. */
export function activeStorms(seedHash: number, t: number, params: WeatherParams): StormState[] {
  const out: StormState[] = [];
  const s0 = Math.floor((t - params.stormLifeMax - params.stormSlot) / params.stormSlot);
  const s1 = Math.floor(t / params.stormSlot);
  for (let s = s0; s <= s1; s++) {
    if (hashToUnit(seedHash, s, 1) >= params.stormSpawnChance) continue;
    const birth = (s + hashToUnit(seedHash, s, 2)) * params.stormSlot;
    const life =
      params.stormLifeMin +
      hashToUnit(seedHash, s, 3) * (params.stormLifeMax - params.stormLifeMin);
    const age = (t - birth) / life;
    if (age < 0 || age >= 1) continue;
    const lat = Math.asin(2 * hashToUnit(seedHash, s, 4) - 1);
    const lon0 = 2 * Math.PI * hashToUnit(seedHash, s, 5) - Math.PI;
    const peak =
      params.stormPeakMin +
      hashToUnit(seedHash, s, 6) * (params.stormPeakMax - params.stormPeakMin);
    const sigma =
      params.stormSigmaMin +
      hashToUnit(seedHash, s, 7) * (params.stormSigmaMax - params.stormSigmaMin);
    const lon = lon0 + zonalDrift(lat, params) * (t - birth);
    const cl = Math.cos(lat);
    out.push({
      id: s,
      x: cl * Math.sin(lon),
      y: Math.sin(lat),
      z: cl * Math.cos(lon),
      amplitude: peak * stormEnvelope(age),
      sigma,
      age,
    });
  }
  return out;
}

/** Forcing generator over a weather grid. */
export interface WeatherForcing {
  /**
   * Writes the forcing at time `t` (sim seconds): `anomaly` (dimensionless weather anomaly the
   * model relaxes toward) and `temperature` (C), linear between the key frames around `t`.
   */
  sample(t: number, anomaly: Float32Array, temperature: Float32Array): void;
}

interface KeyFrame {
  time: number;
  anomaly: Float32Array;
  temperature: Float32Array;
}

export function createWeatherForcing(
  seed: number | string,
  centers: Float64Array,
  areas: Float64Array,
  st: WeatherStencils,
  land: Float32Array,
  params: WeatherParams,
): WeatherForcing {
  const seedHash = typeof seed === 'string' ? hashString(seed) : seed >>> 0;
  const N = st.cellCount;
  const noise: Noise3 = createSimplex3(hash32(seedHash, 0x77ea));
  const drift = new Float64Array(N);
  for (let c = 0; c < N; c++) drift[c] = zonalDrift(st.lat[c] as number, params);
  let totalArea = 0;
  for (let c = 0; c < N; c++) totalArea += areas[c] as number;
  const scratch = new Float64Array(N);

  /** Unit-variance drifting noise of pattern `epoch` (`channel` 0 anomaly, 1 temperature). */
  const pattern = (
    epoch: number,
    channel: number,
    t: number,
    out: Float64Array,
    w: number,
  ): void => {
    const f = params.noiseFrequency;
    const ox = (hashToUnit(seedHash, epoch, channel, 11) - 0.5) * 2000;
    const oy = (hashToUnit(seedHash, epoch, channel, 12) - 0.5) * 2000;
    const oz = (hashToUnit(seedHash, epoch, channel, 13) - 0.5) * 2000;
    for (let c = 0; c < N; c++) {
      const th = (drift[c] as number) * t;
      const cs = Math.cos(th);
      const sn = Math.sin(th);
      const x = centers[3 * c] as number;
      const y = centers[3 * c + 1] as number;
      const z = centers[3 * c + 2] as number;
      const xr = x * cs - z * sn;
      const zr = z * cs + x * sn;
      const v =
        noise(xr * f + ox, y * f + oy, zr * f + oz) +
        0.5 * noise(xr * 2 * f - oy, y * 2 * f + oz, zr * 2 * f + ox);
      out[c] = (out[c] as number) + w * v;
    }
  };

  const normalise = (v: Float64Array): void => {
    let m = 0;
    for (let c = 0; c < N; c++) m += (areas[c] as number) * (v[c] as number);
    m /= totalArea;
    let s2 = 0;
    for (let c = 0; c < N; c++) {
      const d = (v[c] as number) - m;
      s2 += (areas[c] as number) * d * d;
    }
    const inv = 1 / Math.sqrt(s2 / totalArea || 1);
    for (let c = 0; c < N; c++) v[c] = ((v[c] as number) - m) * inv;
  };

  const noiseField = (t: number, channel: number): void => {
    scratch.fill(0);
    const e = Math.floor(t / params.noiseEpoch);
    const s = t / params.noiseEpoch - e;
    pattern(e, channel, t, scratch, Math.cos((Math.PI / 2) * s));
    pattern(e + 1, channel, t, scratch, Math.sin((Math.PI / 2) * s));
    normalise(scratch);
  };

  const build = (t: number): KeyFrame => {
    const anomaly = new Float32Array(N);
    const temperature = new Float32Array(N);
    noiseField(t, 0);
    for (let c = 0; c < N; c++) anomaly[c] = params.noiseAmplitude * (scratch[c] as number);
    for (const storm of activeStorms(seedHash, t, params)) {
      const cut = Math.cos(3 * storm.sigma);
      const k = 1 / (2 * storm.sigma * storm.sigma);
      for (let c = 0; c < N; c++) {
        const d =
          (centers[3 * c] as number) * storm.x +
          (centers[3 * c + 1] as number) * storm.y +
          (centers[3 * c + 2] as number) * storm.z;
        if (d < cut) continue;
        const a2 = 2 * (1 - d); // chord^2 ~ angle^2
        anomaly[c] = (anomaly[c] as number) + storm.amplitude * Math.exp(-a2 * k);
      }
    }
    noiseField(t, 1);
    for (let c = 0; c < N; c++) {
      const l = land[c] as number;
      const sd =
        params.temperatureNoiseOcean +
        l * (params.temperatureNoiseLand - params.temperatureNoiseOcean);
      temperature[c] = sd * (scratch[c] as number);
    }
    return { time: t, anomaly, temperature };
  };

  let k0: KeyFrame | null = null;
  let k1: KeyFrame | null = null;
  const P = params.forcingPeriod;
  return {
    sample(t, anomaly, temperature) {
      const t0 = Math.floor(t / P) * P;
      const t1 = t0 + P;
      if (!k0 || k0.time !== t0) {
        k0 = k1 && k1.time === t0 ? k1 : build(t0);
      }
      if (!k1 || k1.time !== t1) k1 = build(t1);
      const w = (t - t0) / P;
      const a0 = k0.anomaly;
      const a1 = k1.anomaly;
      const b0 = k0.temperature;
      const b1 = k1.temperature;
      for (let c = 0; c < N; c++) {
        anomaly[c] = (a0[c] as number) + w * ((a1[c] as number) - (a0[c] as number));
        temperature[c] = (b0[c] as number) + w * ((b1[c] as number) - (b0[c] as number));
      }
    },
  };
}
