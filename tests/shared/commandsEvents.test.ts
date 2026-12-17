import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Command, CommandOf, CommandType, MiracleKind } from '../../src/shared/commands';
import type { EventHandler, EventOf, GameEvent, GameEventType } from '../../src/shared/events';
import { assertNever, entityId, type EntityId } from '../../src/shared/types';
import { latLonToVec3 } from '../../src/shared/cubeSphere';

function describeCommand(cmd: Command): string {
  switch (cmd.type) {
    case 'PlaceEffigy':
      return 'effigy';
    case 'CastMiracle':
      return `miracle:${cmd.miracle}`;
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
    default:
      return assertNever(ev);
  }
}

describe('commands', () => {
  const target = latLonToVec3(0.3, 1.1);

  it('switches exhaustively over the union', () => {
    expect(describeCommand({ type: 'PlaceEffigy', position: target })).toBe('effigy');
    expect(describeCommand({ type: 'CastMiracle', miracle: 'rain', target })).toBe('miracle:rain');
  });

  it('are plain JSON-serializable data', () => {
    const cmd: Command = { type: 'CastMiracle', miracle: 'raiseLand', target };
    expect(JSON.parse(JSON.stringify(cmd))).toEqual(cmd);
  });

  it('has the expected type-level shape', () => {
    expectTypeOf<CommandType>().toEqualTypeOf<'PlaceEffigy' | 'CastMiracle'>();
    expectTypeOf<MiracleKind>().toEqualTypeOf<'rain' | 'raiseLand'>();
    expectTypeOf<CommandOf<'CastMiracle'>['miracle']>().toEqualTypeOf<MiracleKind>();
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
  });

  it('are plain JSON-serializable data', () => {
    expect(JSON.parse(JSON.stringify(ev))).toEqual(ev);
  });

  it('EventOf / EventHandler narrow by type', () => {
    expectTypeOf<GameEventType>().toEqualTypeOf<'EffigyBuilt' | 'FogRevealed'>();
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
