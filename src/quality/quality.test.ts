import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { deflateRawSync } from "node:zlib";

import { emitFrameClaims, emitImageClaims, emitPacketClaims, emitTextClaims, emitTicketClaims, isExampleClaimValue, readZipEntries } from "./claim-adapters.ts";
import { parseClaimDocumentText, writeClaimDocument } from "./claim-contract.ts";
import { emitClaims, emitDrift } from "./claim-emit.ts";
import { runDesignCompare } from "./design-compare.ts";
import { parseFailureTraceText, writeFailureTrace } from "./failure-trace.ts";

function storedZip(name: string, body: string, method = 0): Buffer {
  const nameBytes = Buffer.from(name);
  const raw = Buffer.from(body);
  const data = method === 8 ? deflateRawSync(raw) : raw;
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(method, 8);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(raw.length, 22);
  header.writeUInt16LE(nameBytes.length, 26);
  return Buffer.concat([header, nameBytes, data]);
}

describe("quality failure trace", () => {
  it("accepts the closed record and rejects free text", () => {
    const text = writeFailureTrace([{
      gate: "design-compare",
      adapter: "text",
      reasonCode: "claim-mismatch",
      claim: "customer-web:/book:copy:primary-button",
      expected: "Book a wash",
      actual: "Continue",
      sha: "aaa111",
      repo: "customer-web",
    }]);
    const records = parseFailureTraceText(text);
    assert.equal(records[0]?.expected, "Book a wash");
    assert.throws(() => parseFailureTraceText("Continue"), /not JSON/);
    assert.throws(() => parseFailureTraceText(JSON.stringify([{ gate: "design-compare" }])), /unknown or missing/);
    const timedOut = parseFailureTraceText(writeFailureTrace([{
      gate: "device-proof",
      adapter: "device-proof",
      reasonCode: "proof-timeout",
      claim: "operator-app",
      expected: "agent verdict ok",
      actual: "proof run exceeded the wait",
      sha: "aaa111",
      repo: "operator-app",
    }]));
    assert.equal(timedOut[0]?.reasonCode, "proof-timeout");
  });

  it("keeps a behavior-proof record beside an empty passing trace", () => {
    const empty = parseFailureTraceText("[]");
    const failed = parseFailureTraceText(writeFailureTrace([{
      gate: "behavior-proof",
      adapter: "behavior-proof",
      reasonCode: "journey-failed",
      claim: "customer-app/integration_test/auth_location_service_disabled_test.dart",
      expected: "drive passed",
      actual: "drive failed",
      sha: "7c8d4a6e88897e2e61c7abd092608ddb79763a49",
      repo: "customer-app",
    }]));
    const records = [...empty, ...failed].filter((record) => record.sha === "7c8d4a6e88897e2e61c7abd092608ddb79763a49");
    assert.equal(records.length, 1);
    assert.equal(records[0]?.gate, "behavior-proof");
  });
});

describe("claim adapters", () => {
  it("writes the same claim shape from text and packet", () => {
    const text = emitTextClaims({
      repo: "customer-web",
      route: "/book",
      locator: "ticket-spec",
      text: "copy: Book a wash\n",
    });
    assert.equal(text.claims[0]?.expected, "Book a wash");
    assert.equal(text.source.kind, "text");
    const zip = storedZip("spec.txt", "copy: Book a wash\n");
    const packet = emitPacketClaims({
      repo: "customer-web",
      route: "/book",
      locator: "linear-zip",
      entries: readZipEntries(zip),
    });
    assert.equal(packet.source.kind, "packet");
    assert.equal(packet.claims[0]?.expected, "Book a wash");
    assert.equal(packet.claims[0]?.kind, text.claims[0]?.kind);
    const deflated = emitPacketClaims({
      repo: "customer-web",
      route: "/book",
      locator: "linear-zip",
      entries: readZipEntries(storedZip("spec.txt", "copy: Book a wash\n", 8)),
    });
    assert.equal(deflated.claims[0]?.expected, "Book a wash");
    const image = emitImageClaims({
      repo: "operator-app",
      route: "/billing",
      locator: "https://uploads.linear.app/quickwash/billing.png",
    });
    assert.equal(image.source.kind, "image");
    assert.equal(image.claims[0]?.kind, "presence");
    assert.equal(isExampleClaimValue("$50.00"), true);
    assert.equal(isExampleClaimValue("Billing"), false);
    const frame = emitFrameClaims({
      repo: "operator-app",
      route: "/billing",
      locator: "https://www.figma.com/design/FILE/Billing?node-id=1-2",
      frame: { children: [{ characters: "Billing" }, { characters: "$50.00" }, { characters: "2026-12-01" }] },
    });
    assert.deepEqual(frame.claims.map((claim) => claim.expected), ["Billing"]);
  });

  it("emits ticket claims from an image and from unstructured ticket text", async () => {
    const image = await emitTicketClaims({
      repo: "operator-app",
      route: "/billing",
      sources: [{ kind: "image", locator: "https://uploads.linear.app/quickwash/billing.png" }],
    });
    assert.equal(image.source.kind, "image");
    assert.equal(image.claims[0]?.kind, "presence");
    const text = await emitTicketClaims({
      repo: "operator-app",
      route: "/billing",
      sources: [{ kind: "text", locator: "QUI-1", text: "Match the billing screen." }],
    });
    assert.equal(text.claims[0]?.expected, "screen matches ticket spec");
  });
});

describe("design-compare", () => {
  it("fails a copy mismatch and writes the shared trace", () => {
    const dir = mkdtempSync(join(tmpdir(), "design-compare-"));
    const claimsPath = join(dir, "design-claims.json");
    const png = join(dir, "browser.png");
    writeFileSync(png, "png");
    writeFileSync(claimsPath, writeClaimDocument(emitTextClaims({
      repo: "customer-web",
      route: "/book",
      locator: "ticket-spec",
      text: "copy: Book a wash\n",
    })));
    const result = runDesignCompare({
      repo: "customer-web",
      sha: "aaa111",
      claimsPath,
      captures: [{ route: "/book", png, sha: "aaa111", painted: true, verdict: "fail", saw: "Continue" }],
    });
    assert.equal(result.ok, false);
    assert.equal(result.trace[0]?.reasonCode, "claim-mismatch");
    assert.equal(result.trace[0]?.actual, "Continue");
    const missing = runDesignCompare({
      repo: "customer-web",
      sha: "aaa111",
      claimsPath,
      captures: [{ route: "/book", png, sha: "aaa111", painted: true, text: "Book a wash" }],
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.trace[0]?.actual, "no agent verdict");
    const passed = runDesignCompare({
      repo: "customer-web",
      sha: "bbb222",
      claimsPath,
      captures: [{ route: "/book", png, sha: "bbb222", painted: true, verdict: "ok", saw: "Book a wash" }],
    });
    assert.equal(passed.ok, true);
    assert.equal(passed.trace.length, 0);
  });

  it("fails when the committed emit drifts from the regenerated emit", () => {
    const dir = mkdtempSync(join(tmpdir(), "claim-drift-"));
    const source = join(dir, "spec.txt");
    const committed = join(dir, "design-claims.json");
    writeFileSync(source, "copy: Book a wash\n");
    const regenerated = emitClaims({
      adapter: "text",
      repo: "customer-web",
      route: "/book",
      locator: source,
      sourcePath: source,
    });
    writeFileSync(committed, writeClaimDocument(regenerated));
    assert.equal(emitDrift(committed, regenerated), false);
    writeFileSync(source, "copy: Continue\n");
    const drifted = emitClaims({
      adapter: "text",
      repo: "customer-web",
      route: "/book",
      locator: source,
      sourcePath: source,
    });
    assert.equal(emitDrift(committed, drifted), true);
    parseClaimDocumentText(writeClaimDocument(regenerated));
  });
});
