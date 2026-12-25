/** "Graphics" in the menu (M3-31): switches the quality setting. Thin DOM. */

import type { Quality } from '../render/quality';
import { MENU_BUTTON_STYLE } from './menu';
import type { QualitySetting } from './qualitySetting';

export function createQualityControl(options: {
  readonly setting: QualitySetting;
  readonly onChange: (quality: Quality) => void;
  /** Where the button goes. */
  readonly menu: HTMLElement;
}): void {
  const { setting, onChange, menu } = options;
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset['testid'] = 'quality';
  Object.assign(button.style, MENU_BUTTON_STYLE);
  const show = (): void => {
    button.textContent = `Graphics: ${setting.value}`;
  };
  button.addEventListener('click', () => {
    setting.choose(setting.value === 'high' ? 'low' : 'high');
    show();
    onChange(setting.value);
  });
  show();
  menu.append(button);
}
