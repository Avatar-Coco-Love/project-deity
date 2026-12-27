# M5-64: findings before any change (2026-12-27)
Nothing in the game was changed yet. The owner still has to be asked (list below), then shown the plan, before building. They want one PR for M5-64 and one for M5-65, and to be asked before each merge.

## What the owner noticed on the phone
1. Zooming and changing the angle happen at the same time; the zoom is sensitive and glitchy while the angle changes.
2. Moving backwards is much faster than crawling forward (dragging the land).
3. Wants to zoom closer at any time, not only when following someone (settles the open question in M5-65: anywhere).
4. "More unlisted items": not known yet, ask.

## Measured
Real controller and camera on flat ground, 412 x 860, scripted fingers (`feel.test.ts.txt`: copy to `tests/`, fix its output path, run with vitest).

**1. Zoom changes the angle by design.** `autoTilt` (`orbitCamera.ts`) ties the tilt to the height: 0 degrees at 3000 m, 13 at 1200, 32 at 600, 53 at 300, 66 at 180, 76 at 60. A perfectly straight pinch from 600 to 167 m tilts the view 32 -> 67 degrees; from 1200 to 334 m 13 -> 50.
Misread fingers are the smaller part. With simulated hand noise (the size of the noise is a guess, not taken from a phone): a two-finger tilt also zoomed in 18 % of 500 tries, by up to 1.9x; a pinch also tilted by gesture in 2 %.

**2. Backwards is faster, from the drag and from the glide.** Drag of 200 px in 0.2 s from the middle of the screen, then the glide after letting go:

| Height | Forward (drag down) | Back (drag up) |
|---|---|---|
| 60 m | 24 + 18 m | 221 + 120 m |
| 90 m | 35 + 28 m | 308 + 181 m |
| 180 m | 70 + 80 m | 440 + 358 m |
| 600 m | 221 + 430 m | 389 + 717 m |
| 1200 m | 491 + 953 m | 599 + 1037 m |

Cause: the held ground stays exactly under the finger (`grabGround.ts`). In a tilted view a pixel higher up is more metres, so a stroke that ends high covers much more; the glide goes on at the speed of the place where the finger left.

**3. Frame times**, main-thread work per frame in ms (`frames.cjs.txt`: production build, `vite preview --port 4179`, headless Chromium with SwiftShader, seed deity, a village with 41 members; needs `S` = a folder for screenshots). GPU time and a real phone are not measured. Budget: 10 ms.

| Move (from) | Normal: mean / p95 / max | CPU slowed 4x: mean / p95 / max | Slowed: frames over 10 ms |
|---|---|---|---|
| still 180m | 2.8 / 3.8 / 8.6 | 11.8 / 18.1 / 20.6 | 32 of 44 |
| drag 180m | 3.0 / 4.9 / 7.9 | 12.8 / 20.4 / 25.0 | 98 of 128 |
| drag 90m | 2.8 / 4.2 / 9.8 | 13.2 / 22.3 / 32.1 | 99 of 128 |
| twist 180m | 3.0 / 4.8 / 6.4 | 15.3 / 24.3 / 33.2 | 112 of 126 |
| pinch in 1200m | 3.1 / 5.3 / 11.1 | 14.0 / 24.1 / 32.0 | 105 of 127 |
| pinch out 180m | 2.8 / 4.0 / 6.2 | 13.4 / 22.1 / 30.8 | 104 of 126 |
| tilt 180m | 2.7 / 3.8 / 4.6 | 13.2 / 21.2 / 33.3 | 101 of 127 |

Following was not measured, nor was how many of the 41 were in view.

## Ideas, not decided
- Zoom keeps the angle; the angle changes only by the tilt gesture. Open: what a flight from orbit down to the ground does.
- Two fingers do one thing at a time: the first clear meaning wins until the fingers lift (twist with pinch may stay together).
- The same stroke moves the same distance forward and back near the ground. That gives up "the ground stays exactly under the finger", so show the owner both.
- Frame times: profile what runs while standing still first, since that is already over budget when slowed.

## Ask the owner first
- Does the picture stutter, or go the wrong way? When: dragging, pinching, turning, following, after letting go?
- Should zooming never change the angle, or only less?
- Equal speed forward and back, or ground glued to the finger?
- Which phone?
