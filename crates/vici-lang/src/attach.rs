//! Comment attachment and blank-line measurement.
//!
//! Comments arrive as ordinary children. The runtime -- not the package --
//! consumes them, by one language-independent rule: a comment alone on its
//! line becomes a leading item of the next sibling that is not punctuation,
//! and a comment sharing a line with preceding code becomes a line suffix of
//! the sibling before it. A comment with nothing left to lead trails the last
//! non-punctuation sibling instead. The one exception is a package's own
//! `comment_before` list: a comment directly after one of those items moves in
//! front of it, unless the item is the node's first.
//!
//! They are consumed exactly once and in order, so the partition the linearity
//! invariant asks for still holds; the package simply never sees them.
//!
//! Comment nodes are usually leaves with `text`. tree-sitter-rust's
//! `line_comment` / `block_comment` are interior nodes instead (the `//` token
//! is a child; the body is only in the source range). When `text` is missing
//! we slice `source[start..end]` and strip a trailing newline so a doc
//! comment whose range includes the line ending does not emit an extra blank.

use crate::pkg::Package;
use crate::tree::Node;

pub struct Comment {
    pub text: String,
    /// Blank lines between this comment and whatever precedes it.
    pub blanks: usize,
}

/// One direct child of a node, with the comments the runtime attached to it.
pub struct Item<'a> {
    pub node: &'a Node,
    pub lead: Vec<Comment>,
    pub suffix: Vec<String>,
    pub after: Vec<Comment>,
    /// Blank lines before this item, counting from its first leading comment.
    pub blanks: usize,
    /// Blank lines between the last leading comment and the item itself.
    pub gap: usize,
    /// Whether the source had a line break before this item (before its first
    /// leading comment, if any). The source-mirroring breaks (`srcline` /
    /// `srcsoft`) read this.
    pub line_break: bool,
}

impl Item<'_> {
    pub fn decorated(&self) -> bool {
        !self.lead.is_empty() || !self.suffix.is_empty() || !self.after.is_empty()
    }
}

fn comment_text(node: &Node, src: &[u8]) -> String {
    if let Some(text) = &node.text {
        return text.clone();
    }
    let end = comment_content_end(node, src);
    let Some(bytes) = src.get(node.start..end) else {
        return String::new();
    };
    std::str::from_utf8(bytes).unwrap_or("").to_string()
}

/// Where the bytes a comment prints stop. A leaf prints its whole `text`, so a
/// line feed it ends in (jq's `# a\` goes on over one) is not a gap as well.
fn comment_content_end(node: &Node, src: &[u8]) -> usize {
    if node.text.is_some() {
        return node.end;
    }
    let mut end = node.end.min(src.len());
    while end > node.start && matches!(src[end - 1], b'\n' | b'\r') {
        end -= 1;
    }
    end
}

/// The end of a node's own content, which is not always `node.end`: a grammar
/// may let a node swallow the line ending that terminates it. Measuring the
/// following gap from `node.end` then counts one newline too few, and `blank`
/// cannot tell "the source had a blank line here" from "the source had none"
/// -- FINDINGS 30.
///
/// **At most one line terminator comes off**, and that bound is the whole
/// difference between this working and not. Two grammars swallow different
/// amounts: tree-sitter-markdown's `atx_heading` takes exactly the newline that
/// ends its line, while tree-sitter-toml's `table_array_element` takes that
/// newline *and the blank run after it*. Walking back over all trailing
/// whitespace -- the repair FINDINGS 30 proposed and called obviously right --
/// cannot distinguish them: it hands TOML's gap a blank line the node has
/// already accounted for, and measured, that costs TOML 8 of its 23 agreements
/// while markdown drops from 4 to 0. Removing one terminator turns "the node
/// ate its own line ending" into "it did not" and leaves everything else where
/// the grammar put it.
///
/// Horizontal whitespace before the terminator comes off too, since trailing
/// spaces are not content for this purpose. The set is tab, LF, FF, CR and
/// space -- `u8::is_ascii_whitespace`, and deliberately not vertical tab,
/// matching `srcgap` in both runtimes.
/// `content_end` past the node's own subtree: the deepest non-empty descendant's
/// content end. Used only where the package declares this parent the owner of
/// the gap, because measuring every gap this way double-counts -- one source
/// blank is visible to a rule, to its parent's separator, and to the floor
/// above that, and each of them renders it. Measured at every depth: any global
/// bound greater than one is worse than one, for markdown itself. FINDINGS 30.
fn deep_end(src: &[u8], node: &Node) -> usize {
    match node.children.iter().rev().find(|c| c.end > c.start) {
        Some(last) => deep_end(src, last),
        None => content_end(src, node),
    }
}

fn content_end(src: &[u8], node: &Node) -> usize {
    let end = node.end.min(src.len());
    let start = node.start.min(end);
    let mut at = end;
    while at > start && matches!(src[at - 1], b' ' | b'\t' | 0x0C) {
        at -= 1;
    }
    if at > start && src[at - 1] == b'\n' {
        at -= 1;
    }
    if at > start && src[at - 1] == b'\r' {
        at -= 1;
    }
    while at > start && matches!(src[at - 1], b' ' | b'\t' | 0x0C) {
        at -= 1;
    }
    at
}

/// Clamp `to` rather than answering 0 for a range that runs past the source.
/// JS's loop clamps, so returning 0 here made the two runtimes disagree on any
/// tree whose node ranges exceed the source -- the fifth instance of the
/// `slice::get` returns `None` / `subarray` clamps asymmetry, and the same
/// choice `Pred::SourceMultiline` already made. Generated corpus trees never
/// exceed the source, so no gate could see it.
pub(crate) fn newlines(src: &[u8], from: usize, to: usize) -> usize {
    let to = to.min(src.len());
    if from >= to {
        return 0;
    }
    src[from..to].iter().filter(|&&b| b == b'\n').count()
}

/// A node's children, split into items with every comment attached to one of
/// them -- or, for a node that holds nothing but comments, left dangling.
pub struct Split<'a> {
    pub items: Vec<Item<'a>>,
    pub dangling: Vec<Comment>,
    /// Blank lines between the last child and the node's end.
    ///
    /// Some grammars (tree-sitter-toml's `table` is the first) include the
    /// blank line before the next sibling *inside* this node. `blank` between
    /// the parent's children cannot see that gap; a `blank` at the end of
    /// this node's rule can.
    pub trailing_blanks: usize,
}

pub fn whitespace_node(node: &Node, pkg: &Package) -> bool {
    pkg.whitespace_nodes.contains(&node.kind)
        && node.language.is_none()
        && node.children.is_empty()
        && node
            .text
            .as_ref()
            .is_some_and(|text| text.bytes().all(|b| b.is_ascii_whitespace()))
}

pub fn split<'a>(node: &'a Node, src: &[u8], pkg: &Package) -> Split<'a> {
    let mut items: Vec<Item<'a>> = Vec::new();
    let mut lead: Vec<Comment> = Vec::new();
    let mut prev_end = node.start;
    let mut shallow_end = node.start;

    for child in &node.children {
        // Keep measuring from the last real item: consumed trivia belongs to
        // one source gap, not to an item with a separator on each side.
        if whitespace_node(child, pkg) {
            continue;
        }
        let gap = newlines(src, prev_end, child.start);
        shallow_end = content_end(src, child);
        prev_end = if pkg.owns_gap_after(&node.kind, &child.kind) {
            deep_end(src, child)
        } else {
            shallow_end
        };

        if pkg.comments.contains(&child.kind) {
            let text = comment_text(child, src);
            // Suffix only when the comment shares a line with the previous
            // item's content. A node's range can include trailing trivia
            // (tree-sitter-go's statement_list swallows the newline after
            // its last statement), which would make an own-line comment
            // look adjacent if we used node.end.
            let share_line = items.last().is_some_and(|last| {
                let content_end = last.node.children.last().map_or(last.node.end, |c| c.end);
                newlines(src, content_end, child.start) == 0
            });
            match items.as_mut_slice() {
                [.., prev, last]
                    if share_line
                        && !last.line_break
                        && pkg.comment_before.contains(&last.node.kind) =>
                {
                    prev.suffix.push(text);
                }
                [.., _, last] if pkg.comment_before.contains(&last.node.kind) => {
                    // A blank between an earlier lead and the item separates
                    // the two comments now.
                    let blanks = gap.saturating_sub(1).max(last.gap);
                    // Now the first thing in front of the item, so its gap is
                    // one of the breaks before it.
                    if last.lead.is_empty() {
                        last.blanks = last.blanks.max(blanks);
                        last.line_break = true;
                    }
                    last.lead.push(Comment { text, blanks });
                    last.gap = 0;
                }
                [.., last] if share_line => last.suffix.push(text),
                _ => lead.push(Comment {
                    text,
                    blanks: gap.saturating_sub(1),
                }),
            }
            // A rust doc comment's range includes its line ending. That
            // newline belongs to the following gap, not to the comment
            // body (already stripped from `text`).
            prev_end = comment_content_end(child, src);
            shallow_end = prev_end;
            continue;
        }
        let blanks = gap.saturating_sub(1);
        let line_break = gap >= 1 || !lead.is_empty();
        // Punctuation cannot carry a leading comment: emitting it there would
        // put the comment at the wrong indent, outside the bracket it closes.
        let take = if pkg.is_token(&child.kind) {
            Vec::new()
        } else {
            std::mem::take(&mut lead)
        };
        items.push(Item {
            node: child,
            blanks: take.first().map_or(blanks, |c| c.blanks),
            gap: if take.is_empty() { 0 } else { blanks },
            lead: take,
            suffix: Vec::new(),
            after: Vec::new(),
            line_break,
        });
    }

    let mut dangling = Vec::new();
    if !lead.is_empty() {
        if let Some(host) = items
            .iter_mut()
            .rev()
            .find(|item| !pkg.is_token(&item.node.kind))
        {
            host.after = lead;
        } else if pkg.descend.contains(&node.kind) && !items.is_empty() {
            // A descend node whose only non-token children are comments
            // (a CSS `{ /* empty */ }`) has no named host. Park the
            // comments on the first token so `indent` can flush them
            // inside the brackets; prepending them as dangling would
            // move them outside the node and fail gate 3.
            items[0].after = lead;
        } else {
            // A file that is nothing but comments is still a file.
            dangling = lead;
        }
    }
    let trailing_blanks = newlines(src, shallow_end, node.end).saturating_sub(1);
    Split {
        items,
        dangling,
        trailing_blanks,
    }
}
