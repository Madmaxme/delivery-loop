import { readHandoff } from "./packet.ts";

export const HOLD_REVISION_KIND = "hold-revision";

export function citedNeedsRescope(comments: readonly string[]): boolean {
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const handoff = readHandoff(comments[index] ?? "");
    if (!handoff) continue;
    return handoff.verdict === "NEEDS RESCOPE" && handoff.harnessPacket === true;
  }
  return false;
}

export function machineParkReturns(input: {
  parkedByDelivery: boolean;
  citedRescope: boolean;
  parkRevision: string | null;
  criteriaRevision: string;
  contentChangedAfterPark: boolean;
}): boolean {
  if (!input.parkedByDelivery || !input.citedRescope) return false;
  if (input.parkRevision) return input.parkRevision !== input.criteriaRevision;
  return input.contentChangedAfterPark;
}

export function machineBacklogEntersIntake(input: {
  creatorId: string | null | undefined;
  viewerId: string | null | undefined;
}): boolean {
  const creator = input.creatorId?.trim() ?? "";
  const viewer = input.viewerId?.trim() ?? "";
  return Boolean(creator && viewer && creator === viewer);
}
