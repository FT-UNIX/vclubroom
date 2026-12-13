package pt.vclubroom.identity.events;

import java.time.Instant;

/** #1363: 42 accepts Clubroom's app again at at, after refusing it since refusedSince. No email: the bell item updates. */
public record FortyTwoAppRecovered(Instant refusedSince, Instant at) {
}
