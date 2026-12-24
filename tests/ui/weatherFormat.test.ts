import { describe, expect, it } from 'vitest';
import type { WeatherSample } from '../../src/sim/weather/view';
import { weatherRows, weatherSummary, windFrom, windWords } from '../../src/ui/weatherFormat';

const sample = (over: Partial<WeatherSample> = {}): WeatherSample => ({
  temperature: 14.26,
  cloud: 0.4,
  precipitation: 0,
  humidity: 0.62,
  windEast: 3,
  windNorth: 4,
  pressure: 1009.4,
  storm: 0,
  snow: false,
  ...over,
});

describe('windFrom', () => {
  it('names the direction the wind comes from', () => {
    expect(windFrom(0, 0)).toBe('calm');
    expect(windFrom(0, -5)).toBe('N');
    expect(windFrom(-5, 0)).toBe('E');
    expect(windFrom(0, 5)).toBe('S');
    expect(windFrom(5, 0)).toBe('W');
    expect(windFrom(5, 5)).toBe('SW');
    expect(windFrom(-5, -5)).toBe('NE');
  });
});

describe('windWords', () => {
  it('tells force and origin in words', () => {
    expect(windWords(0.2, 0.1)).toBe('Calm');
    expect(windWords(3, 3)).toBe('Light, from the southwest');
    expect(windWords(-8, 0)).toBe('Fresh, from the east');
    expect(windWords(0, -12)).toBe('Strong, from the north');
    expect(windWords(0, 20)).toBe('Very strong, from the south');
    expect(windWords(Number.NaN, 0)).toBe('Calm');
  });
});

describe('weatherSummary', () => {
  it('classifies the sky', () => {
    expect(weatherSummary(sample({ cloud: 0.1 }))).toBe('Clear');
    expect(weatherSummary(sample({ cloud: 0.3 }))).toBe('Partly cloudy');
    expect(weatherSummary(sample({ cloud: 0.6 }))).toBe('Cloudy');
    expect(weatherSummary(sample({ cloud: 0.9 }))).toBe('Overcast');
    expect(weatherSummary(sample({ precipitation: 4 }))).toBe('Rain');
    expect(weatherSummary(sample({ precipitation: 20 }))).toBe('Heavy rain');
    expect(weatherSummary(sample({ precipitation: 4, snow: true }))).toBe('Snow');
    expect(weatherSummary(sample({ precipitation: 20, snow: true }))).toBe('Heavy snow');
    expect(weatherSummary(sample({ storm: 0.7 }))).toBe('Storm');
    expect(weatherSummary(sample({ storm: 0.7, snow: true }))).toBe('Snowstorm');
  });
});

describe('weatherRows', () => {
  it('formats the readouts and the river flow', () => {
    const rows = weatherRows(sample({ precipitation: 3.25, snow: true }), null);
    const value = (label: string) => rows.find((r) => r.label === label)?.value;
    expect(rows.map((r) => r.label)).toEqual([
      'Weather',
      'Air temperature',
      'Cloud cover',
      'Precipitation',
      'Wind',
      'Humidity',
      'Pressure',
    ]);
    expect(value('Air temperature')).toBe('14.3 °C');
    expect(value('Cloud cover')).toBe('40 %');
    expect(value('Precipitation')).toBe('3.3 mm/day (snow)');
    expect(value('Wind')).toBe('5.0 m/s from SW');
    expect(value('Humidity')).toBe('62 %');
    expect(value('Pressure')).toBe('1009 hPa');
    const withRiver = weatherRows(sample(), { flowFactor: 2.756, flooding: true });
    expect(withRiver[withRiver.length - 1]).toMatchObject({
      label: 'River flow',
      value: '2.76x annual mean, flooding',
    });
    expect(weatherRows(sample({ temperature: Number.NaN }), null)[1]?.value).toBe('\u2014 °C');
  });
});
