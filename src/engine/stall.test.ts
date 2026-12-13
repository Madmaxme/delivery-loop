import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  failureTypeForHealKey,
  healChoice,
  HEAL_DECISION_JSON,
  ownerHealPrompt,
  recordedApproach,
  repeatsRecordedApproach,
  shipNoSignature,
  stallOwner,
  UNCHANGED_APPROACH,
} from "./stall.ts";

describe("stall", () => {
  it("sorts a no with the existing causes", () => {
    assert.equal(stallOwner({ kind: "quality", cause: "change", healsAlready: 0 }), "change");
    assert.equal(stallOwner({ kind: "quality", cause: "contract", healsAlready: 0 }), "change");
    assert.equal(stallOwner({ kind: "quality", cause: "environment", healsAlready: 0 }), "install");
    assert.equal(stallOwner({ kind: "quality", cause: "flake", healsAlready: 0 }), "wait");
    assert.equal(stallOwner({ kind: "quality", cause: "trunk", healsAlready: 0 }), "wait");
    assert.equal(stallOwner({ kind: "unscheduled", healsAlready: 0 }), "runner");
    assert.equal(stallOwner({ kind: "conflict", healsAlready: 0 }), "runner");
    assert.equal(stallOwner({ kind: "ship", healsAlready: 0 }), "install");
  });

  it("keeps the same owner when the no happens again", () => {
    assert.equal(stallOwner({ kind: "ship", healsAlready: 1 }), "install");
    assert.equal(stallOwner({ kind: "conflict", healsAlready: 1 }), "runner");
    assert.equal(stallOwner({ kind: "quality", cause: "environment", healsAlready: 1 }), "install");
  });

  it("maps a heal key to the type stored on the marker", () => {
    assert.equal(failureTypeForHealKey("heal:quality:api:red"), "quality-red");
    assert.equal(failureTypeForHealKey("heal:merge:conflict"), "merge-conflict");
    assert.equal(failureTypeForHealKey("heal:promote:stage-one"), "promote-failed");
    assert.equal(failureTypeForHealKey("install:continue:store"), "ship-failed");
    assert.equal(failureTypeForHealKey("heal:pending:still"), "quality-pending");
    assert.equal(failureTypeForHealKey("heal:unscheduled:none"), "quality-unscheduled");
    assert.equal(failureTypeForHealKey("runner:conflict"), "runner-blocked");
    assert.equal(failureTypeForHealKey("custom:key"), "other");
  });

  it("treats a different failure of the same command as a new no", () => {
    const social = shipNoSignature("waiting for build\nmissing required attribute socialMedia");
    const other = shipNoSignature("missing required attribute exportCompliance");
    assert.match(social, /socialMedia/);
    assert.match(other, /exportCompliance/);
    assert.notEqual(social, other);
    assert.equal(shipNoSignature(""), "");
    assert.equal(shipNoSignature("ok"), "ok");
    assert.equal(shipNoSignature("error token abcdefghijklmnopqrstuvwxyz123456"), "error token");
    assert.deepEqual(healChoice("{\"heal\":\"wait\"}"), { heal: "wait" });
    assert.deepEqual(healChoice("{\"heal\":\"login\"}"), { heal: "login" });
    assert.equal(healChoice("{\"heal\":\"edit\"}"), null);
    assert.equal(healChoice("{\"heal\":\"edit\",\"approach\":\"   \"}"), null);
    assert.deepEqual(healChoice("{\"heal\":\"edit\",\"approach\":\" fix the owner \"}"), {
      heal: "edit",
      approach: "fix the owner",
    });
    assert.equal(healChoice("**Verdict:** BUILDABLE"), null);
    assert.deepEqual(healChoice("```json\n{\"heal\":\"wait\"}\n```"), { heal: "wait" });
    assert.equal(repeatsRecordedApproach("Fix the owner", "fix the owner"), true);
    assert.equal(repeatsRecordedApproach("Fix the owner", "replace the check"), false);
    assert.equal(repeatsRecordedApproach(null, "fix the owner"), false);
    const markers = [
      { kind: "owner-heal", body: JSON.stringify({ key: "heal:quality:api:red", approach: "first" }) },
      { kind: "owner-heal", body: JSON.stringify({ key: "other", approach: "elsewhere" }) },
      { kind: "owner-heal", body: JSON.stringify({ key: "heal:quality:api:red", type: "quality-red", reason: "no" }) },
    ];
    assert.equal(recordedApproach(markers, "heal:quality:api:red"), null);
    assert.equal(recordedApproach(markers, "other"), "elsewhere");
    assert.equal(recordedApproach(markers.slice(0, 1), "heal:quality:api:red"), "first");
  });

  it("quotes the previous approach and requires a different one", () => {
    const prompt = ownerHealPrompt({ reason: "quality failure", previousApproach: "Fix the owner" });
    assert.match(prompt, /The previous approach was "Fix the owner"/);
    assert.match(prompt, /An edit has to name a different one/);
    assert.match(prompt, /The same approach does not run the check again/);
    assert.equal(prompt.includes(HEAL_DECISION_JSON), true);
    assert.equal(prompt.includes("missing or blank approach is not a decision"), true);
    assert.equal(UNCHANGED_APPROACH.includes("approach did not change"), true);
    const first = ownerHealPrompt({ reason: "quality failure" });
    assert.equal(first.includes("previous approach"), false);
  });
});
