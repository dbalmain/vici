//! In-process timing driver for `harness/bench_break_propagation.py`.

#![forbid(unsafe_code)]

use std::hint::black_box;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Instant;

use docfmt::eval;
use docfmt::eval::PackageMap;
use docfmt::pkg::Package;
use docfmt::tree::TreeDoc;
use docfmt::Refusal;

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

/// `FMT_PACKAGES` first, as `docfmt` does: under `CARGO_TARGET_DIR` the
/// binary does not sit inside the checkout, so the fallback below finds no
/// `packages/` there. The benchmark script always sets it.
fn packages_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FMT_PACKAGES") {
        return PathBuf::from(dir);
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.ancestors().nth(4).map(PathBuf::from))
        .unwrap_or_default()
        .join("packages")
}
