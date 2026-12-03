import { Authoring, WorldRejected, emptyWorld, grant, nodeId } from "../engine";
import { Table, node } from "./base";

/**
 * Level 5 · ASK. Your worth is 7 (a glowing line). They open with 5. You set your ask; they
 * meet you halfway (rounded up). Ask more than 11 and the door closes. Accepting their first
 * stone leaves you at 5. Every ask is a reviewed authoring ticket: the drag previews where the
 * scale would settle, the 🔏 seal confirms exactly that ticket. Their stone is outside your
 * grant, so trying to move it is refused by the engine (authority) — ✋ it's theirs.
 */
export const WORTH = 7;
export const OFFER = 5;
export const CEILING = 11;
export const MAX = 12;
export const COL_X = { ask: 110, offer: 290 } as const;
export const yOf = (v: number) => 640 - v * 40;
export const vOf = (y: number) => Math.max(1, Math.min(MAX, Math.round((640 - y) / 40)));

export function askWorld() {
  return new Table({
    ...emptyWorld("gohar-ask"),
    nodes: [node("ask", "stone", COL_X.ask, yOf(OFFER)), node("offer", "stone", COL_X.offer, yOf(OFFER)), node("worth", "line", 200, yOf(WORTH))],
  });
}
export const askOf = (t: Table) => vOf(t.at("ask")!.y);
export function deal(ask: number) {
  if (ask > CEILING) return { walked: true, value: 0 };
  return { walked: false, value: ask <= OFFER ? OFFER : Math.ceil((ask + OFFER) / 2) };
}
export const won = (d: { walked: boolean; value: number }) => !d.walked && d.value >= WORTH;
export const advice = (d: { walked: boolean; value: number }) => (d.walked ? "lower" : d.value < WORTH ? "higher" : undefined);

export function reviewer(t: Table) {
  const { authoring, review } = new Authoring(t.execution).reviewed(grant("gohar-ask", ["ask"]));
  return {
    preview(id: "ask" | "offer", value: number) {
      const base = t.read();
      const from = t.at(id)!;
      const r = review(base);
      const ticket = r.preview(() => authoring.stageEdits([{ kind: "move", id: nodeId(id), edit: { translate: { x: 0, y: yOf(value) - from.y } } }], base));
      if (!ticket || ticket instanceof WorldRejected) return { refused: ticket ?? new WorldRejected({ world: "gohar-ask", reason: "proposal" }) } as const;
      // the ticket carries the reviewed view: read the would-be ask from it, not from our input
      const n = ticket.view.document.nodes.find((x) => x.id === id)!;
      return { ticket, would: deal(vOf(n.pose.y)), confirm: () => r.confirm(ticket), cancel: () => r.cancel() } as const;
    },
  };
}
