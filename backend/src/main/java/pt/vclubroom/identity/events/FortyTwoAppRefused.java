package pt.vclubroom.identity.events;

import java.time.Instant;

/** #1363 (LG-2): 42 started refusing Clubroom's app at since. Admins are told, at most once an hour. */
public record FortyTwoAppRefused(Instant since) {
}
