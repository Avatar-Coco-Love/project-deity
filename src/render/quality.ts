/**
 * The quality setting in the shaders (M3-31): `high` compiles the light effects in behind
 * {@link QUALITY_DEFINE}, `low` leaves them out of the program, so it costs nothing. See
 * docs/ARCHITECTURE.md, "Light effects and the quality setting".
 */

export type Quality = 'low' | 'high';

/** Defined in the shaders of `high` only. */
export const QUALITY_DEFINE = 'QUALITY_HIGH';

/** What the switch needs of a `ShaderMaterial`. */
interface QualityMaterial {
  defines?: Record<string, unknown>;
  needsUpdate: boolean;
}

export interface QualitySwitch {
  readonly level: Quality;
  /** Compiles every added material for `level`: some dropped frames, no reload. */
  set(level: Quality): void;
  /** Lets a material follow the setting; returns it. */
  add<M extends QualityMaterial>(material: M): M;
}

export function createQualitySwitch(level: Quality = 'low'): QualitySwitch {
  const materials: QualityMaterial[] = [];
  const apply = (material: QualityMaterial): void => {
    const others = Object.entries(material.defines ?? {}).filter(([k]) => k !== QUALITY_DEFINE);
    material.defines = Object.fromEntries(
      level === 'high' ? [...others, [QUALITY_DEFINE, 1]] : others,
    );
  };
  return {
    get level() {
      return level;
    },
    set(next) {
      if (next === level) return;
      level = next;
      for (const material of materials) {
        apply(material);
        material.needsUpdate = true;
      }
    },
    add(material) {
      materials.push(material);
      apply(material);
      return material;
    },
  };
}
