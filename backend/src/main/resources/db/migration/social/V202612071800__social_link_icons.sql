-- E42-S04: the icons of the sites people link to, fetched by the server and kept as 32 and 64 px PNGs, per host.
create table social.link_icons
(
    host          varchar(253) primary key,
    icon_32       bytea,
    icon_64       bytea,
    checked_at    timestamptz,
    next_check_at timestamptz not null
);

create index ix_link_icons_due on social.link_icons (next_check_at);
