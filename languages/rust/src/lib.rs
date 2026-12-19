//! The Rust runtime: the formatter, the highlighter and the parser, as a
//! library. The executables in `main.rs` and `bin/` are thin drivers over it.

#![forbid(unsafe_code)]

pub mod align;
pub mod attach;
pub mod doc;
pub mod eval;
pub mod hl_eval;
pub mod hl_pkg;
pub mod pkg;
pub mod tree;
pub mod ts;

use std::fmt;

/// Why we will not format this file.
#[derive(Debug)]
pub struct Refusal(pub String);

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
