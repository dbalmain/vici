//! Keys as a host reports them, before any interpreter has read them.
//!
//! A [`Key`] is vi's: [`Key::new`] folds the case of a shifted character into
//! the character, `<C-i>` into Tab and `<C-[>` into Esc, because a terminal
//! cannot tell those apart and vi never has. A non-modal interpreter needs
//! what vi throws away — Shift+Left selects where Left moves, and Ctrl+Shift+Z
//! redoes where Ctrl+Z undoes — so the editor's entry point takes an
//! [`InputKey`], which keeps every modifier as reported. Vi reads it using
//! [`Key::new`]. The legacy browser projection is available as [`vi_key`].

use crate::key::{Key, KeyCode, Mods};

/// A key press exactly as the host reported it: no flag dropped, no case
/// changed, no pair folded.
///
/// A character carries the case the host produced, so Shift+Z is
/// `Char('Z')` with [`Mods::SHIFT`]. [`Mods::META`] is the Command, Super or
/// Windows key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct InputKey {
    pub code: KeyCode,
    pub mods: Mods,
}

impl InputKey {
    #[must_use]
    pub const fn new(code: KeyCode, mods: Mods) -> Self {
        Self { code, mods }
    }
}

/// Project `input` the way legacy browser hosts hand keys to vi.
///
/// This is the spelling browser hosts have always handed vi, so the bindings,
/// filters and hooks keyed on it keep working:
///
/// - Ctrl is the only modifier read. Alt and Meta are left out because a
///   browser reports the character they compose, not the base vi's `<M-x>`
///   names.
/// - Shift is read only as Shift+Tab without Ctrl. A shifted character's case
///   already carries it, and vi has no use for a shifted arrow, so Shift+Left
///   is Left.
/// - A character under Ctrl is lowercased: Ctrl+Shift+R is `<C-r>`.
/// - A function key has no vi name and is `None`.
///
/// The result goes through [`Key::new`], so `<C-i>` arrives as Tab and
/// `<C-[>` as Esc; a host that filters keys before vi does so on the spelling
/// before that fold, as `crates/vici/tests/fixtures/input-keys.txt` records.
#[must_use]
pub fn vi_key(input: InputKey) -> Option<Key> {
    let ctrl = input.mods.contains(Mods::CTRL);
    match input.code {
        KeyCode::F(_) => None,
        KeyCode::Tab if input.mods.contains(Mods::SHIFT) && !ctrl => {
            Some(Key::new(KeyCode::Tab, Mods::SHIFT))
        }
        KeyCode::Char(ch) if ctrl => Some(Key::new(KeyCode::Char(lowercase(ch)), Mods::CTRL)),
        KeyCode::Char(ch) => Some(Key::char(ch)),
        code => Some(Key::new(code, if ctrl { Mods::CTRL } else { Mods::NONE })),
    }
}

/// `ch` lowercased, where that is one character; JavaScript's `toLowerCase`
/// can lengthen a few, which no binding names, so those stay as they are.
fn lowercase(ch: char) -> char {
    let mut lower = ch.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(single), None) => single,
        _ => ch,
    }
}
