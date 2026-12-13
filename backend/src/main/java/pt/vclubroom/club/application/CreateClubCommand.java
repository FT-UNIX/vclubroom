package pt.vclubroom.club.application;

import java.util.List;

/** joinPolicy (#1350): the founder's "How do people join?" answer, kept through approval; APPROVAL when left out (D-10). */
public record CreateClubCommand(String name, String tagline, String description, String category, List<String> tags,
                                pt.vclubroom.club.api.JoinPolicy joinPolicy) {

    public CreateClubCommand(String name, String tagline, String description, String category, List<String> tags) {
        this(name, tagline, description, category, tags, null);
    }
}