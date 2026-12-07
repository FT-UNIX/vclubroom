-- E42-S02: a 42 picture an admin removed: it can't be chosen again until the 42 picture itself changes.
alter table identity.users add column ft_avatar_removed_url text;
