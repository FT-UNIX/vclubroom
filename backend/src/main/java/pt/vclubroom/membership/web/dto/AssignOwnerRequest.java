package pt.vclubroom.membership.web.dto;

import jakarta.validation.constraints.NotNull;
import java.util.UUID;

/** reason (#496, U-21/R9A): why, for the audit log; required. */
public record AssignOwnerRequest(@NotNull UUID userId, String reason) {
}
