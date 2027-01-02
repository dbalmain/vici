//! What each binding does, in words, for a host that shows its keys.
//!
//! The words come from the binding rather than from the key, so a command moved
//! to another key keeps them, and a new command does not compile without some.
//! `tests/fixtures/help.txt` holds JS to the same words.

use crate::command::{
    AwaitChar, Command, InsertAt, Motion, ObjectScope, Operator, Scroll, Target, TextObject,
    VisualKind,
};
use crate::input_key::InputKey;
use crate::keymap::Binding;
use crate::plain::PlainOp;

/// What a binding does, and the heading to list it under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Help<'a> {
    /// A short phrase, such as `next word`.
    pub does: &'a str,
    /// The heading, such as `Move`.
    pub group: &'a str,
}

/// One of [`crate::Plain`]'s key bindings with what it does and the heading to
/// list it under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlainKeyHelp {
    /// The key press that runs this action.
    pub key: InputKey,
    /// What it does and the heading to list it under.
    pub help: Help<'static>,
    /// Whether holding Shift with this key extends the selection.
    pub extends: bool,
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

impl PlainOp {
    /// What this operation does, for a list of keys, or `None` for
    /// host-driven operations that have no key binding of their own.
    #[must_use]
    pub const fn help(&self) -> Option<Help<'static>> {
        let entry = match self {
            Self::MoveLeft { .. } => help("Move", "left"),
            Self::MoveRight { .. } => help("Move", "right"),
            Self::MoveUp { .. } => help("Move", "up"),
            Self::MoveDown { .. } => help("Move", "down"),
            Self::MoveWordLeft { .. } => help("Move", "previous word"),
            Self::MoveWordRight { .. } => help("Move", "next word"),
            Self::MoveRowStart { .. } => help("Move", "start of the line"),
            Self::MoveRowEnd { .. } => help("Move", "end of the line"),
            Self::MoveDocStart { .. } => help("Move", "start of the text"),
            Self::MoveDocEnd { .. } => help("Move", "end of the text"),
            Self::PageUp { .. } => help("Move", "page up"),
            Self::PageDown { .. } => help("Move", "page down"),
            Self::SelectAll => help("Select", "select all"),
            Self::DeleteBack => help("Change", "delete the character before"),
            Self::DeleteForward => help("Change", "delete the character"),
            Self::DeleteWordBack => help("Change", "delete the word before"),
            Self::DeleteWordForward => help("Change", "delete the word after"),
            Self::Indent => help("Change", "indent the selected lines"),
            Self::Dedent => help("Change", "unindent the selected lines"),
            Self::InsertNewline => help("Insert", "a new line"),
            Self::Undo => help("Repeat", "undo"),
            Self::Redo => help("Repeat", "redo"),
            Self::Select { .. }
            | Self::InsertText(_)
            | Self::CommitText(_)
            | Self::Cut
            | Self::BreakGroup => return None,
        };
        Some(entry)
    }
}

/// [`crate::Plain`]'s key bindings and what each does, in display order.
#[must_use]
pub fn plain_help() -> Vec<PlainKeyHelp> {
    crate::plain::bindings()
        .iter()
        .map(|spec| PlainKeyHelp {
            key: spec.key,
            help: spec
                .op(false)
                .help()
                .expect("every bound Plain op has help"),
            extends: spec.extends(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use crate::{
        Editor, InputKey, KeyCode, Keymap, Layer, Mods, PlainOp, Viewport, plain_help, render,
    };

    fn render_input_key(key: InputKey) -> String {
        let mut out = String::new();
        if key.mods.contains(Mods::CTRL) {
            out.push_str("Ctrl-");
        }
        if key.mods.contains(Mods::META) {
            out.push_str("Meta-");
        }
        if key.mods.contains(Mods::ALT) {
            out.push_str("Alt-");
        }
        if key.mods.contains(Mods::SHIFT) {
            out.push_str("Shift-");
        }
        match key.code {
            KeyCode::Char(ch) => out.push(ch),
            KeyCode::Esc => out.push_str("Esc"),
            KeyCode::Enter => out.push_str("Enter"),
            KeyCode::Tab => out.push_str("Tab"),
            KeyCode::Backspace => out.push_str("Backspace"),
            KeyCode::Delete => out.push_str("Delete"),
            KeyCode::Insert => out.push_str("Insert"),
            KeyCode::Left => out.push_str("Left"),
            KeyCode::Right => out.push_str("Right"),
            KeyCode::Up => out.push_str("Up"),
            KeyCode::Down => out.push_str("Down"),
            KeyCode::Home => out.push_str("Home"),
            KeyCode::End => out.push_str("End"),
            KeyCode::PageUp => out.push_str("PageUp"),
            KeyCode::PageDown => out.push_str("PageDown"),
            KeyCode::F(n) => {
                use core::fmt::Write as _;
                let _ = write!(out, "F{n}");
            }
        }
        out
    }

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
        for entry in plain_help() {
            let suffix = if entry.extends { " | extends" } else { "" };
            lines.push(format!(
                "plain {} | {} | {}{suffix}",
                render_input_key(entry.key),
                entry.help.group,
                entry.help.does
            ));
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

    fn assert_plain_action(entry: crate::PlainKeyHelp) {
        let mut ed = Editor::plain("  r0\n  r1\n  r2\n  three four\n  r4\n  r5");
        ed.set_viewport(Viewport {
            top_row: 0,
            height: 4,
        });
        // Row 3: "  thr|ee four" (row starts at byte 15)
        ed.jump_to(20);
        let select_row3 = |ed: &mut Editor<crate::Plain>| {
            ed.perform(PlainOp::Select {
                anchor: 15,
                cursor: 27,
            });
        };
        match entry.help.does {
            "indent the selected lines" => {
                select_row3(&mut ed);
                ed.handle_input(entry.key);
                assert!(ed.buffer().to_string().contains("\n      three four\n"));
                return;
            }
            "unindent the selected lines" => {
                select_row3(&mut ed);
                ed.handle_input(entry.key);
                assert!(ed.buffer().to_string().contains("\nthree four\n"));
                return;
            }
            "undo" => {
                ed.perform(PlainOp::InsertText("X".into()));
                ed.handle_input(entry.key);
                assert!(!ed.buffer().to_string().contains('X'));
                return;
            }
            "redo" => {
                ed.perform(PlainOp::InsertText("X".into()));
                ed.perform(PlainOp::Undo);
                ed.handle_input(entry.key);
                assert!(ed.buffer().to_string().contains('X'));
                return;
            }
            _ => {}
        }
        ed.handle_input(entry.key);
        match entry.help.does {
            "left" => assert_eq!(ed.cursor(), 19),
            "right" => assert_eq!(ed.cursor(), 21),
            "up" => assert_eq!(ed.cursor_point().row, 2),
            "down" => assert_eq!(ed.cursor_point().row, 4),
            "previous word" => assert_eq!(ed.cursor(), 17),
            "next word" => assert_eq!(ed.cursor(), 22),
            "start of the line" => assert_eq!(ed.cursor(), 15),
            "end of the line" => assert_eq!(ed.cursor(), 27),
            "start of the text" => assert_eq!(ed.cursor(), 0),
            "end of the text" => assert_eq!(ed.cursor(), ed.buffer().len_bytes()),
            "page up" => assert_eq!(ed.cursor_point().row, 1),
            "page down" => assert_eq!(ed.cursor_point().row, 5),
            "select all" => assert_eq!(ed.selection(), Some(0..ed.buffer().len_bytes())),
            "delete the character before" => {
                assert!(ed.buffer().to_string().contains("\n  thee four\n"));
            }
            "delete the character" => {
                assert!(ed.buffer().to_string().contains("\n  thre four\n"));
            }
            "delete the word before" => {
                assert!(ed.buffer().to_string().contains("\n  ee four\n"));
            }
            "delete the word after" => {
                assert!(ed.buffer().to_string().contains("\n  thr four\n"));
            }
            "a new line" => {
                assert!(ed.buffer().to_string().contains("\n  thr\n  ee four\n"));
            }
            other => panic!("untested Plain help description: {other}"),
        }
    }

    #[test]
    fn plain_help_keys_are_claimed_and_match_their_words() {
        let entries = plain_help();
        assert!(!entries.is_empty());
        for entry in entries {
            let mut ed = Editor::plain("one two\nthree four\nfive six");
            ed.set_viewport(Viewport {
                top_row: 0,
                height: 3,
            });
            ed.jump_to(11);
            if entry.key.code == KeyCode::Tab {
                assert!(
                    !ed.claims_key(entry.key),
                    "{:?} must not be claimed without selection",
                    entry.key
                );
                ed.perform(PlainOp::Select {
                    anchor: 8,
                    cursor: 13,
                });
            }
            assert!(ed.claims_key(entry.key), "{:?} must be claimed", entry.key);
            if entry.extends {
                let shifted = InputKey::new(entry.key.code, entry.key.mods | Mods::SHIFT);
                assert!(
                    ed.claims_key(shifted),
                    "{:?} with Shift must be claimed",
                    entry.key
                );
                ed.handle_input(shifted);
                assert!(
                    ed.selection().is_some(),
                    "{:?} with Shift must select",
                    entry.key
                );
            }
            assert_plain_action(entry);
        }
    }

    #[test]
    fn every_claimed_plain_key_is_listed_in_plain_help() {
        let entries = plain_help();
        let mut codes = vec![
            KeyCode::Esc,
            KeyCode::Enter,
            KeyCode::Tab,
            KeyCode::Backspace,
            KeyCode::Delete,
            KeyCode::Insert,
            KeyCode::Left,
            KeyCode::Right,
            KeyCode::Up,
            KeyCode::Down,
            KeyCode::Home,
            KeyCode::End,
            KeyCode::PageUp,
            KeyCode::PageDown,
            KeyCode::F(1),
            KeyCode::F(12),
            KeyCode::Char(' '),
            KeyCode::Char('0'),
            KeyCode::Char('\x01'),
            KeyCode::Char('é'),
        ];
        for ch in 'a'..='z' {
            codes.push(KeyCode::Char(ch));
            codes.push(KeyCode::Char(ch.to_ascii_uppercase()));
        }
        let all_mods = [Mods::CTRL, Mods::ALT, Mods::SHIFT, Mods::META];
        for selected in [false, true] {
            let mut ed = Editor::plain("abc");
            if selected {
                ed.perform(PlainOp::SelectAll);
            }
            for &code in &codes {
                for bits in 0u8..16 {
                    let mut mods = Mods::NONE;
                    for (i, &flag) in all_mods.iter().enumerate() {
                        if bits & (1 << i) != 0 {
                            mods = mods | flag;
                        }
                    }
                    let key = InputKey::new(code, mods);
                    if !ed.claims_key(key) {
                        continue;
                    }
                    if let KeyCode::Char(ch) = code
                        && !mods.contains(Mods::CTRL)
                        && !mods.contains(Mods::META)
                        && !mods.contains(Mods::ALT)
                        && !ch.is_control()
                    {
                        continue;
                    }
                    let normalized = InputKey::new(
                        match code {
                            KeyCode::Char(ch) => KeyCode::Char(ch.to_ascii_lowercase()),
                            other => other,
                        },
                        mods,
                    );
                    let listed = entries.iter().any(|entry| {
                        entry.key == normalized
                            || (entry.extends
                                && entry.key.code == normalized.code
                                && (entry.key.mods | Mods::SHIFT) == normalized.mods)
                            || (entry.key.code == KeyCode::Enter
                                && normalized == InputKey::new(KeyCode::Enter, Mods::SHIFT))
                    });
                    assert!(
                        listed,
                        "claimed Plain key {key:?} (selected={selected}) is missing from plain_help()"
                    );
                }
            }
        }
    }
}
