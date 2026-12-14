// The settings pages (E34-S05), one file each so a Next.js page loads only its own (E43-S07). The SPA's router
// loads them together, as one chunk, through this file.
export { ProfileSettings } from "./ProfileSettings";
export { PrivacySettings } from "./PrivacySettings";
export { NotificationSettings } from "./NotificationSettings";
export { AppearanceSettings } from "./AppearanceSettings";
export { SecuritySettings } from "./SecuritySettings";
export { CalendarSettings } from "./CalendarSettings";
export { ConnectedAppsSettings } from "./ConnectedAppsSettings";
export { DeveloperSettings } from "./DeveloperSettings";
export { AboutSettings } from "./AboutSettings";
