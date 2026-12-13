package pt.vclubroom.support.infrastructure;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import pt.vclubroom.support.domain.TicketType;

/** #1200: every label the backend asks the support tracker for is one deploy/forgejo/labels.txt creates. */
class ForgejoLabelsTests {

    private static Set<String> labels() throws IOException {
        return Files.readAllLines(Path.of("../deploy/forgejo/labels.txt")).stream()
            .filter(line -> !line.isBlank() && !line.startsWith("#"))
            .map(line -> line.substring(0, line.indexOf('|')))
            .collect(Collectors.toSet());
    }

    @Test
    void everyTicketTypeHasALabelThatExists() throws IOException {
        Set<String> labels = labels();
        for (TicketType type : TicketType.values()) {
            assertThat(labels).as(type.name()).contains(ForgejoLabels.type(type));
        }
        assertThat(ForgejoLabels.type(TicketType.CANT_LOG_IN)).isEqualTo("type/account");
    }

    @Test
    void theOtherLabelsTheBackendUsesExistToo() throws IOException {
        assertThat(labels()).contains(ForgejoLabels.FROM_APP, ForgejoLabels.IN_PROGRESS, ForgejoLabels.WAITING,
            ForgejoLabels.WONT_FIX, ForgejoLabels.DUPLICATE);
    }
}
