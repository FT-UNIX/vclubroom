/**
 * F399-8 (WQ-7): how a help request is named wherever people read it, the same as the backend's ref and the emails:
 * "T-214", never "#214" (a # reads as a GitHub issue or a hashtag).
 */
export const requestRef = (number: number | undefined): string => (number === undefined ? "Request" : `T-${number}`);
