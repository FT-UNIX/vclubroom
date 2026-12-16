package pt.vclubroom.membership.application;

import java.util.Arrays;
import java.util.List;
import pt.vclubroom.membership.api.ClubPermission;

/** The permission catalogue with the words the role editor shows (GET /api/permissions). */
public final class PermissionCatalog {

    public record PermissionInfo(ClubPermission code, String label, String description) { }

    private PermissionCatalog() {
    }

    /**
     * PERMISSION_DENIED for a club permission, in the person's words (#1768, failure-copy): "You need the “Approve
     * members” permission in Robot Lab for this.", the role editor's label; the code goes in {@code permission}
     * (#1718 had it in brackets in the detail). Rust's clubs, calendar and goals say the same.
     */
    public static pt.vclubroom.shared.error.ForbiddenException denied(ClubPermission permission, String club) {
        return new pt.vclubroom.shared.error.ForbiddenException("PERMISSION_DENIED",
            "You need the “" + label(permission) + "” permission in " + club + " for this.",
            java.util.Map.of("permission", permission.name()));
    }

    static String label(ClubPermission permission) {
        return entries().stream().filter(e -> e.code() == permission).map(PermissionInfo::label).findFirst()
            .orElse(permission.name());
    }

    public static List<PermissionInfo> entries() {
        return Arrays.stream(ClubPermission.values()).map(p -> switch (p) {
            case CLUB_SETTINGS_MANAGE -> new PermissionInfo(p, "Edit the club", "Change the profile, the images and how people join.");
            case MEMBER_APPROVE -> new PermissionInfo(p, "Approve members", "Accept or decline join requests.");
            case MEMBER_REMOVE -> new PermissionInfo(p, "Remove members", "Remove members who aren't owners.");
            case ROLE_MANAGE -> new PermissionInfo(p, "Manage roles", "Create roles and give them to members, within your own permissions.");
            case GROUP_MANAGE -> new PermissionInfo(p, "Manage groups", "Create groups and choose who is in them.");
            case SPACE_MANAGE -> new PermissionInfo(p, "Manage spaces", "Create spaces and channels, and decide who can read and write.");
            case SPACE_ACCESS_ALL -> new PermissionInfo(p, "See every space", "Read and write in every space, whatever its rules.");
            case CONTENT_MODERATE -> new PermissionInfo(p, "Moderate", "Remove and pin posts, comments and chat messages in channels you can read.");
            case EVENT_MANAGE -> new PermissionInfo(p, "Manage events", "Schedule, edit and cancel club events.");
            case GOALS_MANAGE -> new PermissionInfo(p, "Manage goals", "Start, edit, feature and archive the club's goals.");
            case EMOJI_MANAGE -> new PermissionInfo(p, "Manage emoji", "Add and remove the club's custom emoji.");
        }).toList();
    }
}
