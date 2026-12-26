//! For programs in the small Linux of a Mac with Apple's own processor. What runs them there passes over `MAP_32BIT`,
//! with which a program for Intel asks for memory in the lowest 2 GB. Mono, which Unity's games have, puts code there
//! and ends when it's anywhere else. Every program loads this first, and it finds them a place.
#![no_std]

use core::{
    arch::asm,
    ffi::{c_int, c_void},
    panic::PanicInfo,
    sync::atomic::{AtomicUsize, Ordering::Relaxed},
};

const MMAP: isize = 9;
const MUNMAP: isize = 11;
const FIXED: c_int = 0x10;
const LOW: c_int = 0x40;
/// Only there, or not at all when something else is.
const ONLY_THERE: c_int = 0x10_0000;
const NO_MEMORY: isize = -12;
/// A program that isn't placed anywhere in memory is at 4 MB, and its heap comes after it.
const FIRST: usize = 0x1000_0000;
const LAST: usize = 0x7fff_0000;
const STEP: usize = 0x1_0000;
/// How many places are tried.
const TRIES: usize = 4096;

static NEXT: AtomicUsize = AtomicUsize::new(FIRST);

unsafe extern "C" {
    fn __errno_location() -> *mut c_int;
}

#[panic_handler]
fn stop(_: &PanicInfo) -> ! {
    loop {}
}

unsafe fn ask(number: isize, at: usize, length: usize, rest: [isize; 4]) -> isize {
    let answer;
    // SAFETY: the kernel keeps the registers that aren't named here
    unsafe {
        asm!(
            "syscall",
            inlateout("rax") number => answer,
            in("rdi") at,
            in("rsi") length,
            in("rdx") rest[0],
            in("r10") rest[1],
            in("r8") rest[2],
            in("r9") rest[3],
            lateout("rcx") _,
            lateout("r11") _,
        );
    }
    answer
}

fn low(length: usize, prot: c_int, flags: c_int, file: c_int, offset: isize) -> isize {
    let size = length.next_multiple_of(STEP);
    for _ in 0..TRIES {
        let at = NEXT.fetch_add(size, Relaxed);
        if at.saturating_add(size) > LAST {
            break;
        }
        // SAFETY: nothing that's there already is touched
        let answer = unsafe { ask(MMAP, at, length, [prot as isize, (flags & !LOW | ONLY_THERE) as isize, file as isize, offset]) };
        if answer == at as isize {
            return answer;
        }
        if answer > 0 {
            // SAFETY: it's what was given just now, in the wrong place
            unsafe { ask(MUNMAP, answer as usize, length, [0; 4]) };
        }
    }
    NO_MEMORY
}

/// # Safety
/// As the C library's.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mmap(at: *mut c_void, length: usize, prot: c_int, flags: c_int, file: c_int, offset: isize) -> *mut c_void {
    let answer = if flags & LOW != 0 && flags & FIXED == 0 {
        low(length, prot, flags, file, offset)
    } else {
        // SAFETY: whoever asks sees to that
        unsafe { ask(MMAP, at as usize, length, [prot as isize, flags as isize, file as isize, offset]) }
    };
    if (-4095..0).contains(&answer) {
        // SAFETY: the C library is there, or nobody would ask this
        unsafe { *__errno_location() = -answer as c_int };
        return -1_isize as *mut c_void;
    }
    answer as *mut c_void
}

/// # Safety
/// As the C library's.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mmap64(at: *mut c_void, length: usize, prot: c_int, flags: c_int, file: c_int, offset: isize) -> *mut c_void {
    // SAFETY: it's the same
    unsafe { mmap(at, length, prot, flags, file, offset) }
}
