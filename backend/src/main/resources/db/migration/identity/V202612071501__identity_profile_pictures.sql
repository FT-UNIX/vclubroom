-- E42-S01: people choose their picture. avatar_url stays the one everyone sees (every summary reads it); these say where
-- it comes from. avatar_source null: never chosen, so the 42 picture when there is one (the default).
alter table identity.users
    add column avatar_source       varchar(16) check (avatar_source in ('FORTY_TWO', 'UPLOAD', 'INITIALS')),
    add column ft_avatar_url       text,
    add column avatar_media_id     uuid,
    add column avatar_upload_url   text;

update identity.users set ft_avatar_url = avatar_url where ft_id is not null;
update identity.users set avatar_url = null where ft_id is null;   -- only 42 ever set it; nothing else to show
