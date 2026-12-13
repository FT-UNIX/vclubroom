-- R9V-6 (#1246): until now a personal access token or an app with events:write could make someone's calendar feed,
-- whose URL never expires, and the feed doesn't record who made it. For everyone who has had such a token or app, the
-- feed is dropped once (the URL stops working) and they're told to subscribe again. Revoked app grants aren't kept, so
-- only current ones count; revoked tokens are.
with granted as (
    select user_id from identity.personal_access_tokens where ' ' || scopes || ' ' like '% events:write %'
    union
    select principal_name::uuid from public.oauth2_authorization_consent
    where authorities like '%events:write%' and principal_name ~ '^[0-9a-f-]{36}$'
    union
    select principal_name::uuid from public.oauth2_authorization
    where authorized_scopes like '%events:write%' and principal_name ~ '^[0-9a-f-]{36}$'
), dropped as (
    delete from calendar.feed_tokens f using granted g where f.user_id = g.user_id returning f.user_id
)
insert into notification.notifications (id, recipient_id, type, title, link, dedup_key, in_app, email_requested, created_at)
select gen_random_uuid(), user_id, 'CALENDAR_LINK_CHANGED',
       'Your calendar link changed, so calendars using the old one stopped updating. Subscribe again from Settings › Calendar.', '/settings/calendar',
       'CALENDAR_LINK_CHANGED:R9V-6', true, false, now()
from dropped
on conflict do nothing;
