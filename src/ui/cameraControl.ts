/** The camera's settings in the menu (M5-53): each button tells how it is and changes it. Thin DOM. */

import type { CameraSettings } from '../render/cameraFeel';
import type { CameraSetting } from './cameraSetting';
import { MENU_BUTTON_STYLE } from './menu';

/** What each button says, and what a tap on it changes. */
export const CAMERA_CHOICES: readonly {
  readonly id: keyof CameraSettings;
  readonly label: (value: CameraSettings) => string;
  readonly next: (value: CameraSettings) => Partial<CameraSettings>;
}[] = [
  {
    id: 'oneFinger',
    label: ({ oneFinger }) => `One finger: ${oneFinger}`,
    next: ({ oneFinger }) => ({ oneFinger: oneFinger === 'moves' ? 'turns' : 'moves' }),
  },
  {
    id: 'tiltUp',
    label: ({ tiltUp }) => `Two fingers up: ${tiltUp}`,
    next: ({ tiltUp }) => ({ tiltUp: tiltUp === 'horizon' ? 'ground' : 'horizon' }),
  },
  {
    id: 'glide',
    label: ({ glide }) => `Glide: ${glide ? 'on' : 'off'}`,
    next: ({ glide }) => ({ glide: !glide }),
  },
];

export function createCameraControl(options: {
  readonly setting: CameraSetting;
  readonly onChange: (value: CameraSettings) => void;
  /** Where the buttons go. */
  readonly menu: HTMLElement;
}): void {
  const { setting, onChange, menu } = options;
  for (const { id, label, next } of CAMERA_CHOICES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset['testid'] = `camera-${id}`;
    Object.assign(button.style, MENU_BUTTON_STYLE);
    button.textContent = label(setting.value);
    button.addEventListener('click', () => {
      setting.choose(next(setting.value));
      button.textContent = label(setting.value);
      onChange(setting.value);
    });
    menu.append(button);
  }
}
