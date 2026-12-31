//! What a computer's processor or memory is used for: each panel, Paperboard, everything else, and what's free.
use paper::{PaperColor, WidgetPart, lang};

use crate::{
    WORDS,
    sources::{PanelUsage, Usage},
};

/// Any more panels than this are one part.
const MOST_PANELS: usize = 5;
/// The most rows that a widget has for names.
const MOST_ROWS: usize = 3;
/// By the order of the panels' IDs, so that one keeps its color when it uses more or less than another.
const COLORS: [PaperColor; 5] = [PaperColor::Extra1, PaperColor::Extra2, PaperColor::Attention, PaperColor::Extra3, PaperColor::Warning];
const OTHERS: PaperColor = PaperColor::BorderEmphasis;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Of {
    Cpu,
    Memory,
}

impl Of {
    /// How much of it is in use, from 0 to 1, when the computer says.
    pub fn used(self, usage: &Usage) -> Option<f64> {
        let share = if self == Self::Cpu { usage.cpu? / 100. } else { usage.memory_used as f64 / usage.memory_total.max(1) as f64 };
        Some(share.clamp(0., 1.))
    }

    fn say(self, lang: &str, share: f64, usage: &Usage) -> String {
        if self == Self::Cpu { lang::percent(lang, share) } else { lang::size(lang, (share * usage.memory_total as f64) as u64) }
    }
}

#[derive(Clone)]
struct Part {
    label: String,
    /// Of the processor, and of the memory. They're of the whole.
    shares: [f64; 2],
    color: PaperColor,
    /// What's no panel's and not Paperboard's.
    is_rest: bool,
}

/// Everything that's in use.
fn parts(lang: &str, usage: &Usage, panels: &[PanelUsage], of: Of, name: impl Fn(&str) -> String) -> Vec<Part> {
    // Where the processor isn't said, only the memory's ring is drawn, which names by both
    let shares = |own: &PanelUsage| [own.cpu.unwrap_or_default() / 100., own.memory as f64 / usage.memory_total.max(1) as f64];
    let say = |key: &str| WORDS.get(lang, &format!("widgets.usage.{key}"), &[]);
    let (own, mut others): (Vec<_>, Vec<_>) = panels.iter().partition(|panel| panel.panel.is_empty());
    others.sort_by(|a, b| a.panel.cmp(&b.panel));
    let mut parts: Vec<_> = others
        .iter()
        .zip(COLORS.iter().cycle())
        .map(|(panel, color)| Part { label: name(&panel.panel), shares: shares(panel), color: *color, is_rest: false })
        .collect();
    parts.sort_by(|a, b| b.shares[of as usize].total_cmp(&a.shares[of as usize]));
    let more = parts.split_off(parts.len().min(MOST_PANELS));
    if !more.is_empty() {
        parts.push(sum(say("otherPanels"), &more, PaperColor::Success));
    }
    parts.extend(own.iter().map(|own| Part { label: "Paperboard".into(), shares: shares(own), color: PaperColor::Primary, is_rest: false }));
    let known = sum(String::new(), &parts, OTHERS).shares;
    let rest = [Of::Cpu, Of::Memory].map(|of| (of.used(usage).unwrap_or_default() - known[of as usize]).max(0.));
    parts.push(Part { label: say("otherApps"), shares: rest, color: OTHERS, is_rest: true });
    parts
}

fn sum(label: String, parts: &[Part], color: PaperColor) -> Part {
    let share = |of: usize| parts.iter().map(|part| part.shares[of]).sum();
    Part { label, shares: [share(0), share(1)], color, is_rest: false }
}

/// A `PaperWidgetRing`'s, for each number of rows. The rings of the processor and of the memory name the same parts, those
/// that use the most of both together. `used` is how much of it is in use.
pub fn fits(lang: &str, usage: &Usage, panels: &[PanelUsage], of: Of, used: f64, name: impl Fn(&str) -> String) -> Vec<Vec<WidgetPart>> {
    let of_it = |part: &Part| part.shares[of as usize];
    let mut parts = parts(lang, usage, panels, of, name);
    parts.retain(|part| of_it(part) > 0.);
    parts.sort_by(|a, b| b.shares.iter().sum::<f64>().total_cmp(&a.shares.iter().sum()));
    // Programs share some of their memory, which each of them counts
    let all: f64 = parts.iter().map(of_it).sum();
    let scale = if all > used { used / all } else { 1. };
    let say = |key: &str| WORDS.get(lang, &format!("widgets.usage.{key}"), &[]);
    let free = WidgetPart { label: say("free"), share: (1. - used) as f32, detail: of.say(lang, 1. - used, usage), color: None };
    let mut fits = vec![];
    for rows in 1..=MOST_ROWS {
        let mut shown = parts.clone();
        if parts.len() >= rows {
            shown.retain(|part| !part.is_rest);
            shown.truncate(rows.saturating_sub(2));
            let named: f64 = shown.iter().map(|part| part.shares[of as usize]).sum();
            shown.push(Part { label: say("others"), shares: [all - named; 2], color: OTHERS, is_rest: true });
        }
        shown.sort_by(|a, b| of_it(b).total_cmp(&of_it(a)));
        let part =
            |own: Part| WidgetPart { share: (of_it(&own) * scale) as f32, detail: of.say(lang, of_it(&own), usage), color: Some(own.color), label: own.label };
        fits.push(shown.into_iter().map(part).chain([free.clone()]).collect());
    }
    fits
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage() -> Usage {
        Usage { cpu: Some(50.), memory_used: 6 << 30, memory_total: 10 << 30, ..Default::default() }
    }

    fn of(panel: &str, cpu: f64, gigabytes: u64) -> PanelUsage {
        PanelUsage { panel: panel.into(), cpu: Some(cpu), memory: gigabytes << 30 }
    }

    fn named(parts: &[WidgetPart]) -> Vec<(&str, i32, &str)> {
        parts.iter().map(|part| (&*part.label, (part.share * 100.).round() as i32, &*part.detail)).collect()
    }

    #[test]
    fn as_many_are_named_as_there_is_room_for() {
        let panels = [of("", 5., 1), of("drive", 10., 1), of("gameserver", 1., 3)];
        let fits = |of: Of| fits("en", &usage(), &panels, of, of.used(&usage()).unwrap(), str::to_uppercase);
        let memory = fits(Of::Memory);
        assert_eq!(named(&memory[0]), [("Others", 60, "6 GB"), ("Free", 40, "4 GB")]);
        assert_eq!(named(&memory[1]), [("Others", 60, "6 GB"), ("Free", 40, "4 GB")]);
        assert_eq!(named(&memory[2]), [("GAMESERVER", 30, "3 GB"), ("Others", 30, "3 GB"), ("Free", 40, "4 GB")]);
        // The same one is named, though another uses more of the processor
        assert_eq!(named(&fits(Of::Cpu)[2]), [("Others", 49, "49%"), ("GAMESERVER", 1, "1%"), ("Free", 50, "50%")]);
    }

    #[test]
    fn what_programs_count_twice_still_fits_the_ring() {
        let panels = [of("", 0., 1), of("drive", 0., 9)];
        let memory = fits("en", &usage(), &panels, Of::Memory, 0.6, str::to_uppercase);
        assert_eq!(named(&memory[2]), [("DRIVE", 54, "9 GB"), ("Paperboard", 6, "1 GB"), ("Free", 40, "4 GB")]);
    }
}
