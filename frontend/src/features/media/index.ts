// Public API of the media feature: other features and src/app import only from here.
export { MediaPicker } from "./MediaPickerOnDemand";   // #1692: the real one loads on first use
export { useChatAttachments } from "./ChatAttachments";
export { type MediaItem, MediaView } from "./MediaView";
export { MediaGallery, usePostViewer } from "./MediaGallery";
export { MediaGallery as LazyMediaGallery } from "./LazyMediaGallery";   // Community's post card: on demand
export { isAborted, type MediaPurpose, uploadMedia, UploadTooLarge } from "./uploadMedia";
export { fileProblem, IMAGE_ACCEPT, PICTURE_HINT, tooBig } from "./limits";
