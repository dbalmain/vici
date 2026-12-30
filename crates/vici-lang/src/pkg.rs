//! The shipped language package: data only, no code.
//!
//! A package is a table from node type to a Doc-building expression, plus the
//! handful of language facts the runtime needs (which node types are
//! punctuation, which are comments, operator precedence and the field names
//! of a flattened chain).

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;

use crate::Refusal;

const FORMAT_PREFIX: &str = "et-doc-rules/";
const MIN_FORMAT_VERSION: u32 = 1;
const MAX_FORMAT_VERSION: u32 = 4;
const MAX_MACRO_DEPTH: usize = 32;
const MAX_JSON_INTEGER: f64 = 9_007_199_254_740_991.0;
/// Ceiling on the two whitespace-shaped header fields. Neither can allocate
/// unboundedly -- `blank_cap` is clamped by the source's own newlines and
/// `comment_gap` is one string -- so this exists to make a typo a named error
/// rather than a silently strange package.
const MAX_GAP: usize = 8;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

fn one() -> usize {
    1
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
struct PackageFormat(u32);

fn format_name(version: u32) -> String {
    format!("{FORMAT_PREFIX}{version}")
}

fn expected_formats() -> String {
    (MIN_FORMAT_VERSION..=MAX_FORMAT_VERSION)
        .map(|v| format!("`{}`", format_name(v)))
        .collect::<Vec<_>>()
        .join(" or ")
}

fn unknown_format(found: &str) -> String {
    format!(
        "unknown package format `{found}`; expected {}",
        expected_formats()
    )
}

impl TryFrom<String> for PackageFormat {
    type Error = String;

    fn try_from(found: String) -> Result<Self, Self::Error> {
        let Some(rest) = found.strip_prefix(FORMAT_PREFIX) else {
            return Err(unknown_format(&found));
        };
        let Ok(version) = rest.parse::<u32>() else {
            return Err(unknown_format(&found));
        };
        // Canonical spelling only: `et-doc-rules/01` parses as 1 but must
        // still refuse, or a future `>= 2` predicate would accept it.
        if format_name(version) != found
            || !(MIN_FORMAT_VERSION..=MAX_FORMAT_VERSION).contains(&version)
        {
            return Err(unknown_format(&found));
        }
        Ok(Self(version))
    }
}

impl PackageFormat {
    fn allows_whitespace_nodes(&self) -> bool {
        self.0 >= 2
    }

    fn allows_source_partitions(&self) -> bool {
        self.0 >= 3
    }

    fn allows_trail_min(&self) -> bool {
        self.0 >= 4
    }
}

/// `comment_cells` scope. gofmt aligns a trailing comment wherever consecutive
/// lines carry one; rustfmt aligns them on list items only. `Block` is the
/// latter: markers are emitted everywhere, but outside a `cellblock` they
/// collapse to the plain comment gap instead of forming a column.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum CommentCells {
    #[default]
    Off,
    All,
    Block,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawCommentCells {
    Flag(bool),
    Mode(String),
}

impl Default for RawCommentCells {
    fn default() -> Self {
        Self::Flag(false)
    }
}

impl TryFrom<RawCommentCells> for CommentCells {
    type Error = String;

    fn try_from(raw: RawCommentCells) -> Result<Self, Self::Error> {
        match raw {
            RawCommentCells::Flag(false) => Ok(Self::Off),
            RawCommentCells::Flag(true) => Ok(Self::All),
            RawCommentCells::Mode(mode) if mode == "block" => Ok(Self::Block),
            RawCommentCells::Mode(_) => {
                Err("`comment_cells` must be a boolean or \"block\"".to_owned())
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(try_from = "RawPackage")]
pub struct Package {
    pub indent: usize,
    /// Trailing comments become their own cell. Closing delimiters
    /// (`}` / `)` / `]`) keep a plain gap so a closer cannot join a column;
    /// a separator comma may, which is where Rust's list-item comments land.
    #[serde(default)]
    pub comment_cells: CommentCells,
    /// Whether one indent level is a tab rather than `indent` spaces. gofmt
    /// is the first reference whose house style is tab-indented.
    #[serde(default)]
    pub tab_indent: bool,
    /// Tab stop for re-spelling a finished indent column, or 0 for off. Not
    /// `tab_indent`: that writes one tab *per level*, this leaves the levels
    /// alone and respells the column they add up to as tabs-to-the-stop plus
    /// residual spaces. emacs `scheme-mode` with `indent-tabs-mode` t is the
    /// first reference that needs it (FINDINGS 29b).
    #[serde(default)]
    pub tab_stop: u64,
    /// Node types that are punctuation or keywords; `named` skips them.
    #[serde(default)]
    pub tokens: HashSet<String>,
    /// Node types the runtime attaches rather than formats.
    #[serde(default)]
    pub comments: HashSet<String>,
    /// Node types a leading comment is pushed *into* rather than emitted
    /// before -- a comment before a suite belongs inside it.
    #[serde(default)]
    pub descend: HashSet<String>,
    /// Parent type -> child types whose *following* gap this parent owns.
    ///
    /// A source blank line can sit inside the previous sibling's subtree, one
    /// or more nesting levels below where the one-terminator bound reaches, so
    /// several rules can see the same gap and each would render it. This names
    /// the one that may: for a listed (parent, child) pair the gap after that
    /// child is measured to its deepest non-empty descendant, and every other
    /// consumer keeps the shallow bound. FINDINGS 30.
    #[serde(default)]
    pub gap_owner: HashMap<String, HashSet<String>>,
    /// Node types whose own source range already carries the blank line that
    /// follows them, so a separator after one must not add a second. The
    /// mirror of `gap_owner`: that one is the gap read short because it sits
    /// deeper than the bound reaches, this one is the gap read short because
    /// the node ate it.
    #[serde(default)]
    pub blank_owner: HashSet<String>,
    /// Node types a comment moves in front of when it follows one, for an
    /// operator the package puts at the start of a line. Left behind it, the
    /// comment would part the operator from its operand, and the next run
    /// would read it differently. `a | # note` keeps the note on `a`'s line;
    /// any other comment leads the operator. The first item of a parent is
    /// left alone, as a unary `-` usually is. FINDINGS 37.
    #[serde(default)]
    pub comment_before: HashSet<String>,
    /// A comment ends only at a line feed, though the grammar also ends it at a
    /// carriage return. Refuses a comment that meets a CR with no LF after it:
    /// the layout would put a line feed there and wake up what follows.
    #[serde(default)]
    pub comment_to_lf: bool,
    /// Declared kinds whose whitespace-only leaves are consumed as source gaps
    /// before comment attachment. Non-leaves and non-whitespace remain items.
    pub whitespace_nodes: HashSet<String>,
    /// Declared kinds that must be an exact partition of their own source
    /// range: children abut, cover `[start, end)`, and are never empty.
    pub source_partitions: HashSet<String>,
    /// Node types that get a balanced paren pair when their layout breaks.
    #[serde(default)]
    pub optional_parens: HashSet<String>,
    /// Operator text -> binding tightness; smaller binds tighter. `flatten`
    /// stops descending when the tightness changes.
    #[serde(default)]
    pub precedence: HashMap<String, i64>,
    /// Field names of a left-nested operator spine. Defaults are
    /// tree-sitter-python's `left` / `operator` / `right`; a parser that
    /// uses different ones says so here, next to `precedence`.
    pub flatten_fields: FlattenFields,
    /// Spaces between code and a trailing comment on the same line. Black
    /// writes two, prettier writes one. A count rather than a string on
    /// purpose: no package may put arbitrary text in the output.
    pub comment_gap: usize,
    /// Smallest tally of `sel` for which a broken list gains a separator the
    /// source did not have. 2 is black's one-item skip; 1 still writes the
    /// comma (rustfmt, prettier `trailingComma: all`).
    pub trail_min: usize,
    /// Ceiling on blank lines the runtime preserves next to a comment. Black
    /// keeps two, prettier keeps one. The `blank` opcode carries its own cap
    /// for gaps *between* items; this one governs the gaps the package never
    /// sees, because the runtime owns comment attachment.
    pub blank_cap: usize,
    pub rules: HashMap<String, Expr>,
}

#[derive(Deserialize)]
struct RawPackage {
    format: PackageFormat,
    indent: usize,
    #[serde(default)]
    comment_cells: RawCommentCells,
    #[serde(default)]
    tab_indent: bool,
    #[serde(default)]
    tab_stop: u64,
    #[serde(default)]
    tokens: HashSet<String>,
    #[serde(default)]
    comments: HashSet<String>,
    #[serde(default)]
    descend: HashSet<String>,
    #[serde(default)]
    gap_owner: HashMap<String, HashSet<String>>,
    #[serde(default)]
    blank_owner: HashSet<String>,
    #[serde(default)]
    comment_before: HashSet<String>,
    #[serde(default)]
    comment_to_lf: bool,
    // Option distinguishes an absent declaration from an explicit empty one:
    // either spelling of the field requires v2, as in the JS loader.
    #[serde(default, deserialize_with = "present_set")]
    whitespace_nodes: Option<HashSet<String>>,
    // Same presence-vs-empty split as whitespace_nodes: either spelling of
    // the field requires v3, as in the JS loader.
    #[serde(default, deserialize_with = "present_set")]
    source_partitions: Option<HashSet<String>>,
    #[serde(default)]
    optional_parens: HashSet<String>,
    #[serde(default)]
    precedence: HashMap<String, i64>,
    #[serde(default)]
    flatten_fields: Option<Value>,
    #[serde(default = "one")]
    comment_gap: usize,
    #[serde(default = "one")]
    blank_cap: usize,
    // Absent is the default 2 on every format. Present requires v4, including
    // an explicit 2 and an explicit null, or an older runtime would ignore
    // the field and format with black's skip. `Value` keeps null; a plain
    // `Option` would collapse it into absence before the format gate.
    #[serde(default, deserialize_with = "present_value")]
    trail_min: Option<Value>,
    #[serde(default)]
    defs: HashMap<String, Value>,
    rules: HashMap<String, Value>,
}

impl TryFrom<RawPackage> for Package {
    type Error = String;

    fn try_from(raw: RawPackage) -> Result<Self, Self::Error> {
        if raw.whitespace_nodes.is_some() && !raw.format.allows_whitespace_nodes() {
            return Err(
                "`whitespace_nodes` requires package format et-doc-rules/2 or later".to_owned(),
            );
        }
        if raw.source_partitions.is_some() && !raw.format.allows_source_partitions() {
            return Err("`source_partitions` requires package format et-doc-rules/3".to_owned());
        }
        // Format gates, oldest capability first, before the value checks below.
        // A typed field can still fail while deserializing, which is before
        // this function: `comment_gap: -1` on format 1 is that case.
        if raw.trail_min.is_some() && !raw.format.allows_trail_min() {
            return Err("`trail_min` requires package format et-doc-rules/4".to_owned());
        }
        let whitespace_nodes = raw.whitespace_nodes.unwrap_or_default();
        let source_partitions = raw.source_partitions.unwrap_or_default();
        if !whitespace_nodes.is_disjoint(&raw.comments) {
            return Err("`whitespace_nodes` and `comments` must not overlap".to_owned());
        }
        if !source_partitions.is_disjoint(&raw.comments) {
            return Err("`source_partitions` and `comments` must not overlap".to_owned());
        }
        if !source_partitions.is_disjoint(&whitespace_nodes) {
            return Err("`source_partitions` and `whitespace_nodes` must not overlap".to_owned());
        }
        for (name, value) in [
            ("comment_gap", raw.comment_gap),
            ("blank_cap", raw.blank_cap),
        ] {
            if value > MAX_GAP {
                return Err(format!(
                    "`{name}` is {value}; the most allowed is {MAX_GAP}"
                ));
            }
        }
        let comment_cells = CommentCells::try_from(raw.comment_cells)?;
        let trail_min = trail_min_field(raw.trail_min, &raw.format)?;
        if raw.tab_stop > MAX_SAFE_INTEGER {
            return Err("`tab_stop` must be a non-negative safe integer".to_owned());
        }
        if raw.tab_stop > 0 {
            if raw.tab_indent {
                return Err(
                    "`tab_stop` and `tab_indent` both spell the indent; pick one".to_owned(),
                );
            }
            if comment_cells != CommentCells::Off {
                return Err(
                    "`tab_stop` and `comment_cells` disagree about columns: the alignment \
                     pass counts characters in the rendered line, and a tab is one character \
                     spanning several columns"
                        .to_owned(),
                );
            }
        }
        let flatten_fields = flatten_fields(raw.flatten_fields)?;
        let rules = expand_rules(&raw.defs, raw.rules)?
            .into_iter()
            .map(|(name, value)| Ok((name, Expr::try_from(value)?)))
            .collect::<Result<_, String>>()?;
        Ok(Self {
            indent: raw.indent,
            comment_cells,
            tab_indent: raw.tab_indent,
            tab_stop: raw.tab_stop,
            tokens: raw.tokens,
            comments: raw.comments,
            descend: raw.descend,
            gap_owner: raw.gap_owner,
            blank_owner: raw.blank_owner,
            comment_before: raw.comment_before,
            comment_to_lf: raw.comment_to_lf,
            whitespace_nodes,
            source_partitions,
            optional_parens: raw.optional_parens,
            precedence: raw.precedence,
            flatten_fields,
            comment_gap: raw.comment_gap,
            blank_cap: raw.blank_cap,
            trail_min,
            rules,
        })
    }
}

/// `trail_min` counts children. A missing field is black's threshold.
/// The caller has already refused a present field on a format older than v4.
///
/// Accepted values are the non-negative safe integers, including integral
/// spellings (`1.0`, `1e0`) and `-0`. The refusal does not quote the value:
/// serde_json's display and JavaScript's number spelling are not the same
/// bytes for `-1.0`, an unsafe integer, or an object's key order.
fn trail_min_field(value: Option<Value>, format: &PackageFormat) -> Result<usize, String> {
    let Some(value) = value else {
        return Ok(2);
    };
    if !format.allows_trail_min() {
        return Err("`trail_min` requires package format et-doc-rules/4".to_owned());
    }
    json_integer(&value).ok_or_else(|| "`trail_min` must be a non-negative safe integer".to_owned())
}

fn present_value<'de, D>(de: D) -> Result<Option<Value>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Value::deserialize(de).map(Some)
}

fn present_set<'de, D>(de: D) -> Result<Option<HashSet<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    HashSet::deserialize(de).map(Some)
}

/// The three labels `flatten` walks. A package that says nothing gets
/// tree-sitter's usual names, which is today's behaviour exactly.
#[derive(Debug, Clone)]
pub struct FlattenFields {
    pub left: String,
    pub operator: String,
    pub right: String,
}

impl Default for FlattenFields {
    fn default() -> Self {
        Self {
            left: "left".to_owned(),
            operator: "operator".to_owned(),
            right: "right".to_owned(),
        }
    }
}

const FLATTEN_FIELD_KEYS: [&str; 3] = ["left", "operator", "right"];

fn flatten_fields(value: Option<Value>) -> Result<FlattenFields, String> {
    let Some(value) = value else {
        return Ok(FlattenFields::default());
    };
    let Value::Object(map) = value else {
        return Err(format!("`flatten_fields` must be an object, got {value}"));
    };
    let mut unknown: Vec<String> = map
        .keys()
        .filter(|key| !FLATTEN_FIELD_KEYS.contains(&key.as_str()))
        .cloned()
        .collect();
    unknown.sort_unstable();
    if let Some(key) = unknown.first() {
        return Err(format!("`flatten_fields` has unknown field `{key}`"));
    }
    let name = |key: &str| -> Result<String, String> {
        let Some(raw) = map.get(key) else {
            return Err(format!("`flatten_fields` is missing `{key}`"));
        };
        match raw.as_str() {
            Some(s) if !s.is_empty() => Ok(s.to_owned()),
            _ => Err(format!(
                "`flatten_fields.{key}` must be a non-empty string, got {raw}"
            )),
        }
    };
    let left = name("left")?;
    let operator = name("operator")?;
    let right = name("right")?;
    if left == operator || left == right || operator == right {
        return Err("`flatten_fields` field names must be distinct".to_owned());
    }
    Ok(FlattenFields {
        left,
        operator,
        right,
    })
}

fn expand_rules(
    defs: &HashMap<String, Value>,
    rules: HashMap<String, Value>,
) -> Result<HashMap<String, Value>, String> {
    let mut arities = HashMap::new();
    for (name, body) in defs {
        if !body.is_array() {
            return Err(format!("definition `{name}` body must be an array"));
        }
        arities.insert(name.as_str(), macro_arity(body, true)?);
    }
    for rule in rules.values() {
        macro_arity(rule, false)?;
    }
    for body in defs.values().chain(rules.values()) {
        validate_uses(body, &arities)?;
    }
    for name in defs.keys() {
        validate_macro_path(name, defs, &mut Vec::new())?;
    }

    rules
        .into_iter()
        .map(|(name, rule)| {
            expand_value(&rule, defs, &arities, &mut Vec::new(), None)
                .map(|expanded| (name, expanded))
        })
        .collect()
}

fn macro_arity(value: &Value, holes_allowed: bool) -> Result<usize, String> {
    let Value::Array(parts) = value else {
        return Ok(0);
    };
    if parts.first().and_then(Value::as_str) == Some("$") {
        if !holes_allowed {
            return Err("`$` hole is only valid inside a `defs` body".to_owned());
        }
        if parts.len() != 2 {
            return Err(format!(
                "`$` hole takes 1 operand, got {}",
                parts.len().saturating_sub(1)
            ));
        }
        return macro_index(&parts[1])?
            .checked_add(1)
            .ok_or_else(|| "`$` hole index is too large".to_owned());
    }
    parts.iter().try_fold(0, |arity, part| {
        macro_arity(part, holes_allowed).map(|nested| arity.max(nested))
    })
}

fn macro_index(value: &Value) -> Result<usize, String> {
    json_integer(value)
        .ok_or_else(|| format!("`$` hole index must be a non-negative integer, got {value}"))
}

fn json_integer(value: &Value) -> Option<usize> {
    let number = value.as_f64()?;
    (number >= 0.0 && number.fract() == 0.0 && number <= MAX_JSON_INTEGER)
        .then_some(number as usize)
}

fn use_name(parts: &[Value]) -> Result<&str, String> {
    parts
        .get(1)
        .and_then(Value::as_str)
        .ok_or_else(|| "`use` requires a definition name as its first operand".to_owned())
}

fn validate_uses(value: &Value, arities: &HashMap<&str, usize>) -> Result<(), String> {
    let Value::Array(parts) = value else {
        return Ok(());
    };
    if parts.first().and_then(Value::as_str) == Some("use") {
        let name = use_name(parts)?;
        let Some(&expected) = arities.get(name) else {
            return Err(format!("unknown definition `{name}`"));
        };
        let actual = parts.len().saturating_sub(2);
        if actual < expected {
            return Err(format!(
                "`$` hole {} in definition `{name}` is out of range for {actual} arguments",
                expected - 1
            ));
        }
        if actual > expected {
            return Err(format!(
                "definition `{name}` expects {expected} arguments, got {actual}"
            ));
        }
    }
    for part in parts {
        validate_uses(part, arities)?;
    }
    Ok(())
}

fn direct_uses<'a>(value: &'a Value, names: &mut Vec<&'a str>) {
    let Value::Array(parts) = value else {
        return;
    };
    if parts.first().and_then(Value::as_str) == Some("use") {
        if let Some(name) = parts.get(1).and_then(Value::as_str) {
            names.push(name);
        }
    }
    for part in parts {
        direct_uses(part, names);
    }
}

fn validate_macro_path<'a>(
    name: &'a str,
    defs: &'a HashMap<String, Value>,
    stack: &mut Vec<&'a str>,
) -> Result<(), String> {
    if let Some(at) = stack.iter().position(|item| *item == name) {
        let mut cycle = stack[at..].to_vec();
        cycle.push(name);
        return Err(format!("definition cycle: {}", cycle.join(" -> ")));
    }
    if stack.len() >= MAX_MACRO_DEPTH {
        return Err(format!(
            "definition nesting exceeds the maximum depth of {MAX_MACRO_DEPTH}"
        ));
    }
    stack.push(name);
    let mut nested = Vec::new();
    direct_uses(&defs[name], &mut nested);
    for next in nested {
        validate_macro_path(next, defs, stack)?;
    }
    stack.pop();
    Ok(())
}

fn expand_value<'a>(
    value: &Value,
    defs: &'a HashMap<String, Value>,
    arities: &HashMap<&'a str, usize>,
    stack: &mut Vec<String>,
    args: Option<&[Value]>,
) -> Result<Value, String> {
    let Value::Array(parts) = value else {
        return Ok(value.clone());
    };
    match parts.first().and_then(Value::as_str) {
        Some("$") => {
            let index = macro_index(&parts[1])?;
            args.and_then(|values| values.get(index))
                .cloned()
                .ok_or_else(|| {
                    format!("`$` hole {index} is out of range outside a definition expansion")
                })
        }
        Some("use") => {
            let name = use_name(parts)?;
            let expanded_args = parts[2..]
                .iter()
                .map(|arg| expand_value(arg, defs, arities, stack, args))
                .collect::<Result<Vec<_>, _>>()?;
            let expected = arities[name];
            if expanded_args.len() != expected {
                return Err(format!(
                    "definition `{name}` expects {expected} arguments, got {}",
                    expanded_args.len()
                ));
            }
            if let Some(at) = stack.iter().position(|item| item == name) {
                let mut cycle = stack[at..].to_vec();
                cycle.push(name.to_owned());
                return Err(format!("definition cycle: {}", cycle.join(" -> ")));
            }
            if stack.len() >= MAX_MACRO_DEPTH {
                return Err(format!(
                    "definition nesting exceeds the maximum depth of {MAX_MACRO_DEPTH}"
                ));
            }
            stack.push(name.to_owned());
            let expanded = expand_value(&defs[name], defs, arities, stack, Some(&expanded_args));
            stack.pop();
            expanded
        }
        _ => parts
            .iter()
            .map(|part| expand_value(part, defs, arities, stack, args))
            .collect::<Result<Vec<_>, _>>()
            .map(Value::Array),
    }
}

impl Package {
    pub fn load(dir: &std::path::Path, language: &str) -> Result<Package, Refusal> {
        let path = dir.join(format!("{language}.json"));
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| Refusal(format!("no package for language `{language}`: {e}")))?;
        serde_json::from_str(&raw)
            .map_err(|e| Refusal(format!("malformed package {}: {e}", path.display())))
    }

    pub fn is_token(&self, kind: &str) -> bool {
        self.tokens.contains(kind)
    }

    /// A closer's trailing comment must not join the column above it. Only
    /// these end a construct -- a separator comma is a token too, and in Rust
    /// it is exactly where a list item's comment lands (FINDINGS 22).
    pub fn is_cell_closer(kind: &str) -> bool {
        matches!(kind, "}" | ")" | "]")
    }

    /// The string one indent level writes. Resolved once per package, so a
    /// rule never picks between tab and space and nested language regions
    /// concatenate their own units.
    pub fn indent_unit(&self) -> String {
        if self.tab_indent {
            "\t".to_owned()
        } else {
            " ".repeat(self.indent)
        }
    }

    /// Whether this parent owns the gap after a `child` of this type, and so
    /// measures it past the child's own subtree. See `gap_owner`.
    pub fn owns_gap_after(&self, parent: &str, child: &str) -> bool {
        self.gap_owner
            .get(parent)
            .is_some_and(|kinds| kinds.contains(child))
    }

    pub fn tightness(&self, op: &str) -> i64 {
        self.precedence.get(op).copied().unwrap_or(0)
    }
}

/// Which of a node's direct children an opcode addresses.
#[derive(Debug, Clone)]
pub enum Sel {
    Field(String),
    Type(String),
    Named,
    Any,
}

/// A static test on the node.
#[derive(Debug)]
pub enum Pred {
    Count(Sel, usize),
    ChildCount(Sel, Sel, usize),
    /// Every `sel` child has a type in the list. Zero matches is true.
    All(Sel, Vec<String>),
    /// At least one exact direct-child path ends at a leaf with listed text.
    Text(Vec<Sel>, Vec<String>),
    /// At least one exact direct-child path ends at a multiline leaf.
    Multiline(Vec<Sel>),
    /// The node's own source range contains a line ending.
    SourceMultiline,
}

/// One expression of the package language. Thirty opcodes; see DESIGN.md.
#[derive(Debug, Deserialize)]
#[serde(try_from = "Value")]
pub enum Expr {
    Seq(Vec<Expr>),
    /// Optional leading fraction is a cap: the group also breaks when its
    /// own flat span exceeds `round(max * width)`. The bool is `ignore-suffix`:
    /// `fits` skips `Suffix` nodes while measuring this group.
    Group(Option<f64>, bool, Vec<Expr>),
    Indent(Vec<Expr>),
    Line,
    Soft,
    Hard,
    Sp,
    Child(Sel),
    Each(Sel, Box<Expr>),
    Fill(Sel, Box<Expr>),
    Tok(String),
    Verbatim,
    Opt(Sel, Box<Expr>),
    /// The body again and again, until a pass takes no child.
    Repeat(Box<Expr>),
    /// The bool is the pin. True, the default, is black's magic trailing
    /// comma: consuming a separator forces the enclosing group open.
    /// False consumes it and still emits it only when that group breaks.
    Trail(String, Sel, bool),
    Paren(bool, Vec<Expr>),
    AutoParen(Sel),
    When(Pred, Box<Expr>, Box<Expr>),
    Flatten(String, Box<Expr>),
    /// Up to `n` blank lines from the source. The first list, if any, is the
    /// types that force the gap open to exactly `n`. The second is exact leaf
    /// spellings after which the source gap is semantic and must not be capped.
    Blank(usize, Vec<String>, Vec<String>),
    /// A break that mirrors the source's line structure: space when flat,
    /// newline when the source had a line break before the cursor.
    SrcLine,
    /// `SrcLine`'s nothing-when-flat sibling.
    SrcSoft,
    /// Exact horizontal source whitespace when flat, a newline when broken.
    SrcGap,
    /// `SrcLine`'s group-sensitive sibling: a `Line` that is `Hard` when the
    /// source had a line break before the cursor.
    SrcBreak,
    /// The trailing-separator policy for a source-driven list (gofmt): consume
    /// the separator if the source has one, and emit it only when the source
    /// had a line break before the following token.
    SrcTrail(String),
    /// Consume a redundant token without emitting it -- the only sanctioned
    /// deletion, and the mirror of the linearity invariant that forbids
    /// inventing token text (FINDINGS 13).
    Drop(String),
    /// Consume one source-backed child without emitting it. Unlike `drop`,
    /// this is selector-driven so a projected layout range may contain
    /// several source spellings (for example a Markdown continuation prefix).
    Discard(Sel),
    /// A column break. `print` emits a marker; a later pass aligns runs.
    Cell,
    /// The whole node as an aligned pipe table. See `Ctx::table`.
    Table,
    /// Wrap a grouped declaration so the align pass full-tabwrites it.
    /// Standalone specs of the same node type stay comment-column only.
    CellBlock(Vec<Expr>),
    /// Indent the body by the *source text* of the selected child rather than
    /// by the package's own indent unit, and consume that child. A host
    /// construct that carries a per-line continuation marker -- markdown's
    /// `block_continuation` -- can put it back on every line the body emits,
    /// including lines invented by an injected guest that has never heard of
    /// the host (FINDINGS 24). Zero matches is an empty prefix and consumes
    /// nothing, so one rule serves nested and top-level occurrences alike.
    Prefix(Sel, PrefixMode, Vec<Expr>),
}

#[derive(Clone, Copy, Debug)]
pub enum PrefixMode {
    Source,
    Spaces,
    Marker,
}

impl TryFrom<Value> for Expr {
    type Error = String;

    fn try_from(value: Value) -> Result<Expr, String> {
        let Value::Array(mut parts) = value else {
            return Err(format!("expression must be an array, got {value}"));
        };
        if parts.is_empty() {
            return Ok(Expr::Seq(Vec::new()));
        }
        let op = match parts.remove(0) {
            Value::String(s) => s,
            other => return Err(format!("opcode must be a string, got {other}")),
        };
        let arity = |n: usize| -> Result<(), String> {
            if parts.len() == n {
                Ok(())
            } else {
                Err(format!("`{op}` takes {n} operands, got {}", parts.len()))
            }
        };
        let rest = |parts: Vec<Value>| -> Result<Vec<Expr>, String> {
            parts.into_iter().map(Expr::try_from).collect()
        };

        match op.as_str() {
            "seq" => Ok(Expr::Seq(rest(parts)?)),
            "cellblock" => Ok(Expr::CellBlock(rest(parts)?)),
            "group" => {
                let mut max = None;
                let mut ignore_suffix = false;
                loop {
                    match parts.first() {
                        Some(Value::Number(_)) => {
                            if max.is_some() {
                                return Err("`group` takes at most one fraction cap".to_owned());
                            }
                            max = Some(group_max(&parts.remove(0))?);
                        }
                        Some(Value::String(mode)) if mode == "ignore-suffix" => {
                            if ignore_suffix {
                                return Err("`group` takes `ignore-suffix` at most once".to_owned());
                            }
                            ignore_suffix = true;
                            parts.remove(0);
                        }
                        Some(Value::String(mode)) => {
                            return Err(format!(
                                "unknown `group` mode `{mode}`; expected `ignore-suffix`"
                            ));
                        }
                        _ => break,
                    }
                }
                Ok(Expr::Group(max, ignore_suffix, rest(parts)?))
            }
            "indent" => Ok(Expr::Indent(rest(parts)?)),
            "prefix" => {
                if parts.is_empty() {
                    return Err("`prefix` takes a selector and a body".to_owned());
                }
                let sel = selector(&parts.remove(0))?;
                let mode = match parts.first() {
                    Some(Value::String(mode)) => {
                        let mode = match mode.as_str() {
                            "source" => PrefixMode::Source,
                            "spaces" => PrefixMode::Spaces,
                            "marker" => PrefixMode::Marker,
                            _ => {
                                return Err(format!(
                                    "unknown `prefix` mode `{mode}`; expected `source`, `spaces` or `marker`"
                                ));
                            }
                        };
                        parts.remove(0);
                        mode
                    }
                    _ => PrefixMode::Source,
                };
                Ok(Expr::Prefix(sel, mode, rest(parts)?))
            }
            "paren" => {
                let always = match parts.first() {
                    Some(Value::Bool(always)) => {
                        let always = *always;
                        parts.remove(0);
                        always
                    }
                    _ => false,
                };
                Ok(Expr::Paren(always, rest(parts)?))
            }
            "line" => arity(0).map(|()| Expr::Line),
            "soft" => arity(0).map(|()| Expr::Soft),
            "hard" => arity(0).map(|()| Expr::Hard),
            "sp" => arity(0).map(|()| Expr::Sp),
            "verbatim" => arity(0).map(|()| Expr::Verbatim),
            "table" => arity(0).map(|()| Expr::Table),
            "srcline" => arity(0).map(|()| Expr::SrcLine),
            "srcsoft" => arity(0).map(|()| Expr::SrcSoft),
            "srcgap" => arity(0).map(|()| Expr::SrcGap),
            "cell" => arity(0).map(|()| Expr::Cell),
            "srcbreak" => arity(0).map(|()| Expr::SrcBreak),
            "srctrail" => {
                arity(1)?;
                Ok(Expr::SrcTrail(literal(&parts[0])?))
            }
            "drop" => {
                arity(1)?;
                Ok(Expr::Drop(literal(&parts[0])?))
            }
            "discard" => {
                arity(1)?;
                Ok(Expr::Discard(selector(&parts[0])?))
            }
            "child" => {
                arity(1)?;
                Ok(Expr::Child(selector(&parts[0])?))
            }
            "autoparen" => {
                arity(1)?;
                Ok(Expr::AutoParen(selector(&parts[0])?))
            }
            "tok" => {
                arity(1)?;
                Ok(Expr::Tok(literal(&parts[0])?))
            }
            "trail" => {
                if parts.len() != 2 && parts.len() != 3 {
                    return Err(format!(
                        "`trail` takes 2 or 3 operands, got {}",
                        parts.len()
                    ));
                }
                // Separator and selector first. A bad pin must not hide
                // their diagnostics: both runtimes share those strings.
                // Absent is the pin. An older runtime rejects the third
                // operand by arity, so a package that opts out cannot be
                // misread as today's behaviour.
                let sep = literal(&parts[0])?;
                let sel = selector(&parts[1])?;
                let pin = if parts.len() == 3 {
                    match &parts[2] {
                        Value::Bool(pin) => *pin,
                        other => return Err(trail_pin_refusal(other)),
                    }
                } else {
                    true
                };
                Ok(Expr::Trail(sep, sel, pin))
            }
            "blank" => {
                if parts.is_empty() || parts.len() > 3 {
                    return Err(format!(
                        "`blank` takes 1 to 3 operands, got {}",
                        parts.len()
                    ));
                }
                let cap = count(&parts[0])?;
                let around = if parts.len() >= 2 {
                    node_types(&parts[1])?
                } else {
                    Vec::new()
                };
                let keep_after = if parts.len() == 3 {
                    node_types(&parts[2])?
                } else {
                    Vec::new()
                };
                Ok(Expr::Blank(cap, around, keep_after))
            }
            "each" | "fill" | "opt" => {
                arity(2)?;
                let sel = selector(&parts[0])?;
                let body = Box::new(Expr::try_from(parts.remove(1))?);
                Ok(match op.as_str() {
                    "each" => Expr::Each(sel, body),
                    "fill" => Expr::Fill(sel, body),
                    _ => Expr::Opt(sel, body),
                })
            }
            "repeat" => {
                arity(1)?;
                Ok(Expr::Repeat(Box::new(Expr::try_from(parts.remove(0))?)))
            }
            "flatten" => {
                arity(2)?;
                let kind = literal(&parts[0])?;
                Ok(Expr::Flatten(
                    kind,
                    Box::new(Expr::try_from(parts.remove(1))?),
                ))
            }
            "when" => {
                arity(3)?;
                let pred = predicate(&parts[0])?;
                let alt = Box::new(Expr::try_from(parts.remove(2))?);
                let then = Box::new(Expr::try_from(parts.remove(1))?);
                Ok(Expr::When(pred, then, alt))
            }
            _ => Err(format!("unknown opcode `{op}`")),
        }
    }
}

fn group_max(value: &Value) -> Result<f64, String> {
    let Some(n) = value.as_f64() else {
        return Err(format!(
            "`group` max must be a fraction in (0, 1], got {value}"
        ));
    };
    if n.is_finite() && n > 0.0 && n <= 1.0 {
        Ok(n)
    } else {
        Err(format!(
            "`group` max must be a fraction in (0, 1], got {value}"
        ))
    }
}

fn literal(value: &Value) -> Result<String, String> {
    value
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("expected a string, got {value}"))
}

/// The pin's refusal names the JSON type. Embedding the value cannot be
/// shared: `JSON.parse` drops the spelling of `1.0`, `-0.0` and `[1.0]`,
/// and the two value displays disagree on object key order.
fn trail_pin_refusal(value: &Value) -> String {
    let kind = match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    };
    format!("`trail` pin must be a boolean, got {kind}")
}

fn node_types(value: &Value) -> Result<Vec<String>, String> {
    let Value::Array(items) = value else {
        return Err(format!("expected a list of node types, got {value}"));
    };
    items.iter().map(literal).collect()
}

fn count(value: &Value) -> Result<usize, String> {
    json_integer(value).ok_or_else(|| format!("expected a non-negative integer, got {value}"))
}

fn selector(value: &Value) -> Result<Sel, String> {
    let raw = literal(value)?;
    match raw.split_once(':') {
        Some(("f", name)) => Ok(Sel::Field(name.to_owned())),
        Some(("t", name)) => Ok(Sel::Type(name.to_owned())),
        _ if raw == "named" => Ok(Sel::Named),
        _ if raw == "*" => Ok(Sel::Any),
        _ => Err(format!("unknown selector `{raw}`")),
    }
}

fn predicate(value: &Value) -> Result<Pred, String> {
    let Value::Array(parts) = value else {
        return Err(format!("predicate must be an array, got {value}"));
    };
    match parts.first().and_then(Value::as_str) {
        Some("count") if parts.len() == 3 => {
            Ok(Pred::Count(selector(&parts[1])?, count(&parts[2])?))
        }
        Some("child-count") if parts.len() == 4 => Ok(Pred::ChildCount(
            selector(&parts[1])?,
            selector(&parts[2])?,
            count(&parts[3])?,
        )),
        Some("all") if parts.len() == 3 => {
            Ok(Pred::All(selector(&parts[1])?, node_types(&parts[2])?))
        }
        Some("text") if parts.len() == 3 => {
            let Value::Array(path) = &parts[1] else {
                return Err(format!(
                    "text predicate path must be a list, got {}",
                    parts[1]
                ));
            };
            if path.is_empty() {
                return Err("text predicate path must not be empty".to_owned());
            }
            Ok(Pred::Text(
                path.iter().map(selector).collect::<Result<_, _>>()?,
                node_types(&parts[2])?,
            ))
        }
        Some("multiline") if parts.len() == 2 => {
            let Value::Array(path) = &parts[1] else {
                return Err(format!(
                    "multiline predicate path must be a list, got {}",
                    parts[1]
                ));
            };
            if path.is_empty() {
                return Err("multiline predicate path must not be empty".to_owned());
            }
            Ok(Pred::Multiline(
                path.iter().map(selector).collect::<Result<_, _>>()?,
            ))
        }
        Some("source-multiline") if parts.len() == 1 => Ok(Pred::SourceMultiline),
        _ => Err(format!("unknown predicate {value}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const FORMAT: &str = "et-doc-rules/1";
    const WHITESPACE_FORMAT: &str = "et-doc-rules/2";
    const SOURCE_PARTITIONS_FORMAT: &str = "et-doc-rules/3";
    const TRAIL_MIN_FORMAT: &str = "et-doc-rules/4";

    fn package(format: &str) -> Value {
        json!({
            "format": format,
            "indent": 2,
            "rules": {},
        })
    }

    fn macro_package(defs: Value, rules: Value) -> Result<Package, serde_json::Error> {
        serde_json::from_value(json!({
            "format": FORMAT,
            "indent": 2,
            "defs": defs,
            "rules": rules,
        }))
    }

    #[test]
    fn accepts_the_current_package_formats() {
        for format in [
            FORMAT,
            WHITESPACE_FORMAT,
            SOURCE_PARTITIONS_FORMAT,
            TRAIL_MIN_FORMAT,
        ] {
            let pkg = serde_json::from_value::<Package>(package(format)).expect(format);
            assert_eq!(pkg.trail_min, 2, "{format}");
        }
    }

    #[test]
    fn refuses_an_unknown_package_format() {
        // Round-trip spellings an integer parse would otherwise accept.
        // Format 4 is `trail_min`.
        let expected =
            "expected `et-doc-rules/1` or `et-doc-rules/2` or `et-doc-rules/3` or `et-doc-rules/4`";
        for found in [
            "et-doc-rules/99",
            "et-doc-rules/01",
            "et-doc-rules/1.0",
            "et-doc-rules/ 1",
            "et-doc-rules/+1",
            "et-doc-rules/1x",
        ] {
            let err = serde_json::from_value::<Package>(package(found))
                .err()
                .expect(found);
            assert_eq!(
                err.to_string(),
                format!("unknown package format `{found}`; {expected}"),
                "{found}"
            );
        }
    }

    #[test]
    fn parses_all_and_refuses_a_non_list_of_kinds() {
        serde_json::from_value::<Expr>(json!([
            "when",
            ["all", "named", ["number", "array"]],
            ["line"],
            ["soft"]
        ]))
        .expect("all with a list of kinds parses");
        let err = serde_json::from_value::<Expr>(json!([
            "when",
            ["all", "named", "number"],
            ["line"],
            ["soft"]
        ]))
        .expect_err("kinds must be a list");
        assert!(
            err.to_string().contains("expected a list of node types"),
            "{err}"
        );
    }

    #[test]
    fn expands_nested_definitions_with_json_values_as_arguments() {
        let pkg = macro_package(
            json!({
                "emit": ["seq", ["tok", ["$", 0]], ["child", ["$", 1]], ["$", 2]],
                "wrapped": ["use", "emit", ["$", 0], "named", ["line"]],
            }),
            json!({ "list": ["use", "wrapped", "("] }),
        )
        .expect("macros expand");
        let Expr::Seq(parts) = &pkg.rules["list"] else {
            panic!("macro should expand to seq");
        };
        assert!(
            matches!(parts.as_slice(), [Expr::Tok(s), Expr::Child(Sel::Named), Expr::Line] if s == "(")
        );
    }

    fn refusal(defs: Value, rules: Value) -> String {
        macro_package(defs, rules)
            .err()
            .expect("package must be refused")
            .to_string()
    }

    #[test]
    fn refuses_unknown_definitions_and_bad_argument_counts() {
        assert!(refusal(json!({}), json!({ "x": ["use", "missing"] }))
            .contains("unknown definition `missing`"));
        assert!(refusal(
            json!({ "one": ["tok", ["$", 0]] }),
            json!({ "x": ["use", "one", "a", "b"] })
        )
        .contains("definition `one` expects 1 arguments, got 2"));
    }

    #[test]
    fn refuses_out_of_range_and_out_of_body_holes() {
        assert!(refusal(
            json!({ "one": ["tok", ["$", 0]] }),
            json!({ "x": ["use", "one"] })
        )
        .contains("`$` hole 0 in definition `one` is out of range for 0 arguments"));
        assert!(refusal(json!({}), json!({ "x": ["tok", ["$", 0]] }))
            .contains("`$` hole is only valid inside a `defs` body"));
    }

    #[test]
    fn refuses_definition_cycles() {
        let err = refusal(
            json!({
                "a": ["use", "b"],
                "b": ["use", "a"],
            }),
            json!({ "x": ["line"] }),
        );
        assert!(err.contains("definition cycle:"), "{err}");
        assert!(
            err.contains("a -> b -> a") || err.contains("b -> a -> b"),
            "{err}"
        );
    }

    #[test]
    fn refuses_definition_nesting_beyond_the_fixed_limit() {
        let mut defs = serde_json::Map::new();
        for index in 0..=MAX_MACRO_DEPTH {
            let body = if index == MAX_MACRO_DEPTH {
                json!(["line"])
            } else {
                json!(["use", format!("d{}", index + 1)])
            };
            defs.insert(format!("d{index}"), body);
        }
        let err = refusal(Value::Object(defs), json!({ "x": ["use", "d0"] }));
        assert!(
            err.contains("definition nesting exceeds the maximum depth of 32"),
            "{err}"
        );
    }

    #[test]
    fn flatten_fields_default_to_tree_sitters_usual_names() {
        let pkg: Package = serde_json::from_value(package(FORMAT)).expect("parses");
        assert_eq!(pkg.flatten_fields.left, "left");
        assert_eq!(pkg.flatten_fields.operator, "operator");
        assert_eq!(pkg.flatten_fields.right, "right");
    }

    #[test]
    fn flatten_fields_accepts_a_renamed_spine() {
        let mut raw = package(FORMAT);
        raw["flatten_fields"] = json!({
            "left": "lhs",
            "operator": "op",
            "right": "rhs",
        });
        let pkg: Package = serde_json::from_value(raw).expect("parses");
        assert_eq!(pkg.flatten_fields.left, "lhs");
        assert_eq!(pkg.flatten_fields.operator, "op");
        assert_eq!(pkg.flatten_fields.right, "rhs");
    }

    #[test]
    fn flatten_fields_refuses_a_bad_header() {
        let cases = [
            (
                json!(["left", "operator", "right"]),
                "`flatten_fields` must be an object, got [\"left\",\"operator\",\"right\"]",
            ),
            (
                json!({"left": "lhs", "operator": "op"}),
                "`flatten_fields` is missing `right`",
            ),
            (
                json!({"left": "lhs", "operator": "op", "right": "rhs", "mid": "x"}),
                "`flatten_fields` has unknown field `mid`",
            ),
            (
                json!({"left": "", "operator": "op", "right": "rhs"}),
                "`flatten_fields.left` must be a non-empty string, got \"\"",
            ),
            (
                json!({"left": "lhs", "operator": "lhs", "right": "rhs"}),
                "`flatten_fields` field names must be distinct",
            ),
        ];
        for (value, want) in cases {
            let mut raw = package(FORMAT);
            raw["flatten_fields"] = value;
            let err = serde_json::from_value::<Package>(raw)
                .err()
                .expect("must refuse")
                .to_string();
            assert!(err.contains(want), "wanted {want:?} in {err}");
        }
    }

    #[test]
    fn tab_stop_refuses_the_two_headers_it_contradicts() {
        // `tab_indent` writes a tab per level; `tab_stop` respells the column
        // those levels add up to. A package that asks for both has not said
        // which spelling it wants. `comment_cells` counts characters in the
        // rendered line, and a tab is one character several columns wide.
        let cases = [
            (
                json!({"tab_stop": 8, "tab_indent": true}),
                "`tab_stop` and `tab_indent` both spell the indent; pick one",
            ),
            (
                json!({"tab_stop": 8, "comment_cells": true}),
                "`tab_stop` and `comment_cells` disagree about columns",
            ),
        ];
        for (fields, want) in cases {
            let mut raw = package(FORMAT);
            for (key, value) in fields.as_object().expect("object") {
                raw[key] = value.clone();
            }
            let err = serde_json::from_value::<Package>(raw)
                .err()
                .expect("must refuse")
                .to_string();
            assert!(err.contains(want), "wanted {want:?} in {err}");
        }

        // Zero means off, so it does not conflict with either existing mode.
        for fields in [
            json!({"tab_stop": 0, "tab_indent": true}),
            json!({"tab_stop": 0, "comment_cells": "block"}),
        ] {
            let mut raw = package(FORMAT);
            for (key, value) in fields.as_object().expect("object") {
                raw[key] = value.clone();
            }
            serde_json::from_value::<Package>(raw).expect("zero tab stop is disabled");
        }

        for bad in [
            json!(-1),
            json!(1.5),
            json!("8"),
            json!(MAX_SAFE_INTEGER + 1),
        ] {
            let mut raw = package(FORMAT);
            raw["tab_stop"] = bad;
            assert!(serde_json::from_value::<Package>(raw).is_err());
        }
    }

    #[test]
    fn validates_every_expanded_rule_at_load_time() {
        let err = refusal(
            json!({}),
            json!({
                "used": ["line"],
                "unreachable": ["blank", 2, "notalist"],
            }),
        );
        assert!(
            err.contains("expected a list of node types, got \"notalist\""),
            "{err}"
        );
    }

    #[test]
    fn group_accepts_an_optional_fraction_cap() {
        let pkg = macro_package(json!({}), json!({ "list": ["group", 0.18, ["line"]] }))
            .expect("capped group parses");
        assert!(
            matches!(pkg.rules["list"], Expr::Group(Some(max), false, _) if (max - 0.18).abs() < 1e-9)
        );

        let plain = macro_package(json!({}), json!({ "list": ["group", ["line"]] }))
            .expect("plain group still parses");
        assert!(matches!(plain.rules["list"], Expr::Group(None, false, _)));
    }

    #[test]
    fn group_ignore_suffix_composes_with_the_fraction_in_either_order() {
        for rule in [
            json!(["group", "ignore-suffix", 0.18, ["line"]]),
            json!(["group", 0.18, "ignore-suffix", ["line"]]),
        ] {
            let pkg = macro_package(json!({}), json!({ "list": rule })).expect("mode parses");
            assert!(matches!(
                pkg.rules["list"],
                Expr::Group(Some(max), true, _) if (max - 0.18).abs() < 1e-9
            ));
        }
        let bare = macro_package(
            json!({}),
            json!({ "list": ["group", "ignore-suffix", ["line"]] }),
        )
        .expect("mode without a cap parses");
        assert!(matches!(bare.rules["list"], Expr::Group(None, true, _)));
    }

    #[test]
    fn group_refuses_an_unknown_mode() {
        let err = refusal(
            json!({}),
            json!({ "list": ["group", "count-suffix", ["line"]] }),
        );
        assert!(
            err.contains("unknown `group` mode `count-suffix`; expected `ignore-suffix`"),
            "{err}"
        );

        let twice = refusal(
            json!({}),
            json!({ "list": ["group", "ignore-suffix", "ignore-suffix", ["line"]] }),
        );
        assert!(
            twice.contains("`group` takes `ignore-suffix` at most once"),
            "{twice}"
        );

        let caps = refusal(json!({}), json!({ "list": ["group", 0.18, 0.5, ["line"]] }));
        assert!(
            caps.contains("`group` takes at most one fraction cap"),
            "{caps}"
        );
    }

    #[test]
    fn group_refuses_a_cap_outside_unit_interval() {
        for bad in [json!(0), json!(1.1), json!(18), json!(-0.18)] {
            let err = refusal(json!({}), json!({ "list": ["group", bad, ["line"]] }));
            assert!(
                err.contains("`group` max must be a fraction in (0, 1]"),
                "{err}"
            );
        }
    }

    #[test]
    fn cell_is_a_nullary_opcode() {
        let pkg = macro_package(json!({}), json!({ "list": ["seq", ["cell"], ["line"]] }))
            .expect("cell parses");
        let Expr::Seq(parts) = &pkg.rules["list"] else {
            panic!("seq");
        };
        assert!(matches!(parts.as_slice(), [Expr::Cell, Expr::Line]));

        let err = refusal(json!({}), json!({ "list": ["cell", "x"] }));
        assert!(err.contains("`cell` takes 0 operands, got 1"), "{err}");
    }

    #[test]
    fn fill_takes_a_selector_and_separator_expression() {
        let pkg = macro_package(json!({}), json!({ "list": ["fill", "named", ["line"]] }))
            .expect("fill parses");
        assert!(matches!(pkg.rules["list"], Expr::Fill(Sel::Named, _)));

        let err = refusal(json!({}), json!({ "list": ["fill", "named"] }));
        assert!(err.contains("`fill` takes 2 operands, got 1"), "{err}");
    }

    #[test]
    fn trail_pin_defaults_to_true_and_refuses_anything_else() {
        let pinned = macro_package(json!({}), json!({ "list": ["trail", ",", "named"] }))
            .expect("two operands still parse");
        assert!(matches!(pinned.rules["list"], Expr::Trail(_, _, true)));
        let flat = macro_package(json!({}), json!({ "list": ["trail", ",", "named", false] }))
            .expect("an explicit false parses");
        assert!(matches!(flat.rules["list"], Expr::Trail(_, _, false)));

        let err = refusal(
            json!({}),
            json!({ "list": ["trail", ",", "named", "flat"] }),
        );
        assert!(
            err.contains("`trail` pin must be a boolean, got a string"),
            "{err}"
        );
        let err = refusal(json!({}), json!({ "list": ["trail", ","] }));
        assert!(
            err.contains("`trail` takes 2 or 3 operands, got 1"),
            "{err}"
        );

        // The JSON text is the case, not a re-serialised value: `1.0` and
        // `-0.0` would not survive a round trip through a JS number.
        let cases = [
            (
                r#"["trail",42,"named","flat"]"#,
                "expected a string, got 42",
            ),
            (
                r#"["trail",",","bad-selector","flat"]"#,
                "unknown selector `bad-selector`",
            ),
            (
                r#"["trail",",","named",{"b":1,"a":2}]"#,
                "`trail` pin must be a boolean, got an object",
            ),
            (
                r#"["trail",",","named",1.0]"#,
                "`trail` pin must be a boolean, got a number",
            ),
            (
                r#"["trail",",","named",-0.0]"#,
                "`trail` pin must be a boolean, got a number",
            ),
            (
                r#"["trail",",","named",[1.0]]"#,
                "`trail` pin must be a boolean, got an array",
            ),
            (
                r#"["trail",",","named",null]"#,
                "`trail` pin must be a boolean, got null",
            ),
        ];
        for (expr, expected) in cases {
            let raw = format!(
                r#"{{"format":"et-doc-rules/1","indent":2,"tokens":[","],"rules":{{"list":{expr}}}}}"#
            );
            // `Package::load` parses the same way; serde_json adds the
            // position, as the CLI adds the path, around the shared body.
            let err = serde_json::from_str::<Package>(&raw)
                .err()
                .expect("package must be refused")
                .to_string();
            let body = err.rsplit_once(" at line ").map_or(&*err, |(body, _)| body);
            assert_eq!(body, expected, "{expr}");
        }
    }

    #[test]
    fn trail_min_defaults_to_two_and_requires_v4_when_declared() {
        let raw = json!({"format": "et-doc-rules/4", "indent": 2, "rules": {}});
        let pkg = serde_json::from_value::<Package>(raw.clone()).expect("v4 loads");
        assert_eq!(pkg.trail_min, 2);
        let mut declared = raw.clone();
        declared["trail_min"] = json!(1);
        let pkg = serde_json::from_value::<Package>(declared).expect("v4 declaration loads");
        assert_eq!(pkg.trail_min, 1);
        for format in ["et-doc-rules/1", "et-doc-rules/2", "et-doc-rules/3"] {
            let mut raw = raw.clone();
            raw["format"] = json!(format);
            raw["trail_min"] = json!(1);
            let err = serde_json::from_value::<Package>(raw)
                .err()
                .expect("below v4 refuses trail_min");
            assert_eq!(
                err.to_string(),
                "`trail_min` requires package format et-doc-rules/4"
            );
        }
        let mut raw = raw;
        raw["trail_min"] = json!(1.5);
        let err = serde_json::from_value::<Package>(raw)
            .err()
            .expect("a fraction is not a count");
        assert_eq!(
            err.to_string(),
            "`trail_min` must be a non-negative safe integer"
        );
    }

    #[test]
    fn source_partitions_require_v3_a_list_of_kinds_and_disjoint_roles() {
        let raw = json!({"format": "et-doc-rules/3", "indent": 2, "rules": {}});
        serde_json::from_value::<Package>(raw.clone()).expect("v3 with no declaration loads");
        for value in [json!([]), json!(["prose_run"])] {
            let mut raw = raw.clone();
            raw["source_partitions"] = value;
            serde_json::from_value::<Package>(raw).expect("v3 declaration loads");
        }
        for format in ["et-doc-rules/1", "et-doc-rules/2"] {
            for value in [json!([]), json!(["prose_run"])] {
                let mut raw = raw.clone();
                raw["format"] = json!(format);
                raw["source_partitions"] = value;
                let err = serde_json::from_value::<Package>(raw)
                    .err()
                    .expect("below v3 refuses declaration");
                assert!(
                    err.to_string()
                        .contains("`source_partitions` requires package format et-doc-rules/3"),
                    "{err}"
                );
            }
        }
        for value in [json!(null), json!("prose_run"), json!({}), json!([1])] {
            let mut raw = raw.clone();
            raw["source_partitions"] = value;
            assert!(serde_json::from_value::<Package>(raw).is_err());
        }
        let mut overlap = raw.clone();
        overlap["source_partitions"] = json!(["gap"]);
        overlap["comments"] = json!(["gap"]);
        let err = serde_json::from_value::<Package>(overlap)
            .err()
            .expect("comments overlap");
        assert!(
            err.to_string()
                .contains("`source_partitions` and `comments` must not overlap"),
            "{err}"
        );
        let mut overlap = raw;
        overlap["source_partitions"] = json!(["gap"]);
        overlap["whitespace_nodes"] = json!(["gap"]);
        let err = serde_json::from_value::<Package>(overlap)
            .err()
            .expect("whitespace overlap");
        assert!(
            err.to_string()
                .contains("`source_partitions` and `whitespace_nodes` must not overlap"),
            "{err}"
        );
    }

    #[test]
    fn whitespace_nodes_load_at_format_3() {
        let mut raw = json!({"format": "et-doc-rules/3", "indent": 2, "rules": {}});
        serde_json::from_value::<Package>(raw.clone()).expect("v3 with no whitespace_nodes");
        raw["whitespace_nodes"] = json!(["gap"]);
        serde_json::from_value::<Package>(raw).expect("v3 with whitespace_nodes");
    }
}
