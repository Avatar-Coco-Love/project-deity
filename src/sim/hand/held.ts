/** What the god's hand holds: one thing at a time. A new sort of thing (M5-70) adds its member. */

import type { EntityId } from '../../shared/types';

export type Held =
  | { readonly kind: 'person'; readonly person: EntityId }
  /** By its cell of the plant lattice (M5-59). */
  | { readonly kind: 'tree'; readonly tree: number };
