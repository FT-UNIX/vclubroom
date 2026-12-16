package pt.vclubroom.report.web;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.report.application.ReportService;
import pt.vclubroom.report.application.ReportView;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Reports (E25-S02): anyone signed in files one; club moderators and platform admins handle their queues. */
@RestController
class ReportController {

    /** targetType: POST, COMMENT, MESSAGE or USER. reason: SPAM, HARASSMENT, INAPPROPRIATE or OTHER. */
    record ReportRequest(String targetType, @Size(max = 40) String targetId, String reason, @Size(max = 1000) String details) { }

    record Filed(UUID id) { }

    record RemovePictureRequest(@Size(max = 300) String reason) { }

    private final ReportService reports;

    ReportController(ReportService reports) {
        this.reports = reports;
    }

    @PostMapping("/api/reports")
    @ResponseStatus(HttpStatus.CREATED)
    Filed fileReport(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody ReportRequest request) {
        return new Filed(reports.file(me.actor(), request.targetType(), request.targetId(), request.reason(), request.details()));
    }

    @GetMapping("/api/clubs/{clubId}/reports")
    List<ReportView> clubReports(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId) {
        return reports.clubQueue(me.actor(), clubId);
    }

    /** E32-S03: reports about community content, for admins and community moderators. */
    @GetMapping("/api/community/reports")
    List<ReportView> communityReports(@AuthenticationPrincipal AuthenticatedUser me) {
        return reports.communityQueue(me.actor());
    }

    @GetMapping("/api/admin/reports")
    List<ReportView> adminReports(@AuthenticationPrincipal AuthenticatedUser me) {
        return reports.adminQueue(me.actor());
    }

    /** E34-S06: reported club content across all clubs, one row per item, the longest-waiting first. */
    @GetMapping("/api/admin/reports/club-content")
    pt.vclubroom.shared.web.PageResponse<pt.vclubroom.report.application.AdminClubReport> adminClubReports(
            @AuthenticationPrincipal AuthenticatedUser me,
            @org.springframework.web.bind.annotation.RequestParam(name = "page", defaultValue = "0") int page,
            @org.springframework.web.bind.annotation.RequestParam(name = "size", defaultValue = "20") int size) {
        return reports.adminClubQueue(me.actor(), page, size);
    }

    @PostMapping("/api/reports/{reportId}/dismiss")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void dismissReport(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("reportId") UUID reportId) {
        reports.decide(me.actor(), reportId, "DISMISSED");
    }

    /** E42-S02: remove a reported profile picture (admins, with a reason for the audit log). */
    @PostMapping("/api/admin/reports/{reportId}/remove-picture")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void removeReportedPicture(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("reportId") UUID reportId,
                               @Valid @RequestBody RemovePictureRequest request) {
        reports.removeReportedPicture(me.actor(), reportId, request.reason());
    }

    /** #1215 (MO-1): a club moderator hands a report to the platform admins. */
    @PostMapping("/api/reports/{reportId}/send-to-admins")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void sendToAdmins(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("reportId") UUID reportId) {
        reports.sendToAdmins(me.actor(), reportId);
    }

    @PostMapping("/api/reports/{reportId}/handled")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void reportHandled(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("reportId") UUID reportId) {
        reports.decide(me.actor(), reportId, "ACTIONED");
    }
}
