/** Jewel-box palette: deep stones on near-black, with gold for everything you can touch. */
export const ink = 0x07060c;
export const velvet = 0x120d1f;
export const gold = 0xf2c661;
export const goldDeep = 0xb8862b;
export const pearl = 0xf6efe2;
export const stone = {
  emerald: 0x17c88a,
  sapphire: 0x3b6cf6,
  amethyst: 0xa463f2,
  ruby: 0xe2335c,
  citrine: 0xf5b83d,
  pearl: 0xe9e1f5,
} as const;
export type Stone = keyof typeof stone;
export const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
export const mix = (a: number, b: number, t: number) => {
  const c = (s: number) => [(a >> s) & 255, (b >> s) & 255];
  const [r, g, bl] = [16, 8, 0].map((s) => { const [x, y] = c(s); return Math.round(x! + (y! - x!) * t); });
  return (r! << 16) | (g! << 8) | bl!;
};
