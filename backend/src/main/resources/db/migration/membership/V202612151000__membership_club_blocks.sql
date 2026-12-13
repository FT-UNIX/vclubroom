-- #1142 (U-290 A, OM-4): someone a club's moderators removed and blocked: they can't join, ask to join or use an
-- invite link for this club until someone with Remove members unblocks them. Public spaces stay readable to them, as to
-- anyone logged in. reason and note are what the moderator gave (free text, shown to the person in the removal notice).
create table membership.club_blocks
(
    club_id    uuid         not null,
    user_id    uuid         not null,
    blocked_by uuid         not null,
    blocked_at timestamptz  not null,
    reason     varchar(300),
    note       varchar(1000),
    primary key (club_id, user_id)
);
create index ix_club_blocks_club on membership.club_blocks (club_id, blocked_at desc);

-- CF-2 (#1185): why a membership was removed, when the moderator gave a reason (a moderation removal). A plain removal
-- (no reason) lets an invite link bring them back; a moderation removal doesn't (they ask to join instead).
alter table membership.memberships add column removal_reason varchar(300);
