# Design Pillars

Working title: **Project Deity**

## Vision
You are a god. A vast, procedurally generated 3D world spins beneath your hands. Mortals live, build, fear, and worship. Your reach is limited to what your followers have raised effigies to, and beyond that lies fog. Shape the world through miracles, weather, and disaster, and decide what kind of god you will be.

## Pillars
1. **Living world.** Followers act on their own needs and beliefs. The world should surprise the player.
2. **Reach is earned.** Fog of war is lifted by effigies. Faith expands influence; influence expands powers.
3. **Tactile on a phone.** Rotate, pinch, tap, and hold. Every core action works with one thumb.
4. **Systems that interact.** Weather, terrain, fire, water, volcanoes, and settlements affect each other. Prefer a few interacting systems over many isolated features.
5. **Built to grow.** The architecture must accept new layers (rival gods, tech, automation, space) without rewrites.

## Core loop (v1)
Observe -> influence (miracles, weather, terrain) -> followers react -> faith grows -> build effigies -> reveal more world -> new threats and powers.

## v1 scope (base game)
- Procedural rotatable 3D world, built in full before any people: mountains, canyons, deserts, lakes and rivers that flow downhill, climate from sunlight, wind and moisture
- Day/night cycle and seasons
- Fog of war, lifted by effigies
- Followers as individuals: needs, a daily schedule, jobs, a body that can be hurt, traits and a personal history
- A god or goddess known by deeds: followers feel love, fear and awe
- Faith economy
- Dynamic weather (rain, snow, storms, floods) and at least one major disaster (volcano)
- Hostile settlements
- God powers gated by faith

## Explicitly NOT in v1
Rival gods, factory automation, space travel, multiplayer. These are designed for, not built.

## Planned expansions (DLC horizon)
- Rival gods competing for followers and territory
- Advanced technology and automation (Factorio / Satisfactory flavor)
- Rockets, other planets, asteroid mining, off-world colonies (Oxygen Not Included flavor)

## Inspirations and what we borrow
- **Black & White:** god-view indirect influence, miracles, effigy and territory feel, picking up (and throwing) followers, being loved or feared
- **Dwarf Fortress:** emergent stories from simulated individuals: wounds and lost limbs, likes and dislikes, personal histories
- **Oxygen Not Included:** resource and environmental simulation, schedules and job priorities
- **Factorio / Satisfactory:** logistics and automation (expansion layer)
- **The Planet Crafter:** terraforming progression
- **Necesse:** accessible survival/settlement loop, homes, zones and jobs

## Platform and sessions
- Phone-first, web-native (PWA), desktop supported.
- Session style is hybrid: short check-ins and longer active play.
- **Offline simulation is a player-chosen option** ("world sleeps while you are away" vs "world keeps living"). In v1 the world pauses when closed; the option comes later (DESIGN.md).

## Visual direction
Stylized low-poly, readable when zoomed out. Terrain edits are heightmap-based, not full voxels. Final art direction TBD; do not block engineering on it.
