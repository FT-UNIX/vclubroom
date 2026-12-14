package pt.vclubroom.membership.application;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/**
 * E37-S04. A club both accounts are in keeps one membership with both accounts' roles (so an owner stays an owner) and
 * the earlier join date. Sanctions carry over (the design lead): if the merged-in account was last removed from a
 * club, the account that stays is removed from it too, unless it owns it (owners are never removed this way, BR-05).
 * The rest of the history, requests, invitations and invite links follow.
 */
@Component
class MembershipMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;
    private final ClubCatalog clubs;
    private final Clock clock;

    MembershipMergeStep(JdbcTemplate jdbc, ClubCatalog clubs, Clock clock) {
        this.jdbc = jdbc;
        this.clubs = clubs;
        this.clock = clock;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        Instant now = clock.instant();
        int owned = jdbc.queryForObject("""
            select count(*) from membership.memberships ms
            join membership.membership_roles mr on mr.membership_id = ms.id
            join membership.club_roles r on r.id = mr.role_id and r.system_role = 'OWNER'
            where ms.user_id = ? and ms.status = 'ACTIVE'""", Integer.class, from);

        List<UUID> removedThere = jdbc.queryForList("""
            select ms.club_id from membership.memberships ms
            where ms.user_id = ? and ms.status = 'REMOVED' and not exists (
                select 1 from membership.memberships later where later.user_id = ms.user_id and later.club_id = ms.club_id
                and later.joined_at > ms.joined_at)""", UUID.class, from);
        List<UUID> restricted = new ArrayList<>();
        for (UUID club : removedThere) {
            boolean ownsIt = jdbc.queryForObject("""
                select count(*) from membership.memberships ms
                join membership.membership_roles mr on mr.membership_id = ms.id
                join membership.club_roles r on r.id = mr.role_id and r.system_role = 'OWNER'
                where ms.user_id = ? and ms.club_id = ? and ms.status = 'ACTIVE'""", Integer.class, into, club) > 0;
            if (ownsIt) {
                continue;
            }
            jdbc.update("""
                update membership.memberships set status = 'REMOVED', ended_at = ?, ended_by = (
                    select ended_by from membership.memberships where user_id = ? and club_id = ? and status = 'REMOVED'
                    order by ended_at desc nulls last limit 1)
                where user_id = ? and club_id = ? and status = 'ACTIVE'""",
                java.sql.Timestamp.from(now), from, club, into, club);
            restricted.add(club);
        }

        // #1142: blocks carry over like removals: except from a club either account owns (the one that stays will, BR-05),
        // and none between the two accounts. The staying account's own block goes too in a club the merged one owns: it
        // takes that ownership, and an owner is never blocked.
        jdbc.update("""
            delete from membership.club_blocks b where (b.user_id = ? and b.blocked_by = ?) or (b.user_id = ? and b.blocked_by = ?)
               or (b.user_id in (?, ?) and exists (
                   select 1 from membership.memberships ms
                   join membership.membership_roles mr on mr.membership_id = ms.id
                   join membership.club_roles r on r.id = mr.role_id and r.system_role = 'OWNER'
                   where ms.user_id in (?, ?) and ms.club_id = b.club_id and ms.status = 'ACTIVE'))""",
            from, into, into, from, from, into, from, into);
        // ... and, as a removal's does, a block ends the staying account's membership there, by whoever blocked.
        for (var block : jdbc.queryForList("select club_id, blocked_by from membership.club_blocks where user_id = ?", from)) {
            UUID club = (UUID) block.get("club_id");
            int ended = jdbc.update("""
                update membership.memberships set status = 'REMOVED', ended_at = ?, ended_by = ?
                where user_id = ? and club_id = ? and status = 'ACTIVE'""",
                java.sql.Timestamp.from(now), block.get("blocked_by"), into, club);
            if (ended > 0 && !restricted.contains(club)) {
                restricted.add(club);
            }
        }

        List<UUID> both = jdbc.queryForList("""
            select f.club_id from membership.memberships f
            join membership.memberships i on i.club_id = f.club_id and i.user_id = ? and i.status = 'ACTIVE'
            where f.user_id = ? and f.status = 'ACTIVE'""", UUID.class, into, from);
        for (UUID club : both) {
            jdbc.update("""
                insert into membership.membership_roles (membership_id, role_id)
                select i.id, fr.role_id from membership.memberships i, membership.memberships f
                join membership.membership_roles fr on fr.membership_id = f.id
                where i.user_id = ? and i.club_id = ? and i.status = 'ACTIVE' and f.user_id = ? and f.club_id = ? and f.status = 'ACTIVE'
                on conflict do nothing""", into, club, from, club);
            jdbc.update("""
                update membership.memberships i set joined_at = least(i.joined_at, (select f.joined_at from membership.memberships f
                    where f.user_id = ? and f.club_id = ? and f.status = 'ACTIVE'))
                where i.user_id = ? and i.club_id = ? and i.status = 'ACTIVE'""", from, club, into, club);
            jdbc.update("delete from membership.memberships where user_id = ? and club_id = ? and status = 'ACTIVE'", from, club);
        }
        int clubsMoved = jdbc.queryForObject("select count(*) from membership.memberships where user_id = ? and status = 'ACTIVE'",
            Integer.class, from);
        m.moveDistinct("membership.memberships", "user_id", "{t}.status = 'ACTIVE'", "club_id");
        m.move("membership.memberships", "user_id");
        m.move("membership.memberships", "ended_by");
        m.moveDistinct("membership.join_requests", "user_id", "{t}.status = 'PENDING'", "club_id");
        m.move("membership.join_requests", "user_id");
        m.move("membership.join_requests", "decided_by");
        m.moveDistinct("membership.ownership_invitations", "invitee_id", "{t}.status = 'PENDING'", "club_id");
        m.move("membership.ownership_invitations", "invitee_id");
        m.move("membership.ownership_invitations", "invited_by");
        m.move("membership.invite_links", "created_by");
        m.moveDistinct("membership.club_blocks", "user_id", null, "club_id");
        m.move("membership.club_blocks", "blocked_by");
        m.moveDistinct("membership.invite_link_uses", "user_id", null, "link_id");

        return List.of(MergeCount.of("CLUBS", clubsMoved), MergeCount.of("OWNED_CLUBS", owned),
            new MergeCount("CLUBS_BOTH", both.size(), names(both)), new MergeCount("RESTRICTIONS", restricted.size(), names(restricted)));
    }

    private List<String> names(List<UUID> ids) {
        return clubs.findByIds(ids).values().stream().map(ClubSnapshot::name).sorted(Comparator.naturalOrder()).toList();
    }
}
