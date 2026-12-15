//! The outbox kinds an area writes for another it can't call must be that area's own (#596: clubs writes notify's,
//! discovery's and history's).

#[test]
fn clubs_writes_the_kinds_the_others_read() {
    assert_eq!(clubs::admission::MEMBER_JOINED, discovery::MEMBER_JOINED);
    assert_eq!(clubs::ownership::NOTIFY_REQUESTED, notify::dispatch::REQUESTED);
    assert_eq!(clubs::ownership::OWNER_ADDED, history::OWNER_ADDED);
    assert_eq!(clubs::ownership::OWNER_REMOVED, history::OWNER_REMOVED);
    assert_eq!(clubs::ownership::OWNER_STEPPED_DOWN, history::OWNER_STEPPED_DOWN);
}
