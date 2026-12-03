import { Authoring, WorldRejected, chooseSnap, defineSnapRules, emptyWorld, grant, makePath, nodeId } from "../engine";
import { Table, must, node } from "./base";

/**
 * Level 2 · FIRST. Eight jewels run down a golden river (a final-beast path). Cups along the
 * river catch in river order, each up to its size; the 🕳 leak (everyday spending) sits fixed
 * mid-river and swallows whatever reaches it. Pay 👑 and 🏠 before the leak.
 * Moves go through reviewed authoring: a drag previews a ticket, the drop confirms it; the leak
 * is outside the grant, so the engine refuses it (authority) and the coach shows ✋.
 */
export const INCOME = 8;
export const cups = { crown: 3, home: 5, joy: 2 } as const;
export type Cup = keyof typeof cups;
export const river = {
  start: { x: 200, y: 70 },
  segments: [
    { kind: "cubic" as const, first: { x: 380, y: 140 }, second: { x: 380, y: 230 }, to: { x: 200, y: 290 } },
    { kind: "cubic" as const, first: { x: 20, y: 350 }, second: { x: 20, y: 440 }, to: { x: 200, y: 500 } },
    { kind: "cubic" as const, first: { x: 380, y: 560 }, second: { x: 330, y: 640 }, to: { x: 200, y: 660 } },
  ],
};
export const metric = must(must(makePath(river), "path").in({ kind: "local" }), "metric");
export const at = (p: number) => must(metric.sample({ kind: "proportion", value: p }, "clamp"), "sample").position;
/** Slot proportions along the river; the leak is fixed between slot 2 and slot 3. */
export const slotP = [0.16, 0.42, 0.88] as const;
export const leakP = 0.66;

export function firstWorld() {
  const s = slotP.map(at);
  const l = at(leakP);
  return new Table({
    ...emptyWorld("gohar-first"),
    nodes: [
      node("joy", "cup", s[0]!.x, s[0]!.y),
      node("home", "cup", s[1]!.x, s[1]!.y),
      node("crown", "cup", s[2]!.x, s[2]!.y),
      node("leak", "cup", l.x, l.y),
    ],
  });
}

/** River order of the cups: semantic query for every cup, sorted by distance along the path. */
export function order(t: Table): string[] {
  return t
    .ordered("cup", "y")
    .map((id) => ({ id, d: must(metric.closest(t.at(id)!), "closest").distance }))
    .sort((a, b) => a.d - b.d)
    .map((x) => x.id);
}
/** Who catches what: fill each cup in river order; the leak eats the rest. */
export function flow(t: Table) {
  let left = INCOME;
  const got: Record<string, number> = {};
  for (const id of order(t)) {
    const take = id === "leak" ? left : Math.min(left, cups[id as Cup]);
    got[id] = take;
    left -= take;
  }
  return got as Record<Cup | "leak", number>;
}
export const won = (g: Record<Cup | "leak", number>) => g.crown === cups.crown && g.home === cups.home;
export const advice = (g: Record<Cup | "leak", number>): Cup | undefined => (g.crown < cups.crown ? "crown" : g.home < cups.home ? "home" : undefined);

/** Snap guides (engine spatial tool): each slot is a guide; enter 90, leave 110 (latched). */
export const slotGuides = defineSnapRules({ enter: 90, leave: 110, guides: slotP.map((p, i) => ({ id: `slot-${i}`, at: at(p), priority: 0 })) });
export function snapSlot(p: { x: number; y: number }, latched?: string) {
  const g = chooseSnap(slotGuides, p, latched);
  return g ? Number(g.id.split("-")[1]) : undefined;
}

/** Reviewed authoring over cups only (never the leak). */
export function reviewer(t: Table) {
  const issuer = new Authoring(t.execution);
  const { authoring, review } = issuer.reviewed(grant("gohar-first", ["crown", "home", "joy"]));
  /** Stage swapping `id` into slot `i` (the occupant takes `id`'s old place). */
  const stage = (id: string, i: number) => {
    const target = at(slotP[i]!);
    const from = t.at(id)!;
    const occupant = (["crown", "home", "joy"] as const).find((c) => c !== id && Math.hypot(t.at(c)!.x - target.x, t.at(c)!.y - target.y) < 1);
    const edits = [{ kind: "move" as const, id: nodeId(id), edit: { translate: { x: target.x - from.x, y: target.y - from.y } } }];
    if (occupant) edits.push({ kind: "move", id: nodeId(occupant), edit: { translate: { x: from.x - target.x, y: from.y - target.y } } });
    return edits;
  };
  return {
    /** Preview a ticket (ghost); returns the would-be flow, or the engine's refusal. */
    preview(id: string, i: number) {
      const base = t.read();
      const r = review(base);
      const ticket = r.preview(() => authoring.stageEdits(stage(id, i), base));
      if (!ticket || ticket instanceof WorldRejected) return { refused: ticket ?? new WorldRejected({ world: "gohar-first", reason: "proposal" }) } as const;
      return { ticket, confirm: () => r.confirm(ticket), cancel: () => r.cancel() } as const;
    },
  };
}
