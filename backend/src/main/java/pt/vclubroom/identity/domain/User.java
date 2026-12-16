package pt.vclubroom.identity.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import pt.vclubroom.identity.api.PlatformRole;

@Entity
@Table(name = "users", schema = "identity")
public class User {

    @Id
    private UUID id;

    @Enumerated(EnumType.STRING)
    @Column(name = "auth_provider", nullable = false)
    private AuthProvider provider;

    @Column(name = "ft_id")
    private Long ftId;

    @Column(name = "ft_login")
    private String ftLogin;                                      // E37-S01: the linked 42 login

    @Column(name = "expected_ft_login")
    private String expectedFtLogin;                              // E37-S02: prepared by an admin for this 42 login

    @Column(name = "welcome_pending", nullable = false)
    private boolean welcomePending;                              // E37-S02: the one-time welcome after that first login

    @Column(name = "password_must_change", nullable = false)
    private boolean passwordMustChange;                          // E37-S06: logged in with a temporary password

    @Column(nullable = false)
    private String login;

    @Column(nullable = false)
    private String handle;                                       // U-15: the Clubroom name, public; login stays for sign-in

    @Column(name = "handle_changed_at")
    private Instant handleChangedAt;

    @Column(name = "handle_auto", nullable = false)
    private boolean handleAuto;

    @Column(name = "ft_login_override")
    private String ftLoginOverride;                              // U-15: SHOWN or HIDDEN by an admin; null = the platform's

    @Column(name = "show_ft_login", nullable = false)
    private boolean showFtLogin;

    private String email;

    @Column(name = "email_confirmed_at")
    private Instant emailConfirmedAt;                            // #1338 (AE-1): the address was confirmed by its link

    @Column(name = "admin_setup")
    private String adminSetup;                                   // #1338 (FR-E1): ACCOUNT, then TWO_FACTOR, then null

    @Column(name = "display_name", nullable = false)
    private String displayName;

    @Column(name = "avatar_url")
    private String avatarUrl;                                    // the picture everyone sees; null = initials

    @Column(name = "avatar_source")
    private String avatarSource;                                 // E42-S01: FORTY_TWO, UPLOAD, INITIALS; null = never chosen

    @Column(name = "ft_avatar_url")
    private String ftAvatarUrl;                                  // E42-S01: the linked 42 account's picture

    @Column(name = "avatar_media_id")
    private UUID avatarMediaId;                                  // E42-S01: my uploaded picture, kept while unused

    @Column(name = "avatar_upload_url")
    private String avatarUploadUrl;

    @Column(name = "ft_avatar_removed_url")
    private String ftAvatarRemovedUrl;                           // E42-S02: a 42 picture an admin removed

    @Column(name = "password_hash")
    private String passwordHash;

    @Enumerated(EnumType.STRING)
    @Column(name = "platform_role", nullable = false)
    private PlatformRole platformRole;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private UserStatus status;

    @Column(name = "disabled_as_admin", nullable = false)
    private boolean disabledAsAdmin;

    @Column(name = "update_card_dismissed_at")
    private Instant updateCardDismissedAt;

    @Column(name = "ft_pool_year")
    private Integer ftPoolYear;

    @Column(name = "ft_pool_month")
    private String ftPoolMonth;

    @Column(name = "ft_alumni", nullable = false)
    private boolean ftAlumni;

    @Column(name = "ft_staff", nullable = false)
    private boolean ftStaff;

    /** #1323: the primary 42 campus (42's id); null until the next 42 login. */
    @Column(name = "ft_campus_id")
    private Long ftCampusId;

    @Column(name = "local_label", nullable = false)
    private String localLabel = "GUEST";                         // U-16: GUEST or PARTNER, for accounts not linked to 42

    @Column(name = "label_override")
    private String labelOverride;                                // U-16: an admin's choice; NONE = no label; null = derived

    @Column(name = "ft_active")
    private Boolean ftActive;                                    // E28-S02: OIDC's ft_active; null = unknown

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @Column(name = "last_login_at")
    private Instant lastLoginAt;

    @Column(name = "bio")
    private String bio;

    @Column(name = "merged_into")
    private UUID mergedInto;                                     // E37-S04: closed, merged into this account

    @Version
    private Long version;   // null until the first save, so Spring Data persists (not merges) new users

    protected User() {
        // JPA
    }

    public static User registerFromFortyTwo(FortyTwoProfile p, Instant now, boolean bootstrapAdmin) {
        User u = new User();
        u.id = UUID.randomUUID();
        u.provider = AuthProvider.FORTY_TWO;
        u.ftId = p.ftId();
        u.ftLogin = p.login();
        u.login = p.login();
        u.handle = p.login().toLowerCase(java.util.Locale.ROOT);
        u.platformRole = bootstrapAdmin ? PlatformRole.ADMIN : PlatformRole.USER;
        u.status = UserStatus.ACTIVE;
        u.createdAt = now.truncatedTo(ChronoUnit.MICROS);
        u.syncFromFortyTwo(p, now);
        return u;
    }

    public static User createLocal(String login, String displayName, String email, String passwordHash,
                                   PlatformRole role, Instant now) {
        User u = new User();
        u.id = UUID.randomUUID();
        u.provider = AuthProvider.LOCAL;
        u.login = login;
        u.handle = login.toLowerCase(java.util.Locale.ROOT);
        u.displayName = displayName;
        u.email = email;
        u.passwordHash = passwordHash;
        u.platformRole = role;
        u.status = UserStatus.ACTIVE;
        u.createdAt = now.truncatedTo(ChronoUnit.MICROS);
        u.updatedAt = u.createdAt;
        return u;
    }

    public void syncFromFortyTwo(FortyTwoProfile p, Instant now) {
        syncFromFortyTwo(p, now, true);
    }

    /**
     * campusKnown false (#1323, F401-1): 42 sent no primary campus, so the campus, staff and alumni facts stay as they
     * were; only a known campus changes them.
     */
    public void syncFromFortyTwo(FortyTwoProfile p, Instant now, boolean campusKnown) {
        this.ftLogin = p.login();
        this.email = p.email();
        this.displayName = p.displayName();
        this.ftAvatarUrl = p.avatarUrl();                        // E42-S01: refreshed on every 42 sign-in
        if (ftAvatarRemovedUrl != null && !ftAvatarRemovedUrl.equals(ftAvatarUrl)) {
            this.ftAvatarRemovedUrl = null;                      // E42-S02: a new 42 picture may be chosen again
        }
        showChosenPicture();
        this.ftPoolYear = p.poolYear();
        this.ftPoolMonth = p.poolMonth();
        if (campusKnown) {
            this.ftAlumni = p.alumni();
            this.ftStaff = p.staff();
            this.ftCampusId = p.campusId();
        }
        if (p.active() != null) {
            this.ftActive = p.active();
        }
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** E42-S01: where my picture comes from. The 42 picture needs a linked 42 account with one; an upload needs one stored. */
    public void choosePicture(String source, Instant now) {
        switch (source) {
            case "FORTY_TWO" -> {
                if (ftAvatarUrl == null) {
                    throw new pt.vclubroom.shared.error.BusinessRuleException("NO_FORTY_TWO_PICTURE", "There's no 42 picture to use. Link 42 first.");
                }
                if (fortyTwoPictureRemoved()) {
                    throw new pt.vclubroom.shared.error.BusinessRuleException("FORTY_TWO_PICTURE_REMOVED",
                        "An admin removed your 42 picture. It can be used again once it changes on 42.");
                }
            }
            case "UPLOAD" -> {
                if (avatarMediaId == null) {
                    throw new pt.vclubroom.shared.error.BusinessRuleException("NO_UPLOADED_PICTURE", "Upload a picture first.");
                }
            }
            case "INITIALS" -> { }
            default -> throw new pt.vclubroom.shared.error.InvalidRequestException("PICTURE_SOURCE_INVALID", "Choose where the profile picture comes from: FORTY_TWO, UPLOAD or INITIALS.");
        }
        this.avatarSource = source;
        showChosenPicture();
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** E42-S01: a new upload replaces the stored one and becomes my picture. Returns the replaced file, to delete. */
    public UUID uploadPicture(UUID mediaId, String url, Instant now) {
        UUID replaced = avatarMediaId != null && !avatarMediaId.equals(mediaId) ? avatarMediaId : null;
        this.avatarMediaId = mediaId;
        this.avatarUploadUrl = url;
        this.avatarSource = "UPLOAD";
        showChosenPicture();
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
        return replaced;
    }

    /** E42-S01: forgets my uploaded picture; if it was the one showing, initials show. Returns the file, to delete. */
    public UUID deleteUploadedPicture(Instant now) {
        UUID removed = avatarMediaId;
        this.avatarMediaId = null;
        this.avatarUploadUrl = null;
        if ("UPLOAD".equals(avatarSource)) {
            this.avatarSource = "INITIALS";
        }
        showChosenPicture();
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
        return removed;
    }

    /**
     * E42-S02: an admin removed the picture that was reported (ref: the upload's media id, or FORTY_TWO for the 42
     * picture, as it was when reported: url). An upload is forgotten (returned, to delete); a 42 picture is blocked until
     * it changes on 42. Either way initials show if it was showing. PICTURE_CHANGED: that picture isn't there any more.
     */
    public UUID removePictureByAdmin(String ref, String url, Instant now) {
        UUID removed = null;
        if ("FORTY_TWO".equals(ref)) {
            if (ftAvatarUrl == null || !ftAvatarUrl.equals(url)) {
                throw pictureChanged();
            }
            this.ftAvatarRemovedUrl = ftAvatarUrl;
            if (avatarSource == null || "FORTY_TWO".equals(avatarSource)) {
                this.avatarSource = "INITIALS";
            }
        } else {
            if (avatarMediaId == null || !avatarMediaId.toString().equals(ref)) {
                throw pictureChanged();
            }
            removed = avatarMediaId;
            this.avatarMediaId = null;
            this.avatarUploadUrl = null;
            if ("UPLOAD".equals(avatarSource)) {
                this.avatarSource = "INITIALS";
            }
        }
        showChosenPicture();
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
        return removed;
    }

    private static pt.vclubroom.shared.error.ConflictException pictureChanged() {
        return new pt.vclubroom.shared.error.ConflictException("PICTURE_CHANGED",
            "That picture isn't theirs any more: they changed or removed it since the report.");
    }

    /** E42-S02: the 42 picture is the one an admin removed. */
    private boolean fortyTwoPictureRemoved() {
        return ftAvatarRemovedUrl != null && ftAvatarRemovedUrl.equals(ftAvatarUrl);
    }

    /** What everyone sees, from the choice: never chosen means the 42 picture when there is one (the default). */
    private void showChosenPicture() {
        this.avatarUrl = switch (avatarSource == null ? "FORTY_TWO" : avatarSource) {
            case "UPLOAD" -> avatarUploadUrl;
            case "INITIALS" -> null;
            default -> fortyTwoPictureRemoved() ? null : ftAvatarUrl;
        };
    }

    /** null or blank clears it. */
    public void changeBio(String text, Instant now) {
        this.bio = text == null || text.isBlank() ? null : text.strip();
        this.updatedAt = now;
    }

    public void recordLogin(Instant now) {
        this.lastLoginAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    public void changeRole(PlatformRole role, Instant now) {
        this.platformRole = role;
        if (role != PlatformRole.ADMIN) {
            this.adminSetup = null;                          // #1720: setting up admin rights ends with the rights
        }
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    public void disable(Instant now) {
        this.disabledAsAdmin = isAdmin();                    // #1251 (AF-10): U-242 A then ends the rights
        this.status = UserStatus.DISABLED;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    public void enable(Instant now) {
        this.disabledAsAdmin = false;
        this.status = UserStatus.ACTIVE;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** #1251 (AF-10): disabled while an admin; their admin rights ended with it and don't come back on Enable. */
    public boolean disabledAsAdmin() { return disabledAsAdmin; }

    /** E37-S01: links this account to a 42 account; its snapshot comes along. The login stays the account's own. */
    public void linkFortyTwo(FortyTwoProfile p, Instant now) {
        this.ftId = p.ftId();
        syncFromFortyTwo(p, now);
    }

    /** E37-S01: drops the 42 link; never the last way to sign in. */
    public void unlinkFortyTwo(Instant now) {
        if (passwordHash == null) {
            throw new pt.vclubroom.shared.error.BusinessRuleException("LAST_SIGN_IN_METHOD", "Add a password first, so you can still log in.");
        }
        this.ftId = null;
        this.ftLogin = null;
        this.ftActive = null;
        this.ftAvatarUrl = null;                                 // E42-S01: no 42 account, no 42 picture
        showChosenPicture();
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** E37-S01: removes the password; never the last way to sign in. */
    public void removePassword(Instant now) {
        if (ftId == null) {
            throw new pt.vclubroom.shared.error.BusinessRuleException("LAST_SIGN_IN_METHOD", "Link 42 first, so you can still log in.");
        }
        this.passwordHash = null;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /**
     * A 42 login reached an account an admin prepared with a temporary password nobody used: it goes, so no password an
     * admin knows survives. The account signs in with 42 from now on; its owner can add a password in Settings.
     */
    public boolean dropUnusedTemporaryPassword(Instant now) {
        if (!passwordMustChange || passwordHash == null) {
            return false;
        }
        this.passwordHash = null;
        this.passwordMustChange = false;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
        return true;
    }

    /** E37-S02: an admin expects this 42 login to land here (null clears it); only while no 42 account is linked. */
    /**
     * U-16: the admin's override, else STAFF or ALUMNI from 42 for linked accounts (students: none), else the local label.
     */
    public pt.vclubroom.identity.api.AccountLabel label() {
        if (labelOverride != null) {
            return "NONE".equals(labelOverride) ? null : pt.vclubroom.identity.api.AccountLabel.valueOf(labelOverride);
        }
        if (fortyTwoLinked()) {
            return ftStaff ? pt.vclubroom.identity.api.AccountLabel.STAFF
                : ftAlumni ? pt.vclubroom.identity.api.AccountLabel.ALUMNI : null;
        }
        return pt.vclubroom.identity.api.AccountLabel.valueOf(localLabel);
    }

    public String localLabel() { return localLabel; }

    public String labelOverride() { return labelOverride; }

    /** U-16: GUEST or PARTNER, picked when an admin creates the account. */
    public void chooseLocalLabel(pt.vclubroom.identity.api.AccountLabel label, Instant now) {
        if (label != pt.vclubroom.identity.api.AccountLabel.GUEST && label != pt.vclubroom.identity.api.AccountLabel.PARTNER) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("INVALID_LABEL", "A local account is a Guest or a Partner.");
        }
        this.localLabel = label.name();
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** U-16: an admin's override (STAFF, ALUMNI, GUEST, PARTNER or NONE); null goes back to the derived label. */
    public void overrideLabel(String override, Instant now) {
        this.labelOverride = override;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    public void expectFortyTwoLogin(String login, Instant now) {
        if (login != null && ftId != null) {
            throw new pt.vclubroom.shared.error.BusinessRuleException("FORTY_TWO_ALREADY_LINKED", "This account is already linked to 42.");
        }
        this.expectedFtLogin = login;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /**
     * #1194 (U-191 A, FD-13b G-1): a guest from another campus: an account whose 42 primary campus, as last seen, isn't
     * the home one, staff and alumni included. It keys on the stored campus alone, so setting a password and unlinking
     * 42 doesn't end it. Local accounts and prepared students never linked have no campus.
     */
    public boolean guestFrom(long homeCampusId) {
        return ftCampusId != null && ftCampusId != homeCampusId;
    }

    /** E37-S02: the first Login with 42 with the expected login: linked, and a welcome to show once. */
    public void linkPrepared(FortyTwoProfile p, Instant now) {
        linkFortyTwo(p, now);
        this.expectedFtLogin = null;
        this.welcomePending = true;
    }

    public void welcomeSeen() { this.welcomePending = false; }

    /** #1236 RD-5: the update card's Dismiss, kept once. */
    public void dismissUpdateCard(Instant now) {
        if (updateCardDismissedAt == null) {
            this.updateCardDismissedAt = now.truncatedTo(ChronoUnit.MICROS);
        }
    }

    public Instant updateCardDismissedAt() { return updateCardDismissedAt; }

    /** E37-S06: a temporary password from an admin; the person picks their own right after logging in. */
    public void temporaryPassword(String hash, Instant now) {
        changePasswordHash(hash, now);
        this.passwordMustChange = true;
    }

    public boolean passwordMustChange() { return passwordMustChange; }

    public String expectedFtLogin() { return expectedFtLogin; }

    public boolean welcomePending() { return welcomePending; }

    public boolean fortyTwoLinked() { return ftId != null; }

    public String ftLogin() { return ftLogin; }

    /** Any account may have a password (E37-S01); 42 accounts used to have none. */
    public void changePasswordHash(String newHash, Instant now) {
        this.passwordHash = newHash;
        this.passwordMustChange = false;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    public boolean isAdmin() { return platformRole == PlatformRole.ADMIN; }
    public boolean isActive() { return status == UserStatus.ACTIVE; }
    public UUID id() { return id; }
    public String login() { return login; }

    public String handle() { return handle; }

    public Instant handleChangedAt() { return handleChangedAt; }

    public boolean handleAuto() { return handleAuto; }

    public String ftLoginOverride() { return ftLoginOverride; }

    public boolean showFtLogin() { return showFtLogin; }

    /** U-15: chosen by the person (counts for the cooldown) or made by the platform (auto, no cooldown). */
    public void changeHandle(String newHandle, boolean auto, Instant now) {
        this.handle = newHandle;
        this.handleAuto = auto;
        if (!auto) {
            this.handleChangedAt = now.truncatedTo(ChronoUnit.MICROS);
        }
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** #1172: a prepared account's first 42 link: it goes by its 42 login, as a new 42 account does from the start. */
    public void takeOwnLogin(String login, Instant now) {
        this.handle = login;
        this.handleAuto = false;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** FD-12: their name went to the 42 student it's the login of; a made-up one, and they may pick another now. */
    public void loseHandle(String newHandle, Instant now) {
        changeHandle(newHandle, true, now);
        this.handleChangedAt = null;
    }

    public void overrideFtLoginVisibility(String override, Instant now) {
        this.ftLoginOverride = override;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    public void chooseShowFtLogin(boolean show, Instant now) {
        this.showFtLogin = show;
        this.updatedAt = now.truncatedTo(ChronoUnit.MICROS);
    }

    /** U-15: whether this person's 42 login shows, given the platform setting (true = shown to everyone). */
    public boolean ftLoginVisible(boolean platformShows) {
        if (ftLogin == null) {
            return false;
        }
        if (ftLoginOverride != null) {
            return "SHOWN".equals(ftLoginOverride);
        }
        return platformShows || showFtLogin;
    }

    public Long ftId() { return ftId; }

    public Boolean ftActive() { return ftActive; }
    public String email() { return email; }

    public boolean emailConfirmed() { return email != null && emailConfirmedAt != null; }

    /** #1338: "ACCOUNT", "TWO_FACTOR" or null (done, or never a first admin). */
    public String adminSetup() { return adminSetup; }

    /** #1338 (FA-1): the bootstrap admin starts at the account step. */
    public void startAdminSetup() {
        this.adminSetup = "ACCOUNT";
    }

    /**
     * #1338 (FR-E1 step 1): name, address (unconfirmed until its link) and own password, then two-factor; or done, when
     * two-factor is already on (#1841: turned on from Settings during the account step, nothing would end it).
     */
    public void finishAccountStep(String displayName, String email, String passwordHash, boolean twoFactorOn, Instant now) {
        this.displayName = displayName;
        if (email != null && !email.equalsIgnoreCase(this.email)) {
            this.email = email;
            this.emailConfirmedAt = null;
        }
        changePasswordHash(passwordHash, now);
        this.adminSetup = twoFactorOn ? null : "TWO_FACTOR";
    }

    /** #1338: the second factor is set up, so the first admin's setup is done. */
    public void twoFactorSetUp() {
        if ("TWO_FACTOR".equals(adminSetup)) {
            this.adminSetup = null;
        }
    }

    /** #1338 (AE-1): its link was followed. */
    public void confirmEmail(String address, Instant now) {
        if (email != null && email.equalsIgnoreCase(address)) {
            this.emailConfirmedAt = now;
        }
    }
    public String displayName() { return displayName; }
    public String avatarUrl() { return avatarUrl; }
    /** FORTY_TWO, UPLOAD or INITIALS: what shows now, including the default for people who never chose. */
    public String avatarSource() { return avatarSource != null ? avatarSource : ftAvatarUrl != null && !fortyTwoPictureRemoved() ? "FORTY_TWO" : "INITIALS"; }
    public String ftAvatarUrl() { return ftAvatarUrl; }
    /** The 42 picture I may choose: none while an admin's removal holds (E42-S02). */
    public String choosableFtAvatarUrl() { return fortyTwoPictureRemoved() ? null : ftAvatarUrl; }
    public UUID avatarMediaId() { return avatarMediaId; }
    public String avatarUploadUrl() { return avatarUploadUrl; }
    public String passwordHash() { return passwordHash; }
    public AuthProvider provider() { return provider; }
    public PlatformRole platformRole() { return platformRole; }
    public UserStatus status() { return status; }
    public Instant createdAt() { return createdAt; }
    public Instant lastLoginAt() { return lastLoginAt; }
    public String bio() { return bio; }
    public UUID mergedInto() { return mergedInto; }
}
