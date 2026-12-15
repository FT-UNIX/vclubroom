package pt.vclubroom.shared.error;

import java.util.List;

/**
 * Several fields of a form are wrong at once (HTTP 400 VALIDATION_FAILED): errors[{field, code, message}], so the page
 * shows each at its field (#1338).
 */
public class FieldsInvalidException extends DomainException {

    public record FieldError(String field, String code, String message) { }

    private final List<FieldError> errors;

    public FieldsInvalidException(List<FieldError> errors) {
        super("VALIDATION_FAILED", "Some fields need another look.");
        this.errors = List.copyOf(errors);
    }

    public List<FieldError> errors() {
        return errors;
    }
}
