-- R9V-6 (#1246): until now a personal access token or an app with events:write could make someone's calendar feed,
-- whose URL never expires, and the feed doesn't record who made it. For everyone who has had such a token or app, the
-- feed is dropped once (the URL stops working) and they're told to subscribe again (bell only, once, never why).
-- Tokens count whether revoked or not. Revoked app grants aren't kept, so the app rows that count are those still
-- stored: consents, and oauth2_authorization rows whether current or expired. Needs #1246b, which keeps tokens and
-- apps off the calendar-feed routes; without it an app could make a new feed right after.
-- Scopes are matched as whole items: tokens' are space-separated, the authorization server's comma-separated (consent
-- authorities carry SCOPE_).
with granted as (
    select user_id from identity.personal_access_tokens where ' ' || scopes || ' ' like '% events:write %'
    union
    select principal_name::uuid from public.oauth2_authorization_consent
    where ',' || authorities || ',' like '%,SCOPE_events:write,%'
      and principal_name ~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
    union
    select principal_name::uuid from public.oauth2_authorization
    where ',' || authorized_scopes || ',' like '%,events:write,%'
      and principal_name ~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
), dropped as (
    delete from calendar.feed_tokens f using granted g where f.user_id = g.user_id returning f.user_id
)
insert into notification.notifications (id, recipient_id, type, title, body, link, dedup_key, in_app, email_requested,
                                        created_at)
select gen_random_uuid(), user_id, 'CALENDAR_LINK_CHANGED', 'Your calendar link changed',
       'Calendars using the old link stopped updating. Subscribe again from Settings › Calendar.', '/settings/calendar',
       'CALENDAR_LINK_CHANGED:R9V-6', true, true, now()   -- emailed too: they subscribe again with the new link
from dropped
on conflict do nothing;
