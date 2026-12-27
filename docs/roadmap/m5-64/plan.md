# M5-64: the plan (2026-12-27)
Shown to the owner, nothing built yet; the owner approves it with the prompt that starts the work. This page is enough to build from; open [findings](findings.md) only for a number. One PR, then M5-65 in a PR of its own; merge them yourself when the review passes and CI is green (owner, 2026-12-27).

Keep the conversation small: the main one plans and reviews, one subagent builds from this page, another one reviews. Do not print whole files (`orbitCamera.ts` is 900 lines): search for the names below.

## Changes, in this order
1. **Tilt lock** (the owner's main complaint: tilting zooms in and out all the time). `gestures.ts`, `#decide` and `#lookAtPair`: the first clear meaning wins until the fingers lift. Tilt excludes pinch, twist and slide, and they exclude tilt; pinch, twist and slide may still join each other. Wait while no meaning is clearly ahead, and lean toward tilt when both fingers go up or down together, or it locks onto zoom by mistake.
2. **Zoom keeps the angle.** `OrbitCamera.zoom`: work out `lean` anew so that `tiltOf` stays the same (`lean` counts from `autoTilt`, so the saved state keeps its meaning). Pinch, wheel, slide zoom. Beyond `OWN_TILT.fullRange` (~1,900 km) the view still straightens, or the planet is lost from sight. Coming down from there one looks straight down.
   - Compass stops and Follow still fly to today's angle (`autoTilt` of the goal's range); a double tap too, but it never flattens a view that is tilted further. `CameraFlight` needs a tilt for it.
3. **Equal strokes.** Near the ground the same stroke moves the same distance forward and back, wherever it starts. Trial: ~55 m for 200 px at 60 m of range (today 24 forward, 221 back), growing with the range. From a few km up, where both ways are nearly equal, the exact grab stays (`grabGround.ts`); blend between them without a jump. A pinch stays about the ground between the fingers. The number goes into `cameraFeel.ts`.
4. **Glide** at that same even speed (`#glide`, `#startGlide` in `orbitController.ts`).
5. **Soft rise over hills.** `OrbitCamera.apply` lifts the camera hard at `GROUND_CLEARANCE_M`, and `carry` clamps hard at `GRAB.levelShare`: rise early and softly, never into the ground.
6. **Even clock.** `setAnimationLoop` in `planetScene.ts` uses `performance.now()`; use the time that the callback is given for movement. Keep `performance.now()` for measuring work and for holds (pointer times).

Left out: resolution and graphics chip. Only if it still stutters on the owner's phone (Galaxy S26 Ultra, quality high) after this.

## Checks
- Tests for each change. `tilt.test.ts.txt` and `jerk.test.ts.txt` (copy to `tests/`, fix the output path) show before and after: no tilt may zoom; back at 60-90 m today climbs by jolts of up to 1.3 m.
- Tests that hold the old feel (angle by height while zooming, ground exactly under the finger near the ground) change on purpose; say which in the PR.
- `frames.cjs.txt` before and after, following added.
- Docs: "Camera controls" in rendering.md, the decisions log, ROADMAP.
