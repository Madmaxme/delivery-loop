import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { effectiveIntakeRanks, priorityRank, sortIntakeTickets } from "./intake-rank.ts";

describe("intake rank", () => {
  it("orders urgent before none, and none after low", () => {
    assert.equal(priorityRank(1), 1);
    assert.equal(priorityRank(4), 4);
    assert.equal(priorityRank(0), 5);
    assert.equal(priorityRank(undefined), 5);
    const ordered = sortIntakeTickets([
      { identifier: "API-2", priority: 0, blockedBy: [] },
      { identifier: "API-9", priority: 1, blockedBy: [] },
      { identifier: "API-3", priority: 4, blockedBy: [] },
    ]);
    assert.deepEqual(ordered.map((ticket) => ticket.identifier), ["API-9", "API-3", "API-2"]);
  });

  it("lets a blocker inherit the strongest intake dependent", () => {
    const tickets = [
      { identifier: "API-1", priority: 4, blockedBy: [] },
      { identifier: "API-2", priority: 1, blockedBy: [{ identifier: "API-1" }] },
      { identifier: "API-3", priority: 2, blockedBy: [] },
    ];
    const ranks = effectiveIntakeRanks(tickets);
    assert.equal(ranks.get("API-1"), 1);
    assert.deepEqual(sortIntakeTickets(tickets).map((ticket) => ticket.identifier), ["API-1", "API-2", "API-3"]);
  });

  it("does not inherit from a blocker outside the intake set", () => {
    const tickets = [
      { identifier: "API-4", priority: 1, blockedBy: [{ identifier: "API-8" }] },
      { identifier: "API-5", priority: 3, blockedBy: [] },
    ];
    assert.deepEqual(sortIntakeTickets(tickets).map((ticket) => ticket.identifier), ["API-4", "API-5"]);
  });
});
