// Public API of the platform feature (E19): the footer, the status and changelog pages.
export { type CommunityRules, platformKeys, useCommunityRules } from "./api";

export { SiteFooter } from "./SiteFooter";
export { UpgradeBanner } from "./UpgradeBanner";
export { UpdateCard, useUpdateCardApplies } from "./UpdateCard";


// The state's icon, word and tone, shared with Admin > Health (E61-S14)
export { ServiceStateLabel, STATE_WORD } from "./ServiceState";
