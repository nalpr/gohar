import type { Icon } from "../kit/draw";
import type { P, Stage } from "../kit/stage";
import type { Stone } from "../style/palette";

export type Action = { glyph: "play" | "seal" | "cut"; run: () => void } | undefined;
export type Ctx = {
  stage: Stage;
  /** Engine-verified outcome; `facts` is what the engine said. */
  win: (facts: unknown) => void;
  lose: (advice: string, facts: unknown) => void;
  action: (a: Action) => void;
  /** Named stage points for the scripted proof (and nothing else). */
  expose: (points: Record<string, () => P>, facts?: () => unknown) => void;
  restart: () => void;
};
export type Level = { id: string; stone: Stone; icon: Icon; mount: (ctx: Ctx) => void };
