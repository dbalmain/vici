//! Documents and editors stay movable and shareable across threads and unwind
//! boundaries, whatever an interpreter checkpoints with an undo step.

use std::panic::{RefUnwindSafe, UnwindSafe};

use vici::{Document, Editor, LinearHistory, Plain};

fn check<T: Send + Sync + UnwindSafe + RefUnwindSafe>() {}

#[test]
fn documents_and_editors_keep_their_auto_traits() {
    check::<LinearHistory>();
    check::<Document>();
    check::<Editor>();
    check::<Editor<Plain>>();
}
