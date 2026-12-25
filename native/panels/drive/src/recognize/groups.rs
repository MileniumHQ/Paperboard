//! Puts the people and pets that were found in photos together: each with someone who has a name, or with the
//! others that look like the same one. Two different ones together are far worse than one that's there twice, and
//! the bars below are set for that.
//!
//! Faces join by how alike everyone in one group is to everyone in the other on average, which a single look-alike
//! can't pull together. Only faces that are near each other are ever tried. With many, those are found by sorting
//! all into cells of similar ones first, so fifty thousand take seconds.
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::numbers::{add, dot, sum_of, unit, unit_of};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Person,
    Cat,
    Dog,
}

pub const KINDS: [Kind; 3] = [Kind::Person, Kind::Cat, Kind::Dog];

/// How alike two must be, from -1 to 1. Each model has its own scale.
struct Bars {
    /// Two groups, on average, to become one.
    join: f32,
    /// A face and the three nearest examples of a known one, to be theirs.
    known: f32,
    /// And nearer to them than to anyone else, by this much.
    clear: f32,
    /// The examples of two groups, on average, to be the same one.
    same: f32,
}

impl Kind {
    fn bars(self) -> Bars {
        match self {
            Self::Person => Bars { join: 0.45, known: 0.5, clear: 0.05, same: 0.45 },
            Self::Cat => Bars { join: 0.65, known: 0.65, clear: 0.05, same: 0.6 },
            Self::Dog => Bars { join: 0.6, known: 0.65, clear: 0.05, same: 0.55 },
        }
    }
}

/// So many faces stand for a group.
const EXAMPLES: usize = 8;
/// Fewer than this are all compared with each other.
const FEW: usize = 4000;
/// So many of the nearest are kept of each.
const NEAR: usize = 12;

pub struct One<'a> {
    pub kind: Kind,
    pub numbers: &'a [u8],
    /// The IDs of known ones who it isn't, as someone said.
    pub not: Vec<&'a str>,
}

pub struct Known<'a> {
    pub id: &'a str,
    pub kind: Kind,
    pub examples: Vec<Vec<u8>>,
}

/// Which of the known ones a face is, or the number of its group among the others.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Whose {
    Known(usize),
    Group(usize),
}

/// Of each face. `None` for one that could be either of two known ones.
pub fn grouped(faces: &[One], known: &[Known]) -> Vec<Option<Whose>> {
    let (mut answer, mut groups) = (vec![None; faces.len()], 0);
    for kind in KINDS {
        let bars = kind.bars();
        let of: Vec<_> = known.iter().enumerate().filter(|(_, own)| own.kind == kind && !own.examples.is_empty()).collect();
        let of: Vec<_> = of.into_iter().map(|(at, own)| (at, own.examples.iter().map(|own| unit_of(own)).collect::<Vec<_>>())).collect();
        let is_not = |face: usize, who: usize| faces[face].not.contains(&known[who].id);
        let mut rest = Vec::new();
        for (at, face) in faces.iter().enumerate().filter(|(_, own)| own.kind == kind) {
            let point = unit_of(face.numbers);
            let mut near: Vec<_> = of.iter().filter(|own| !is_not(at, own.0)).map(|(who, examples)| (nearest(&point, examples), *who)).collect();
            near.sort_by(|a, b| b.0.total_cmp(&a.0));
            match near[..] {
                [(best, who), ..] if best >= bars.known => {
                    let is_clear = near.get(1).is_none_or(|own| best - own.0 >= bars.clear);
                    answer[at] = is_clear.then_some(Whose::Known(who));
                }
                _ => rest.push((at, point)),
            }
        }
        let (rest, points): (Vec<_>, Vec<_>) = rest.into_iter().unzip();
        for group in join(&points, bars.join) {
            // As a whole it can be someone's when no face of it was near enough alone
            let near = of.iter().map(|(who, examples)| (dot(&group.sum, &sum_of(examples)) / (group.all.len() * examples.len()) as f32, *who));
            let whose = near.filter(|own| own.0 >= bars.join).max_by(|a, b| a.0.total_cmp(&b.0)).map(|own| own.1);
            groups += 1;
            for one in group.all {
                let at = rest[one];
                answer[at] = Some(whose.filter(|who| !is_not(at, *who)).map_or(Whose::Group(groups), Whose::Known));
            }
        }
    }
    // Numbered in the order they first appear, whatever their kind
    let mut numbers = HashMap::new();
    for own in answer.iter_mut().flatten() {
        if let Whose::Group(number) = own {
            let next = numbers.len();
            *number = *numbers.entry(*number).or_insert(next);
        }
    }
    answer
}

/// The few faces that stand for a group best: the most typical one first, then ones unlike those already taken.
pub fn examples(faces: &[&[u8]]) -> Vec<usize> {
    let points: Vec<_> = faces.iter().map(|own| unit_of(own)).collect();
    let middle = unit(sum_of(&points));
    let mut usual: Vec<_> = points.iter().enumerate().map(|(at, point)| (at, dot(point, &middle))).collect();
    usual.sort_by(|a, b| b.1.total_cmp(&a.1));
    // The quarter least like the rest may be blurred, or someone else
    usual.truncate(EXAMPLES.max((usual.len() * 3).div_ceil(4)));
    let mut left: Vec<_> = usual.into_iter().map(|own| (own.0, f32::MIN)).collect();
    let (mut taken, mut next) = (Vec::new(), 0);
    while taken.len() < EXAMPLES && !left.is_empty() {
        let (one, _) = left.remove(next);
        taken.push(one);
        left.iter_mut().for_each(|own| own.1 = own.1.max(dot(&points[own.0], &points[one])));
        next = (0..left.len()).min_by(|a, b| left[*a].1.total_cmp(&left[*b].1)).unwrap_or_default();
    }
    taken
}

/// Whether two groups of a kind, each found on its own computer, are the same one.
pub fn is_same(kind: Kind, one: &[Vec<u8>], other: &[Vec<u8>]) -> bool {
    let sum = |all: &[Vec<u8>]| sum_of(&all.iter().map(|own| unit_of(own)).collect::<Vec<_>>());
    !one.is_empty() && !other.is_empty() && dot(&sum(one), &sum(other)) / (one.len() * other.len()) as f32 >= kind.bars().same
}

/// How alike it is to the three nearest examples, on average.
fn nearest(point: &[f32], examples: &[Vec<f32>]) -> f32 {
    let mut all: Vec<_> = examples.iter().map(|own| dot(point, own)).collect();
    all.sort_by(|a, b| b.total_cmp(a));
    all.truncate(3);
    all.iter().sum::<f32>() / all.len() as f32
}

struct Group {
    all: Vec<usize>,
    sum: Vec<f32>,
}

/// Joins points into groups that are at least `bar` alike, on average.
fn join(points: &[Vec<f32>], bar: f32) -> Vec<Group> {
    let mut groups: Vec<_> = points.iter().enumerate().map(|(at, point)| Some(Group { all: vec![at], sum: point.clone() })).collect();
    // Groups that have grown find others that their faces alone didn't
    loop {
        let before = groups.len();
        let middles: Vec<_> = groups.iter().flatten().map(|own| unit(own.sum.clone())).collect();
        // Which group each is in now
        let mut into: Vec<_> = (0..before).collect();
        for (one, other, _) in near(&middles, bar) {
            let root = |mut at: usize| {
                while into[at] != at {
                    at = into[at];
                }
                at
            };
            let (a, b) = (root(one), root(other));
            let (Some(own), Some(next)) = (&groups[a], &groups[b]) else { continue };
            if a == b || dot(&own.sum, &next.sum) < bar * (own.all.len() * next.all.len()) as f32 {
                continue;
            }
            let (to, from) = if own.all.len() >= next.all.len() { (a, b) } else { (b, a) };
            into[from] = to;
            if let Some(joins) = groups[from].take()
                && let Some(own) = &mut groups[to]
            {
                add(&mut own.sum, &joins.sum);
                own.all.extend(joins.all);
            }
        }
        groups.retain(Option::is_some);
        if groups.len() * 100 >= before * 99 {
            return groups.into_iter().flatten().collect();
        }
    }
}

/// The pairs of points that are at least `bar` alike, the most alike first. Of many, only the nearest of each.
fn near(points: &[Vec<f32>], bar: f32) -> Vec<(usize, usize, f32)> {
    let mut kept: Vec<Vec<(usize, f32)>> = vec![Vec::new(); points.len()];
    let mut keep = |of: usize, other: usize, alike: f32| {
        let own = &mut kept[of];
        // Two that share several cells are tried in each
        if own.len() == NEAR && own[NEAR - 1].1 >= alike || own.iter().any(|own| own.0 == other) {
            return;
        }
        own.insert(own.partition_point(|own| own.1 >= alike), (other, alike));
        own.truncate(NEAR);
    };
    for cell in cells(points) {
        for (nth, one) in cell.iter().enumerate() {
            for other in &cell[..nth] {
                let alike = dot(&points[*one], &points[*other]);
                if alike >= bar {
                    keep(*one, *other, alike);
                    keep(*other, *one, alike);
                }
            }
        }
    }
    let mut seen = HashSet::new();
    let pairs = kept.iter().enumerate().flat_map(|(one, own)| own.iter().map(move |(other, alike)| (one.min(*other), one.max(*other), *alike)));
    let mut pairs: Vec<_> = pairs.filter(|own| seen.insert((own.0, own.1))).collect();
    pairs.sort_by(|a, b| b.2.total_cmp(&a.2).then((a.0, a.1).cmp(&(b.0, b.1))));
    pairs
}

/// Which points are compared with each other: all when they're few, or else each with those of the three cells
/// that it's nearest to.
fn cells(points: &[Vec<f32>]) -> Vec<Vec<usize>> {
    let count = points.len();
    if count <= FEW {
        return vec![(0..count).collect()];
    }
    let many = (2. * (count as f64).sqrt()).ceil() as usize;
    let mut middles: Vec<_> = (0..many).map(|at| points[at * count / many].clone()).collect();
    let nearest = |point: &[f32], middles: &[Vec<f32>]| {
        let mut all: Vec<_> = middles.iter().enumerate().map(|(at, own)| (at, dot(point, own))).collect();
        all.select_nth_unstable_by(2, |a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        all.truncate(3);
        all
    };
    // They settle on a part of the points, which is enough to share all of them out evenly
    let step = (count / (many * 20)).max(1);
    for _ in 0..3 {
        let mut sums = middles.clone();
        for point in points.iter().step_by(step) {
            let near = nearest(point, &middles).into_iter().max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)));
            add(&mut sums[near.expect("there are three").0], point);
        }
        middles = sums.into_iter().map(unit).collect();
    }
    let mut cells = vec![Vec::new(); many];
    for (at, point) in points.iter().enumerate() {
        nearest(point, &middles).into_iter().for_each(|own| cells[own.0].push(at));
    }
    cells
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One that is so much of each of some directions, which are all unlike each other.
    fn looks(parts: &[(usize, f32)]) -> Vec<u8> {
        let mut numbers = vec![0; 128];
        parts.iter().for_each(|(at, part)| numbers[*at] = (part * 127.) as i8 as u8);
        numbers
    }

    /// A photo of someone: mostly them, and a little of its own.
    fn photo(who: usize, nth: usize) -> Vec<u8> {
        looks(&[(who, 1.), (64 + (who * 7 + nth) % 64, 0.4)])
    }

    fn known(id: &str, who: usize) -> Known<'_> {
        Known { id, kind: Kind::Person, examples: (0..3).map(|nth| photo(who, nth)).collect() }
    }

    fn of(all: &[Vec<u8>], known: &[Known]) -> Vec<Option<Whose>> {
        grouped(&all.iter().map(|numbers| One { kind: Kind::Person, numbers, not: Vec::new() }).collect::<Vec<_>>(), known)
    }

    fn numbered(all: &[usize]) -> Vec<Option<Whose>> {
        all.iter().map(|own| Some(Whose::Group(*own))).collect()
    }

    #[test]
    fn the_faces_of_each_are_put_together() {
        assert_eq!(of(&[photo(1, 0), photo(2, 0), photo(1, 1), photo(3, 0), photo(2, 1)], &[]), numbered(&[0, 1, 0, 2, 1]));
        // One that looks like two people doesn't make them one
        let mut all: Vec<_> = (0..3).flat_map(|nth| [photo(1, nth), photo(2, nth)]).collect();
        all.push(looks(&[(1, 0.7), (2, 0.7)]));
        let whose = of(&all, &[]);
        assert_ne!(whose[0], whose[1]);
        // And a pet is no person
        let same = photo(1, 0);
        let both = [Kind::Person, Kind::Dog].map(|kind| One { kind, numbers: &same, not: Vec::new() });
        assert_eq!(grouped(&both, &[]), numbered(&[0, 1]));
    }

    #[test]
    fn new_faces_go_to_who_has_a_name_unless_someone_said_no() {
        let all = [photo(1, 5), photo(1, 6), photo(2, 5)];
        let faces: Vec<_> = all.iter().zip([vec![], vec!["sam"], vec![]]).map(|(numbers, not)| One { kind: Kind::Person, numbers, not }).collect();
        assert_eq!(grouped(&faces, &[known("sam", 1)]), [Some(Whose::Known(0)), Some(Whose::Group(0)), Some(Whose::Group(1))]);
        assert_eq!(of(&[looks(&[(1, 0.7), (2, 0.7)])], &[known("sam", 1), known("alex", 2)]), [None]);
    }

    #[test]
    fn everyone_is_found_among_more_than_are_all_compared() {
        let all: Vec<_> = (0..6000).map(|at| looks(&[(at % 60, 1.), (64 + at % 64, 0.4)])).collect();
        assert_eq!(of(&all, &[]), numbered(&(0..6000).map(|at| at % 60).collect::<Vec<_>>()));
    }

    #[test]
    fn a_few_faces_stand_for_a_group() {
        let mut all: Vec<_> = (0..30).map(|nth| photo(1, nth)).collect();
        all.push(photo(2, 0));
        let some = examples(&all.iter().map(Vec::as_slice).collect::<Vec<_>>());
        assert!(some.len() == 8 && !some.contains(&30));
        let of = |who: usize, from: usize| (from..from + 3).map(|nth| photo(who, nth)).collect::<Vec<_>>();
        assert!(is_same(Kind::Person, &of(1, 0), &of(1, 10)) && !is_same(Kind::Person, &of(1, 0), &of(2, 10)));
    }
}
