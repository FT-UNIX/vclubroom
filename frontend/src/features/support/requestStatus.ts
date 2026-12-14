import type { LinkedWorkItem, TicketStatus } from "./api";

export type Tone = "warning" | "success" | "neutral";

/** A request's status in the person's words (help-requests.md HR-5, HS-5): the pill, and the line on its page. */
export interface RequestStatus { pill: string; tone: Tone; line: string }

const CLOSED: TicketStatus[] = ["RESOLVED", "DECLINED", "DUPLICATE"];
export const isClosed = (status: TicketStatus | undefined) => !!status && CLOSED.includes(status);

/** The release the linked work names: released first, then in progress, then planned. Never its ref or title (HS-5). */
function release(work: LinkedWorkItem[] | undefined, state: "released" | "IN_PROGRESS" | "PLANNED"): string | undefined {
  const match = work?.find((w) => !!w.milestone && (state === "released" ? w.state === "DONE" && w.released : w.state === state));
  return match?.milestone;
}

export function requestStatus(request: { status?: TicketStatus; linkedWork?: LinkedWorkItem[]; reason?: string }): RequestStatus {
  const work = request.linkedWork;
  switch (request.status) {
    case "OPEN": {
      const planned = release(work, "PLANNED");
      return planned ? { pill: "Planned", tone: "neutral", line: `Planned for ${planned}` } : { pill: "Open", tone: "neutral", line: "Someone is looking at it." };
    }
    case "IN_PROGRESS": {
      const coming = release(work, "IN_PROGRESS") ?? release(work, "PLANNED");
      return { pill: "In progress", tone: "neutral", line: coming ? `In progress · coming in ${coming}` : "We're working on it." };
    }
    case "WAITING_ON_REPORTER":
      return { pill: "Waiting for you", tone: "warning", line: "We need your answer to carry on." };
    case "RESOLVED": {
      const released = release(work, "released");
      return { pill: "Done", tone: "success", line: released ? `Released in ${released}` : "Done. If it's still not right, reopen it." };
    }
    case "DECLINED":
      return { pill: "Not planned", tone: "neutral", line: request.reason ? `Not planned: ${request.reason}` : "Not planned." };
    case "DUPLICATE":
      return { pill: "Same as an earlier request", tone: "neutral", line: "Same as an earlier request. We'll tell you when it's fixed." };
    default:                                                                      // RECEIVED; U-182 A: the answer time
      return { pill: "Received", tone: "neutral", line: "We've got it. We usually answer within 2 days." };
  }
}
