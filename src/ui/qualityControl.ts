/** "Graphics" on the menu's page (M3-31, M5-55): the quality setting. Thin DOM. */

import type { Quality } from '../render/quality';
import { createMenuChoice } from './menuChoice';
import type { QualitySetting } from './qualitySetting';

export function createQualityControl(options: {
  readonly setting: QualitySetting;
  readonly onChange: (quality: Quality) => void;
  /** Where the choice goes. */
  readonly menu: HTMLElement;
}): void {
  const { setting, onChange, menu } = options;
  createMenuChoice<Quality>({
    id: 'quality',
    label: 'Graphics',
    note: 'High adds light effects on water, leaves and clouds. Low is easier on the battery.',
    values: [
      { value: 'low', text: 'Low' },
      { value: 'high', text: 'High' },
    ],
    value: setting.value,
    onPick: (value) => {
      setting.choose(value);
      onChange(value);
    },
    menu,
  });
}
