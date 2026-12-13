-- #1110, #1246 R9V-1 (U-153 A, PM-4): "Show my status". Off: others always see me offline, with no status.
alter table social.settings add column show_status boolean not null default true;
