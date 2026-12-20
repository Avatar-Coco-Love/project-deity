/**
 * Binary min-heap of cell indices keyed by a float, on preallocated typed arrays (no per-push
 * allocation). Ties are broken by insertion order (first in, first out), so pops are fully
 * deterministic and flats are flooded breadth-first.
 */
export class CellMinHeap {
  private readonly keys: Float64Array;
  private readonly seqs: Float64Array;
  private readonly cells: Int32Array;
  private count = 0;
  private nextSeq = 0;

  /** `capacity`: the most entries held at once. */
  constructor(capacity: number) {
    this.keys = new Float64Array(capacity);
    this.seqs = new Float64Array(capacity);
    this.cells = new Int32Array(capacity);
  }

  get size(): number {
    return this.count;
  }

  /** Key of the entry {@link pop} would return. Undefined behaviour when empty. */
  peekKey(): number {
    return this.keys[0] as number;
  }

  push(cell: number, key: number): void {
    if (this.count >= this.cells.length) throw new RangeError('CellMinHeap capacity exceeded');
    const seq = this.nextSeq++;
    let i = this.count++;
    const keys = this.keys;
    const seqs = this.seqs;
    const cells = this.cells;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pk = keys[p] as number;
      if (pk < key || (pk === key && (seqs[p] as number) < seq)) break;
      keys[i] = pk;
      seqs[i] = seqs[p] as number;
      cells[i] = cells[p] as number;
      i = p;
    }
    keys[i] = key;
    seqs[i] = seq;
    cells[i] = cell;
  }

  /** Removes and returns the cell with the smallest key (earliest pushed among equals). */
  pop(): number {
    if (this.count === 0) throw new RangeError('CellMinHeap is empty');
    const keys = this.keys;
    const seqs = this.seqs;
    const cells = this.cells;
    const top = cells[0] as number;
    const n = --this.count;
    if (n === 0) return top;
    const key = keys[n] as number;
    const seq = seqs[n] as number;
    const cell = cells[n] as number;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      const r = c + 1;
      if (r < n) {
        const ck = keys[c] as number;
        const rk = keys[r] as number;
        if (rk < ck || (rk === ck && (seqs[r] as number) < (seqs[c] as number))) c = r;
      }
      const ck = keys[c] as number;
      if (key < ck || (key === ck && seq < (seqs[c] as number))) break;
      keys[i] = ck;
      seqs[i] = seqs[c] as number;
      cells[i] = cells[c] as number;
      i = c;
    }
    keys[i] = key;
    seqs[i] = seq;
    cells[i] = cell;
    return top;
  }
}
