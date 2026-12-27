//! What each binding does, in words, for a host that shows its keys.
//!
//! The words come from the binding rather than from the key, so a command moved
//! to another key keeps them, and a new command does not compile without some.
//! `tests/fixtures/help.txt` holds JS to the same words.

use crate::command::{
    AwaitChar, Command, InsertAt, Motion, ObjectScope, Operator, Scroll, Target, TextObject,
    VisualKind,
};
use crate::keymap::Binding;

/// What a binding does, and the heading to list it under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Help<'a> {
    /// A short phrase, such as `next word`.
    pub does: &'a str,
    /// The heading, such as `Move`.
    pub group: &'a str,
}

const fn help<'a>(group: &'a str, does: &'a str) -> Help<'a> {
    Help { does, group }
}

impl Binding {
    /// What this binding does, for a list of keys.
    #[must_use]
    pub fn help(&self) -> Help<'_> {
        match self {
            Self::Command(command) => command.help(),
            Self::Operator(operator) => help("Change", operator.does()),
            Self::Motion(motion) => motion.help(),
            Self::ObjectScope(ObjectScope::Inner) => help("Select", "inside a text object"),
            Self::ObjectScope(ObjectScope::Around) => help("Select", "around a text object"),
            Self::Await(awaiting) => awaiting.help(),
            Self::Search { backward: false } => help("Search", "search forward"),
            Self::Search { backward: true } => help("Search", "search backward"),
            Self::Host(host) => help(&host.group, &host.does),
        }
    }
}

impl TextObject {
    /// What this object covers, for a list of the keys after `i` and `a`.
    #[must_use]
    pub fn does(&self) -> String {
        match self {
            Self::Word { big: false } => "word".to_owned(),
            Self::Word { big: true } => "word, counting only spaces as gaps".to_owned(),
            Self::Delimited { open, close } => format!("{open} {close} pair"),
            Self::Quoted(quote) => format!("{quote} {quote} quotes"),
            Self::Paragraph => "paragraph".to_owned(),
        }
    }
}

impl Operator {
    const fn does(self) -> &'static str {
        match self {
            Self::Delete => "delete",
            Self::Change => "change",
            Self::Yank => "copy",
            Self::ShiftRight => "indent",
            Self::ShiftLeft => "unindent",
            Self::Lower => "make lowercase",
            Self::Upper => "make uppercase",
            Self::SwapCase => "swap case",
            Self::Comment => "comment or uncomment",
        }
    }
}

impl Motion {
    const fn help(&self) -> Help<'static> {
        let does = match self {
            Self::Left => "left",
            Self::Right => "right",
            Self::Down => "down",
            Self::Up => "up",
            Self::FirstColumn => "start of the line",
            Self::FirstNonBlank => "first character of the line, after any spaces",
            Self::LastColumn => "end of the line",
            Self::WordForward { big: false } => "next word",
            Self::WordForward { big: true } => "next word, counting only spaces as gaps",
            Self::WordBackward { big: false } => "previous word",
            Self::WordBackward { big: true } => "previous word, counting only spaces as gaps",
            Self::WordEnd { big: false } => "end of the word",
            Self::WordEnd { big: true } => "end of the word, counting only spaces as gaps",
            Self::Paragraph { backward: false } => "next blank line",
            Self::Paragraph { backward: true } => "previous blank line",
            Self::Find(_) => "to a character on the line",
            Self::RepeatFind { reverse: false } => {
                "repeat the last search for a character on the line"
            }
            Self::RepeatFind { reverse: true } => {
                "repeat the last search for a character on the line, the other way"
            }
            Self::GotoRow => "last line, or the line whose number came first",
            Self::GotoFirstRow => "first line, or the line whose number came first",
            Self::MatchPair => "matching bracket or quote",
            Self::ScreenTop => return help("Screen", "top of the screen"),
            Self::ScreenMiddle => return help("Screen", "middle of the screen"),
            Self::ScreenBottom => return help("Screen", "bottom of the screen"),
            Self::Mark { .. } => "to a mark",
            Self::ToOffset { .. } => "to a place in the text",
            Self::Search { .. } => return help("Search", "to a match"),
            Self::SearchWord {
                backward: false,
                whole: true,
            } => return help("Search", "next use of this word"),
            Self::SearchWord {
                backward: true,
                whole: true,
            } => return help("Search", "previous use of this word"),
            Self::SearchWord {
                backward: false,
                whole: false,
            } => return help("Search", "next use of this text"),
            Self::SearchWord {
                backward: true,
                whole: false,
            } => return help("Search", "previous use of this text"),
            Self::RepeatSearch { reverse: false } => return help("Search", "next match"),
            Self::RepeatSearch { reverse: true } => return help("Search", "previous match"),
        };
        help("Move", does)
    }
}

impl AwaitChar {
    const fn help(self) -> Help<'static> {
        match self {
            Self::Find {
                backward: false,
                till: false,
            } => help("Move", "to the next … on the line"),
            Self::Find {
                backward: true,
                till: false,
            } => help("Move", "to the previous … on the line"),
            Self::Find {
                backward: false,
                till: true,
            } => help("Move", "up to the next … on the line"),
            Self::Find {
                backward: true,
                till: true,
            } => help("Move", "back to just after … on the line"),
            Self::ReplaceChar => help("Change", "replace the character with …"),
            Self::RecordMacro => help("Repeat", "record keys as …"),
            Self::PlayMacro => help("Repeat", "play the keys recorded as …"),
            Self::SetMark => help("Move", "mark this place as …"),
            Self::GotoMark { exact: true } => help("Move", "to mark …"),
            Self::GotoMark { exact: false } => help("Move", "to the line of mark …"),
            Self::SurroundTarget => help("Change", "the pair of … around the cursor"),
            Self::SurroundTo(_) => help("Change", "change the pair to …"),
            Self::SurroundSelection => help("Change", "surround with …"),
        }
    }
}

impl InsertAt {
    const fn does(self) -> &'static str {
        match self {
            Self::Cursor => "insert before the cursor",
            Self::After => "insert after the cursor",
            Self::FirstNonBlank => "insert before the line's first character",
            Self::EndOfRow => "insert at the end of the line",
            Self::RowBelow => "insert on a new line below",
            Self::RowAbove => "insert on a new line above",
        }
    }
}

impl Scroll {
    const fn does(self) -> &'static str {
        match self {
            Self::HalfPageDown => "half a page down",
            Self::HalfPageUp => "half a page up",
            Self::PageDown => "page down",
            Self::PageUp => "page up",
            Self::Center => "put this line in the middle",
            Self::Top => "put this line at the top",
            Self::Bottom => "put this line at the bottom",
        }
    }
}

impl Command {
    /// An operator already given its target: only a few are ever bound whole.
    const fn operate_does(operator: Operator, target: &Target) -> &'static str {
        match (operator, target) {
            (Operator::Delete, Target::Motion(Motion::LastColumn)) => {
                "delete to the end of the line"
            }
            (Operator::Change, Target::Motion(Motion::LastColumn)) => {
                "change to the end of the line"
            }
            _ => operator.does(),
        }
    }

    fn help(&self) -> Help<'_> {
        match self {
            Self::Move(motion) => motion.help(),
            Self::Operate { operator, target } => {
                help("Change", Self::operate_does(*operator, target))
            }
            Self::SelectObject { .. } => help("Select", "select a text object"),
            Self::EnterInsert(at) => help("Insert", at.does()),
            Self::EnterReplace => help("Insert", "type over the text"),
            Self::EnterVisual(VisualKind::Char) => help("Select", "select characters"),
            Self::EnterVisual(VisualKind::Line) => help("Select", "select lines"),
            Self::ReselectVisual => help("Select", "select the last selection again"),
            Self::EnterNormal => help("Modes", "cancel, or back to normal mode"),
            Self::AbortInsert => help(
                "Modes",
                "back to normal mode, leaving a count's repeats out",
            ),
            Self::DeleteChar { before: false } => help("Change", "delete the character"),
            Self::DeleteChar { before: true } | Self::DeleteBack => {
                help("Change", "delete the character before")
            }
            Self::ReplaceChar(_) => help("Change", "replace the character"),
            Self::ChangeSurround { .. } => help("Change", "change the pair around the cursor"),
            Self::DeleteSurround(_) => help("Change", "delete the pair around the cursor"),
            Self::SurroundSelection(_) => help("Change", "surround the selection"),
            Self::JoinRows => help("Change", "join the next line to this one"),
            Self::JoinSelection => help("Change", "join the selected lines"),
            Self::Put { before: false } => help("Change", "paste after the cursor"),
            Self::Put { before: true } => help("Change", "paste before the cursor"),
            Self::SwapCase => help("Change", "swap the character's case"),
            Self::Undo => help("Repeat", "undo"),
            Self::Redo => help("Repeat", "redo"),
            Self::Repeat => help("Repeat", "repeat the last change"),
            Self::RecordMacro(_) => help("Repeat", "record keys"),
            Self::PlayMacro(_) => help("Repeat", "play recorded keys"),
            Self::SetMark(_) => help("Move", "mark this place"),
            Self::JumpBack => help("Move", "back to where you jumped from"),
            Self::JumpForward => help("Move", "forward to where you jumped back from"),
            Self::Scroll(scroll) => help("Screen", scroll.does()),
            Self::CommandPrompt => help("Commands", "type a command"),
            Self::InsertText('\t') => help("Insert", "a tab"),
            Self::InsertText(_) => help("Insert", "a character"),
            Self::InsertNewline => help("Insert", "a new line"),
            Self::DeleteWordBack => help("Change", "delete the word before"),
            Self::DeleteLineBack => help("Change", "delete back to the start of the line"),
            // The keymap holds a host's words in its binding, beside the id.
            Self::Host(id) => help("Commands", id),
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::{Keymap, Layer, render};

    /// Every default binding and its words, as `help.txt` pins them for JS.
    #[test]
    fn the_default_keys_read_as_the_fixture_says() {
        let map = Keymap::vim();
        let mut lines = Vec::new();
        for (name, layer) in [
            ("normal", Layer::Normal),
            ("operator", Layer::Operator),
            ("visual", Layer::Visual),
            ("insert", Layer::Insert),
        ] {
            for (keys, binding) in map.entries(layer) {
                let help = binding.help();
                lines.push(format!(
                    "{name} {} | {} | {}",
                    render(&keys),
                    help.group,
                    help.does
                ));
            }
        }
        for (key, object) in map.objects() {
            lines.push(format!("object {key} | {}", object.does()));
        }
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/help.txt");
        let found = lines.join("\n") + "\n";
        if std::env::var_os("UPDATE_HELP").is_some() {
            std::fs::write(path, &found).expect("the fixture is writable");
        }
        let expected = std::fs::read_to_string(path).unwrap_or_default();
        assert_eq!(
            found, expected,
            "UPDATE_HELP=1 cargo test -p vici help rewrites it"
        );
    }
}
