import { Effect, Exit } from "effect";
import { Authoring, FeedbackRejected, WorldRejected, emptyWorld, grant, nodeId, runConvergence } from "../engine";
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
/**
 * The haggle is a real convergence: each round you give a quarter of the gap and they give a
 * quarter back, until the stones meet (residual < 0.05). The exact condition "they stay at the
 * table" requires your opening to stay within their ceiling; otherwise the engine reports it unmet.
 * The deal is where it converged (rounded up); the previews are the rounds we animate.
 */
export function haggle(ask: number) {
  const mine = Math.max(ask, OFFER);
  const exit = Effect.runSyncExit(
    runConvergence({
      initial: { mine, theirs: OFFER, opened: mine },
      step: (s) => {
        const gap = s.mine - s.theirs;
        return { mine: s.mine - gap / 4, theirs: s.theirs + gap / 4, opened: s.opened };
      },
      residual: (_, n) => Math.abs(n.mine - n.theirs),
      exact: [{ id: "they-stay", test: (c) => c.opened <= CEILING }],
      tolerance: 0.05,
      stepWork: 1,
      limits: { maxIterations: 64, maxWork: 1000, maxPreviews: 24, yieldEvery: 8 },
    }),
  );
  if (Exit.isSuccess(exit)) {
    const v = exit.value;
    return { walked: false, value: Math.ceil((v.value.mine + v.value.theirs) / 2 - 1e-6), rounds: v.previews.map((p) => p.state), unmet: [] as string[] };
  }
  const err = findRejected(exit);
  return { walked: true, value: 0, rounds: (err?.previews ?? []).map((p) => p.state as { mine: number; theirs: number }), unmet: [...(err?.unmet ?? ["they-stay"])] };
}
function findRejected(exit: Exit.Exit<unknown, unknown>): FeedbackRejected | undefined {
  let found: FeedbackRejected | undefined;
  const walk = (x: unknown, depth = 0) => {
    if (found || !x || typeof x !== "object" || depth > 6) return;
    if (x instanceof FeedbackRejected) { found = x; return; }
    for (const v of Object.values(x as object)) walk(v, depth + 1);
  };
  walk(exit);
  return found;
}
export function deal(ask: number) {
  const h = haggle(ask);
  return { walked: h.walked, value: h.value };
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
