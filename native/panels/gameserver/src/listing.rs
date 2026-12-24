//! How a server looks in the game's own list of servers, and the dialog that changes it.
use std::io::Cursor;

use anyhow::{Result, ensure};
use base64::{Engine, prelude::BASE64_STANDARD};
use image::{ImageFormat, imageops::FilterType};
use paper::{files::Fetcher, *};
use serde::{Deserialize, Serialize};

use crate::{
    WORDS,
    games::Runs,
    window::{Act, Art, Computer, Dialog, Window, icon, row},
    words::{NewIcon, Server, Status},
};

/// The largest file an icon is made from.
const LARGEST: usize = 64 * 1024 * 1024;

/// What the dialog has, on top of how the server is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    /// The message with its looks, once someone wrote another.
    pub message: Option<String>,
    pub icon: NewIcon,
    /// The new icon by its name, to show it.
    pub picture: String,
    /// The icon is being made.
    pub busy: bool,
}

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
    let made = tokio::task::spawn_blocking(move || made(&whole, side)).await;
    made.map_err(anyhow::Error::from).flatten().map_err(|error| {
        eprintln!("no icon from a picture: {error:#}");
        WORDS.get(&lang, "listing.unreadable", &[])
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

impl Window {
    /// Opens the dialog, from the server's page.
    pub fn edit_listing(&self, id: &str, computer: &Computer, server: &Server) -> Option<PaperButton> {
        Self::game(server)?.runs?.listing()?;
        Some(PaperButton {
            key: "listing".into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Text,
            icon: true,
            disabled: computer.away.is_some() || !server.is_set_up,
            title: self.say("listing.edit"),
            on_click: Action::new(Act::Ask(Dialog::Listing { server: id.into(), draft: Draft::default() })),
            children: nodes![icon("edit")],
            ..Default::default()
        })
    }

    /// The message as the game's list has it.
    pub fn message(&self, server: &Server) -> Option<PaperFlex> {
        let listing = Self::game(server)?.runs?.listing()?;
        let own = styled::Styled::read(&server.facts.message);
        let mut shown = styled::Styled::default();
        for (range, look) in own.runs() {
            shown.push(&own.text[range], styled::Look { ink: look.ink.or(styled::Ink::from_hex(&listing.default_color)), ..look });
        }
        let line = |children| PaperText { family: TextFamily::Code, truncate: true, children, colors: listing.colors.clone(), ..Default::default() };
        Some(PaperFlex { children: shown.lines().into_iter().map(|own| line(own).into()).collect(), ..Default::default() })
    }

    pub fn listing_dialog(&self, server: &Server, art: &Art, draft: &Draft) -> Option<Vec<Node>> {
        let listing = Self::game(server)?.runs?.listing()?;
        let has_icon = match draft.icon {
            NewIcon::Stay => !server.facts.icon.is_empty(),
            NewIcon::Remove => false,
            NewIcon::Put(_) => true,
        };
        let src = match draft.icon {
            NewIcon::Stay => art.icon(server),
            NewIcon::Remove => art.of_game(server),
            NewIcon::Put(_) => draft.picture.clone(),
        };
        let button = |key: &str, words: &str, act| PaperButton {
            key: key.into(),
            size: ControlSize::Small,
            variant: PaperButtonVariant::Outline,
            on_click: Action::new(act),
            children: nodes![self.say(words)],
            ..Default::default()
        };
        let mut row = row(
            PaperSpacing::Half,
            nodes![
                PaperAvatar { src, size: AvatarSize::Large, shape: AvatarShape::Square, fallback_icon: "image".into(), ..Default::default() },
                PaperButton { picks: Some(FileKind::File), busy: draft.busy, ..button("choose icon", "listing.chooseIcon", Act::PickIcon) }
            ],
        );
        if has_icon {
            row.children.extend(nodes![PaperButton { variant: PaperButtonVariant::Text, ..button("remove icon", "listing.removeIcon", Act::NoIcon) }]);
        }
        let color = |own: StyledColor| StyledColor { name: self.say(&format!("colors.{}", own.name)), ..own };
        let message = PaperStyledInput {
            key: "message".into(),
            value: draft.message.clone().unwrap_or_else(|| server.facts.message.clone()),
            label: self.say("listing.message"),
            lines: Some(listing.lines),
            max_length: Some(listing.longest),
            colors: listing.colors.into_iter().map(color).collect(),
            default_color: listing.default_color,
            hides: true,
            auto_focus: true,
            on_input: Action::new(Act::Typed),
        };
        let mut children = nodes![row, message];
        if server.live.status != Status::Offline {
            children.extend(nodes![PaperText { preset: PaperTextPreset::Hint, children: self.say("listing.later"), ..Default::default() }]);
        }
        Some(children)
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
