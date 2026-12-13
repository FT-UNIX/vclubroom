-- #1180 (QS-1, R4E-22): a club's last activity counts chat, events, answers and goal ticks, not only forum posts.
-- Once for what's already there; from now on the Rust worker brings it up to date every minute (cards::refresh_activity).
with latest as (
    select club_id, created_at as at from forum.posts where status = 'PUBLISHED'
    union all
    select club_id, created_at from chat.messages where system_kind is null
    union all
    select club_id, created_at from calendar.events
    union all
    select e.club_id, r.updated_at from calendar.rsvps r join calendar.events e on e.id = r.event_id
    union all
    select g.club_id, c.at from goals.checkins c join goals.goals g on g.id = c.goal_id
    union all
    select g.club_id, m.at from goals.milestone_marks m join goals.items i on i.id = m.item_id join goals.goals g on g.id = i.goal_id
), per_club as (select club_id, max(at) as at from latest group by club_id)
update discovery.club_cards c set last_activity_at = p.at
from per_club p
where c.club_id = p.club_id and (c.last_activity_at is null or c.last_activity_at < p.at);
