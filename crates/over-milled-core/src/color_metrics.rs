//! CIELAB conversion, CIEDE2000 (ΔE00) color difference, and strided homogeneity metrics.

use crate::km::srgb_to_linear;

#[derive(Clone, Copy, Debug)]
pub struct Lab {
    pub l: f32,
    pub a: f32,
    pub b: f32,
}

/// Convert sRGB (0..255) to CIELAB (D65 illuminant).
pub fn srgb_u8_to_lab(rgb: [u8; 3]) -> Lab {
    let r = srgb_to_linear(rgb[0] as f32 / 255.0);
    let g = srgb_to_linear(rgb[1] as f32 / 255.0);
    let b = srgb_to_linear(rgb[2] as f32 / 255.0);

    // sRGB -> XYZ (D65)
    let x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
    let y = (0.2126729 * r + 0.7151522 * g + 0.0721750 * b) / 1.00000;
    let z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;

    let f = |t: f32| -> f32 {
        if t > 0.008856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };

    let fx = f(x);
    let fy = f(y);
    let fz = f(z);

    Lab {
        l: 116.0 * fy - 16.0,
        a: 500.0 * (fx - fy),
        b: 200.0 * (fy - fz),
    }
}

/// Standard CIEDE2000 (ΔE00) perceptual color difference.
pub fn delta_e_2000(lab1: Lab, lab2: Lab) -> f32 {
    let l1 = lab1.l as f64;
    let a1 = lab1.a as f64;
    let b1 = lab1.b as f64;
    let l2 = lab2.l as f64;
    let a2 = lab2.a as f64;
    let b2 = lab2.b as f64;

    let c1 = (a1 * a1 + b1 * b1).sqrt();
    let c2 = (a2 * a2 + b2 * b2).sqrt();
    let c_bar = 0.5 * (c1 + c2);
    let c_bar7 = c_bar.powi(7);
    let pow25_7 = 25.0f64.powi(7);
    let g = 0.5 * (1.0 - (c_bar7 / (c_bar7 + pow25_7)).sqrt());

    let a1_p = (1.0 + g) * a1;
    let a2_p = (1.0 + g) * a2;
    let c1_p = (a1_p * a1_p + b1 * b1).sqrt();
    let c2_p = (a2_p * a2_p + b2 * b2).sqrt();

    let h_prime = |b: f64, a_p: f64| -> f64 {
        if b == 0.0 && a_p == 0.0 {
            0.0
        } else {
            let mut deg = b.atan2(a_p).to_degrees();
            if deg < 0.0 {
                deg += 360.0;
            }
            deg
        }
    };

    let h1_p = h_prime(b1, a1_p);
    let h2_p = h_prime(b2, a2_p);

    let dl_p = l2 - l1;
    let dc_p = c2_p - c1_p;

    let dh_p = if c1_p * c2_p == 0.0 {
        0.0
    } else {
        let diff = h2_p - h1_p;
        if diff.abs() <= 180.0 {
            diff
        } else if diff > 180.0 {
            diff - 360.0
        } else {
            diff + 360.0
        }
    };

    let d_big_h_p = 2.0 * (c1_p * c2_p).sqrt() * (dh_p.to_radians() / 2.0).sin();

    let l_bar_p = 0.5 * (l1 + l2);
    let c_bar_p = 0.5 * (c1_p + c2_p);

    let h_bar_p = if c1_p * c2_p == 0.0 {
        h1_p + h2_p
    } else if (h1_p - h2_p).abs() <= 180.0 {
        0.5 * (h1_p + h2_p)
    } else if h1_p + h2_p < 360.0 {
        0.5 * (h1_p + h2_p + 360.0)
    } else {
        0.5 * (h1_p + h2_p - 360.0)
    };

    let t = 1.0
        - 0.17 * (h_bar_p - 30.0).to_radians().cos()
        + 0.24 * (2.0 * h_bar_p).to_radians().cos()
        + 0.32 * (3.0 * h_bar_p + 6.0).to_radians().cos()
        - 0.20 * (4.0 * h_bar_p - 63.0).to_radians().cos();

    let d_theta = 30.0 * (-((h_bar_p - 275.0) / 25.0).powi(2)).exp();
    let c_bar_p7 = c_bar_p.powi(7);
    let r_c = 2.0 * (c_bar_p7 / (c_bar_p7 + pow25_7)).sqrt();

    let l_term = (l_bar_p - 50.0).powi(2);
    let s_l = 1.0 + (0.015 * l_term) / (20.0 + l_term).sqrt();
    let s_c = 1.0 + 0.045 * c_bar_p;
    let s_h = 1.0 + 0.015 * c_bar_p * t;
    let r_t = -(2.0 * d_theta).to_radians().sin() * r_c;

    let de = ((dl_p / s_l).powi(2)
        + (dc_p / s_c).powi(2)
        + (d_big_h_p / s_h).powi(2)
        + r_t * (dc_p / s_c) * (d_big_h_p / s_h))
        .sqrt();

    de as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_colors_have_zero_delta_e() {
        let a = srgb_u8_to_lab([255, 159, 28]);
        assert!(delta_e_2000(a, a) < 1e-4);
    }

    #[test]
    fn distinct_colors_have_large_delta_e() {
        let red = srgb_u8_to_lab([240, 40, 40]);
        let cyan = srgb_u8_to_lab([20, 200, 220]);
        assert!(delta_e_2000(red, cyan) > 40.0);
    }
}
