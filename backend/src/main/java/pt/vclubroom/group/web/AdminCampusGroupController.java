package pt.vclubroom.group.web;

import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.group.application.CampusGroupService;
import pt.vclubroom.group.application.CampusGroupView;
import pt.vclubroom.group.application.GroupMemberView;
import pt.vclubroom.group.web.dto.GroupRequest;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Manual campus groups and their members (group.md §7, E15-S03). SecurityConfig limits /api/admin/** to admins. */
@RestController
@RequestMapping("/api/admin/campus-groups")
class AdminCampusGroupController {

    private final CampusGroupService groups;

    private final pt.vclubroom.audit.api.AuditTrail audit;

    AdminCampusGroupController(CampusGroupService groups, pt.vclubroom.audit.api.AuditTrail audit) {
        this.groups = groups;
        this.audit = audit;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
@org.springframework.transaction.annotation.Transactional
    CampusGroupView create(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody GroupRequest request) {
        if (request.name() == null || request.name().isBlank()) {
            throw new InvalidRequestException("GROUP_NAME_REQUIRED", "A group needs a name.");
        }
        CampusGroupView created = groups.create(me.userId(), request.name(), request.description());
        audit.record(me.userId(), "CAMPUS_GROUP_CREATED", "CAMPUS_GROUP", created.id(), created.name());           // E35
        return created;
    }

    @PatchMapping("/{groupId}")
@org.springframework.transaction.annotation.Transactional
    CampusGroupView update(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("groupId") UUID groupId,
                           @Valid @RequestBody GroupRequest request) {
        CampusGroupView updated = groups.update(groupId, request.name(), request.description());
        audit.record(me.userId(), "CAMPUS_GROUP_UPDATED", "CAMPUS_GROUP", groupId, updated.name());
        return updated;
    }

    @DeleteMapping("/{groupId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
@org.springframework.transaction.annotation.Transactional
    void delete(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("groupId") UUID groupId,
                @org.springframework.web.bind.annotation.RequestBody(required = false) DeleteRequest request) {
        // #1251 (F384-6, R9A-7): a reason in the body, never the URL; optional until the apps ask for it
        String reason = pt.vclubroom.shared.error.AuditReasons.optional(request == null ? null : request.reason());
        CampusGroupService.Deleted deleted = groups.delete(groupId);
        java.util.Map<String, Object> details = new java.util.LinkedHashMap<>();
        // #496 NIT: a big group's whole list would make one huge audit row: the first 200 logins and how many there were
        details.put("members", deleted.members().stream().limit(MEMBERS_LOGGED).toList());
        details.put("memberCount", deleted.members().size());
        if (reason != null) {
            details.put("reason", reason);
        }
        audit.record(me.userId(), "CAMPUS_GROUP_DELETED", "CAMPUS_GROUP", groupId.toString(), deleted.name(), details);
    }

    record DeleteRequest(String reason) { }

    /** How many of a deleted group's members its audit entry names. */
    static final int MEMBERS_LOGGED = 200;

    @GetMapping("/{groupId}/members")
    List<GroupMemberView> members(@PathVariable("groupId") UUID groupId) {
        return groups.members(groupId);
    }

    @PutMapping("/{groupId}/members/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
@org.springframework.transaction.annotation.Transactional
    void add(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("groupId") UUID groupId, @PathVariable("userId") UUID userId) {
        groups.addMember(me.userId(), groupId, userId);
        audit.record(me.userId(), "CAMPUS_GROUP_MEMBER_ADDED", "CAMPUS_GROUP", groupId.toString(), null, java.util.Map.of("userId", userId.toString()));
    }

    @DeleteMapping("/{groupId}/members/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
@org.springframework.transaction.annotation.Transactional
    void remove(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("groupId") UUID groupId, @PathVariable("userId") UUID userId) {
        groups.removeMember(groupId, userId);
        audit.record(me.userId(), "CAMPUS_GROUP_MEMBER_REMOVED", "CAMPUS_GROUP", groupId.toString(), null, java.util.Map.of("userId", userId.toString()));
    }
}
