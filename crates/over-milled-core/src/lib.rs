mod color_metrics;
mod km;
mod physics;

use km::TARGET_PRESETS;
use physics::{MillCore, GRID_H, GRID_W, LAYERS};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct MillEngine {
    core: MillCore,
    last_avg_rgb: [u8; 3],
    last_delta_e: f32,
    last_homogeneity: f32,
    last_contrast: f32,
}

#[wasm_bindgen]
impl MillEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(preset_idx: usize) -> Self {
        let core = MillCore::new(preset_idx);
        let m = core.compute_metrics().expect("initial mill has silicone");
        Self {
            core,
            last_avg_rgb: m.avg_rgb,
            last_delta_e: m.delta_e,
            last_homogeneity: m.homogeneity,
            last_contrast: m.surface_contrast,
        }
    }

    pub fn grid_w(&self) -> usize {
        GRID_W
    }

    pub fn grid_h(&self) -> usize {
        GRID_H
    }

    pub fn layers(&self) -> usize {
        LAYERS
    }

    pub fn preset_count(&self) -> usize {
        TARGET_PRESETS.len()
    }

    pub fn preset_name(&self, idx: usize) -> String {
        TARGET_PRESETS[idx % TARGET_PRESETS.len()].name.to_string()
    }

    pub fn reset(&mut self, preset_idx: usize) {
        self.core.reset(preset_idx);
        self.refresh_metrics();
    }

    pub fn randomize_target(&mut self, seed: u32) {
        self.core.randomize_target(seed);
        self.refresh_metrics();
    }

    pub fn randomize_target_for_stage(&mut self, seed: u32, stage: u32) {
        self.core.randomize_target_with_kw(seed, stage > 2);
        self.refresh_metrics();
    }

    /// Pointer to RGBA8 3D voxel buffer (GRID_W * GRID_H * LAYERS * 4 bytes).
    pub fn color_ptr(&self) -> *const u8 {
        self.core.color_grid.as_ptr()
    }

    pub fn color_len(&self) -> usize {
        self.core.color_grid.len()
    }

    /// Pointer to f32 2.5D heightfield buffer (GRID_W * GRID_H floats).
    pub fn height_ptr(&self) -> *const f32 {
        self.core.heightfield.as_ptr()
    }

    pub fn height_len(&self) -> usize {
        self.core.heightfield.len()
    }

    /// Pointer to f32 Rolling Bank volume buffer (GRID_W floats).
    pub fn bank_ptr(&self) -> *const f32 {
        self.core.bank_volume.as_ptr()
    }

    pub fn bank_len(&self) -> usize {
        self.core.bank_volume.len()
    }

    /// Pointer to RGBA8 Rolling Bank color buffer (GRID_W * LAYERS * 4 bytes).
    pub fn bank_colors_ptr(&self) -> *const u8 {
        self.core.bank_colors.as_ptr()
    }

    pub fn bank_colors_len(&self) -> usize {
        self.core.bank_colors.len()
    }

    pub fn step(&mut self, dt: f32, slow_factor: f32) {
        self.core.step(dt, slow_factor);
        self.core.sync_colors();
    }

    pub fn cut_and_drop_pigment(&mut self, pigment_id: usize, grams: f32) -> f32 {
        self.core.cut_and_drop_pigment(pigment_id, grams)
    }

    pub fn smear_pigment(&mut self, pigment_id: usize, u_norm: f32, v_norm: f32, amount: f32) -> bool {
        self.core.smear_pigment(pigment_id, u_norm, v_norm, amount)
    }

    pub fn slice_and_fold(&mut self, u0: f32, v0: f32, u1: f32, v1: f32) {
        self.core.slice_and_fold(u0, v0, u1, v1);
        self.core.sync_colors();
    }

    pub fn begin_peel_cut(&mut self, from_left: bool, v_start: f32) {
        self.core.begin_peel_cut(from_left, v_start);
    }

    pub fn update_peel_cut(&mut self, u_curr: f32, v_curr: f32) {
        self.core.update_peel_cut(u_curr, v_curr);
    }

    pub fn finish_fold_cut(&mut self, u_end: f32, v_end: f32) {
        self.core.finish_fold_cut(u_end, v_end);
        self.core.sync_colors();
    }

    pub fn cancel_peel_cut(&mut self) {
        self.core.cancel_peel_cut();
    }

    pub fn total_v_advected(&self) -> f32 {
        self.core.total_v_advected
    }

    pub fn begin_peel_roll(&mut self) {
        self.core.begin_peel_roll();
    }

    pub fn set_peel_progress(&mut self, frac: f32) {
        self.core.set_peel_progress(frac);
    }

    pub fn peel_into_roll(&mut self) {
        self.core.peel_into_roll();
    }

    pub fn feed_roll_90(&mut self) {
        self.core.feed_roll_90();
        self.core.sync_colors();
    }

    pub fn feed_roll_increment(&mut self, frac_delta: f32) {
        self.core.feed_roll_increment(frac_delta);
        self.core.sync_colors();
    }

    pub fn roll_and_refeed(&mut self) {
        self.core.roll_and_refeed();
        self.core.sync_colors();
    }

    pub fn refresh_metrics(&mut self) {
        if let Some(m) = self.core.compute_metrics() {
            self.last_avg_rgb = m.avg_rgb;
            self.last_delta_e = m.delta_e;
            self.last_homogeneity = m.homogeneity;
            self.last_contrast = m.surface_contrast;
        }
    }

    pub fn target_r(&self) -> u8 {
        self.core.target_rgb[0]
    }
    pub fn target_g(&self) -> u8 {
        self.core.target_rgb[1]
    }
    pub fn target_b(&self) -> u8 {
        self.core.target_rgb[2]
    }

    pub fn target_recipe_gram(&self, pid: usize) -> f32 {
        self.core.target_recipe_grams.get(pid).copied().unwrap_or(0.0)
    }

    pub fn avg_r(&self) -> u8 {
        self.last_avg_rgb[0]
    }
    pub fn avg_g(&self) -> u8 {
        self.last_avg_rgb[1]
    }
    pub fn avg_b(&self) -> u8 {
        self.last_avg_rgb[2]
    }

    pub fn delta_e(&self) -> f32 {
        self.last_delta_e
    }

    pub fn homogeneity(&self) -> f32 {
        self.last_homogeneity
    }

    pub fn surface_contrast(&self) -> f32 {
        self.last_contrast
    }

    pub fn roller_angle(&self) -> f32 {
        self.core.roller_angle
    }

    pub fn fold_count(&self) -> u32 {
        self.core.fold_count
    }

    pub fn bank_avg(&self) -> f32 {
        self.core.bank_avg()
    }

    pub fn compute_roll_profile(&mut self) -> u32 {
        let (min_u, max_u) = self.core.compute_roll_profile();
        ((min_u as u32) << 16) | (max_u as u32 & 0xffff)
    }

    pub fn roll_col_thick_ptr(&self) -> *const f32 {
        self.core.roll_col_thick.as_ptr()
    }

    pub fn roll_col_thick_len(&self) -> usize {
        self.core.roll_col_thick.len()
    }
}
