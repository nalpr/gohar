import { emptyWorld, readWorld, writeWorld, WorldRejected } from "../engine";
import { Table, node } from "./base";

/**
 * Progress is itself a World document: six star nodes that rise into the crown row (y < 50)
 * when a level is won. Saved with writeWorld, restored with readWorld (schema-checked), and the
 * won set is read back by semantic query — never from a side flag.
 */
export const LEVELS = 6;
const KEY = "gohar.crown.v1";
export function freshCrown() {
  return new Table({ ...emptyWorld("gohar-crown"), nodes: Array.from({ length: LEVELS }, (_, i) => node(`star-${i}`, "star", 40 + i * 64, 100)) });
}
export function loadCrown(store: Pick<Storage, "getItem"> | undefined) {
  const text = store?.getItem(KEY);
  if (!text) return freshCrown();
  const doc = readWorld(text);
  return doc instanceof WorldRejected ? freshCrown() : new Table(doc);
}
export function saveCrown(t: Table, store: Pick<Storage, "setItem"> | undefined) {
  store?.setItem(KEY, writeWorld(t.read().document));
}
export function crown(t: Table, level: number) {
  const p = t.at(`star-${level}`)!;
  return p.y < 50 ? t.read() : t.moveTo(`star-${level}`, p.x, 20);
}
/** Engine fact: the won levels (stars inside the crown row, left to right). */
export function wonLevels(t: Table) {
  return t.within("star", { x: 0, y: 0, w: 400, h: 50 }, "x").map((id) => Number(id.split("-")[1]));
}
