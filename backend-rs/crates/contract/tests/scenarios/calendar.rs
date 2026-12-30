//! The calendar (Java's `CalendarController`, `ClubEventController`, `RsvpController`, `FeedTokenController`,
//! `IcalFeedController`), moving in E61-S07. Each scenario founds its own club: the owner manages its events, the
//! members answer. The calendar has its own people, as managing events takes many changes.

use std::time::{SystemTime, UNIX_EPOCH};

use contract::{Client, Mode, Person, SETTINGS, cast, person, run};
use reqwest::Method;
use serde_json::{Value, json};
use tokio::sync::OnceCell;

use crate::goals::{club, spaces};

/// The calendar's people: Cal, Cora and Cyd; Fern has only the feed's club.
struct People {
    cal: Person,
    cora: Person,
    cyd: Person,
    fern: Person,
}

static PEOPLE: OnceCell<People> = OnceCell::const_new();

async fn people() -> &'static People {
    PEOPLE
        .get_or_init(|| async {
            People {
                cal: person("cal").await,
                cora: person("cora").await,
                cyd: person("cyd").await,
                fern: person("fern").await,
            }
        })
        .await
}

/// An instant `hours` from now, to the second, as Java writes it.
#[allow(clippy::many_single_char_names)] // the algorithm's own names
pub(crate) fn at(hours: i64) -> String {
    let now = i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())).unwrap_or(0);
    let t = now + hours * 3600;
    let (days, secs) = (t.div_euclid(86_400), t.rem_euclid(86_400));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", secs / 3600, secs / 60 % 60, secs % 60)
}

/// The club's first space, waiting for it as `club` does (#1889).
async fn first_space(who: &Client, club: &str) -> String {
    let spaces = spaces(who, club).await;
    spaces.first().and_then(|s| s["id"].as_str()).expect("a space").to_owned()
}

/// A new space only the club's members read.
async fn members_space(owner: &Client, club: &str) -> String {
    let rule = json!({"level": "CLUB_MEMBERS", "groupIds": []});
    let made = owner
        .post(&format!("/api/clubs/{club}/spaces"), json!({"name": "Members", "readRule": rule, "writeRule": rule}))
        .await;
    made.status(201);
    made.body["id"].as_str().expect("the space's id").to_owned()
}

async fn schedule(owner: &Client, club: &str, body: Value) -> contract::Answer {
    owner.post(&format!("/api/clubs/{club}/events"), body).await
}

fn id(v: &Value) -> String {
    v["id"].as_str().expect("an id").to_owned()
}

fn ids(list: &Value) -> Vec<&str> {
    list.as_array().into_iter().flatten().filter_map(|e| e["id"].as_str()).collect()
}

/// The campus and club calendars, as a member who answered GOING sees them.
async fn calendars(member: &Person, club: &str, event: &str) {
    let range = format!("from={}&to={}", at(-24), at(24 * 30));
    let campus = member.browser.get(&format!("/api/calendar?{range}")).await;
    campus.status(200).matches_schema("/api/calendar");
    assert!(ids(&campus.body).contains(&event), "{}", campus.body);
    let item = campus.body.as_array().into_iter().flatten().find(|i| i["id"] == event).expect("the event");
    assert_eq!(
        (item["going"].clone(), item["myRsvp"].clone(), item["clubId"].clone()),
        (json!(1), json!("GOING"), json!(club))
    );
    // The List view's second line (#739): where, and whether it's online, but not the link.
    assert_eq!((item["location"].clone(), item["online"].clone()), (json!("Room 2"), json!(true)));
    assert!(item.get("onlineUrl").is_none(), "the link stays on the event: {item}");
    let mine = member.browser.get(&format!("/api/calendar?{range}&scope=MINE")).await;
    assert!(ids(&mine.body).contains(&event));
    let theirs = cast().await.eva.browser.get(&format!("/api/calendar?{range}&scope=mine")).await;
    assert!(!ids(&theirs.body).contains(&event), "not one of Eva's clubs");
    let of_club = member.browser.get(&format!("/api/clubs/{club}/events?{range}")).await;
    of_club.status(200).matches_schema("/api/clubs/{clubId}/events");
    assert_eq!(ids(&of_club.body), [event]);
    assert_eq!(
        (of_club.body[0]["location"].clone(), of_club.body[0]["online"].clone()),
        (json!("Room 2"), json!(true))
    );
    let too_long = format!("from={}&to={}", at(0), at(24 * 63));
    member.browser.get(&format!("/api/calendar?{too_long}")).await.problem(400, "INVALID_RANGE");
    // FullCalendar's offsets ("+01:00"), encoded as browsers do.
    let offset = member
        .browser
        .get(&format!("/api/clubs/{club}/events?from=2026-01-01T00:00:00%2B01:00&to=2026-02-01T00:00:00%2B01:00"))
        .await;
    offset.status(200);
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn an_event_is_scheduled_answered_changed_and_cancelled() {
    run(async {
        let p = people().await;
        let (owner, member) = (&p.cal, &p.cora);
        let club = club(owner, &[member]).await;
        let space = first_space(&owner.browser, &club).await;

        // Java's checks, in Java's words.
        let no_title =
            schedule(&owner.browser, &club, json!({"spaceId": space, "startsAt": at(48), "endsAt": at(50)})).await;
        no_title.problem(400, "VALIDATION_FAILED");
        assert!(
            no_title.body["errors"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|e| e["field"] == "title" && e["message"] == "must not be blank"),
            "{}",
            no_title.body
        );
        let backwards = json!({"spaceId": space, "title": "Board games", "startsAt": at(50), "endsAt": at(48)});
        schedule(&owner.browser, &club, backwards).await.problem(400, "INVALID_EVENT_TIMES");
        let by_member = json!({"spaceId": space, "title": "Board games", "startsAt": at(48), "endsAt": at(50)});
        schedule(&member.browser, &club, by_member).await.problem(403, "PERMISSION_DENIED");

        let made = schedule(
            &owner.browser,
            &club,
            json!({"spaceId": space, "title": "  Board games  ", "description": " ", "location": "Room 2",
                   "onlineUrl": "https://meet.example/x", "startsAt": at(48), "endsAt": at(50)}),
        )
        .await;
        made.status(201).matches_schema("/api/clubs/{clubId}/events");
        let event = id(&made.body);
        assert_eq!(made.body["title"], "Board games", "stripped");
        assert_eq!(made.body["description"], Value::Null, "blank is null");
        assert_eq!(made.body["clubId"], club.as_str());
        assert_eq!(made.body["status"], "SCHEDULED");
        assert_eq!((made.body["canManage"].clone(), made.body["canRsvp"].clone()), (json!(true), json!(true)));
        assert_eq!((made.body["going"].clone(), made.body["myRsvp"].clone()), (json!(0), Value::Null));

        // A member answers, and sees the counts move.
        let seen = member.browser.get(&format!("/api/events/{event}")).await;
        seen.status(200).matches_schema("/api/events/{eventId}");
        assert_eq!(seen.body["canManage"], false);
        let going = member.browser.put(&format!("/api/events/{event}/rsvp"), json!({"status": "GOING"})).await;
        going.status(200).matches_schema("/api/events/{eventId}/rsvp");
        assert_eq!((going.body["going"].clone(), going.body["myRsvp"].clone()), (json!(1), json!("GOING")));
        if SETTINGS.mode == Mode::Routed {
            // #1119 (CE-1): the meeting link only once going (Rust only; Java showed it to every reader).
            assert_eq!((seen.body["onlineUrl"].clone(), seen.body["hasOnlineUrl"].clone()), (Value::Null, json!(true)));
            assert_eq!(going.body["onlineUrl"], "https://meet.example/x");
        }
        member.browser.put(&format!("/api/events/{event}/rsvp"), json!({})).await.problem(400, "VALIDATION_FAILED");
        let interested = owner.browser.put(&format!("/api/events/{event}/rsvp"), json!({"status": "INTERESTED"})).await;
        assert_eq!((interested.body["going"].clone(), interested.body["interested"].clone()), (json!(1), json!(1)));
        let who = owner.browser.get(&format!("/api/events/{event}/attendees")).await;
        who.status(200).matches_schema("/api/events/{eventId}/attendees");
        let statuses: Vec<&str> =
            who.body.as_array().into_iter().flatten().filter_map(|a| a["status"].as_str()).collect();
        assert_eq!(statuses, ["GOING", "INTERESTED"], "going first: {}", who.body);
        assert_eq!(who.body[0]["user"]["id"], member.id.as_str());
        let only_going = owner.browser.get(&format!("/api/events/{event}/attendees?status=GOING")).await;
        assert_eq!(only_going.body.as_array().map(Vec::len), Some(1));
        // #1334 (VS-1): across a block, the list leaves the person out; the counts stay the same for everyone.
        member.browser.send(Method::PUT, &format!("/api/me/blocks/{}", owner.id), None).await.status(204);
        let blocked = owner.browser.get(&format!("/api/events/{event}/attendees?status=GOING")).await;
        assert_eq!(blocked.body.as_array().map(Vec::len), Some(0), "{}", blocked.body);
        assert_eq!(owner.browser.get(&format!("/api/events/{event}")).await.body["going"], 1);
        member.browser.send(Method::DELETE, &format!("/api/me/blocks/{}", owner.id), None).await.status(204);

        calendars(member, &club, &event).await;

        // The owner moves it; a member can't.
        let change = json!({"title": "Chess", "startsAt": at(72), "endsAt": at(74)});
        member
            .browser
            .send(Method::PATCH, &format!("/api/events/{event}"), Some(change.clone()))
            .await
            .problem(403, "PERMISSION_DENIED");
        let moved = owner.browser.send(Method::PATCH, &format!("/api/events/{event}"), Some(change)).await;
        moved.status(200).matches_schema("/api/events/{eventId}");
        assert_eq!((moved.body["title"].clone(), moved.body["location"].clone()), (json!("Chess"), Value::Null));
        let range = format!("from={}&to={}", at(-24), at(24 * 30));
        let listed = member.browser.get(&format!("/api/clubs/{club}/events?{range}")).await;
        assert_eq!((listed.body[0]["location"].clone(), listed.body[0]["online"].clone()), (Value::Null, json!(false)));
        assert_eq!(moved.body["going"], 1, "answers stay");

        // Withdrawn, then cancelled: no more answers or changes.
        let withdrawn = member.browser.delete(&format!("/api/events/{event}/rsvp")).await;
        withdrawn.status(200);
        assert_eq!((withdrawn.body["going"].clone(), withdrawn.body["myRsvp"].clone()), (json!(0), Value::Null));
        let cancelled = owner.browser.post(&format!("/api/events/{event}/cancel"), json!({"reason": " Rain "})).await;
        cancelled.status(200).matches_schema("/api/events/{eventId}/cancel");
        assert_eq!(
            (cancelled.body["status"].clone(), cancelled.body["cancelReason"].clone()),
            (json!("CANCELLED"), json!("Rain"))
        );
        assert_eq!(
            (cancelled.body["canManage"].clone(), cancelled.body["canRsvp"].clone()),
            (json!(false), json!(false))
        );
        owner.browser.post(&format!("/api/events/{event}/cancel"), json!({})).await.problem(422, "EVENT_CANCELLED");
        member
            .browser
            .put(&format!("/api/events/{event}/rsvp"), json!({"status": "GOING"}))
            .await
            .problem(422, "RSVP_CLOSED");
        owner.browser.get(&format!("/api/events/{}", uuid_zero())).await.problem(404, "EVENT_NOT_FOUND");
    });
}

fn uuid_zero() -> &'static str {
    "00000000-0000-0000-0000-000000000000"
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_members_space_keeps_its_events_from_others() {
    run(async {
        let p = people().await;
        let (owner, outsider) = (&p.cyd, &p.cora);
        let mine = club(owner, &[]).await;
        let space = members_space(&owner.browser, &mine).await;
        let made = schedule(
            &owner.browser,
            &mine,
            json!({"spaceId": space, "title": "Members only", "startsAt": at(30), "endsAt": at(31)}),
        )
        .await;
        made.status(201);
        let event = id(&made.body);
        outsider.browser.get(&format!("/api/events/{event}")).await.problem(403, "SPACE_READ_DENIED");
        outsider.browser.get(&format!("/api/events/{event}/attendees")).await.problem(403, "SPACE_READ_DENIED");
        outsider
            .browser
            .put(&format!("/api/events/{event}/rsvp"), json!({"status": "GOING"}))
            .await
            .problem(403, "SPACE_READ_DENIED");
        let range = format!("from={}&to={}", at(-1), at(24 * 7));
        let campus = outsider.browser.get(&format!("/api/calendar?{range}")).await;
        assert!(!ids(&campus.body).contains(&event.as_str()), "hidden from the campus calendar");
        let admin = cast().await.admin.get(&format!("/api/calendar?{range}")).await;
        assert!(ids(&admin.body).contains(&event.as_str()), "administrators read every space");

        // A space of another club, or none.
        let elsewhere = club(&p.cora, &[]).await;
        let theirs = first_space(&p.cora.browser, &elsewhere).await;
        let wrong = json!({"spaceId": theirs, "title": "Elsewhere", "startsAt": at(30), "endsAt": at(31)});
        schedule(&owner.browser, &mine, wrong).await.problem(422, "SPACE_NOT_IN_CLUB");
        let none = json!({"spaceId": uuid_zero(), "title": "Nowhere", "startsAt": at(30), "endsAt": at(31)});
        schedule(&owner.browser, &mine, none).await.problem(404, "SPACE_NOT_FOUND");

        // A token needs the events scopes.
        let reader = owner.token(&["events:read"]).await;
        Client::token(&reader).get(&format!("/api/events/{event}")).await.status(200);
        let wrong_scope = owner.token(&["clubs:read"]).await;
        Client::token(&wrong_scope).get(&format!("/api/events/{event}")).await.problem(403, "INSUFFICIENT_SCOPE");
    });
}

/// vinnie's folding, as biweekly writes a property line (`NAME:value`, without its line end): 75 UTF-16 units a line, a
/// space to continue (counted), spaces at a fold kept on the line, a surrogate pair kept whole.
fn folded(line: &str) -> String {
    let units: Vec<u16> = line.encode_utf16().collect();
    let space = |u: u16| u == 0x20;
    let mut out: Vec<u16> = Vec::new();
    let mut current = 0;
    let mut i = 0;
    while i < units.len() {
        if current >= 75 {
            let mut j = i;
            while j < units.len() - 1 && space(units[j]) {
                j += 1;
            }
            if j >= units.len() - 1 && space(units[j.min(units.len() - 1)]) {
                out.extend_from_slice(&units[i..]);
                break;
            }
            if (0xDC00..=0xDFFF).contains(&units[j]) {
                j += 1;
            }
            out.extend_from_slice(&units[i..j]);
            if j >= units.len() {
                break;
            }
            out.extend_from_slice(&[0x0D, 0x0A, 0x20]);
            out.push(units[j]);
            current = 2;
            i = j + 1;
            continue;
        }
        out.push(units[i]);
        current += 1;
        i += 1;
    }
    String::from_utf16(&out).expect("UTF-16")
}

fn escaped(text: &str) -> String {
    text.replace('\\', "\\\\").replace(',', "\\,").replace(';', "\\;").replace("\r\n", "\\n").replace('\n', "\\n")
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_personal_feed_lists_my_clubs_events_until_it_is_replaced_or_dropped() {
    run(async {
        let fern = &people().await.fern;
        let feed = fern.browser.get("/api/me/calendar-feed").await;
        feed.status(200).matches_schema("/api/me/calendar-feed");
        assert_eq!((feed.body["url"].clone(), feed.body["createdAt"].clone()), (Value::Null, Value::Null));

        let club = club(fern, &[]).await;
        let space = first_space(&fern.browser, &club).await;
        // Text that escapes and folds: commas, a semicolon, a backslash, lines, an emoji across a fold, spaces at one.
        let description = format!(
            "Bring dice, cards; snacks\\drinks.\nSecond line {}😀 and   then more words to fold again",
            "x".repeat(37)
        );
        let first = schedule(
            &fern.browser,
            &club,
            json!({"spaceId": space, "title": "Game night", "description": description, "onlineUrl": "https://meet.example/a,b",
                   "startsAt": "2030-01-10T18:00:00Z", "endsAt": "2030-01-10T21:30:00Z"}),
        )
        .await;
        first.status(201);
        let second = schedule(
            &fern.browser,
            &club,
            json!({"spaceId": space, "title": "Picnic", "location": "Park", "startsAt": at(24 * 10), "endsAt": at(24 * 10 + 2)}),
        )
        .await;
        second.status(201);
        let (a, b) = (id(&first.body), id(&second.body));
        fern.browser.post(&format!("/api/events/{b}/cancel"), json!({})).await.status(200);
        // 2030 is past the feed's 180 days: only the picnic is in it.
        let made = fern.browser.post("/api/me/calendar-feed", json!({})).await;
        made.status(200).matches_schema("/api/me/calendar-feed");
        let url = made.body["url"].as_str().expect("the feed's URL").to_owned();
        assert!(made.body["createdAt"].is_string());
        let path = url.split_once("/ical/").map(|(_, p)| format!("/ical/{p}")).expect("an /ical/ URL");
        assert!(std::path::Path::new(&path).extension().is_some_and(|e| e == "ics"), "{url}");

        let got = Client::anonymous().get(&path).await;
        got.status(200);
        let content_type = got.header("content-type").unwrap_or("").to_ascii_lowercase().replace(' ', "");
        assert_eq!(content_type, "text/calendar;charset=utf-8");
        assert_eq!(got.header("cache-control"), Some("private, max-age=900"));
        let body = String::from_utf8(got.bytes.clone()).expect("UTF-8");
        let club_name =
            fern.browser.get(&format!("/api/events/{b}")).await.body["clubName"].as_str().expect("a name").to_owned();
        let picnic = fern.browser.get(&format!("/api/events/{b}")).await;
        let stamp = |iso: &str| {
            iso.replace(['-', ':'], "").split('.').next().unwrap_or_default().trim_end_matches('Z').to_owned() + "Z"
        };
        let public = url.split_once("/ical/").map(|(base, _)| base.to_owned()).expect("the base");
        let mut expected = String::new();
        for line in [
            "BEGIN:VCALENDAR".to_owned(),
            "VERSION:2.0".to_owned(),
            "PRODID:-//Clubroom//Clubroom App//EN".to_owned(),
            "BEGIN:VEVENT".to_owned(),
            format!("UID:{b}@vclubroom"),
            format!("SUMMARY:{}", escaped(&format!("[{club_name}] Picnic"))),
            "LOCATION:Park".to_owned(),
            format!("DTSTART:{}", stamp(picnic.body["startsAt"].as_str().unwrap_or_default())),
            format!("DTEND:{}", stamp(picnic.body["endsAt"].as_str().unwrap_or_default())),
            format!("URL:{}", escaped(&format!("{public}/events/{b}"))),
            "STATUS:CANCELLED".to_owned(),
            "END:VEVENT".to_owned(),
            "END:VCALENDAR".to_owned(),
        ] {
            expected.push_str(&folded(&line));
            expected.push_str("\r\n");
        }
        let without_stamp: String = body.split_inclusive("\r\n").filter(|l| !l.starts_with("DTSTAMP:")).collect();
        assert_eq!(without_stamp, expected);
        assert_eq!(body.matches("DTSTAMP:").count(), 1);

        // Escaping and folding, checked on the 2030 event moved into the window.
        let soon = json!({"title": "Game night", "description": description, "onlineUrl": "https://meet.example/a,b",
                          "startsAt": at(24 * 20), "endsAt": at(24 * 20 + 3)});
        fern.browser.send(Method::PATCH, &format!("/api/events/{a}"), Some(soon)).await.status(200);
        let body = String::from_utf8(Client::anonymous().get(&path).await.bytes).expect("UTF-8");
        let want_description = folded(&format!("DESCRIPTION:{}", escaped(&description)));
        assert!(body.contains(&format!("\r\n{want_description}\r\n")), "{body}");
        assert!(body.contains(&format!("\r\n{}\r\n", folded("LOCATION:https://meet.example/a\\,b"))), "{body}");
        assert!(body.find(&format!("UID:{b}")) < body.find(&format!("UID:{a}")), "by start, the picnic first: {body}");

        // A new URL replaces the old one, and dropping it ends it, at once (no cache keeps it).
        let again = fern.browser.post("/api/me/calendar-feed", json!({})).await;
        let new_path = again.body["url"]
            .as_str()
            .and_then(|u| u.split_once("/ical/"))
            .map(|(_, p)| format!("/ical/{p}"))
            .expect("a URL");
        Client::anonymous().get(&path).await.status(404);
        Client::anonymous().get(&new_path).await.status(200);
        fern.browser.delete("/api/me/calendar-feed").await.status(204);
        Client::anonymous().get(&new_path).await.status(404);
        let gone = fern.browser.get("/api/me/calendar-feed").await;
        assert_eq!(gone.body["createdAt"], Value::Null);
    });
}

#[test]
#[ignore = "needs a running stack (HARNESS_BASE_URL, HARNESS_ADMIN_PASSWORD)"]
fn a_cover_is_measured_after_its_upload_completes() {
    run(async {
        let p = people().await;
        let owner = &p.cyd;
        let club = club(owner, &[]).await;
        let space = first_space(&owner.browser, &club).await;
        let cover = crate::presence::upload(&owner.browser, "EVENT_COVER").await;
        let made = schedule(
            &owner.browser,
            &club,
            json!({"spaceId": space, "title": "Cover", "startsAt": at(30), "endsAt": at(31), "coverMediaId": cover}),
        )
        .await;
        made.status(201);
        assert!(
            made.body["cover"].get("width").is_some(),
            "the size is always there, null until measured: {}",
            made.body
        );
        let event = id(&made.body);
        // The media role measures it after the completion commits (E62-S03); the test PNG is 1 by 1.
        let mut seen = Value::Null;
        for _ in 0..50 {
            seen = owner.browser.get(&format!("/api/events/{event}")).await.body["cover"].clone();
            if seen["width"] != Value::Null {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        assert_eq!((&seen["width"], &seen["height"]), (&json!(1), &json!(1)), "{seen}");
    });
}
