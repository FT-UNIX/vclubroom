-- E42-S03: how my profile shows its links: icon and label (the default), icons only, or labels only.
alter table social.profile_looks
    add column link_style varchar(16) not null default 'ICON_AND_LABEL' check (link_style in ('ICON_AND_LABEL', 'ICONS', 'LABELS'));
