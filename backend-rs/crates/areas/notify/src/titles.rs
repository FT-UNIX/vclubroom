//! NT-1's forum titles (#1617), built as Java's `ForumNotificationListener` builds them, so a title reads the same
//! whichever backend writes it, and an edit rewrites it in the same form (#1482): T3 `NEW_POST` "Marta posted “Kit
//! list” in Robot Lab › Posts", T1 `NEW_COMMENT` "Tiago commented on “Soldering basics” in Robot Lab" ("your post" for
//! an untitled one). A contract scenario pins them to Java's.

use domain::text::java_strip;

/// “Soldering basics” after a space, or nothing for an untitled post.
fn quoted(title: Option<&str>) -> String {
    title.map(java_strip).filter(|t| !t.is_empty()).map_or_else(String::new, |t| format!(" \u{201c}{t}\u{201d}"))
}

/// T3: who posted what, in which club and channel (nothing of the place when the club is gone).
#[must_use]
pub fn new_post(who: &str, title: Option<&str>, club: Option<&str>, channel: Option<&str>) -> String {
    let place = club
        .map_or_else(String::new, |c| format!(" in {c}{}", channel.map_or_else(String::new, |ch| format!(" › {ch}"))));
    format!("{who} posted{}{place}", quoted(title))
}

/// T1: who commented on which post, in which club.
#[must_use]
pub fn new_comment(who: &str, post_title: Option<&str>, club: Option<&str>) -> String {
    let post = match quoted(post_title) {
        q if q.is_empty() => " your post".to_owned(),
        q => q,
    };
    format!("{who} commented on{post}{}", club.map_or_else(String::new, |c| format!(" in {c}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_are_java_s() {
        assert_eq!(
            new_post("Marta", Some(" Kit list "), Some("Robot Lab"), Some("Posts")),
            "Marta posted “Kit list” in Robot Lab › Posts"
        );
        assert_eq!(new_post("Marta", None, Some("Robot Lab"), None), "Marta posted in Robot Lab");
        assert_eq!(new_post("Marta", Some("x"), None, Some("Posts")), "Marta posted “x”");
        assert_eq!(
            new_comment("Tiago", Some("Soldering basics"), Some("Robot Lab")),
            "Tiago commented on “Soldering basics” in Robot Lab"
        );
        assert_eq!(new_comment("Tiago", Some("  "), Some("Robot Lab")), "Tiago commented on your post in Robot Lab");
    }
}
