package pt.vclubroom.group.application;

import java.util.UUID;

/**
 * A club group in the settings and in the access-rule picker. mine (#1367, R2C-21): whether the viewer is in it, so a
 * space manager is warned before choosing groups that would shut them out.
 */
public record ClubGroupView(UUID id, String name, String slug, String description, long memberCount, boolean mine) {
}
