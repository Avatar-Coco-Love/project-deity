/**
 * The icons of the controls (M5-54), drawn here because the signs of a phone's fonts differ from
 * phone to phone. 24 x 24, in the colour of the text around them.
 */

const LINE =
  'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

const ICONS = {
  hand:
    '<path fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" ' +
    'd="M8.6 13V5.6M11.9 12V3.4M15.2 12V4.6M18.4 13.5V7.8M4 12.4l3.6 4.2"/>' +
    '<path fill="currentColor" d="M7.3 11h12.4v4.6c0 3.8-2.6 6.4-6.2 6.4-3 0-4.8-1.2-6.3-3.6L6 16.4z"/>',
  raise: `<path ${LINE} d="M2 20.5h2.5c4 0 4-8 7.5-8s3.5 8 7.5 8H22M12 8.5v-6M8.8 5.4 12 2.3l3.2 3.1"/>`,
  lower: `<path ${LINE} d="M2 13h2.5c4 0 4 8 7.5 8s3.5-8 7.5-8H22M12 3v11.5M8.8 11.6l3.2 3.1 3.2-3.1"/>`,
  effigy:
    '<circle cx="12" cy="4.6" r="2.6" fill="currentColor"/>' +
    `<path ${LINE} d="M12 8v8M5 6.5l7 4.5 7-4.5M12 16l-3.5 5M12 16l3.5 5M6 21.5h12"/>`,
  rain: `<path ${LINE} d="M7.5 14a4.2 4.2 0 0 1-.3-8.4A5.3 5.3 0 0 1 17.3 7a3.5 3.5 0 0 1-.3 7zM8 18v2.5M12 18.5V21M16 18v2.5"/>`,
  lightning: `<path ${LINE} d="M13.5 2 5.5 13.5h6L10.5 22l8-11.5h-6z"/>`,
  faith:
    '<path fill="currentColor" d="M12.3 1.8c.7 4.2 6.2 6.5 6.2 12.7A6.4 6.4 0 0 1 12 21.2a6.4 6.4 0 0 1-6.5-6.5c0-3.3 2.2-4.7 2.7-7.7 1.5.8 2.5 1.9 2.9 3.4 1.3-2.2 1.7-5.2 1.2-8.6z"/>',
  village: `<path ${LINE} d="M3 12 12 4l9 8M5.5 10.5V20h13v-9.5M10 20v-5.5h4V20"/>`,
  believer:
    '<circle cx="12" cy="6" r="3.4" fill="currentColor"/>' +
    '<path fill="currentColor" d="M5.5 21c0-5.6 2.4-9.6 6.5-9.6s6.5 4 6.5 9.6z"/>',
  star: `<path ${LINE} d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/>`,
  starred: `<path ${LINE} style="fill:currentColor" d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/>`,
  pause: `<path ${LINE} style="stroke-width:3.5" d="M8.5 5.5v13M15.5 5.5v13"/>`,
  menu: `<path ${LINE} d="M4 6.5h16M4 12h16M4 17.5h16"/>`,
  close: `<path ${LINE} style="stroke-width:2.6" d="M6 6l12 12M18 6 6 18"/>`,
} as const;

export type IconId = keyof typeof ICONS;

/** SVG markup of an icon, `size` CSS px wide. For the eye only: the control has the words. */
export function icon(id: IconId, size: number): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" style="display:block;flex:none">${ICONS[id]}</svg>`;
}
