package pt.vclubroom.identity.domain;

public enum UserStatus {
    ACTIVE,
    DISABLED,
    /** #1226: a "Deleted account" placeholder; only AccountDeletionService puts an account here, and nothing leaves it. */
    DELETED
}
