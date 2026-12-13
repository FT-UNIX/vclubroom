package pt.vclubroom.membership.application;

import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.spi.ClubOwnerDirectory;

/** E34-S06: which clubs still have an active owner, for the admins' orphaned-club list. */
@Component
class ClubOwnerDirectoryService implements ClubOwnerDirectory {

    private final NamedParameterJdbcTemplate jdbc;

    ClubOwnerDirectoryService(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> withOwner(Collection<UUID> clubIds) {
        if (clubIds.isEmpty()) {
            return Set.of();
        }
        return new HashSet<>(jdbc.queryForList("""
            select distinct r.club_id from membership.club_roles r
            join membership.membership_roles mr on mr.role_id = r.id
            join membership.memberships m on m.id = mr.membership_id and m.status = 'ACTIVE'
            where r.system_role = 'OWNER' and r.club_id in (:ids)
              and m.user_id not in (select user_id from membership.disabled_accounts)""",   // #1215 (MO-4, AW-5)
            new MapSqlParameterSource("ids", clubIds), UUID.class));
    }
}
