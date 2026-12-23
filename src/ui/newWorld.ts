/** A seed for a new world (M4-05): the only chance in the game that is not seeded. */
export function randomWorldSeed(): number {
  // As `parseWorldSeed` reads it back from an address: a number of up to 9 digits.
  return (crypto.getRandomValues(new Uint32Array(1))[0] as number) % 1_000_000_000;
}

/** The address of a world played without saving, keeping the other parameters. */
export function unsavedWorldSearch(search: string, seed: number): string {
  const q = new URLSearchParams(search);
  q.set('seed', String(seed));
  q.delete('tick');
  return `?${q.toString()}`;
}
