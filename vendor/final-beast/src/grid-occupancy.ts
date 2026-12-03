import { Data, Result } from "effect";

export type Cell = Readonly<{ column: number; row: number }>;
type Footprint<Key> = Readonly<{ owner: Key; cells: readonly Cell[] }>;

export class OccupancyRejected extends Data.TaggedError("OccupancyRejected")<{
  readonly reason: "coordinate" | "occupied";
  readonly cell: Cell;
}> {}

const key = (column: number, row: number) => `${column}:${row}`;

/** A discrete four-neighbour map. It deliberately knows nothing about contours or pixels. */
export function gridOccupancy<Key>(pieces: readonly Footprint<Key>[]) {
  const slots = new Map<string, { readonly cell: Cell; readonly owner: Key }>();
  for (const { owner, cells } of pieces) {
    for (const { column, row } of cells) {
      const cell = { column, row };
      if (!Number.isSafeInteger(column) || !Number.isSafeInteger(row)) {
        return Result.fail(new OccupancyRejected({ reason: "coordinate", cell }));
      }
      const id = key(column, row);
      if (slots.has(id)) return Result.fail(new OccupancyRejected({ reason: "occupied", cell }));
      slots.set(id, { cell, owner });
    }
  }

  const components: Cell[][] = [];
  const remaining = new Set(slots.keys());
  for (const [id, { cell }] of slots) {
    if (!remaining.delete(id)) continue;
    const group = [cell];
    for (const { column, row } of group) {
      for (const neighbour of [
        key(column + 1, row),
        key(column - 1, row),
        key(column, row + 1),
        key(column, row - 1),
      ]) {
        if (remaining.delete(neighbour)) group.push(slots.get(neighbour)!.cell);
      }
    }
    components.push(group);
  }
  return Result.succeed({
    ownerAt: ({ column, row }: Cell) => slots.get(key(column, row))?.owner,
    cells: [...slots.values()],
    components,
  });
}
