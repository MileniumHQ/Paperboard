//! Finds the people, cats and dogs in a photo, and describes each in numbers that are near for the same one and far
//! for another. `groups` puts them together.
//!
//! People: YuNet finds each face and five points of it, the face is turned and scaled so that those are where SFace
//! expects them, and SFace describes it. Pets: YOLOX finds each cat and dog, and DINOv2 describes what's in the box.
use std::path::PathBuf;

use pictures::{Result, image::RgbImage};

use super::{groups::Kind, model::Model, numbers};

/// A face's longer side and a pet's shorter one have at least so many pixels of the picture, or can't be told apart.
const LEAST_FACE: f32 = 40.;
const LEAST_PET: f32 = 64.;
/// How sure the detectors have to be.
const SURE_FACE: f32 = 0.75;
const SURE_PET: f32 = 0.6;
/// This sure, it's a person's face even where a pet is, as when someone holds one close.
const SURELY: f32 = 0.9;
/// So many people are taken from a photo, and so many pets: the surest ones.
const MOST: usize = 32;

/// Both detectors look at a square of this many pixels, with the picture at its top left.
const SQUARE: usize = 640;
/// They have an answer for each spot of three grids, whose spots are so many pixels wide.
const GRIDS: [usize; 3] = [8, 16, 32];
/// How many numbers YOLOX says for a spot: a box, how sure it is, and one for each of 80 things.
const ROW: usize = 85;
const CAT: usize = 5 + 15;
const DOG: usize = 5 + 16;

const FACE: usize = 112;
/// Where SFace expects the eyes as they're seen, the nose and the corners of the mouth.
const EXPECTED: [(f32, f32); 5] = [(38.2946, 51.6963), (73.5318, 51.5014), (56.0252, 71.7366), (41.5493, 92.3655), (70.7299, 92.2041)];
const PET: usize = 224;
/// What DINOv2 was taught with: the middle of each color, and how far it spreads.
const COLORS: [(f32, f32); 3] = [(0.485, 0.229), (0.456, 0.224), (0.406, 0.225)];

/// A part of a photo, whose sides are 1. As pixels, it's in those of the picture.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Part {
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
}

impl Part {
    fn size(self) -> f32 {
        self.width * self.height
    }

    /// How large what's in both is.
    fn both(self, other: Self) -> f32 {
        let width = (self.left + self.width).min(other.left + other.width) - self.left.max(other.left);
        let height = (self.top + self.height).min(other.top + other.height) - self.top.max(other.top);
        width.max(0.) * height.max(0.)
    }

    fn of(self, picture: &RgbImage) -> Self {
        let (width, height) = (picture.width() as f32, picture.height() as f32);
        let (left, top) = ((self.left / width).max(0.), (self.top / height).max(0.));
        let (right, bottom) = (((self.left + self.width) / width).min(1.), ((self.top + self.height) / height).min(1.));
        Self { left, top, width: right - left, height: bottom - top }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Face {
    pub kind: Kind,
    pub part: Part,
    /// How sure the detector is, from 0 to 1.
    pub sure: f32,
    pub numbers: Vec<u8>,
}

struct Found {
    kind: Kind,
    /// In pixels.
    part: Part,
    sure: f32,
    points: Vec<(f32, f32)>,
}

pub struct Finder {
    faces: Model,
    tell_faces: Model,
    pets: Model,
    tell_pets: Model,
}

impl Finder {
    pub fn open([faces, tell_faces, pets, tell_pets]: [&PathBuf; 4]) -> Result<Self> {
        Ok(Self { faces: Model::open(faces)?, tell_faces: Model::open(tell_faces)?, pets: Model::open(pets)?, tell_pets: Model::open(tell_pets)? })
    }

    /// Everyone in an upright picture.
    pub fn find(&self, picture: &RgbImage) -> Result<Vec<Face>> {
        // Pets first: some of their heads are taken for people's
        let animals = self.pets(picture)?;
        let mut all = self.people(picture, &animals)?;
        all.extend(animals);
        Ok(all)
    }

    fn people(&self, picture: &RgbImage, animals: &[Face]) -> Result<Vec<Face>> {
        let (colors, scale) = letterbox(picture, 0., true);
        let names = ["cls", "obj", "bbox", "kps"].map(|what| GRIDS.map(|own| format!("{what}_{own}"))).concat();
        let names: [&str; 12] = std::array::from_fn(|at| names[at].as_str());
        let said = self.faces.look("input", SQUARE, colors, names)?;
        let mut found = Vec::new();
        for (grid, stride) in GRIDS.into_iter().enumerate() {
            let [is_one, is_there, parts, points] = [0, 3, 6, 9].map(|from| &said[from + grid]);
            for (at, (one, there)) in is_one.iter().zip(is_there).enumerate() {
                let sure = (one.clamp(0., 1.) * there.clamp(0., 1.)).sqrt();
                let part = spot(at, stride, &parts[at * 4..], scale);
                if sure >= SURE_FACE && part.width.max(part.height) >= LEAST_FACE {
                    let (x, y, back) = place(at, stride, scale);
                    let points = points[at * 10..][..10].as_chunks().0.iter().map(|[left, top]| ((left + x) * back, (top + y) * back)).collect();
                    found.push(Found { kind: Kind::Person, part, sure, points });
                }
            }
        }
        let mut faces = Vec::new();
        for own in apart(found, 0.3) {
            let part = own.part.of(picture);
            if own.sure < SURELY && animals.iter().any(|pet| part.both(pet.part) / part.size() > 0.7) {
                continue;
            }
            let [said] = self.tell_faces.look("data", FACE, turned(picture, &own.points), ["fc1"])?;
            faces.push(described(own, part, &said)?);
        }
        Ok(faces)
    }

    fn pets(&self, picture: &RgbImage) -> Result<Vec<Face>> {
        let (colors, scale) = letterbox(picture, 114., false);
        let [said] = self.pets.look("images", SQUARE, colors, ["output"])?;
        let spots = GRIDS.into_iter().flat_map(|stride| (0..(SQUARE / stride).pow(2)).map(move |at| (at, stride)));
        let mut found = Vec::new();
        for ((at, stride), row) in spots.zip(said.as_chunks::<ROW>().0) {
            let (cat, dog) = (row[CAT], row[DOG]);
            let sure = row[4] * cat.max(dog);
            let part = spot(at, stride, row, scale);
            if row[4] >= SURE_PET && sure >= SURE_PET && part.width.min(part.height) >= LEAST_PET {
                found.push(Found { kind: if cat > dog { Kind::Cat } else { Kind::Dog }, part, sure, points: Vec::new() });
            }
        }
        let mut faces = Vec::new();
        // One animal is often taken for both a cat and a dog. Only the surer one stays
        for own in apart(found, 0.45) {
            let part = own.part.of(picture);
            let (width, height) = (picture.width() as f32, picture.height() as f32);
            let (across, down) = (part.width * width / PET as f32, part.height * height / PET as f32);
            let from = |x: f32, y: f32| (part.left * width + x * across, part.top * height + y * down);
            let mut colors = vec![0.; 3 * PET * PET];
            sample(picture, (PET, PET), from, across.max(down), |x, y, color, value| {
                let (middle, spread) = COLORS[color];
                colors[(color * PET + y) * PET + x] = (value / 255. - middle) / spread;
            });
            let [said] = self.tell_pets.look("input", PET, colors, ["embedding"])?;
            faces.push(described(own, part, &said)?);
        }
        Ok(faces)
    }
}

fn described(own: Found, part: Part, said: &[f32]) -> Result<Face> {
    let numbers = numbers::kept(said).ok_or("a model that tells people and pets apart said only zeros")?;
    Ok(Face { kind: own.kind, part, sure: own.sure, numbers })
}

/// Which spot of its grid this is, and how many pixels of the picture it's wide.
fn place(at: usize, stride: usize, scale: f32) -> (f32, f32, f32) {
    let across = SQUARE / stride;
    ((at % across) as f32, (at / across) as f32, stride as f32 / scale)
}

/// The box that a detector says for a spot: its middle from there, and the powers of its sides.
fn spot(at: usize, stride: usize, said: &[f32], scale: f32) -> Part {
    let (x, y, back) = place(at, stride, scale);
    let (width, height) = (said[2].exp() * back, said[3].exp() * back);
    Part { left: (x + said[0]) * back - width / 2., top: (y + said[1]) * back - height / 2., width, height }
}

/// The surest of those that overlap by more than `most`.
fn apart(mut found: Vec<Found>, most: f32) -> Vec<Found> {
    found.sort_by(|a, b| b.sure.total_cmp(&a.sure));
    let mut kept: Vec<Found> = Vec::new();
    for own in found {
        let is_over = |other: &Found| {
            let both = own.part.both(other.part);
            both / (own.part.size() + other.part.size() - both) > most
        };
        if kept.len() < MOST && !kept.iter().any(is_over) {
            kept.push(own);
        }
    }
    kept
}

/// The picture made small enough for the detectors' square, and by how much. `fill` is where it doesn't reach.
fn letterbox(picture: &RgbImage, fill: f32, blue_first: bool) -> (Vec<f32>, f32) {
    let scale = (SQUARE as f32 / picture.width().max(picture.height()) as f32).min(1.);
    let size = [picture.width(), picture.height()].map(|own| (own as f32 * scale).round() as usize);
    let mut colors = vec![fill; 3 * SQUARE * SQUARE];
    sample(
        picture,
        size.into(),
        |x, y| (x / scale, y / scale),
        1. / scale,
        |x, y, color, value| {
            colors[((if blue_first { 2 - color } else { color }) * SQUARE + y) * SQUARE + x] = value;
        },
    );
    (colors, scale)
}

/// A face turned, scaled and moved so that its points are as near as they get to where they're expected.
fn turned(picture: &RgbImage, points: &[(f32, f32)]) -> Vec<f32> {
    let middle = |all: &[(f32, f32)]| (all.iter().map(|own| own.0).sum::<f32>() / 5., all.iter().map(|own| own.1).sum::<f32>() / 5.);
    let (from, to) = (middle(&EXPECTED), middle(points));
    let (mut along, mut across, mut spread) = (0., 0., 0.);
    for (expected, point) in EXPECTED.iter().zip(points) {
        let (x, y, u, v) = (expected.0 - from.0, expected.1 - from.1, point.0 - to.0, point.1 - to.1);
        along += x * u + y * v;
        across += x * v - y * u;
        spread += x * x + y * y;
    }
    let (a, b) = (along / spread, across / spread);
    let back = |x: f32, y: f32| (to.0 + a * (x - from.0) - b * (y - from.1), to.1 + b * (x - from.0) + a * (y - from.1));
    let mut colors = vec![0.; 3 * FACE * FACE];
    sample(picture, (FACE, FACE), back, a.hypot(b), |x, y, color, value| colors[(color * FACE + y) * FACE + x] = value);
    colors
}

/// Draws a part of a picture. `from` says where in it a place of the drawing is, and `step` how many of its pixels
/// one of the drawing's covers. Those are averaged, so that making it a lot smaller doesn't skip any.
fn sample(
    picture: &RgbImage,
    (width, height): (usize, usize),
    from: impl Fn(f32, f32) -> (f32, f32),
    step: f32,
    mut put: impl FnMut(usize, usize, usize, f32),
) {
    let each = (step - 0.01).ceil().clamp(1., 4.) as usize;
    let within = |at: f32, side: u32| {
        let at = (at - 0.5).clamp(0., side as f32 - 1.);
        (at as usize, (at as usize + 1).min(side as usize - 1), at.fract())
    };
    let (data, line) = (picture.as_raw(), picture.width() as usize);
    for y in 0..height {
        for x in 0..width {
            let mut sums = [0.; 3];
            for (i, j) in (0..each * each).map(|at| (at % each, at / each)) {
                let (at_x, at_y) = from(x as f32 + (i as f32 + 0.5) / each as f32, y as f32 + (j as f32 + 0.5) / each as f32);
                // Between the four pixels around this spot
                let ((left, right, dx), (top, bottom, dy)) = (within(at_x, picture.width()), within(at_y, picture.height()));
                for (color, sum) in sums.iter_mut().enumerate() {
                    let of = |x: usize, y: usize| f32::from(data[(y * line + x) * 3 + color]);
                    let row = |y: usize| of(left, y) * (1. - dx) + of(right, y) * dx;
                    *sum += row(top) * (1. - dy) + row(bottom) * dy;
                }
            }
            sums.into_iter().enumerate().for_each(|(color, sum)| put(x, y, color, sum / (each * each) as f32));
        }
    }
}

#[cfg(test)]
mod tests {
    use pictures::image::Rgb;

    use super::*;

    #[test]
    fn a_face_is_turned_to_where_its_points_are_expected() {
        // A dot at each point of a face that's on its side and twice as large
        let turn = |own: (f32, f32)| (400. - own.1 * 2., 50. + own.0 * 2.);
        let mut picture = RgbImage::new(500, 400);
        for (nth, own) in EXPECTED.into_iter().enumerate() {
            let (x, y) = turn(own);
            for (x, y) in (0..81).map(|at| (x as u32 - 4 + at % 9, y as u32 - 4 + at / 9)) {
                picture.put_pixel(x, y, Rgb([50 * (nth as u8 + 1), 0, 0]));
            }
        }
        let face = turned(&picture, &EXPECTED.map(turn));
        for (nth, (x, y)) in EXPECTED.into_iter().enumerate() {
            assert!((face[y as usize * FACE + x as usize] - 50. * (nth as f32 + 1.)).abs() < 1.);
        }
    }

    #[test]
    fn one_that_was_found_twice_is_there_once() {
        let found = |left: f32, sure: f32| {
            let part = Part { left, top: 0., width: 100., height: 100. };
            Found { kind: Kind::Cat, part, sure, points: Vec::new() }
        };
        let kept = apart(vec![found(0., 0.7), found(10., 0.9), found(80., 0.8)], 0.3);
        assert_eq!(kept.iter().map(|own| own.part.left).collect::<Vec<_>>(), [10., 80.]);
        let part = found(-20., 1.).part.of(&RgbImage::new(200, 50));
        assert_eq!(part, Part { left: 0., top: 0., width: 0.4, height: 1. });
    }

    #[test]
    fn a_picture_keeps_its_shape_in_the_square() {
        let (colors, scale) = letterbox(&RgbImage::from_pixel(1280, 640, Rgb([10, 20, 30])), 114., true);
        assert_eq!(scale, 0.5);
        let at = |color: usize, x: usize, y: usize| colors[(color * SQUARE + y) * SQUARE + x];
        assert_eq!([at(0, 0, 0), at(2, 639, 319), at(0, 0, 320)].map(f32::round), [30., 10., 114.]);
    }
}
