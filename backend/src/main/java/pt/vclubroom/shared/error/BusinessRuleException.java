package pt.vclubroom.shared.error;

/** A request that is well-formed but violates a business rule (HTTP 422). */
public class BusinessRuleException extends DomainException {
    private final java.util.Map<String, String> details;

    public BusinessRuleException(String code, String message) {
        this(code, message, java.util.Map.of());
    }

    /** With members of the problem besides code and detail, as strings (#598 F2: TICKET_LIMIT_REACHED's limit). */
    public BusinessRuleException(String code, String message, java.util.Map<String, String> details) {
        super(code, message);
        this.details = java.util.Map.copyOf(details);
    }

    public java.util.Map<String, String> details() {
        return details;
    }
}
