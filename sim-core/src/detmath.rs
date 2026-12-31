//! Platform-independent math for simulation state.
//!
//! `f64::ln`, `powf` and friends call the platform's libm, whose last-bit results may differ
//! between native targets and WebAssembly. Everything that feeds simulation *state* uses only
//! IEEE-754 basic operations (+, −, ×, ÷, √), which are exactly rounded everywhere.

const LN_2: f64 = std::f64::consts::LN_2;

/// Natural logarithm from basic operations only (error below 1e-15 relative).
/// Returns `-inf` for 0 and NaN for negative or NaN input.
pub fn ln(x: f64) -> f64 {
    if x.is_nan() || x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if x.is_infinite() {
        return f64::INFINITY;
    }
    let (mut x, mut exponent) = (x, 0i64);
    if x < f64::MIN_POSITIVE {
        x *= (1u64 << 54) as f64;
        exponent -= 54;
    }
    let bits = x.to_bits();
    exponent += ((bits >> 52) & 0x7ff) as i64 - 1023;
    // Mantissa in [1, 2), then shifted into [sqrt(1/2), sqrt(2)).
    let mut m = f64::from_bits((bits & 0x000f_ffff_ffff_ffff) | 0x3ff0_0000_0000_0000);
    if m > std::f64::consts::SQRT_2 {
        m *= 0.5;
        exponent += 1;
    }
    // ln(m) = 2 atanh(z), z = (m - 1) / (m + 1), |z| <= 0.172.
    let z = (m - 1.0) / (m + 1.0);
    let z2 = z * z;
    let mut term = z;
    let mut sum = 0.0;
    let mut k = 1.0;
    for _ in 0..14 {
        sum += term / k;
        term *= z2;
        k += 2.0;
    }
    2.0 * sum + exponent as f64 * LN_2
}

/// `2^y` from basic operations only (relative error about 1e-15), used by [`pow_delta`].
/// Bit-identical on native and WebAssembly (no libm). Returns 0 below `-1075` and infinity from
/// `1024`.
pub fn exp2(y: f64) -> f64 {
    if y.is_nan() {
        return f64::NAN;
    }
    if y >= 1024.0 {
        return f64::INFINITY;
    }
    if y <= -1075.0 {
        return 0.0;
    }
    // y = n + f with f in [-0.5, 0.5]; 2^f = exp(f ln 2), Taylor series with |x| <= 0.3466.
    let n = y.round() as i64;
    let x = (y - n as f64) * LN_2;
    let (mut term, mut sum) = (1.0, 1.0);
    for k in 1..=20 {
        term *= x / f64::from(k);
        sum += term;
    }
    // 2^n in two exact halves, so neither factor over- or underflows on its own.
    let (n1, n2) = (n / 2, n - n / 2);
    let pow2 = |e: i64| f64::from_bits(((e + 1023) as u64) << 52);
    sum * pow2(n1) * pow2(n2)
}

/// `x^delta` using repeated multiplication for small integer exponents (the IDM default δ = 4)
/// and `exp2(delta · log2(x))` from [`ln`] and [`exp2`] otherwise: `f64::powf` calls the platform's
/// libm, whose last bits differ between native and WebAssembly.
pub fn pow_delta(x: f64, delta: f64) -> f64 {
    if delta == 4.0 {
        let x2 = x * x;
        return x2 * x2;
    }
    if delta.fract() == 0.0 && (1.0..=8.0).contains(&delta) {
        let mut r = x;
        for _ in 1..delta as u32 {
            r *= x;
        }
        return r;
    }
    if x <= 0.0 {
        return if x == 0.0 { 0.0 } else { f64::NAN };
    }
    exp2(delta * ln(x) / LN_2)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ln_matches_std_closely() {
        let mut x = 1e-300;
        while x < 1e300 {
            for f in [1.0, 1.3, 1.5, 1.9, 2.7] {
                let v = x * f;
                let rel = (ln(v) - v.ln()).abs() / v.ln().abs().max(1.0);
                assert!(rel < 1e-14, "ln({v}) = {} vs {}", ln(v), v.ln());
            }
            x *= 1e7;
        }
        assert_eq!(ln(1.0), 0.0);
        assert!((ln(std::f64::consts::E) - 1.0).abs() < 1e-15);
    }

    #[test]
    fn ln_special_values() {
        assert!(ln(-1.0).is_nan());
        assert!(ln(f64::NAN).is_nan());
        assert_eq!(ln(0.0), f64::NEG_INFINITY);
        assert_eq!(ln(f64::INFINITY), f64::INFINITY);
        let tiny = f64::MIN_POSITIVE / 1024.0;
        assert!((ln(tiny) - tiny.ln()).abs() < 1e-12);
    }

    #[test]
    fn exp2_is_accurate() {
        for y in [-1074.0, -100.0, -1.5, -0.5, 0.0, 0.5, 1.0, 10.0, 100.0, 1022.5] {
            let got = exp2(y);
            let want = (2.0_f64).powf(y);
            let rel = (got - want).abs() / want.max(f64::MIN_POSITIVE);
            assert!(rel < 1e-12, "exp2({y}) = {got} vs {want}");
        }
        assert_eq!(exp2(1023.0), 2.0_f64.powi(1023));
        assert_eq!(exp2(1024.0), f64::INFINITY);
        assert_eq!(exp2(-1075.0), 0.0);
        assert!(exp2(f64::NAN).is_nan());
    }

    #[test]
    fn pow_delta_integer_and_non_integer() {
        // Integer exponents: exact (repeated multiplication).
        for x in [0.3_f64, 0.9, 1.0, 1.4] {
            for d in [1.0_f64, 2.0, 3.0, 4.0, 5.0] {
                let got = pow_delta(x, d);
                let want = x.powf(d);
                assert!((got - want).abs() < 1e-12, "{x}^{d}: got={got} want={want}");
            }
        }
        // Non-integer: deterministic exp2/ln path; tolerance matches that path's accuracy.
        for x in [0.3_f64, 0.5, 0.9, 1.4] {
            for d in [2.5_f64, 3.7] {
                let got = pow_delta(x, d);
                let want = x.powf(d);
                let rel = (got - want).abs() / want;
                assert!(rel < 2e-12, "{x}^{d}: got={got} want={want} rel={rel}");
            }
        }
        assert_eq!(pow_delta(0.0, 4.0), 0.0);
    }
}
