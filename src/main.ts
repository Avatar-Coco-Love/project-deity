import { clearedWeather } from './render/openingSky';
import { RANK_ZOOM, stopsWithin } from './render/cameraFeel';
import { comeDownView, nearestHome, zoomLimitM } from './render/zoomLimit';
import { START_DISTANCE_FACTOR, parseViewParam, withTilt } from './render/orbitCamera';
import { PLANET_RADIUS, createPlanetScene } from './render/planetScene';
import type { BrushMark } from './render/brushRing';
import type { HoldPlace } from './render/pointing';
import { parseWorldSeed } from './shared/seed';
import { beliefList } from './ui/beliefList';
import { createBelieverButton } from './ui/believerButton';
import { type WayBack, wayToBeliever, wayToPerson } from './ui/believerFlow';
import { createCameraControl } from './ui/cameraControl';
import { createCameraSetting } from './ui/cameraSetting';
import { createCompass } from './ui/compass';
import { createCreatingWorldOverlay } from './ui/creatingWorldOverlay';
import { createDeveloperControl } from './ui/developerControl';
import { createDeveloperMode } from './ui/developerMode';
import { EffigyFlow, type EffigyPromptView } from './ui/effigyFlow';
import { createEffigyPrompt } from './ui/effigyPrompt';
import { faithGoal } from './ui/faithFormat';
import { createFaithReadout } from './ui/faithReadout';
import { HandRest, isPointing } from './ui/guideHand';
import { GuideFlow, strongestIn, wonVillage } from './ui/guideFlow';
import { type WonText, wonText } from './ui/guideText';
import { createHandControl } from './ui/handControl';
import { HandFlow } from './ui/handFlow';
import { createHintControl, createHintSetting } from './ui/hintSetting';
import { createBottomCorner, guardClicks, guardWorld, isWorldCovered } from './ui/hud';
import { inspectionRows, resourceRows } from './ui/inspectorFormat';
import { createInspectorPanel } from './ui/inspectorPanel';
import { LIFT, LiftFlow, type Lifted, panLimitM } from './ui/liftFlow';
import { createLiftMark } from './ui/liftMark';
import { LimitNote } from './ui/limitNote';
import { createMenu } from './ui/menu';
import { randomWorldSeed, unsavedWorldSearch } from './ui/newWorld';
import { createOverlayControl } from './ui/overlayControl';
import { createPeopleStopwatch } from './ui/peopleMeter';
import { createPerfHud, type PerfHud } from './ui/perfHud';
import { type CardView, prayerNotice, prayerRows, villageBeliefRows } from './ui/personCard';
import { PersonFlow } from './ui/personFlow';
import { createPersonPanel } from './ui/personPanel';
import { FULL_NOTICE, createFavouritesButton } from './ui/favouritesButton';
import { placeCard, placeKind, unexploredCard } from './ui/placeCard';
import type { Point } from './ui/fanLayout';
import { CARD_LOOK, cardRoom, clearSpot, createPointer } from './ui/pointer';
import { type PowerId, powerOffers, powersIn } from './ui/powers';
import {
  placeRejectionText,
  rejectionText,
  shapeRejectionText,
  skyRejectionText,
} from './ui/rejectionText';
import { SkyFlow } from './ui/skyFlow';
import { createRingControl } from './ui/ringControl';
import { RingFlow } from './ui/ringFlow';
import { createQualityControl } from './ui/qualityControl';
import { createQualitySetting } from './ui/qualitySetting';
import { createSaveControl } from './ui/saveControl';
import { type SaveNotice, newWorldText, remadeNotice, saveNotice } from './ui/saveText';
import { ShapeFlow } from './ui/shapeFlow';
import { FrameStats, parsePerfFlag } from './ui/perfStats';
import { createTimeControl } from './ui/timeControl';
import { findKin } from './ui/storyText';
import { createWonCard } from './ui/wonCard';
import type { EntityId } from './shared/types';
import { NEW_GUIDANCE } from './shared/guidance';
import {
  DEFAULT_START_TICK,
  SHAPE_LAND,
  SITE_PARAMS,
  START_GLIMPSE_RAD,
  type SaveData,
  type SaveSource,
  type SettlementView,
  type SimView,
  createFogGrid,
  createSim,
  createSimDriver,
  dayOf,
  findStartSite,
  planOpening,
  isFireLit,
  isGroundRemade,
  isRevealedIn,
  isUnopened,
  isWithin,
  newWorldSave,
  parseStartTick,
  parseTimeSpeed,
  resumeSpeed,
  savedSimOptions,
  isHomeAt,
  storeNear,
  woodPlaceOf,
} from './sim';
import {
  type Command,
  type ShapeLandKind,
  type SkyMiracleKind,
  isShapeLand,
  isSkyMiracle,
} from './shared/commands';
import { PLANET_RADIUS_M } from './shared/scale';
import { latLonToVec3, vec3ToLatLon } from './shared/cubeSphere';
import { radToDeg } from './shared/math';
import { riverFlowAt, sampleWeather } from './sim/weather/view';
import { wildlifeOverlayChoices, wildlifeOverlayField } from './sim/wildlife/overlay';
import { createSaveSlot, usesSaveSlot } from './storage/saveSlot';
import { createIdbSaveStore } from './storage/saveStore';
import {
  NO_SITE_NOTICE,
  createNoSiteNews,
  settledNotice,
  settlementRows,
  villageRankNotice,
} from './ui/settlementFormat';
import { weatherRows } from './ui/weatherFormat';
import { animalRows, herdRow, wildlifeRows } from './ui/wildlifeFormat';
import { createWeatherClient } from './workers/weatherClient';
import { createWildlifeClient } from './workers/wildlifeClient';
import { inspectPoint } from './world/inspect';
import { fishOverlayField } from './world/fish';
import { FISH_OVERLAY_ID, type OverlaySpec, overlayChoices } from './world/overlay';
import type { PlanetView } from './world/planet';
import type { SurfaceHit } from './world/surfaceRaycast';
import type { TerrainEdit } from './world/terrainEdits';
import { type World, createWorld } from './world/worldQuery';
import { type PlanetResult, requestPlanet } from './workers/planetClient';

const canvas = document.querySelector<HTMLCanvasElement>('#app');
if (!canvas) {
  throw new Error('Missing #app canvas');
}

// Up from the first moment: while the saved world is read and while the planet is built.
const overlay = createCreatingWorldOverlay();
overlay.setProgress('', 0);

// The saved world (M4-05), unless the address asks for something else (`?seed=`, `?tick=`,
// `?fog=0`, `?save=0`). Everything below starts from it; what cannot be read is left alone.
const slot = usesSaveSlot(window.location.search) ? createSaveSlot(createIdbSaveStore()) : null;
const saved = (await slot?.load()) ?? null;
if (saved && !isUnopened(saved)) overlay.setProgress('load', 0);
const seed = saved?.seed ?? parseWorldSeed(window.location.search);

/** `?perf`: developer mode for this visit, the HUD from the start, the debug hooks. */
const perfFlag = parsePerfFlag(window.location.search);
const developer = createDeveloperMode({
  search: window.location.search,
  storage: () => window.localStorage,
});
guardWorld(canvas, () => ring.isOpen);
guardClicks();
const menu = createMenu({
  onOpen: () => {
    // Whatever was begun in the world is over.
    shapeFlow.end();
    closeRing();
    hand.close();
  },
});

// World inspector (M2-04): tap a point to read about it; tap empty space (or close) to dismiss.
let planetView: PlanetView | null = null;
/** What the world knows of a place, once there is one; the sim reads the same. */
let world: World | null = null;
let inspected: SurfaceHit | null = null;
/** The animal group tapped with it (M3-08). */
let inspectedHerd: number | null = null;
const closeInspector = (): void => {
  inspected = null;
  inspectedHerd = null;
  scene.setMarker(null);
  panel.hide();
};
const panel = createInspectorPanel(document.body, {
  onClose: closeInspector,
  onAction: () => {
    const settlement = inspected && settlementAt(inspected);
    if (!settlement) return;
    cameFrom = inspected;
    closeInspector();
    personFlow.openPeople(settlement.id);
  },
});

// The card of a person (M5-35): a tap on somebody, or the list of people on the settlement's card.
const personFlow = new PersonFlow(() => developer.on);
/** The place whose card led to the people: back from their list it opens again. */
let cameFrom: SurfaceHit | null = null;
const closePerson = (): void => {
  cameFrom = null;
  personFlow.close();
  personPanel.hide();
};
/** Where the camera shows whom the card is about: clear of it, in the middle if none is open. */
const spotOfCard = (): Point | null =>
  personFlow.person === null ? null : clearSpot(window.innerWidth, window.innerHeight);
const personPanel = createPersonPanel({
  onFollow: (step) => personFlow.follow(step),
  onFollowCamera: () => {
    const { person } = personFlow;
    const follows = person !== scene.followed;
    scene.follow(follows ? person : null, spotOfCard);
    // The sheet covers whom the camera goes to.
    if (follows) personFlow.collapse();
  },
  onShow: () => {
    const { person } = personFlow;
    if (person !== null) goTo(wayToPerson(person, sim.getView(), (id) => scene.placeOf(id)));
  },
  onFavourite: () => {
    const { person } = personFlow;
    if (person === null) return;
    const on = !sim.getView().favourites.includes(person);
    sim.enqueue({ type: 'SetFavourite', person, on });
  },
  onExpand: () => personFlow.expand(),
  onCollapse: () => personFlow.collapse(),
  onTab: (tab) => personFlow.showTab(tab),
  onBack: () => {
    if (personFlow.back()) return;
    const place = cameFrom && scene.snapToSurface(cameFrom);
    closePerson();
    inspected = place;
    scene.setMarker(place);
    refreshInspector();
  },
  onClose: closePerson,
});
/** What the open card costs per frame; empty while none is open. */
const cardStats = new FrameStats(600);
const updatePerson = (nowMs: number): void => {
  if (!personFlow.isOpen) return;
  const t0 = performance.now();
  const shown = personFlow.update(sim.getView(), nowMs);
  if (shown === 'closed') closePerson();
  else if (shown) personPanel.show(shown);
  const { person } = personFlow;
  const canFollow = person !== null && scene.canFollow(person);
  personPanel.setFollowed(canFollow ? scene.followed === person : null);
  personPanel.setLiving(sim.getView().people.persons.some((p) => p.id === person));
  personPanel.setFavourite(person === null ? null : sim.getView().favourites.includes(person));
  cardStats.record(nowMs, performance.now() - t0);
};
/** What a village believes, worked out again only when something of it has changed. */
let villageSays: { of: readonly unknown[]; rows: ReturnType<typeof villageBeliefRows> } | null =
  null;
const villageRows = (settlement: SettlementView, view: CardView) => {
  const of = [settlement.members, view.people, view.chronicle, view.fog, dayOf(view.tick)];
  if (!villageSays || of.some((x, i) => x !== villageSays?.of[i])) {
    villageSays = { of, rows: villageBeliefRows(settlement, view) };
  }
  return villageSays.rows;
};
let lastInspectorRefresh = -Infinity;
/** `scene.skyClearing` the open card was written with (M4-08). */
let inspectedSky = 0;
/** The settlement whose ground a place is on (M5-03). */
const settlementAt = ({ dirX: x, dirY: y, dirZ: z }: SurfaceHit) =>
  sim
    .getView()
    .settlements.find(({ home }) => home && isWithin(home, { x, y, z }, SITE_PARAMS.radiusM));
const refreshInspector = (): void => {
  if (!inspected) return;
  lastInspectorRefresh = performance.now();
  inspectedSky = scene.skyClearing;
  const { dirX, dirY, dirZ } = inspected;
  // The fog of war (M4-01) hides everything about a place.
  const { fog: revealed, wildlife: animals } = sim.getView();
  if (!isRevealedIn(revealed, dirX, dirY, dirZ)) {
    const { lat, lon } = vec3ToLatLon({ x: dirX, y: dirY, z: dirZ });
    const where = { latDeg: radToDeg(lat), lonDeg: radToDeg(lon) };
    panel.show(unexploredCard(developer.on ? where : null));
    return;
  }
  const point = inspectPoint(dirX, dirY, dirZ, scene.terrain, planetView);
  const tick = driver.renderTick;
  // Weather at the point (M2-10), lapse-corrected to its elevation, and its river's flow.
  const wv = weather.getView();
  const w = wv && sampleWeather(wv, dirX, dirY, dirZ, tick, point.elevation);
  const isRiver =
    point.cell !== null && planetView?.data.fields.river[point.cell] === 1 && point.elevation > 0;
  const river = wv && isRiver && point.cell !== null ? riverFlowAt(wv, point.cell) : null;
  const herd = animals && herdRow(animals, inspectedHerd, tick, revealed);
  const place = [dirX, dirY, dirZ, tick, inspectedHerd, revealed] as const;
  const deposit = world?.depositAt(dirX, dirY, dirZ) ?? null;
  const fish = world?.fishAt(dirX, dirY, dirZ) ?? null;
  const settlement = settlementAt(inspected);
  const card = placeCard({
    point,
    deposit,
    fish,
    weather: w && clearedWeather(w, inspectedSky),
    settlement: settlement
      ? [
          ...settlementRows(settlement, sim.getView().tick),
          ...prayerRows(settlement, sim.getView()),
          ...villageRows(settlement, sim.getView()),
        ]
      : [],
    flooding: river?.flooding ?? false,
    herd,
    animals: animals ? animalRows(placeKind(point), animals, ...place) : [],
    developer: developer.on,
  });
  const count = settlement?.members.length ?? 0;
  const action = count > 0 ? `Meet the people (${count}) \u203a` : null;
  if (!developer.on) {
    panel.show(card, [], action);
    return;
  }
  const raw = [
    { label: 'Raw data', value: '' },
    ...inspectionRows(point),
    ...resourceRows(deposit, fish),
    ...(w ? weatherRows(w, river) : []),
    ...(animals ? wildlifeRows(animals, ...place) : []),
  ];
  panel.show(card, raw, action);
};

// Perf HUD (M1-08), in developer mode: toggle on the menu's page or with backquote; `?perf=1` starts
// it visible.
let perfHud: PerfHud | null = null;

// The sim (M2-08) runs on the main thread: world time, faith, effigies, fog and terrain edits, all
// cheap per tick (weather and wildlife have workers of their own). It is stepped at the start of
// every animation frame and the scene is lit at the interpolated tick. Debug:
// `?tick=N` start tick, `?speed=` start speed (any of `TIME_SPEEDS`).
const startTick = saved?.tick ?? parseStartTick(window.location.search) ?? DEFAULT_START_TICK;
const startSpeed =
  parseTimeSpeed(window.location.search) ?? (saved ? resumeSpeed(saved.timeSpeed) : null);
const savedOptions = saved && savedSimOptions(saved);
// Weather (M2-10) runs in its own worker once the planet exists; the sim advances it every tick
// and emits its events. Deterministic from the seed, the planet and what it goes on from.
const weather = createWeatherClient({
  seed,
  startTick,
  memory: savedOptions?.weatherMemory,
  onView: (view) => {
    scene.setWeather(view);
    // An open inspector follows the weather (at most once a second).
    if (inspected && performance.now() - lastInspectorRefresh > 1000) refreshInspector();
  },
  onReady: (ms) => console.info(`[weather] worker ready in ${ms.toFixed(0)} ms`),
});
// Wildlife (M3-07), in its own worker too; started once the terrain is on screen (`onReveal`), so
// it does not compete with the first chunks.
const wildlife = createWildlifeClient({
  seed,
  startTick,
  onReady: (view, ms) => {
    console.info(
      `[wildlife] ${view.current.herds.count} groups, worker ready in ${ms.toFixed(0)} ms`,
    );
    overlays = [...overlays, ...wildlifeOverlayChoices()];
    overlayControl.setOptions(overlays);
    refreshInspector();
  },
});
// Fog of war (M4-01), owned by the sim. `?fog=0` leaves it out: the whole planet is visible.
const fog =
  savedOptions?.fog ??
  (new URLSearchParams(window.location.search).get('fog') === '0' ? null : createFogGrid());
const peopleMeter = createPeopleStopwatch(() => performance.now());
const sim = createSim({
  ...savedOptions,
  peopleMeter,
  seed,
  startTick,
  weather,
  wildlife,
  fog,
  ...(startSpeed !== null ? { timeSpeed: startSpeed } : {}),
});
for (const type of [
  'StormStarted',
  'StormEnded',
  'SnowfallStarted',
  'DroughtStarted',
  'FloodStarted',
] as const) {
  sim.on(type, (e) => console.debug(`[weather] ${e.type} at tick ${e.tick}`, e));
}
const driver = createSimDriver(sim);
const simStats = new FrameStats(600);
const timeControl = createTimeControl(
  {
    onSpeed: (speed) => {
      sim.enqueue({ type: 'SetTimeSpeed', speed });
      guide.finish('time');
    },
    developer,
  },
  createBottomCorner('left'),
);

const faithReadout = createFaithReadout();

// The first minutes of a world (M5-45): one line at a time about the believer, what it points at, and
// the way back to them.
const hints = createHintSetting(() => window.localStorage);
const guide = new GuideFlow(saved?.guidance ?? NEW_GUIDANCE);
const handRest = new HandRest();
const limitNote = new LimitNote();
/** The line of the guide is on the screen. */
let isGuideRead = false;
const pointer = createPointer(() => {
  const target = guide.line?.target;
  if (!target) return;
  const isPerson = 'person' in target;
  const at = isPerson ? scene.placeOf(target.person) : target.at;
  const isLost =
    isPerson && sim.getView().settlements.some((s) => s.lost?.person === target.person);
  // From so high whoever is lost is seen, and one finger carries them home.
  if (at) scene.flyTo({ at, rangeM: isLost ? 60 : isPerson ? 25 : 60 });
});
/** Flies there and says why nobody is to be seen, if so. */
const goTo = (way: WayBack | null): void => {
  if (!way) return;
  personFlow.collapse();
  scene.flyTo({ ...way, spot: spotOfCard() });
  const { notice } = way;
  if (notice) tell(notice);
};
const believerButton = createBelieverButton(() =>
  goTo(wayToBeliever(sim.getView(), (id) => scene.placeOf(id))),
);
/** Over whom the open card is about, or the way to them (M5-09). */
const cardPointer = createPointer(
  () => {
    const { person } = personFlow;
    if (person !== null) goTo(wayToPerson(person, sim.getView(), (id) => scene.placeOf(id)));
  },
  document.body,
  CARD_LOOK,
);
/** The words of the moment the village is won, while they wait to be read. */
let won: WonText | null = null;
const wonCard = createWonCard({
  onClose: (look) => {
    const home = wonVillage(sim.getView(), guide.saved)?.home;
    guide.wonSeen();
    won = null;
    wonCard.update(null);
    if (look && home) scene.flyTo({ at: home, rangeM: RANK_ZOOM.homeM });
    saveNow();
  },
});
const updateWon = (isFree: boolean): void => {
  const view = sim.getView();
  const village = won ? null : wonVillage(view, guide.saved);
  if (village && view.believer !== null) {
    const { believer, people } = view;
    const isAlive = people.persons.some((p) => p.id === believer);
    const who = findKin(people, believer);
    if (who) won = wonText(who, isAlive, village.members.length, strongestIn(village, view));
  }
  wonCard.update(isFree ? won : null);
};
const updateGuide = (nowMs: number): void => {
  const { person, story } = personFlow;
  guide.update(sim.getView(), {
    nowMs,
    isOn: hints.isOn,
    isLineShown: isGuideRead && !menu.isOpen,
    card: person === null ? null : { person, story },
    canSee: scene.canFollow,
  });
  const isBusy =
    hand.isOpen ||
    ring.isOpen ||
    shapeFlow.brush !== null ||
    scene.press !== null ||
    lift.carried !== null;
  if (handRest.update(guide.line, hand.power, isBusy)) hand.putAway();
  limitNote.update(scene.heldBack, nowMs);
};
/** Once the camera of the frame is set, so that the mark does not lag behind the world. */
const pointStats = new FrameStats(600);
const updatePointer = (nowMs: number): void => {
  const t0 = performance.now();
  const target = guide.line?.target ?? null;
  const isFree =
    playing && !won && !panel.visible && !personPanel.visible && isPointing(guide.line, hand.power);
  const isPerson = target !== null && 'person' in target;
  // Whom the finger has bears a name already.
  const isInHand = isPerson && target.person === (lift.aim ?? lift.carried)?.id;
  const place =
    isFree && target && !isInHand ? scene.locate(isPerson ? target.person : target.at) : null;
  pointer.update(place, isPerson);
  const { person } = personFlow;
  const room =
    playing && person !== null
      ? cardRoom(personFlow.isFull, window.innerWidth, window.innerHeight)
      : null;
  cardPointer.update(
    room && person !== null ? scene.locate(person) : null,
    true,
    room ?? undefined,
  );
  pointStats.record(nowMs, performance.now() - t0);
};

// Under the right thumb: the compass, and the hand in the corner.
const rightCorner = createBottomCorner('right');

// How far the camera can rise (M5-39): what the rank of the god allows. `?view=` and developer mode
// have the whole zoom, for as long as they last.
const hasView = parseViewParam(window.location.search, PLANET_RADIUS) !== null;
let zoomLimit = Infinity;
const updateZoomLimit = (): void => {
  const view = sim.getView();
  const next = hasView || developer.on ? Infinity : zoomLimitM(view);
  if (next === zoomLimit) return;
  zoomLimit = next;
  scene.limitZoom(next, playing ? comeDownView(view) : { atOnce: true });
};
/** The village nearest to where the camera looks. */
const homeNearView = () => {
  const { lat, lon } = scene.viewCenter;
  return nearestHome(sim.getView(), latLonToVec3(lat, lon));
};
const isFarFromHome = (): boolean =>
  zoomLimit < Infinity && (homeNearView()?.metres ?? 0) > RANK_ZOOM.lostM;

// The compass (M5-53) offers the heights that the rank allows.
const compass = createCompass(
  {
    stops: () => stopsWithin(zoomLimit),
    onStop: ({ rangeM }) => scene.flyTo({ rangeM }),
    onNorth: () => scene.flyTo({ heading: 0 }),
    hasHome: () => homeNearView() !== null,
    onHome: () => {
      const home = homeNearView()?.home;
      if (home) scene.flyTo({ at: home, rangeM: RANK_ZOOM.homeM });
    },
  },
  rightCorner,
);

// Raising effigies (M4-02): choose the effigy around a held place, or tap a place with it in the
// hand, confirm. The sim says at once whether it would refuse the place, and decides when the command is applied (also
// while paused: a paused tick applies commands without moving the clock).
const effigyFlow = new EffigyFlow<SurfaceHit>(() => sim.getView().faith.effigyCost);
/** True once the player sees the generated planet: until then nothing can be placed. */
let playing = false;
/** The clock stands still behind the loading box: no time passes that the player does not see. */
let clockHeld = true;
let heldY = 0;
const placeEffigyAt = (hit: SurfaceHit) =>
  ({ type: 'PlaceEffigy', position: { x: hit.dirX, y: hit.dirY, z: hit.dirZ } }) as const;
const effigyPrompt = createEffigyPrompt({
  onConfirm: () => {
    const place = effigyFlow.confirm();
    if (place) sim.enqueue(placeEffigyAt(place));
  },
  onCancel: () => {
    effigyFlow.cancel();
    hand.putAway();
  },
});
sim.on('EffigyBuilt', () => {
  effigyFlow.answered(null, performance.now());
  // The next one costs more: it is asked for anew.
  if (hand.power === 'placeEffigy') hand.putAway();
});
/** Asks whether to raise an effigy at a place of the screen, or tells why not. */
const askForEffigy = (hit: SurfaceHit | null, y: number, onWater: HoldPlace['onWater']): void => {
  heldY = y;
  effigyFlow.hold(hit, hit && (onWater ?? sim.check(placeEffigyAt(hit))), performance.now());
};

// Shaping land (M4-04): with a power on, one finger draws on the land.
const shapeDab = (miracle: ShapeLandKind, { dirX: x, dirY: y, dirZ: z }: SurfaceHit) =>
  ({ type: 'CastMiracle', miracle, target: { x, y, z } }) as const;
const shapeFlow = new ShapeFlow<SurfaceHit>({
  cost: SHAPE_LAND.cost,
  pick: (x, y) => scene.pick(x, y),
  check: (kind, hit) => sim.check(shapeDab(kind, hit)),
  cast: (kind, hit) => sim.enqueue(shapeDab(kind, hit)),
});

// Rain and lightning (M5-37): sent at once to a tapped or held place.
const skyMiracle = (miracle: SkyMiracleKind, { dirX: x, dirY: y, dirZ: z }: SurfaceHit) =>
  ({ type: 'CastMiracle', miracle, target: { x, y, z } }) as const;
const skyFlow = new SkyFlow<SurfaceHit>({
  check: (kind, hit) => sim.check(skyMiracle(kind, hit)),
  cast: (kind, hit) => sim.enqueue(skyMiracle(kind, hit)),
});

const offersIn = (view: SimView) =>
  powerOffers(view.faith, view.effigies.length, view.timeSpeed, powersIn(view), guide.line?.powers);

// The hand (M5-54): one button for all powers (`ui/powers.ts`).
const hand = new HandFlow({
  offers: () => {
    const view = sim.getView();
    return offersIn(view);
  },
  onPower: (power) => {
    effigyFlow.tap();
    skyFlow.used();
    shapeFlow.use(isShapeLand(power?.id) ? power.id : null);
    scene.setPowerUse(power?.use ?? null);
  },
});
const handControl = createHandControl(
  {
    onPress: () => {
      closeRing();
      ring.used();
      hand.press();
      // The god is about to act: what was asked before is over, and the fan has its place.
      effigyFlow.tap();
      closeInspector();
      closePerson();
    },
    onChoose: (power) => hand.choose(power, performance.now()),
    onPutAway: () => hand.putAway(),
    onClose: () => hand.close(),
  },
  rightCorner,
);

// The ring (M5-55): the same powers around a place that is held with none on.
type HeldPlace = HoldPlace & { readonly hit: SurfaceHit };
/** Why a power cannot be used at a place. The price is another matter, and the last the sim looks at. */
const barAt = (power: PowerId, { hit, onWater }: HeldPlace) => {
  const reason = isSkyMiracle(power)
    ? sim.check(skyMiracle(power, hit))
    : (onWater ?? sim.check(isShapeLand(power) ? shapeDab(power, hit) : placeEffigyAt(hit)));
  return reason === 'faith' ? null : reason;
};
const ring = new RingFlow<HeldPlace>({
  offers: () => {
    const view = sim.getView();
    return offersIn(view);
  },
  barredAt: (power, place) => {
    const reason = barAt(power, place);
    if (reason === null) return null;
    if (isSkyMiracle(power)) return skyRejectionText(power, reason);
    return isShapeLand(power)
      ? shapeRejectionText(power, reason, SHAPE_LAND.cost)
      : rejectionText(reason, 0);
  },
  nothingAt: (place) => {
    // Before the first effigy there is no other power.
    const canShape = sim.getView().effigies.length > 0;
    const reason = barAt(canShape ? 'raiseLand' : 'placeEffigy', place) ?? 'invalid';
    return canShape ? placeRejectionText(reason) : rejectionText(reason, 0);
  },
  onChoose: (power, { hit, onWater }) => {
    if (power === 'placeEffigy') askForEffigy(hit, heldY, onWater);
    // Once, here: not into the hand, where the next tap would send another.
    if (isSkyMiracle(power)) skyFlow.send(power, hit, performance.now());
    if (!isShapeLand(power)) return;
    hand.take(power);
    shapeFlow.dab(hit);
  },
});
const ringControl = createRingControl({
  onChoose: (power) => {
    ring.choose(power, performance.now());
    showRing();
  },
  onClose: () => closeRing(),
  onFocusLost: () => handControl.focus(),
});

/** The village that misses them, if one does. */
const missing = (person: EntityId) =>
  sim.getView().settlements.find((s) => s.lost?.person === person);
// The hand itself (M5-58): with no power on, a hold on somebody lifts them, and the finger carries.
const lift = new LiftFlow({
  under({ x, y }) {
    // Somebody comes before the tree they stand under.
    const id = scene.personAt(x, y);
    if (id !== null) {
      if (sim.check({ type: 'LiftPerson', person: id }) !== null) return null;
      const { persons } = sim.getView().people;
      const name = persons.find((p) => p.id === id)?.name;
      return name === undefined ? null : { kind: 'person', id, name };
    }
    const tree = scene.treeAt(x, y);
    if (tree === null || sim.check({ type: 'LiftTree', tree }) !== null) return null;
    return { kind: 'tree', id: tree, name: 'Tree' };
  },
  placeOf: (what) => onPage(what),
  groundAt: ({ x, y }) => scene.groundAt(x, y),
  homeAt(what, { x, y }) {
    if (what.kind === 'person') return missing(what.id) ? scene.homeNear(x, y, LIFT.signPx) : null;
    const home = scene.homeNear(x, y, LIFT.signPx);
    if (!home) return null;
    const { settlements, layouts } = sim.getView();
    const village = settlements.find((s) => s.home && isWithin(s.home, home, 1));
    const layout = layouts.find((l) => l.settlement === village?.id);
    return layout ? woodPlaceOf(layout) : null;
  },
  isHome(what, at) {
    if (what.kind === 'tree') {
      // Not a full one: the sim says so.
      const isThere = storeNear(sim.getView().layouts, at) !== undefined;
      return isThere && sim.check({ type: 'SetDownTree', position: at }) === null;
    }
    const village = missing(what.id);
    return village !== undefined && isHomeAt(village, at);
  },
  refusalAt({ kind }, position) {
    if (kind === 'tree') return sim.check({ type: 'SetDownTree', position });
    return sim.prepareSetDown(position)
      ? sim.check({ type: 'SetDownPerson', position })
      : undefined;
  },
  send: (command) => sim.enqueue(command),
});
const liftMark = createLiftMark();
/** Where somebody or a tree is on the page, at half their height; null: out of view. */
const onPage = ({ kind, id }: Lifted): { x: number; y: number } | null => {
  const at = kind === 'person' ? scene.locate(id) : scene.locateTree(id);
  return at?.isInSight ? { x: at.x, y: at.y } : null;
};
const cancelLift = (): void => {
  lift.cancel();
  showRing();
};
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // One thing at a time: whom the hand has, the sheet, the card.
  if (lift.carried) cancelLift();
  else if (personFlow.isFull) personFlow.collapse();
  else if (personFlow.isOpen) closePerson();
});
window.addEventListener('blur', cancelLift);
let liftFrameMs = 0;
const liftStats = new FrameStats(600);
const updateLift = (nowMs: number): void => {
  const t0 = performance.now();
  const { press } = scene;
  lift.press(playing ? press : null, hand.power === null && !isWorldCovered());
  if (lift.carried && isWorldCovered()) cancelLift();
  const { innerWidth: width, innerHeight: height } = window;
  const screen = { width, height, cancel: liftMark.cancel };
  const dtS = (nowMs - liftFrameMs) / 1000;
  const pan = lift.update(nowMs, dtS, sim.getView().held, screen);
  liftFrameMs = nowMs;
  if (pan) {
    const rangeM = (scene.cameraState.distance / PLANET_RADIUS - 1) * PLANET_RADIUS_M;
    scene.panCamera(pan.x, pan.y, panLimitM(rangeM, dtS));
  }
  const { hanging } = lift;
  const { what } = hanging ?? {};
  const over = hanging && { at: hanging.at, isDown: hanging.isDown };
  scene.setInHand(over && what?.kind === 'person' ? { person: what.id, ...over } : null);
  scene.setTreeInHand(over && what?.kind === 'tree' ? { tree: what.id, ...over } : null);
  const who = lift.aim ?? lift.carried;
  liftMark.update(
    who && {
      name: who.name,
      at: onPage(who),
      isCarried: lift.carried !== null,
      isOverCancel: lift.isOverCancel,
      isHome: lift.isHome,
    },
  );
  liftStats.record(nowMs, performance.now() - t0);
};

/** At once, not with the next frame: the world must be covered before another finger comes. */
const showRing = (): void => {
  scene.setCameraStill(ring.isOpen || lift.carried !== null);
  ringControl.update(ring.at, ring.items);
};
const closeRing = (): void => {
  ring.close();
  showRing();
};
sim.on('TerrainEdited', (e) => {
  shapeFlow.answered(e.metres > 0 ? 'raiseLand' : 'lowerLand', null, performance.now());
});
sim.on('CommandRejected', ({ command, reason }) => {
  const now = performance.now();
  if (command.type === 'SetFavourite') {
    if (reason === 'full') tell(FULL_NOTICE);
  } else if (command.type === 'LiftPerson' || command.type === 'LiftTree') {
    lift.refused(true, reason, now);
  } else if (command.type === 'SetDownPerson' || command.type === 'SetDownTree') {
    lift.refused(false, reason, now);
  } else if (command.type !== 'CastMiracle') effigyFlow.answered(reason, now);
  else if (isShapeLand(command.miracle)) shapeFlow.answered(command.miracle, reason, now);
  else skyFlow.refused(command.miracle, reason, now);
});
let editsShown: readonly TerrainEdit[] | null = null;
const updateShaping = (nowMs: number): void => {
  const { terrainEdits } = sim.getView();
  if (terrainEdits !== editsShown) {
    editsShown = terrainEdits;
    scene.setTerrainEdits(terrainEdits);
    // An open inspector and its pin follow the ground.
    if (inspected) {
      inspected = scene.snapToSurface(inspected);
      scene.setMarker(inspected);
      refreshInspector();
    }
  }
  shapeFlow.update(nowMs, scene.settled);
  const { brush } = shapeFlow;
  const { landing } = lift;
  // The ring on the ground shows where they would stand.
  const ground: BrushMark | null = landing && {
    at: landing.at,
    // As wide from everywhere: it has to be seen beside a finger.
    radiusM: Math.max(
      0.8,
      0.025 * (scene.cameraState.distance / PLANET_RADIUS - 1) * PLANET_RADIUS_M,
    ),
    kind: 'raiseLand',
    refused: landing.refused,
  };
  const land: BrushMark | null = brush && {
    at: { x: brush.place.dirX, y: brush.place.dirY, z: brush.place.dirZ },
    radiusM: SHAPE_LAND.radiusM,
    kind: brush.kind,
    refused: brush.refused,
  };
  scene.setBrush(land ?? ground);
  hand.update(nowMs);
  handControl.update(playing, hand.offers, hand.power, (guide.line?.powers.length ?? 0) > 0);
  ring.update(nowMs);
  showRing();
};

const isFireOn = (id: EntityId): boolean => {
  const s = sim.getView().settlements.find((x) => x.id === id);
  return s !== undefined && isFireLit(s.stocks, s.sky);
};
let settlementsShown: readonly SettlementView[] = [];
const updateEffigies = (nowMs: number): void => {
  const { effigies, settlements } = sim.getView();
  scene.setEffigies(effigies);
  scene.setTrees(sim.getView().trees);
  if (settlements !== settlementsShown) {
    settlementsShown = settlements;
    scene.setHomes(settlements.flatMap((s) => (s.home ? [s.home] : [])));
  }
  // The first look at the world is not hidden by its weather (M4-08), which returns once the first
  // effigy stands; an open card tells what is seen.
  scene.setOpeningSky(fog !== null && effigies.length === 0);
  if (inspected && scene.skyClearing !== inspectedSky && nowMs - lastInspectorRefresh > 500) {
    refreshInspector();
  }
  effigyFlow.update(nowMs);
  skyFlow.update(nowMs);
  const mark =
    effigyFlow.mark ??
    skyFlow.mark ??
    (ring.mark && { place: ring.mark.place.hit, refused: ring.mark.refused });
  scene.setEffigyMark(mark && { ...mark.place, refused: mark.refused });
  const isCardOpen = panel.visible || personPanel.visible;
  const isIdle = playing && !hand.isOpen && !ring.isOpen;
  updateWon(isIdle && !mark && !shapeFlow.brush);
  updateGuide(nowMs);
  isGuideRead = false;
  const isFree = isIdle && !isCardOpen;
  // What a control opens may lie over the card, and the text would shine through.
  const line = isFree && !won && !isWorldCovered() ? guide.line : null;
  // What came of the prayer is said once, over the standing hint of the power that is still on.
  const unlessTold = (view: EffigyPromptView): EffigyPromptView =>
    line?.step === null && view.kind === 'hint' ? { kind: 'none' } : view;
  const ofHand = unlessTold(hand.view(isFree && !mark));
  const shaping = unlessTold(shapeFlow.view(isFree));
  // Over everything else that could be said: the finger is on it.
  if (lift.view.kind !== 'none') effigyPrompt.update(lift.view, null);
  else if (skyFlow.view.kind !== 'none') effigyPrompt.update(skyFlow.view, mark ? heldY : null);
  else if (ofHand.kind !== 'none') effigyPrompt.update(ofHand, null);
  else if (ring.view.kind !== 'none') effigyPrompt.update(ring.view, mark ? heldY : null);
  else if (shaping.kind !== 'none') effigyPrompt.update(shaping, shapeFlow.fingerY);
  else {
    const view = effigyFlow.view(isFree && effigies.length === 0);
    const note = isFree ? limitNote.view(sim.getView().rank, nowMs) : view;
    isGuideRead = view.kind === 'none' && note.kind === 'none' && line !== null;
    if (view.kind !== 'none') effigyPrompt.update(view, mark ? heldY : null);
    else effigyPrompt.update(line && isGuideRead ? { kind: 'hint', text: line.text } : note, null);
  }
  const { press } = scene;
  // The ring that fills stands around whoever will rise, not beside them.
  const at = press && lift.aim ? onPage(lift.aim) : null;
  effigyPrompt.setPress(playing ? press && { ...press, ...at } : null);
};

// Saving (M4-05): regularly while playing, and at once when the page is hidden, which on a phone is
// often the last it hears.
const saveSource = (): SaveSource => {
  const { pitch: lat, yaw: lon, distance, heading = 0, lean } = scene.cameraState;
  return {
    view: sim.getView(),
    camera: {
      ...{ lat, lon, distance: distance / PLANET_RADIUS, heading },
      ...(lean !== undefined && { lean }),
    },
    guidance: guide.saved,
  };
};
const saveNow = (): void => {
  if (playing) slot?.flush(saveSource());
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveNow();
});
window.addEventListener('pagehide', saveNow);
// An effigy is too dear to lose with the seconds until the next regular save.
sim.on('EffigyBuilt', saveNow);
sim.on('PeopleSettled', ({ count, newcomers }) => {
  updateZoomLimit();
  tell(settledNotice(count, newcomers, zoomLimit < Infinity && sim.getView().rank === 'whisper'));
  refreshInspector();
  saveNow();
});
// The god has grown (M5-39). Saved at once: it is told only once.
sim.on('RankRose', () => {
  updateZoomLimit();
  const rise = (): void => {
    const { settlements } = sim.getView();
    const at = settlements.find((s) => s.home)?.home;
    scene.flyTo({ ...(at ? { at } : {}), rangeM: RANK_ZOOM.riseToM });
  };
  tell(villageRankNotice(zoomLimit < Infinity ? rise : null));
  saveNow();
});
sim.on('VillageWon', saveNow);
const playUnsaved = (): void => {
  window.location.search = unsavedWorldSearch(window.location.search, randomWorldSeed());
};
const saveControl = createSaveControl({
  question: () => {
    menu.close();
    return newWorldText(slot?.state ?? null);
  },
  onNewWorld: async () => {
    if (!slot) playUnsaved();
    else if (await slot.replace(newWorldSave(randomWorldSeed()))) window.location.reload();
    else return false;
    return true;
  },
  onPlayUnsaved: playUnsaved,
  onReload: () => window.location.reload(),
  onDismiss: (text) => {
    if (news[0]?.notice.text === text) news.shift();
  },
  onCancel: () => menu.focus(),
  menu: menu.groups.world,
});
/** How long the player sees news, such as that people came (ms). */
const NEWS_MS = 12_000;
/** Shown one after the other; the time of the first runs once the player sees the world. */
const news: { readonly notice: SaveNotice; until: number }[] = [];
function tell(notice: SaveNotice): void {
  // Once is enough, however often it comes to pass.
  if (news.some((n) => n.notice.text === notice.text)) return;
  news.push({ notice, until: Infinity });
}
const noSiteNews = createNoSiteNews();
const updateSaving = (nowMs: number): void => {
  if (playing) slot?.update(nowMs, saveSource());
  if (noSiteNews.update(sim.getView().settling)) tell(NO_SITE_NOTICE);
  // The moment the village is won stands alone; what else there is to tell waits.
  if (!won && news[0] && nowMs > news[0].until) news.shift();
  if (!won && news[0] && playing) news[0].until = Math.min(news[0].until, nowMs + NEWS_MS);
  // Out of the way of a question or refusal, whose card may need the place.
  const free =
    !won &&
    !effigyFlow.mark &&
    skyFlow.view.kind === 'none' &&
    !ring.mark &&
    shapeFlow.view(false).kind === 'none';
  const notice = (slot && saveNotice(slot.state)) ?? news[0]?.notice ?? null;
  const card = personFlow.isFull ? 'full' : personFlow.isOpen ? 'small' : null;
  saveControl.update(playing, free, notice, card);
};

// `?wildlife=0` keeps the wildlife off (perf comparisons, debugging).
const wildlifeOn = new URLSearchParams(window.location.search).get('wildlife') !== '0';
// `?ambient=0` the same for the insects, small fish, leaves and passing birds (M3-16).
const ambientOn = new URLSearchParams(window.location.search).get('ambient') !== '0';
// The light effects (M3-31): the player's choice on this device, or `?quality=low|high`.
const quality = createQualitySetting({
  search: window.location.search,
  storage: () => window.localStorage,
  touch: window.matchMedia('(pointer: coarse)').matches,
});
const scene = createPlanetScene(canvas, {
  quality: quality.value,
  wildlife: wildlifeOn,
  ambient: ambientOn,
  seed,
  startTick: sim.getView().tick,
  beforeFrame: (dt) => {
    const t0 = performance.now();
    // Nor does any behind the page of the menu.
    driver.frame(clockHeld || menu.isOpen ? 0 : dt);
    scene.setTime(driver.renderTick);
    updateZoomLimit();
    const view = sim.getView();
    scene.setWildlife(view.wildlife);
    scene.setFog(view.fog);
    scene.setVillages(view.layouts, isFireOn);
    scene.setSkyMiracles(view.showers, view.scorches);
    scene.setPeople(view.people, view.whereabouts);
    scene.setPrayers(view.prayers);
    updateLift(t0);
    updateShaping(t0);
    updateEffigies(t0);
    updateSaving(t0);
    updatePerson(t0);
    const goal = faithGoal(view.canRaiseEffigies, view.faith.effigyCost);
    faithReadout.update(playing ? view.faith : null, goal, view.timeSpeed, t0);
    const { lat, lon } = scene.viewCenter;
    // The fan needs its place.
    compass.update(
      playing && !hand.isOpen ? scene.heading : null,
      hand.power === null && isFarFromHome(),
    );
    const { believer, people } = view;
    believerButton.update(
      playing && believer !== null ? (findKin(people, believer)?.name ?? null) : null,
    );
    timeControl.update(driver.renderTick, view.timeSpeed, lat, lon, t0);
    timeControl.setCalled(!won && guide.line?.step === 'time');
    simStats.record(t0, performance.now() - t0);
    peopleMeter.frame(t0);
  },
  onFrame: (start, work) => {
    updatePointer(start);
    perfHud?.frame(start, work);
  },
  // The "Creating world..." overlay stays up until the terrain fades in (M3-01a).
  onReveal: () => {
    overlay.hide();
    clockHeld = false;
    if (!planetView) return;
    playing = true;
    if (wildlifeOn) wildlife.setPlanet(planetView.data);
  },
  onTap: (hit, herd, person, story) => {
    // Nothing to inspect on the bare ocean globe shown while the world is created (M3-01a).
    if (!planetView || effigyFlow.tap()) return;
    skyFlow.used();
    ring.used();
    closePerson();
    // What opens now may cover the place of a second tap.
    panel.yieldTaps();
    personPanel.yieldTaps();
    if (person !== null) {
      closeInspector();
      personFlow.openPerson(person, story ?? guide.storyOf(person, sim.getView()));
      return;
    }
    inspected = hit;
    inspectedHerd = herd;
    scene.setMarker(hit);
    if (hit) refreshInspector();
    else panel.hide();
  },
  onPlace: (hit, x, y, onWater) => {
    if (!playing) return;
    hand.used();
    ring.used();
    if (shapeFlow.power) shapeFlow.tap(x, y);
    else if (hand.power === 'placeEffigy') askForEffigy(hit, y, onWater);
    else if (isSkyMiracle(hand.power)) {
      heldY = y;
      skyFlow.send(hand.power, hit, performance.now());
    }
  },
  onSecondTap: () => {
    closeInspector();
    closePerson();
    effigyFlow.tap();
    skyFlow.used();
  },
  onHoldMove: (x, y, t) => {
    shapeFlow.move(x, y);
    lift.move({ x, y });
    ring.slide(x, y, t);
    showRing();
  },
  onHoldEnd: (t, isLift) => {
    shapeFlow.end();
    if (isLift) lift.release(performance.now());
    else lift.cancel();
    // A second finger moves the camera, and the place with it.
    if (isLift) ring.lift(t, performance.now());
    else ring.close();
    showRing();
  },
  onHold: (hit, x, y, onWater) => {
    // Another finger may have opened something meanwhile.
    if (!playing || isWorldCovered()) return false;
    hand.used();
    ring.used();
    closeInspector();
    closePerson();
    if (shapeFlow.power) {
      shapeFlow.start(x, y, performance.now());
      return true;
    }
    if (hand.power === 'placeEffigy') {
      askForEffigy(hit, y, onWater);
      return false;
    }
    if (isSkyMiracle(hand.power)) {
      heldY = y;
      skyFlow.send(hand.power, hit, performance.now());
      return false;
    }
    skyFlow.used();
    effigyFlow.tap();
    if (lift.lift({ x, y })) {
      showRing();
      return true;
    }
    // The sky has no place for a power.
    if (!hit) return false;
    heldY = y;
    ring.open({ hit, onWater }, { x, y }, ringControl.areas, performance.now());
    showRing();
    return ring.isOpen;
  },
});

// Lightning, of storms and of the god (M5-37).
sim.on('LightningStruck', ({ at }) => scene.strikeLightning(at));

// Prayers and their answers (M5-38).
sim.on('EventRecorded', ({ event }) => {
  if (guide.covers(event, sim.getView(), hints.isOn)) return;
  const notice = prayerNotice(event, sim.getView());
  if (notice) tell(notice);
});

// Talk that can be seen (M5-47).
sim.on('StoryTold', (talk) => scene.showTalk(talk));

/** Goes on with the saved world: the camera where it was (unless `?view=` says otherwise). */
const resumeGame = ({ planetGenVersion, camera }: SaveData): void => {
  if (isGroundRemade(planetGenVersion)) {
    const lost = sim.recheckEffigies().length;
    const gone = sim.recheckSettlements();
    const people = gone.length === 0 ? 'stayed' : gone.every((s) => s.home) ? 'moved' : 'homeless';
    console.info(
      `[save] planet v${planetGenVersion} remade, ${lost} effigies lost, settlement ${people}`,
    );
    tell(remadeNotice(lost, people));
    if (people === 'homeless') noSiteNews.told = true;
  }
  updateZoomLimit();
  if (!camera || hasView) return;
  const { lat: pitch, lon: yaw, distance, heading, lean } = camera;
  const state = { pitch, yaw, distance: distance * PLANET_RADIUS, heading };
  scene.setCamera(lean === undefined ? state : { ...state, lean });
};

/**
 * A new world begins (M5-40): the lone believer at the effigy of straw, the village beyond it, and
 * the camera as low as a whisper is (unless `?view=` says where to look). A planet with no place for
 * that is opened as before (M4-02): a glimpse of the ground where the first effigy can stand.
 */
const beginGame = (): void => {
  if (!world) return;
  const t0 = performance.now();
  const { tick } = sim.getView();
  const plan = planOpening({ world, seed, tick });
  if (plan) sim.begin(plan);
  console.info(`[opening] ${plan?.opening ?? 'none'} in ${(performance.now() - t0).toFixed(0)} ms`);
  const { lat, lon } = scene.viewCenter;
  if (hasView) fog?.reveal(latLonToVec3(lat, lon), START_GLIMPSE_RAD);
  updateZoomLimit();
  if (hasView) return;
  const { at, heading = 0, tilt = 0 } = comeDownView(sim.getView());
  if (plan && at) {
    const { lat: pitch, lon: yaw } = vec3ToLatLon(at);
    const distance = PLANET_RADIUS * (1 + RANK_ZOOM.limitM.whisper / PLANET_RADIUS_M);
    const state = { pitch, yaw, distance, heading };
    scene.setCamera(withTilt(state, PLANET_RADIUS, tilt));
    return;
  }
  const site = findStartSite(world);
  if (site) {
    const { lat: pitch, lon: yaw } = vec3ToLatLon(site);
    scene.setCamera({ pitch, yaw, distance: START_DISTANCE_FACTOR * PLANET_RADIUS });
  }
  fog?.reveal(site ?? latLonToVec3(lat, lon), START_GLIMPSE_RAD);
};

/** Once the planet exists: goes on with a saved world, or begins a new one. */
const openGame = (view: PlanetView): void => {
  world = createWorld(view, { terrain: scene.terrain });
  sim.setWorld(world);
  if (!saved || isUnopened(saved)) beginGame();
  const t0 = performance.now();
  sim.prepareArrival();
  console.info(`[people] prepared in ${(performance.now() - t0).toFixed(0)} ms`);
  if (saved && !isUnopened(saved)) resumeGame(saved);
};

const cameraSetting = createCameraSetting(() => window.localStorage);
scene.setCameraSettings(cameraSetting.value);
createCameraControl({
  setting: cameraSetting,
  onChange: (value) => scene.setCameraSettings(value),
  menu: menu.groups.camera,
});
createHintControl(hints, menu.groups.display);
createFavouritesButton({
  menu: menu.groups.people,
  onOpen: () => {
    menu.close();
    closeInspector();
    closePerson();
    personFlow.openFavourites();
  },
});
createQualityControl({
  setting: quality,
  onChange: (value) => scene.setQuality(value),
  menu: menu.groups.display,
});
createDeveloperControl({ developer, menu: menu.groups.developer });
// An open card tells more or less at once.
developer.watch(refreshInspector);
perfHud = createPerfHud({
  counters: () => {
    const v = sim.getView();
    const s = simStats.summary();
    return {
      ...scene.perf,
      sim: { tick: v.tick, speed: v.timeSpeed, stepMeanMs: s.workMeanMs, stepMaxMs: s.workMaxMs },
      people: v.whereabouts.length > 0 ? peopleMeter.stats(v.whereabouts.length) : null,
      weather: weather.getView() ? weather.stats : null,
    };
  },
  visible: perfFlag,
  developer,
  menu: menu.groups.developer,
});
if (perfFlag) {
  // Debug hook for automated perf reads (headless measurement); read-only, only with `?perf`.
  const hud = perfHud;
  (window as unknown as { __deityPerf?: () => unknown }).__deityPerf = () => hud.snapshot();
  // Camera and drawn-chunk hook for headless rotation scripts (M3-19); only with `?perf`.
  (window as unknown as { __deityDebug?: unknown }).__deityDebug = {
    get orbit() {
      return scene.debug.orbitState;
    },
    // M3-06: also `heading` and `tilt` (radians; tilt absent = automatic), and the pose.
    set orbit(s: {
      yaw: number;
      pitch: number;
      distance: number;
      heading?: number;
      tilt?: number;
    }) {
      scene.debug.orbitState = s;
    },
    camera: () => scene.debug.camera(),
    chunks: () => ({
      stats: scene.perf.chunks,
      drawn: scene.debug.drawnChunkKeys(),
      partial: scene.debug.partialChunkKeys(),
    }),
    vegetation: () => scene.debug.vegetation(),
    // M3-23: the vector overlay arrows (zoom level drawn, count, still building).
    arrows: () => scene.debug.arrows(),
    wildlife: () => ({ ...wildlife.stats, view: sim.getView().wildlife }),
    // M3-08: counters of the drawn animals, and the groups on screen.
    animals: () => scene.debug.wildlife(),
    herds: () => scene.debug.herds(),
    // M3-16: insects, fish, leaves and passing birds near the camera.
    ambient: () => scene.debug.ambient(),
    // M4-01: reveal more of the fog (degrees, radians) and count its texture uploads.
    reveal: (lat: number, lon: number, radius: number) =>
      fog?.reveal(latLonToVec3((lat * Math.PI) / 180, (lon * Math.PI) / 180), radius) ?? 0,
    fogUploads: () => scene.debug.fogUploads(),
    // M4-02: what is drawn of the effigies, and the sim's own list.
    effigies: () => ({ ...scene.debug.effigies(), all: sim.getView().effigies }),
    // M5-04: who is drawn, and where.
    people: () => scene.debug.people(),
    // M5-33: who believes what about which event, and what they feel for the god now.
    beliefs: () => beliefList(sim.getView()),
    // M5-35: main-thread cost per frame of the open card of a person.
    personCard: () => cardStats.summary(),
    // M5-45: how far the first minutes are, and what the pointer costs per frame.
    guide: () => ({ saved: guide.saved, line: guide.line, pointer: pointStats.summary() }),
    // M5-58: whom or what the finger has, and what the hand costs per frame.
    lift: () => ({
      ...{
        aim: lift.aim,
        carried: lift.carried,
        landing: lift.landing,
        stats: liftStats.summary(),
      },
      at: (id: EntityId) => onPage({ kind: 'person', id, name: '' }),
      // M5-59: which tree a point of the page means, and where one is on it.
      treeUnder: (x: number, y: number) => scene.treeAt(x, y),
      tree: (cell: number) => scene.locateTree(cell),
      treesNear: (at: { x: number; y: number; z: number }, metres: number) =>
        world?.treesNear(at, metres) ?? [],
    }),
    // M5-05: the huts, stores and fires.
    buildings: () => scene.debug.buildings(),
    // M5-37: showers, bolts and black places on screen; sends commands past the hand.
    skyMiracles: () => scene.debug.skyMiracles(),
    enqueue: (command: Command) => sim.enqueue(command),
    // M4-05: the save slot; and the sim's whole view.
    slot: () => slot && { state: slot.state, ...slot.stats },
    view: () => sim.getView(),
    // M4-04: the terrain edits, and whether they are on screen.
    edits: () => ({ all: sim.getView().terrainEdits, settled: scene.settled }),
  };
}

// A wildlife overlay is a still of the moment it is picked (its colours are baked into the chunks).
const showOverlay = (o: OverlaySpec | null): void => {
  let live: Float32Array | null = null;
  if (o && planetView) {
    const { grid } = planetView;
    live =
      o.id === FISH_OVERLAY_ID && world
        ? fishOverlayField(grid, world.fishStocks)
        : wildlifeOverlayField(o.id, sim.getView().wildlife, grid);
  }
  scene.setOverlay(o, live);
};
let overlays = overlayChoices(null);
const overlayControl = createOverlayControl({
  onPick: () => menu.closeAfterPick(),
  onChange: showOverlay,
  developer,
  menu: menu.groups.map,
});
overlayControl.setOptions(overlays);

// Planet data (M2-03) is built in a worker; until it arrives (and its first chunks are built) the
// scene shows a bare ocean globe (M3-01a).
const planet: Promise<PlanetResult> = requestPlanet(seed, {
  onProgress: (stage, _fraction, overall) => overlay.setProgress(stage, overall),
  // `?cache=0` bypasses the planet cache (M2-13): always generate (perf comparisons, debugging).
  cache: new URLSearchParams(window.location.search).get('cache') !== '0',
});
planet.then(
  (result) => {
    overlay.setProgress('terrain', 1);
    const { data } = result;
    console.info(
      `[planet] seed=${String(data.seed)} v${data.version} n=${data.gridN} cells=${data.cellCount} ` +
        `worker ${result.workerMs.toFixed(0)} ms (terrain detail ${result.detailMs.toFixed(0)} ms` +
        `${result.detailFromCache ? ', cached' : ''}), ` +
        `total ${result.totalMs.toFixed(0)} ms${result.fromCache ? ' (from cache)' : ''}`,
    );
    perfHud?.setPlanetTiming(result.workerMs, result.totalMs, result.fromCache);
    planetView = result.view;
    const t0 = performance.now();
    // The land of a saved world is never shown without the god's edits.
    scene.setTerrainEdits(sim.getView().terrainEdits);
    scene.setPlanet(result.view, result.detail);
    openGame(result.view);
    const t1 = performance.now();
    // `?weather=0` keeps the weather off (perf comparisons, debugging).
    if (new URLSearchParams(window.location.search).get('weather') !== '0') weather.setPlanet(data);
    console.info(
      `[planet] setPlanet ${(t1 - t0).toFixed(1)} ms, weather start ` +
        `${(performance.now() - t1).toFixed(1)} ms (main thread)`,
    );
    // The terrain is now planet-aware (M2-07): keep the pin on the new surface.
    if (inspected) {
      inspected = scene.snapToSurface(inspected);
      scene.setMarker(inspected);
    }
    overlays = overlayChoices(data);
    overlayControl.setOptions(overlays);
    refreshInspector();
  },
  (err: unknown) => {
    overlay.setError(err instanceof Error ? err.message : String(err));
    console.error(err);
    scene.showTerrain();
  },
);
