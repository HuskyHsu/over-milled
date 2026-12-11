# Over-Milled! (`over-milled`) — Product Spec, Architecture & Roadmap

> **Last Updated:** 2026-12-11  
> **Purpose:** Single source of truth for product requirements, technical architecture, implemented status, and future roadmap for developers and AI agents across sessions.

---

## 1. Product Vision & Core Gameplay

**Over-Milled!** is a static-deployed, desktop & mobile 3D silicone compounding and subtractive color-mixing game inspired by industrial two-roll silicone mills.

### Core Gameplay Loop
1. **Target Color Generation**: Each batch starts with a solvable target color (`TARGET` swatch + hex label), generated via the same 6-band Kubelka-Munk solver used by the mill so every target is physically achievable.
2. **Pigment Dosing (5 Angled Sliding Boards)**:
   - Five CMYKW clay pigment bars (`Cyan`, `Magenta`, `Yellow`, `Black`, `White`) sit on individual angled wooden boards at the top of the workspace.
   - Hovering or tapping a board slides that exact board forward along its diagonal angle.
   - Dragging across the pulled-out bar slices a custom chunk (`3g`–`30g`) and drops it onto the front roller.
   - A side log tracks each drop and maintains a **per-color total summary** (`TOTAL Xg (N)`).
3. **Two-Roll Milling & Rolling Bank Physics**:
   - The front and back stainless-steel rollers rotate into the nip zone, shearing 8 silicone Z-layers at differential speeds (Couette shear) and squeezing excess compound into the **Rolling Bank** between the rollers.
   - Higher bank volume increases hydraulic pressure and lateral axial spreading.
4. **Manual Kneading Tools**:
   - **SCRAPER FOLD**: Swipe from the left or right edge of the front roller to peel open the silicone sheet (exposing bare steel underneath) and fold it 180° back onto the roller, reversing Z-layers and spreading pigment laterally.
   - **ROLL & FEED**: Peels the silicone sheet into a 3D Swiss-roll cylinder, lifts and rotates it 90° upright, and feeds it incrementally into the nip to redistribute compound across the roller width.
5. **Evaluation & Finish**:
   - Real-time HUD displays **`ΔE`** (CIEDE2000 color difference vs. target), **`MIX`** (8-layer Z-homogeneity %), and **`TIME`** (elapsed seconds).
   - **Auto-Finish**: Triggers automatically when `ΔE <= 2.0` AND `MIX >= 94%` are sustained for `1.2s` (after pigment has been added).
   - **Manual Finish**: Players can click `FINISH` at any time.
   - **Pantone Share Card**: Renders a downloadable `600×780` Canvas 2D Pantone-style result card embedding the final mixed swatch, target chip, peak-marble offscreen snapshot, grade (`S+`, `3★`, `2★`, `1★`), and breakdown scores.

---

## 2. Technical Architecture

| Layer | Technology | Responsibility | Key Files |
| :--- | :--- | :--- | :--- |
| **Physics & Color Core** | Rust → WebAssembly (`wasm-pack`, `+simd128`) | `128×256×8` RGBA8 voxel grid, `f32` heightfield, Rolling Bank volume & 8-layer color reservoir, 6-band Kubelka-Munk mixing (L1 LUTs + `f32x4` SIMD128), CIEDE2000 (`ΔE00`) | [lib.rs](file:///Users/shihchi/Developer/over-milled/crates/over-milled-core/src/lib.rs), [physics.rs](file:///Users/shihchi/Developer/over-milled/crates/over-milled-core/src/physics.rs), [km.rs](file:///Users/shihchi/Developer/over-milled/crates/over-milled-core/src/km.rs), [color_metrics.rs](file:///Users/shihchi/Developer/over-milled/crates/over-milled-core/src/color_metrics.rs) |
| **Wasm Bridge** | TypeScript | Zero-copy `TypedArray` views into Wasm linear memory (rebinds only on `memory.grow`) | [bridge.ts](file:///Users/shihchi/Developer/over-milled/src/wasm/bridge.ts) |
| **3D Renderer & Shader** | Three.js (WebGL2, GLSL3) | Stylized studio two-roll mill (`RoundedBoxGeometry`, bearing blocks, handwheels, E-Stop, cutting mat, Contact AO, procedural wood/metal PBR, `PMREM` studio IBL, camera micro-parallax), 5 angled sliding pigment boards, putty scraper, 3-phase Swiss-roll animation, custom 8-layer Beer-Lambert subsurface shader (`SRGB8_ALPHA8` hardware decode), offscreen `WebGLRenderTarget` peak-marble capture | [millScene.ts](file:///Users/shihchi/Developer/over-milled/src/render/millScene.ts), [siliconeShader.ts](file:///Users/shihchi/Developer/over-milled/src/render/siliconeShader.ts) |
| **Audio** | Web Audio API | Procedural mill hum modulated by Rolling Bank load, slice/drop SFX, finish chime | [synthAudio.ts](file:///Users/shihchi/Developer/over-milled/src/audio/synthAudio.ts) |
| **HUD, Scoring & Card** | HTML / CSS / Canvas 2D | English tactile arcade HUD, per-color drop log summary, `evaluateBatch` scoring, Pantone Share Card export | [index.html](file:///Users/shihchi/Developer/over-milled/index.html), [style.css](file:///Users/shihchi/Developer/over-milled/src/style.css), [main.ts](file:///Users/shihchi/Developer/over-milled/src/main.ts), [scoring.ts](file:///Users/shihchi/Developer/over-milled/src/ui/scoring.ts), [pantoneCard.ts](file:///Users/shihchi/Developer/over-milled/src/ui/pantoneCard.ts) |

---

## 3. Scoring & Evaluation Rules ([scoring.ts](file:///Users/shihchi/Developer/over-milled/src/ui/scoring.ts))

Total score (`0–100`):
- **Color Accuracy (`55 pts`)**: Based on `ΔE00` (`<= 1.5` = full `55 pts`; `>= 25.0` = `0 pts`).
- **Homogeneity (`25 pts`)**: Based on 8-layer Z-homogeneity (`>= 95%` = full `25 pts`).
- **Time Efficiency (`10 pts`)**: `<= 45s` = `10 pts`, scaling down to `2 pts` at `>= 120s`.
- **Recipe Precision (`10 pts`)**: `<= 3` pigment drops = `10 pts`, `-1.5 pts` per extra drop.

Grade thresholds:
- **`S+`**: `totalScore >= 92` and `ΔE00 <= 1.5`
- **`3★`**: `totalScore >= 80` and `ΔE00 <= 3.0`
- **`2★`**: `totalScore >= 60`
- **`1★`**: `< 60`

---

## 4. Implementation Status Inventory

### Completed
- [x] **Rust/Wasm Physics Engine**: `128×256×8` Couette shear advection, Rolling Bank accumulation & pressure-driven lateral spread, smooth edge-tapered refill (no stepped widening), mass-conserving edge peel/fold (`slice_and_fold`), and 90° upright roll & incremental `36..92` bell-curve feed (`roll_and_refeed`).
- [x] **Spectral Color & Target Lottery**: 6-band Kubelka-Munk solver, low-scattering translucent silicone base (`BASE_SILICONE`), vibrant 1–2 primary CMY random target generator (`random_solvable_target_srgb`) with sparse B/W modifiers, and CIEDE2000 evaluation.
- [x] **Performance Optimizations**:
  - Explicit `f32x4` Wasm SIMD128 vectorization in `mix_srgb_u8_km`.
  - Checkerboard parity Z-layer diffusion in `step()`.
  - `bank_avg()` and `compute_roll_profile()` moved to Rust.
  - `SRGB8_ALPHA8` hardware texture decoding in `siliconeShader.ts` (eliminating 8× `pow(2.2)` per pixel).
  - Cached falling clay `BoxGeometry`, cached `canvasRect`, reusable raycaster vectors, and skipped GPU texture uploads after batch finish.
- [x] **3D Workspace, Studio Art & Tactile Controls**:
  - Stylized Bruno Simon-inspired workshop studio: seamless sand cyclorama floor + fog, dark-slate gridded cutting mat, radial Contact AO decals, `RoundedBoxGeometry` machine parts, bearing collars, cheek plows, handwheels, E-Stop switch box, cylindrical CMYKW jars, sample pucks, procedural wood/brushed-metal PBR, balanced studio `PMREM`, and subtle camera micro-parallax.
  - 5 angled sliding CMYKW pigment boards at the top (hover or tap for compact half-step slide-out, drag to slice `3g–30g`, release to drop).
  - Edge-start real-time peel & curved fold-over scraper animation (`SCRAPER FOLD`).
  - 3-phase Swiss-roll peel, 90° stand-up, and incremental nip feed (`ROLL & FEED`).
- [x] **English Arcade HUD & Share Card**:
  - Independent chunky 3D push-buttons (`RESET`, `ROLL & FEED`, `SCRAPER FOLD`, `FINISH`) with inline SVG icons (zero emojis).
  - Top-right target card with `ΔE`, `MIX`, `TIME`, and random target button.
  - Left-side pigment log with per-color total summary (`TOTAL Xg (N)`), newest-first drop chips, hidden scrollbar, and soft bottom fade mask.
  - Auto-finish (`ΔE <= 2.0`, `MIX >= 94%` for `1.2s`), manual finish, and `600×780` Pantone Share Card download.

### Potential Next Steps / Future Enhancements
- [ ] **Custom GLB Assets (Optional)**: Swap procedural machine/scraper/prop meshes with custom `.glb` models (e.g., via Meshy or Blender) if richer hero silhouette detail is desired.
- [ ] **Preset / Campaign Modes**: Dedicated curated level selector (e.g., timed challenges or limited-drop challenges) beyond endless random targets.
- [ ] **Mobile Portrait Layout Tuning**: Verify & fine-tune button spacing and top 5-board framing on narrow mobile viewports (`< 420px` width).
- [ ] **Browser E2E / Visual Regression Tests**: Add automated Playwright smoke tests for pigment board slicing, scraper folding, roll & feed, and Pantone card export.
- [ ] **Bundle Code-Splitting**: Split Three.js / Wasm chunks via Vite `manualChunks` to eliminate the >500 kB chunk size warning.
- [ ] **Sound & Haptics Polish**: Add subtle mute toggle in HUD and optional mobile `navigator.vibrate` feedback on chop/fold.

---

## 5. Key Design Invariants (For Future Agents)
1. **Never bypass `km.rs` for target colors**: Always generate targets through `mix_concentrations_to_srgb_u8` so every target is guaranteed solvable within the mill's pigment gamut.
2. **Preserve `SRGBColorSpace` on `colorArrayTex`**: `siliconeShader.ts` expects `uColorLayers` to be hardware-decoded to linear RGB; do not re-add `srgbToLinear` inside the shader loop without removing `THREE.SRGBColorSpace` on the texture.
3. **Rebuild Wasm after Rust edits**: Running `npm run build` alone does **not** recompile Rust. Always run `npm run wasm` (or `wasm-pack build crates/over-milled-core --target web --out-dir ../../src/wasm/pkg`) whenever modifying `crates/over-milled-core/src/*.rs`.
