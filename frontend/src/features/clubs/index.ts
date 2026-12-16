// Public API of the clubs feature: other features and src/app import only from here.
export type { Club } from "./api";
export { useMyClubRequests } from "./api";


export { useCurrentClub } from "./currentClub";
export { ArchiveOwnClub } from "./LazyArchiveOwnClub";   // CM2-11 (#1393), for Settings › Ownership, on demand
export { useClub } from "./api";                          // EV-1: an event page reads its club's state
export { clubKeys } from "./keys";                        // #1829 M-1: a goal page refreshes its club
