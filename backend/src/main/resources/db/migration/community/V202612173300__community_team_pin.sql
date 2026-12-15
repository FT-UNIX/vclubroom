-- #1669 (U-197 A, CG-10): the Clubroom team's pinned Community post. One at a time by construction (a one-row
-- table): pinning another replaces it. It unpins itself: readers ignore it once expires_at has passed, so nothing has
-- to run at the end. A post deleted or removed takes its pin with it, whichever backend did it (the trigger below), and
-- restoring the post doesn't bring it back. Only the Rust backend reads it.
create table community.team_pin (
    singleton  boolean     primary key default true check (singleton),
    post_id    uuid        not null references community.posts (id) on delete cascade,
    pinned_by  uuid        not null,
    pinned_at  timestamptz not null,
    expires_at timestamptz not null
);

create function community.end_team_pin() returns trigger language plpgsql as $$
begin
    delete from community.team_pin where post_id = new.id;
    return null;
end
$$;

-- java-rollback-safe: it runs after Java's update and only deletes from team_pin (new here, unmapped by Java): no Java write can fail
create trigger posts_end_team_pin after update of deleted_at, hidden_at on community.posts
    for each row when (new.deleted_at is not null or new.hidden_at is not null)
    execute function community.end_team_pin();
