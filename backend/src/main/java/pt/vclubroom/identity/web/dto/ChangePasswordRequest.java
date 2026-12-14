package pt.vclubroom.identity.web.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** removeAccess (#1399, DE-1b): also end every personal access token and app access; absent is false. */
public record ChangePasswordRequest(@NotBlank String currentPassword, @NotBlank @Size(max = 128) String newPassword,
                                    Boolean removeAccess) {
}
