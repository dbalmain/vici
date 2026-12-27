//! The `editor.vici` contract.
//!
//! A case is a buffer, a key script, and optional host settings. Running one
//! produces the snapshot block `editor_cases` pins.
//!
//! After the first `keys` line, further `keys`, `apply` and `diff` lines run
//! in order. `apply` hands the editor outside edits, as a formatter would:
//!
//! ```text
//! apply 1..1=\s;2..2=\s
//! apply join after=0 0..3=SELECT
//! ```
//!
//! Edits are `from..to=text`, separated by `;`, with `text` escaped like a
//! `text` line (so it cannot hold a `;`); `\s` is a space, for one that would
//! otherwise end the line, and `\u{feff}` is a character by its hex code point,
//! for one that would be invisible. Leading `join` and `after=N` words set
//! [`ApplyOptions`] (`after` is `cursor_after`). A refused batch shows as a
//! `refused:` line among the effects.
//!
//! `diff text` applies [`edits_between`] the buffer and `text`, escaped like a
//! `text` line: a formatter that answers with the whole document.
//!
//! The runner is the host of the `:` prompt: once the keys open one, it collects
//! the keys up to `<CR>` as the line, and offers it to [`Editor::substitute`].
//! What came of it shows among the effects.
//!
//! Rust and JS both consume this format; a fuzzer that finds drift should emit
//! another case, not a one-off assert.

use std::collections::BTreeSet;
use std::fmt::Write;

use crate::{
    ApplyOptions, Binding, EditError, Editor, Effect, HostCommand, Indent, InputKey, KeyCode,
    Layer, Mods, ParseError, Plain, PlainOp, Substituted, TextEdit, Viewport, edits_between, keys,
    render,
};

#[derive(Default, Clone, Debug)]
pub struct Settings {
    pub viewport: Option<Viewport>,
    pub indent: Option<Indent>,
    /// What starts a line comment, for `gc`.
    pub comment: Option<String>,
    /// Host commands: the layer, the keys and the id of each.
    pub binds: Vec<(Layer, String, String)>,
}

#[derive(Clone, Debug)]
pub struct Case {
    pub name: String,
    pub text: String,
    pub keys: String,
    /// Steps after `keys`, in order.
    pub then: Vec<Step>,
    pub settings: Settings,
}

/// A step after a case's first key script.
#[derive(Clone, Debug)]
pub enum Step {
    Keys(String),
    Apply(Vec<TextEdit>, ApplyOptions),
    /// Apply the edits between the buffer and this text.
    Diff(String),
    /// Replace the whole buffer via [`Editor::set_text`].
    SetText(String),
}

/// Parse the `editor.vici` grammar. Panics on a malformed fixture — that is a
/// contract-authoring error, not a runtime one.
#[must_use]
pub fn parse_cases(fixture: &str) -> Vec<Case> {
    let mut cases = Vec::new();
    let mut names = BTreeSet::new();
    for chunk in fixture.split("\n---\n") {
        let lines: Vec<_> = chunk
            .lines()
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .collect();
        if lines.is_empty() {
            continue;
        }
        let name = lines[0]
            .strip_prefix("case ")
            .filter(|name| valid_name(name))
            .unwrap_or_else(|| panic!("<unknown>: case must be first and kebab-case"));
        let mut text = None;
        let mut keys = None;
        let mut settings = None;
        let mut then = Vec::new();
        for line in &lines[1..] {
            if let Some(value) = line.strip_prefix("text") {
                assert!(
                    value.is_empty() || value.starts_with(' '),
                    "{name}: malformed text"
                );
                assert!(text.is_none(), "{name}: duplicate text");
                text = Some(unescape(value.strip_prefix(' ').unwrap_or_default(), name));
            } else if let Some(value) = line.strip_prefix("keys ") {
                if keys.is_none() {
                    keys = Some(value.to_owned());
                } else {
                    then.push(Step::Keys(value.to_owned()));
                }
            } else if let Some(value) = line.strip_prefix("apply") {
                assert!(keys.is_some(), "{name}: apply before keys");
                then.push(parse_apply(value, name));
            } else if let Some(value) = line.strip_prefix("diff") {
                assert!(keys.is_some(), "{name}: diff before keys");
                assert!(
                    value.is_empty() || value.starts_with(' '),
                    "{name}: malformed diff"
                );
                then.push(Step::Diff(unescape(
                    value.strip_prefix(' ').unwrap_or_default(),
                    name,
                )));
            } else if let Some(value) = line.strip_prefix("set-text") {
                assert!(keys.is_some(), "{name}: set-text before keys");
                assert!(
                    value.is_empty() || value.starts_with(' '),
                    "{name}: malformed set-text"
                );
                then.push(Step::SetText(unescape(
                    value.strip_prefix(' ').unwrap_or_default(),
                    name,
                )));
            } else if let Some(value) = line.strip_prefix("with ") {
                assert!(settings.is_none(), "{name}: duplicate with");
                settings = Some(parse_settings(value, name));
            } else {
                panic!("{name}: unknown fixture prefix: {line}");
            }
        }
        assert!(text.is_some(), "{name}: missing text");
        assert!(keys.is_some(), "{name}: missing keys");
        assert!(names.insert(name), "{name}: duplicate case name");
        cases.push(Case {
            name: name.to_owned(),
            text: text.unwrap_or_default(),
            keys: keys.unwrap_or_default(),
            then,
            settings: settings.unwrap_or_default(),
        });
    }
    assert!(!cases.is_empty(), "<unknown>: fixture has no cases");
    cases
}

#[must_use]
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

#[must_use]
pub fn unescape(value: &str, name: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('r') => out.push('\r'),
            Some('t') => out.push('\t'),
            Some('s') => out.push(' '),
            Some('\\') => out.push('\\'),
            Some('u') => {
                let rest = chars.as_str();
                let code = rest
                    .strip_prefix('{')
                    .and_then(|rest| rest.split_once('}'))
                    .filter(|(hex, _)| {
                        !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
                    })
                    .and_then(|(hex, _)| u32::from_str_radix(hex, 16).ok())
                    .and_then(char::from_u32)
                    .unwrap_or_else(|| panic!("{name}: malformed \\u{{…}} escape"));
                out.push(code);
                let close = rest.find('}').expect("checked above");
                chars = rest[close + 1..].chars();
            }
            Some(other) => panic!("{name}: unsupported escape \\{other}"),
            None => panic!("{name}: unsupported trailing backslash"),
        }
    }
    out
}

/// `[join] [after=N] from..to=text;from..to=text`, after the `apply` prefix.
#[must_use]
pub fn parse_apply(value: &str, name: &str) -> Step {
    let mut options = ApplyOptions::default();
    let mut rest = value.strip_prefix(' ').unwrap_or_else(|| {
        assert!(value.is_empty(), "{name}: malformed apply");
        value
    });
    loop {
        let (word, tail) = rest.split_once(' ').unwrap_or((rest, ""));
        if word == "join" {
            options = options.join_insert();
        } else if let Some(index) = word.strip_prefix("after=") {
            options = options.cursor_after(number(index, name));
        } else {
            break;
        }
        rest = tail;
    }
    let edits = if rest.is_empty() {
        Vec::new()
    } else {
        rest.split(';')
            .map(|edit| {
                let (range, text) = edit
                    .split_once('=')
                    .unwrap_or_else(|| panic!("{name}: edit needs from..to=text: {edit}"));
                let (from, to) = range
                    .split_once("..")
                    .unwrap_or_else(|| panic!("{name}: edit needs from..to=text: {edit}"));
                TextEdit::new(number(from, name)..number(to, name), unescape(text, name))
            })
            .collect()
    };
    Step::Apply(edits, options)
}

/// Settings are space-separated, their values comma-separated:
/// `with viewport=0,6 indent=4,8,spaces`. `bind=normal:gra:fix` binds keys to
/// a host command, and may be given more than once. `comment=#` is what `gc`
/// writes.
#[must_use]
pub fn parse_settings(value: &str, name: &str) -> Settings {
    let mut settings = Settings::default();
    for setting in value.split_whitespace() {
        let (key, values) = setting
            .split_once('=')
            .unwrap_or_else(|| panic!("{name}: setting needs a value: {setting}"));
        if key == "bind" {
            settings.binds.push(parse_bind(values, name));
            continue;
        }
        match (key, values.split(',').collect::<Vec<_>>().as_slice()) {
            ("viewport", [top_row, height]) => {
                assert!(settings.viewport.is_none(), "{name}: duplicate viewport");
                settings.viewport = Some(Viewport {
                    top_row: number(top_row, name),
                    height: number(height, name),
                });
            }
            ("indent", [shift_width, tab_width, kind]) => {
                assert!(settings.indent.is_none(), "{name}: duplicate indent");
                settings.indent = Some(
                    Indent {
                        shift_width: number(shift_width, name),
                        tab_width: number(tab_width, name),
                        use_tabs: match *kind {
                            "tabs" => true,
                            "spaces" => false,
                            other => panic!("{name}: indent wants tabs or spaces, got {other}"),
                        },
                    }
                    .checked()
                    .unwrap_or_else(|error| panic!("{name}: {error}")),
                );
            }
            ("comment", [marker]) => {
                assert!(settings.comment.is_none(), "{name}: duplicate comment");
                settings.comment = Some((*marker).to_owned());
            }
            _ => panic!("{name}: unsupported setting {setting}"),
        }
    }
    settings
}

/// `layer:keys:id`. The keys may hold a `:`, and the id may not.
fn parse_bind(value: &str, name: &str) -> (Layer, String, String) {
    let (layer, keys, id) = value
        .split_once(':')
        .and_then(|(layer, rest)| rest.rsplit_once(':').map(|(keys, id)| (layer, keys, id)))
        .unwrap_or_else(|| panic!("{name}: bind needs layer:keys:id: {value}"));
    let layer = match layer {
        "normal" => Layer::Normal,
        "operator" => Layer::Operator,
        "visual" => Layer::Visual,
        "insert" => Layer::Insert,
        _ => panic!("{name}: no such layer: {layer}"),
    };
    (layer, keys.to_owned(), id.to_owned())
}

fn number(value: &str, name: &str) -> usize {
    value
        .parse()
        .unwrap_or_else(|_| panic!("{name}: invalid setting number {value}"))
}

/// The host's half of the `:` prompt.
#[derive(Default)]
struct Host {
    prompt: Option<String>,
}

impl Host {
    fn type_keys(&mut self, editor: &mut Editor, spec: &str) -> Result<Vec<String>, ParseError> {
        let mut events = Vec::new();
        for key in keys(spec)? {
            let Some(mut line) = self.prompt.take() else {
                for effect in editor.handle_key(key) {
                    if let Effect::CommandPrompt { text } = effect {
                        self.prompt = Some(text.to_owned());
                    }
                    events.push(render_effect(&effect));
                }
                continue;
            };
            match key.code {
                // With a modifier it is some other key, which this host has no use for.
                _ if !key.mods.is_empty() => self.prompt = Some(line),
                KeyCode::Enter => events.extend(render_substitution(editor.substitute(&line))),
                KeyCode::Esc => {}
                KeyCode::Backspace => {
                    if line.pop().is_some() {
                        self.prompt = Some(line);
                    }
                }
                _ => {
                    line.extend(key.as_text());
                    self.prompt = Some(line);
                }
            }
        }
        Ok(events)
    }
}

fn render_substitution(outcome: Option<Result<Substituted, String>>) -> Vec<String> {
    match outcome {
        None => vec!["not a substitution".to_owned()],
        // Why a pattern is invalid is worded by each engine's own regexes.
        Some(Err(message)) if message.starts_with("invalid pattern") => {
            vec!["invalid pattern".to_owned()]
        }
        Some(Err(message)) => vec![format!("error: {message}")],
        Some(Ok(done)) => {
            let mut events: Vec<_> = done.effects.iter().map(render_effect).collect();
            events.push(format!("substituted {} on {} rows", done.count, done.rows));
            events
        }
    }
}

/// Drive the editor and return one snapshot block, including the trailing
/// blank line that separates cases.
pub fn run_case(case: &Case) -> Result<String, ParseError> {
    let mut editor = Editor::from_text(&case.text);
    if let Some(viewport) = case.settings.viewport {
        editor.set_viewport(viewport);
    }
    if let Some(indent) = case.settings.indent {
        editor
            .set_indent(indent)
            .expect("parse_settings checked the indent");
    }
    editor
        .set_line_comment(case.settings.comment.as_deref())
        .unwrap_or_else(|error| panic!("{}: {error}", case.name));
    for (layer, spec, id) in &case.settings.binds {
        let command = HostCommand {
            id: id.clone(),
            does: id.clone(),
            group: "Host".to_owned(),
        };
        editor
            .keymap_mut()
            .bind(*layer, &keys(spec)?, Binding::Host(command));
    }
    let mut host = Host::default();
    let mut events = host.type_keys(&mut editor, &case.keys)?;
    for step in &case.then {
        match step {
            Step::Keys(keys) => events.extend(host.type_keys(&mut editor, keys)?),
            Step::Apply(edits, options) => match editor.apply_edits(edits, *options) {
                Ok(effects) => events.extend(effects.iter().map(render_effect)),
                Err(error) => events.push(render_refusal(&error)),
            },
            Step::Diff(text) => {
                let edits = edits_between(&editor.buffer().to_string(), text);
                let effects = editor
                    .apply_edits(&edits, ApplyOptions::default())
                    .expect("edits_between yields edits that apply");
                events.extend(effects.iter().map(render_effect));
            }
            Step::SetText(text) => {
                let edit = editor.set_text(text);
                events.push(render_effect(&Effect::Edit(edit)));
            }
        }
    }
    let mut snapshot = String::new();
    render_case(&mut snapshot, &case.name, &editor, &events);
    Ok(snapshot)
}

/// `events` are the case's effects already rendered, with any refusals among them.
pub fn render_case(snapshot: &mut String, name: &str, editor: &Editor, events: &[String]) {
    let selection = editor.selection().map_or_else(
        || "-".to_owned(),
        |range| format!("{}..{}", range.start, range.end),
    );
    let register_kind = if editor.register().linewise {
        "line"
    } else {
        "char"
    };
    let recording = editor
        .recording()
        .map_or_else(|| "-".to_owned(), |name| name.to_string());
    let point = editor.cursor_point();
    let history = editor.document().history();
    // The automatic marks are as much state as the named ones; leaving them out
    // would mean a regression in `'[`/`']` never showed up in a case block.
    let marks: Vec<_> = ('a'..='z')
        .chain(['<', '>', '[', ']', '^'])
        .filter_map(|name| editor.mark(name).map(|offset| format!("{name}:{offset}")))
        .collect();
    let marks = if marks.is_empty() {
        "[]".to_owned()
    } else {
        format!("[{}]", marks.join(", "))
    };
    write!(
        snapshot,
        "== {name} ==\n\
         text: {text:?}\n\
         cursor: {cursor} @ {row}:{col}\n\
         mode: {mode:?}; selection: {selection}\n\
         register: {register_kind} {register:?}\n\
         history: undo={undo} redo={redo}\n\
         jumps: {jumps:?}\n\
         marks: {marks}\n\
         pending: {pending:?}; last-change: {last_change:?}; recording: {recording}\n\
         effects:\n",
        text = editor.buffer().to_string(),
        cursor = editor.cursor(),
        row = point.row,
        col = point.col,
        mode = editor.mode(),
        register = editor.register().text,
        undo = history.undo_depth(),
        redo = history.redo_depth(),
        jumps = editor.jumps(),
        pending = render(editor.pending_keys()),
        last_change = render(editor.last_change()),
    )
    .expect("writing to a String cannot fail");
    for event in events {
        snapshot.push_str("  ");
        snapshot.push_str(event);
        snapshot.push('\n');
    }
    snapshot.push('\n');
}

#[must_use]
pub fn render_effect(effect: &Effect) -> String {
    match effect {
        Effect::Edit(edit) => format!(
            "edit {}..{} -> {}; ({},{})..({},{}) -> ({},{})",
            edit.start_byte,
            edit.old_end_byte,
            edit.new_end_byte,
            edit.start_point.row,
            edit.start_point.col,
            edit.old_end_point.row,
            edit.old_end_point.col,
            edit.new_end_point.row,
            edit.new_end_point.col
        ),
        Effect::ModeChanged(mode) => format!("mode {mode:?}"),
        Effect::Scroll(scroll) => format!("scroll {scroll:?}"),
        Effect::CommandPrompt { text } => format!("command prompt :{text}"),
        // Each engine words a syntax error its own way.
        Effect::SearchFailed(message) if message.starts_with("invalid pattern") => {
            "invalid pattern".to_owned()
        }
        Effect::SearchFailed(message) => message.clone(),
        Effect::Host { id, count: None } => format!("host {id}"),
        Effect::Host {
            id,
            count: Some(count),
        } => format!("host {id} x{count}"),
        Effect::Bell => "bell".to_owned(),
        Effect::RecordingStarted(register) => format!("recording @{register}"),
        Effect::RecordingStopped(register) => format!("recorded @{register}"),
    }
}

#[must_use]
pub fn render_refusal(error: &EditError) -> String {
    format!("refused: {error}")
}

/// Escape a buffer so it can sit on a `text` line in `editor.vici`.
#[must_use]
pub fn escape_text(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        match ch {
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\\' => out.push_str("\\\\"),
            other => out.push(other),
        }
    }
    out
}

/// Write a case back in the fixture grammar so a fuzzer hit can be pasted in.
#[must_use]
pub fn format_case(case: &Case) -> String {
    let mut out = format!(
        "case {}\ntext {}\nkeys {}",
        case.name,
        escape_text(&case.text),
        case.keys
    );
    let mut settings = Vec::new();
    if let Some(viewport) = case.settings.viewport {
        settings.push(format!("viewport={},{}", viewport.top_row, viewport.height));
    }
    if let Some(indent) = case.settings.indent {
        settings.push(format!(
            "indent={},{},{}",
            indent.shift_width,
            indent.tab_width,
            if indent.use_tabs { "tabs" } else { "spaces" }
        ));
    }
    if let Some(marker) = &case.settings.comment {
        settings.push(format!("comment={marker}"));
    }
    if !settings.is_empty() {
        write!(out, "\nwith {}", settings.join(" ")).expect("writing to a String cannot fail");
    }
    for step in &case.then {
        match step {
            Step::Keys(keys) => write!(out, "\nkeys {keys}"),
            Step::Diff(text) => write!(out, "\ndiff {}", escape_text(text)),
            Step::SetText(text) => write!(out, "\nset-text {}", escape_text(text)),
            Step::Apply(edits, options) => {
                out.push_str("\napply");
                if options.join_insert {
                    out.push_str(" join");
                }
                if let Some(index) = options.cursor_after {
                    write!(out, " after={index}").expect("writing to a String cannot fail");
                }
                let edits: Vec<_> = edits
                    .iter()
                    .map(|edit| {
                        format!(
                            "{}..{}={}",
                            edit.range.start,
                            edit.range.end,
                            escape_text(&edit.text)
                        )
                    })
                    .collect();
                if edits.is_empty() {
                    Ok(())
                } else {
                    write!(out, " {}", edits.join(";"))
                }
            }
        }
        .expect("writing to a String cannot fail");
    }
    out.push('\n');
    out
}

// ---------------------------------------------------------------------------
// Plain fixtures (`plain.vici`)
// ---------------------------------------------------------------------------

/// A test case in `plain.vici`, driving [`Plain`] directly through its
/// primitives and host operations.
#[derive(Clone, Debug)]
pub struct PlainCase {
    pub name: String,
    pub text: String,
    pub steps: Vec<PlainStep>,
    pub settings: Settings,
}

/// One step of a [`PlainCase`].
#[derive(Clone, Debug)]
pub enum PlainStep {
    Op(PlainOp, usize),
    Key(InputKey, bool),
    ArmIdle,
    Idle,
    Apply(Vec<TextEdit>, ApplyOptions),
    Diff(String),
    Jump(usize),
    SetText(String),
}

/// Parse the `plain.vici` grammar. Requires an `input plain` directive (at the
/// top of the file or in each case). `key` and `pass` assert a claimed or
/// unclaimed key, with modifier words before the key name or character.
/// `arm-idle` remembers the current group and `idle` fires that request.
#[must_use]
pub fn parse_plain_cases(fixture: &str) -> Vec<PlainCase> {
    let mut cases = Vec::new();
    let mut names = BTreeSet::new();
    let mut file_input_plain = false;
    for chunk in fixture.split("\n---\n") {
        let mut lines: Vec<_> = chunk
            .lines()
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .collect();
        if lines.is_empty() {
            continue;
        }
        if lines[0] == "input plain" {
            file_input_plain = true;
            lines.remove(0);
            if lines.is_empty() {
                continue;
            }
        }
        let name = lines[0]
            .strip_prefix("case ")
            .filter(|name| valid_name(name))
            .unwrap_or_else(|| panic!("<unknown>: case must be first and kebab-case"));
        let mut has_input = file_input_plain;
        let mut text = None;
        let mut settings = None;
        let mut steps = Vec::new();
        for line in &lines[1..] {
            if *line == "input plain" {
                has_input = true;
            } else if let Some(value) = line.strip_prefix("text") {
                assert!(
                    value.is_empty() || value.starts_with(' '),
                    "{name}: malformed text"
                );
                assert!(text.is_none(), "{name}: duplicate text");
                text = Some(unescape(value.strip_prefix(' ').unwrap_or_default(), name));
            } else if let Some(value) = line.strip_prefix("with ") {
                assert!(settings.is_none(), "{name}: duplicate with");
                settings = Some(parse_settings(value, name));
            } else if *line == "break" {
                steps.push(PlainStep::Op(PlainOp::BreakGroup, 1));
            } else if *line == "arm-idle" {
                steps.push(PlainStep::ArmIdle);
            } else if *line == "idle" {
                steps.push(PlainStep::Idle);
            } else if let Some(value) = line.strip_prefix("key ") {
                steps.push(PlainStep::Key(parse_plain_key(value, name), true));
            } else if let Some(value) = line.strip_prefix("pass ") {
                steps.push(PlainStep::Key(parse_plain_key(value, name), false));
            } else if let Some(value) = line.strip_prefix("do ") {
                steps.push(parse_plain_do(value, name));
            } else if let Some(value) = line.strip_prefix("apply") {
                steps.push(match parse_apply(value, name) {
                    Step::Apply(edits, options) => PlainStep::Apply(edits, options),
                    _ => unreachable!(),
                });
            } else if let Some(value) = line.strip_prefix("diff") {
                assert!(
                    value.is_empty() || value.starts_with(' '),
                    "{name}: malformed diff"
                );
                steps.push(PlainStep::Diff(unescape(
                    value.strip_prefix(' ').unwrap_or_default(),
                    name,
                )));
            } else if let Some(value) = line.strip_prefix("jump ") {
                steps.push(PlainStep::Jump(number(value, name)));
            } else if let Some(value) = line.strip_prefix("set-text") {
                assert!(
                    value.is_empty() || value.starts_with(' '),
                    "{name}: malformed set-text"
                );
                steps.push(PlainStep::SetText(unescape(
                    value.strip_prefix(' ').unwrap_or_default(),
                    name,
                )));
            } else {
                panic!("{name}: unknown plain fixture prefix: {line}");
            }
        }
        assert!(has_input, "{name}: missing `input plain` directive");
        assert!(text.is_some(), "{name}: missing text");
        assert!(!steps.is_empty(), "{name}: case has no steps");
        assert!(names.insert(name), "{name}: duplicate case name");
        cases.push(PlainCase {
            name: name.to_owned(),
            text: text.unwrap_or_default(),
            steps,
            settings: settings.unwrap_or_default(),
        });
    }
    assert!(!cases.is_empty(), "<unknown>: fixture has no cases");
    cases
}

fn parse_plain_key(value: &str, name: &str) -> InputKey {
    let mut words = value.split_ascii_whitespace();
    let key = words.next_back().expect("key name or character");
    let mut mods = Mods::NONE;
    for modifier in words {
        mods = mods
            | match modifier {
                "ctrl" => Mods::CTRL,
                "alt" => Mods::ALT,
                "shift" => Mods::SHIFT,
                "meta" => Mods::META,
                _ => panic!("{name}: unknown key modifier: {modifier}"),
            };
    }
    let code = match key {
        "Space" => KeyCode::Char(' '),
        "Esc" => KeyCode::Esc,
        "Enter" => KeyCode::Enter,
        "Tab" => KeyCode::Tab,
        "Backspace" => KeyCode::Backspace,
        "Delete" => KeyCode::Delete,
        "Left" => KeyCode::Left,
        "Right" => KeyCode::Right,
        "Up" => KeyCode::Up,
        "Down" => KeyCode::Down,
        "Home" => KeyCode::Home,
        "End" => KeyCode::End,
        "PageUp" => KeyCode::PageUp,
        "PageDown" => KeyCode::PageDown,
        "F1" => KeyCode::F(1),
        ch if ch.chars().count() == 1 => KeyCode::Char(ch.chars().next().unwrap()),
        _ => panic!("{name}: unknown key: {key}"),
    };
    InputKey::new(code, mods)
}

fn parse_plain_do(value: &str, name: &str) -> PlainStep {
    if let Some(rest) = value.strip_prefix("insert ") {
        return PlainStep::Op(PlainOp::InsertText(unescape(rest, name)), 1);
    }
    if value == "commit" {
        return PlainStep::Op(PlainOp::CommitText(String::new()), 1);
    }
    if let Some(rest) = value.strip_prefix("commit ") {
        return PlainStep::Op(PlainOp::CommitText(unescape(rest, name)), 1);
    }
    if value == "insert" {
        return PlainStep::Op(PlainOp::InsertText(String::new()), 1);
    }
    if let Some(rest) = value.strip_prefix("select ") {
        let offset = |s: &str| {
            const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
            assert!(
                !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()),
                "{name}: select needs two decimal safe integer offsets"
            );
            let n = s
                .parse::<u64>()
                .ok()
                .filter(|&n| n <= MAX_SAFE_INTEGER)
                .unwrap_or_else(|| panic!("{name}: select needs two decimal safe integer offsets"));
            // On 32-bit targets an offset this large already clamps to EOF.
            usize::try_from(n).unwrap_or(usize::MAX)
        };
        let (anchor, cursor) = rest
            .split_once(' ')
            .unwrap_or_else(|| panic!("{name}: select needs two decimal safe integer offsets"));
        return PlainStep::Op(
            PlainOp::Select {
                anchor: offset(anchor),
                cursor: offset(cursor),
            },
            1,
        );
    }
    let (word, count) = match value.split_once(' ') {
        Some((word, count)) => {
            let n = number(count, name);
            assert!(n >= 1, "{name}: repeat count must be at least 1");
            (word, n)
        }
        None => (value, 1),
    };
    let op = match word {
        "left" => PlainOp::MoveLeft { extend: false },
        "select-left" => PlainOp::MoveLeft { extend: true },
        "right" => PlainOp::MoveRight { extend: false },
        "select-right" => PlainOp::MoveRight { extend: true },
        "up" => PlainOp::MoveUp { extend: false },
        "select-up" => PlainOp::MoveUp { extend: true },
        "down" => PlainOp::MoveDown { extend: false },
        "select-down" => PlainOp::MoveDown { extend: true },
        "word-left" => PlainOp::MoveWordLeft { extend: false },
        "select-word-left" => PlainOp::MoveWordLeft { extend: true },
        "word-right" => PlainOp::MoveWordRight { extend: false },
        "select-word-right" => PlainOp::MoveWordRight { extend: true },
        "home" => PlainOp::MoveRowStart { extend: false },
        "select-home" => PlainOp::MoveRowStart { extend: true },
        "end" => PlainOp::MoveRowEnd { extend: false },
        "select-end" => PlainOp::MoveRowEnd { extend: true },
        "doc-start" => PlainOp::MoveDocStart { extend: false },
        "select-doc-start" => PlainOp::MoveDocStart { extend: true },
        "doc-end" => PlainOp::MoveDocEnd { extend: false },
        "select-doc-end" => PlainOp::MoveDocEnd { extend: true },
        "page-up" => PlainOp::PageUp { extend: false },
        "select-page-up" => PlainOp::PageUp { extend: true },
        "page-down" => PlainOp::PageDown { extend: false },
        "select-page-down" => PlainOp::PageDown { extend: true },
        "select-all" => PlainOp::SelectAll,
        "enter" => PlainOp::InsertNewline,
        "cut" => PlainOp::Cut,
        "backspace" => PlainOp::DeleteBack,
        "delete" => PlainOp::DeleteForward,
        "delete-word-back" => PlainOp::DeleteWordBack,
        "delete-word-forward" => PlainOp::DeleteWordForward,
        "indent" => PlainOp::Indent,
        "dedent" => PlainOp::Dedent,
        "undo" => PlainOp::Undo,
        "redo" => PlainOp::Redo,
        other => panic!("{name}: unknown plain op: {other}"),
    };
    PlainStep::Op(op, count)
}

/// Drive `Editor<Plain>` through `case` and return one snapshot block.
#[must_use]
pub fn run_plain_case(case: &PlainCase) -> String {
    let mut editor = Editor::plain(&case.text);
    if let Some(viewport) = case.settings.viewport {
        editor.set_viewport(viewport);
    }
    if let Some(indent) = case.settings.indent {
        editor
            .set_indent(indent)
            .expect("parse_settings checked the indent");
    }
    let mut events = Vec::new();
    let mut armed = None;
    for step in &case.steps {
        match step {
            PlainStep::Op(op, count) => {
                for _ in 0..*count {
                    events.extend(editor.perform(op.clone()).iter().map(render_effect));
                }
            }
            PlainStep::Key(key, claimed) => {
                assert_eq!(editor.claims_key(*key), *claimed, "{}: {key:?}", case.name);
                events.extend(editor.handle_input(*key).iter().map(render_effect));
            }
            PlainStep::ArmIdle => armed = Some(editor.undo_group_id().expect("open Plain group")),
            PlainStep::Idle => editor.break_idle_group(armed.take().expect("armed idle break")),
            PlainStep::Apply(edits, options) => match editor.apply_edits(edits, *options) {
                Ok(effects) => events.extend(effects.iter().map(render_effect)),
                Err(error) => events.push(render_refusal(&error)),
            },
            PlainStep::Diff(text) => {
                let edits = edits_between(&editor.buffer().to_string(), text);
                let effects = editor
                    .apply_edits(&edits, ApplyOptions::default())
                    .expect("edits_between yields edits that apply");
                events.extend(effects.iter().map(render_effect));
            }
            PlainStep::Jump(offset) => editor.jump_to(*offset),
            PlainStep::SetText(text) => {
                let edit = editor.set_text(text);
                events.push(render_effect(&Effect::Edit(edit)));
            }
        }
    }
    let mut snapshot = String::new();
    render_plain_case(&mut snapshot, &case.name, &editor, &events);
    snapshot
}

/// Render a [`Plain`] editor state block in the contract format.
pub fn render_plain_case(
    snapshot: &mut String,
    name: &str,
    editor: &Editor<Plain>,
    events: &[String],
) {
    let anchor = editor
        .anchor()
        .map_or_else(|| "-".to_owned(), |offset| offset.to_string());
    let selection = editor.selection().map_or_else(
        || "-".to_owned(),
        |range| format!("{}..{}", range.start, range.end),
    );
    let point = editor.cursor_point();
    let history = editor.document().history();
    write!(
        snapshot,
        "== {name} ==\n\
         text: {text:?}\n\
         cursor: {cursor} @ {row}:{col}; anchor: {anchor}; selection: {selection}\n\
         history: undo={undo} redo={redo}\n\
         jumps: {jumps:?}\n\
         effects:\n",
        text = editor.buffer().to_string(),
        cursor = editor.cursor(),
        row = point.row,
        col = point.col,
        undo = history.undo_depth(),
        redo = history.redo_depth(),
        jumps = editor.jumps(),
    )
    .expect("writing to a String cannot fail");
    for event in events {
        snapshot.push_str("  ");
        snapshot.push_str(event);
        snapshot.push('\n');
    }
    snapshot.push('\n');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_select_fixtures_accept_two_decimal_offsets_in_the_shared_range() {
        let fixture =
            |offsets: &str| format!("input plain\ncase offsets\ntext abc\ndo select {offsets}\n");
        let parsed = parse_plain_cases(&fixture("001 2147483647"));
        assert!(run_plain_case(&parsed[0]).contains("cursor: 3 @ 0:3; anchor: 1; selection: 1..3"));
        for bad in [
            "0x1 2",
            " 2",
            "1  2",
            "+1 2",
            "1e0 2",
            "1\t2",
            "1 9007199254740992",
        ] {
            assert!(
                std::panic::catch_unwind(|| parse_plain_cases(&fixture(bad))).is_err(),
                "accepted {bad:?}"
            );
        }
    }

    #[test]
    fn unicode_escape_accepts_both_cases_and_rejects_surrogates() {
        let parsed = parse_cases("case upper\ntext \\u{FEFF}a\\u{1f600}\\u{1F600}\nkeys l\n");
        assert_eq!(parsed[0].text, "\u{feff}a\u{1f600}\u{1f600}");
        for bad in ["\\u{d800}", "\\u{DFFF}", "\\u{110000}", "\\u{+41}", "\\u{}"] {
            let input = format!("case bad\ntext {bad}\nkeys l\n");
            assert!(
                std::panic::catch_unwind(|| parse_cases(&input)).is_err(),
                "expected {bad} to fail"
            );
        }
    }
}
