-- #1323: the person's primary 42 campus (42's campus id), from campus_users.is_primary at each 42 login. Staff, alumni,
-- pool and cursus facts count only for the home campus (42 Lisboa); null until the next 42 login.
alter table identity.users add column ft_campus_id bigint;
