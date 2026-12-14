package pt.vclubroom.identity.web.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * A code from the app (or a recovery code), with the account's password (#1188, SD-2b: a code alone never confirms;
 * an account without a password logs in with 42 again instead, and sends none).
 */
public record TwoFactorCodeRequest(@NotBlank @Size(max = 16) String code, @Size(max = 200) String password) {
}
