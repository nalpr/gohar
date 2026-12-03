# Final Beast

Nima owns the project. Follow the [Environment engineering baseline](/home/nima/Environment/docs/engineering.md).

- Begin with an actual spatial construction. Use native Pixi geometry and containers, and factor out a capability only after the construction shows a need.
- Keep authored geometry in ordinary TypeScript functions that construct fresh Pixi instances. Keep renderer lifetimes at the Effect entry point.
- Use the pinned `mise` toolchain: `mise run verify`, `mise run verify:collision`, `mise run typecheck:tsrs`.
- Use the mise-managed `agent-browser` directly; do not wrap it in `mise exec node@...`.
- The project configures one `effect-tsgo` TypeScript server. Do not add `typescript-language-server` or a second MCP/LSP bridge.
- Run `bun run verify` and inspect the rendered canvas when changing a construction.

- Examples live under `examples/<name>` behind `examples/catalog.ts`; core code, core tests and `src/headless.ts` must not import them. Run `bun run verify:boundaries` when changing imports or the catalog.
- Trusted Chromium journeys live with their example: `examples/printworks/printworks.browser.ts`, `examples/printworks/pointer-chord.browser.ts` and `examples/bridge/bridge.browser.ts`. Use the mise-managed Agent Browser session and inspect the rendered canvas.
