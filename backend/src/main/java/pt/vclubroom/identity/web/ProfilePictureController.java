package pt.vclubroom.identity.web;

import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.ProfilePictureService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Settings › Profile › picture (E42-S01). From the app only, like the rest of /api/me (ApiScopes). */
@RestController
class ProfilePictureController {

    record SourceRequest(String source) { }

    record UploadRequest(UUID mediaId) { }

    private final ProfilePictureService pictures;

    ProfilePictureController(ProfilePictureService pictures) {
        this.pictures = pictures;
    }

    @GetMapping("/api/me/picture")
    ProfilePictureService.MyPicture mine(@AuthenticationPrincipal AuthenticatedUser me) {
        return pictures.mine(me.userId());
    }

    /** Switch between the 42 picture, my uploaded one and initials. */
    @PutMapping("/api/me/picture")
    ProfilePictureService.MyPicture choose(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody SourceRequest request) {
        return pictures.choose(me.userId(), request == null ? null : request.source());
    }

    /** A new uploaded picture (purpose PROFILE_PICTURE), cropped in the browser. */
    @PostMapping("/api/me/picture/upload")
    ProfilePictureService.MyPicture upload(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody UploadRequest request) {
        return pictures.upload(me.userId(), request == null ? null : request.mediaId());
    }

    @DeleteMapping("/api/me/picture/upload")
    ProfilePictureService.MyPicture deleteUpload(@AuthenticationPrincipal AuthenticatedUser me) {
        return pictures.deleteUpload(me.userId());
    }
}
