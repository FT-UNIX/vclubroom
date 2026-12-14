package pt.vclubroom.shared.security;

import java.util.UUID;

/**
 * #1399: a personal calendar link (the iCal feed) reads someone's events without signing in, so recovering an account
 * ends it with the tokens and apps. Identity asks through this; the calendar module answers.
 */
public interface CalendarLinkAccess {

    /** Whether this person has a calendar link that works. */
    boolean hasCalendarLink(UUID userId);

    /** Ends it; whether there was one. */
    boolean removeCalendarLink(UUID userId);
}
