package pt.vclubroom.group.application;

import java.util.UUID;

/**
 * A club group in the settings and in the access-rule picker. mine (#1367, R2C-21): whether the viewer is in it, so a
 * space manager is warned before choosing groups that would shut them out. canEdit (#1519): whether the viewer may change
 * it (GROUP_MANAGE, and it opens no space they can't see themselves); the page shows the others read only.
 */
public record ClubGroupView(UUID id, String name, String slug, String description, long memberCount, boolean mine, boolean canEdit) {
}
