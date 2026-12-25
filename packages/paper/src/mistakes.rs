//! What a program does when there's a mistake in it.
use std::{panic, process, thread};

/// What threads are called that read files which may be anything. There, stumbling is only an error.
pub const CAREFUL: &str = "careful";

/// Ends the program at a mistake, wherever in it that happens, so that it begins anew: without this,
/// it would go on without the part that made it.
pub fn end_on_mistakes() {
    let says = panic::take_hook();
    panic::set_hook(Box::new(move |mistake| {
        says(mistake);
        if thread::current().name() != Some(CAREFUL) {
            process::abort();
        }
    }));
}
