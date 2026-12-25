//! Which photos are of a topic, such as receipts, by the numbers they're described by. A topic has a few phrases,
//! and there are others for ordinary photos. A photo is in one when it's nearer to its phrases than to any ordinary
//! one, by a lead. The numbers of the phrases were made ahead of time, by v0.5's `scripts/update-topics.ts`.
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use super::{
    DESCRIBED,
    numbers::{dot, unit_of},
};

/// How many phrases each topic has, in their order, then how many are ordinary, then the numbers of each.
static PHRASES: &[u8] = include_bytes!("../../data/topics.bin");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Topic {
    Receipts,
    Documents,
    Handwriting,
    Illustrations,
    QrCodes,
    Maps,
}

pub const TOPICS: [Topic; 6] = [Topic::Receipts, Topic::Documents, Topic::Handwriting, Topic::Illustrations, Topic::QrCodes, Topic::Maps];

impl Topic {
    pub const fn bit(self) -> u8 {
        1 << self as u8
    }

    /// How much nearer it has to be than the ordinary phrases and than its rivals, which are the topics it's easily
    /// taken for. It was measured on two thousand photos, and would rather miss one than take an ordinary one.
    fn rule(self) -> (f32, &'static [Self]) {
        match self {
            Self::Receipts => (0.035, &[Self::Documents, Self::Handwriting, Self::QrCodes]),
            Self::Documents => (0.0075, &[]),
            Self::Handwriting => (0.0075, &[Self::Documents, Self::Receipts]),
            Self::Illustrations => (0.005, &[Self::Handwriting]),
            Self::QrCodes => (0.015, &[Self::Receipts]),
            Self::Maps => (0.01, &[]),
        }
    }
}

/// Of each topic, and the ordinary ones last.
fn phrases() -> &'static [Vec<Vec<f32>>] {
    static ALL: LazyLock<Vec<Vec<Vec<f32>>>> = LazyLock::new(|| {
        let (counts, numbers) = PHRASES.split_at(TOPICS.len() + 1);
        let mut each = numbers.as_chunks::<DESCRIBED>().0.iter().map(|own| unit_of(own));
        counts.iter().map(|count| each.by_ref().take((*count).into()).collect()).collect()
    });
    &ALL
}

/// The bits of the topics that a photo is in. One that holds no picture has only zeros, and is in none.
pub fn topics_of(described: &[u8]) -> u8 {
    if described.iter().all(|own| *own == 0) {
        return 0;
    }
    let photo = unit_of(described);
    let near: Vec<_> = phrases().iter().map(|some| some.iter().map(|own| dot(&photo, own)).fold(-1., f32::max)).collect();
    let is_in = |topic: &Topic| {
        let (lead, rivals) = topic.rule();
        let most = near[*topic as usize] - lead;
        near[TOPICS.len()] <= most && rivals.iter().all(|own| near[*own as usize] <= most)
    };
    TOPICS.iter().filter(|own| is_in(own)).map(|own| own.bit()).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_photo_is_in_the_topic_whose_phrases_it_looks_like() {
        let (counts, numbers) = PHRASES.split_at(TOPICS.len() + 1);
        let mut each = numbers.as_chunks::<DESCRIBED>().0.iter();
        for (at, count) in counts.iter().enumerate() {
            for phrase in each.by_ref().take((*count).into()) {
                let found = topics_of(phrase);
                assert!(TOPICS.get(at).map_or(found == 0, |topic| found & topic.bit() != 0), "{at}");
            }
        }
        assert!(each.next().is_none());
        assert_eq!(topics_of(&[0; DESCRIBED]), 0);
    }
}
