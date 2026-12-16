-- #1610 (U-321): when each release line (major.minor, "1.5") first started, recorded by whichever backend process starts
-- it first (Java's ReleaseStarts, the Rust services at startup). The "Clubroom has been updated" card keys on 1.5's
-- moment: Home changed then, whatever day logins move over (CLUBROOM_CUTOVER_AT).
create table identity.release_starts (
    release          varchar(16) primary key,
    first_started_at timestamptz not null
);
