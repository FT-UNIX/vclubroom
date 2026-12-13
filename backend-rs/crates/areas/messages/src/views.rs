//! What a list of conversations or a page of messages looks like to one person, built set-based: a fixed handful
//! of queries whatever the number of conversations or messages (Java built each conversation with its own queries).

use std::collections::{BTreeMap, HashMap, HashSet};

use identity::UserSummary;
use platform::objects::ObjectStore;
use platform::storage::PublicFiles;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::access;
use crate::http::{ConversationView, MessageView, ReplyPreview};
use crate::rules::{self, REPLY_PREVIEW};

/// Unread counts stop here (a badge says "99+").
pub const UNREAD_CAP: i64 = 100;

/// Where files are: public ones at a plain address, private ones signed.
#[derive(Clone, Copy)]
pub struct Files<'a> {
    pub public: &'a PublicFiles,
    pub objects: Option<&'a ObjectStore>,
}

/// A stored message.
#[derive(Debug, Clone)]
pub struct Row {
    pub id: i64,
    pub conversation_id: Uuid,
    pub author_id: Uuid,
    pub body: String,
    pub created_at: OffsetDateTime,
    pub edited_at: Option<OffsetDateTime>,
    pub deleted_at: Option<OffsetDateTime>,
    pub system: bool,
    pub reply_to_id: Option<i64>,
    pub media_ids: Vec<Uuid>,
    pub client_nonce: Option<Uuid>,
}

/// Whom `me` blocked, and who blocked `me`.
pub struct Blocks {
    pub mine: HashSet<Uuid>,
    pub theirs: HashSet<Uuid>,
}

impl Blocks {
    pub async fn of(conn: &mut PgConnection, me: Uuid) -> Result<Self, sqlx::Error> {
        let rows = sqlx::query!(
            "SELECT blocker_id, blocked_id FROM identity.blocks WHERE blocker_id = $1 OR blocked_id = $1",
            me
        )
        .fetch_all(&mut *conn)
        .await?;
        let mut b = Self { mine: HashSet::new(), theirs: HashSet::new() };
        for r in rows {
            if r.blocker_id == me {
                b.mine.insert(r.blocked_id);
            } else {
                b.theirs.insert(r.blocker_id);
            }
        }
        Ok(b)
    }

    /// Each of `people`'s blocks, in one query.
    pub async fn of_many(conn: &mut PgConnection, people: &[Uuid]) -> Result<HashMap<Uuid, Self>, sqlx::Error> {
        let mut all: HashMap<Uuid, Self> =
            people.iter().map(|p| (*p, Self { mine: HashSet::new(), theirs: HashSet::new() })).collect();
        if people.is_empty() {
            return Ok(all);
        }
        for r in sqlx::query!(
            "SELECT blocker_id, blocked_id FROM identity.blocks WHERE blocker_id = ANY($1) OR blocked_id = ANY($1)",
            people
        )
        .fetch_all(&mut *conn)
        .await?
        {
            if let Some(b) = all.get_mut(&r.blocker_id) {
                b.mine.insert(r.blocked_id);
            }
            if let Some(b) = all.get_mut(&r.blocked_id) {
                b.theirs.insert(r.blocker_id);
            }
        }
        Ok(all)
    }

    #[must_use]
    pub fn either(&self, other: Uuid) -> bool {
        self.mine.contains(&other) || self.theirs.contains(&other)
    }
}

/// Messages by id, as they're stored.
pub async fn rows(conn: &mut PgConnection, ids: &[i64]) -> Result<HashMap<i64, Row>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let found = sqlx::query_as!(
        Row,
        "SELECT id, conversation_id, author_id, body, created_at, edited_at, deleted_at, system, reply_to_id, media_ids,
                client_nonce
         FROM conversation.messages WHERE id = ANY($1)",
        ids
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(found.into_iter().map(|r| (r.id, r)).collect())
}

/// A page's data, loaded once for any number of readers: what differs per reader (blocked reactors, their own
/// reactions, "from blocked") is derived in memory, where Java built every reader's view with its own queries.
pub struct Page {
    rows: Vec<Row>,
    quoted: HashMap<i64, Row>,
    /// Per message, who reacted with what, oldest first.
    reactions: HashMap<i64, Vec<(Uuid, String)>>,
    people: HashMap<Uuid, UserSummary>,
    logins: HashMap<Uuid, String>,
    media: HashMap<Uuid, media::View>,
    /// When each participant joined each conversation of the page (#1405): what they may read starts then.
    joined: HashMap<(Uuid, Uuid), OffsetDateTime>,
}

impl Page {
    pub async fn load(
        conn: &mut PgConnection,
        files: Files<'_>,
        rows: Vec<Row>,
        now: OffsetDateTime,
    ) -> Result<Self, sqlx::Error> {
        let ids: Vec<i64> = rows.iter().map(|m| m.id).collect();
        let quoted_ids: Vec<i64> = rows.iter().filter_map(|m| m.reply_to_id).collect();
        let quoted = self::rows(conn, &quoted_ids).await?;
        let conversations: Vec<Uuid> =
            rows.iter().map(|m| m.conversation_id).collect::<HashSet<_>>().into_iter().collect();
        let joined = sqlx::query!(
            "SELECT conversation_id, user_id, joined_at FROM conversation.participants WHERE conversation_id = ANY($1)",
            &conversations
        )
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|p| ((p.conversation_id, p.user_id), p.joined_at))
        .collect();
        let mut reactions: HashMap<i64, Vec<(Uuid, String)>> = HashMap::new();
        if !ids.is_empty() {
            for r in sqlx::query!(
                "SELECT message_id, user_id, emoji FROM conversation.reactions WHERE message_id = ANY($1)
                 ORDER BY created_at",
                &ids
            )
            .fetch_all(&mut *conn)
            .await?
            {
                reactions.entry(r.message_id).or_default().push((r.user_id, r.emoji));
            }
        }
        let live = rows.iter().filter(|m| m.deleted_at.is_none());
        let mut people: HashSet<Uuid> = rows.iter().map(|m| m.author_id).collect();
        people.extend(live.clone().flat_map(|m| rules::mentions(&m.body)));
        for q in quoted.values() {
            people.insert(q.author_id);
            if q.deleted_at.is_none() {
                people.extend(rules::mentions(&q.body));
            }
        }
        let people: Vec<Uuid> = people.into_iter().collect();
        let people = identity::summaries(&mut *conn, &people).await?;
        let logins = people.iter().map(|(id, s)| (*id, s.login.clone())).collect();
        let file_ids: Vec<Uuid> = live.flat_map(|m| m.media_ids.iter().copied()).collect();
        let media = media::views(&mut *conn, files.public, files.objects, &file_ids, now).await?;
        Ok(Self { rows, quoted, reactions, people, logins, media, joined })
    }

    /// The page as `viewer` sees it, in the order loaded.
    #[must_use]
    pub fn view(&self, viewer: Uuid, blocks: &Blocks) -> Vec<MessageView> {
        self.rows.iter().map(|m| self.one(m, viewer, blocks)).collect()
    }

    fn one(&self, m: &Row, viewer: Uuid, blocks: &Blocks) -> MessageView {
        let deleted = m.deleted_at.is_some();
        let mut counts: BTreeMap<String, i64> = BTreeMap::new();
        let mut mine = Vec::new();
        for (who, emoji) in self.reactions.get(&m.id).map_or(&[][..], Vec::as_slice) {
            if *who == viewer {
                mine.push(emoji.clone());
            }
            if !blocks.either(*who) {
                *counts.entry(emoji.clone()).or_default() += 1;
            }
        }
        MessageView {
            id: m.id,
            conversation_id: m.conversation_id,
            author: self.people.get(&m.author_id).cloned(),
            body: (!deleted).then(|| m.body.clone()),
            created_at: m.created_at,
            edited_at: m.edited_at,
            deleted,
            system: m.system,
            reply_to: m.reply_to_id.and_then(|q| self.quoted.get(&q)).map(|q| {
                // #1405: a message from before the viewer joined stays unread through a reply; not a participant, none.
                let before = self.joined.get(&(m.conversation_id, viewer)).is_none_or(|at| q.created_at < *at);
                ReplyPreview {
                    id: q.id,
                    author: if before { None } else { self.people.get(&q.author_id).cloned() },
                    body: (!before && q.deleted_at.is_none())
                        .then(|| rules::preview(&rules::plain(&q.body, &self.logins), REPLY_PREVIEW)),
                    deleted: !before && q.deleted_at.is_some(), // nothing of it, not even that it went
                    before_you_joined: before,
                }
            }),
            reaction_counts: counts,
            my_reactions: mine,
            media: if deleted {
                Vec::new()
            } else {
                m.media_ids.iter().filter_map(|id| self.media.get(id).cloned()).collect()
            },
            mentions: if deleted {
                Vec::new()
            } else {
                rules::mentions(&m.body).iter().filter_map(|id| self.people.get(id).cloned()).collect()
            },
            client_nonce: m.client_nonce,
            from_blocked: !m.system && blocks.mine.contains(&m.author_id),
        }
    }
}

/// Messages as `viewer` sees them, in the order given.
pub async fn messages(
    conn: &mut PgConnection,
    files: Files<'_>,
    viewer: Uuid,
    blocks: &Blocks,
    page: &[Row],
    now: OffsetDateTime,
) -> Result<Vec<MessageView>, sqlx::Error> {
    if page.is_empty() {
        return Ok(Vec::new());
    }
    Ok(Page::load(conn, files, page.to_vec(), now).await?.view(viewer, blocks))
}

/// Per conversation, the others still in it (oldest first) and the people invited back and not answered yet.
async fn people_of(
    conn: &mut PgConnection,
    me: Uuid,
    ids: &[Uuid],
) -> Result<(HashMap<Uuid, Vec<Uuid>>, HashMap<Uuid, Vec<Uuid>>), sqlx::Error> {
    let mut others_of: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for o in sqlx::query!(
        "SELECT conversation_id, user_id FROM conversation.participants
         WHERE conversation_id = ANY($1) AND left_at IS NULL AND user_id <> $2 ORDER BY joined_at, user_id",
        ids,
        me
    )
    .fetch_all(&mut *conn)
    .await?
    {
        others_of.entry(o.conversation_id).or_default().push(o.user_id);
    }
    let mut invited_of: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for i in sqlx::query!(
        "SELECT conversation_id, user_id FROM conversation.group_invites
         WHERE conversation_id = ANY($1) AND decided_at IS NULL ORDER BY invited_at",
        ids
    )
    .fetch_all(&mut *conn)
    .await?
    {
        invited_of.entry(i.conversation_id).or_default().push(i.user_id);
    }
    Ok((others_of, invited_of))
}

/// Conversations as `me` sees them, in the order given; any I'm not in (or left) are skipped.
pub async fn conversations(
    conn: &mut PgConnection,
    files: Files<'_>,
    me: Uuid,
    ids: &[Uuid],
    now: OffsetDateTime,
) -> Result<Vec<ConversationView>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let blocks = Blocks::of(conn, me).await?;
    let blocked: Vec<Uuid> = blocks.mine.iter().copied().collect();
    let found = sqlx::query!(
        r#"SELECT c.id, c.kind, c.title, c.created_by, c.last_message_at, c.picture_id, c.description,
                  p.last_read_message_id,
                  last.id AS "last_id?",
                  (SELECT count(*) FROM (
                       SELECT 1 FROM conversation.messages m
                       WHERE m.conversation_id = c.id AND m.author_id <> $1 AND m.deleted_at IS NULL AND NOT m.system
                         AND m.id > coalesce(p.last_read_message_id, 0) AND NOT m.author_id = ANY($3)
                         AND m.created_at >= p.joined_at
                       LIMIT $4) u) AS "unread!"
           FROM conversation.conversations c
           JOIN conversation.participants p ON p.conversation_id = c.id AND p.user_id = $1 AND p.left_at IS NULL
           LEFT JOIN LATERAL (
               SELECT m.id FROM conversation.messages m
               WHERE m.conversation_id = c.id AND m.created_at >= p.joined_at AND (m.system OR NOT m.author_id = ANY($3))
               ORDER BY m.id DESC LIMIT 1) last ON true
           WHERE c.id = ANY($2)"#,
        me,
        ids,
        &blocked,
        UNREAD_CAP
    )
    .fetch_all(&mut *conn)
    .await?;
    let present: Vec<Uuid> = found.iter().map(|c| c.id).collect();
    let (others_of, invited_of) = people_of(conn, me, &present).await?;

    // Who I may still write to: every direct conversation's other person, in one question.
    let direct_others: Vec<Uuid> = found
        .iter()
        .filter(|c| c.kind == "DIRECT")
        .filter_map(|c| others_of.get(&c.id).and_then(|o| o.first().copied()))
        .collect();
    let writable = access::allowed(&mut *conn, me, &direct_others).await?;

    let mut people: Vec<Uuid> = others_of.values().flatten().copied().collect();
    people.extend(invited_of.values().flatten().copied());
    people.sort_unstable();
    people.dedup();
    let summaries = identity::summaries(&mut *conn, &people).await?;
    let pictures: Vec<Uuid> = found.iter().filter_map(|c| c.picture_id).collect();
    let pictures = media::views(&mut *conn, files.public, files.objects, &pictures, now).await?;
    let last_ids: Vec<i64> = found.iter().filter_map(|c| c.last_id).collect();
    let last_rows = rows(conn, &last_ids).await?;
    let ordered: Vec<Row> = last_ids.iter().filter_map(|id| last_rows.get(id).cloned()).collect();
    let last_views: HashMap<i64, MessageView> =
        messages(conn, files, me, &blocks, &ordered, now).await?.into_iter().map(|v| (v.id, v)).collect();

    let by_id: HashMap<Uuid, _> = found.into_iter().map(|c| (c.id, c)).collect();
    Ok(ids
        .iter()
        .filter_map(|id| by_id.get(id))
        .map(|c| {
            let others = others_of.get(&c.id).map_or(&[][..], Vec::as_slice);
            let group = c.kind == "GROUP";
            ConversationView {
                id: c.id,
                kind: if group { "GROUP" } else { "DIRECT" },
                title: c.title.clone(),
                people: others.iter().filter_map(|u| summaries.get(u).cloned()).collect(),
                last_message: c.last_id.and_then(|m| last_views.get(&m).cloned()),
                unread: i32::try_from(c.unread).unwrap_or(i32::MAX),
                last_read_message_id: c.last_read_message_id,
                can_write: !others.is_empty() && (group || others.iter().all(|o| writable.contains(o))),
                last_message_at: c.last_message_at,
                created_by: c.created_by,
                picture: c.picture_id.and_then(|p| pictures.get(&p).cloned()),
                description: c.description.clone(),
                has_blocked_participant: group && others.iter().any(|o| blocks.mine.contains(o)),
                invited: invited_of
                    .get(&c.id)
                    .map_or(&[][..], Vec::as_slice)
                    .iter()
                    .filter_map(|u| summaries.get(u).cloned())
                    .collect(),
                mentionable: others.iter().copied().filter(|o| !blocks.either(*o)).collect(),
            }
        })
        .collect())
}
