# Over-Milled!

A 3D silicone compounding and subtractive color-mixing game built with **Rust/WebAssembly (SIMD128)**, **TypeScript**, **Three.js (WebGL2 + GLSL3)**, and **Web Audio API**.

For full product requirements, architecture, implementation inventory, and roadmap, see [docs/PRODUCT_AND_ROADMAP.md](docs/PRODUCT_AND_ROADMAP.md).

## Commands

```bash
# 1. Run Rust unit tests (physics, Kubelka-Munk, CIEDE2000)
cargo test --manifest-path crates/over-milled-core/Cargo.toml

# 2. Rebuild Wasm package into src/wasm/pkg (required after editing Rust)
npm run wasm

# 3. Run TypeScript unit tests (scoring)
npm test

# 4. Type-check & build production bundle
npm run build

# 5. Start local dev server
npm run dev
```

## Project Structure

- `crates/over-milled-core/src/` — Rust/Wasm simulation (`physics.rs`, `km.rs`, `color_metrics.rs`, `lib.rs`)
- `src/render/` — Three.js 3D mill scene (`millScene.ts`) and Beer-Lambert GLSL3 shader (`siliconeShader.ts`)
- `src/wasm/` — Zero-copy Wasm memory bridge (`bridge.ts`) and generated `pkg/`
- `src/ui/` — Batch scoring (`scoring.ts`, `scoring.test.ts`) and Pantone Share Card renderer (`pantoneCard.ts`)
- `src/audio/` — Procedural Web Audio synthesizer (`synthAudio.ts`)
- `docs/` — Product specification, architecture notes, and roadmap
