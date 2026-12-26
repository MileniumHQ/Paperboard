//! `libcurl-gnutls.so.4` for the small Linux of a Mac, which hasn't Debian's: that takes 23 more packages. Team Fortress 2
//! doesn't start without it, but all that it does is turn it on and off. A program that wants more of it is told that
//! the function isn't there.
#![no_std]

use core::{
    ffi::{c_int, c_long},
    panic::PanicInfo,
};

#[panic_handler]
fn stop(_: &PanicInfo) -> ! {
    loop {}
}

#[unsafe(no_mangle)]
pub extern "C" fn curl_global_init(_flags: c_long) -> c_int {
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn curl_global_cleanup() {}
