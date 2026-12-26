//! How a server looks in the game's own list of servers.
use std::io::Cursor;

use anyhow::{Result, ensure};
use base64::{Engine, prelude::BASE64_STANDARD};
use image::{ImageFormat, imageops::FilterType};
use paper::{files::Fetcher, *};

use crate::{
    WORDS,
    games::Runs,
    window::{Act, Dialog, Notice, Then, Window, icon, row},
    words::{NewIcon, Server, Status},
};

/// The largest file an icon is made from.
const LARGEST: usize = 64 * 1024 * 1024;

/// The icon as the game wants it: the middle of a picture that a window offers.
pub async fn icon_of(fetcher: Fetcher, file: String, side: u32, lang: String) -> Result<Vec<u8>, String> {
    let mut coming = fetcher.get(file, &lang).await?;
    let mut whole = Vec::new();
    while let Some(bytes) = coming.next().await? {
        whole.extend(bytes);
        if whole.len() > LARGEST {
            return Err(WORDS.get(&lang, "listing.tooLarge", &[("size", &paper::lang::size(&lang, LARGEST as u64))]));
        }
    }
    icon_in(whole, side, &lang).await
}

pub async fn icon_in(whole: Vec<u8>, side: u32, lang: &str) -> Result<Vec<u8>, String> {
    let made = tokio::task::spawn_blocking(move || made(&whole, side)).await;
    made.map_err(anyhow::Error::from).flatten().map_err(|error| {
        eprintln!("no icon from a picture: {error:#}");
        WORDS.get(lang, "listing.unreadable", &[])
    })
}

fn made(file: &[u8], side: u32) -> Result<Vec<u8>> {
    let whole = pictures::photo(file).map_err(|error| anyhow::anyhow!("{error}"))?;
    let edge = whole.width().min(whole.height());
    ensure!(edge > 0, "it has no size");
    let middle = whole.crop_imm((whole.width() - edge) / 2, (whole.height() - edge) / 2, edge, edge);
    // The dots of one that's drawn dot by dot stay sharp
    let icon = middle.resize_exact(side, side, if edge < side { FilterType::Nearest } else { FilterType::Lanczos3 });
    let mut out = Cursor::new(Vec::new());
    icon.to_rgba8().write_to(&mut out, ImageFormat::Png)?;
    Ok(out.into_inner())
}

/// The PNG of an SVG, at its own size unless that's more than anyone could look at.
pub fn drawn(file: &[u8]) -> Result<Vec<u8>> {
    const LARGEST: f32 = 4096.;
    let whole = |error| anyhow::anyhow!("{error}");
    let drawing = pictures::Drawing::read(file).map_err(whole)?;
    let (width, height) = drawing.size();
    let drawn = drawing.draw((LARGEST / width.max(height)).min(1.)).map_err(whole)?;
    let mut out = Cursor::new(Vec::new());
    drawn.write_to(&mut out, ImageFormat::Png)?;
    Ok(out.into_inner())
}

impl NewIcon {
    pub fn put(png: &[u8]) -> Self {
        Self::Put(BASE64_STANDARD.encode(png))
    }

    /// The picture that's in it, or that there's to be none. `None` when it stays.
    pub fn read(&self) -> Result<Option<Option<Vec<u8>>>> {
        Ok(match self {
            Self::Stay => None,
            Self::Remove => Some(None),
            Self::Put(own) => Some(Some(BASE64_STANDARD.decode(own)?)),
        })
    }
}

/// A code of the game that was typed or pasted in is what it stands for.
pub fn without_codes(runs: &dyn Runs, typed: String) -> String {
    let has_codes = typed.split('§').skip(1).any(|after| after.starts_with(|c: char| c.is_ascii_alphanumeric()));
    if has_codes { runs.read_message(&runs.write_message(&styled::Styled::read(&typed))).to_string() } else { typed }
}

/// The message as the game's list has it. `None` for a game without one.
pub fn shown_message(server: &Server, lang: &str, size: Option<u8>) -> Option<Node> {
    let listing = Window::game(server)?.runs?.listing()?;
    let own = styled::Styled::read(&server.facts.message);
    let none = WORDS.find(lang, &format!("{}.none", listing.words), &[]).filter(|_| own.text.is_empty());
    if let Some(children) = none.or_else(|| listing.is_plain().then(|| own.text.clone())) {
        return Some(PaperText { color: Some(PaperColor::TextSubtle), size: size.or(Some(4)), children, ..Default::default() }.into());
    }
    let mut shown = styled::Styled::default();
    for (range, look) in own.runs() {
        shown.push(&own.text[range], styled::Look { ink: look.ink.or(styled::Ink::from_hex(&listing.default_color)), ..look });
    }
    let line = |children| PaperText { size, family: TextFamily::Code, truncate: true, children, colors: listing.colors.clone(), ..Default::default() };
    Some(PaperFlex { children: shown.lines().into_iter().map(|own| line(own).into()).collect(), ..Default::default() }.into())
}

impl Window {
    /// The message as the game's list has it, and the button to change it.
    pub fn message(&self, id: &str, server: &Server, away: bool) -> Option<PaperFlex> {
        let listing = Self::game(server)?.runs?.listing()?;
        let edit = PaperButton {
            key: "message".into(),
            size: ControlSize::Tiny,
            icon: true,
            disabled: away || !server.is_set_up,
            title: self.say(&format!("{}.edit", listing.words)),
            on_click: Action::new(Act::Ask(Dialog::Message { server: id.into(), message: None })),
            children: nodes![icon("edit")],
            ..Default::default()
        };
        Some(row(PaperSpacing::Half, vec![shown_message(server, &self.lang, None)?, edit.into()]))
    }

    /// How a game says that what was taken away stays for now, when that's so.
    fn stays(&self, server: &Server, part: &str) -> Option<String> {
        WORDS.find(&self.lang, &format!("{}.{part}", Self::game(server)?.runs?.listing()?.words), &[])
    }

    pub fn message_stays(&self, server: &Server) -> Option<PaperQuote> {
        let own = |title, body| Some((self.stays(server, title)?, self.stays(server, body)?));
        let (title, body) = own("saved", "savedBody").or_else(|| own("stays", "staysBody"))?;
        let quote = PaperQuote { variant: Some(PaperRole::Warning), icon: "info".into(), title, children: nodes![body], ..Default::default() };
        (self.notice == Some(Notice::MessageStays)).then(|| PaperQuote { on_dismiss: Action::new(Act::Dismiss), ..quote })
    }

    /// What follows once this is its message.
    pub fn after_message(&self, server: &Server, message: Option<&str>) -> Then {
        let is_none = message.is_some_and(|own| styled::Styled::read(own).text.is_empty());
        let stays = self.stays(server, "saved").is_some() || is_none && self.stays(server, "stays").is_some();
        let stays = stays && server.live.status != Status::Offline;
        if stays { Then::MessageGone } else { Then::CloseDialog }
    }

    /// Where it's written. `None` is the one it has.
    pub fn message_input(&self, server: &Server, message: Option<String>) -> Option<Vec<Node>> {
        let listing = Self::game(server)?.runs?.listing()?;
        if listing.is_plain() {
            let input = PaperInput {
                key: "message".into(),
                value: message.unwrap_or_else(|| server.facts.message.clone()),
                label: self.say(&format!("{}.title", listing.words)),
                full_width: true,
                max_length: Some(listing.longest),
                on_input: Action::new(Act::Typed),
                on_submit: Action::new(Act::Message),
                ..Default::default()
            };
            let about = PaperText { preset: PaperTextPreset::Body, children: self.say(&format!("{}.about", listing.words)), ..Default::default() };
            return Some(nodes![about, input]);
        }
        let color = |own: StyledColor| StyledColor { name: self.say(&format!("colors.{}", own.name)), ..own };
        Some(nodes![PaperStyledInput {
            key: "message".into(),
            value: message.unwrap_or_else(|| server.facts.message.clone()),
            label: self.say(&format!("{}.title", listing.words)),
            lines: Some(listing.lines),
            max_length: Some(listing.longest),
            colors: listing.colors.into_iter().map(color).collect(),
            default_color: listing.default_color,
            formats: listing.formats.into(),
            auto_focus: true,
            on_input: Action::new(Act::Typed),
        }])
    }

    /// Nothing else is written there than what it says already.
    pub fn is_same_message(&self, server: &Server, message: Option<&str>) -> bool {
        let is_plain = Self::game(server).and_then(|game| game.runs?.listing()).is_some_and(|own| own.is_plain());
        is_plain && message.is_none_or(|own| own.trim() == server.facts.message)
    }

    /// The title of why it wasn't saved.
    pub fn message_failed(&self, server: &Server) -> String {
        self.stays(server, "failed").unwrap_or_else(|| self.say("errors.message"))
    }
}

#[cfg(test)]
mod tests {
    use image::{DynamicImage, GenericImageView, Rgba, RgbaImage};

    use super::*;

    #[test]
    fn an_icon_is_the_middle_of_a_picture() {
        let wide = RgbaImage::from_fn(40, 20, |x, _| if (10..30).contains(&x) { Rgba([0, 200, 0, 255]) } else { Rgba([200, 0, 0, 255]) });
        let mut file = Cursor::new(Vec::new());
        wide.write_to(&mut file, ImageFormat::Png).unwrap();
        let icon: DynamicImage = image::load_from_memory(&made(file.get_ref(), 64).unwrap()).unwrap();
        assert_eq!(icon.dimensions(), (64, 64));
        assert!(icon.pixels().all(|(_, _, dot)| dot == Rgba([0, 200, 0, 255])));
        assert!(made(b"no picture", 64).is_err());
    }
}
