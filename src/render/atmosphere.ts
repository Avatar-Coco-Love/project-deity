/**
 * Lighting and atmosphere model (M1-09, visual only): sunlight, ambient and sky/haze colours as
 * functions of the local sun elevation, and the haze amount along a view ray (the sun direction
 * itself comes from the world clock, M2-08). Pure TypeScript (no three.js) so the curves are
 * unit-tested; {@link ATMOSPHERE_GLSL} is the shader mirror built from the same constants (keep
 * the two in step). Colours are linear RGB. See docs/ARCHITECTURE.md, "Water and atmosphere".
 */

/** Linear-RGB triple. */
export type Rgb = readonly [number, number, number];

/** Direct sunlight at noon and at sunset (linear RGB, intensity included). */
export const SUN_NOON: Rgb = [1.15, 1.1, 1.0];
export const SUN_SET: Rgb = [1.1, 0.5, 0.22];
/** Sun elevation (sine) over which direct light fades in at the terminator (sun disc rising). */
export const SUN_RISE_START = -0.04;
export const SUN_RISE_END = 0.08;
/** Sun elevation (sine) below which sunlight is reddened (fully at the horizon). */
export const SUN_WARM_END = 0.35;
/** Sky (ambient) light by day and by night: night stays dim and cool, but readable. */
export const AMBIENT_DAY: Rgb = [0.3, 0.34, 0.4];
export const AMBIENT_NIGHT: Rgb = [0.045, 0.06, 0.11];
/** Sun elevation band over which ambient light goes from night to day (twilight). */
export const AMBIENT_NIGHT_END = -0.25;
export const AMBIENT_DAY_START = 0.2;
/** Atmosphere colour (haze, rim glow, water reflections) by day, at sunset and by night. */
export const SKY_DAY: Rgb = [0.24, 0.45, 0.95];
export const SKY_SUNSET: Rgb = [0.95, 0.38, 0.12];
export const SKY_NIGHT: Rgb = [0.012, 0.018, 0.045];
/** Width (in sun-elevation sine) and strength of the sunset band around the terminator. */
export const SUNSET_WIDTH = 0.12;
export const SUNSET_STRENGTH = 0.4;
/** Sun elevation band over which the sky goes from night to day. */
export const SKY_NIGHT_END = -0.3;
export const SKY_DAY_START = 0.25;
/**
 * Haze along a view ray: `1 - exp(-HAZE_DENSITY / (mu + HAZE_BIAS))`, `mu` = cosine between the
 * ray (reversed) and the local up. ~3% looking straight down, ~45% at grazing angles: the planet's
 * limb glows, close-ups (looking down) stay clear.
 */
export const HAZE_DENSITY = 0.03;
export const HAZE_BIAS = 0.04;
/** Haze multiplier while a data overlay is shown (keep the overlay's colours readable). */
export const OVERLAY_HAZE = 0.3;
/** Atmosphere rim above the planet: thickness (radii), glow falloff exponent and brightness. */
export const ATMOSPHERE_HEIGHT = 0.06;
export const ATMOSPHERE_FALLOFF = 2.2;
export const ATMOSPHERE_GLOW = 0.9;
/** Background (space) colour, linear RGB of sRGB #0b0d17. */
export const SPACE_COLOR: Rgb = [0.0033, 0.004, 0.0086];
/** Overlay lighting: a headlight (ambient + diffuse toward the camera), independent of the sun. */
export const OVERLAY_AMBIENT = 0.55;
export const OVERLAY_DIFFUSE = 0.5;

/**
 * Aerial perspective (M3-06, ground view): haze along the ray from the camera to a point, as the
 * optical depth of an exponential atmosphere, `AERIAL_DENSITY_PER_M` per metre at sea level with
 * scale height `AERIAL_SCALE_HEIGHT_M` (stylized: about 43% haze at 1 km near the ground, so
 * ridges a few kilometres away fade into the sky). The orbit model above ({@link hazeAmount}) is
 * blended into it by the ground weight ({@link aerialWeight}).
 */
export const AERIAL_DENSITY_PER_M = 1 / 1800;
export const AERIAL_SCALE_HEIGHT_M = 250;
/**
 * Camera range (planet radii) below which the ground sky and aerial haze are full, and above
 * which the orbit look is unchanged (1.07R and above: as before M3-06).
 */
export const AERIAL_FULL_RANGE = 0.02;
export const AERIAL_NONE_RANGE = 0.07;
/** Ground sky (M3-06): zenith and horizon as multiples of {@link skyColor} and of its luminance. */
export const SKY_ZENITH_SCALE = 0.8;
export const SKY_HORIZON_SCALE = 0.55;
export const SKY_HORIZON_WHITE = 0.55;
/** Exponent of the horizon brightening (larger = thinner band). */
export const SKY_HORIZON_POWER = 4;
/** Sun glare (forward scattering) around the sun: broad and tight lobes (exponent, strength). */
export const GLARE_WIDE: readonly [number, number] = [6, 0.25];
export const GLARE_TIGHT: readonly [number, number] = [48, 0.55];
/**
 * Sun disc in the ground sky (sky pass only): cosines of its soft edge and its brightness. Both
 * cosines round to 1 in 16-bit floats: compare them with a highp cosine only.
 */
export const SUN_DISC_COS_OUTER = 0.99985;
export const SUN_DISC_COS_INNER = 0.99993;
export const SUN_DISC_BRIGHTNESS = 12;
/** Strength of the sunset glow toward the sun near the horizon. */
export const SUNSET_GLOW = 0.8;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

const mix = (a: Rgb, b: Rgb, t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Direct sunlight colour at a surface point whose up vector makes `cosSun` with the sun. */
export function sunlightColor(cosSun: number): [number, number, number] {
  const day = smoothstep(SUN_RISE_START, SUN_RISE_END, cosSun);
  const warm = 1 - smoothstep(0, SUN_WARM_END, cosSun);
  const c = mix(SUN_NOON, SUN_SET, warm);
  return [c[0] * day, c[1] * day, c[2] * day];
}

/** Ambient (sky) light colour at sun elevation `cosSun`. */
export function ambientColor(cosSun: number): [number, number, number] {
  return mix(AMBIENT_NIGHT, AMBIENT_DAY, smoothstep(AMBIENT_NIGHT_END, AMBIENT_DAY_START, cosSun));
}

/** Atmosphere colour (haze, rim, reflected sky) at sun elevation `cosSun`. */
export function skyColor(cosSun: number): [number, number, number] {
  const base = mix(SKY_NIGHT, SKY_DAY, smoothstep(SKY_NIGHT_END, SKY_DAY_START, cosSun));
  const s = Math.exp(-((cosSun / SUNSET_WIDTH) ** 2));
  const k = s * SUNSET_STRENGTH;
  return [base[0] + SKY_SUNSET[0] * k, base[1] + SKY_SUNSET[1] * k, base[2] + SKY_SUNSET[2] * k];
}

/** Haze fraction in [0, 1) for a view ray meeting the surface at cosine `mu` to the local up. */
export function hazeAmount(mu: number): number {
  return 1 - Math.exp(-HAZE_DENSITY / (Math.max(0, mu) + HAZE_BIAS));
}

/** Rim glow in [0, 1] for a sky ray passing `height` (radii) above the surface at its lowest. */
export function atmosphereGlow(height: number): number {
  const x = Math.min(1, Math.max(0, height / ATMOSPHERE_HEIGHT));
  return (1 - x) ** ATMOSPHERE_FALLOFF;
}

/**
 * Weight of the ground sky and aerial haze for a camera whose range to its target is `range`
 * planet radii: 1 below {@link AERIAL_FULL_RANGE}, 0 above {@link AERIAL_NONE_RANGE}.
 */
export function aerialWeight(range: number): number {
  return 1 - smoothstep(AERIAL_FULL_RANGE, AERIAL_NONE_RANGE, range);
}

/**
 * Optical depth from a camera `hCam` metres above sea level to a point `hPoint` metres high,
 * `dist` metres away: the integral of `AERIAL_DENSITY_PER_M * exp(-h / H)` along the straight
 * segment (exact for a flat exponential atmosphere; the planet's curvature is ignored).
 */
export function aerialDepth(hCam: number, hPoint: number, dist: number): number {
  const H = AERIAL_SCALE_HEIGHT_M;
  const a = Math.max(0, hCam);
  const b = Math.max(0, hPoint);
  const x = (b - a) / H;
  const e =
    Math.abs(x) < 1e-3 ? Math.exp(-a / H) * (1 - x / 2) : (Math.exp(-a / H) - Math.exp(-b / H)) / x;
  return AERIAL_DENSITY_PER_M * dist * e;
}

/** Haze fraction for {@link aerialDepth}. */
export function aerialHaze(hCam: number, hPoint: number, dist: number): number {
  return 1 - Math.exp(-aerialDepth(hCam, hPoint, dist));
}

/**
 * Sky colour seen from the ground (M3-06) along a ray with elevation sine `e` (clamped to >= 0:
 * below the horizon the haze takes the horizon colour) and cosine `mu` to the sun, for a sun
 * elevation sine `cosSun` at the camera: a zenith-to-horizon gradient of {@link skyColor}, a
 * sunset glow toward a low sun and forward-scattering glare around it (no sun disc).
 */
export function groundSkyColor(e: number, mu: number, cosSun: number): [number, number, number] {
  const base = skyColor(cosSun);
  const luma = 0.3 * base[0] + 0.4 * base[1] + 0.3 * base[2];
  const t = (1 - Math.max(0, e)) ** SKY_HORIZON_POWER;
  const m = Math.max(0, mu);
  const sun = sunlightColor(cosSun);
  const glare = GLARE_WIDE[1] * m ** GLARE_WIDE[0] + GLARE_TIGHT[1] * m ** GLARE_TIGHT[0];
  const set = Math.exp(-((cosSun / SUNSET_WIDTH) ** 2)) * SUNSET_GLOW * m ** 3 * t;
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const zen = (base[i] as number) * SKY_ZENITH_SCALE;
    const hor = (base[i] as number) * SKY_HORIZON_SCALE + luma * SKY_HORIZON_WHITE;
    out[i] = zen + (hor - zen) * t + (sun[i] as number) * glare + (SKY_SUNSET[i] as number) * set;
  }
  return out;
}

const f = (v: number): string => {
  const s = String(v);
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};
const v3 = (c: Rgb): string => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;

/**
 * GLSL mirror of the functions above (declares `uniform highp vec3 uSunDir` and `uniform float
 * uGround`, the {@link aerialWeight} of the camera, M3-06): `sunlightColor`, `ambientColor`,
 * `skyColor`, `hazeAmount`, `atmosphereGlow`, `aerialDepth`, `groundSky`, and
 * `applyHaze(col, worldPos, R, metresPerUnit, orbitSky, orbitHaze)`, the haze every surface
 * shader ends with: the orbit haze toward `orbitSky`, blended by `uGround` into the aerial haze
 * toward the ground sky along the view ray. Colour maths in mediump; the ray, the sun direction and
 * their cosine in highp (16-bit floats step by 0.0005 just below 1, wider than the sun disc's edge
 * and visible in the tight glare lobe).
 */
export const ATMOSPHERE_GLSL = /* glsl */ `
uniform highp vec3 uSunDir;
uniform float uGround;
mediump vec3 sunlightColor(mediump float cosSun) {
  mediump float day = smoothstep(${f(SUN_RISE_START)}, ${f(SUN_RISE_END)}, cosSun);
  mediump float warm = 1.0 - smoothstep(0.0, ${f(SUN_WARM_END)}, cosSun);
  return mix(${v3(SUN_NOON)}, ${v3(SUN_SET)}, warm) * day;
}
mediump vec3 ambientColor(mediump float cosSun) {
  return mix(${v3(AMBIENT_NIGHT)}, ${v3(AMBIENT_DAY)},
    smoothstep(${f(AMBIENT_NIGHT_END)}, ${f(AMBIENT_DAY_START)}, cosSun));
}
mediump vec3 skyColor(mediump float cosSun) {
  mediump vec3 base = mix(${v3(SKY_NIGHT)}, ${v3(SKY_DAY)},
    smoothstep(${f(SKY_NIGHT_END)}, ${f(SKY_DAY_START)}, cosSun));
  mediump float k = cosSun / ${f(SUNSET_WIDTH)};
  return base + ${v3(SKY_SUNSET)} * (exp(-k * k) * ${f(SUNSET_STRENGTH)});
}
mediump float hazeAmount(mediump float mu) {
  return 1.0 - exp(-${f(HAZE_DENSITY)} / (max(mu, 0.0) + ${f(HAZE_BIAS)}));
}
mediump float atmosphereGlow(mediump float height) {
  mediump float x = clamp(height / ${f(ATMOSPHERE_HEIGHT)}, 0.0, 1.0);
  return pow(1.0 - x, ${f(ATMOSPHERE_FALLOFF)});
}
highp float aerialDepth(highp float hCam, highp float hPoint, highp float dist) {
  highp float a = max(hCam, 0.0);
  highp float b = max(hPoint, 0.0);
  highp float x = (b - a) * ${f(1 / AERIAL_SCALE_HEIGHT_M)};
  highp float ea = exp(-a * ${f(1 / AERIAL_SCALE_HEIGHT_M)});
  highp float e = abs(x) < 1e-3 ? ea * (1.0 - 0.5 * x) : (ea - exp(-b * ${f(1 / AERIAL_SCALE_HEIGHT_M)})) / x;
  return ${f(AERIAL_DENSITY_PER_M)} * dist * e;
}
mediump vec3 groundSky(highp vec3 rd, mediump vec3 up) {
  mediump float cs = dot(up, uSunDir);
  mediump vec3 base = skyColor(cs);
  mediump float luma = dot(base, vec3(0.3, 0.4, 0.3));
  mediump float t = pow(1.0 - max(dot(rd, up), 0.0), ${f(SKY_HORIZON_POWER)});
  highp float m = max(dot(rd, uSunDir), 0.0);
  mediump vec3 zen = base * ${f(SKY_ZENITH_SCALE)};
  mediump vec3 hor = base * ${f(SKY_HORIZON_SCALE)} + luma * ${f(SKY_HORIZON_WHITE)};
  mediump float glare = ${f(GLARE_WIDE[1])} * pow(m, ${f(GLARE_WIDE[0])}) + ${f(GLARE_TIGHT[1])} * pow(m, ${f(GLARE_TIGHT[0])});
  mediump float k = cs / ${f(SUNSET_WIDTH)};
  mediump float set = exp(-k * k) * ${f(SUNSET_GLOW)} * m * m * m * t;
  return mix(zen, hor, t) + sunlightColor(cs) * glare + ${v3(SKY_SUNSET)} * set;
}
// Haze at the end of a surface shader (M3-06): the orbit haze (amount orbitHaze toward orbitSky)
// blended by uGround into the aerial haze toward the ground sky along the view ray.
mediump vec3 applyHaze(mediump vec3 col, highp vec3 worldPos, highp float R, highp float mPerUnit,
    mediump vec3 orbitSky, mediump float orbitHaze) {
  mediump vec3 hazeCol = orbitSky;
  mediump float amount = orbitHaze;
  if (uGround > 0.0) {
    highp vec3 toP = worldPos - cameraPosition;
    highp float dist = length(toP);
    highp vec3 camUp = normalize(cameraPosition);
    highp float hCam = (length(cameraPosition) - R) * mPerUnit;
    highp float hP = (length(worldPos) - R) * mPerUnit;
    mediump float aer = 1.0 - exp(-aerialDepth(hCam, hP, dist * mPerUnit));
    amount = mix(orbitHaze, aer, uGround);
    hazeCol = mix(orbitSky, groundSky(toP / dist, camUp), uGround);
  }
  return mix(col, hazeCol, amount);
}
`;

/** GLSL float literal / vec3 helpers for the other shader modules. */
export const glslFloat = f;
export const glslVec3 = v3;
