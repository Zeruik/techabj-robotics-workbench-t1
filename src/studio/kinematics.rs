//! Small dependency-free numerical kernel shared by design and replay.
//! No platform imports, OS handles, hardware I/O, or hidden state.
#![no_std]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { core::arch::wasm32::unreachable() }

#[no_mangle]
pub extern "C" fn complementary(previous_deg:f64, rate_rad:f64, dt:f64, inclination_deg:f64, trust:f64) -> f64 {
    let predicted=previous_deg+rate_rad*dt*57.29577951308232;
    let mut delta=inclination_deg-predicted;
    if delta>180.0 {delta-=360.0;}
    if delta< -180.0 {delta+=360.0;}
    let corrected=predicted+trust*dt/(0.35+dt)*delta;
    if corrected>180.0 {corrected-360.0} else if corrected< -180.0 {corrected+360.0} else {corrected}
}

#[no_mangle]
pub extern "C" fn gravity_moment(mass_kg:f64, lever_m:f64, support:f64) -> f64 {
    mass_kg*9.80665*lever_m*support
}

#[no_mangle]
pub extern "C" fn energy_wh(v0:f64, i0:f64, v1:f64, i1:f64, dt_ms:f64) -> f64 {
    (v0*i0+v1*i1)*dt_ms/7200000.0
}
