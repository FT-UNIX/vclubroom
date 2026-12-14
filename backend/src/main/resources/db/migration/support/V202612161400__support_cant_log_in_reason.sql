-- #1251 (AR-1, AR-2): what a "Can't log in" request says happened, so Needs you can count the people locked out
-- (LOST_42) apart from the help requests waiting over a day. Earlier requests read it from their description.
alter table support.tickets add column cant_log_in_reason varchar(20)
    check (cant_log_in_reason in ('LOST_42', 'NO_PASSWORD', 'FORGOT_PASSWORD', 'OTHER'));
update support.tickets set cant_log_in_reason = case
        when description like 'What happened: I lost access to my 42 account%' then 'LOST_42'
        when description like 'What happened: I never set a password%' then 'NO_PASSWORD'
        when description like 'What happened: I forgot my password%' then 'FORGOT_PASSWORD'
        else 'OTHER' end
    where type = 'CANT_LOG_IN';
