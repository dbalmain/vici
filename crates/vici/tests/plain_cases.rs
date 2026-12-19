// Regenerate deliberately with: INSTA_UPDATE=always cargo test -p vici --test plain_cases

use vici::fixtures::{parse_plain_cases, run_plain_case};

#[test]
fn plain_cases() {
    let mut snapshot = String::new();
    for case in parse_plain_cases(include_str!("fixtures/plain.vici")) {
        snapshot.push_str(&run_plain_case(&case));
    }
    insta::assert_snapshot!(snapshot);
}
