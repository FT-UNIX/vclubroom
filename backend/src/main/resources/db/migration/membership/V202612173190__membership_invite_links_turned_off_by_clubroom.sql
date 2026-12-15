-- #1486 (SI-3, PT-29): an invite link Clubroom turned off to be safe (its token may have been seen outside the club),
-- not one of the club's own people; the link's row says "Turned off by Clubroom on 14 Dec, to be safe."
alter table membership.invite_links add column revoked_by_clubroom boolean not null default false;
