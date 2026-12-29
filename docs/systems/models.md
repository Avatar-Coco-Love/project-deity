# Settlement models
Part of the [architecture index](../ARCHITECTURE.md). A section named in quotes ("Fog of war") that is not on this page is found through that index.

## Settlement models (M5-31, `src/shared/models/`, `src/render/models.ts`, `tools/models/`)
Buildings, people and the first effigy, written as small text scripts for [Sculta](https://github.com/wrong-nebula/sculta) and committed as compact data. The people are drawn since M5-04 ("People rendering"); huts, store and fire since M5-05 ("Buildings"); the straw effigy since M5-40 ("Effigies" in [god-powers](god-powers.md)); still to come: buildings with M5-07.

**Interfaces**
- `src/shared/models/model.ts` (pure, for sim and render): `Model { triangles, parts, materials, mesh }`, `ModelPart { name, material, pivot, heldBy }`, `GROUND`, `supportProblems(parts) -> string[]` (empty if every part is carried by the ground; finds unknown supports and cycles).
- `src/shared/models/settlement.ts`: `SETTLEMENT_MODELS` (`home`, `storage`, `campfire`, `effigy_straw`, and `villager`, `gatherer`, `elder`, `hunter`, `child`, each also as `<name>_far`), `PERSON_LOOKS`, `PERSON_PART`.
- `src/shared/models/trials.ts`: `TRIAL_MODELS`, the other models of the owner's trial (altar, boat, bronze effigy, house, longhouse, ox, shelter, smithy, water collector, woodcutter's camp). A file of its own so that it is not downloaded before something uses it; a model that is needed moves to the settlement's folder, and is cut into pieces if it is to break.
- `src/render/models.ts`: `modelGeometry(model) -> BufferGeometry` with `position` (metres), `tint` (linear colour and glow, as `effigyGeometry()`) and `part` (number of the part); not indexed, no normals (facets are shaded from derivatives, like all models here). `modelPivots(model) -> Vector3[]` by part number, for a uniform array. `decodeModel(model)` gives the plain arrays, e.g. for a vertex table shared by several looks as the animals have it.

**Space and scale:** metres at true size (a man is 1.7 m, the hut 4.2 m high); x ahead, y up, z to the right, as the animals; feet on y = 0, no foot in the ground for slopes. A consumer scales by `uPlanetRadius / PLANET_RADIUS_M`, as the statue does, and by more if things must be larger to be seen. The scripts are z up with left at +y; Sculta's GLB export turns (x, y, z) into (x, z, -y).

**Parts.** The part number of a vertex is the index in `parts`. `pivot` is the point a part turns about: shoulder, hinge, foot of a post. `heldBy` names what carries it, `'ground'` or other parts:
- *Pieces of a building* (home 17, storage 17): what the piece rests on. How many supports must be lost before it comes down is for M5-50 to decide. Each piece is one material and a closed body, so the sides its neighbours hide are there when they go.
- *People*: the same numbers in every look, near and far (`PERSON_PART`): body, head, arms, legs, and what is carried, if anything. What is carried turns about the hand and moves with what holds it. An arm that holds something up does not swing: the basket of the gatherer is held by her head and her arm.
- *Other moving parts*: flames, a sail, an ox's legs, a door.

`material` is the name of the look up to an underscore: `thatch_old` is `thatch`. The looks (`materials`) keep their names, so a renderer can recolour `cloth`, `skin` or `hair`.

**The committed files** `settlement.json` and `trials.json`: parts and materials readable, one line each, the mesh in base64 (format at `Model.mesh`; millimetres, triangles as bytes). They hold the version of Sculta, a hash of the scripts and of `pipeline.ts`, and a hash of the models. `tests/tools/models.test.ts` fails if a script, the palette or the converter changed without a new build, or if the file was edited by hand. The same input gives the same bytes.

**Changing a model.** Edit `tools/models/sculta/settlement/<name>.sculta` (colours and shared shapes are in `palette.sculta`), then build. CI, `npm run build` and everybody who does not change models need no Sculta.
```
git clone https://github.com/wrong-nebula/sculta && cd sculta     # outside this repo; needs Rust
git checkout 6b63c235f32a2a57ebeb0b914f04cd6b4e669208             # v0.5.1
cargo build --release --locked -p sculta-cli
SCULTA=<path>/target/release/sculta npm run models                # in this repo
```
Sculta is GPL-3.0 and stays a tool: none of its code is in this repo, the bundle or `package.json`.

What the build reads in a script, besides the language of Sculta:
- `#@ name: held, by`: a part and its supports, in the order of the part numbers. Every object of the script needs one. An object `name__more` belongs to the part `name`: solids that overlap without being cut into each other cost fewer triangles.
- `| pivot((x, y, z))` on the object, or `pivot("base")` once for all of them (middle of the underside). The build refuses a part that rests on another part and has none; a test checks that pivots lie at their part.
- `#@far`: the script is built a second time with `far = 1`; `#@near a, b` lists objects left out then. One script for both versions keeps parts and pivots the same.

**Looking at them:** `npm run dev`, then `/project-deity/tools/models/preview.html`: the light, sky and haze of the game on a flat piece of ground. `?models=home,villager&sun=-35&distance=20`; `spread=0.7` moves the pieces apart, `without=roof_front` takes some away, `back=1` paints faces seen from behind magenta. All options are at the top of `preview.ts`. It is not in the production build.

**Limits and sizes:** triangles per model under "Performance budgets: limits in CI, shares, measurements", checked by the build and by a test.
