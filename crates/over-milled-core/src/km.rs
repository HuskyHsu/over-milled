//! 6-band spectral Kubelka-Munk subtractive pigment mixing & target generation.
//!
//! Using 6 spectral bands (640nm Red, 590nm Amber, 535nm Green, 490nm Cyan-Green,
//! 450nm Blue, 415nm Violet) avoids the muddy brown/grey artifacts of naive 3-channel
//! RGB Kubelka-Munk when mixing Cyan + Yellow.

pub const BANDS: usize = 6;

/// Spectral absorption (K) and scattering (S) coefficients for a material.
#[derive(Clone, Copy, Debug)]
pub struct KsSpectrum {
    pub k: [f32; BANDS],
    pub s: [f32; BANDS],
}

/// Pigments available in the mill:
/// 0 = Cyan, 1 = Magenta, 2 = Yellow, 3 = Black (Key), 4 = White (TiO2)
pub const PIGMENT_COUNT: usize = 5;

/// Translucent silicone base (low scattering so pigments can achieve rich, vivid saturation).
pub const BASE_SILICONE: KsSpectrum = KsSpectrum {
    k: [0.012, 0.012, 0.013, 0.014, 0.016, 0.020],
    s: [0.12, 0.13, 0.14, 0.15, 0.16, 0.18],
};

/// CMYKW solid pigment masterbatch spectra.
pub const PIGMENTS: [KsSpectrum; PIGMENT_COUNT] = [
    // 0: Cyan (absorbs Red/Amber, scatters/transmits Green/Blue)
    KsSpectrum {
        k: [4.80, 3.20, 0.35, 0.08, 0.06, 0.14],
        s: [0.18, 0.25, 0.65, 0.95, 1.05, 0.80],
    },
    // 1: Magenta (absorbs Green/Cyan-Green, reflects Red/Blue)
    KsSpectrum {
        k: [0.10, 0.65, 4.40, 3.80, 0.28, 0.18],
        s: [0.85, 0.55, 0.15, 0.18, 0.72, 0.85],
    },
    // 2: Yellow (absorbs Blue/Violet, reflects Red/Amber/Green)
    KsSpectrum {
        k: [0.05, 0.06, 0.12, 0.75, 4.60, 5.20],
        s: [1.10, 1.15, 1.05, 0.55, 0.15, 0.12],
    },
    // 3: Black / Carbon (strong broadband absorption)
    KsSpectrum {
        k: [4.20, 4.20, 4.20, 4.20, 4.20, 4.20],
        s: [0.06, 0.06, 0.06, 0.06, 0.06, 0.06],
    },
    // 4: White / TiO2 (strong broadband scattering, near-zero absorption)
    KsSpectrum {
        k: [0.01, 0.01, 0.01, 0.01, 0.01, 0.01],
        s: [3.60, 3.60, 3.65, 3.70, 3.75, 3.60],
    },
];

/// Matrix converting 6 spectral reflectances (R, A, G, CG, B, V) to linear sRGB.
const BAND_TO_LINEAR_RGB: [[f32; BANDS]; 3] = [
    [0.64, 0.36, 0.04, -0.02, -0.02, 0.00], // Linear R
    [-0.02, 0.18, 0.62, 0.24, -0.02, 0.00], // Linear G
    [0.00, -0.02, 0.02, 0.22, 0.56, 0.22], // Linear B
];

#[inline]
pub fn linear_to_srgb(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

#[inline]
pub fn srgb_to_linear(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// Evaluate Kubelka-Munk opaque reflectance R_inf = 1 + (K/S) - sqrt((K/S)^2 + 2*(K/S))
/// from linear pigment concentrations [c0, c1, c2, c3, c4] + base silicone.
pub fn mix_concentrations_to_srgb_u8(conc: &[f32; PIGMENT_COUNT], base_weight: f32) -> [u8; 3] {
    let mut r_bands = [0.0f32; BANDS];
    let w_base = base_weight.max(0.05);

    for b in 0..BANDS {
        let mut k_sum = BASE_SILICONE.k[b] * w_base;
        let mut s_sum = BASE_SILICONE.s[b] * w_base;
        for p in 0..PIGMENT_COUNT {
            let c = conc[p].max(0.0);
            k_sum += PIGMENTS[p].k[b] * c;
            s_sum += PIGMENTS[p].s[b] * c;
        }
        let ratio = k_sum / s_sum.max(1e-4);
        let refl = (1.0 + ratio - (ratio * ratio + 2.0 * ratio).sqrt()).clamp(0.0, 1.0);
        r_bands[b] = refl;
    }

    let mut rgb = [0u8; 3];
    for ch in 0..3 {
        let mut lin = 0.0f32;
        for b in 0..BANDS {
            lin += BAND_TO_LINEAR_RGB[ch][b] * r_bands[b];
        }
        rgb[ch] = (linear_to_srgb(lin) * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    rgb
}

/// Fast LUT-accelerated 6-band Kubelka-Munk evaluation returning `[R, G, B, A]`.
/// Alpha encodes pigment opacity/density (72 = pure translucent silicone base, 255 = opaque).
#[inline]
pub fn mix_concentrations_to_rgba_u8(conc: &[f32; PIGMENT_COUNT], base_weight: f32) -> [u8; 4] {
    let mut r_bands = [0.0f32; BANDS];
    let w_base = base_weight.max(0.05);

    for b in 0..BANDS {
        let mut k_sum = BASE_SILICONE.k[b] * w_base;
        let mut s_sum = BASE_SILICONE.s[b] * w_base;
        for p in 0..PIGMENT_COUNT {
            let c = conc[p].max(0.0);
            k_sum += PIGMENTS[p].k[b] * c;
            s_sum += PIGMENTS[p].s[b] * c;
        }
        let ratio = k_sum / s_sum.max(1e-4);
        r_bands[b] = (1.0 + ratio - (ratio * ratio + 2.0 * ratio).sqrt()).clamp(0.0, 1.0);
    }

    let luts = km_luts();
    let mut rgba = [0u8; 4];
    for ch in 0..3 {
        let mut lin = 0.0f32;
        for b in 0..BANDS {
            lin += BAND_TO_LINEAR_RGB[ch][b] * r_bands[b];
        }
        let idx = (lin.clamp(0.0, 1.0) * 1024.0 + 0.5) as usize;
        rgba[ch] = luts.linear_to_srgb_u8[idx.min(1024)];
    }

    let total_c = conc[0].max(0.0)
        + conc[1].max(0.0)
        + conc[2].max(0.0)
        + conc[3].max(0.0)
        + conc[4].max(0.0);
    rgba[3] = (72.0 + total_c * 320.0).round().clamp(72.0, 255.0) as u8;
    rgba
}

use std::sync::OnceLock;

struct KmLuts {
    #[allow(dead_code)]
    srgb_to_ks: [f32; 256],
    linear_to_srgb_u8: [u8; 1025],
}

fn km_luts() -> &'static KmLuts {
    static LUTS: OnceLock<KmLuts> = OnceLock::new();
    LUTS.get_or_init(|| {
        let mut srgb_to_ks = [0.0f32; 256];
        for (i, slot) in srgb_to_ks.iter_mut().enumerate() {
            let r = srgb_to_linear(i as f32 / 255.0).clamp(0.008, 0.992);
            *slot = (1.0 - r) * (1.0 - r) / (2.0 * r);
        }
        let mut linear_to_srgb_u8 = [0u8; 1025];
        for (i, slot) in linear_to_srgb_u8.iter_mut().enumerate() {
            let lin = i as f32 / 1024.0;
            *slot = (linear_to_srgb(lin) * 255.0).round().clamp(0.0, 255.0) as u8;
        }
        KmLuts {
            srgb_to_ks,
            linear_to_srgb_u8,
        }
    })
}

/// Approximate perceptual mixing of two sRGB colors using Kubelka-Munk K/S space.
/// Uses L1-cached LUTs to avoid ~900k powf() calls/frame on mobile Wasm.
#[inline]
#[allow(dead_code)]
pub fn mix_srgb_u8_km(a: [u8; 4], b: [u8; 4], t: f32) -> [u8; 4] {
    let t = t.clamp(0.0, 1.0);
    if t <= 0.001 {
        return a;
    }
    if t >= 0.999 {
        return b;
    }

    let luts = km_luts();
    let inv_t = 1.0 - t;
    let mut out = [0u8; 4];

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let ks_a = f32x4(
            luts.srgb_to_ks[a[0] as usize],
            luts.srgb_to_ks[a[1] as usize],
            luts.srgb_to_ks[a[2] as usize],
            0.0,
        );
        let ks_b = f32x4(
            luts.srgb_to_ks[b[0] as usize],
            luts.srgb_to_ks[b[1] as usize],
            luts.srgb_to_ks[b[2] as usize],
            0.0,
        );
        let ks_m = f32x4_add(
            f32x4_mul(ks_a, f32x4_splat(inv_t)),
            f32x4_mul(ks_b, f32x4_splat(t)),
        );
        let disc = f32x4_add(
            f32x4_mul(ks_m, ks_m),
            f32x4_mul(ks_m, f32x4_splat(2.0)),
        );
        let rm = f32x4_sub(f32x4_add(f32x4_splat(1.0), ks_m), f32x4_sqrt(disc));
        let rm_clamped = f32x4_min(f32x4_max(rm, f32x4_splat(0.0)), f32x4_splat(1.0));
        let idx_v = i32x4_trunc_sat_f32x4(f32x4_add(
            f32x4_mul(rm_clamped, f32x4_splat(1024.0)),
            f32x4_splat(0.5),
        ));
        let i0 = (i32x4_extract_lane::<0>(idx_v) as usize).min(1024);
        let i1 = (i32x4_extract_lane::<1>(idx_v) as usize).min(1024);
        let i2 = (i32x4_extract_lane::<2>(idx_v) as usize).min(1024);
        out[0] = luts.linear_to_srgb_u8[i0];
        out[1] = luts.linear_to_srgb_u8[i1];
        out[2] = luts.linear_to_srgb_u8[i2];
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    for ch in 0..3 {
        let ks_a = luts.srgb_to_ks[a[ch] as usize];
        let ks_b = luts.srgb_to_ks[b[ch] as usize];
        let ks_m = ks_a * inv_t + ks_b * t;

        let rm = (1.0 + ks_m - (ks_m * ks_m + 2.0 * ks_m).sqrt()).clamp(0.0, 1.0);
        let idx = (rm * 1024.0 + 0.5) as usize;
        out[ch] = luts.linear_to_srgb_u8[idx.min(1024)];
    }

    // Alpha channel stores pigment opacity/density (0 = pure translucent silicone, 255 = opaque)
    out[3] = ((a[3] as f32) * inv_t + (b[3] as f32) * t)
        .round()
        .clamp(0.0, 255.0) as u8;
    out
}

/// Preset solvable target colors generated from valid CMYKW recipes.
pub struct TargetPreset {
    pub name: &'static str,
    pub recipe_grams: [f32; PIGMENT_COUNT],
}

pub const TARGET_PRESETS: &[TargetPreset] = &[
    TargetPreset {
        name: "Mango Sunrise",
        recipe_grams: [0.0, 20.0, 50.0, 0.0, 10.0],
    },
    TargetPreset {
        name: "Matcha Mint",
        recipe_grams: [30.0, 0.0, 40.0, 0.0, 20.0],
    },
    TargetPreset {
        name: "Coral Punch",
        recipe_grams: [0.0, 40.0, 20.0, 0.0, 10.0],
    },
    TargetPreset {
        name: "Lavender Mist",
        recipe_grams: [20.0, 30.0, 0.0, 0.0, 30.0],
    },
    TargetPreset {
        name: "Teal Lagoon",
        recipe_grams: [50.0, 0.0, 20.0, 10.0, 10.0],
    },
];

/// Compute target sRGB from a preset index using the exact same KM solver as the mill.
pub fn target_srgb_for_preset(preset_idx: usize) -> [u8; 3] {
    let preset = &TARGET_PRESETS[preset_idx % TARGET_PRESETS.len()];
    // Total silicone base in the mill is ~200g equivalent
    let mut conc = [0.0f32; PIGMENT_COUNT];
    for i in 0..PIGMENT_COUNT {
        conc[i] = preset.recipe_grams[i] / 200.0;
    }
    mix_concentrations_to_srgb_u8(&conc, 1.0)
}

/// Generate a fresh random solvable target color inside the CMYKW gamut using a
/// two-tier weighted lottery:
/// - Tier 1 (CMY chromatic pigments, high weight): 1-2 primaries ONLY (never 3, avoiding Morandi grey).
/// - Tier 2 (KW black/white modifiers, low weight): sparse doses for occasional tints/shades
///   when `allow_kw` is true.
/// Forward-simulated through the exact same 6-band Kubelka-Munk solver.
pub fn random_solvable_target_with_recipe_for_tier(
    seed: u32,
    allow_kw: bool,
) -> ([u8; 3], [f32; PIGMENT_COUNT]) {
    let mut s = seed ^ 0x9E37_79B9;
    if s == 0 {
        s = 0x1234_5678;
    }
    let mut next_f = || -> f32 {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        (s as f32) / (u32::MAX as f32)
    };

    let mut grams = [0.0f32; PIGMENT_COUNT];

    // Tier 1: Pure 1- or 2-primary chromatic CMY lottery (produces vivid Red, Green, Blue, Orange, etc.)
    let p1 = (next_f() * 3.0) as usize % 3;
    let p2 = (p1 + 1 + ((next_f() * 2.0) as usize % 2)) % 3;
    grams[p1] = (12.0 + next_f() * 36.0).round();
    if next_f() > 0.22 {
        // Asymmetric ratio so we get scarlet, lime, violet, sky, tangerine—not muddy 50/50
        grams[p2] = (5.0 + next_f() * 28.0).round();
    }

    // Tier 2: Achromatic KW modifier lottery (low weight so vivid colors dominate)
    if allow_kw {
        let kw_roll = next_f();
        if kw_roll < 0.20 {
            // Light White tint (20% chance)
            grams[4] = (3.0 + next_f() * 10.0).round();
        } else if kw_roll < 0.28 {
            // Subtle Black shade (8% chance)
            grams[3] = (1.5 + next_f() * 3.5).round();
        }
    }

    let mut conc = [0.0f32; PIGMENT_COUNT];
    for i in 0..PIGMENT_COUNT {
        conc[i] = grams[i] / 85.0;
    }

    (mix_concentrations_to_srgb_u8(&conc, 1.0), grams)
}

#[allow(dead_code)]
pub fn random_solvable_target_with_recipe(seed: u32) -> ([u8; 3], [f32; PIGMENT_COUNT]) {
    random_solvable_target_with_recipe_for_tier(seed, true)
}

#[cfg(test)]
pub fn random_solvable_target_srgb(seed: u32) -> [u8; 3] {
    random_solvable_target_with_recipe(seed).0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cyan_plus_yellow_makes_vibrant_green() {
        let rgb = mix_concentrations_to_srgb_u8(&[0.15, 0.0, 0.20, 0.0, 0.0], 1.0);
        assert!(
            rgb[1] > rgb[0] && rgb[1] > rgb[2],
            "Expected green dominance for Cyan+Yellow, got {:?}",
            rgb
        );
    }

    #[test]
    fn white_increases_brightness() {
        let dark = mix_concentrations_to_srgb_u8(&[0.0, 0.3, 0.0, 0.2, 0.0], 1.0);
        let light = mix_concentrations_to_srgb_u8(&[0.0, 0.3, 0.0, 0.2, 0.5], 1.0);
        assert!(light[0] > dark[0] && light[1] > dark[1]);
    }

    #[test]
    fn random_target_lottery_varies_across_seeds() {
        let c1 = random_solvable_target_srgb(101);
        let c2 = random_solvable_target_srgb(202);
        let c3 = random_solvable_target_srgb(303);
        assert!(c1 != c2 || c2 != c3);
    }

    #[test]
    fn warmup_tier_excludes_kw_modifiers() {
        for seed in 1..100 {
            let (_, grams) = random_solvable_target_with_recipe_for_tier(seed, false);
            assert_eq!(grams[3], 0.0, "Warmup tier should not include Black");
            assert_eq!(grams[4], 0.0, "Warmup tier should not include White");
            assert!(grams[0] > 0.0 || grams[1] > 0.0 || grams[2] > 0.0);
        }
    }
}
