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

## The owner's answers (2026-12-27)
- It stutters while touching, goes the wrong way, and is wrong after letting go. Following was not named.
- Zooming never changes the angle; only the tilt gesture does. From high up one arrives looking straight down. Compass and double tap may still fly to an angle.
- The same stroke moves the same distance forward and back near the ground, although the ground then slips a little under the finger.
- Phone: Galaxy S26 Ultra, quality high.

## Where the stutter comes from (2026-12-27, after the answers)
- **Not the main thread.** Profile of the production build (quality high, village, 180 m): our code and three.js take ~2 ms per frame, still or dragging, spread thin; the largest single function 0.1 ms.
- **The camera is pushed over the ground without softness.** An even drag at 60 frames per second over hilly land (`jerk.test.ts.txt`: copy to `tests/`, fix its output path; 8 places, 3 headings): dragging back at 60-90 m the ground lifts the camera in 8-16 % of the frames, its climb changes by up to 1.3 m from one frame to the next and the view turns by up to 0.6 degrees. Forward up to 0.3 m, sideways nothing, from 180 m on almost nothing. Causes: the hard limit of `GROUND_CLEARANCE_M` and of `GRAB.levelShare`.
- **The frame clock is uneven.** `planetScene.ts` takes `performance.now()` when its callback starts, not the time of the picture, so glides, flights and following move by uneven steps when a callback starts late. Seen in the code, not measured.
- **GPU: open.** 90-110 FPS on a screen of up to 120 Hz would mean pictures that come at uneven times, but no GPU was measured. Test for the owner: does quality low stutter too?
- **Tilting zooms in and out** (the owner's own words for "janky", 2026-12-27: "while tilting, it zooms in and out a little bit constantly"). Cause: once the distance between the fingers has changed by 28 px a pinch joins the tilt (`TWO_FINGERS.laterFactor`), and from then on every small change of it zooms. Simulated (`tilt.test.ts.txt`; the size of the drift is a guess): with a drift of about 15 px 25-34 % of the tilts zoom, with about 30 px 94-100 %, and the zoom turns round about 14 times in a tilt of 2 s. With steady fingers, or with the zoom ignored, the distance does not change at all, also over hills. So a tilt must keep the zoom out until the fingers lift.
