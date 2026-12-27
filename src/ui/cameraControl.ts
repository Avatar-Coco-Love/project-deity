/** The camera's settings on the menu's page (M5-53, M5-55). Thin DOM. */

import type { CameraSettings } from '../render/cameraFeel';
import type { CameraSetting } from './cameraSetting';
import { createMenuChoice } from './menuChoice';

/** What the player reads, and what each choice sets. */
export const CAMERA_CHOICES: readonly {
  readonly id: keyof CameraSettings;
  readonly label: string;
  readonly values: readonly { readonly text: string; readonly sets: Partial<CameraSettings> }[];
}[] = [
  {
    id: 'oneFinger',
    label: 'One finger',
    values: [
      { text: 'Moves the land', sets: { oneFinger: 'moves' } },
      { text: 'Turns the view', sets: { oneFinger: 'turns' } },
    ],
  },
  {
    id: 'tiltUp',
    label: 'Two fingers up',
    values: [
      { text: 'To the horizon', sets: { tiltUp: 'horizon' } },
      { text: 'To the ground', sets: { tiltUp: 'ground' } },
    ],
  },
  {
    id: 'glide',
    label: 'Glide on after a flick',
    values: [
      { text: 'On', sets: { glide: true } },
      { text: 'Off', sets: { glide: false } },
    ],
  },
];

export function createCameraControl(options: {
  readonly setting: CameraSetting;
  readonly onChange: (value: CameraSettings) => void;
  /** Where the choices go. */
  readonly menu: HTMLElement;
}): void {
  const { setting, onChange, menu } = options;
  for (const { id, label, values } of CAMERA_CHOICES) {
    createMenuChoice({
      id: `camera-${id}`,
      label,
      values: values.map(({ text, sets }) => ({ value: String(sets[id]), text })),
      value: String(setting.value[id]),
      onPick: (picked) => {
        const choice = values.find(({ sets }) => String(sets[id]) === picked);
        if (!choice) return;
        setting.choose(choice.sets);
        onChange(setting.value);
      },
      menu,
    });
  }
}
