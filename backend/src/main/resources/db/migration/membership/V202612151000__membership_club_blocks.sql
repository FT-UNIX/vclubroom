-- #1142 (U-290 A, OM-4): someone a club's moderators removed and blocked: they can't join, ask to join or use an
-- invite link for this club until someone with Remove members unblocks them. Public spaces stay readable to them, as to
-- anyone logged in. reason and note are what the moderator gave (free text, shown to the person in the removal notice).
create table membership.club_blocks
(
    club_id    uuid         not null,
    user_id    uuid         not null,
    blocked_by uuid         not null,
    blocked_at timestamptz  not null,
    reason     varchar(200),
    note       varchar(1000),
    primary key (club_id, user_id)
);
create index ix_club_blocks_club on membership.club_blocks (club_id, blocked_at desc);

-- CF-2: a removal's reason and whether it was for moderation are #1519's (V202612161300: end_reason, end_for_moderation).
