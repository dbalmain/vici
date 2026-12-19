//! In-process timing driver for `harness/bench_break_propagation.py`.

#![forbid(unsafe_code)]

use std::hint::black_box;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Instant;

use vici_lang::eval;
use vici_lang::eval::PackageMap;
use vici_lang::pkg::Package;
use vici_lang::tree::TreeDoc;
use vici_lang::Refusal;

fn main() -> ExitCode {
    match run() {
        Ok(nanos) => {
            print!("{nanos}");
            ExitCode::SUCCESS
        }
        Err(Refusal(why)) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<u128, Refusal> {
    let mut args = std::env::args().skip(1);
    let (Some(path), Some(width), Some(iterations)) = (args.next(), args.next(), args.next())
    else {
        return Err(Refusal(
            "usage: bench_format <tree.json> <width> <iterations>".to_owned(),
        ));
    };
    let width = parse_number("width", &width)?;
    let iterations = parse_number("iterations", &iterations)?;
    let raw =
        std::fs::read_to_string(&path).map_err(|error| Refusal(format!("{path}: {error}")))?;
    let tree = TreeDoc::load(&raw).map_err(|error| Refusal(format!("malformed tree: {error}")))?;
    let directory = packages_dir();
    let packages = tree
        .languages()
        .into_iter()
        .map(|language| {
            Package::load(&directory, language).map(|package| (language.to_owned(), package))
        })
        .collect::<Result<PackageMap, _>>()?;

    for _ in 0..10 {
        black_box(eval::format(&tree, &packages, width)?);
    }
    let started = Instant::now();
    for _ in 0..iterations {
        black_box(eval::format(&tree, &packages, width)?);
    }
    Ok(started.elapsed().as_nanos())
}

fn parse_number(label: &str, value: &str) -> Result<usize, Refusal> {
    value
        .parse()
        .map_err(|_| Refusal(format!("{label} `{value}` is not a number")))
}

/// `FMT_PACKAGES` first; otherwise the checkout this executable was built
/// from, fixed at compile time. A binary moved or kept after its checkout
/// moved reads the old checkout's packages, or none: rebuild, or set
/// `FMT_PACKAGES`, which `fmt-rust` always does from its own location.
/// The benchmark script always sets it.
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
