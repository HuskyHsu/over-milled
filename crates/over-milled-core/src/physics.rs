//! 2.5D heightfield, Rolling Bank reservoir, Couette shear advection, and angled slice_and_fold.

use crate::color_metrics::{delta_e_2000, srgb_u8_to_lab, Lab};
use crate::km::{
    mix_concentrations_to_rgba_u8, random_solvable_target_with_recipe_for_tier,
    target_srgb_for_preset, PIGMENT_COUNT, TARGET_PRESETS,
};

pub const GRID_W: usize = 128; // Axial width u (bounded by roller cheeks)
pub const GRID_H: usize = 256; // Circumference v (periodic)
pub const LAYERS: usize = 8; // Depth z (0 = metal roller, 7 = outer surface)
pub const NIP_START: usize = 116;
pub const NIP_END: usize = 138;
pub const NIP_WIDTH: usize = NIP_END - NIP_START;
pub const NIP_GAP: f32 = 1.08;
pub const BASE_THICKNESS: f32 = 1.0;

#[inline]
fn idx_voxel(u: usize, v: usize, z: usize) -> usize {
    ((z * GRID_H + v) * GRID_W + u) * 4
}

#[inline]
fn idx_cell(u: usize, v: usize) -> usize {
    v * GRID_W + u
}

#[inline]
fn idx_conc(u: usize, v: usize, z: usize) -> usize {
    ((z * GRID_H + v) * GRID_W + u) * PIGMENT_COUNT
}

#[inline]
fn idx_bank_conc(u: usize, z: usize) -> usize {
    (u * LAYERS + z) * PIGMENT_COUNT
}

#[inline]
fn mix_conc(a: &[f32], b: &[f32], t: f32) -> [f32; PIGMENT_COUNT] {
    let t = t.clamp(0.0, 1.0);
    let inv = 1.0 - t;
    [
        a[0] * inv + b[0] * t,
        a[1] * inv + b[1] * t,
        a[2] * inv + b[2] * t,
        a[3] * inv + b[3] * t,
        a[4] * inv + b[4] * t,
    ]
}

pub struct MetricsSnapshot {
    pub avg_rgb: [u8; 3],
    pub delta_e: f32,
    pub homogeneity: f32,
    pub surface_contrast: f32,
}

pub struct MillCore {
    /// RGBA8 3D voxel display buffer (LAYERS * GRID_H * GRID_W * 4 = 1,048,576 bytes).
    pub color_grid: Vec<u8>,

    /// Physical 5-pigment concentration field (LAYERS * GRID_H * GRID_W * PIGMENT_COUNT floats).
    conc_grid: Vec<f32>,
    scratch_conc: Vec<f32>,

    /// 2.5D silicone thickness heightfield (GRID_H * GRID_W floats).
    pub heightfield: Vec<f32>,
    scratch_height: Vec<f32>,

    /// Rolling Bank excess volume along axial width u (GRID_W floats).
    pub bank_volume: Vec<f32>,
    scratch_bank_vol: Vec<f32>,

    /// Rolling Bank 8-layer RGBA8 display buffer (GRID_W * LAYERS * 4 bytes).
    pub bank_colors: Vec<u8>,

    /// Rolling Bank 8-layer pigment concentration reservoir (GRID_W * LAYERS * PIGMENT_COUNT floats).
    bank_conc: Vec<f32>,
    scratch_bank_conc: Vec<f32>,

    /// Dedicated saved roll/cut buffers for peel_into_roll and live edge peeling.
    rolled_conc: Vec<f32>,
    rolled_height: Vec<f32>,
    rolled_total_mass: f32,
    pending_roll_mass: f32,
    pending_roll_delivered: f32,
    cut_from_left: bool,
    cut_start_v: f32,

    /// Total pigment grams dosed into the current batch (for strict mass conservation).
    total_pigment_grams: [f32; PIGMENT_COUNT],

    /// Fractional circumferential phase per Z-layer for sub-texel smooth advection.
    layer_phase: [f32; LAYERS],
    step_parity: usize,
    pub roll_col_thick: Vec<f32>,
    pub total_v_advected: f32,
    pub roller_angle: f32,
    pub fold_count: u32,
    pub target_preset_idx: usize,
    pub target_rgb: [u8; 3],
    pub target_lab: Lab,
    pub target_recipe_grams: [f32; PIGMENT_COUNT],
    rng_state: u32,
}

impl MillCore {
    pub fn new(preset_idx: usize) -> Self {
        let voxel_bytes = LAYERS * GRID_H * GRID_W * 4;
        let voxel_conc = LAYERS * GRID_H * GRID_W * PIGMENT_COUNT;
        let cell_count = GRID_H * GRID_W;
        let bank_bytes = GRID_W * LAYERS * 4;
        let bank_conc_len = GRID_W * LAYERS * PIGMENT_COUNT;

        let mut core = Self {
            color_grid: vec![0u8; voxel_bytes],
            conc_grid: vec![0.0f32; voxel_conc],
            scratch_conc: vec![0.0f32; voxel_conc],
            heightfield: vec![BASE_THICKNESS; cell_count],
            scratch_height: vec![BASE_THICKNESS; cell_count],
            bank_volume: vec![0.32; GRID_W],
            scratch_bank_vol: vec![0.32; GRID_W],
            bank_colors: vec![0u8; bank_bytes],
            bank_conc: vec![0.0f32; bank_conc_len],
            scratch_bank_conc: vec![0.0f32; bank_conc_len],
            rolled_conc: vec![0.0f32; voxel_conc],
            rolled_height: vec![BASE_THICKNESS; cell_count],
            rolled_total_mass: 0.0,
            pending_roll_mass: 0.0,
            pending_roll_delivered: 0.0,
            cut_from_left: true,
            cut_start_v: 0.5,
            total_pigment_grams: [0.0; PIGMENT_COUNT],
            layer_phase: [0.0; LAYERS],
            step_parity: 0,
            roll_col_thick: vec![0.0; GRID_W],
            total_v_advected: 0.0,
            roller_angle: 0.0,
            fold_count: 0,
            target_preset_idx: preset_idx % TARGET_PRESETS.len(),
            target_rgb: [255, 159, 28],
            target_lab: srgb_u8_to_lab([255, 159, 28]),
            target_recipe_grams: [0.0; PIGMENT_COUNT],
            rng_state: 0x1357_2468,
        };
        core.reset(preset_idx);
        core
    }

    pub fn reset(&mut self, preset_idx: usize) {
        self.target_preset_idx = preset_idx % TARGET_PRESETS.len();
        self.target_rgb = target_srgb_for_preset(self.target_preset_idx);
        self.target_lab = srgb_u8_to_lab(self.target_rgb);
        let preset_grams = TARGET_PRESETS[self.target_preset_idx].recipe_grams;
        for i in 0..PIGMENT_COUNT {
            // Convert 200g-base preset recipe into ~85g-base mill drop grams
            self.target_recipe_grams[i] = (preset_grams[i] * (85.0 / 200.0)).round();
        }

        self.conc_grid.fill(0.0);
        self.bank_conc.fill(0.0);
        self.total_pigment_grams = [0.0; PIGMENT_COUNT];
        self.sync_colors();
        self.heightfield.fill(BASE_THICKNESS);
        self.bank_volume.fill(0.32);
        self.layer_phase = [0.0; LAYERS];
        self.total_v_advected = 0.0;
        self.roller_angle = 0.0;
        self.fold_count = 0;
    }

    pub fn randomize_target(&mut self, seed: u32) {
        self.randomize_target_with_kw(seed, true);
    }

    pub fn randomize_target_with_kw(&mut self, seed: u32, allow_kw: bool) {
        let (rgb, grams) =
            random_solvable_target_with_recipe_for_tier(seed ^ self.rng_state, allow_kw);
        self.target_rgb = rgb;
        self.target_lab = srgb_u8_to_lab(self.target_rgb);
        self.target_recipe_grams = grams;
    }

    #[inline]
    fn next_rand(&mut self) -> f32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        (x as f32) / (u32::MAX as f32)
    }

    /// Synchronize RGBA8 display buffers (`color_grid`, `bank_colors`) from physical concentrations.
    pub fn sync_colors(&mut self) {
        let total_voxels = LAYERS * GRID_H * GRID_W;
        for i in 0..total_voxels {
            let c_off = i * PIGMENT_COUNT;
            let conc: [f32; PIGMENT_COUNT] = [
                self.conc_grid[c_off],
                self.conc_grid[c_off + 1],
                self.conc_grid[c_off + 2],
                self.conc_grid[c_off + 3],
                self.conc_grid[c_off + 4],
            ];
            let rgba = mix_concentrations_to_rgba_u8(&conc, 1.0);
            let px_off = i * 4;
            self.color_grid[px_off..px_off + 4].copy_from_slice(&rgba);
        }

        let bank_slots = GRID_W * LAYERS;
        for i in 0..bank_slots {
            let c_off = i * PIGMENT_COUNT;
            let conc: [f32; PIGMENT_COUNT] = [
                self.bank_conc[c_off],
                self.bank_conc[c_off + 1],
                self.bank_conc[c_off + 2],
                self.bank_conc[c_off + 3],
                self.bank_conc[c_off + 4],
            ];
            let rgba = mix_concentrations_to_rgba_u8(&conc, 1.0);
            let px_off = i * 4;
            self.bank_colors[px_off..px_off + 4].copy_from_slice(&rgba);
        }
    }

    /// Enforce strict pigment mass conservation across active silicone columns so that
    /// advection, bank exchange, folds, and 90-degree re-feeds never drift total pigment mass.
    fn enforce_mass_conservation(&mut self) {
        let mut sums = [0.0f64; PIGMENT_COUNT];
        let mut active_voxels = 0usize;

        for v in 0..GRID_H {
            for u in 0..GRID_W {
                if self.heightfield[idx_cell(u, v)] < 0.15 {
                    continue;
                }
                active_voxels += LAYERS;
                for z in 0..LAYERS {
                    let ci = idx_conc(u, v, z);
                    for p in 0..PIGMENT_COUNT {
                        sums[p] += self.conc_grid[ci + p] as f64;
                    }
                }
            }
        }

        if active_voxels < 64 {
            return;
        }

        let denom = active_voxels as f64;
        for p in 0..PIGMENT_COUNT {
            let expected_mean = (self.total_pigment_grams[p] / 85.0) as f64;
            if expected_mean <= 1e-6 {
                continue;
            }
            let actual_mean = sums[p] / denom;
            if actual_mean <= 1e-7 {
                continue;
            }
            let scale = (expected_mean / actual_mean).clamp(0.5, 2.0) as f32;
            if (scale - 1.0).abs() > 1e-4 {
                for slot in self.conc_grid.chunks_exact_mut(PIGMENT_COUNT) {
                    slot[p] *= scale;
                }
                for slot in self.bank_conc.chunks_exact_mut(PIGMENT_COUNT) {
                    slot[p] *= scale;
                }
            }
        }
    }

    /// Total conserved silicone + pigment volume across heightfield and Rolling Bank.
    pub fn total_mass(&self) -> f32 {
        let sheet: f64 = self.heightfield.iter().map(|&x| x as f64).sum();
        let bank: f64 = self.bank_volume.iter().map(|&x| x as f64).sum();
        (sheet + bank * (NIP_WIDTH as f64)) as f32
    }

    /// Drop a solid CMYKW pigment block at a randomized lateral position onto the nip/rolling bank.
    /// Returns the normalized lateral u position [0..1] for visual block drop alignment.
    pub fn cut_and_drop_pigment(&mut self, pigment_id: usize, grams: f32) -> f32 {
        let pid = pigment_id.min(PIGMENT_COUNT - 1);
        let grams = grams.max(0.0);
        self.total_pigment_grams[pid] += grams;

        // Randomize lateral drop position away from extreme cheeks
        let u_norm = 0.20 + 0.60 * self.next_rand();
        let u_center = (u_norm * (GRID_W as f32)) as isize;
        // Top-back of front roller (just before entering the nip at v=116..138)
        let v_center = 90isize;

        // Compact solid lump on heightfield, with wider masterbatch dispersion across all 8 layers
        let scale = (grams / 10.0).clamp(0.28, 4.0);
        let radius_u = (3.5 + 4.8 * scale.sqrt()) as isize;
        let radius_v = (4.5 + 5.5 * scale.sqrt()) as isize;
        let bump_height = (0.85 * scale).clamp(0.28, 2.2);

        let color_ru = ((radius_u as f32) * 2.0).round() as isize;
        let color_rv = ((radius_v as f32) * 2.4).round() as isize;

        let mut weight_sum = 0.0f64;
        for dv in -color_rv..=color_rv {
            for du in -color_ru..=color_ru {
                let u = u_center + du;
                if u < 0 || u >= GRID_W as isize {
                    continue;
                }
                let c_dist2 = (du as f32 / color_ru as f32).powi(2)
                    + (dv as f32 / color_rv as f32).powi(2);
                if c_dist2 > 1.0 {
                    continue;
                }
                let c_weight = (1.0 - c_dist2 * 0.65).clamp(0.0, 1.0);
                for z in 0..LAYERS {
                    let layer_w = if z >= 3 { 1.0 } else { 0.85 } * c_weight;
                    weight_sum += layer_w as f64;
                }
            }
        }

        let total_conc_units = (grams as f64 / 85.0) * ((GRID_W * GRID_H * LAYERS) as f64);
        let unit_per_weight = if weight_sum > 1e-6 {
            (total_conc_units / weight_sum) as f32
        } else {
            0.0
        };

        for dv in -color_rv..=color_rv {
            for du in -color_ru..=color_ru {
                let u = u_center + du;
                if u < 0 || u >= GRID_W as isize {
                    continue;
                }
                let c_dist2 = (du as f32 / color_ru as f32).powi(2)
                    + (dv as f32 / color_rv as f32).powi(2);
                if c_dist2 > 1.0 {
                    continue;
                }
                let v = ((v_center + dv).rem_euclid(GRID_H as isize)) as usize;
                let uu = u as usize;

                // Physical clay lump height stays compact
                let h_dist2 = (du as f32 / radius_u as f32).powi(2)
                    + (dv as f32 / radius_v as f32).powi(2);
                if h_dist2 <= 1.0 {
                    let h_weight = (1.0 - h_dist2).clamp(0.0, 1.0);
                    self.heightfield[idx_cell(uu, v)] += bump_height * h_weight;
                }

                // Add pigment mass conservatively (never overwrite existing pigments)
                let c_weight = (1.0 - c_dist2 * 0.65).clamp(0.0, 1.0);
                for z in 0..LAYERS {
                    let layer_w = if z >= 3 { 1.0 } else { 0.85 } * c_weight;
                    let ci = idx_conc(uu, v, z);
                    self.conc_grid[ci + pid] += unit_per_weight * layer_w;
                }
            }
        }

        // Seed Rolling Bank under the drop zone proportionally so early swirls appear immediately
        let bank_add = (grams / 85.0).clamp(0.01, 0.75);
        for du in -color_ru..=color_ru {
            let u = u_center + du;
            if u < 0 || u >= GRID_W as isize {
                continue;
            }
            let dist = (du as f32 / color_ru as f32).abs();
            let w = (1.0 - dist * dist).clamp(0.0, 1.0) * bank_add;
            let uu = u as usize;
            for z in 0..LAYERS {
                let bi = idx_bank_conc(uu, z);
                self.bank_conc[bi + pid] += w;
            }
        }

        self.enforce_mass_conservation();
        self.sync_colors();
        u_norm
    }

    /// Directly smear CMYKW pigment with the spatula onto existing silicone at (u_norm, v_norm).
    /// Returns true if silicone was present at the smear location.
    pub fn smear_pigment(&mut self, pigment_id: usize, u_norm: f32, v_norm: f32, amount: f32) -> bool {
        let pid = pigment_id.min(PIGMENT_COUNT - 1);

        let u_center = (u_norm.clamp(0.0, 1.0) * (GRID_W as f32 - 1.0)).round() as isize;
        let v_center = (v_norm.clamp(0.0, 1.0) * (GRID_H as f32 - 1.0)).round() as isize;

        let center_h = self.heightfield[idx_cell(
            u_center.clamp(0, GRID_W as isize - 1) as usize,
            v_center.rem_euclid(GRID_H as isize) as usize,
        )];
        if center_h < 0.15 {
            return false;
        }

        let radius_u = 5isize;
        let radius_v = 7isize;
        let strength = amount.clamp(0.05, 1.0);
        let grams = strength * 1.5;
        self.total_pigment_grams[pid] += grams;

        let mut weight_sum = 0.0f64;
        for dv in -radius_v..=radius_v {
            for du in -radius_u..=radius_u {
                let u = u_center + du;
                if u < 0 || u >= GRID_W as isize {
                    continue;
                }
                let dist2 = (du as f32 / radius_u as f32).powi(2)
                    + (dv as f32 / radius_v as f32).powi(2);
                if dist2 > 1.0 {
                    continue;
                }
                let v = (v_center + dv).rem_euclid(GRID_H as isize) as usize;
                let uu = u as usize;
                if self.heightfield[idx_cell(uu, v)] < 0.15 {
                    continue;
                }
                let w = (1.0 - dist2) * strength;
                for z in 4..LAYERS {
                    let layer_w = (if z >= 6 { 1.0 } else { 0.7 }) * w;
                    weight_sum += layer_w as f64;
                }
            }
        }

        let total_conc_units = (grams as f64 / 85.0) * ((GRID_W * GRID_H * LAYERS) as f64);
        let unit_per_weight = if weight_sum > 1e-6 {
            (total_conc_units / weight_sum) as f32
        } else {
            0.0
        };

        for dv in -radius_v..=radius_v {
            for du in -radius_u..=radius_u {
                let u = u_center + du;
                if u < 0 || u >= GRID_W as isize {
                    continue;
                }
                let dist2 = (du as f32 / radius_u as f32).powi(2)
                    + (dv as f32 / radius_v as f32).powi(2);
                if dist2 > 1.0 {
                    continue;
                }
                let v = (v_center + dv).rem_euclid(GRID_H as isize) as usize;
                let uu = u as usize;
                let ci = idx_cell(uu, v);
                if self.heightfield[ci] < 0.15 {
                    continue;
                }
                let w = (1.0 - dist2) * strength;
                self.heightfield[ci] += 0.045 * w;

                for z in 4..LAYERS {
                    let layer_w = (if z >= 6 { 1.0 } else { 0.7 }) * w;
                    let idx = idx_conc(uu, v, z);
                    self.conc_grid[idx + pid] += unit_per_weight * layer_w;
                }
            }
        }
        self.enforce_mass_conservation();
        self.sync_colors();
        true
    }

    /// Advance the mill simulation by dt seconds (clamped for stability).
    pub fn step(&mut self, dt: f32, slow_factor: f32) {
        let dt = dt.clamp(0.001, 0.05);
        self.step_parity ^= 1;
        let sf = slow_factor.clamp(0.05, 3.0);
        let speed = 112.0 * sf; // Texels/sec along v (~2.28s/rev at 1.0x)
        self.roller_angle = (self.roller_angle + dt * 3.05 * sf) % std::f32::consts::TAU;

        // 1. Differential Couette shear advection per layer
        // Layer 0 (front roller) = 1.00 * speed; Layer 7 (outer/back roller) = 0.84 * speed
        let mut shifts = [0usize; LAYERS];
        self.total_v_advected += speed * dt;
        for z in 0..LAYERS {
            let shear = 1.0 - (z as f32 / (LAYERS as f32 - 1.0)) * 0.16;
            self.layer_phase[z] += speed * shear * dt;
            let s = self.layer_phase[z].floor() as usize;
            self.layer_phase[z] -= s as f32;
            shifts[z] = s;
        }

        // Advect conc_grid along periodic v
        for z in 0..LAYERS {
            let shift = shifts[z] % GRID_H;
            if shift == 0 {
                let start = z * GRID_H * GRID_W * PIGMENT_COUNT;
                let end = start + GRID_H * GRID_W * PIGMENT_COUNT;
                self.scratch_conc[start..end].copy_from_slice(&self.conc_grid[start..end]);
                continue;
            }
            for v in 0..GRID_H {
                let src_v = (v + GRID_H - shift) % GRID_H;
                let dst_off = ((z * GRID_H + v) * GRID_W) * PIGMENT_COUNT;
                let src_off = ((z * GRID_H + src_v) * GRID_W) * PIGMENT_COUNT;
                self.scratch_conc[dst_off..dst_off + GRID_W * PIGMENT_COUNT]
                    .copy_from_slice(&self.conc_grid[src_off..src_off + GRID_W * PIGMENT_COUNT]);
            }
        }
        std::mem::swap(&mut self.conc_grid, &mut self.scratch_conc);

        // Advect heightfield at Layer 0 base speed
        let h_shift = shifts[0] % GRID_H;
        if h_shift > 0 {
            for v in 0..GRID_H {
                let src_v = (v + GRID_H - h_shift) % GRID_H;
                let dst_off = v * GRID_W;
                let src_off = src_v * GRID_W;
                self.scratch_height[dst_off..dst_off + GRID_W]
                    .copy_from_slice(&self.heightfield[src_off..src_off + GRID_W]);
            }
            std::mem::swap(&mut self.heightfield, &mut self.scratch_height);
        }

        // 2. Nip Zone compression, Rolling Bank exchange & interlayer KM diffusion
        let mix_rate = (dt * 2.8 * sf).clamp(0.01, 0.38);
        for v in NIP_START..NIP_END {
            for u in 0..GRID_W {
                let ci = idx_cell(u, v);
                let h = self.heightfield[ci];

                if h > NIP_GAP {
                    // Excess volume above nip gap squeezes into Rolling Bank
                    let excess = (h - NIP_GAP) * 0.45;
                    self.heightfield[ci] -= excess;
                    self.bank_volume[u] += excess / (NIP_WIDTH as f32);

                    // Outer layer pigment transfers into Rolling Bank
                    let top_idx = idx_conc(u, v, LAYERS - 1);
                    let top_c = [
                        self.conc_grid[top_idx],
                        self.conc_grid[top_idx + 1],
                        self.conc_grid[top_idx + 2],
                        self.conc_grid[top_idx + 3],
                        self.conc_grid[top_idx + 4],
                    ];
                    let bi = idx_bank_conc(u, LAYERS - 1);
                    let mixed = mix_conc(
                        &self.bank_conc[bi..bi + PIGMENT_COUNT],
                        &top_c,
                        0.52,
                    );
                    self.bank_conc[bi..bi + PIGMENT_COUNT].copy_from_slice(&mixed);
                } else if v < NIP_START + 5 && h < NIP_GAP && self.bank_volume[u] > 0.0005 {
                    // Rolling Bank meters compound at the nip entrance (prevents stepped shelf at NIP_END)
                    let bank_fill = (self.bank_volume[u] / 0.18).clamp(0.0, 1.0);
                    let extra = ((self.bank_volume[u] - 0.22).max(0.0) * 0.18).min(NIP_GAP - BASE_THICKNESS);
                    let target_h = (0.06 + (BASE_THICKNESS - 0.06) * bank_fill + extra).min(NIP_GAP);
                    let needed = (target_h - h).max(0.0).min(self.bank_volume[u] * (NIP_WIDTH as f32) * 0.85);
                    if needed > 0.0005 {
                        let fill_ratio = if h < 0.08 {
                            1.0
                        } else {
                            (needed / (h + needed)).clamp(0.20, 0.98)
                        };
                        self.heightfield[ci] += needed;
                        self.bank_volume[u] = (self.bank_volume[u] - needed / (NIP_WIDTH as f32)).max(0.0);

                        for z in 0..LAYERS {
                            let vi = idx_conc(u, v, z);
                            let bi = idx_bank_conc(u, z);
                            let refilled = mix_conc(
                                &self.conc_grid[vi..vi + PIGMENT_COUNT],
                                &self.bank_conc[bi..bi + PIGMENT_COUNT],
                                fill_ratio,
                            );
                            self.conc_grid[vi..vi + PIGMENT_COUNT].copy_from_slice(&refilled);
                        }
                    }
                }

                // Active kneading exchange between sheet layers and ALL 8 Rolling Bank layers
                if v < NIP_START + 14 && self.bank_volume[u] > 0.01 {
                    let exchange_w = (mix_rate * 2.5).clamp(0.08, 0.65);
                    for z in 0..LAYERS {
                        let vi = idx_conc(u, v, z);
                        let bi = idx_bank_conc(u, z);
                        let v_c = [
                            self.conc_grid[vi],
                            self.conc_grid[vi + 1],
                            self.conc_grid[vi + 2],
                            self.conc_grid[vi + 3],
                            self.conc_grid[vi + 4],
                        ];
                        let b_c = [
                            self.bank_conc[bi],
                            self.bank_conc[bi + 1],
                            self.bank_conc[bi + 2],
                            self.bank_conc[bi + 3],
                            self.bank_conc[bi + 4],
                        ];
                        let new_v = mix_conc(&v_c, &b_c, exchange_w * 0.78);
                        let new_b = mix_conc(&b_c, &v_c, exchange_w);
                        self.conc_grid[vi..vi + PIGMENT_COUNT].copy_from_slice(&new_v);
                        self.bank_conc[bi..bi + PIGMENT_COUNT].copy_from_slice(&new_b);
                    }
                }

                // Vertical concentration diffusion across adjacent Z-layers inside nip
                if (u + v + self.step_parity) % 2 == 0 {
                    let z_w = (mix_rate * 1.45).min(0.55);
                    for z in 0..(LAYERS - 1) {
                        let i0 = idx_conc(u, v, z);
                        let i1 = idx_conc(u, v, z + 1);
                        let p0 = [
                            self.conc_grid[i0],
                            self.conc_grid[i0 + 1],
                            self.conc_grid[i0 + 2],
                            self.conc_grid[i0 + 3],
                            self.conc_grid[i0 + 4],
                        ];
                        let p1 = [
                            self.conc_grid[i1],
                            self.conc_grid[i1 + 1],
                            self.conc_grid[i1 + 2],
                            self.conc_grid[i1 + 3],
                            self.conc_grid[i1 + 4],
                        ];
                        let m0 = mix_conc(&p0, &p1, z_w);
                        let m1 = mix_conc(&p1, &p0, z_w);
                        self.conc_grid[i0..i0 + PIGMENT_COUNT].copy_from_slice(&m0);
                        self.conc_grid[i1..i1 + PIGMENT_COUNT].copy_from_slice(&m1);
                    }
                }

                // Lateral (axial u) squeeze spreading inside the high-pressure nip
                if u > 0 && u < GRID_W - 1 && (u + v + self.step_parity) % 2 == 0 {
                    let hl = self.heightfield[idx_cell(u - 1, v)];
                    let hr = self.heightfield[idx_cell(u + 1, v)];
                    if self.heightfield[ci] > 0.08 && hl > 0.08 && hr > 0.08 {
                        for z in 2..LAYERS {
                            let ic = idx_conc(u, v, z);
                            let il = idx_conc(u - 1, v, z);
                            let ir = idx_conc(u + 1, v, z);
                            let pc = [
                                self.conc_grid[ic],
                                self.conc_grid[ic + 1],
                                self.conc_grid[ic + 2],
                                self.conc_grid[ic + 3],
                                self.conc_grid[ic + 4],
                            ];
                            let lat = mix_conc(
                                &self.conc_grid[il..il + PIGMENT_COUNT],
                                &self.conc_grid[ir..ir + PIGMENT_COUNT],
                                0.5,
                            );
                            let blended = mix_conc(&pc, &lat, (mix_rate * 0.75).min(0.50));
                            self.conc_grid[ic..ic + PIGMENT_COUNT].copy_from_slice(&blended);
                        }
                    }
                }
            }
        }

        // 3. Rolling Bank internal rotation & pressure-dependent lateral squeeze
        // Higher piled volume creates higher hydraulic pressure -> faster outward spreading!
        self.scratch_bank_conc.copy_from_slice(&self.bank_conc);

        for _pass in 0..3 {
            self.scratch_bank_vol.copy_from_slice(&self.bank_volume);
            for u in 0..(GRID_W - 1) {
                let va = self.scratch_bank_vol[u];
                let vb = self.scratch_bank_vol[u + 1];
                let diff = va - vb;
                if diff.abs() < 1e-4 {
                    continue;
                }
                let peak = va.max(vb);
                // Nonlinear squeeze coefficient: scales up when bank is thick
                let k = (0.12 + 0.10 * peak).clamp(0.12, 0.42);
                let flux = diff * k;
                self.bank_volume[u] -= flux;
                self.bank_volume[u + 1] += flux;

                // Carry pigment concentration along with the outward volume flow
                if flux > 0.002 && vb < va {
                    let ratio = if vb < 0.015 {
                        1.0
                    } else {
                        (flux / (vb + flux).max(1e-4)).clamp(0.0, 1.0)
                    };
                    for z in 0..LAYERS {
                        let ia = idx_bank_conc(u, z);
                        let ib = idx_bank_conc(u + 1, z);
                        let m = mix_conc(
                            &self.bank_conc[ib..ib + PIGMENT_COUNT],
                            &self.bank_conc[ia..ia + PIGMENT_COUNT],
                            ratio,
                        );
                        self.bank_conc[ib..ib + PIGMENT_COUNT].copy_from_slice(&m);
                    }
                } else if flux < -0.002 && va < vb {
                    let influx = -flux;
                    let ratio = if va < 0.015 {
                        1.0
                    } else {
                        (influx / (va + influx).max(1e-4)).clamp(0.0, 1.0)
                    };
                    for z in 0..LAYERS {
                        let ia = idx_bank_conc(u, z);
                        let ib = idx_bank_conc(u + 1, z);
                        let m = mix_conc(
                            &self.bank_conc[ia..ia + PIGMENT_COUNT],
                            &self.bank_conc[ib..ib + PIGMENT_COUNT],
                            ratio,
                        );
                        self.bank_conc[ia..ia + PIGMENT_COUNT].copy_from_slice(&m);
                    }
                }
            }
        }
        self.scratch_bank_conc.copy_from_slice(&self.bank_conc);

        for u in 0..GRID_W {
            let u_prev = u.saturating_sub(1);
            let u_next = (u + 1).min(GRID_W - 1);
            let u_l3 = u.saturating_sub(3);
            let u_r3 = (u + 3).min(GRID_W - 1);

            for z in 0..LAYERS {
                let z_next = (z + 1) % LAYERS;
                let bi_cur = idx_bank_conc(u, z);
                let bi_rot = idx_bank_conc(u, z_next);
                let bi_l = idx_bank_conc(u_prev, z);
                let bi_r = idx_bank_conc(u_next, z);
                let bi_l3 = idx_bank_conc(u_l3, z);
                let bi_r3 = idx_bank_conc(u_r3, z);

                let c_lat = mix_conc(
                    &self.scratch_bank_conc[bi_l..bi_l + PIGMENT_COUNT],
                    &self.scratch_bank_conc[bi_r..bi_r + PIGMENT_COUNT],
                    0.5,
                );
                let c_lat_wide = mix_conc(
                    &self.scratch_bank_conc[bi_l3..bi_l3 + PIGMENT_COUNT],
                    &self.scratch_bank_conc[bi_r3..bi_r3 + PIGMENT_COUNT],
                    0.5,
                );
                let c_lat_mix = mix_conc(&c_lat, &c_lat_wide, 0.35);
                let step1 = mix_conc(
                    &self.scratch_bank_conc[bi_cur..bi_cur + PIGMENT_COUNT],
                    &self.scratch_bank_conc[bi_rot..bi_rot + PIGMENT_COUNT],
                    (mix_rate * 0.32).min(0.35),
                );
                let step2 = mix_conc(&step1, &c_lat_mix, 0.12);
                self.bank_conc[bi_cur..bi_cur + PIGMENT_COUNT].copy_from_slice(&step2);
            }
        }

        // 4. Flux-conservative heightfield smoothing inside the nip (zero mass leak at boundaries)
        self.scratch_height.copy_from_slice(&self.heightfield);
        for v in NIP_START..NIP_END {
            for u in 0..(GRID_W - 1) {
                let ci = idx_cell(u, v);
                let cr = idx_cell(u + 1, v);
                let flux = (self.scratch_height[ci] - self.scratch_height[cr]) * 0.09;
                self.heightfield[ci] -= flux;
                self.heightfield[cr] += flux;
            }
        }
        self.scratch_height.copy_from_slice(&self.heightfield);
        for v in NIP_START..(NIP_END - 1) {
            for u in 0..GRID_W {
                let ci = idx_cell(u, v);
                let cn = idx_cell(u, v + 1);
                let flux = (self.scratch_height[ci] - self.scratch_height[cn]) * 0.09;
                self.heightfield[ci] -= flux;
                self.heightfield[cn] += flux;
            }
        }

        self.enforce_mass_conservation();
    }

    /// Begin peeling a flap from the left or right roller edge (real-time bare steel exposure).
    pub fn begin_peel_cut(&mut self, from_left: bool, v_start: f32) {
        self.rolled_conc.copy_from_slice(&self.conc_grid);
        self.rolled_height.copy_from_slice(&self.heightfield);
        self.cut_from_left = from_left;
        self.cut_start_v = v_start.clamp(0.0, 1.0);
    }

    /// Update live peeled region as the scraper moves inward from the edge, exposing bare steel.
    pub fn update_peel_cut(&mut self, u_curr: f32, v_curr: f32) {
        let u0 = if self.cut_from_left { 0.0 } else { 1.0 };
        let x0 = u0 * (GRID_W as f32 - 1.0);
        let y0 = self.cut_start_v * (GRID_H as f32 - 1.0);
        let x1 = u_curr.clamp(0.0, 1.0) * (GRID_W as f32 - 1.0);
        let y1 = v_curr.clamp(0.0, 1.0) * (GRID_H as f32 - 1.0);

        let dx = x1 - x0;
        let dy = y1 - y0;
        let len = (dx * dx + dy * dy).sqrt().max(1.0);
        let nx = -dy / len;
        let ny = dx / len;

        // Restore from snapshot first, then peel the active cut region cleanly to bare steel
        self.heightfield.copy_from_slice(&self.rolled_height);
        let u_min = x0.min(x1);
        let u_max = x0.max(x1);

        // Pick the smaller side of the cut line inside [u_min, u_max]
        let mut pos_c = 0usize;
        let mut neg_c = 0usize;
        for v in 0..GRID_H {
            for u in (u_min.floor() as usize)..=(u_max.ceil() as usize).min(GRID_W - 1) {
                let d = (u as f32 - x0) * nx + (v as f32 - y0) * ny;
                if d >= 0.0 {
                    pos_c += 1;
                } else {
                    neg_c += 1;
                }
            }
        }
        let peel_pos = pos_c <= neg_c;

        for v in 0..GRID_H {
            for u in (u_min.floor() as usize)..=(u_max.ceil() as usize).min(GRID_W - 1) {
                let d = (u as f32 - x0) * nx + (v as f32 - y0) * ny;
                let sd = if peel_pos { d } else { -d };
                let t = ((sd + 1.2) / 2.4).clamp(0.0, 1.0);
                let frac = t * t * (3.0 - 2.0 * t);
                if frac > 0.01 {
                    let ci = idx_cell(u, v);
                    self.heightfield[ci] = self.heightfield[ci] * (1.0 - frac) + 0.02 * frac;
                }
            }
        }
    }

    /// Finish the peel cut on release: restore saved sheet and execute clean mass-conserving fold-back.
    pub fn finish_fold_cut(&mut self, u_end: f32, v_end: f32) {
        self.conc_grid.copy_from_slice(&self.rolled_conc);
        self.heightfield.copy_from_slice(&self.rolled_height);
        let u0 = if self.cut_from_left { 0.0 } else { 1.0 };
        self.slice_and_fold(u0, self.cut_start_v, u_end, v_end);
    }

    /// Cancel an aborted/too-short peel cut and restore the saved sheet mass.
    pub fn cancel_peel_cut(&mut self) {
        self.conc_grid.copy_from_slice(&self.rolled_conc);
        self.heightfield.copy_from_slice(&self.rolled_height);
        self.sync_colors();
    }

    /// Angled straight-line scraper cut & fold (Z-layer flip + reflection/rotation + mass-conserving overflow).
    /// Coordinates (u0, v0) -> (u1, v1) are normalized in [0..1].
    pub fn slice_and_fold(&mut self, u0: f32, v0: f32, u1: f32, v1: f32) {
        let x0 = u0.clamp(0.0, 1.0) * (GRID_W as f32 - 1.0);
        let y0 = v0.clamp(0.0, 1.0) * (GRID_H as f32 - 1.0);
        let x1 = u1.clamp(0.0, 1.0) * (GRID_W as f32 - 1.0);
        let y1 = v1.clamp(0.0, 1.0) * (GRID_H as f32 - 1.0);

        let dx = x1 - x0;
        let dy = y1 - y0;
        let len2 = dx * dx + dy * dy;
        if len2 < 4.0 {
            return;
        }
        let len = len2.sqrt();
        // Unit normal to the cut line
        let nx = -dy / len;
        let ny = dx / len;

        // Determine which side is smaller (flap to peel & fold onto the opposite side)
        let mut pos_count = 0usize;
        let mut neg_count = 0usize;
        for v in 0..GRID_H {
            for u in 0..GRID_W {
                let d = (u as f32 - x0) * nx + (v as f32 - y0) * ny;
                if d >= 0.0 {
                    pos_count += 1;
                } else {
                    neg_count += 1;
                }
            }
        }
        if pos_count == 0 || neg_count == 0 {
            return;
        }
        let fold_pos_side = pos_count <= neg_count;

        self.scratch_conc.copy_from_slice(&self.conc_grid);
        self.scratch_height.copy_from_slice(&self.heightfield);

        // Scope peel & fold strictly to the cut's axial span [u_min, u_max] ("割到哪就只翻到哪")
        let u_min = x0.min(x1);
        let u_max = x0.max(x1);
        let span_mask = |u: f32| -> f32 {
            if u >= u_min && u <= u_max {
                1.0
            } else if u < u_min {
                (1.0 - (u_min - u) / 2.5).clamp(0.0, 1.0)
            } else {
                (1.0 - (u - u_max) / 2.5).clamp(0.0, 1.0)
            }
        };

        // Smoothstep helper for 3.2-texel anti-aliased diagonal cut edge (prevents vertex scalloping)
        let smooth_edge = |sd: f32| -> f32 {
            let t = ((sd + 1.6) / 3.2).clamp(0.0, 1.0);
            t * t * (3.0 - 2.0 * t)
        };

        // 1. Peel the flap side (scoped to cut span); all mass stays on the sheet via accordion fold-back
        let mut peeled_sum = 0.0f64;
        for v in 0..GRID_H {
            for u in 0..GRID_W {
                let s_mask = span_mask(u as f32);
                if s_mask <= 0.001 {
                    continue;
                }
                let d = (u as f32 - x0) * nx + (v as f32 - y0) * ny;
                let signed_d = if fold_pos_side { d } else { -d };
                let flap_frac = smooth_edge(signed_d) * s_mask;
                if flap_frac <= 0.001 {
                    continue;
                }

                let src_ci = idx_cell(u, v);
                let flap_h = self.scratch_height[src_ci];
                if flap_h <= 0.05 {
                    continue;
                }

                let peeled_h = flap_h.min(0.02);
                let moved_h = (flap_h - peeled_h) * flap_frac;
                self.heightfield[src_ci] = flap_h - moved_h;
                peeled_sum += moved_h as f64;
            }
        }

        // Helper to apply a single inverse-mapped fold sample onto (u, v)
        let max_u = (GRID_W - 1) as f32;
        let mut placed_h = vec![0.0f32; GRID_H * GRID_W];
        let apply_fold_sample = |dst_u: usize,
                                 dst_v: usize,
                                 sx_f: f32,
                                 sy_f: f32,
                                 flip_z: bool,
                                 mode: i8,
                                 placed_h: &mut [f32],
                                 conc_grid: &mut [f32],
                                 scratch_height: &[f32],
                                 scratch_conc: &[f32]| {
            if sx_f < 0.0 || sx_f > max_u {
                return;
            }
            let sy_wrapped = sy_f.rem_euclid(GRID_H as f32);
            let d_src = (sx_f - x0) * nx + (sy_wrapped - y0) * ny;
            let r_x = sx_f - 2.0 * d_src * nx;
            match mode {
                0 => {
                    if r_x < 0.0 || r_x > max_u {
                        return;
                    }
                }
                -1 => {
                    if r_x >= 0.0 {
                        return;
                    }
                }
                _ => {
                    if r_x <= max_u {
                        return;
                    }
                }
            }
            let signed_d_src = if fold_pos_side { d_src } else { -d_src };
            let src_frac = smooth_edge(signed_d_src) * span_mask(sx_f);
            if src_frac <= 0.001 {
                return;
            }
            let u0i = (sx_f.floor() as usize).min(GRID_W - 1);
            let u1i = (u0i + 1).min(GRID_W - 1);
            let v0i = sy_wrapped.floor() as usize % GRID_H;
            let v1i = (v0i + 1) % GRID_H;
            let fu = sx_f - u0i as f32;
            let fv = sy_wrapped - sy_wrapped.floor();

            let h00 = scratch_height[idx_cell(u0i, v0i)];
            let h10 = scratch_height[idx_cell(u1i, v0i)];
            let h01 = scratch_height[idx_cell(u0i, v1i)];
            let h11 = scratch_height[idx_cell(u1i, v1i)];
            let flap_h =
                (h00 * (1.0 - fu) + h10 * fu) * (1.0 - fv) + (h01 * (1.0 - fu) + h11 * fu) * fv;
            if flap_h <= 0.05 {
                return;
            }

            let peeled_h = (flap_h * 0.18).min(0.20);
            let moved_h = (flap_h - peeled_h) * src_frac;
            placed_h[idx_cell(dst_u, dst_v)] += moved_h;

            let su = (sx_f.round() as usize).min(GRID_W - 1);
            let sv = (sy_wrapped.round() as usize) % GRID_H;
            for z in 0..LAYERS {
                let dst_i = idx_conc(dst_u, dst_v, z);
                let src_z = if flip_z { LAYERS - 1 - z } else { z };
                let src_i = idx_conc(su, sv, src_z);
                let w = (if z >= 4 { 0.88 } else { 0.25 }) * src_frac;
                let stacked = mix_conc(
                    &conc_grid[dst_i..dst_i + PIGMENT_COUNT],
                    &scratch_conc[src_i..src_i + PIGMENT_COUNT],
                    w,
                );
                conc_grid[dst_i..dst_i + PIGMENT_COUNT].copy_from_slice(&stacked);
            }
        };

        // 2. Inverse-map onto the receiving side + accordion fold-back if reflection exceeds [0, max_u]
        for v in 0..GRID_H {
            for u in 0..GRID_W {
                let uf = u as f32;
                let vf = v as f32;

                // Primary reflection across cut line
                let d0 = (uf - x0) * nx + (vf - y0) * ny;
                let sx0 = uf - 2.0 * d0 * nx;
                let sy0 = vf - 2.0 * d0 * ny;
                apply_fold_sample(
                    u,
                    v,
                    sx0,
                    sy0,
                    true,
                    0,
                    &mut placed_h,
                    &mut self.conc_grid,
                    &self.scratch_height,
                    &self.scratch_conc,
                );

                // Left-edge (u = 0) accordion fold-back (skip u = 0 to avoid double-counting primary reflection)
                if u > 0 {
                    let u_ref_l = -uf;
                    let d_l = (u_ref_l - x0) * nx + (vf - y0) * ny;
                    let sx_l = u_ref_l - 2.0 * d_l * nx;
                    let sy_l = vf - 2.0 * d_l * ny;
                    apply_fold_sample(
                        u,
                        v,
                        sx_l,
                        sy_l,
                        false,
                        -1,
                        &mut placed_h,
                        &mut self.conc_grid,
                        &self.scratch_height,
                        &self.scratch_conc,
                    );
                }

                // Right-edge (u = max_u) accordion fold-back (skip u = max_u to avoid double-counting)
                if u < GRID_W - 1 {
                    let u_ref_r = 2.0 * max_u - uf;
                    let d_r = (u_ref_r - x0) * nx + (vf - y0) * ny;
                    let sx_r = u_ref_r - 2.0 * d_r * nx;
                    let sy_r = vf - 2.0 * d_r * ny;
                    apply_fold_sample(
                        u,
                        v,
                        sx_r,
                        sy_r,
                        false,
                        1,
                        &mut placed_h,
                        &mut self.conc_grid,
                        &self.scratch_height,
                        &self.scratch_conc,
                    );
                }
            }
        }

        let placed_sum: f64 = placed_h.iter().map(|&x| x as f64).sum();
        if placed_sum > 1e-4 {
            let scale = (peeled_sum / placed_sum) as f32;
            for (h, &ph) in self.heightfield.iter_mut().zip(placed_h.iter()) {
                *h += ph * scale;
            }
        }

        self.fold_count += 1;
        self.enforce_mass_conservation();
    }

    /// Begin peeling the sheet into a roll (saves state for feed_roll_90).
    pub fn begin_peel_roll(&mut self) {
        self.rolled_total_mass = self.total_mass();
        self.rolled_conc.copy_from_slice(&self.conc_grid);
        self.rolled_height.copy_from_slice(&self.heightfield);

        let mut active_min_u = GRID_W - 1;
        let mut active_max_u = 0usize;
        for u in 0..GRID_W {
            if self.rolled_height[idx_cell(u, GRID_H / 2)] > 0.25 {
                active_min_u = active_min_u.min(u);
                active_max_u = active_max_u.max(u);
            }
        }
        if active_max_u > active_min_u {
            let span = (active_max_u - active_min_u) as f32;
            for u in 0..GRID_W {
                let src_u = (active_min_u as f32 + (u as f32 / (GRID_W - 1) as f32) * span)
                    .round() as usize;
                let su = src_u.min(GRID_W - 1);
                for z in 0..LAYERS {
                    let bi = idx_bank_conc(u, z);
                    let si = idx_conc(su, GRID_H / 2, z);
                    self.bank_conc[bi..bi + PIGMENT_COUNT]
                        .copy_from_slice(&self.rolled_conc[si..si + PIGMENT_COUNT]);
                }
            }
            self.sync_colors();
        }
    }

    /// Progressively peel the silicone off the front roller (frac 0.0 -> 1.0) as it rolls up.
    pub fn set_peel_progress(&mut self, frac: f32) {
        let f = frac.clamp(0.0, 1.0);
        let peel_rows = (f * (GRID_H as f32)).round() as usize;
        for v in 0..peel_rows.min(GRID_H) {
            let row_off = v * GRID_W;
            self.heightfield[row_off..row_off + GRID_W].fill(0.02);
        }
        let bank_scale = (1.0 - f).max(0.0);
        for v in self.bank_volume.iter_mut() {
            *v *= bank_scale;
        }
    }

    /// Cut full sheet, roll into a spiral cylinder (absorbing the Rolling Bank!), and peel it OFF
    /// the front roller (exposing the bare steel roller underneath until feed_roll_90 is called).
    pub fn peel_into_roll(&mut self) {
        self.begin_peel_roll();
        self.set_peel_progress(1.0);
    }

    /// Rotate the peeled roll 90 degrees (vertical/end-first) and feed it into the CENTER of the nip,
    /// starting as a curved clay-like leading tongue exiting the nip (not instantaneously filling the
    /// whole circumference) while the Rolling Bank squeezes it outward and around the roller.
    pub fn feed_roll_90(&mut self) {
        let center_start = 28usize;
        let center_end = 100usize;
        let center_span = center_end - center_start;

        let mut active_min_u = GRID_W - 1;
        let mut active_max_u = 0usize;
        for u in 0..GRID_W {
            if self.rolled_height[idx_cell(u, GRID_H / 2)] > 0.25 {
                active_min_u = active_min_u.min(u);
                active_max_u = active_max_u.max(u);
            }
        }
        if active_max_u <= active_min_u {
            active_min_u = 0;
            active_max_u = GRID_W - 1;
        }
        let active_span = (active_max_u - active_min_u) as f32;

        // Start with bare steel heightfield everywhere
        self.heightfield.fill(0.02);
        self.bank_volume.fill(0.0);

        // Pre-fill conc_grid with representative silicone concentration
        // so differential Couette shear lag at the leading edge never exposes unpigmented placeholder texels.
        let mid_u = (active_min_u + active_max_u) / 2;
        for z in 0..LAYERS {
            let si = idx_conc(mid_u, GRID_H / 2, z);
            let sample = [
                self.rolled_conc[si],
                self.rolled_conc[si + 1],
                self.rolled_conc[si + 2],
                self.rolled_conc[si + 3],
                self.rolled_conc[si + 4],
            ];
            let layer_start = z * GRID_H * GRID_W * PIGMENT_COUNT;
            for slot in self.conc_grid[layer_start..layer_start + GRID_H * GRID_W * PIGMENT_COUNT]
                .chunks_exact_mut(PIGMENT_COUNT)
            {
                slot.copy_from_slice(&sample);
            }
        }

        let mut deposited_sheet_mass = 0.0f32;
        for u in 0..GRID_W {
            if u < center_start || u >= center_end {
                deposited_sheet_mass += 0.02 * (GRID_H as f32);
                continue;
            }
            let dist_center = ((u as f32 - 64.0) / 36.0).abs().clamp(0.0, 1.0);
            let bell = (1.0 - dist_center * dist_center).powi(2);
            // Short leading seed inside the nip so the entire visible sheet extrudes seamlessly from bank_volume
            let tongue_end = NIP_START + (24.0 * bell).round() as usize;
            let lat_taper = (1.0 - dist_center.powi(3)).clamp(0.30, 1.0);
            let u_local_f = ((u - center_start) as f32) / (center_span as f32);
            let src_v = (u_local_f * (GRID_H as f32 - 1.0)).round() as usize;

            for v in 0..GRID_H {
                if v < NIP_START || v > tongue_end {
                    deposited_sheet_mass += 0.02;
                    continue;
                }
                // Soft rounded leading-edge taper over last 6 texels
                let edge_taper = if v > tongue_end.saturating_sub(6) {
                    let rem = (tongue_end - v) as f32 / 6.0;
                    rem.clamp(0.35, 1.0)
                } else {
                    1.0
                };

                let v_frac = (v - NIP_START) as f32 / ((tongue_end - NIP_START).max(1) as f32);
                let src_u = (active_min_u as f32 + v_frac * active_span).round() as usize;

                let dst_ci = idx_cell(u, v);
                let src_ci = idx_cell(src_u.min(GRID_W - 1), src_v.min(GRID_H - 1));
                let h = ((self.rolled_height[src_ci] * 1.25).clamp(0.85, 1.8) * edge_taper * lat_taper).max(0.18);
                self.heightfield[dst_ci] = h;
                deposited_sheet_mass += h;

                for z in 0..LAYERS {
                    let dst_i = idx_conc(u, v, z);
                    let su = src_u.min(GRID_W - 1);
                    let sv = src_v.min(GRID_H - 1);
                    let i_same = idx_conc(su, sv, z);
                    let i_opp = idx_conc(su, sv, LAYERS - 1 - z);
                    let spiral_w = 0.25 + 0.15 * ((v as f32 / GRID_H as f32) * 12.56).sin().abs();
                    let mixed = mix_conc(
                        &self.rolled_conc[i_same..i_same + PIGMENT_COUNT],
                        &self.rolled_conc[i_opp..i_opp + PIGMENT_COUNT],
                        spiral_w,
                    );
                    self.conc_grid[dst_i..dst_i + PIGMENT_COUNT].copy_from_slice(&mixed);
                }
            }
        }

        // Reserve 65% of remaining mass to be fed incrementally as the upright roll shrinks
        let remaining_mass = (self.rolled_total_mass - deposited_sheet_mass).max(0.0);
        let initial_bank_mass = remaining_mass * 0.35;
        self.pending_roll_mass = remaining_mass * 0.65;
        self.pending_roll_delivered = 0.0;

        let mut weight_sum = 0.0f32;
        for u in center_start..center_end {
            let dist_center = ((u as f32 - 64.0) / 36.0).abs().clamp(0.0, 1.0);
            weight_sum += (1.0 - dist_center * dist_center).powi(2);
        }

        for i in 0..center_span {
            let u = center_start + i;
            let dist_center = ((u as f32 - 64.0) / 36.0).abs().clamp(0.0, 1.0);
            let w = (1.0 - dist_center * dist_center).powi(2);
            let col_mass = initial_bank_mass * (w / weight_sum.max(1e-4));
            self.bank_volume[u] = col_mass / (NIP_WIDTH as f32);

            // Sample rotated 90-degree concentrations from rolled_conc (old v -> new u, old u -> feed axis)
            let src_v = (((i as f32) / (center_span as f32)) * (GRID_H as f32 - 1.0))
                .round() as usize;
            let su_a = (GRID_W / 6).min(GRID_W - 1);
            let su_b = (GRID_W / 2).min(GRID_W - 1);
            for z in 0..LAYERS {
                let bi = idx_bank_conc(u, z);
                let ia = idx_conc(su_a, src_v.min(GRID_H - 1), z);
                let ib = idx_conc(su_b, src_v.min(GRID_H - 1), LAYERS - 1 - z);
                let mixed = mix_conc(
                    &self.rolled_conc[ia..ia + PIGMENT_COUNT],
                    &self.rolled_conc[ib..ib + PIGMENT_COUNT],
                    0.35,
                );
                self.bank_conc[bi..bi + PIGMENT_COUNT].copy_from_slice(&mixed);
            }
        }

        // Clamp outer bank_conc to edge concentrations so spreading never pulls stale/bare values
        for u in 0..center_start {
            for z in 0..LAYERS {
                let dst = idx_bank_conc(u, z);
                let src = idx_bank_conc(center_start, z);
                self.bank_conc.copy_within(src..src + PIGMENT_COUNT, dst);
            }
        }
        for u in center_end..GRID_W {
            for z in 0..LAYERS {
                let dst = idx_bank_conc(u, z);
                let src = idx_bank_conc(center_end - 1, z);
                self.bank_conc.copy_within(src..src + PIGMENT_COUNT, dst);
            }
        }

        self.fold_count += 1;
        self.enforce_mass_conservation();
    }

    /// Incrementally feed a fraction (0..1) of the upright roll's remaining mass into the Rolling Bank
    /// in lockstep with the 3D roll shrinking into the nip.
    pub fn feed_roll_increment(&mut self, frac_delta: f32) {
        let remaining = self.pending_roll_mass - self.pending_roll_delivered;
        if remaining <= 1e-4 || frac_delta <= 0.0 {
            return;
        }
        let prev_prog = (self.pending_roll_delivered / self.pending_roll_mass.max(1e-4)).clamp(0.0, 1.0);
        let chunk = (self.pending_roll_mass * frac_delta).min(remaining);
        self.pending_roll_delivered += chunk;
        let curr_prog = (self.pending_roll_delivered / self.pending_roll_mass.max(1e-4)).clamp(0.0, 1.0);

        let center_start = 28usize;
        let center_end = 100usize;
        let center_span = center_end - center_start;
        let mut weight_sum = 0.0f32;
        for u in center_start..center_end {
            let dist_center = ((u as f32 - 64.0) / 36.0).abs().clamp(0.0, 1.0);
            weight_sum += (1.0 - dist_center * dist_center).powi(2);
        }

        // Sample across [prev_prog..curr_prog] so both incremental (60Hz) and single-shot feeds mix all old u slices
        let sub_steps = if frac_delta > 0.25 { 5usize } else { 1usize };
        let sub_chunk = chunk / (sub_steps as f32);
        for s in 0..sub_steps {
            let t = prev_prog + (curr_prog - prev_prog) * ((s as f32 + 0.5) / sub_steps as f32);
            let src_u = (t * (GRID_W as f32 - 1.0)).round() as usize;
            let su = src_u.min(GRID_W - 1);

            for i in 0..center_span {
                let u = center_start + i;
                let dist_center = ((u as f32 - 64.0) / 36.0).abs().clamp(0.0, 1.0);
                let w = (1.0 - dist_center * dist_center).powi(2);
                let col_mass = sub_chunk * (w / weight_sum.max(1e-4));
                let add_vol = col_mass / (NIP_WIDTH as f32);
                let old_vol = self.bank_volume[u];
                self.bank_volume[u] = old_vol + add_vol;

                if add_vol > 1e-5 {
                    let ratio = (add_vol / (old_vol + add_vol)).clamp(0.08, 0.85);
                    let src_v = (((i as f32) / (center_span as f32)) * (GRID_H as f32 - 1.0))
                        .round() as usize;
                    let sv = src_v.min(GRID_H - 1);
                    for z in 0..LAYERS {
                        let bi = idx_bank_conc(u, z);
                        let si_a = idx_conc(su, sv, z);
                        let si_b = idx_conc(su, sv, LAYERS - 1 - z);
                        let feed_c = mix_conc(
                            &self.rolled_conc[si_a..si_a + PIGMENT_COUNT],
                            &self.rolled_conc[si_b..si_b + PIGMENT_COUNT],
                            0.35,
                        );
                        let cur_b = [
                            self.bank_conc[bi],
                            self.bank_conc[bi + 1],
                            self.bank_conc[bi + 2],
                            self.bank_conc[bi + 3],
                            self.bank_conc[bi + 4],
                        ];
                        let mixed = mix_conc(&cur_b, &feed_c, ratio);
                        self.bank_conc[bi..bi + PIGMENT_COUNT].copy_from_slice(&mixed);
                    }
                }
            }
        }
        self.enforce_mass_conservation();
    }

    /// Convenience single-step roll and 90-degree re-feed (used by tests).
    pub fn roll_and_refeed(&mut self) {
        self.peel_into_roll();
        self.feed_roll_90();
        self.feed_roll_increment(1.0);
    }

    /// Strided average of Rolling Bank volume for audio modulation (avoids JS loop).
    pub fn bank_avg(&self) -> f32 {
        let mut sum = 0.0f32;
        for u in (0..GRID_W).step_by(8) {
            sum += self.bank_volume[u];
        }
        sum / ((GRID_W / 8) as f32)
    }

    /// Compute per-column silicone mass profile in Rust and return (min_u, max_u) active span.
    pub fn compute_roll_profile(&mut self) -> (usize, usize) {
        let mut min_u = GRID_W - 1;
        let mut max_u = 0usize;
        let sample_count = (GRID_H / 8) as f32;
        for u in 0..GRID_W {
            let mut sum = 0.0f32;
            for v in (0..GRID_H).step_by(8) {
                sum += self.heightfield[idx_cell(u, v)];
            }
            let thick = (sum / sample_count) + self.bank_volume[u] * 0.4;
            self.roll_col_thick[u] = thick;
            if thick > 0.18 {
                if u < min_u {
                    min_u = u;
                }
                if u > max_u {
                    max_u = u;
                }
            }
        }
        if max_u <= min_u {
            (0, GRID_W - 1)
        } else {
            (min_u, max_u)
        }
    }

    /// Strided 6-10 Hz evaluation of average color, ΔE00, 8-layer homogeneity %, and marble contrast.
    /// Returns None if the roller is currently peeled bare (e.g. during roll-up) so metrics hold steady.
    pub fn compute_metrics(&self) -> Option<MetricsSnapshot> {
        let mut sum_r = 0.0f64;
        let mut sum_g = 0.0f64;
        let mut sum_b = 0.0f64;
        let mut count = 0usize;

        let mut z_var_sum = 0.0f64;
        let mut z_samples = 0usize;

        let mut surf_contrast_sum = 0.0f64;
        let mut surf_samples = 0usize;

        for v in (0..GRID_H).step_by(8) {
            for u in (0..GRID_W).step_by(4) {
                // Skip bare steel columns so they don't skew color/homogeneity metrics
                if self.heightfield[idx_cell(u, v)] < 0.15 {
                    continue;
                }
                let mut col_r = 0.0f64;
                let mut col_g = 0.0f64;
                let mut col_b = 0.0f64;

                for z in 0..LAYERS {
                    let i = idx_voxel(u, v, z);
                    col_r += self.color_grid[i] as f64;
                    col_g += self.color_grid[i + 1] as f64;
                    col_b += self.color_grid[i + 2] as f64;
                }
                let mean_r = col_r / (LAYERS as f64);
                let mean_g = col_g / (LAYERS as f64);
                let mean_b = col_b / (LAYERS as f64);

                sum_r += mean_r;
                sum_g += mean_g;
                sum_b += mean_b;
                count += 1;

                // Z-layer variance for homogeneity
                for z in 0..LAYERS {
                    let i = idx_voxel(u, v, z);
                    let dr = self.color_grid[i] as f64 - mean_r;
                    let dg = self.color_grid[i + 1] as f64 - mean_g;
                    let db = self.color_grid[i + 2] as f64 - mean_b;
                    z_var_sum += (dr * dr + dg * dg + db * db) / 3.0;
                    z_samples += 1;
                }

                // Surface neighbor contrast for peak-marble auto-capture
                let u_next = (u + 4).min(GRID_W - 1);
                let v_next = (v + 8) % GRID_H;
                let s0 = idx_voxel(u, v, LAYERS - 1);
                let su = idx_voxel(u_next, v, LAYERS - 1);
                let sv = idx_voxel(u, v_next, LAYERS - 1);
                let du = (self.color_grid[s0] as f64 - self.color_grid[su] as f64).abs()
                    + (self.color_grid[s0 + 1] as f64 - self.color_grid[su + 1] as f64).abs()
                    + (self.color_grid[s0 + 2] as f64 - self.color_grid[su + 2] as f64).abs();
                let dv = (self.color_grid[s0] as f64 - self.color_grid[sv] as f64).abs()
                    + (self.color_grid[s0 + 1] as f64 - self.color_grid[sv + 1] as f64).abs()
                    + (self.color_grid[s0 + 2] as f64 - self.color_grid[sv + 2] as f64).abs();
                surf_contrast_sum += (du + dv) / 6.0;
                surf_samples += 1;
            }
        }

        if count < 8 {
            return None;
        }
        let count_f = count as f64;
        let avg_rgb = [
            (sum_r / count_f).round().clamp(0.0, 255.0) as u8,
            (sum_g / count_f).round().clamp(0.0, 255.0) as u8,
            (sum_b / count_f).round().clamp(0.0, 255.0) as u8,
        ];

        let avg_lab = srgb_u8_to_lab(avg_rgb);
        let delta_e = delta_e_2000(avg_lab, self.target_lab);

        // Normalize Z-layer + surface variance into 0..100% homogeneity
        let z_std = (z_var_sum / (z_samples.max(1) as f64)).sqrt();
        let surf_contrast = (surf_contrast_sum / (surf_samples.max(1) as f64)) as f32;
        let combined_spread = (z_std as f32) * 0.65 + surf_contrast * 0.85;
        let homogeneity = (100.0 * (1.0 - (combined_spread / 55.0))).clamp(0.0, 100.0);

        Some(MetricsSnapshot {
            avg_rgb,
            delta_e,
            homogeneity,
            surface_contrast: surf_contrast,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slice_and_fold_preserves_mass() {
        let mut mill = MillCore::new(0);
        mill.cut_and_drop_pigment(2, 20.0);
        let mass_before = mill.total_mass();
        mill.slice_and_fold(0.15, 0.2, 0.85, 0.75);
        let mass_after = mill.total_mass();
        assert!(
            (mass_before - mass_after).abs() < 1.0,
            "Mass changed after slice_and_fold: before={}, after={}",
            mass_before,
            mass_after
        );
    }

    #[test]
    fn slice_and_fold_reverses_z_layers() {
        let mut mill = MillCore::new(0);
        // Paint bottom layer (z=0) Magenta and top layer (z=7) Cyan on one half
        for v in 0..GRID_H {
            for u in 0..40 {
                let bot = idx_conc(u, v, 0);
                mill.conc_grid[bot..bot + PIGMENT_COUNT].copy_from_slice(&[0.0, 0.8, 0.0, 0.0, 0.0]);
                let top = idx_conc(u, v, 7);
                mill.conc_grid[top..top + PIGMENT_COUNT].copy_from_slice(&[0.8, 0.0, 0.0, 0.0, 0.0]);
            }
        }
        mill.sync_colors();
        mill.slice_and_fold(0.32, 0.0, 0.32, 1.0);
        mill.sync_colors();
        // Check opposite side top layer (z=7) received flipped bottom Magenta (R > B)
        let flipped_top = idx_voxel(50, 128, 7);
        assert!(
            mill.color_grid[flipped_top] > mill.color_grid[flipped_top + 2],
            "Expected red channel from flipped layer 0 on top layer 7, got {:?}",
            &mill.color_grid[flipped_top..flipped_top + 4]
        );
    }

    #[test]
    fn roll_and_refeed_rotates_90_degrees() {
        let mut mill = MillCore::new(0);
        // Paint a narrow stripe along u = 16 (left side) across all v with Magenta
        for v in 0..GRID_H {
            let i = idx_conc(16, v, 7);
            mill.conc_grid[i..i + PIGMENT_COUNT].copy_from_slice(&[0.0, 0.9, 0.0, 0.0, 0.0]);
        }
        mill.sync_colors();
        mill.roll_and_refeed();
        // After 90-deg rotation, u=16 (16/127 ≈ 0.126 of width) maps to v ≈ 116 + 0.126*24 ≈ 119 at u=64
        let rotated_i = idx_conc(64, 119, 7);
        assert!(
            mill.conc_grid[rotated_i + 1] > 0.2,
            "Expected rotated Magenta stripe across u=64, v=119, got {:?}",
            &mill.conc_grid[rotated_i..rotated_i + PIGMENT_COUNT]
        );
    }

    #[test]
    fn roll_and_refeed_mixes_left_and_right_colors() {
        let mut mill = MillCore::new(0);
        // Paint left half Magenta, right half Cyan
        for v in 0..GRID_H {
            for u in 0..GRID_W {
                let c = if u < GRID_W / 2 {
                    [0.0, 0.6, 0.0, 0.0, 0.0]
                } else {
                    [0.6, 0.0, 0.0, 0.0, 0.0]
                };
                for z in 0..LAYERS {
                    let i = idx_conc(u, v, z);
                    mill.conc_grid[i..i + PIGMENT_COUNT].copy_from_slice(&c);
                }
            }
        }
        mill.total_pigment_grams = [42.5, 42.5, 0.0, 0.0, 0.0];
        mill.sync_colors();
        mill.roll_and_refeed();
        for _ in 0..60 {
            mill.step(0.016, 1.0);
        }
        mill.sync_colors();
        // Both sides of the Rolling Bank should now have both Magenta and Cyan blended symmetrically
        let left_bi = (40 * LAYERS + 4) * 4;
        let right_bi = (88 * LAYERS + 4) * 4;
        let left_px = &mill.bank_colors[left_bi..left_bi + 4];
        let right_px = &mill.bank_colors[right_bi..right_bi + 4];
        let lr_diff = (left_px[0] as i32 - right_px[0] as i32).abs()
            + (left_px[2] as i32 - right_px[2] as i32).abs();
        assert!(
            lr_diff <= 6,
            "Expected left & right bank colors to converge symmetrically, got left={:?}, right={:?}",
            left_px,
            right_px
        );
    }

    #[test]
    fn roll_and_refeed_preserves_mass() {
        let mut mill = MillCore::new(0);
        let mass_before = mill.total_mass();
        mill.roll_and_refeed();
        let mass_after = mill.total_mass();
        assert!(
            (mass_before - mass_after).abs() < 2.0,
            "Mass changed after roll_and_refeed: before={}, after={}",
            mass_before,
            mass_after
        );
    }

    #[test]
    fn step_and_repeated_folds_preserve_mass() {
        let mut mill = MillCore::new(0);
        mill.cut_and_drop_pigment(0, 20.0);
        let mass_before = mill.total_mass();

        for _ in 0..120 {
            mill.step(0.016, 1.0);
        }
        mill.slice_and_fold(0.0, 0.25, 0.72, 0.65);
        for _ in 0..120 {
            mill.step(0.016, 2.5);
        }
        mill.slice_and_fold(1.0, 0.30, 0.35, 0.70);
        for _ in 0..120 {
            mill.step(0.016, 1.0);
        }

        let mass_after = mill.total_mass();
        assert!(
            (mass_before - mass_after).abs() < 2.0,
            "Mass drifted after steps and folds: before={}, after={}",
            mass_before,
            mass_after
        );
    }

    #[test]
    fn recipe_drops_converge_to_target_delta_e() {
        for seed in [424242u32, 1337, 987654] {
            let mut mill = MillCore::new(0);
            mill.randomize_target(seed);
            for pid in 0..PIGMENT_COUNT {
                let g = mill.target_recipe_grams[pid];
                if g > 0.5 {
                    // Split into two drops to verify order & split-drop invariance
                    let g1 = (g * 0.6).floor();
                    let g2 = g - g1;
                    if g1 > 0.0 {
                        mill.cut_and_drop_pigment(pid, g1);
                    }
                    if g2 > 0.0 {
                        mill.cut_and_drop_pigment(pid, g2);
                    }
                }
            }
            for _ in 0..240 {
                mill.step(0.016, 2.5);
            }
            mill.roll_and_refeed();
            for _ in 0..240 {
                mill.step(0.016, 2.5);
            }
            mill.roll_and_refeed();
            for _ in 0..240 {
                mill.step(0.016, 2.5);
            }
            mill.sync_colors();
            let m = mill.compute_metrics().unwrap();
            assert!(
                m.delta_e <= 2.2,
                "Expected recipe drops to converge to target (seed={}): final_de={}, homog={}, target={:?}, avg={:?}",
                seed,
                m.delta_e,
                m.homogeneity,
                mill.target_rgb,
                m.avg_rgb
            );
        }
    }
}
