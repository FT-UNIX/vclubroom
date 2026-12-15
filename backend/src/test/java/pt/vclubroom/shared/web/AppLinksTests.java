package pt.vclubroom.shared.web;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * Every link the backend writes points at a page of the web app (#470). The pages are the route patterns of
 * frontend/src/app/app-links.txt, which the frontend checks against its router; here every AppLinks builder must land on
 * one of them, every pattern must have a builder, and no link is written as a literal outside AppLinks.
 */
class AppLinksTests {

    private static final Path PATTERNS = Path.of("../frontend/src/app/app-links.txt");
    private static final Path SOURCES = Path.of("src/main/java");

    /**
     * Builders whose page is still on its way, each with the change that brings it; app-links.txt can't list it before
     * the frontend has the route (app-links.test.ts checks each pattern against the router). Remove each with it.
     */
    private static final Map<String, String> PAGES_ON_THEIR_WAY = Map.of(
        "confirmEmail", "/confirm-email: the first admin's email confirmation page comes with the frontend's #1338 (#445)");

    @Test
    void everyBuilderLandsOnAPageAndEveryPageHasABuilder() throws Exception {
        List<String> patterns = patterns();
        Set<String> used = new java.util.HashSet<>();
        for (Method builder : builders()) {
            if (PAGES_ON_THEIR_WAY.containsKey(builder.getName())) {
                continue;
            }
            String link = (String) builder.invoke(null, Arrays.stream(builder.getParameterTypes()).map(AppLinksTests::sample).toArray());
            String path = link.replaceAll("[?#].*$", "");
            List<String> hits = patterns.stream().filter(p -> path.matches(regex(p))).toList();
            assertThat(hits).as("%s() → %s matches no pattern in app-links.txt", builder.getName(), link).isNotEmpty();
            used.addAll(hits);
        }
        assertThat(patterns).as("patterns no AppLinks builder produces").allMatch(used::contains);
    }

    @Test
    void noLinkIsWrittenOutsideAppLinks() throws IOException {
        Set<String> sections = patterns().stream().map(p -> p.split("/")).filter(parts -> parts.length > 1)
            .map(parts -> parts[1]).collect(Collectors.toSet());
        Pattern literal = Pattern.compile("\"/(" + String.join("|", sections) + ")([/?#\"])");
        List<String> found = new ArrayList<>();
        try (Stream<Path> files = Files.walk(SOURCES)) {
            for (Path file : files.filter(f -> f.toString().endsWith(".java") && !f.endsWith("AppLinks.java")).toList()) {
                List<String> lines = Files.readAllLines(file);
                for (int i = 0; i < lines.size(); i++) {
                    String line = lines.get(i).strip();
                    if (line.startsWith("*") || line.startsWith("/*") || line.startsWith("//") || line.contains("Mapping(")
                        || line.contains("requestMatchers(") || line.contains("\"/topic/")) {
                        continue;                       // comments, API paths, Spring's own endpoints, live-update topics
                    }
                    Matcher m = literal.matcher(line);
                    if (m.find()) {
                        found.add(SOURCES.relativize(file) + ":" + (i + 1) + "  " + line);
                    }
                }
            }
        }
        assertThat(found).as("links written as literals: build them with AppLinks").isEmpty();
    }

    private static List<String> patterns() throws IOException {
        return Files.readAllLines(PATTERNS).stream().map(String::strip).filter(l -> !l.isEmpty() && !l.startsWith("#")).toList();
    }

    private static List<Method> builders() {
        return Arrays.stream(AppLinks.class.getDeclaredMethods())
            .filter(m -> Modifier.isPublic(m.getModifiers()) && Modifier.isStatic(m.getModifiers())).toList();
    }

    private static String regex(String pattern) {
        return Arrays.stream(pattern.split("/", -1))
            .map(part -> part.startsWith(":") ? "[^/]+" : Pattern.quote(part))
            .collect(Collectors.joining("/"));
    }

    private static Object sample(Class<?> type) {
        if (type == UUID.class) return UUID.randomUUID();
        if (type == String.class) return "chess";
        if (type == long.class || type == Long.class) return 42L;
        throw new IllegalArgumentException("no sample for " + type);
    }
}
