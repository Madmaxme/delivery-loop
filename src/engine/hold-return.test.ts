import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { handoffText } from "./packet.ts";
import { citedNeedsRescope, machineBacklogEntersIntake, machineParkReturns } from "./hold-return.ts";

const cited = handoffText((draft) => {
  draft.verdict = "NEEDS RESCOPE";
  draft.harnessPacket = true;
  draft.workOrder = null;
  draft.repos = [];
});

describe("hold return", () => {
  it("returns a machine park only after the criteria revision changes", () => {
    assert.equal(citedNeedsRescope([cited]), true);
    assert.equal(machineParkReturns({
      parkedByDelivery: true,
      citedRescope: true,
      parkRevision: "a".repeat(64),
      criteriaRevision: "a".repeat(64),
      contentChangedAfterPark: false,
    }), false);
    assert.equal(machineParkReturns({
      parkedByDelivery: true,
      citedRescope: true,
      parkRevision: "a".repeat(64),
      criteriaRevision: "b".repeat(64),
      contentChangedAfterPark: false,
    }), true);
  });

  it("leaves a human park in place", () => {
    assert.equal(machineParkReturns({
      parkedByDelivery: false,
      citedRescope: true,
      parkRevision: "a".repeat(64),
      criteriaRevision: "b".repeat(64),
      contentChangedAfterPark: true,
    }), false);
  });

  it("returns when the latest stored verdict is no longer a cited rescope", () => {
    const later = handoffText((draft) => {
      draft.verdict = "BUILDABLE";
      draft.harnessPacket = true;
    });
    assert.equal(citedNeedsRescope([cited, later]), false);
    assert.equal(citedNeedsRescope([later, cited]), true);
  });

  it("moves a machine backlog card only when the delivery actor filed it", () => {
    assert.equal(machineBacklogEntersIntake({ creatorId: "bot", viewerId: "bot" }), true);
    assert.equal(machineBacklogEntersIntake({ creatorId: "person", viewerId: "bot" }), false);
  });
});
