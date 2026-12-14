package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.util.UrlPathHelper;

/**
 * #1188 (the code review): a request's path as the authorization server and Spring's matchers see it, decoded and
 * without the context path. getRequestURI() is still encoded, so a filter comparing it with "/oauth2/authorize" or
 * "/api/" lets "/oauth2/%61uthorize" or "/%61pi/…" slip past while the endpoint still answers it.
 */
public final class RequestPaths {

    private static final UrlPathHelper PATHS = new UrlPathHelper();

    private RequestPaths() {
    }

    public static String of(HttpServletRequest request) {
        return PATHS.getPathWithinApplication(request);
    }
}
