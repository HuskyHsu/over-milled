//! 2.5D heightfield, Rolling Bank reservoir, Couette shear advection, and angled slice_and_fold.

use crate::color_metrics::{delta_e_2000, srgb_u8_to_lab, Lab};
use crate::km::{
    mix_concentrations_to_srgb_u8, mix_srgb_u8_km, random_solvable_target_srgb,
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

pub struct MetricsSnapshot {
    pub avg_rgb: [u8; 3],
    pub delta_e: f32,
    pub homogeneity: f32,
    pub surface_contrast: f32,
}

pub struct MillCore {
    /// RGBA8 3D voxel grid (LAYERS * GRID_H * GRID_W * 4 = 1,048,576 bytes).
    pub color_grid: Vec<u8>,
    scratch_grid: Vec<u8>,

    /// 2.5D silicone thickness heightfield (GRID_H * GRID_W floats).
    pub heightfield: Vec<f32>,
    scratch_height: Vec<f32>,

    /// Rolling Bank excess volume along axial width u (GRID_W floats).
    pub bank_volume: Vec<f32>,
    scratch_bank_vol: Vec<f32>,

    /// Rolling Bank 8-layer color reservoir (GRID_W * LAYERS * 4 bytes).
    pub bank_colors: Vec<u8>,
    scratch_bank_colors: Vec<u8>,

    /// Dedicated saved roll/cut buffers for peel_into_roll and live edge peeling.
    rolled_grid: Vec<u8>,
    rolled_height: Vec<f32>,
    rolled_total_mass: f32,
    pending_roll_mass: f32,
    pending_roll_delivered: f32,
    cut_from_left: bool,
    cut_start_v: f32,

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
    rng_state: u32,
}

impl MillCore {
    pub fn new(preset_idx: usize) -> Self {
        let voxel_bytes = LAYERS * GRID_H * GRID_W * 4;
        let cell_count = GRID_H * GRID_W;
        let bank_bytes = GRID_W * LAYERS * 4;

        let mut core = Self {
            color_grid: vec![0u8; voxel_bytes],
            scratch_grid: vec![0u8; voxel_bytes],
            heightfield: vec![BASE_THICKNESS; cell_count],
            scratch_height: vec![BASE_THICKNESS; cell_count],
            bank_volume: vec![0.32; GRID_W],
            scratch_bank_vol: vec![0.32; GRID_W],
            bank_colors: vec![0u8; bank_bytes],
            scratch_bank_colors: vec![0u8; bank_bytes],
            rolled_grid: vec![0u8; voxel_bytes],
            rolled_height: vec![BASE_THICKNESS; cell_count],
            rolled_total_mass: 0.0,
            pending_roll_mass: 0.0,
            pending_roll_delivered: 0.0,
            cut_from_left: true,
            cut_start_v: 0.5,
            layer_phase: [0.0; LAYERS],
            step_parity: 0,
            roll_col_thick: vec![0.0; GRID_W],
            total_v_advected: 0.0,
            roller_angle: 0.0,
            fold_count: 0,
            target_preset_idx: preset_idx % TARGET_PRESETS.len(),
            target_rgb: [255, 159, 28],
            target_lab: srgb_u8_to_lab([255, 159, 28]),
            rng_state: 0x1357_2468,
        };
        core.reset(preset_idx);
        core
    }

    pub fn reset(&mut self, preset_idx: usize) {
        self.target_preset_idx = preset_idx % TARGET_PRESETS.len();
        self.target_rgb = target_srgb_for_preset(self.target_preset_idx);
        self.target_lab = srgb_u8_to_lab(self.target_rgb);

        // Translucent milky raw silicone base color
        let base_rgb = mix_concentrations_to_srgb_u8(&[0.0; PIGMENT_COUNT], 1.0);
        for px in self.color_grid.chunks_exact_mut(4) {
            px[0] = base_rgb[0];
            px[1] = base_rgb[1];
            px[2] = base_rgb[2];
            px[3] = 72; // Translucent milky jelly look
        }
        for px in self.bank_colors.chunks_exact_mut(4) {
            px[0] = base_rgb[0];
            px[1] = base_rgb[1];
            px[2] = base_rgb[2];
            px[3] = 72;
        }
        self.heightfield.fill(BASE_THICKNESS);
        self.bank_volume.fill(0.32);
        self.layer_phase = [0.0; LAYERS];
        self.total_v_advected = 0.0;
        self.roller_angle = 0.0;
        self.fold_count = 0;
    }

    pub fn randomize_target(&mut self, seed: u32) {
        self.target_rgb = random_solvable_target_srgb(seed ^ self.rng_state);
        self.target_lab = srgb_u8_to_lab(self.target_rgb);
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
        // Ultra-concentrated masterbatch pigment colors for vivid tinting impact
        let pig_rgb: [u8; 3] = match pid {
            0 => [0, 145, 235],   // Deep Cyan
            1 => [225, 0, 115],   // Deep Magenta
            2 => [255, 205, 0],   // Rich Yellow
            3 => [18, 18, 22],    // Carbon Black
            _ => [252, 253, 255], // Titanium White
        };
        let pig_rgba = [pig_rgb[0], pig_rgb[1], pig_rgb[2], 252];

        // Randomize lateral drop position away from extreme cheeks
        let u_norm = 0.20 + 0.60 * self.next_rand();
        let u_center = (u_norm * (GRID_W as f32)) as isize;
        // Top-back of front roller (just before entering the nip at v=116..138)
        let v_center = 90isize;

        // Compact solid lump at drop point scaled proportionally to sliced grams (3g .. 29g)
        let scale = (grams / 10.0).clamp(0.28, 3.0);
        let radius_u = (3.5 + 4.8 * scale.sqrt()) as isize;
        let radius_v = (4.5 + 5.5 * scale.sqrt()) as isize;
        let bump_height = (0.85 * scale).clamp(0.28, 2.2);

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
                let v = ((v_center + dv).rem_euclid(GRID_H as isize)) as usize;
                let uu = u as usize;
                let weight = (1.0 - dist2).clamp(0.0, 1.0);

                // Solid lump sits visibly on top of the silicone sheet
                self.heightfield[idx_cell(uu, v)] += bump_height * weight;

                // Paint the lump itself with pure saturated pigment (outer layers)
                for z in 3..LAYERS {
                    let layer_w = if z >= 5 { 0.99 } else { 0.82 } * weight;
                    let idx = idx_voxel(uu, v, z);
                    let cur = [
                        self.color_grid[idx],
                        self.color_grid[idx + 1],
                        self.color_grid[idx + 2],
                        self.color_grid[idx + 3],
                    ];
                    let mixed = mix_srgb_u8_km(cur, pig_rgba, layer_w);
                    self.color_grid[idx..idx + 4].copy_from_slice(&mixed);
                }
            }
        }

        u_norm
    }

    /// Directly smear CMYKW pigment with the spatula onto existing silicone at (u_norm, v_norm).
    /// Returns true if silicone was present at the smear location.
    pub fn smear_pigment(&mut self, pigment_id: usize, u_norm: f32, v_norm: f32, amount: f32) -> bool {
        let pid = pigment_id.min(PIGMENT_COUNT - 1);
        let pig_rgb: [u8; 3] = match pid {
            0 => [0, 145, 235],
            1 => [225, 0, 115],
            2 => [255, 205, 0],
            3 => [18, 18, 22],
            _ => [252, 253, 255],
        };
        let pig_rgba = [pig_rgb[0], pig_rgb[1], pig_rgb[2], 252];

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
                    let layer_w = (if z >= 6 { 0.92 } else { 0.65 }) * w;
                    let idx = idx_voxel(uu, v, z);
                    let cur = [
                        self.color_grid[idx],
                        self.color_grid[idx + 1],
                        self.color_grid[idx + 2],
                        self.color_grid[idx + 3],
                    ];
                    let mixed = mix_srgb_u8_km(cur, pig_rgba, layer_w);
                    self.color_grid[idx..idx + 4].copy_from_slice(&mixed);
                }
            }
        }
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

        // Advect color_grid along periodic v
        for z in 0..LAYERS {
            let shift = shifts[z] % GRID_H;
            if shift == 0 {
                let start = z * GRID_H * GRID_W * 4;
                let end = start + GRID_H * GRID_W * 4;
                self.scratch_grid[start..end].copy_from_slice(&self.color_grid[start..end]);
                continue;
            }
            for v in 0..GRID_H {
                let src_v = (v + GRID_H - shift) % GRID_H;
                let dst_off = ((z * GRID_H + v) * GRID_W) * 4;
                let src_off = ((z * GRID_H + src_v) * GRID_W) * 4;
                self.scratch_grid[dst_off..dst_off + GRID_W * 4]
                    .copy_from_slice(&self.color_grid[src_off..src_off + GRID_W * 4]);
            }
        }
        std::mem::swap(&mut self.color_grid, &mut self.scratch_grid);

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
                    let top_idx = idx_voxel(u, v, LAYERS - 1);
                    let top_px = [
                        self.color_grid[top_idx],
                        self.color_grid[top_idx + 1],
                        self.color_grid[top_idx + 2],
                        self.color_grid[top_idx + 3],
                    ];
                    let bi = (u * LAYERS + (LAYERS - 1)) * 4;
                    let b_px = [
                        self.bank_colors[bi],
                        self.bank_colors[bi + 1],
                        self.bank_colors[bi + 2],
                        self.bank_colors[bi + 3],
                    ];
                    let mixed = mix_srgb_u8_km(b_px, top_px, 0.52);
                    self.bank_colors[bi..bi + 4].copy_from_slice(&mixed);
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
                            let vi = idx_voxel(u, v, z);
                            let bi = (u * LAYERS + z) * 4;
                            let v_px = [
                                self.color_grid[vi],
                                self.color_grid[vi + 1],
                                self.color_grid[vi + 2],
                                self.color_grid[vi + 3],
                            ];
                            let b_px = [
                                self.bank_colors[bi],
                                self.bank_colors[bi + 1],
                                self.bank_colors[bi + 2],
                                self.bank_colors[bi + 3],
                            ];
                            let refilled = mix_srgb_u8_km(v_px, b_px, fill_ratio);
                            self.color_grid[vi..vi + 4].copy_from_slice(&refilled);
                        }
                    }
                }

                // Active kneading exchange between sheet layers and ALL 8 Rolling Bank layers
                if v < NIP_START + 14 && self.bank_volume[u] > 0.01 {
                    let exchange_w = (mix_rate * 2.5).clamp(0.08, 0.65);
                    for z in 0..LAYERS {
                        let sheet_z = z;
                        let vi = idx_voxel(u, v, sheet_z);
                        let bi = (u * LAYERS + z) * 4;
                        let v_px = [
                            self.color_grid[vi],
                            self.color_grid[vi + 1],
                            self.color_grid[vi + 2],
                            self.color_grid[vi + 3],
                        ];
                        let b_px = [
                            self.bank_colors[bi],
                            self.bank_colors[bi + 1],
                            self.bank_colors[bi + 2],
                            self.bank_colors[bi + 3],
                        ];
                        let new_v = mix_srgb_u8_km(v_px, b_px, exchange_w * 0.78);
                        let new_b = mix_srgb_u8_km(b_px, v_px, exchange_w);
                        self.color_grid[vi..vi + 4].copy_from_slice(&new_v);
                        self.bank_colors[bi..bi + 4].copy_from_slice(&new_b);
                    }
                }

                // Vertical Kubelka-Munk diffusion across adjacent Z-layers inside nip (checkerboard parity halves KM calls)
                if (u + v + self.step_parity) % 2 == 0 {
                    let z_w = (mix_rate * 1.45).min(0.55);
                    for z in 0..(LAYERS - 1) {
                        let i0 = idx_voxel(u, v, z);
                        let i1 = idx_voxel(u, v, z + 1);
                        let p0 = [
                            self.color_grid[i0],
                            self.color_grid[i0 + 1],
                            self.color_grid[i0 + 2],
                            self.color_grid[i0 + 3],
                        ];
                        let p1 = [
                            self.color_grid[i1],
                            self.color_grid[i1 + 1],
                            self.color_grid[i1 + 2],
                            self.color_grid[i1 + 3],
                        ];
                        let m0 = mix_srgb_u8_km(p0, p1, z_w);
                        let m1 = mix_srgb_u8_km(p1, p0, z_w);
                        self.color_grid[i0..i0 + 4].copy_from_slice(&m0);
                        self.color_grid[i1..i1 + 4].copy_from_slice(&m1);
                    }
                }

                // Lateral (axial u) squeeze spreading inside the high-pressure nip
                if u > 0 && u < GRID_W - 1 && (u + v + self.step_parity) % 2 == 0 {
                    for z in 2..LAYERS {
                        let ic = idx_voxel(u, v, z);
                        let il = idx_voxel(u - 1, v, z);
                        let ir = idx_voxel(u + 1, v, z);
                        let pc = [
                            self.color_grid[ic],
                            self.color_grid[ic + 1],
                            self.color_grid[ic + 2],
                            self.color_grid[ic + 3],
                        ];
                        let pl = [
                            self.color_grid[il],
                            self.color_grid[il + 1],
                            self.color_grid[il + 2],
                            self.color_grid[il + 3],
                        ];
                        let pr = [
                            self.color_grid[ir],
                            self.color_grid[ir + 1],
                            self.color_grid[ir + 2],
                            self.color_grid[ir + 3],
                        ];
                        let lat = mix_srgb_u8_km(pl, pr, 0.5);
                        let blended = mix_srgb_u8_km(pc, lat, (mix_rate * 0.75).min(0.50));
                        self.color_grid[ic..ic + 4].copy_from_slice(&blended);
                    }
                }
            }
        }

        // 3. Rolling Bank internal rotation & pressure-dependent lateral squeeze
        // Higher piled volume creates higher hydraulic pressure -> faster outward spreading!
        self.scratch_bank_colors.copy_from_slice(&self.bank_colors);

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

                // Carry color along with the outward volume flow
                if flux > 0.002 && vb < va {
                    let ratio = (flux / (vb + flux).max(1e-4)).clamp(0.0, 0.65);
                    for z in 0..LAYERS {
                        let ia = (u * LAYERS + z) * 4;
                        let ib = ((u + 1) * LAYERS + z) * 4;
                        let ca = [
                            self.bank_colors[ia],
                            self.bank_colors[ia + 1],
                            self.bank_colors[ia + 2],
                            self.bank_colors[ia + 3],
                        ];
                        let cb = [
                            self.bank_colors[ib],
                            self.bank_colors[ib + 1],
                            self.bank_colors[ib + 2],
                            self.bank_colors[ib + 3],
                        ];
                        let m = mix_srgb_u8_km(cb, ca, ratio);
                        self.bank_colors[ib..ib + 4].copy_from_slice(&m);
                    }
                } else if flux < -0.002 && va < vb {
                    let influx = -flux;
                    let ratio = (influx / (va + influx).max(1e-4)).clamp(0.0, 0.65);
                    for z in 0..LAYERS {
                        let ia = (u * LAYERS + z) * 4;
                        let ib = ((u + 1) * LAYERS + z) * 4;
                        let ca = [
                            self.bank_colors[ia],
                            self.bank_colors[ia + 1],
                            self.bank_colors[ia + 2],
                            self.bank_colors[ia + 3],
                        ];
                        let cb = [
                            self.bank_colors[ib],
                            self.bank_colors[ib + 1],
                            self.bank_colors[ib + 2],
                            self.bank_colors[ib + 3],
                        ];
                        let m = mix_srgb_u8_km(ca, cb, ratio);
                        self.bank_colors[ia..ia + 4].copy_from_slice(&m);
                    }
                }
            }
        }
        self.scratch_bank_colors.copy_from_slice(&self.bank_colors);

        for u in 0..GRID_W {
            let u_prev = u.saturating_sub(1);
            let u_next = (u + 1).min(GRID_W - 1);
            let u_l3 = u.saturating_sub(3);
            let u_r3 = (u + 3).min(GRID_W - 1);

            for z in 0..LAYERS {
                let z_next = (z + 1) % LAYERS;
                let bi_cur = (u * LAYERS + z) * 4;
                let bi_rot = (u * LAYERS + z_next) * 4;
                let bi_l = (u_prev * LAYERS + z) * 4;
                let bi_r = (u_next * LAYERS + z) * 4;
                let bi_l3 = (u_l3 * LAYERS + z) * 4;
                let bi_r3 = (u_r3 * LAYERS + z) * 4;

                let c_cur = [
                    self.scratch_bank_colors[bi_cur],
                    self.scratch_bank_colors[bi_cur + 1],
                    self.scratch_bank_colors[bi_cur + 2],
                    self.scratch_bank_colors[bi_cur + 3],
                ];
                let c_rot = [
                    self.scratch_bank_colors[bi_rot],
                    self.scratch_bank_colors[bi_rot + 1],
                    self.scratch_bank_colors[bi_rot + 2],
                    self.scratch_bank_colors[bi_rot + 3],
                ];
                let c_lat = mix_srgb_u8_km(
                    [
                        self.scratch_bank_colors[bi_l],
                        self.scratch_bank_colors[bi_l + 1],
                        self.scratch_bank_colors[bi_l + 2],
                        self.scratch_bank_colors[bi_l + 3],
                    ],
                    [
                        self.scratch_bank_colors[bi_r],
                        self.scratch_bank_colors[bi_r + 1],
                        self.scratch_bank_colors[bi_r + 2],
                        self.scratch_bank_colors[bi_r + 3],
                    ],
                    0.5,
                );
                let c_lat_wide = mix_srgb_u8_km(
                    [
                        self.scratch_bank_colors[bi_l3],
                        self.scratch_bank_colors[bi_l3 + 1],
                        self.scratch_bank_colors[bi_l3 + 2],
                        self.scratch_bank_colors[bi_l3 + 3],
                    ],
                    [
                        self.scratch_bank_colors[bi_r3],
                        self.scratch_bank_colors[bi_r3 + 1],
                        self.scratch_bank_colors[bi_r3 + 2],
                        self.scratch_bank_colors[bi_r3 + 3],
                    ],
                    0.5,
                );
                let c_lat_mix = mix_srgb_u8_km(c_lat, c_lat_wide, 0.35);
                let step1 = mix_srgb_u8_km(c_cur, c_rot, (mix_rate * 0.32).min(0.35));
                let step2 = mix_srgb_u8_km(step1, c_lat_mix, 0.12);
                self.bank_colors[bi_cur..bi_cur + 4].copy_from_slice(&step2);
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
    }

    /// Begin peeling a flap from the left or right roller edge (real-time bare steel exposure).
    pub fn begin_peel_cut(&mut self, from_left: bool, v_start: f32) {
        self.rolled_grid.copy_from_slice(&self.color_grid);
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
                    self.heightfield[ci] = self.heightfield[ci] * (1.0 - frac) + 0.04 * frac;
                }
            }
        }
    }

    /// Finish the peel cut on release: restore saved sheet and execute clean mass-conserving fold-back.
    pub fn finish_fold_cut(&mut self, u_end: f32, v_end: f32) {
        self.color_grid.copy_from_slice(&self.rolled_grid);
        self.heightfield.copy_from_slice(&self.rolled_height);
        let u0 = if self.cut_from_left { 0.0 } else { 1.0 };
        self.slice_and_fold(u0, self.cut_start_v, u_end, v_end);
    }

    /// Cancel an aborted/too-short peel cut and restore the saved sheet mass.
    pub fn cancel_peel_cut(&mut self) {
        self.color_grid.copy_from_slice(&self.rolled_grid);
        self.heightfield.copy_from_slice(&self.rolled_height);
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

        self.scratch_grid.copy_from_slice(&self.color_grid);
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

                let peeled_h = (flap_h * 0.18).min(0.20);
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
                                 color_grid: &mut [u8],
                                 scratch_height: &[f32],
                                 scratch_grid: &[u8]| {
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
                let dst_i = idx_voxel(dst_u, dst_v, z);
                let src_z = if flip_z { LAYERS - 1 - z } else { z };
                let src_i = idx_voxel(su, sv, src_z);
                let dst_px = [
                    color_grid[dst_i],
                    color_grid[dst_i + 1],
                    color_grid[dst_i + 2],
                    color_grid[dst_i + 3],
                ];
                let flap_px = [
                    scratch_grid[src_i],
                    scratch_grid[src_i + 1],
                    scratch_grid[src_i + 2],
                    scratch_grid[src_i + 3],
                ];
                let w = (if z >= 4 { 0.88 } else { 0.25 }) * src_frac;
                let stacked = mix_srgb_u8_km(dst_px, flap_px, w);
                color_grid[dst_i..dst_i + 4].copy_from_slice(&stacked);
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
                    &mut self.color_grid,
                    &self.scratch_height,
                    &self.scratch_grid,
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
                        &mut self.color_grid,
                        &self.scratch_height,
                        &self.scratch_grid,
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
                        &mut self.color_grid,
                        &self.scratch_height,
                        &self.scratch_grid,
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
    }

    /// Begin peeling the sheet into a roll (saves state for feed_roll_90).
    pub fn begin_peel_roll(&mut self) {
        self.rolled_total_mass = self.total_mass();
        self.rolled_grid.copy_from_slice(&self.color_grid);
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
                    let bi = (u * LAYERS + z) * 4;
                    let si = idx_voxel(su, GRID_H / 2, z);
                    self.bank_colors[bi..bi + 4].copy_from_slice(&self.rolled_grid[si..si + 4]);
                }
            }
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

        // Start with bare steel roller everywhere (clear ghost colors on bare steel)
        self.heightfield.fill(0.02);
        self.bank_volume.fill(0.0);
        for px in self.color_grid.chunks_exact_mut(4) {
            px[0] = 200;
            px[1] = 200;
            px[2] = 200;
            px[3] = 0;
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
            let lat_taper = (1.0 - dist_center.powi(3)).clamp(0.15, 1.0);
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
                    rem.clamp(0.15, 1.0)
                } else {
                    1.0
                };

                let v_frac = (v - NIP_START) as f32 / ((tongue_end - NIP_START).max(1) as f32);
                let src_u = (v_frac * (GRID_W as f32 - 1.0)).round() as usize;

                let dst_ci = idx_cell(u, v);
                let src_ci = idx_cell(src_u.min(GRID_W - 1), src_v.min(GRID_H - 1));
                let h = ((self.rolled_height[src_ci] * 1.25).clamp(0.85, 1.8) * edge_taper * lat_taper).max(0.18);
                self.heightfield[dst_ci] = h;
                deposited_sheet_mass += h;

                for z in 0..LAYERS {
                    let dst_i = idx_voxel(u, v, z);
                    let su = src_u.min(GRID_W - 1);
                    let sv = src_v.min(GRID_H - 1);
                    let i_same = idx_voxel(su, sv, z);
                    let i_opp = idx_voxel(su, sv, LAYERS - 1 - z);
                    let p_same = [
                        self.rolled_grid[i_same],
                        self.rolled_grid[i_same + 1],
                        self.rolled_grid[i_same + 2],
                        self.rolled_grid[i_same + 3],
                    ];
                    let p_opp = [
                        self.rolled_grid[i_opp],
                        self.rolled_grid[i_opp + 1],
                        self.rolled_grid[i_opp + 2],
                        self.rolled_grid[i_opp + 3],
                    ];
                    let spiral_w = 0.25 + 0.15 * ((v as f32 / GRID_H as f32) * 12.56).sin().abs();
                    let mixed = mix_srgb_u8_km(p_same, p_opp, spiral_w);
                    self.color_grid[dst_i..dst_i + 4].copy_from_slice(&mixed);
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

            // Sample rotated 90-degree colors from rolled_grid (old v -> new u, old u -> feed axis)
            let src_v = (((i as f32) / (center_span as f32)) * (GRID_H as f32 - 1.0))
                .round() as usize;
            let su_a = (GRID_W / 6).min(GRID_W - 1);
            let su_b = (GRID_W / 2).min(GRID_W - 1);
            for z in 0..LAYERS {
                let bi = (u * LAYERS + z) * 4;
                let ia = idx_voxel(su_a, src_v.min(GRID_H - 1), z);
                let ib = idx_voxel(su_b, src_v.min(GRID_H - 1), LAYERS - 1 - z);
                let pa = [
                    self.rolled_grid[ia],
                    self.rolled_grid[ia + 1],
                    self.rolled_grid[ia + 2],
                    self.rolled_grid[ia + 3],
                ];
                let pb = [
                    self.rolled_grid[ib],
                    self.rolled_grid[ib + 1],
                    self.rolled_grid[ib + 2],
                    self.rolled_grid[ib + 3],
                ];
                let mixed = mix_srgb_u8_km(pa, pb, 0.35);
                self.bank_colors[bi..bi + 4].copy_from_slice(&mixed);
            }
        }

        self.fold_count += 1;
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
                        let bi = (u * LAYERS + z) * 4;
                        let si_a = idx_voxel(su, sv, z);
                        let si_b = idx_voxel(su, sv, LAYERS - 1 - z);
                        let pa = [
                            self.rolled_grid[si_a],
                            self.rolled_grid[si_a + 1],
                            self.rolled_grid[si_a + 2],
                            self.rolled_grid[si_a + 3],
                        ];
                        let pb = [
                            self.rolled_grid[si_b],
                            self.rolled_grid[si_b + 1],
                            self.rolled_grid[si_b + 2],
                            self.rolled_grid[si_b + 3],
                        ];
                        let feed_px = mix_srgb_u8_km(pa, pb, 0.35);
                        let cur_b = [
                            self.bank_colors[bi],
                            self.bank_colors[bi + 1],
                            self.bank_colors[bi + 2],
                            self.bank_colors[bi + 3],
                        ];
                        let mixed = mix_srgb_u8_km(cur_b, feed_px, ratio);
                        self.bank_colors[bi..bi + 4].copy_from_slice(&mixed);
                    }
                }
            }
        }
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
        // Paint bottom layer (z=0) bright red and top layer (z=7) blue on one half
        for v in 0..GRID_H {
            for u in 0..40 {
                let bot = idx_voxel(u, v, 0);
                mill.color_grid[bot..bot + 4].copy_from_slice(&[240, 20, 20, 240]);
                let top = idx_voxel(u, v, 7);
                mill.color_grid[top..top + 4].copy_from_slice(&[20, 40, 240, 240]);
            }
        }
        mill.slice_and_fold(0.32, 0.0, 0.32, 1.0);
        // Check opposite side top layer (z=7) received flipped bottom red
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
        // Paint a narrow stripe along u = 16 (left side) across all v
        for v in 0..GRID_H {
            let i = idx_voxel(16, v, 7);
            mill.color_grid[i..i + 4].copy_from_slice(&[240, 20, 20, 250]);
        }
        mill.roll_and_refeed();
        // After 90-deg rotation, that stripe should now appear across the center u = 64 inside the leading tongue
        let rotated_i = idx_voxel(64, 130, 7);
        assert!(
            mill.color_grid[rotated_i] > 200,
            "Expected rotated stripe across u=64, got {:?}",
            &mill.color_grid[rotated_i..rotated_i + 4]
        );
    }

    #[test]
    fn roll_and_refeed_mixes_left_and_right_colors() {
        let mut mill = MillCore::new(0);
        // Paint left half pure red, right half pure blue
        for v in 0..GRID_H {
            for u in 0..GRID_W {
                let px = if u < GRID_W / 2 {
                    [235, 25, 25, 250]
                } else {
                    [25, 45, 235, 250]
                };
                for z in 0..LAYERS {
                    let i = idx_voxel(u, v, z);
                    mill.color_grid[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        mill.roll_and_refeed();
        for _ in 0..60 {
            mill.step(0.016, 1.0);
        }
        // Both sides of the Rolling Bank should now have both red and blue blended (symmetric, not stuck on one side)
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
}
