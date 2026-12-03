import { ask } from "./ask";
import { first } from "./first";
import { grow } from "./grow";
import { shield } from "./shield";
import { split } from "./split";
import { threads } from "./threads";
import type { Level } from "./types";
/** The six lessons, in order. */
export const levels: Level[] = [split, first, grow, shield, ask, threads];
