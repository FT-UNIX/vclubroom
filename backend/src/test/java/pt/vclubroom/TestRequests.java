package pt.vclubroom;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.oauth2Login;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import jakarta.servlet.http.Cookie;
import java.util.UUID;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import pt.vclubroom.identity.infrastructure.security.ClubroomOAuth2User;

/** Request helpers shared by the HTTP-level integration tests of every module. */
public final class TestRequests {

    private TestRequests() {
    }

    /** A logged-in principal as Login with 42 creates it (identity's ClubroomOAuth2User). */
    public static RequestPostProcessor user(UUID id, boolean admin) {
        return oauth2Login().oauth2User(new ClubroomOAuth2User(id, "user-" + id.toString().substring(0, 8), admin));
    }

    /**
     * #1188 (SD-2): a real session signed in just now, as a cookie (Spring Session replaces MockMvc's own sessions), for
     * what needs a recent sign-in: making a token or a calendar feed link.
     */
    @SuppressWarnings({"rawtypes", "unchecked"})
    public static Cookie signedInNow(org.springframework.session.SessionRepository sessions) {
        org.springframework.session.Session session = sessions.createSession();
        session.setAttribute("vclubroom.authTime", java.time.Instant.now());
        sessions.save(session);
        return new Cookie("SESSION", java.util.Base64.getEncoder()
            .encodeToString(session.getId().getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }

    /**
     * CSRF the way the SPA does it: GET /api/auth/csrf, then echo the cookie in X-XSRF-TOKEN. Never use
     * spring-security-test's csrf() here: it swaps the shared context's cookie repository for a session-based one,
     * and every test that runs after it in the same context stops receiving the XSRF-TOKEN cookie.
     */
    public static RequestPostProcessor xsrf(MockMvc mvc) throws Exception {
        String token = mvc.perform(get("/api/auth/csrf")).andReturn().getResponse().getCookie("XSRF-TOKEN").getValue();
        return request -> {
            // Added to the request's other cookies (a SESSION cookie, say), not in their place.
            java.util.List<Cookie> cookies = new java.util.ArrayList<>();
            if (request.getCookies() != null) {
                java.util.Arrays.stream(request.getCookies()).filter(c -> !"XSRF-TOKEN".equals(c.getName())).forEach(cookies::add);
            }
            cookies.add(new Cookie("XSRF-TOKEN", token));
            request.setCookies(cookies.toArray(Cookie[]::new));
            request.addHeader("X-XSRF-TOKEN", token);
            return request;
        };
    }

    /** A request made with a token (E20) instead of a session: no cookie, no CSRF. */
    public static RequestPostProcessor bearer(String token) {
        return request -> {
            request.addHeader("Authorization", "Bearer " + token);
            return request;
        };
    }

    /** A short random suffix for names, because the integration tests share one database. */
    public static String suffix() {
        return UUID.randomUUID().toString().substring(0, 6);
    }

    /**
     * #1188: a real session whose latest proof (a sign-in confirmation) is at {@code at}, as its SESSION cookie. Spring
     * Session replaces MockMvc's own sessions, so a {@code sessionAttr} never reaches the filters that read the proof.
     */
    @SuppressWarnings({"rawtypes", "unchecked"})
    public static jakarta.servlet.http.Cookie proven(org.springframework.session.SessionRepository sessions, java.time.Instant at) {
        org.springframework.session.Session session = (org.springframework.session.Session) sessions.createSession();
        session.setAttribute(pt.vclubroom.identity.infrastructure.security.SecondFactorSessions.CONFIRMED_AT, at);
        sessions.save(session);
        return new jakarta.servlet.http.Cookie("SESSION", java.util.Base64.getEncoder()
            .encodeToString(session.getId().getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }
}
