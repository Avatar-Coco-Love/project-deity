import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  createPlanetUniforms,
  createSkyMesh,
  createTerrainMaterial,
  placeViewQuad,
  skyQuadHalfSize,
  updateSkyCamera,
} from '../../src/render/planetMaterials';
import {
  ATMOSPHERE_HEIGHT,
  SUN_DISC_COS_INNER,
  SUN_DISC_COS_OUTER,
} from '../../src/render/atmosphere';
import { chunkMeshToGeometry } from '../../src/render/planetMesh';
import { seasonBlendWeights, seasonTrendWeights } from '../../src/shared/solar';
import { TEMPERATURE_SCALE, buildChunkMesh, skirtDrops } from '../../src/world/faceMesh';
import { riverCover } from '../../src/world/planetTerrain';
import { lakeShare, riverShare } from '../../src/world/waterFlow';
import { NO_CLIMATE_TEMPERATURE } from '../../src/world/terrainChunk';

describe('planet materials', () => {
  it('sky quad covers the silhouette of the atmosphere (tangent cone through the centre)', () => {
    // Camera at distance 2 from a unit sphere: tangent half-angle 30 deg, radius 2 tan 30.
    expect(skyQuadHalfSize(2, 1)).toBeCloseTo(1.02 * 2 * Math.tan(Math.PI / 6), 12);
    expect(skyQuadHalfSize(1, 1)).toBe(Infinity);
    expect(skyQuadHalfSize(6, 1.06)).toBeLessThan(skyQuadHalfSize(1.07, 1.06));
  });

  it('shares one uniform set: the sun is normalized, the overlay flag toggles', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 3 });
    expect(u.values.uSunDir.value.toArray()).toEqual([0, 0, 1]);
    u.setSunDirection({ x: 2, y: 0, z: 0 });
    expect(u.values.uSunDir.value.toArray()).toEqual([1, 0, 0]);
    u.setOverlay(true);
    expect(u.values.uOverlay.value).toBe(1);
    const terrain = createTerrainMaterial(u);
    const sky = createSkyMesh(u);
    // Every shared uniform is the same object (M3-05 adds the per-material `uPlantsHere`).
    for (const [name, value] of Object.entries(u.values)) {
      expect((terrain.uniforms as Record<string, unknown>)[name]).toBe(value);
    }
    expect(terrain.uniforms.uPlantsHere?.value).toBe(0);
    const plants = createTerrainMaterial(u, true);
    expect(plants.uniforms.uPlantsHere?.value).toBe(1);
    expect(plants.uniforms.uSunDir).toBe(u.values.uSunDir);
    expect(plants.vertexShader).toBe(terrain.vertexShader);
    expect(plants.fragmentShader).toBe(terrain.fragmentShader);
    expect((sky.material as THREE.ShaderMaterial).uniforms).toBe(u.values);
    expect(terrain.vertexColors).toBe(true);
    expect(sky.geometry.index?.count).toBe(6); // 2 triangles, 1 draw call
    expect(sky.frustumCulled).toBe(false);
  });

  it('computes the sun disc in highp: its edge vanishes in 16-bit floats (M3-06)', () => {
    // The spacing of 16-bit floats just below 1 is 2^-11: both edge cosines round to 1.
    const fp16 = (v: number): number => Math.round(v * 2048) / 2048;
    expect(fp16(SUN_DISC_COS_OUTER)).toBe(1);
    expect(fp16(SUN_DISC_COS_INNER)).toBe(1);
    const sky = createSkyMesh(createPlanetUniforms(1, { x: 0, y: 0, z: 1 }));
    const { vertexShader, fragmentShader } = sky.material as THREE.ShaderMaterial;
    // Every input of the cosine: the ray (from a highp varying) and the sun direction.
    expect(vertexShader).toContain('varying highp vec3 vWorld;');
    expect(fragmentShader).toContain('varying highp vec3 vWorld;');
    expect(fragmentShader).toContain('uniform highp vec3 uSunDir;');
    expect(fragmentShader).toContain('highp vec3 rd = normalize(vWorld - cameraPosition);');
    expect(fragmentShader).toContain('highp float mu = dot(rd, uSunDir);');
    expect(fragmentShader).toContain(
      `smoothstep(${SUN_DISC_COS_OUTER}, ${SUN_DISC_COS_INNER}, mu)`,
    );
    // The glare lobes and the ray handed to them by the haze of every surface shader.
    expect(fragmentShader).toContain('mediump vec3 groundSky(highp vec3 rd,');
    expect(fragmentShader).toContain('highp float m = max(dot(rd, uSunDir), 0.0);');
    expect(fragmentShader).toContain('highp vec3 toP = worldPos - cameraPosition;');
    expect(fragmentShader).not.toMatch(/mediump float \w+ = (max\()?dot\(rd, uSunDir\)/);
  });

  it('orients the sky quad to the camera and sizes it to the rim', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
    camera.position.set(0, 0, 3);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    updateSkyCamera(u, camera);
    const half = skyQuadHalfSize(3, 1 + ATMOSPHERE_HEIGHT);
    expect(u.values.uSkyRight.value.x).toBeCloseTo(half, 9);
    expect(u.values.uSkyUp.value.y).toBeCloseTo(half, 9);
    expect(u.values.uSkyRight.value.z).toBeCloseTo(0, 9);
  });

  it('covers the whole view for a tilted or low camera (M3-06 ground sky)', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    // Orbit: centre at the origin (unchanged).
    const orbitCam = new THREE.PerspectiveCamera(50, 1.5, 0.1, 10);
    orbitCam.position.set(0, 0, 3);
    orbitCam.lookAt(0, 0, 0);
    orbitCam.updateMatrixWorld();
    updateSkyCamera(u, orbitCam);
    expect(u.values.uSkyCenter.value.length()).toBe(0);
    // Ground view: 20 m up, looking at the horizon.
    for (const [cam, aspect] of [
      [new THREE.PerspectiveCamera(50, 1.6, 0.001, 1), 1.6],
      [new THREE.PerspectiveCamera(92, 0.46, 0.001, 1), 0.46],
    ] as const) {
      cam.position.set(0, 0, 1.003);
      cam.up.set(0, 0, 1);
      cam.lookAt(0, 1, 0.9);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();
      const full = placeViewQuad(
        cam,
        1.06,
        u.values.uSkyCenter.value,
        u.values.uSkyRight.value,
        u.values.uSkyUp.value,
      );
      expect(full).toBe(true);
      // The quad's corners project outside the screen: every pixel is covered.
      const c = u.values.uSkyCenter.value;
      for (const [sx, sy] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const) {
        const p = c
          .clone()
          .addScaledVector(u.values.uSkyRight.value, sx)
          .addScaledVector(u.values.uSkyUp.value, sy)
          .project(cam);
        expect(Math.abs(p.x)).toBeGreaterThan(1);
        expect(Math.abs(p.y)).toBeGreaterThan(1);
        expect(Math.abs(p.x)).toBeLessThan(1.1);
      }
      expect(aspect).toBeGreaterThan(0);
    }
  });

  it('sets the season blend weights (scaled for hundredths of a degree)', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    for (const f of [0, 0.3, 0.55, 0.9]) {
      u.setYearFraction(f);
      const w = Array.from(seasonBlendWeights(f)).map((x) => x / TEMPERATURE_SCALE);
      const t = Array.from(seasonTrendWeights(f)).map((x) => x / TEMPERATURE_SCALE);
      u.values.uSeasonW.value
        .toArray()
        .forEach((x, k) => expect(x).toBeCloseTo(w[k] as number, 12));
      u.values.uSeasonTrendW.value
        .toArray()
        .forEach((x, k) => expect(x).toBeCloseTo(t[k] as number, 12));
    }
    expect(createTerrainMaterial(u).vertexShader).toContain('attribute vec4 seasonT;');
  });

  it('every chunk geometry carries seasonal temperatures (no-climate default when absent)', () => {
    const id = { face: 0, lod: 0, x: 0, y: 0 } as const;
    const plain = chunkMeshToGeometry(buildChunkMesh(id, { resolution: 3 }));
    const attr = plain.getAttribute('seasonT');
    expect(attr.itemSize).toBe(4);
    expect(attr.count).toBe(9);
    expect(attr.getX(0)).toBe(NO_CLIMATE_TEMPERATURE * TEMPERATURE_SCALE);
    const mesh = buildChunkMesh(id, {
      resolution: 3,
      temperatureFn: (_x, _y, _z, out, o) => out.fill(-3.5, o, o + 4),
    });
    expect(chunkMeshToGeometry(mesh).getAttribute('seasonT').array).toBe(mesh.temperatures);
  });

  it('every chunk geometry carries the water attribute (level 0 = sea only when absent, M2-09)', () => {
    const id = { face: 0, lod: 0, x: 0, y: 0 } as const;
    const plain = chunkMeshToGeometry(buildChunkMesh(id, { resolution: 3 })).getAttribute('water');
    expect(plain.itemSize).toBe(2);
    expect(plain.count).toBe(9);
    expect(Array.from(plain.array as Float32Array).every((v) => v === 0)).toBe(true);
    const mesh = buildChunkMesh(id, {
      resolution: 3,
      waterFn: (_x, _y, _z, out, o) => out.fill(0.01, o, o + 2),
    });
    expect(chunkMeshToGeometry(mesh).getAttribute('water').array).toBe(mesh.water);
  });

  it('draws lakes and rivers in the terrain shader, with a river-rise hook for weather', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    expect(u.values.uRiverRise.value).toBe(0);
    u.setRiverRise(6.371);
    expect(u.values.uRiverRise.value).toBeCloseTo(0.001, 12);
    u.setRiverRise(Number.NaN);
    expect(u.values.uRiverRise.value).toBe(0);
    const m = createTerrainMaterial(u);
    expect(m.vertexShader).toContain('attribute vec2 water;');
    expect(m.fragmentShader).toContain('freshIceCover(vClimate.x, local ? vFlow : 1.0)');
  });

  it('tests lake water by the interpolated signed depth, as world/faceMesh vertexWaterDepth (M3-20)', () => {
    const m = createTerrainMaterial(createPlanetUniforms(1, { x: 0, y: 0, z: 1 }));
    // Per vertex: R + level - |p| (the mirror), linear across the triangle.
    expect(m.vertexShader).toContain('vWaterDepth = uPlanetRadius + vWaterLevel - r;');
    expect(m.vertexShader).toMatch(/float r = length\(wp\.xyz\);[^]*vWaterDepth =/);
    // Per fragment: its sign, never the radius against the sphere R + level (coarse triangles
    // sag below it and flooded dry land with a cell grid).
    // M3-11: on a skirt the interpolated drop is subtracted (the depth at the chunk edge), on the
    // grid it is 0 (faceMesh drawnLocalWaterAt / drawnWaterWithSkirtAt mirror both).
    expect(m.fragmentShader).toContain('highp float waterDepth = vWaterDepth - vSkirt;');
    expect(m.fragmentShader).toContain('bool local = vWaterLevel > 0.0 && waterDepth > 0.0;');
    expect(m.fragmentShader).toContain('highp float localR = fragR + waterDepth;');
    expect(m.fragmentShader).not.toContain('uPlanetRadius + vWaterLevel');
  });

  it('every chunk geometry carries the ribbon (M3-10) and the skirt drop on the skirt vertices', () => {
    const id = { face: 0, lod: 0, x: 0, y: 0 } as const;
    const plain = chunkMeshToGeometry(buildChunkMesh(id, { resolution: 3, skirtDepth: 0.01 }));
    const ribbon = plain.getAttribute('ribbon');
    expect(ribbon.itemSize).toBe(2);
    expect(ribbon.normalized).toBe(true);
    expect(Array.from(ribbon.array as Uint8Array).every((v) => v === 0)).toBe(true);
    // M3-11: the drop below the edge vertex (world units), 0 on the grid.
    const skirt = Array.from(plain.getAttribute('skirt').array as Float32Array);
    expect(skirt).toHaveLength(9 + 12);
    expect(skirt.slice(0, 9).every((v) => v === 0)).toBe(true);
    for (const v of skirt.slice(9)) expect(v).toBeCloseTo(0.01, 6);
    const mesh = buildChunkMesh(id, {
      resolution: 3,
      ribbonFn: (_x, _y, _z, out, o) => out.fill(0.5, o, o + 2),
    });
    expect(chunkMeshToGeometry(mesh).getAttribute('ribbon').array).toBe(mesh.ribbon);
    const m = createTerrainMaterial(createPlanetUniforms(1, { x: 0, y: 0, z: 1 }));
    expect(m.vertexShader).toContain('attribute vec2 ribbon;');
    expect(m.vertexShader).toContain('attribute float skirt;');
    expect(m.fragmentShader).toContain('vRibbon.x');
    expect(m.fragmentShader).toContain('dFdx(vRel)');
  });

  it('covers the ground with the river colour before it shades the water (M3-25)', () => {
    const src = createTerrainMaterial(createPlanetUniforms(1, { x: 0, y: 0, z: 1 })).fragmentShader;
    // The GLSL function without its types is JavaScript: run it against its TS twin.
    const js = (name: string): string =>
      (new RegExp(`float ${name}\\([^)]*\\) \\{([^}]*)\\}`).exec(src)?.[1] ?? '').replace(
        /(highp|mediump) float/g,
        'const',
      );
    const clamp = THREE.MathUtils.clamp;
    const step = (e0: number, e1: number, x: number): number =>
      THREE.MathUtils.smoothstep(x, e0, e1);
    const share = (name: string): ((flow: number) => number) => {
      const make = new Function('max', 'abs', 'clamp', `return (flow) => {${js(name)}};`);
      return make(Math.max, Math.abs, clamp) as (flow: number) => number;
    };
    const glslRiver = share('riverShare');
    const glslLake = share('lakeShare');
    const glsl = new Function(
      'smoothstep',
      'max',
      'riverShare',
      `return (ribbon, localDepthM, flow, seaDepthM) => {${js('riverCover')}};`,
    )(step, Math.max, glslRiver) as typeof riverCover;
    for (let flow = 0; flow <= 2; flow += 0.125) {
      expect(glslRiver(flow)).toBeCloseTo(riverShare(flow), 12);
      expect(glslLake(flow)).toBeCloseTo(lakeShare(flow), 12);
    }
    for (const ribbon of [0, 0.3, 1]) {
      for (const flow of [0, 0.4, 1, 1.7, 2]) {
        for (let d = -1; d < 1; d += 0.05) {
          for (const sea of [-3, 0, 0.1, 0.4, 2]) {
            expect(glsl(ribbon, d, flow, sea)).toBeCloseTo(riverCover(ribbon, d, flow, sea), 12);
          }
        }
      }
    }
    // Under the water's shading, so rivers of every width keep its sky reflection and glint; where
    // only the ribbon is painted the path is made deep enough for them.
    const cover = src.indexOf('float river = riverCover(');
    const deepen = src.indexOf('path = max(path, river * ');
    expect(cover).toBeGreaterThan(0);
    expect(deepen).toBeGreaterThan(cover);
    expect(src.indexOf('col = waterShade(col, path')).toBeGreaterThan(deepen);
  });

  it('shades skirt fragments at the chunk edge above them, also outside the skirt (M3-21)', () => {
    const m = createTerrainMaterial(createPlanetUniforms(1, { x: 0, y: 0, z: 1 }));
    // Any non-zero drop is a skirt fragment: with multisampling the fragment centre may lie above
    // the skirt's top edge (drop < 0); the lifted point is the edge either way.
    expect(m.fragmentShader).toContain('bool onSkirt = vSkirt != 0.0;');
    expect(m.fragmentShader).toContain(
      'highp vec3 worldPos = onSkirt ? vWorldPos * (1.0 + vSkirt / length(vWorldPos)) : vWorldPos;',
    );
    const body = m.fragmentShader.slice(m.fragmentShader.indexOf('highp vec3 toFrag'));
    expect(body).not.toMatch(/vWorldPos/);
    // The lift on a real skirt triangle (top edge a-b, bottom a2): inside it (w2 > 0) and
    // extrapolated above its top (w2 < 0) the lifted point is on the edge, the raw one is not.
    const id = { face: 2, lod: 3, x: 2, y: 5 } as const;
    const mesh = buildChunkMesh(id, {
      resolution: 9,
      skirtDepth: 0.01,
      heightFn: (x, y, z) => 0.003 * Math.sin(20 * x + 7 * z) + 0.002 * y,
    });
    const drops = skirtDrops(mesh);
    const p = mesh.positions;
    const v3 = (v: number): THREE.Vector3 =>
      new THREE.Vector3(p[3 * v], p[3 * v + 1], p[3 * v + 2]);
    const a = 3;
    const b = 4; // grid vertices (k, 0) on side v0
    const a2 = 81 + 3; // the skirt vertex under a
    const edge = new THREE.Line3(v3(a), v3(b));
    const near = new THREE.Vector3();
    for (const w2 of [0.6, 0.05, -0.3, -1]) {
      const wa = 0.5 - w2;
      const wb = 0.5;
      const raw = v3(a).multiplyScalar(wa).addScaledVector(v3(b), wb).addScaledVector(v3(a2), w2);
      const drop =
        wa * (drops[a] as number) + wb * (drops[b] as number) + w2 * (drops[a2] as number);
      const lifted = raw.clone().multiplyScalar(1 + drop / raw.length());
      edge.closestPointToPoint(lifted, true, near);
      expect(near.distanceTo(lifted)).toBeLessThan(1e-3 * Math.abs(drop));
      edge.closestPointToPoint(raw, true, near);
      expect(near.distanceTo(raw)).toBeGreaterThan(0.5 * Math.abs(drop));
    }
  });
});
