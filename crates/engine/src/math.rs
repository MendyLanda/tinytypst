//! Correctly rounded trigonometry.
//!
//! On WebAssembly, the standard library uses a port of musl's math functions,
//! whose last digit sometimes differs from that of other platforms. These
//! definitions take precedence over the ones that come with the compiler.

#[unsafe(no_mangle)]
extern "C" fn sin(x: f64) -> f64 {
    pxfm::f_sin(x)
}

#[unsafe(no_mangle)]
extern "C" fn cos(x: f64) -> f64 {
    pxfm::f_cos(x)
}

#[unsafe(no_mangle)]
extern "C" fn tan(x: f64) -> f64 {
    pxfm::f_tan(x)
}

#[unsafe(no_mangle)]
extern "C" fn atan2(y: f64, x: f64) -> f64 {
    pxfm::f_atan2(y, x)
}
