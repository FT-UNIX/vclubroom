//! The forum (Java's `PostController`, `CommentController`, `ReactionController`, `FeedController`,
//! `ForumReadController`), moving in E61-S09. Each scenario founds its own club: its owner moderates, its members
//! write, and Ozzie, who isn't in it, only looks.

use std::time::Duration;

use contract::{Answer, Client, Mode, Person, RUN, SETTINGS, cast, person, run};
use reqwest::Method;
use serde_json::{Value, json};
use tokio::sync::OnceCell;

use crate::goals::club;
use crate::presence::{PNG, upload};

struct People {
    flo: Person,
    finn: Person,
    fay: Person,
    ozzie: Person,
}

static PEOPLE: OnceCell<People> = OnceCell::const_new();

async fn people() -> &'static People {
    PEOPLE
        .get_or_init(|| async {
            People {
                flo: person("flo").await,
                finn: person("finn").await,
                fay: person("fay").await,
                ozzie: person("ozzie").await,
            }
        })
        .await
}

/// The club's default space's channel of that type ("FORUM": Posts, "CHAT": Lounge).
async fn channel(who: &Client, club: &str, kind: &str) -> String {
    let spaces = who.get(&format!("/api/clubs/{club}/spaces")).await;
    spaces.status(200);
    spaces
        .body
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|s| s["channels"].as_array().into_iter().flatten())
        .find(|c| c["type"] == kind)
        .and_then(|c| c["id"].as_str())
        .expect("the default space's channel")
        .to_owned()
}

async fn publish(who: &Client, channel: &str, body: Value) -> Answer {
    who.post(&format!("/api/channels/{channel}/posts"), body).await
}

async fn patch(who: &Client, path: &str, body: Value) -> Answer {
    who.send(Method::PATCH, path, Some(body)).await
}

fn id(v: &Value) -> String {
    v["id"].as_str().expect("an id").to_owned()
}

fn ids(page: &Value) -> Vec<&str> {
    page["items"].as_array().into_iter().flatten().filter_map(|p| p["id"].as_str()).collect()
}

fn has_error(answer: &Answer, field: &str, message: &str) -> bool {
    answer.body["errors"].as_array().into_iter().flatten().any(|e| e["field"] == field && e["message"] == message)
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn posts_are_published_paged_edited_pinned_and_deleted() {
    run(async {
        let p = people().await;
        let (owner, member, outsider) = (&p.flo, &p.finn, &p.ozzie);
        let club = club(owner, &[member]).await;
        let forum = channel(&owner.browser, &club, "FORUM").await;
        let chat = channel(&owner.browser, &club, "CHAT").await;

        // Java's checks, in Java's words and order.
        publish(&member.browser, &forum, json!({"body": "  "})).await.problem(400, "EMPTY_POST");
        let long = publish(&member.browser, &forum, json!({"title": "t".repeat(141), "body": "x"})).await;
        long.problem(400, "VALIDATION_FAILED");
        assert!(has_error(&long, "title", "size must be between 0 and 140"), "{}", long.body);
        publish(&member.browser, &chat, json!({"body": "x"})).await.problem(422, "WRONG_CHANNEL_TYPE");
        publish(&member.browser, "00000000-0000-0000-0000-000000000000", json!({"body": "x"}))
            .await
            .problem(404, "CHANNEL_NOT_FOUND");
        publish(&outsider.browser, &forum, json!({"body": "x"})).await.problem(403, "CHANNEL_WRITE_DENIED");

        let first = publish(&member.browser, &forum, json!({"title": "  ", "body": "  First!  "})).await;
        first.status(201).matches_schema("/api/channels/{channelId}/posts");
        assert_eq!((first.body["title"].clone(), first.body["body"].clone()), (Value::Null, json!("First!")));
        assert_eq!(first.body["author"]["id"], member.id.as_str());
        assert_eq!(first.body["era"], 1);
        assert_eq!(
            (first.body["canEdit"].clone(), first.body["canDelete"].clone(), first.body["canPin"].clone()),
            (json!(true), json!(true), json!(false))
        );
        assert_eq!((first.body["readOnly"].clone(), first.body["commentCount"].clone()), (json!(false), json!(0)));
        let first = id(&first.body);
        let second = id(&publish(&owner.browser, &forum, json!({"title": " Rules ", "body": "Be kind"})).await.body);
        let third = id(&publish(&member.browser, &forum, json!({"body": "Third"})).await.body);

        // Newest first, two at a time; the club's feed is the same posts; a public club's posts are for anyone.
        let page = owner.browser.get(&format!("/api/channels/{forum}/posts?limit=2")).await;
        page.status(200).matches_schema("/api/channels/{channelId}/posts");
        assert_eq!(ids(&page.body), [third.as_str(), second.as_str()]);
        let cursor = page.body["nextCursor"].as_str().expect("a next page").to_owned();
        let rest = owner.browser.get(&format!("/api/channels/{forum}/posts?limit=2&cursor={cursor}")).await;
        assert_eq!((ids(&rest.body), rest.body["nextCursor"].clone()), (vec![first.as_str()], Value::Null));
        let feed = outsider.browser.get(&format!("/api/clubs/{club}/feed")).await;
        feed.status(200).matches_schema("/api/clubs/{clubId}/feed");
        assert_eq!(ids(&feed.body), [third.as_str(), second.as_str(), first.as_str()]);
        assert_eq!(feed.body["items"][0]["readOnly"], true, "Ozzie can't write here");
        let of_era = owner.browser.get(&format!("/api/clubs/{club}/feed?era=2")).await;
        assert_eq!(ids(&of_era.body), Vec::<&str>::new(), "no second era yet");
        owner.browser.get(&format!("/api/channels/{forum}/posts?cursor=nope")).await.problem(400, "INVALID_CURSOR");
        owner.browser.get(&format!("/api/channels/{chat}/posts")).await.problem(422, "WRONG_CHANNEL_TYPE");
        let one = outsider.browser.get(&format!("/api/posts/{second}")).await;
        one.status(200).matches_schema("/api/posts/{postId}");
        assert_eq!(one.body["title"], "Rules", "stripped");
        owner.browser.get("/api/posts/00000000-0000-0000-0000-000000000000").await.problem(404, "POST_NOT_FOUND");

        // Only the author edits; a post with no attachment needs text.
        patch(&owner.browser, &format!("/api/posts/{first}"), json!({"body": "Mine now"}))
            .await
            .problem(403, "NOT_AUTHOR");
        patch(&member.browser, &format!("/api/posts/{first}"), json!({"body": " "})).await.problem(400, "EMPTY_POST");
        let edited =
            patch(&member.browser, &format!("/api/posts/{first}"), json!({"title": "Hello", "body": "First"})).await;
        edited.status(200).matches_schema("/api/posts/{postId}");
        assert_eq!((edited.body["title"].clone(), edited.body["body"].clone()), (json!("Hello"), json!("First")));
        assert!(edited.body["editedAt"].is_string(), "{}", edited.body);

        // Moderators pin; members don't.
        member.browser.post(&format!("/api/posts/{third}/pin"), json!({})).await.problem(403, "CANNOT_PIN");
        owner.browser.post(&format!("/api/posts/{third}/pin"), json!({})).await.status(204);
        let pinned = member.browser.get(&format!("/api/channels/{forum}/posts/pinned")).await;
        pinned.status(200).matches_schema("/api/channels/{channelId}/posts/pinned");
        assert_eq!(pinned.body.as_array().map(|a| a.iter().map(id).collect::<Vec<_>>()), Some(vec![third.clone()]));
        assert_eq!(pinned.body[0]["pinned"], true);

        // A member can't delete someone else's post; the owner can, and it stays as a tombstone, unpinned.
        member.browser.delete(&format!("/api/posts/{second}")).await.problem(403, "CANNOT_DELETE");
        owner.browser.delete(&format!("/api/posts/{third}")).await.status(204);
        let gone = member.browser.get(&format!("/api/posts/{third}")).await;
        gone.status(200);
        assert_eq!(
            (gone.body["deleted"].clone(), gone.body["deletedByModerator"].clone(), gone.body["body"].clone()),
            (json!(true), json!(true), Value::Null)
        );
        assert_eq!(gone.body["title"], Value::Null, "E1482-1: a tombstone keeps no title either");
        assert_eq!((gone.body["pinned"].clone(), gone.body["canDelete"].clone()), (json!(false), json!(false)));
        owner.browser.delete(&format!("/api/posts/{third}")).await.problem(422, "POST_DELETED");
        patch(&member.browser, &format!("/api/posts/{third}"), json!({"body": "back"}))
            .await
            .problem(422, "POST_DELETED");
        let unpinned = member.browser.get(&format!("/api/channels/{forum}/posts/pinned")).await;
        assert_eq!(unpinned.body, json!([]));
        member.browser.delete(&format!("/api/posts/{first}")).await.status(204);
        assert_eq!(member.browser.get(&format!("/api/posts/{first}")).await.body["deletedByModerator"], false);
    });
}

/// Someone's notifications of this type, once they arrive (the forum's events reach Java's listeners).
async fn arrived(who: &Person, kind: &str) -> Vec<Value> {
    for _ in 0..40 {
        let inbox = who.browser.get("/api/notifications?limit=50").await;
        let items: Vec<Value> =
            inbox.body["items"].as_array().into_iter().flatten().filter(|i| i["type"] == kind).cloned().collect();
        if !items.is_empty() {
            return items;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Vec::new()
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
#[allow(clippy::too_many_lines)] // one scenario, start to end: the notices follow the comments through edit and delete
fn comments_and_replies_have_one_level_and_tell_the_author() {
    run(async {
        let p = people().await;
        let (owner, member, other) = (&p.flo, &p.fay, &p.finn);
        let club = club(owner, &[member, other]).await;
        let forum = channel(&owner.browser, &club, "FORUM").await;
        let post = id(&publish(&owner.browser, &forum, json!({"title": "Comment here", "body": "Go"})).await.body);
        let comments = format!("/api/posts/{post}/comments");

        let blank = member.browser.post(&comments, json!({"body": "  "})).await;
        blank.problem(400, "VALIDATION_FAILED");
        assert!(has_error(&blank, "body", "must not be blank"), "{}", blank.body);
        let top = member.browser.post(&comments, json!({"body": "  Nice  "})).await;
        top.status(201).matches_schema("/api/posts/{postId}/comments");
        assert_eq!((top.body["body"].clone(), top.body["parentId"].clone()), (json!("Nice"), Value::Null));
        assert_eq!((top.body["canEdit"].clone(), top.body["systemKind"].clone()), (json!(true), Value::Null));
        let top = id(&top.body);
        let reply = other.browser.post(&comments, json!({"body": "Agreed", "parentId": top})).await;
        reply.status(201);
        assert_eq!(reply.body["parentId"], top.as_str());
        let reply = id(&reply.body);
        member
            .browser
            .post(&comments, json!({"body": "Deeper", "parentId": reply}))
            .await
            .problem(422, "INVALID_PARENT");
        member
            .browser
            .post(&comments, json!({"body": "Lost", "parentId": "00000000-0000-0000-0000-000000000000"}))
            .await
            .problem(422, "INVALID_PARENT");

        // Oldest first, a page at a time; the post counts them.
        let page = owner.browser.get(&format!("{comments}?limit=1")).await;
        page.status(200).matches_schema("/api/posts/{postId}/comments");
        assert_eq!(ids(&page.body), [top.as_str()]);
        let cursor = page.body["nextCursor"].as_str().expect("a next page");
        let rest = owner.browser.get(&format!("{comments}?limit=1&cursor={cursor}")).await;
        assert_eq!(ids(&rest.body), [reply.as_str()]);
        assert_eq!(owner.browser.get(&format!("/api/posts/{post}")).await.body["commentCount"], 2);

        // Java's listeners still hear about it: the post's author is told of the comments, the members of the post.
        let link = format!("/posts/{post}");
        // The members share this scenario's people with others that post too: wait for this post's notice, not the first
        // NEW_POST of any post (an earlier one can arrive first and leave this one still on its way).
        let mut new_post = arrived(member, "NEW_POST").await;
        for _ in 0..40 {
            if new_post.iter().any(|n| n["link"] == link.as_str()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
            new_post = arrived(member, "NEW_POST").await;
        }
        assert!(new_post.iter().any(|n| n["link"] == link.as_str()), "{new_post:?}");
        // The owner is shared too: only this post's comments count (#1840: another scenario's "Hi" came along)
        let this_post = |all: Vec<Value>| -> Vec<Value> {
            all.into_iter().filter(|n| n["link"].as_str().is_some_and(|l| l.starts_with(link.as_str()))).collect()
        };
        let mut told = this_post(arrived(owner, "NEW_COMMENT").await);
        for _ in 0..40 {
            if told.len() >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
            told = this_post(arrived(owner, "NEW_COMMENT").await);
        }
        let said = |told: &[Value]| {
            let mut bodies: Vec<String> = told.iter().filter_map(|n| n["body"].as_str().map(str::to_owned)).collect();
            bodies.sort();
            bodies
        };
        assert_eq!(said(&told), ["Agreed", "Nice"], "{told:?}");

        // Its author edits it; the owner moderates it away; its reply stays.
        patch(&other.browser, &format!("/api/comments/{top}"), json!({"body": "Mine"}))
            .await
            .problem(403, "NOT_AUTHOR");
        let edited = patch(&member.browser, &format!("/api/comments/{top}"), json!({"body": " Very nice "})).await;
        edited.status(200).matches_schema("/api/comments/{commentId}");
        assert_eq!(edited.body["body"], "Very nice");
        other.browser.delete(&format!("/api/comments/{top}")).await.problem(403, "CANNOT_DELETE");
        owner.browser.delete(&format!("/api/comments/{top}")).await.status(204);
        owner.browser.delete(&format!("/api/comments/{top}")).await.problem(422, "COMMENT_DELETED");
        let all = owner.browser.get(&comments).await;
        assert_eq!(ids(&all.body), [top.as_str(), reply.as_str()]);
        assert_eq!(
            (all.body["items"][0]["deleted"].clone(), all.body["items"][0]["body"].clone()),
            (json!(true), Value::Null)
        );
        assert_eq!(all.body["items"][0]["deletedByModerator"], true);

        // #1482 is the Rust inbox's (inbox.rs rewrites what a notice says as the post and comments are now); the old
        // Java-only pass keeps what was written, so it skips this part, as other Rust-only checks do
        if SETTINGS.mode == Mode::Routed {
            // #1482: the notices say what the comments say now: the edit, then nothing of the deleted one
            assert_eq!(said(&arrived(owner, "NEW_COMMENT").await), ["Agreed", "This comment isn't available."]);
            let titles: Vec<String> = arrived(owner, "NEW_COMMENT")
                .await
                .iter()
                .filter_map(|n| n["title"].as_str().map(str::to_owned))
                .collect();
            assert!(titles.iter().any(|t| t.starts_with("A comment in ")), "a deleted comment's notice: {titles:?}");
            let mine = |n: &&Value| n["link"] == link.as_str();
            // NT-1 (#1617): the title Java's listener wrote (T3), and the one an edit writes, must be the same form
            let before = arrived(member, "NEW_POST").await;
            let written =
                before.iter().find(mine).and_then(|n| n["title"].as_str()).expect("the post's notice").to_owned();
            assert!(written.contains(" posted \u{201c}Comment here\u{201d} in "), "{written}");
            patch(&owner.browser, &format!("/api/posts/{post}"), json!({"title": "Renamed", "body": "Went"}))
                .await
                .status(200);
            let renamed = arrived(member, "NEW_POST").await;
            assert_eq!(
                renamed.iter().find(mine).map(|n| (n["title"].clone(), n["body"].clone())),
                Some((
                    json!(written.replace("\u{201c}Comment here\u{201d}", "\u{201c}Renamed\u{201d}")),
                    json!("Went")
                ))
            );
            // ...and the comments' T1 quote the new title
            let quoting = arrived(owner, "NEW_COMMENT").await;
            assert!(
                quoting.iter().any(|n| n["title"]
                    .as_str()
                    .is_some_and(|t| t.contains(" commented on \u{201c}Renamed\u{201d} in "))),
                "{quoting:?}"
            );
            owner.browser.delete(&format!("/api/posts/{post}")).await.status(204);
            let gone = arrived(member, "NEW_POST").await;
            let gone = gone.iter().find(mine).expect("the notice stays");
            assert!(gone["title"].as_str().is_some_and(|t| t.starts_with("A post in ")), "{gone}"); // the club, not the post
            assert_eq!(gone["body"], "This post isn't available.");
            // the comment that stays loses the post's title too (NT-1 quotes it)
            let comments_now = arrived(owner, "NEW_COMMENT").await;
            assert!(
                comments_now
                    .iter()
                    .any(|n| n["title"].as_str().is_some_and(|t| t.contains(" commented on a post in "))
                        && n["body"] == "This post isn't available."),
                "{comments_now:?}"
            );
        } else {
            owner.browser.delete(&format!("/api/posts/{post}")).await.status(204);
        }
        let feed = member.browser.get("/api/me/feed").await;
        assert!(!feed.body.to_string().contains(&post), "a deleted post leaves the feed: {}", feed.body);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn reactions_are_one_emoji_and_idempotent() {
    run(async {
        let p = people().await;
        let (owner, member) = (&p.flo, &p.finn);
        let club = club(owner, &[member]).await;
        let forum = channel(&owner.browser, &club, "FORUM").await;
        let post = id(&publish(&owner.browser, &forum, json!({"body": "React"})).await.body);
        let comment =
            id(&member.browser.post(&format!("/api/posts/{post}/comments"), json!({"body": "Hi"})).await.body);

        let options = member.browser.get("/api/reactions").await;
        options.status(200).matches_schema("/api/reactions");
        let codes: Vec<&str> =
            options.body.as_array().into_iter().flatten().filter_map(|o| o["code"].as_str()).collect();
        assert_eq!(codes, ["thumbs_up", "heart", "laugh", "party", "wow", "sad"]);

        let on_post = format!("/api/posts/{post}/reactions");
        let party = member.browser.put(&format!("{on_post}/party"), json!({})).await;
        party.status(200).matches_schema("/api/posts/{postId}/reactions/{code}");
        assert_eq!(party.body, json!({"counts": {"🎉": 1}, "mine": ["🎉"]}));
        let again = member.browser.put(&format!("{on_post}/%F0%9F%8E%89"), json!({})).await;
        assert_eq!(again.body, json!({"counts": {"🎉": 1}, "mine": ["🎉"]}), "the code and the emoji are one");
        let theirs = owner.browser.put(&format!("{on_post}/%F0%9F%A6%80"), json!({})).await;
        assert_eq!(theirs.body["counts"], json!({"🎉": 1, "🦀": 1}));
        member.browser.put(&format!("{on_post}/nope"), json!({})).await.problem(400, "UNKNOWN_REACTION");
        member.browser.put(&format!("{on_post}/:no_such_emoji:"), json!({})).await.problem(400, "UNKNOWN_REACTION");
        let removed = member.browser.delete(&format!("{on_post}/party")).await;
        removed.status(200);
        assert_eq!(removed.body, json!({"counts": {"🦀": 1}, "mine": []}));
        let seen = member.browser.get(&format!("/api/posts/{post}")).await;
        assert_eq!(
            (seen.body["reactionCounts"].clone(), seen.body["myReactions"].clone()),
            (json!({"🦀": 1}), json!([]))
        );

        let on_comment = owner.browser.put(&format!("/api/comments/{comment}/reactions/heart"), json!({})).await;
        on_comment.status(200).matches_schema("/api/comments/{commentId}/reactions/{code}");
        assert_eq!(on_comment.body, json!({"counts": {"❤️": 1}, "mine": ["❤️"]}));
        let listed = member.browser.get(&format!("/api/posts/{post}/comments")).await;
        assert_eq!(listed.body["items"][0]["reactionCounts"], json!({"❤️": 1}));
        member
            .browser
            .put("/api/comments/00000000-0000-0000-0000-000000000000/reactions/heart", json!({}))
            .await
            .problem(404, "COMMENT_NOT_FOUND");
        p.ozzie.browser.put(&format!("{on_post}/party"), json!({})).await.problem(403, "CHANNEL_WRITE_DENIED");
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn unread_counts_archived_channels_and_members_only_spaces() {
    run(async {
        let p = people().await;
        let (owner, member, outsider) = (&p.flo, &p.fay, &p.ozzie);
        let club = club(owner, &[member]).await;
        let forum = channel(&owner.browser, &club, "FORUM").await;
        publish(&owner.browser, &forum, json!({"body": "News"})).await.status(201);
        publish(&member.browser, &forum, json!({"body": "Mine, so not unread"})).await.status(201);

        let unread = member.browser.get(&format!("/api/clubs/{club}/forum-unread")).await;
        unread.status(200).matches_schema("/api/clubs/{clubId}/forum-unread");
        assert_eq!(unread.body, json!([{"channelId": forum, "unread": 1}]));
        member.browser.put(&format!("/api/channels/{forum}/posts/read"), json!({})).await.status(204);
        let read = member.browser.get(&format!("/api/clubs/{club}/forum-unread")).await;
        assert_eq!(read.body, json!([{"channelId": forum, "unread": 0}]));

        // A members-only space's forum: hidden from the feed and the counts of those who aren't in.
        let rule = json!({"level": "CLUB_MEMBERS", "groupIds": []});
        let space = owner
            .browser
            .post(&format!("/api/clubs/{club}/spaces"), json!({"name": "Members", "readRule": rule, "writeRule": rule}))
            .await;
        space.status(201);
        let space = id(&space.body);
        let inner = owner
            .browser
            .post(&format!("/api/spaces/{space}/channels"), json!({"type": "FORUM", "name": "Inner"}))
            .await;
        inner.status(201);
        let inner = id(&inner.body);
        let secret = id(&publish(&owner.browser, &inner, json!({"body": "Members only"})).await.body);
        outsider.browser.get(&format!("/api/channels/{inner}/posts")).await.problem(403, "CHANNEL_READ_DENIED");
        outsider.browser.get(&format!("/api/posts/{secret}")).await.problem(403, "CHANNEL_READ_DENIED");
        let theirs = outsider.browser.get(&format!("/api/clubs/{club}/feed")).await;
        assert!(!ids(&theirs.body).contains(&secret.as_str()), "{}", theirs.body);
        let counts = outsider.browser.get(&format!("/api/clubs/{club}/forum-unread")).await;
        assert_eq!(counts.body.as_array().map(Vec::len), Some(1), "the public forum only: {}", counts.body);
        let ours = member.browser.get(&format!("/api/clubs/{club}/feed")).await;
        assert_eq!(ids(&ours.body)[0], secret.as_str());

        // An archived channel: its posts stay for the owner, read-only; members no longer read it.
        owner.browser.post(&format!("/api/channels/{inner}/archive"), json!({})).await.status(204);
        member.browser.get(&format!("/api/channels/{inner}/posts")).await.problem(403, "CHANNEL_READ_DENIED");
        let kept = owner.browser.get(&format!("/api/channels/{inner}/posts")).await;
        kept.status(200);
        assert_eq!(kept.body["items"][0]["readOnly"], true);
        publish(&owner.browser, &inner, json!({"body": "Too late"})).await.problem(403, "CHANNEL_WRITE_DENIED");
        // #1078: nor through the club's feed or its counts; the owner still sees it there.
        let theirs = member.browser.get(&format!("/api/clubs/{club}/feed")).await;
        assert!(!ids(&theirs.body).contains(&secret.as_str()), "{}", theirs.body);
        let counts = member.browser.get(&format!("/api/clubs/{club}/forum-unread")).await;
        assert_eq!(counts.body.as_array().map(Vec::len), Some(1), "the public forum only: {}", counts.body);
        let owners = owner.browser.get(&format!("/api/clubs/{club}/feed")).await;
        assert!(ids(&owners.body).contains(&secret.as_str()), "{}", owners.body);
        let counts = owner.browser.get(&format!("/api/clubs/{club}/forum-unread")).await;
        assert_eq!(counts.body.as_array().map(Vec::len), Some(2), "{}", counts.body);

        // An unknown club.
        let nowhere = "00000000-0000-0000-0000-000000000000";
        member.browser.get(&format!("/api/clubs/{nowhere}/feed")).await.problem(404, "CLUB_NOT_FOUND");
        member.browser.get(&format!("/api/clubs/{nowhere}/forum-unread")).await.problem(404, "CLUB_NOT_FOUND");
    });
}

/// #1082: a `GROUPS` rule narrows who reads among the club's members. A campus group may hold anyone, and still lets
/// no one who isn't in the club in.
#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_campus_group_does_not_let_an_outsider_in() {
    run(async {
        let p = people().await;
        let (owner, member, outsider) = (&p.flo, &p.fay, &p.ozzie);
        let admin = &cast().await.admin;
        let club = club(owner, &[member]).await;
        let group = admin.post("/api/admin/campus-groups", json!({"name": format!("Tutors {}", *RUN)})).await;
        group.status(201);
        let group = id(&group.body);
        for who in [member, outsider] {
            admin
                .send(Method::PUT, &format!("/api/admin/campus-groups/{group}/members/{}", who.id), None)
                .await
                .status(204);
        }
        let rule = json!({"level": "GROUPS", "groupIds": [group]});
        let space = owner
            .browser
            .post(
                &format!("/api/clubs/{club}/spaces"),
                json!({"name": "Tutoring", "readRule": rule, "writeRule": rule}),
            )
            .await;
        space.status(201);
        let space = id(&space.body);
        let forum = owner
            .browser
            .post(&format!("/api/spaces/{space}/channels"), json!({"type": "FORUM", "name": "Help"}))
            .await;
        forum.status(201);
        let forum = id(&forum.body);
        let post = id(&publish(&member.browser, &forum, json!({"body": "For tutors"})).await.body);

        outsider.browser.get(&format!("/api/channels/{forum}/posts")).await.problem(403, "CHANNEL_READ_DENIED");
        outsider.browser.get(&format!("/api/posts/{post}")).await.problem(403, "CHANNEL_READ_DENIED");
        let feed = outsider.browser.get(&format!("/api/clubs/{club}/feed")).await;
        assert!(!ids(&feed.body).contains(&post.as_str()), "{}", feed.body);
        let counts = outsider.browser.get(&format!("/api/clubs/{club}/forum-unread")).await;
        assert!(
            counts.body.as_array().into_iter().flatten().all(|c| c["channelId"] != forum.as_str()),
            "{}",
            counts.body
        );
        member.browser.get(&format!("/api/posts/{post}")).await.status(200);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn attachments_are_private_and_signed() {
    run(async {
        let p = people().await;
        let (owner, member) = (&p.flo, &p.fay);
        let club = club(owner, &[member]).await;
        let forum = channel(&owner.browser, &club, "FORUM").await;
        let theirs = upload(&member.browser, "POST_ATTACHMENT").await;
        publish(&owner.browser, &forum, json!({"body": "", "mediaIds": [theirs]}))
            .await
            .problem(422, "MEDIA_NOT_ATTACHABLE");
        let cover = upload(&owner.browser, "EVENT_COVER").await;
        publish(&owner.browser, &forum, json!({"body": "x", "mediaIds": [cover]}))
            .await
            .problem(422, "MEDIA_NOT_ATTACHABLE");

        // A picture alone is a post; its file is shown at a signed address, with its name.
        let mine = upload(&owner.browser, "POST_ATTACHMENT").await;
        let made = publish(&owner.browser, &forum, json!({"title": "Look", "mediaIds": [mine]})).await;
        made.status(201).matches_schema("/api/channels/{channelId}/posts");
        assert_eq!(made.body["body"], "");
        let file = &member.browser.get(&format!("/api/posts/{}", id(&made.body))).await.body["media"][0];
        assert_eq!((file["id"].clone(), file["name"].clone()), (json!(mine), json!("me.png")), "{file}");
        let url = file["url"].as_str().expect("its address");
        assert!(url.contains("/media-private/") && url.contains("X-Amz-Signature="), "{url}");
        let fetched = contract::plain_client().get(url).send().await.expect("the file");
        assert_eq!(fetched.status(), 200, "{url}");
        assert_eq!(fetched.bytes().await.expect("its bytes").as_ref(), PNG.as_slice());

        // Deleted: the file isn't shown any more.
        owner.browser.delete(&format!("/api/posts/{}", id(&made.body))).await.status(204);
        let gone = member.browser.get(&format!("/api/posts/{}", id(&made.body))).await;
        assert_eq!(gone.body["media"], json!([]));
    });
}
