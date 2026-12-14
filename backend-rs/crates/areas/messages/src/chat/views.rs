//! Chat messages as their readers see them, built set-based: one page or one message, whatever the number of readers.
//! A push is one shared copy (every reaction counted, no "my" reactions); an answer is its asker's (reactions from
//! people blocked either way with them left out, their own always counted).

use std::collections::{BTreeMap, HashMap, HashSet};

use identity::UserSummary;
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use super::http::{ChatMessageView, ReplyPreview};
use crate::rules::{REPLY_PREVIEW, preview};
use crate::views::{Blocks, Files};

/// A stored chat message.
#[derive(Debug, Clone)]
pub struct Row {
    pub id: i64,
    pub channel_id: Uuid,
    pub club_id: Uuid,
    pub author_id: Uuid,
    pub era: i32,
    pub body: String,
    pub media_ids: Vec<Uuid>,
    pub client_nonce: Uuid,
    pub created_at: OffsetDateTime,
    pub edited_at: Option<OffsetDateTime>,
    pub deleted_at: Option<OffsetDateTime>,
    pub system_kind: Option<String>,
    pub reply_to_id: Option<i64>,
}

/// Messages by id.
pub async fn rows(conn: &mut PgConnection, ids: &[i64]) -> Result<HashMap<i64, Row>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let found = sqlx::query_as!(
        Row,
        "SELECT id, channel_id, club_id, author_id, era, body, media_ids, client_nonce, created_at, edited_at,
                deleted_at, system_kind, reply_to_id
         FROM chat.messages WHERE id = ANY($1)",
        ids
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(found.into_iter().map(|r| (r.id, r)).collect())
}

/// Who sees a view: one person (their answer), or everyone on the topic (a push).
#[derive(Clone, Copy)]
pub enum Viewer<'a> {
    Me(Uuid, &'a Blocks),
    Everyone,
}

/// A page's data, loaded once.
pub struct Page {
    rows: Vec<Row>,
    quoted: HashMap<i64, Row>,
    reactions: HashMap<i64, Vec<(Uuid, String)>>,
    people: HashMap<Uuid, UserSummary>,
    media: HashMap<Uuid, media::View>,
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
        let mut reactions: HashMap<i64, Vec<(Uuid, String)>> = HashMap::new();
        if !ids.is_empty() {
            for r in sqlx::query!(
                "SELECT message_id, user_id, emoji FROM chat.reactions WHERE message_id = ANY($1) ORDER BY created_at",
                &ids
            )
            .fetch_all(&mut *conn)
            .await?
            {
                reactions.entry(r.message_id).or_default().push((r.user_id, r.emoji));
            }
        }
        let mut people: HashSet<Uuid> = rows.iter().map(|m| m.author_id).collect();
        people.extend(quoted.values().map(|q| q.author_id));
        let people: Vec<Uuid> = people.into_iter().collect();
        let people = identity::summaries(&mut *conn, &people).await?;
        let file_ids: Vec<Uuid> =
            rows.iter().filter(|m| m.deleted_at.is_none()).flat_map(|m| m.media_ids.iter().copied()).collect();
        let media = media::views(&mut *conn, files.public, files.objects, &file_ids, now).await?;
        Ok(Self { rows, quoted, reactions, people, media })
    }

    #[must_use]
    pub fn view(&self, viewer: Viewer<'_>) -> Vec<ChatMessageView> {
        self.rows.iter().map(|m| self.one(m, viewer)).collect()
    }

    fn one(&self, m: &Row, viewer: Viewer<'_>) -> ChatMessageView {
        let deleted = m.deleted_at.is_some();
        let mut counts: BTreeMap<String, i64> = BTreeMap::new();
        let mut mine = Vec::new();
        for (who, emoji) in self.reactions.get(&m.id).map_or(&[][..], Vec::as_slice) {
            let counted = match viewer {
                Viewer::Everyone => true,
                Viewer::Me(me, blocks) => {
                    if *who == me {
                        mine.push(emoji.clone());
                    }
                    *who == me || !blocks.either(*who)
                }
            };
            if counted {
                *counts.entry(emoji.clone()).or_default() += 1;
            }
        }
        ChatMessageView {
            id: m.id,
            channel_id: m.channel_id,
            era: m.era,
            author: self.people.get(&m.author_id).cloned(),
            body: (!deleted).then(|| m.body.clone()),
            media: if deleted {
                Vec::new()
            } else {
                m.media_ids.iter().filter_map(|id| self.media.get(id).cloned()).collect()
            },
            client_nonce: m.client_nonce,
            deleted,
            created_at: m.created_at,
            edited_at: m.edited_at,
            system_kind: m.system_kind.clone(),
            reply_to: m.reply_to_id.and_then(|q| self.quoted.get(&q)).map(|q| ReplyPreview {
                id: q.id,
                author: self.people.get(&q.author_id).cloned(),
                body: q.deleted_at.is_none().then(|| preview(&q.body, REPLY_PREVIEW)),
                deleted: q.deleted_at.is_some(),
            }),
            reaction_counts: counts,
            my_reactions: mine,
        }
    }
}
