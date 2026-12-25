//! Reads the words of a search. The model for that is mostly one table, with a row of numbers for each of its
//! 256,000 pieces of words. A search needs a few of them, so the table stays on the disk: the model is loaded
//! without it, and handed those rows instead. That's 50 MB in memory, and not 2.5 GB.
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use pictures::Result;
use rten::Value;
use unicode_normalization::UnicodeNormalization;

use super::{
    fields::{Field, fields, holding, saying},
    model::Model,
    records::part,
};

/// It reads so many pieces, and no more.
const MOST: usize = 64;

// What the parts of an ONNX file are numbered
const GRAPH: u64 = 7;
const INITIALIZER: u64 = 5;
const INPUT: u64 = 11;
const HALVES: u64 = 10;
const TABLE: &str = "text_model.embeddings.token_embedding.weight";
/// The file up to the table isn't longer than this.
const BEFORE_TABLE: u64 = 4 * 1024 * 1024;

pub struct Reader {
    model: Model,
    pieces: Pieces,
    table: Table,
}

struct Table {
    file: PathBuf,
    /// Where its first row is.
    at: u64,
    rows: usize,
    width: usize,
}

impl Reader {
    pub fn open(model: &Path, pieces: &Path) -> Result<Self> {
        let (own, table) = without_table(model)?;
        Ok(Self { model: Model::read(own)?, pieces: Pieces::read(&fs::read(pieces)?)?, table })
    }

    /// The numbers that photos of this have some like.
    pub fn read(&self, words: &str) -> Result<Vec<f32>> {
        // The first row is for the places after the words
        let ids: Vec<_> = [0].into_iter().chain(self.pieces.of(words)).collect();
        let mut rows = Vec::with_capacity(ids.len() * self.table.width);
        for id in &ids {
            if *id >= self.table.rows {
                return Err(format!("the search model has no piece {id}").into());
            }
            let row = part(&self.table.file, self.table.at + (id * self.table.width * 2) as u64, self.table.width * 2)?;
            rows.extend(row.as_chunks().0.iter().map(|own| whole(u16::from_le_bytes(*own))));
        }
        let places = (1..=MOST).map(|own| if own < ids.len() { own as i32 } else { 0 }).collect::<Vec<_>>();
        let inputs = [("input_ids", Value::from_shape([1, MOST], places)?), (TABLE, Value::from_shape([ids.len(), self.table.width], rows)?)];
        let [out] = self.model.run(inputs, ["pooler_output"])?;
        Ok(out)
    }
}

/// A number of 16 bits.
fn whole(half: u16) -> f32 {
    let (sign, power, rest) = (if half >> 15 == 1 { -1. } else { 1. }, i32::from(half >> 10 & 31), f32::from(half & 1023) / 1024.);
    sign * if power == 0 { rest * 2_f32.powi(-14) } else { (1. + rest) * 2_f32.powi(power - 15) }
}

/// The model in this file, which is handed its table.
fn without_table(path: &Path) -> Result<(Vec<u8>, Table)> {
    let mut file = File::open(path)?;
    let (size, mut head) = (file.metadata()?.len(), Vec::new());
    (&mut file).take(BEFORE_TABLE).read_to_end(&mut head)?;
    let (graph, own, table) = find(&head, size.try_into()?, path).ok_or("the search model isn't one that Drive can read")?;
    let mut rest = Vec::new();
    file.seek(SeekFrom::Start(own.inside.end as u64))?;
    file.read_to_end(&mut rest)?;
    let (after, rest) = rest.split_at(graph.inside.end - own.inside.end);
    let shape = holding(2, &[&holding(1, &[&holding(2, &[b"rows"])]), &holding(1, &[&saying(1, table.width as u64)])]);
    let input = holding(INPUT, &[&holding(1, &[TABLE.as_bytes()]), &holding(2, &[&holding(1, &[&saying(1, HALVES), &shape])])]);
    let own = holding(GRAPH, &[&head[graph.inside.start..own.at], after, &input]);
    Ok(([&head[..graph.at], &own, rest].concat(), table))
}

/// Its graph, and the table in that, in a file this long of which `head` is the beginning.
fn find(head: &[u8], size: usize, file: &Path) -> Option<(Field, Field, Table)> {
    let graph = fields(head, 0..size).find(|own| own.number == GRAPH)?;
    let own = fields(head, graph.inside.clone()).filter(|own| own.number == INITIALIZER).find_map(|own| {
        let (mut shape, mut kind, mut is_it) = (Vec::new(), 0, false);
        for part in fields(head, own.inside.clone()) {
            match part.number {
                1 => shape.push(usize::try_from(part.value).ok()?),
                2 => kind = part.value,
                8 => is_it = head.get(part.inside)? == TABLE.as_bytes(),
                9 if is_it => {
                    let [rows, width] = shape[..] else { return None };
                    let is_whole = kind == HALVES && Some(part.inside.len()) == rows.checked_mul(width)?.checked_mul(2);
                    return is_whole.then(|| (own, Table { file: file.into(), at: part.inside.start as u64, rows, width }));
                }
                _ => {}
            }
        }
        None
    });
    own.map(|(own, table)| (graph, own, table))
}

/// Cuts words into the pieces that the model knows, by its SentencePiece file: letters are joined into the best
/// piece there is, again and again, until no two neighbors make one.
struct Pieces {
    ids: HashMap<String, usize>,
    scores: Vec<f32>,
    /// Those that stand for one byte.
    bytes: HashMap<u8, usize>,
}

const END: usize = 1;

impl Pieces {
    fn read(file: &[u8]) -> Result<Self> {
        let mut own = Self { ids: HashMap::new(), scores: Vec::new(), bytes: HashMap::new() };
        for piece in fields(file, 0..file.len()).filter(|own| own.number == 1) {
            let (mut name, mut score, mut kind) = ("", 0., 1);
            for part in fields(file, piece.inside) {
                match part.number {
                    1 => name = std::str::from_utf8(&file[part.inside])?,
                    2 => score = f32::from_le_bytes(file[part.inside].try_into()?),
                    3 => kind = part.value,
                    _ => {}
                }
            }
            let id = own.scores.len();
            own.scores.push(score);
            match kind {
                1 => drop(own.ids.insert(name.into(), id)),
                6 => drop(own.bytes.insert(u8::from_str_radix(name.get(3..5).unwrap_or_default(), 16)?, id)),
                _ => {}
            }
        }
        if own.ids.is_empty() || own.bytes.len() != 256 { Err("the words of the search model can't be read".into()) } else { Ok(own) }
    }

    /// With the one that ends them.
    fn of(&self, words: &str) -> Vec<usize> {
        let words = words.nfc().collect::<String>().to_lowercase().split_whitespace().collect::<Vec<_>>().join("▁");
        let mut parts: Vec<_> = words.chars().map(String::from).collect();
        loop {
            let mut best: Option<(f32, usize)> = None;
            for (at, two) in parts.windows(2).enumerate() {
                if let Some(id) = self.ids.get(&two.concat())
                    && best.is_none_or(|(score, _)| self.scores[*id] > score)
                {
                    best = Some((self.scores[*id], at));
                }
            }
            let Some((_, at)) = best else { break };
            let next = parts.remove(at + 1);
            parts[at] += &next;
        }
        // A letter that's no piece is written as its bytes
        let ids = parts.iter().flat_map(|own| match self.ids.get(own) {
            Some(id) => vec![*id],
            None => own.bytes().map(|byte| self.bytes[&byte]).collect(),
        });
        ids.take(MOST - 1).chain([END]).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_cut_into_the_best_pieces() {
        let piece = |name: &str, score: f32, kind| {
            let score = [&[2 * 8 + 5][..], &score.to_le_bytes()].concat();
            holding(1, &[&holding(1, &[name.as_bytes()]), &score, &saying(3, kind)])
        };
        let mut file: Vec<u8> = [("<unk>", 2), ("</s>", 3)].into_iter().flat_map(|(name, kind)| piece(name, 0., kind)).collect();
        let bytes: Vec<_> = (0..=255).map(|byte: u8| format!("<0x{byte:02X}>")).collect();
        file.extend(bytes.iter().flat_map(|name| piece(name, 0., 6)));
        // From 258 on
        let known = [("a", -9.), ("d", -9.), ("o", -9.), ("g", -9.), ("▁", -9.), ("do", -3.), ("og", -2.), ("dog", -4.), ("▁dog", -5.)];
        file.extend(known.iter().flat_map(|(name, score)| piece(name, *score, 1)));
        let pieces = Pieces::read(&file).unwrap();
        assert_eq!(pieces.of(" A  Dog "), [258, 266, END]);
        assert_eq!(pieces.of("é"), [2 + 0xc3, 2 + 0xa9, END]);
        assert_eq!(pieces.of(&"a".repeat(100)).len(), MOST);
        assert!(Pieces::read(&file[..500]).is_err());
    }

    #[test]
    fn numbers_of_16_bits_are_read() {
        assert_eq!([0x3c00, 0xc000, 0x3555, 0x0001, 0x0000].map(whole), [1., -2., 0.333_251_95, 5.960_464_5e-8, 0.]);
    }

    #[test]
    fn the_table_is_left_in_its_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("text.onnx");
        let numbers: Vec<u8> = (0..12).collect();
        let tensor =
            |name: &str| holding(INITIALIZER, &[&saying(1, 3), &saying(1, 2), &saying(2, HALVES), &holding(8, &[name.as_bytes()]), &holding(9, &[&numbers])]);
        let (other, own) = (tensor("other"), tensor(TABLE));
        let model = [saying(1, 8), holding(GRAPH, &[&other, &own, &other]), saying(5, 1)].concat();
        fs::write(&file, &model).unwrap();
        let (left, table) = without_table(&file).unwrap();
        assert_eq!((table.rows, table.width, part(&file, table.at + 4, 4).unwrap()), (3, 2, vec![4, 5, 6, 7]));
        let graph = fields(&left, 0..left.len()).nth(1).unwrap();
        assert_eq!(fields(&left, graph.inside).map(|own| own.number).collect::<Vec<_>>(), [INITIALIZER, INITIALIZER, INPUT]);
        assert_eq!(fields(&left, 0..left.len()).count(), 3);
    }
}
