package pt.vclubroom.shared.error;

/** Something that existed and can't be used any more (HTTP 410): a used or expired link (#1338). */
public class GoneException extends DomainException {

    public GoneException(String code, String message) {
        super(code, message);
    }
}
