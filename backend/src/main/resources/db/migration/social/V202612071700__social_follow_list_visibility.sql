-- E42-S08: who can see my followers and who I follow (and the counts): everyone (the default), people I follow, or only me.
create table social.follow_privacy
(
    user_id         uuid primary key,
    list_visibility varchar(16) not null check (list_visibility in ('EVERYONE', 'FOLLOWED', 'ONLY_ME'))
);
