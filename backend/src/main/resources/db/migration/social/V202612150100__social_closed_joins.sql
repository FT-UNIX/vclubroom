-- #1351 (PV-3): a join to a club that isn't open shows to friends only while its person shares those joins: it needed
-- the setting on when they joined (private_join false) and still needs it on now. closed_join says which joins those are.
alter table social.activities add column closed_join boolean not null default false;
update social.activities a set closed_join = true
where a.kind = 'JOINED_CLUB' and exists (select 1 from club.clubs c where c.id = a.club_id and c.join_policy <> 'OPEN');
