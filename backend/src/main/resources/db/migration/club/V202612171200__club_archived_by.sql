-- #1393 (U-291 A): owners archive their own club, admins too; restoring (#1206, CM2-7) is for 30 days after, and the
-- club page says who archived it. Null while the club isn't archived.
alter table club.clubs add column archived_by varchar(8) check (archived_by in ('OWNERS', 'ADMIN'));
update club.clubs set archived_by = 'ADMIN' where status = 'ARCHIVED';
