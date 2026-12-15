-- #1097 (CG-6, R2CG-34): a finish is announced in club chat only when its member chose to: "Announce my finishes" on
-- the goal (this), or Share on one finish. The goal's own announce_finish is the club's permission, not a choice.
alter table goals.joins add column announce_finishes boolean not null default false;
