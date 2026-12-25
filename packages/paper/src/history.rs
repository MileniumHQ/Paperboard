//! What a shell has printed, kept so that a window can show it later.

/// How much is kept, in bytes.
const KEPT: usize = 200_000;
/// How far past that it may grow, so that trimming is rare.
const SLACK: usize = 64 * 1024;

/// What was printed while the screen was one size. A program prints for the size its screen is, so
/// it's shown again at the same one.
pub struct Run {
    pub cols: u16,
    pub rows: u16,
    pub bytes: Vec<u8>,
}

/// Oldest first. The last run is the size the screen has now.
pub struct History(Vec<Run>);

impl History {
    pub fn new(cols: u16, rows: u16) -> Self {
        Self(vec![Run { cols, rows, bytes: Vec::new() }])
    }

    pub fn runs(&self) -> &[Run] {
        &self.0
    }

    pub fn size(&self) -> (u16, u16) {
        let now = &self.0[self.0.len() - 1];
        (now.cols, now.rows)
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.0.retain(|run| !run.bytes.is_empty());
        match self.0.last() {
            Some(last) if (last.cols, last.rows) == (cols, rows) => {}
            _ => self.0.push(Run { cols, rows, bytes: Vec::new() }),
        }
    }

    pub fn add(&mut self, bytes: &[u8]) {
        let last = self.0.len() - 1;
        self.0[last].bytes.extend(bytes);
        let held: usize = self.0.iter().map(|run| run.bytes.len()).sum();
        if held <= KEPT + SLACK {
            return;
        }
        let mut over = held - KEPT;
        while self.0.len() > 1 && self.0[0].bytes.len() <= over {
            over -= self.0.remove(0).bytes.len();
        }
        // At the end of a line, so that no character or escape sequence is cut in two
        let first = &mut self.0[0].bytes;
        let cut = first[over..].iter().position(|byte| *byte == b'\n').map_or(over, |end| over + end + 1);
        first.drain(..cut);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_oldest_lines_go_first_and_whole() {
        let mut history = History::new(80, 24);
        history.add(b"old\n");
        history.resize(80, 24);
        history.resize(100, 24);
        (0..60_000).for_each(|n| history.add(format!("line {n}\n").as_bytes()));
        assert_eq!(history.runs().len(), 1);
        let bytes = &history.runs()[0].bytes;
        assert!((KEPT - 100..=KEPT + SLACK).contains(&bytes.len()));
        assert!(bytes.starts_with(b"line ") && bytes.ends_with(b"line 59999\n"));
        assert_eq!(history.size(), (100, 24));
    }

    #[test]
    fn a_size_nothing_was_printed_at_is_forgotten() {
        let mut history = History::new(80, 24);
        history.resize(90, 24);
        history.add(b"$ ");
        history.resize(100, 24);
        history.resize(90, 24);
        assert_eq!(history.runs().len(), 1);
        assert_eq!(history.size(), (90, 24));
    }
}
