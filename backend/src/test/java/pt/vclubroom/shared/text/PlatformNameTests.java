package pt.vclubroom.shared.text;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * The platform is Clubroom (E63-S02, owner decision U-45): no code or setting people can see says the old name. Only
 * comments and applied migrations may: those are history, and editing an applied migration breaks Flyway's checksum.
 */
class PlatformNameTests {

    private static final Pattern OLD = Pattern.compile("Virtual[ _%20-]*Clubroom|VirtualClubroom", Pattern.CASE_INSENSITIVE);

    @Test
    void noStringOrSettingSaysTheOldName() throws IOException {
        List<String> found = new ArrayList<>();
        for (Path root : List.of(Path.of("src", "main", "java"), Path.of("src", "main", "resources"))) {
            try (Stream<Path> files = Files.walk(root)) {
                for (Path file : files.filter(Files::isRegularFile).filter(f -> !f.toString().contains("db" + java.io.File.separator + "migration")).toList()) {
                    List<String> lines = Files.readAllLines(file);
                    for (int i = 0; i < lines.size(); i++) {
                        String code = withoutComment(lines.get(i));
                        if (OLD.matcher(code).find()) {
                            found.add(file + ":" + (i + 1) + ": " + lines.get(i).strip());
                        }
                    }
                }
            }
        }
        assertThat(found).as("the old name in visible text").isEmpty();
    }

    /** The line without a comment: Javadoc and block lines, `//` after code, and YAML's or properties' `#`. */
    static String withoutComment(String line) {
        String t = line.strip();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("#")) {
            return "";
        }
        int slashes = line.indexOf(" //");
        int hash = line.indexOf(" #");
        int cut = Stream.of(slashes, hash).filter(n -> n >= 0).min(Integer::compare).orElse(line.length());
        return line.substring(0, cut);
    }

    @Test
    void commentsAreSkippedButCodeIsNot() {
        assertThat(OLD.matcher(withoutComment("    // Virtual Clubroom's job")).find()).isFalse();
        assertThat(OLD.matcher(withoutComment("from: ${MAIL_FROM:x}   # demo: Virtual Clubroom")).find()).isFalse();
        assertThat(OLD.matcher(withoutComment("    String s = \"Virtual Clubroom\";")).find()).isTrue();
        assertThat(OLD.matcher(withoutComment("    String s = \"issuer=Virtual%20Clubroom\";")).find()).isTrue();
        assertThat(OLD.matcher(withoutComment("    String ua = \"VirtualClubroom-LinkIcons/1.0\";")).find()).isTrue();
    }
}
