import { describe, expect, it } from 'vitest';
import { cloudDensity } from '../../src/render/cloudField';
import { CLOUD_FADE_FAR, CLOUD_FADE_NEAR, cloudFade } from '../../src/render/clouds';
import {
  PRECIP_FULL_MM,
  precipitationIntensity,
  precipitationVisibility,
} from '../../src/render/precipitation';

describe('cloud layer', () => {
  it('fades out as the camera comes close', () => {
    expect(cloudFade(1.05)).toBe(0);
    expect(cloudFade(CLOUD_FADE_NEAR)).toBe(0);
    expect(cloudFade(CLOUD_FADE_FAR)).toBe(1);
    expect(cloudFade(3)).toBe(1);
    expect(cloudFade(1.3)).toBeGreaterThan(cloudFade(1.2));
  });

  it('covers about `cover` of the area for uniform detail noise', () => {
    for (const cover of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      let s = 0;
      const n = 1000;
      for (let k = 0; k < n; k++) s += cloudDensity(cover, (k + 0.5) / n);
      expect(s / n).toBeCloseTo(cover, 1);
    }
    expect(cloudDensity(0, 0.5)).toBe(0);
    expect(cloudDensity(1, 0.5)).toBe(1);
  });
});

describe('precipitation effect', () => {
  it('shows only close to the ground, complementary to the clouds', () => {
    expect(precipitationVisibility(1.05)).toBe(1);
    expect(precipitationVisibility(2)).toBe(0);
    for (const d of [1.1, 1.2, 1.3, 1.5]) {
      expect(precipitationVisibility(d) + cloudFade(d)).toBeCloseTo(1, 9);
    }
  });

  it('ramps intensity with the rate above the visible threshold', () => {
    expect(precipitationIntensity(0)).toBe(0);
    expect(precipitationIntensity(1)).toBe(0);
    expect(precipitationIntensity(Number.NaN)).toBe(0);
    expect(precipitationIntensity(5)).toBeGreaterThan(0);
    expect(precipitationIntensity(10)).toBeGreaterThan(precipitationIntensity(5));
    expect(precipitationIntensity(PRECIP_FULL_MM)).toBe(1);
    expect(precipitationIntensity(200)).toBe(1);
  });
});
