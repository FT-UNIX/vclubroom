-- #513: follow lists page in SQL, newest first: each side's index matches the list's order.
drop index social.ix_follows_followee;
create index ix_follows_followee_newest on social.follows (followee_id, created_at desc, follower_id desc);
create index ix_follows_follower_newest on social.follows (follower_id, created_at desc, followee_id desc);
