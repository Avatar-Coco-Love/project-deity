/**
 * Trial models no task draws yet (M5-31), in a file of their own so that they are not downloaded
 * before they are used. A model that is needed moves to the settlement's file. See
 * docs/ARCHITECTURE.md, "Settlement models".
 */

import type { ModelFile } from './model';
import data from './trials.json';

export type TrialModelName = keyof typeof data.models;

export const TRIAL_MODELS = (data as unknown as ModelFile<TrialModelName>).models;
