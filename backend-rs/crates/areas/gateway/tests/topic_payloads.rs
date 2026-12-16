//! RT-2 (#598 F5): a TOPIC push goes to every socket on the topic that may read it, and blocks can't apply there
//! (only a SUBSCRIBERS push carries an except list). So a topic push carries ids and counts, never what someone wrote
//! or who they are: each open screen refetches what its viewer may see. One carve-out, RT-2 read as "no more than
//! history" (ux audit/2026-12-15-realtime-parity.md, RT-2): club chat's message events carry the message as the channel's history shows it to
//! anyone who may read it (a blocked person's message comes whole and the client collapses it), minus what differs
//! by reader (reaction counts and my reactions), which a reader refetches.
//!
//! Every `Push::to_topic` call in the Rust tree is listed here after its payload was read. A new call fails this test
//! until it's checked and added; a known exception names its issue and must go before /ws moves to Rust (F5b).

use std::collections::BTreeMap;
use std::path::Path;

/// (file under `crates/`, calls in it, what they push).
const CHECKED: &[(&str, usize, &str)] = &[
    (
        "areas/messages/src/chat/messages.rs",
        1,
        "message.created/updated/deleted/reactions: the message as history shows it, without reaction counts or mine",
    ),
    ("areas/posts/src/posts.rs", 1, "postId"),
    ("areas/posts/src/comments.rs", 3, "postId, commentId, parentId, commentCount"),
    ("areas/posts/src/reactions.rs", 1, "targetType, targetId, counts"),
    ("server/src/events.rs", 1, "the bridge probe's nonce"),
];

/// Calls that push content on a topic today, each with the issue that fixes it.
const KNOWN_EXCEPTIONS: &[(&str, usize, &str)] = &[];

fn calls(dir: &Path, root: &Path, found: &mut BTreeMap<String, usize>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if path.is_dir() {
            // tests push what they like; the gateway only reads pushes; platform defines to_topic
            if name != "tests"
                && name != "target"
                && path != root.join("areas/gateway")
                && path != root.join("platform")
            {
                calls(&path, root, found);
            }
        } else if path.extension().is_some_and(|e| e == "rs") {
            let text = std::fs::read_to_string(&path).unwrap();
            let n = text.matches("Push::to_topic(").count();
            if n > 0 {
                let relative = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                found.insert(relative, n);
            }
        }
    }
}

#[test]
fn every_topic_push_was_checked_for_content() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap();
    let mut found = BTreeMap::new();
    calls(&root, &root, &mut found);
    let listed: BTreeMap<String, usize> =
        CHECKED.iter().chain(KNOWN_EXCEPTIONS).map(|(file, n, _)| ((*file).to_owned(), *n)).collect();
    assert_eq!(
        found, listed,
        "a Push::to_topic call was added, moved or removed: read its payload (ids and counts only, RT-2), then update \
         CHECKED; content goes to the readers one by one (to_subscribers_of or to_user), never on the topic"
    );
}
