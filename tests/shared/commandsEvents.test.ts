import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  TIME_SPEEDS,
  isTimeSpeed,
  type Command,
  type CommandOf,
  type CommandType,
  type MiracleKind,
  type TimeSpeed,
} from '../../src/shared/commands';
import type { EventHandler, EventOf, GameEvent, GameEventType } from '../../src/shared/events';
import { assertNever, entityId, type EntityId } from '../../src/shared/types';
import { latLonToVec3 } from '../../src/shared/cubeSphere';

function describeCommand(cmd: Command): string {
  switch (cmd.type) {
    case 'PlaceEffigy':
      return 'effigy';
    case 'CastMiracle':
      return `miracle:${cmd.miracle}`;
    case 'SetTimeSpeed':
      return `speed:${cmd.speed}`;
    case 'LiftPerson':
      return `lift:${cmd.person}`;
    case 'SetDownPerson':
      return cmd.position ? 'set down' : 'put back';
    case 'LiftTree':
      return `lift tree:${cmd.tree}`;
    case 'SetDownTree':
      return cmd.position ? 'lay down' : 'put back';
    case 'SetFavourite':
      return `${cmd.on ? 'star' : 'unstar'}:${cmd.person}`;
    default:
      return assertNever(cmd);
  }
}

function describeEvent(ev: GameEvent): string {
  switch (ev.type) {
    case 'EffigyBuilt':
      return `built:${ev.effigyId}@${ev.tick}`;
    case 'FogRevealed':
      return `fog:${ev.radius}@${ev.tick}`;
    case 'PeopleSettled':
      return `settled:${ev.count}@${ev.tick}`;
    case 'TerrainEdited':
      return `edited:${ev.metres}@${ev.tick}`;
    case 'EventRecorded':
      return `recorded:${ev.event.kind}@${ev.event.tick}`;
    case 'StoryTold':
      return `told:${ev.teller}->${ev.listener}:${ev.heard}@${ev.tick}`;
    case 'CommandRejected':
      return `rejected:${ev.command.type}:${ev.reason}@${ev.tick}`;
    case 'DayStarted':
      return `day:${ev.day}@${ev.tick}`;
    case 'SeasonChanged':
      return `season:${ev.season}/${ev.year}@${ev.tick}`;
    case 'LightningStruck':
      return `lightning:${ev.house}@${ev.tick}`;
    case 'TimeSpeedChanged':
      return `speed:${ev.previous}->${ev.speed}@${ev.tick}`;
    case 'StormStarted':
      return `storm:${ev.stormId}+${ev.intensity}@${ev.tick}`;
    case 'StormEnded':
      return `storm:${ev.stormId}-@${ev.tick}`;
    case 'VillageWon':
      return `won:${ev.settlementId}@${ev.tick}`;
    case 'RankRose':
      return `rank:${ev.rank}@${ev.tick}`;
    case 'SnowfallStarted':
      return `snow@${ev.tick}`;
    case 'DroughtStarted':
      return `drought@${ev.tick}`;
    case 'FloodStarted':
      return `flood:${ev.flowFactor}@${ev.tick}`;
    default:
      return assertNever(ev);
  }
}

describe('commands', () => {
  const target = latLonToVec3(0.3, 1.1);

  it('switches exhaustively over the union', () => {
    expect(describeCommand({ type: 'PlaceEffigy', position: target })).toBe('effigy');
    expect(describeCommand({ type: 'CastMiracle', miracle: 'rain', target })).toBe('miracle:rain');
    expect(describeCommand({ type: 'SetTimeSpeed', speed: 10 })).toBe('speed:10');
  });

  it('are plain JSON-serializable data', () => {
    const cmd: Command = { type: 'CastMiracle', miracle: 'raiseLand', target };
    expect(JSON.parse(JSON.stringify(cmd))).toEqual(cmd);
  });

  it('has the expected type-level shape', () => {
    expectTypeOf<CommandType>().toEqualTypeOf<
      | 'PlaceEffigy'
      | 'CastMiracle'
      | 'SetTimeSpeed'
      | 'LiftPerson'
      | 'SetDownPerson'
      | 'LiftTree'
      | 'SetDownTree'
      | 'SetFavourite'
    >();
    expectTypeOf<CommandOf<'SetTimeSpeed'>['speed']>().toEqualTypeOf<TimeSpeed>();
    expectTypeOf<MiracleKind>().toEqualTypeOf<'rain' | 'lightning' | 'raiseLand' | 'lowerLand'>();
    expectTypeOf<CommandOf<'CastMiracle'>['miracle']>().toEqualTypeOf<MiracleKind>();
  });
});

describe('time speeds', () => {
  it('validates untyped values', () => {
    expect(TIME_SPEEDS).toEqual([0, 1, 2, 4, 10, 100]);
    for (const s of TIME_SPEEDS) expect(isTimeSpeed(s)).toBe(true);
    for (const s of [3, -1, '1', null, NaN, 1.5]) expect(isTimeSpeed(s)).toBe(false);
  });
});

describe('events', () => {
  const ev: GameEvent = {
    type: 'EffigyBuilt',
    effigyId: entityId(7),
    position: latLonToVec3(0, 0),
    tick: 42,
  };

  it('switches exhaustively over the union', () => {
    expect(describeEvent(ev)).toBe('built:7@42');
    expect(
      describeEvent({ type: 'FogRevealed', center: latLonToVec3(0, 0), radius: 0.25, tick: 3 }),
    ).toBe('fog:0.25@3');
    expect(describeEvent({ type: 'DayStarted', day: 2, tick: 19200 })).toBe('day:2@19200');
    expect(describeEvent({ type: 'SeasonChanged', season: 3, year: 1, tick: 5 })).toBe(
      'season:3/1@5',
    );
    expect(describeEvent({ type: 'TimeSpeedChanged', speed: 0, previous: 1, tick: 9 })).toBe(
      'speed:1->0@9',
    );
    const position = latLonToVec3(0.5, 1);
    const weather: GameEvent[] = [
      { type: 'StormStarted', stormId: 4, position, intensity: 0.6, tick: 10 },
      { type: 'StormEnded', stormId: 4, position, tick: 20 },
      { type: 'SnowfallStarted', position, tick: 30 },
      { type: 'DroughtStarted', position, tick: 40 },
      { type: 'FloodStarted', position, flowFactor: 3.5, tick: 50 },
    ];
    expect(weather.map(describeEvent)).toEqual([
      'storm:4+0.6@10',
      'storm:4-@20',
      'snow@30',
      'drought@40',
      'flood:3.5@50',
    ]);
    for (const e of weather) expect(JSON.parse(JSON.stringify(e))).toEqual(e);
  });

  it('are plain JSON-serializable data', () => {
    expect(JSON.parse(JSON.stringify(ev))).toEqual(ev);
  });

  it('EventOf / EventHandler narrow by type', () => {
    expectTypeOf<GameEventType>().toEqualTypeOf<
      | 'EffigyBuilt'
      | 'FogRevealed'
      | 'PeopleSettled'
      | 'RankRose'
      | 'VillageWon'
      | 'TerrainEdited'
      | 'LightningStruck'
      | 'EventRecorded'
      | 'StoryTold'
      | 'CommandRejected'
      | 'DayStarted'
      | 'SeasonChanged'
      | 'TimeSpeedChanged'
      | 'StormStarted'
      | 'StormEnded'
      | 'SnowfallStarted'
      | 'DroughtStarted'
      | 'FloodStarted'
    >();
    expectTypeOf<EventOf<'FogRevealed'>['radius']>().toEqualTypeOf<number>();
    expectTypeOf<EventHandler<'EffigyBuilt'>>().parameter(0).toHaveProperty('effigyId');
    expectTypeOf<EventOf<'EffigyBuilt'>['effigyId']>().toEqualTypeOf<EntityId>();
  });
});

describe('types', () => {
  it('entityId validates', () => {
    expect(entityId(0)).toBe(0);
    expect(() => entityId(-1)).toThrow(RangeError);
    expect(() => entityId(1.5)).toThrow(RangeError);
  });

  it('assertNever throws at runtime', () => {
    expect(() => assertNever('oops' as never)).toThrow('Unexpected value');
  });
});
