package pt.vclubroom.shared.merge;

import static io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

/**
 * One line of a merge summary: a key the admin screen words ("POSTS"), how many moved, and, for some keys, the names
 * involved (the clubs both accounts were in).
 */
public record MergeCount(@Schema(requiredMode = REQUIRED) String key, @Schema(requiredMode = REQUIRED) int count,
                         @Schema(requiredMode = REQUIRED) List<String> names) {

    public static MergeCount of(String key, int count) {
        return new MergeCount(key, count, List.of());
    }
}
