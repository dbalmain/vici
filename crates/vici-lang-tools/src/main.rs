//! `fmt-rust <tree.json> <width>`: format a corpus tree to stdout.
//!
//! Non-zero exit means "I refuse to format this", which is a legitimate
//! answer: an unknown node type, a rule that does not account for every child,
//! or a package that is missing.

#![forbid(unsafe_code)]

use std::path::PathBuf;
use std::process::ExitCode;

use vici_lang::eval;
use vici_lang::eval::PackageMap;
use vici_lang::pkg::Package;
use vici_lang::tree::TreeDoc;
use vici_lang::Refusal;

fn main() -> ExitCode {
    match run() {
        Ok(text) => {
            print!("{text}");
            ExitCode::SUCCESS
        }
        Err(Refusal(why)) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<String, Refusal> {
    let mut args = std::env::args().skip(1);
    let (Some(path), Some(width)) = (args.next(), args.next()) else {
        return Err(Refusal("usage: fmt-rust <tree.json> <width>".to_owned()));
    };
    let width: usize = width
        .parse()
        .map_err(|_| Refusal(format!("width `{width}` is not a number")))?;

    let raw = std::fs::read_to_string(&path).map_err(|e| Refusal(format!("{path}: {e}")))?;
    let tree = TreeDoc::load(&raw).map_err(|error| Refusal(format!("malformed tree: {error}")))?;
    let directory = packages_dir();
    let packages = tree
        .languages()
        .into_iter()
        .map(|language| {
            Package::load(&directory, language).map(|package| (language.to_owned(), package))
        })
        .collect::<Result<PackageMap, _>>()?;
    eval::format(&tree, &packages, width)
}

/// Packages ship as data beside the runtime; the wrapper script points here.
fn packages_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FMT_PACKAGES") {
        return PathBuf::from(dir);
    }
    // The pipeline's packages, wherever the target directory is: an
    // executable's own location says nothing about the checkout once
    // `CARGO_TARGET_DIR` moves it. A missing package fails when it is loaded.
    PathBuf::from(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../languages/packages"
    ))
}
