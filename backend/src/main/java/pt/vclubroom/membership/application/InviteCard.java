package pt.vclubroom.membership.application;

/** #1128: a link preview's title, description and picture (null: the default). */
public record InviteCard(String title, String description, String pictureUrl) {

    /** Says nothing about the club or the link (unknown, dead, rejected; later hidden). A suspended club (#1141) gets
     * its "{club} on Clubroom" title with this description: a preview never shows the state. */
    public static final InviteCard GENERIC = new InviteCard("Clubroom", "Clubs and events at 42 Lisboa.", null);   // DV2-10: no club, no "invite"
}
