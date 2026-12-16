package pt.vclubroom.shared.error;

public class ForbiddenException extends DomainException {

    private final java.util.Map<String, String> details;

    public ForbiddenException(String code, String message) {
        this(code, message, java.util.Map.of());
    }

    /** With members of the problem besides code and detail, as strings (#1768: PERMISSION_DENIED's permission). */
    public ForbiddenException(String code, String message, java.util.Map<String, String> details) {
        super(code, message);
        this.details = java.util.Map.copyOf(details);
    }

    public java.util.Map<String, String> details() {
        return details;
    }
}
