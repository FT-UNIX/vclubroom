-- #1325 (TZ-1): "your time", an IANA zone; null is Lisbon's, the default. Reminders and other times sent show it in
-- brackets after Lisbon's when the two differ.
alter table notification.settings add column time_zone varchar(64);
