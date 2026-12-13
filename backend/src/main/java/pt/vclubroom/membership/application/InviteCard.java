package pt.vclubroom.membership.application;

/** #1128: a link preview's title, description and picture (null: the default). */
public record InviteCard(String title, String description, String pictureUrl) {

    /** Says nothing about the club or the link. */
    public static final InviteCard GENERIC = new InviteCard("Clubroom invite", "Clubroom is for the 42 Lisboa community.", null);
}
