// Public API of the platform feature (E19): the footer, the status and changelog pages.
export { type CommunityRules, platformKeys, useCommunityRules } from "./api";

export { SiteFooter } from "./SiteFooter";


// The state's icon, word and tone, shared with Admin > Health (E61-S14)
export { ServiceStateLabel, STATE_WORD } from "./ServiceState";
export { useJustAfterTheSwitch } from "./useJustAfterTheSwitch";
export { GUARDS as guardKeys, SHIPPED as shippedKeys } from "./releaseNotes";   // HP-2 (#1694): Help's guarded lines too
