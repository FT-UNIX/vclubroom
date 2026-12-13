//! Club goals (Java's `GoalService`, E36). Members see their club's goals; holders of Manage goals create, edit,
//! feature and archive them. Personal goals: members join, then tick items for themselves, and only joiners count.
//! Shared goals: joiners (or managers) tick an item for everyone. Challenges: check-ins per club day or week, with
//! streaks. Finishers are shown; who hasn't finished never is. Writes need an active club and a goal not ended.

use std::collections::{BTreeSet, HashMap, HashSet};

use clubs::{Actor, Permission};
use domain::text::{java_len, java_strip};
use sqlx::PgConnection;
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::achievements;
use crate::days::{self, Cadence};
use crate::http::{Challenge, GoalChange, GoalView, ItemView, Leaderboard, LeaderboardEntry, NewGoal};
use crate::{Error, Refusal};

pub const MAX_ITEMS: usize = 50;
/// Finishers shown per item.
const FACES: usize = 5;
/// The leaderboard's top.
const TOP: usize = 5;

#[derive(Debug, Clone)]
#[allow(clippy::struct_excessive_bools, reason = "the table's columns")]
pub(crate) struct Goal {
    pub id: Uuid,
    pub club_id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    pub progress: String,
    pub thread_post_id: Option<Uuid>,
    pub featured: bool,
    pub archived: bool,
    /// When a manager ended it (#1097: an ended challenge's board is as of that day).
    pub archived_at: Option<OffsetDateTime>,
    /// #1375 (GO-2): its last club day, if it has one.
    pub ends_on: Option<Date>,
    pub created_at: OffsetDateTime,
    pub cadence: Option<String>,
    pub leaderboard: bool,
    pub announce_finish: bool,
    /// #1391 (GL-1): when it first ended, by End goal or by its end date.
    pub first_ended_at: Option<OffsetDateTime>,
}

impl Goal {
    fn is_challenge(&self) -> bool {
        self.kind == "CHALLENGE"
    }

    fn is_shared(&self) -> bool {
        self.progress == "SHARED"
    }

    fn cadence(&self) -> Cadence {
        Cadence::of(self.cadence.as_deref())
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Item {
    pub id: Uuid,
    pub goal_id: Uuid,
    pub title: String,
    pub due_on: Option<Date>,
    pub position: i32,
    pub done_at: Option<OffsetDateTime>,
    pub done_by: Option<Uuid>,
}

/// A club's goals: the featured one first, then the newest; archived ones only when asked.
pub async fn of_club(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    archived: bool,
    now: OffsetDateTime,
) -> Result<Vec<GoalView>, Error> {
    require_member(conn, actor, club).await?;
    let goals = sqlx::query_as!(
        Goal,
        r#"SELECT id, club_id, title, description, kind, progress, thread_post_id, featured,
                  archived_at IS NOT NULL AS "archived!", archived_at, ends_on, created_at, cadence, leaderboard, announce_finish,
                  first_ended_at
           FROM goals.goals WHERE club_id = $1 AND (archived_at IS NULL) <> $2
           ORDER BY featured DESC, created_at DESC"#,
        club,
        archived
    )
    .fetch_all(&mut *conn)
    .await?;
    views(conn, actor, &goals, now).await
}

pub async fn get(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<GoalView, Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    let mut views = views(conn, actor, std::slice::from_ref(&goal), now).await?;
    Ok(views.remove(0))
}

/// A new goal, in the caller's transaction.
pub async fn create(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    new: NewGoal,
    now: OffsetDateTime,
) -> Result<GoalView, Error> {
    require_manager(conn, actor, club).await?;
    let title = text(new.title.as_deref(), 120, Refusal::Title)?;
    let kind = new.kind.unwrap_or_else(|| "MILESTONES".to_owned());
    let mut progress = new.progress.unwrap_or_else(|| "PERSONAL".to_owned());
    if !["MILESTONES", "CHECKLIST", "CHALLENGE"].contains(&kind.as_str()) {
        return Err(Refusal::KindInvalid.into());
    }
    let challenge = kind == "CHALLENGE";
    let cadence = challenge.then(|| new.cadence.unwrap_or_else(|| "DAILY".to_owned()));
    if cadence.as_deref().is_some_and(|c| c != "DAILY" && c != "WEEKLY") {
        return Err(Refusal::CadenceInvalid.into());
    }
    if challenge {
        "PERSONAL".clone_into(&mut progress); // everyone keeps their own streak
    }
    if progress != "PERSONAL" && progress != "SHARED" {
        return Err(Refusal::ProgressInvalid.into());
    }
    let items = if challenge { Vec::new() } else { new.items.unwrap_or_default() };
    if !challenge && (items.is_empty() || items.len() > MAX_ITEMS) {
        return Err(Refusal::Items.into());
    }
    let description = optional(new.description.as_deref(), 1000)?;
    let ends_on = end_date(challenge, new.ends_on, new.length_days, days::club_day(now))?;
    let id = Uuid::now_v7();
    sqlx::query!(
        "INSERT INTO goals.goals (id, club_id, title, description, kind, progress, cadence, created_by, created_at, ends_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        id,
        club,
        title,
        description,
        kind,
        progress,
        cadence,
        actor.user,
        now,
        ends_on
    )
    .execute(&mut *conn)
    .await?;
    for (position, item) in items.into_iter().enumerate() {
        let item = item.unwrap_or_default();
        let title = text(item.title.as_deref(), 160, Refusal::ItemTitle)?;
        sqlx::query!(
            "INSERT INTO goals.items (id, goal_id, title, due_on, position) VALUES ($1, $2, $3, $4, $5)",
            Uuid::now_v7(),
            id,
            title,
            item.due_on,
            i32::try_from(position).unwrap_or(i32::MAX)
        )
        .execute(&mut *conn)
        .await?;
    }
    get(conn, actor, id, now).await
}

/// Rename, describe, feature (one per club), archive, link the discussion thread, switch the leaderboard or the
/// announcement. A field left out keeps its value, so the thread can't be unlinked (Java's contract). Not refused on
/// an ended goal: a manager may still fix a typo (Java's behaviour, kept).
pub async fn change(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    change: GoalChange,
    now: OffsetDateTime,
) -> Result<GoalView, Error> {
    let goal = find(conn, id).await?;
    require_manager(conn, actor, goal.club_id).await?;
    if change.featured == Some(true) {
        sqlx::query!("UPDATE goals.goals SET featured = false WHERE club_id = $1", goal.club_id)
            .execute(&mut *conn)
            .await?;
    }
    let title = match change.title.as_deref() {
        Some(t) => text(Some(t), 120, Refusal::Title)?,
        None => goal.title.clone(),
    };
    let description = match change.description.as_deref() {
        Some(d) => optional(Some(d), 1000)?,
        None => goal.description.clone(),
    };
    let featured = if change.archived == Some(true) { false } else { change.featured.unwrap_or(goal.featured) };
    let ends_on = match change.ends_on {
        Some(Some(d)) if d < days::club_day(now) => return Err(Refusal::EndDate.into()),
        Some(set) => set,
        None => goal.ends_on,
    };
    let leaderboard = match change.leaderboard {
        Some(true) if !goal.is_challenge() => return Err(Refusal::LeaderboardChallengesOnly.into()),
        Some(on) => on,
        None => goal.leaderboard,
    };
    sqlx::query!(
        "UPDATE goals.goals SET title = $2, description = $3, featured = $4, thread_post_id = $5, leaderboard = $6,
                announce_finish = $7, archived_at = CASE WHEN $8 THEN coalesce(archived_at, $9) ELSE NULL END,
                ends_on = $10
         WHERE id = $1",
        id,
        title,
        description,
        featured,
        change.thread_post_id.or(goal.thread_post_id),
        leaderboard,
        change.announce_finish.unwrap_or(goal.announce_finish),
        change.archived.unwrap_or(goal.archived),
        now,
        ends_on
    )
    .execute(&mut *conn)
    .await?;
    // #1391: End goal tells whoever joined (not the manager who pressed it); a goal already over by date was told then.
    if change.archived == Some(true) && !goal.archived {
        crate::ended::tell(conn, id, Some(actor.user)).await?;
    }
    get(conn, actor, id, now).await
}

/// Managers delete a goal, with its items and everyone's progress.
pub async fn delete(conn: &mut PgConnection, actor: Actor, id: Uuid) -> Result<(), Error> {
    let goal = find(conn, id).await?;
    require_manager(conn, actor, goal.club_id).await?;
    sqlx::query!("DELETE FROM goals.goals WHERE id = $1", id).execute(&mut *conn).await?;
    Ok(())
}

/// Check in to a challenge for the current period, or undo it within the period. Checking in joins.
pub async fn check_in(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    done: bool,
    now: OffsetDateTime,
) -> Result<GoalView, Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    require_writable(conn, &goal, now).await?;
    if !goal.is_challenge() {
        return Err(Refusal::NotAChallenge.into());
    }
    let today = days::club_day(now);
    let period = goal.cadence().period_of(today);
    if done {
        join_quietly(conn, id, actor.user, now).await?;
        sqlx::query!(
            "INSERT INTO goals.checkins (goal_id, user_id, period, at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            id,
            actor.user,
            period,
            now
        )
        .execute(&mut *conn)
        .await?;
        let mine = check_ins(conn, id, actor.user).await?;
        let streak = days::summarize(&mine, today, goal.cadence(), 1).current;
        achievements::checked_in(conn, goal.club_id, id, actor.user, streak, now).await?;
    } else {
        sqlx::query!(
            "DELETE FROM goals.checkins WHERE goal_id = $1 AND user_id = $2 AND period = $3",
            id,
            actor.user,
            period
        )
        .execute(&mut *conn)
        .await?;
    }
    get(conn, actor, id, now).await
}

/// Join a goal, or leave it: my ticks and check-ins go with me.
pub async fn join(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    join: bool,
    now: OffsetDateTime,
) -> Result<GoalView, Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    require_writable(conn, &goal, now).await?;
    if join {
        join_quietly(conn, id, actor.user, now).await?;
    } else {
        leave(conn, id, actor.user).await?;
    }
    get(conn, actor, id, now).await
}

async fn join_quietly(conn: &mut PgConnection, goal: Uuid, user: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "INSERT INTO goals.joins (goal_id, user_id, joined_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        goal,
        user,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn leave(conn: &mut PgConnection, goal: Uuid, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query!("DELETE FROM goals.joins WHERE goal_id = $1 AND user_id = $2", goal, user).execute(&mut *conn).await?;
    sqlx::query!(
        "DELETE FROM goals.progress WHERE user_id = $2 AND item_id IN (SELECT id FROM goals.items WHERE goal_id = $1)",
        goal,
        user
    )
    .execute(&mut *conn)
    .await?;
    sqlx::query!("DELETE FROM goals.checkins WHERE goal_id = $1 AND user_id = $2", goal, user)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Tick or untick an item: for me (personal goals; ticking joins), or for everyone (shared goals).
pub async fn tick(
    conn: &mut PgConnection,
    actor: Actor,
    item_id: Uuid,
    done: bool,
    now: OffsetDateTime,
) -> Result<GoalView, Error> {
    let item = sqlx::query_as!(
        Item,
        "SELECT id, goal_id, title, due_on, position, done_at, done_by FROM goals.items WHERE id = $1",
        item_id
    )
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(Refusal::ItemNotFound)?;
    let goal = find(conn, item.goal_id).await?;
    require_member(conn, actor, goal.club_id).await?;
    require_writable(conn, &goal, now).await?;
    if goal.is_shared() {
        let joined = sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM goals.joins WHERE goal_id = $1 AND user_id = $2) AS "joined!""#,
            goal.id,
            actor.user
        )
        .fetch_one(&mut *conn)
        .await?;
        if !joined && !clubs::has_permission(&mut *conn, goal.club_id, actor, Permission::GoalsManage).await? {
            return Err(Refusal::JoinFirst.into());
        }
        if done {
            sqlx::query!(
                "UPDATE goals.items SET done_at = coalesce(done_at, $2), done_by = coalesce(done_by, $3) WHERE id = $1",
                item_id,
                now,
                actor.user
            )
            .execute(&mut *conn)
            .await?;
        } else {
            sqlx::query!("UPDATE goals.items SET done_at = NULL, done_by = NULL WHERE id = $1", item_id)
                .execute(&mut *conn)
                .await?;
        }
    } else if done {
        join_quietly(conn, goal.id, actor.user, now).await?;
        sqlx::query!(
            "INSERT INTO goals.progress (item_id, user_id, done_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
            item_id,
            actor.user,
            now
        )
        .execute(&mut *conn)
        .await?;
    } else {
        sqlx::query!("DELETE FROM goals.progress WHERE item_id = $1 AND user_id = $2", item_id, actor.user)
            .execute(&mut *conn)
            .await?;
    }
    if done {
        achievements::item_done(conn, &goal, &item, actor.user, now).await?;
    }
    get(conn, actor, goal.id, now).await
}

/// One joiner, for the leaderboard.
struct Ranked {
    user: Uuid,
    joined_at: OffsetDateTime,
    hidden: bool,
    streaks: days::Summary,
}

/// #1097 (R2CG-42): ranks for a board already in order. Ties (same current and longest streak) share a rank, and the
/// next rank skips past them (1, 1, 3); someone with no streak at all (0 and 0) gets none and isn't named.
fn ranks(board: &[&Ranked]) -> Vec<Option<i32>> {
    let mut out = Vec::with_capacity(board.len());
    let mut rank = 0;
    for (i, r) in board.iter().enumerate() {
        if r.streaks.current == 0 && r.streaks.longest == 0 {
            out.push(None);
            continue;
        }
        let tied = i > 0
            && board[i - 1].streaks.current == r.streaks.current
            && board[i - 1].streaks.longest == r.streaks.longest;
        if !tied {
            rank = i32::try_from(i + 1).unwrap_or(i32::MAX);
        }
        out.push(Some(rank));
    }
    out
}

/// A challenge's leaderboard, when its managers switched it on: by current streak, then longest, then the earliest
/// join. People who hide themselves are left out before ranking, so they don't visibly shift anyone. #1097: ties
/// share a rank, nobody at 0 is ranked or named, and an ended challenge keeps its board as of the day it ended.
pub async fn leaderboard(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    now: OffsetDateTime,
) -> Result<Leaderboard, Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    if !goal.is_challenge() || !goal.leaderboard {
        return Err(Refusal::LeaderboardOff.into());
    }
    // An ended challenge keeps its board as of its last day: when a manager ended it, or its own end date (#1375).
    let today = days::club_day(goal.archived_at.unwrap_or(now));
    let today = goal.ends_on.map_or(today, |last| today.min(last));
    let joins =
        sqlx::query!("SELECT user_id, joined_at, hide_from_leaderboard FROM goals.joins WHERE goal_id = $1", id)
            .fetch_all(&mut *conn)
            .await?;
    let mut checkins: HashMap<Uuid, BTreeSet<Date>> = HashMap::new();
    for row in
        sqlx::query!("SELECT user_id, period FROM goals.checkins WHERE goal_id = $1", id).fetch_all(&mut *conn).await?
    {
        checkins.entry(row.user_id).or_default().insert(row.period);
    }
    let rows: Vec<Ranked> = joins
        .into_iter()
        .map(|j| Ranked {
            user: j.user_id,
            joined_at: j.joined_at,
            hidden: j.hide_from_leaderboard,
            streaks: days::summarize(checkins.get(&j.user_id).unwrap_or(&BTreeSet::new()), today, goal.cadence(), 1),
        })
        .collect();
    let mut ranked: Vec<&Ranked> = rows.iter().filter(|r| !r.hidden).collect();
    ranked.sort_by(|a, b| {
        b.streaks
            .current
            .cmp(&a.streaks.current)
            .then(b.streaks.longest.cmp(&a.streaks.longest))
            .then(a.joined_at.cmp(&b.joined_at))
    });
    let rank = ranks(&ranked);
    ranked.truncate(rank.iter().take_while(|r| r.is_some()).count()); // nobody at 0 on the board
    let mine = rows.iter().find(|r| r.user == actor.user);
    // GA-2: people blocked either way aren't shown; ranks stay as everyone sees them, so one may skip (PP-2).
    let blocked = identity::blocked_either_way(&mut *conn, actor.user).await?;
    let shown: Vec<(usize, &&Ranked)> =
        ranked.iter().enumerate().filter(|(_, r)| !blocked.contains(&r.user)).take(TOP).collect();
    let mut wanted: Vec<Uuid> = shown.iter().map(|(_, r)| r.user).collect();
    wanted.extend(mine.map(|r| r.user));
    let people = identity::summaries(&mut *conn, &wanted).await?;
    let top: Vec<LeaderboardEntry> = shown
        .iter()
        .map(|&(i, r)| LeaderboardEntry {
            rank: rank[i],
            person: people.get(&r.user).cloned(),
            current_streak: r.streaks.current,
            longest_streak: r.streaks.longest,
            me: r.user == actor.user,
        })
        .collect();
    let me = mine.filter(|_| !top.iter().any(|e| e.me)).map(|r| LeaderboardEntry {
        rank: if r.hidden { None } else { ranked.iter().position(|x| x.user == r.user).and_then(|i| rank[i]) },
        person: people.get(&r.user).cloned(),
        current_streak: r.streaks.current,
        longest_streak: r.streaks.longest,
        me: true,
    });
    Ok(Leaderboard { top, me, hidden: mine.is_some_and(|r| r.hidden) })
}

/// #1097 (CG-6): "Announce my finishes" on a goal I joined, on or off.
pub async fn announce_finishes(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    on: bool,
    now: OffsetDateTime,
) -> Result<GoalView, Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    let changed = sqlx::query!(
        "UPDATE goals.joins SET announce_finishes = $3 WHERE goal_id = $1 AND user_id = $2",
        id,
        actor.user,
        on
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if changed == 0 {
        return Err(Refusal::NotJoined.into());
    }
    get(conn, actor, id, now).await
}

/// #1097 (CG-6): Share one finish in the club's chat. Needs the managers' permission and a finish of mine; chat's
/// announcement is keyed on (goal, person), so sharing twice posts once.
pub async fn share_finish(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    if !goal.announce_finish {
        return Err(Refusal::AnnounceOff.into());
    }
    let finished = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM goals.finishes WHERE goal_id = $1 AND user_id = $2) AS "f!""#,
        id,
        actor.user
    )
    .fetch_one(&mut *conn)
    .await?;
    if !finished {
        return Err(Refusal::NotFinished.into());
    }
    crate::achievements::announce(conn, &goal, actor.user, goal.is_shared(), now).await?;
    Ok(())
}

/// Hide myself from (or show myself on) a challenge's leaderboard.
pub async fn hide_from_leaderboard(
    conn: &mut PgConnection,
    actor: Actor,
    id: Uuid,
    hide: bool,
    now: OffsetDateTime,
) -> Result<Leaderboard, Error> {
    let goal = find(conn, id).await?;
    require_member(conn, actor, goal.club_id).await?;
    let changed = sqlx::query!(
        "UPDATE goals.joins SET hide_from_leaderboard = $3 WHERE goal_id = $1 AND user_id = $2",
        id,
        actor.user,
        hide
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if changed == 0 {
        return Err(Refusal::NotJoined.into());
    }
    leaderboard(conn, actor, id, now).await
}

/// What a list of goals needs besides the goals: their items, joiners, finishers, people and check-ins.
#[derive(Default)]
struct Context {
    items: HashMap<Uuid, Vec<Item>>,
    joiners: HashMap<Uuid, i32>,
    joined: HashSet<Uuid>,
    /// #1097: the goals where I chose "Announce my finishes".
    announcing: HashSet<Uuid>,
    /// #1097 (GA-2): people blocked either way with me: counted, never shown.
    blocked: HashSet<Uuid>,
    /// Per item, the joiners who finished it, in the order they did.
    finishers: HashMap<Uuid, Vec<Uuid>>,
    people: HashMap<Uuid, identity::UserSummary>,
    my_checkins: HashMap<Uuid, BTreeSet<Date>>,
    checked_in_now: HashMap<Uuid, i32>,
}

async fn context(conn: &mut PgConnection, me: Uuid, goals: &[Goal], today: Date) -> Result<Context, sqlx::Error> {
    let ids: Vec<Uuid> = goals.iter().map(|g| g.id).collect();
    let mut c = Context::default();
    for item in sqlx::query_as!(
        Item,
        "SELECT id, goal_id, title, due_on, position, done_at, done_by FROM goals.items
         WHERE goal_id = ANY($1) ORDER BY position",
        &ids
    )
    .fetch_all(&mut *conn)
    .await?
    {
        c.items.entry(item.goal_id).or_default().push(item);
    }
    for row in sqlx::query!(
        r#"SELECT goal_id, count(*)::int AS "n!", bool_or(user_id = $2) AS "mine!",
                  bool_or(user_id = $2 AND announce_finishes) AS "announcing!" FROM goals.joins
           WHERE goal_id = ANY($1) GROUP BY goal_id"#,
        &ids,
        me
    )
    .fetch_all(&mut *conn)
    .await?
    {
        c.joiners.insert(row.goal_id, row.n);
        if row.mine {
            c.joined.insert(row.goal_id);
        }
        if row.announcing {
            c.announcing.insert(row.goal_id);
        }
    }
    let item_ids: Vec<Uuid> = c.items.values().flatten().map(|i| i.id).collect();
    if !item_ids.is_empty() {
        for row in sqlx::query!(
            "SELECT p.item_id, p.user_id FROM goals.progress p JOIN goals.items i ON i.id = p.item_id
             JOIN goals.joins j ON j.goal_id = i.goal_id AND j.user_id = p.user_id
             WHERE p.item_id = ANY($1) ORDER BY p.done_at",
            &item_ids
        )
        .fetch_all(&mut *conn)
        .await?
        {
            c.finishers.entry(row.item_id).or_default().push(row.user_id);
        }
    }
    c.blocked = identity::blocked_either_way(&mut *conn, me).await?;
    let mut faces: Vec<Uuid> =
        c.finishers.values().flat_map(|f| f.iter().filter(|u| !c.blocked.contains(u)).take(FACES).copied()).collect();
    faces.extend(c.items.values().flatten().filter_map(|i| i.done_by));
    faces.sort_unstable();
    faces.dedup();
    c.people = identity::summaries(&mut *conn, &faces).await?;
    let challenge_ids: Vec<Uuid> = goals.iter().filter(|g| g.is_challenge()).map(|g| g.id).collect();
    if !challenge_ids.is_empty() {
        for row in sqlx::query!(
            "SELECT goal_id, period FROM goals.checkins WHERE goal_id = ANY($1) AND user_id = $2",
            &challenge_ids,
            me
        )
        .fetch_all(&mut *conn)
        .await?
        {
            c.my_checkins.entry(row.goal_id).or_default().insert(row.period);
        }
        for g in goals.iter().filter(|g| g.is_challenge()) {
            let n = sqlx::query_scalar!(
                r#"SELECT count(*)::int AS "n!" FROM goals.checkins c
                   JOIN goals.joins j ON j.goal_id = c.goal_id AND j.user_id = c.user_id
                   WHERE c.goal_id = $1 AND c.period = $2"#,
                g.id,
                g.cadence().period_of(today)
            )
            .fetch_one(&mut *conn)
            .await?;
            c.checked_in_now.insert(g.id, n);
        }
    }
    Ok(c)
}

fn count(n: usize) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

/// An item as `me` sees it: personal goals show my tick and the finishers' faces; shared ones who ticked it, when.
fn item_view(c: &Context, i: &Item, personal: bool, me: Uuid) -> ItemView {
    let done = c.finishers.get(&i.id).map_or(&[][..], Vec::as_slice);
    if personal {
        ItemView {
            id: i.id,
            title: i.title.clone(),
            due_on: i.due_on,
            position: i.position,
            done_by_me: done.contains(&me),
            done_count: count(done.len()),
            finishers: done
                .iter()
                .filter(|u| !c.blocked.contains(u))
                .take(FACES)
                .filter_map(|u| c.people.get(u).cloned())
                .collect(),
            ticked_by: None,
            ticked_at: None,
        }
    } else {
        ItemView {
            id: i.id,
            title: i.title.clone(),
            due_on: i.due_on,
            position: i.position,
            done_by_me: i.done_at.is_some(),
            done_count: i32::from(i.done_at.is_some()),
            finishers: Vec::new(),
            ticked_by: i.done_by.filter(|u| !c.blocked.contains(u)).and_then(|u| c.people.get(&u).cloned()),
            ticked_at: i.done_at,
        }
    }
}

fn challenge(c: &Context, g: &Goal, today: Date) -> Challenge {
    let mine = c.my_checkins.get(&g.id).cloned().unwrap_or_default();
    let s = days::summarize(&mine, today, g.cadence(), g.cadence().recent_count());
    Challenge {
        checked_in: mine.contains(&g.cadence().period_of(today)),
        checked_in_count: c.checked_in_now.get(&g.id).copied().unwrap_or(0),
        current_streak: s.current,
        longest_streak: s.longest,
        recent: s.recent,
    }
}

async fn views(
    conn: &mut PgConnection,
    actor: Actor,
    goals: &[Goal],
    now: OffsetDateTime,
) -> Result<Vec<GoalView>, Error> {
    if goals.is_empty() {
        return Ok(Vec::new());
    }
    let today = days::club_day(now);
    let c = context(conn, actor.user, goals, today).await?;
    let mut managers: HashMap<Uuid, bool> = HashMap::new();
    let mut views = Vec::with_capacity(goals.len());
    for g in goals {
        let can_manage = if let Some(can) = managers.get(&g.club_id) {
            *can
        } else {
            let can = clubs::has_permission(&mut *conn, g.club_id, actor, Permission::GoalsManage).await?;
            managers.insert(g.club_id, can);
            can
        };
        let own_items = c.items.get(&g.id).map_or(&[][..], Vec::as_slice);
        let items: Vec<ItemView> = own_items.iter().map(|i| item_view(&c, i, !g.is_shared(), actor.user)).collect();
        views.push(GoalView {
            id: g.id,
            club_id: g.club_id,
            title: g.title.clone(),
            description: g.description.clone(),
            kind: g.kind.clone(),
            progress: g.progress.clone(),
            thread_post_id: g.thread_post_id,
            featured: g.featured,
            archived: g.archived,
            ended: ended(g, today),
            ended_before: g.first_ended_at.is_some(),
            created_at: g.created_at,
            item_count: count(items.len()),
            my_done: count(items.iter().filter(|i| i.done_by_me).count()),
            joiners: c.joiners.get(&g.id).copied().unwrap_or(0),
            joined: c.joined.contains(&g.id),
            can_manage,
            items,
            cadence: g.cadence.clone(),
            challenge: g.is_challenge().then(|| challenge(&c, g, today)),
            leaderboard: g.leaderboard,
            announce_finish: g.announce_finish,
            announce_my_finishes: c.announcing.contains(&g.id),
            ends_on: g.ends_on,
        });
    }
    Ok(views)
}

pub(crate) async fn find(conn: &mut PgConnection, id: Uuid) -> Result<Goal, Error> {
    let goal = sqlx::query_as!(
        Goal,
        r#"SELECT id, club_id, title, description, kind, progress, thread_post_id, featured,
                  archived_at IS NOT NULL AS "archived!", archived_at, ends_on, created_at, cadence, leaderboard, announce_finish,
                  first_ended_at
           FROM goals.goals WHERE id = $1"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await?;
    goal.ok_or(Error::Refused(Refusal::GoalNotFound))
}

pub(crate) async fn check_ins(conn: &mut PgConnection, goal: Uuid, user: Uuid) -> Result<BTreeSet<Date>, sqlx::Error> {
    let periods =
        sqlx::query_scalar!("SELECT period FROM goals.checkins WHERE goal_id = $1 AND user_id = $2", goal, user)
            .fetch_all(&mut *conn)
            .await?;
    Ok(periods.into_iter().collect())
}

pub(crate) async fn require_member(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<(), Error> {
    if actor.admin || clubs::is_active_member(&mut *conn, club, actor.user).await? {
        Ok(())
    } else {
        Err(Refusal::MembersOnly.into())
    }
}

async fn require_manager(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<(), Error> {
    if !clubs::has_permission(&mut *conn, club, actor, Permission::GoalsManage).await? {
        return Err(Refusal::PermissionDenied.into());
    }
    match clubs::find(&mut *conn, club).await? {
        None => Err(Refusal::ClubNotFound.into()),
        Some(c) if !c.is_active() => Err(Refusal::ClubNotActive.into()),
        Some(_) => Ok(()),
    }
}

async fn require_writable(conn: &mut PgConnection, goal: &Goal, now: OffsetDateTime) -> Result<(), Error> {
    if ended(goal, days::club_day(now)) {
        return Err(Refusal::Ended.into());
    }
    match clubs::find(&mut *conn, goal.club_id).await? {
        None => Err(Refusal::ClubNotFound.into()),
        Some(c) if !c.is_active() => Err(Refusal::Ended.into()),
        Some(_) => Ok(()),
    }
}

/// Ended by a manager's End goal, or once its own end date's club day is over (#1375, GO-2). Items' due dates are
/// targets (#1097, CG-5), so a late finisher can still tick them.
fn ended(goal: &Goal, today: Date) -> bool {
    goal.archived || goal.ends_on.is_some_and(|last| last < today)
}

/// #1375: the end date a new goal asks for, from a date or (challenges) a length; never in the past.
fn end_date(
    challenge: bool,
    ends_on: Option<Date>,
    length_days: Option<i32>,
    today: Date,
) -> Result<Option<Date>, Refusal> {
    match (ends_on, length_days) {
        (Some(_), Some(_)) => Err(Refusal::EndDate),
        (Some(d), None) if d < today => Err(Refusal::EndDate),
        (Some(d), None) => Ok(Some(d)),
        (None, Some(n)) if !challenge || ![7, 30, 100].contains(&n) => Err(Refusal::LengthInvalid),
        (None, Some(n)) => Ok(Some(today + time::Duration::days(i64::from(n) - 1))),
        (None, None) => Ok(None),
    }
}

/// Required text: stripped, 1 to `max` characters (as Java counts them).
fn text(value: Option<&str>, max: usize, refusal: Refusal) -> Result<String, Refusal> {
    let clean = java_strip(value.unwrap_or(""));
    if clean.is_empty() || java_len(clean) > max {
        return Err(refusal);
    }
    Ok(clean.to_owned())
}

/// Optional text: stripped, blank is none, at most `max` characters.
fn optional(value: Option<&str>, max: usize) -> Result<Option<String>, Refusal> {
    let Some(clean) = value.map(java_strip) else { return Ok(None) };
    if java_len(clean) > max {
        return Err(Refusal::Description);
    }
    Ok((!clean.is_empty()).then(|| clean.to_owned()))
}

#[cfg(test)]
mod tests {
    use time::macros::{date, datetime};

    use super::*;

    fn goal(archived: bool) -> Goal {
        Goal {
            id: Uuid::nil(),
            club_id: Uuid::nil(),
            title: "t".into(),
            description: None,
            kind: "MILESTONES".into(),
            progress: "PERSONAL".into(),
            thread_post_id: None,
            featured: false,
            archived,
            archived_at: None,
            ends_on: None,
            created_at: datetime!(2026-12-01 00:00 UTC),
            cadence: None,
            leaderboard: false,
            announce_finish: true,
            first_ended_at: None,
        }
    }

    /// #1097 (R2CG-42): ties share a rank (1, 1, 3) and nobody at 0 is ranked.
    #[test]
    fn ties_share_a_rank_and_zeros_have_none() {
        let r = |current, longest| Ranked {
            user: Uuid::nil(),
            joined_at: datetime!(2026-12-01 00:00 UTC),
            hidden: false,
            streaks: days::Summary { current, longest, recent: Vec::new() },
        };
        let rows = [r(5, 9), r(5, 9), r(3, 3), r(3, 4), r(0, 0)];
        let board: Vec<&Ranked> = rows.iter().collect();
        assert_eq!(ranks(&board), vec![Some(1), Some(1), Some(3), Some(4), None]);
        assert_eq!(ranks(&[]), Vec::<Option<i32>>::new());
    }

    #[test]
    fn a_goal_ends_by_end_goal_or_after_its_end_date() {
        let today = date!(2026 - 12 - 10);
        assert!(ended(&goal(true), today));
        assert!(!ended(&goal(false), today), "#1097: past due dates are targets, they don't end it");
        let dated = |d| Goal { ends_on: Some(d), ..goal(false) };
        assert!(!ended(&dated(date!(2026 - 12 - 10)), today), "#1375: its last day still counts");
        assert!(ended(&dated(date!(2026 - 12 - 09)), today));
    }

    #[test]
    fn an_end_date_comes_from_a_date_or_a_challenges_length() {
        let today = date!(2026 - 12 - 10);
        assert_eq!(end_date(true, None, Some(30), today), Ok(Some(date!(2027 - 01 - 08))), "30 days, today the first");
        assert_eq!(end_date(false, Some(today), None, today), Ok(Some(today)));
        assert_eq!(end_date(false, None, None, today), Ok(None));
        assert_eq!(end_date(false, Some(date!(2026 - 12 - 09)), None, today), Err(Refusal::EndDate));
        assert_eq!(end_date(true, Some(today), Some(7), today), Err(Refusal::EndDate));
        assert_eq!(end_date(true, None, Some(14), today), Err(Refusal::LengthInvalid));
        assert_eq!(end_date(false, None, Some(30), today), Err(Refusal::LengthInvalid), "lengths are for challenges");
    }

    #[test]
    fn texts_are_stripped_and_measured_as_java_does() {
        assert_eq!(text(Some("  Read  "), 120, Refusal::Title).unwrap(), "Read");
        assert_eq!(text(Some(" "), 120, Refusal::Title).unwrap_err(), Refusal::Title);
        assert_eq!(text(None, 120, Refusal::Title).unwrap_err(), Refusal::Title);
        assert_eq!(text(Some(&"😀".repeat(61)), 120, Refusal::Title).unwrap_err(), Refusal::Title);
        assert_eq!(optional(Some("  "), 1000).unwrap(), None);
        assert_eq!(optional(Some(&"x".repeat(1001)), 1000).unwrap_err(), Refusal::Description);
    }
}
