import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { DeliveryState, ForgeAdapter, Ticket, TrackerAdapter, WorkerAdapter } from "../adapters/types.ts";
import type { ProjectPack } from "../schema/pack.ts";
import { handoffText } from "./packet.ts";
import { HOLD_REVISION_KIND } from "./hold-return.ts";
import { alignOpenTickets, sweep, type LoopDeps } from "./loop.ts";

const pack: ProjectPack = {
  schemaVersion: 2,
  tracker: "github",
  worker: "http",
  repos: [{ name: "api", url: "https://github.com/acme/api", trunk: "main" }],
  qualityCommand: "npm test",
  qualityWorkflow: "quality",
  invariantsFile: "invariants.md",
  eligibility: { mode: "none" },
  landingStrategy: "pull-request",
  promotionStages: [],
  status: { intake: "Todo", complete: "Dev Complete", hold: "Shaping", machineBacklog: "New" },
  connectors: ["sentry"],
};

const cited = handoffText((draft) => {
  draft.verdict = "NEEDS RESCOPE";
  draft.harnessPacket = true;
  draft.workOrder = null;
  draft.repos = [];
});

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "1",
    identifier: "API-1",
    title: "Double charge",
    body: "The charge ran twice.",
    stateName: "Todo",
    labels: [],
    issueType: null,
    assigneeId: null,
    fieldValues: {},
    attachments: [],
    criteriaRevision: "a".repeat(64),
    blockedBy: [],
    comments: [],
    ...overrides,
  };
}

function harness(rows: Ticket[], text = handoffText()) {
  const tickets = new Map(rows.map((row) => [row.identifier, { ...row }]));
  const states = new Map<string, DeliveryState>();
  const moves: string[] = [];
  const starts: string[] = [];
  const tracker: TrackerAdapter = {
    kind: "linear",
    async listIntake() {
      return [...tickets.values()].filter((row) => row.stateName === "Todo");
    },
    async listByState(state) {
      return [...tickets.values()].filter((row) => row.stateName === state);
    },
    async viewerId() {
      return "bot";
    },
    async holdFacts(identifier) {
      const row = tickets.get(identifier);
      return {
        actorId: row?.assigneeId ?? "bot",
        enteredAt: "2026-01-01T00:00:00.000Z",
        contentChangedAfter: false,
      };
    },
    async get(id) {
      const row = tickets.get(id);
      if (!row) throw new Error(`missing ${id}`);
      return { ...row };
    },
    async comment(id, body) {
      const row = tickets.get(id);
      if (!row) return;
      row.comments = [...row.comments, { body }];
    },
    async setState(id, next) {
      const row = tickets.get(id);
      if (!row) return;
      row.stateName = next;
      moves.push(`${id}:${next}`);
    },
    async addLabel() {},
    async removeLabel() {},
    stateStore: {
      async readDeliveryState(id) {
        return states.get(id) ?? { schemaVersion: 2, markers: [], stageReceipts: [] };
      },
      async writeDeliveryState(id, next) {
        states.set(id, next);
      },
    },
  };
  const worker: WorkerAdapter = {
    kind: "http",
    async start(input) {
      const match = input.prompt.match(/Ticket (API-\d+)/);
      starts.push(match?.[1] ?? "unknown");
      return { runId: `run-${starts.length}` };
    },
    async join() {
      return { status: "finished", branch: "delivery/api-1", head: "abc", text };
    },
  };
  const forge: ForgeAdapter = {
    async directLand({ expectedHeadSha }) { return expectedHeadSha; },
    async openPullRequest() {
      return { number: 4, url: "https://github.com/acme/api/pull/4", headSha: "abc", branch: "delivery/api-1", created: true };
    },
    async quality() {
      return { state: "success", detail: "quality success" };
    },
    async requestQualityRun() { return null; },
    async mergeability() { return { state: "clean", headSha: "abc" }; },
    async updateBranch() {},
    async compare() { return "ahead"; },
    async squashMerge() { return "trunk"; },
    async dispatch() {},
  };
  const deps: LoopDeps = {
    pack,
    tracker,
    worker,
    forge,
    invariantsMarkdown: "## charges-are-idempotent\n",
    maxQualityPolls: 1,
    async ownerChange() { return "changed"; },
    report() {},
  };
  return { tickets, states, moves, starts, deps };
}

describe("parked return and intake order", () => {
  it("leaves a same-revision machine park in Shaping", async () => {
    const env = harness([
      ticket({
        stateName: "Shaping",
        comments: [{ body: cited }],
      }),
    ]);
    env.states.set("API-1", {
      schemaVersion: 2,
      markers: [{ kind: HOLD_REVISION_KIND, body: "a".repeat(64), createdAt: "2026-01-01T00:00:00.000Z" }],
      stageReceipts: [],
    });
    await sweep(env.deps);
    assert.deepEqual(env.moves, []);
    assert.equal(env.tickets.get("API-1")?.stateName, "Shaping");
  });

  it("returns a machine park to Todo after the criteria revision changes", async () => {
    const env = harness([
      ticket({
        stateName: "Shaping",
        criteriaRevision: "b".repeat(64),
        comments: [{ body: cited }],
      }),
    ], handoffText((draft) => { draft.verdict = "NEEDS DIAGNOSIS"; }));
    env.states.set("API-1", {
      schemaVersion: 2,
      markers: [{ kind: HOLD_REVISION_KIND, body: "a".repeat(64), createdAt: "2026-01-01T00:00:00.000Z" }],
      stageReceipts: [],
    });
    await sweep(env.deps);
    assert.equal(env.moves[0], "API-1:Todo");
  });

  it("leaves a human Shaping card in place", async () => {
    const env = harness([
      ticket({
        stateName: "Shaping",
        assigneeId: "person",
        criteriaRevision: "b".repeat(64),
        comments: [{ body: cited }],
      }),
    ]);
    await alignOpenTickets(env.deps);
    assert.deepEqual(env.moves, []);
    assert.equal(env.tickets.get("API-1")?.stateName, "Shaping");
  });

  it("moves a machine New card to Todo and leaves a human New card", async () => {
    const env = harness([
      ticket({ identifier: "API-1", stateName: "New", creatorId: "bot" }),
      ticket({ identifier: "API-2", id: "2", stateName: "New", creatorId: "person" }),
    ]);
    await alignOpenTickets(env.deps);
    assert.deepEqual(env.moves, ["API-1:Todo"]);
    assert.equal(env.tickets.get("API-2")?.stateName, "New");
  });

  it("uses the same alignment function the sweep page runs", async () => {
    const parked = ticket({
      stateName: "Shaping",
      criteriaRevision: "b".repeat(64),
      comments: [{ body: cited }],
    });
    const aligned = harness([parked], handoffText((draft) => { draft.verdict = "NEEDS DIAGNOSIS"; }));
    aligned.states.set("API-1", {
      schemaVersion: 2,
      markers: [{ kind: HOLD_REVISION_KIND, body: "a".repeat(64), createdAt: "2026-01-01T00:00:00.000Z" }],
      stageReceipts: [],
    });
    await alignOpenTickets(aligned.deps);
    const swept = harness([{ ...parked }], handoffText((draft) => { draft.verdict = "NEEDS DIAGNOSIS"; }));
    swept.states.set("API-1", {
      schemaVersion: 2,
      markers: [{ kind: HOLD_REVISION_KIND, body: "a".repeat(64), createdAt: "2026-01-01T00:00:00.000Z" }],
      stageReceipts: [],
    });
    await sweep(swept.deps);
    assert.equal(aligned.moves[0], "API-1:Todo");
    assert.equal(swept.moves[0], "API-1:Todo");
  });

  it("starts the urgent ticket before a lower priority ticket", async () => {
    const env = harness([
      ticket({ identifier: "API-1", priority: 4 }),
      ticket({ identifier: "API-2", id: "2", priority: 1 }),
    ], handoffText((draft) => { draft.verdict = "NEEDS DIAGNOSIS"; }));
    await sweep(env.deps);
    assert.equal(env.starts[0], "API-2");
  });

  it("re-reads and re-sorts when a slot opens", async () => {
    const env = harness([
      ticket({ identifier: "API-1", priority: 4 }),
    ], handoffText((draft) => { draft.verdict = "NEEDS DIAGNOSIS"; }));
    const start = env.deps.worker.start.bind(env.deps.worker);
    env.deps.worker.start = async (input) => {
      const started = await start(input);
      if (env.starts.length === 1) {
        env.tickets.set("API-2", ticket({ identifier: "API-2", id: "2", priority: 1 }));
        env.tickets.set("API-3", ticket({ identifier: "API-3", id: "3", priority: 4 }));
      }
      return started;
    };
    await sweep(env.deps);
    assert.deepEqual(env.starts, ["API-1", "API-2", "API-3"]);
  });

  it("does not preempt a ticket that is already in flight", async () => {
    const env = harness([
      ticket({ identifier: "API-1", priority: 4 }),
    ], handoffText((draft) => { draft.verdict = "NEEDS DIAGNOSIS"; }));
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const join = env.deps.worker.join.bind(env.deps.worker);
    env.deps.worker.join = async (runId) => {
      await held;
      return join(runId);
    };
    const start = env.deps.worker.start.bind(env.deps.worker);
    env.deps.worker.start = async (input) => {
      const started = await start(input);
      if (env.starts.length === 1) {
        env.tickets.set("API-2", ticket({ identifier: "API-2", id: "2", priority: 1 }));
        release?.();
      }
      return started;
    };
    const results = await sweep(env.deps);
    assert.equal(env.starts[0], "API-1");
    assert.equal(results.some((row) => row.identifier === "API-1"), true);
  });

  it("does not pull a blocker that is outside intake", async () => {
    const env = harness([
      ticket({
        identifier: "API-2",
        id: "2",
        priority: 1,
        blockedBy: [{ identifier: "API-8", stateName: "Soon" }],
      }),
    ]);
    const results = await sweep(env.deps);
    assert.deepEqual(results.map((row) => `${row.identifier}:${row.outcome}`), ["API-2:skipped-graph"]);
    assert.equal(env.starts.length, 0);
    assert.equal(env.tickets.has("API-8"), false);
  });
});
