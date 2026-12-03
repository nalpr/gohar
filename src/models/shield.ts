import { definitionId, definitionVersion, emptyWorld, instanceId, nodeId, transformAt, type ReusableDefinition } from "../engine";
import { Table, must, node } from "./base";

/**
 * Level 4 · SHIELD. A reusable vault construction with one public parameter, `months`
 * (1…6); the engine repeats one slot node per month. Six calm moons each leave one spare
 * jewel: it fills the vault first, the rest goes to ✨. Then a storm of four moons with no
 * income: each moon costs one jewel from the vault. Survive the storm and keep some joy.
 */
export const CALM = 6;
export const STORM = 4;
const ref = (id: string) => ({ kind: "ref" as const, id });
export const vaultDef: ReusableDefinition = {
  id: definitionId("vault"),
  version: definitionVersion(1),
  parameters: { inputs: [{ id: "months", visibility: "public", type: { kind: "integer", min: 1, max: 6 }, default: 2 }], rules: [] },
  construction: { nodes: [{ id: nodeId("box"), kind: "vault", parent: null, pose: transformAt(0, 0) }, { id: nodeId("slots"), kind: "frame", parent: null, pose: transformAt(0, -20) }], paths: [], edges: [] },
  children: [],
  pathExtents: [],
  repeat: { frame: nodeId("slots"), kind: "slot", step: { x: 0, y: -46 }, count: ref("months"), max: 6, anchor: "slot" },
  anchors: [],
};
export const VAULT = { x: 120, y: 600 } as const;
export function shieldWorld() {
  const t = new Table({ ...emptyWorld("gohar-shield"), nodes: [node("life", "life", 290, 560)] });
  must(
    t.apply([
      {
        kind: "reusable",
        command: { kind: "instantiate", id: instanceId("shield"), definition: { id: vaultDef.id, version: vaultDef.version }, definitions: [vaultDef], parent: null, pose: transformAt(VAULT.x, VAULT.y), overrides: {} },
        grant: ["shield"],
      },
    ]),
    "instantiate",
  );
  return t;
}
export function setMonths(t: Table, months: number) {
  const m = Math.max(1, Math.min(6, Math.round(months)));
  return t.apply([{ kind: "reusable", command: { kind: "parameters", id: instanceId("shield"), changes: [{ kind: "set", id: "months", value: m }] }, grant: ["shield", ...t.read().document.nodes.filter((n) => String(n.id).includes("shield")).map((n) => String(n.id))] }]);
}
/** Engine fact: slot nodes the engine materialized for the vault, bottom-up. */
export function slots(t: Table) {
  return t.ordered("slot", "y").reverse();
}
export function slotPoints(t: Table) {
  return slots(t).map((id) => {
    const n = t.read().document.nodes.find((x) => String(x.id) === id)!;
    // repeated members are children of the frame; resolve their world point through the engine
    return pointOf(t, id) ?? { x: n.pose.x, y: n.pose.y };
  });
}
import { constructionPoint } from "../engine";
const pointOf = (t: Table, id: string) => constructionPoint(t.read(), nodeId(id), { x: 0, y: 0 }) ?? undefined;
export function months(t: Table) {
  return slots(t).length;
}
/** Moon-by-moon story for the view: vault fill, joy and life after each moon. */
export function story(size: number) {
  const moons: { vault: number; joy: number; storm: boolean; hurt: boolean }[] = [];
  let vault = 0, joy = 0;
  for (let m = 0; m < CALM; m++) {
    if (vault < size) vault++;
    else joy++;
    moons.push({ vault, joy, storm: false, hurt: false });
  }
  for (let m = 0; m < STORM; m++) {
    const hurt = vault === 0;
    if (!hurt) vault--;
    moons.push({ vault, joy, storm: true, hurt });
  }
  return moons;
}
export function outcome(size: number) {
  const s = story(size);
  return { hurt: s.some((m) => m.hurt), joy: s.at(-1)!.joy };
}
export const won = (o: { hurt: boolean; joy: number }) => !o.hurt && o.joy >= 1;
export const advice = (o: { hurt: boolean; joy: number }) => (o.hurt ? "bigger" : o.joy < 1 ? "smaller" : undefined);
