import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

import { readCatalog } from "../design/check.ts";
import { credentialFetch } from "../engine/credential-log.ts";
import { parseFigmaTarget, type TicketDesignSource } from "../engine/design-gate.ts";
import { readClaimDocument, type ClaimDocument, type DesignClaim } from "./claim-contract.ts";

function revisionOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function claimId(repo: string, route: string, kind: DesignClaim["kind"], name: string): string {
  return `${repo}:${route}:${kind}:${name}`;
}

export function emitTextClaims(input: {
  repo: string;
  route: string;
  locator: string;
  text: string;
}): ClaimDocument {
  const claims: DesignClaim[] = [];
  for (const line of input.text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(copy|token|primitive|layout|presence)\s*:\s*(.+)$/.exec(trimmed);
    if (!match) continue;
    const kind = match[1] as DesignClaim["kind"];
    const expected = match[2]!.trim();
    claims.push({
      id: claimId(input.repo, input.route, kind, expected),
      place: { repo: input.repo, route: input.route },
      kind,
      expected,
    });
  }
  if (claims.length === 0) {
    const expected = input.text.trim();
    if (!expected) throw new Error("text spec is empty");
    claims.push({
      id: claimId(input.repo, input.route, "copy", "spec"),
      place: { repo: input.repo, route: input.route },
      kind: "copy",
      expected,
    });
  }
  return readClaimDocument({
    source: { kind: "text", locator: input.locator, revision: revisionOf(input.text) },
    claims,
  });
}

export function emitPrimitiveClaims(input: { repo: string; route: string; catalogPath: string }): ClaimDocument {
  const catalogText = readFileSync(input.catalogPath, "utf8");
  const catalog = readCatalog(input.catalogPath);
  const claims: DesignClaim[] = catalog.primitives.map((primitive) => ({
    id: claimId(input.repo, input.route, "primitive", primitive.name),
    place: { repo: input.repo, route: input.route },
    kind: "primitive",
    expected: primitive.name,
  }));
  return readClaimDocument({
    source: { kind: "primitives", locator: input.catalogPath, revision: revisionOf(catalogText) },
    claims,
  });
}

export function emitFrameClaims(input: {
  repo: string;
  route: string;
  locator: string;
  frame: unknown;
}): ClaimDocument {
  const texts = collectFrameText(input.frame);
  const revision = revisionOf(JSON.stringify(input.frame));
  if (texts.length === 0) {
    return readClaimDocument({
      source: { kind: "frame", locator: input.locator, revision },
      claims: [{
        id: claimId(input.repo, input.route, "presence", "frame"),
        place: { repo: input.repo, route: input.route },
        kind: "presence",
        expected: "screen matches provided frame",
      }],
    });
  }
  return readClaimDocument({
    source: { kind: "frame", locator: input.locator, revision },
    claims: texts.map((expected, index) => ({
      id: claimId(input.repo, input.route, "copy", `frame-${index + 1}`),
      place: { repo: input.repo, route: input.route },
      kind: "copy" as const,
      expected,
    })),
  });
}

/** A mockup amount or sample date is an example. Labels and required copy stay. */
export function isExampleClaimValue(text: string): boolean {
  const value = text.trim();
  if (/^\$?\d{1,3}(?:,\d{3})*(?:\.\d{2})?$/.test(value)) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return true;
  if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?$/i.test(value)) return true;
  return false;
}

function collectFrameText(value: unknown, acc: string[] = []): string[] {
  if (!value || typeof value !== "object") return acc;
  if (Array.isArray(value)) {
    for (const item of value) collectFrameText(item, acc);
    return acc;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.characters === "string" && record.characters.trim()) {
    const text = record.characters.trim();
    if (!isExampleClaimValue(text)) acc.push(text);
  }
  for (const child of Object.values(record)) collectFrameText(child, acc);
  return acc;
}

export function emitImageClaims(input: {
  repo: string;
  route: string;
  locator: string;
}): ClaimDocument {
  return readClaimDocument({
    source: { kind: "image", locator: input.locator, revision: revisionOf(input.locator) },
    claims: [{
      id: claimId(input.repo, input.route, "presence", "attached-design"),
      place: { repo: input.repo, route: input.route },
      kind: "presence",
      expected: "screen matches attached design",
    }],
  });
}

export function emitPacketClaims(input: {
  repo: string;
  route: string;
  locator: string;
  entries: { name: string; bytes: Buffer }[];
}): ClaimDocument {
  const claimFile = input.entries.find((entry) => /(^|\/)design-claims\.json$/.test(entry.name));
  if (claimFile) {
    const document = readClaimDocument(JSON.parse(claimFile.bytes.toString("utf8")));
    return readClaimDocument({
      source: { kind: "packet", locator: input.locator, revision: revisionOf(claimFile.bytes.toString("utf8")) },
      claims: document.claims.map((claim) => ({
        ...claim,
        place: { repo: input.repo, route: claim.place.route || input.route },
      })),
    });
  }
  const textFile = input.entries.find((entry) => /\.(txt|md)$/.test(entry.name));
  if (!textFile) throw new Error("packet has no claim document or text spec");
  const emitted = emitTextClaims({
    repo: input.repo,
    route: input.route,
    locator: input.locator,
    text: textFile.bytes.toString("utf8"),
  });
  return readClaimDocument({
    source: { kind: "packet", locator: input.locator, revision: emitted.source.revision },
    claims: emitted.claims,
  });
}

export function readZipEntries(bytes: Buffer): { name: string; bytes: Buffer }[] {
  const entries: { name: string; bytes: Buffer }[] = [];
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (bytes.readUInt32LE(offset) !== 0x04034b50) break;
    const method = bytes.readUInt16LE(offset + 8);
    const compressed = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    const payload = bytes.subarray(start, start + compressed);
    let body: Buffer;
    if (method === 0) body = Buffer.from(payload);
    else if (method === 8) body = inflateRawSync(payload);
    else throw new Error(`packet entry ${name} uses an unsupported compression method`);
    if (!name.endsWith("/")) entries.push({ name, bytes: body });
    offset = start + compressed;
  }
  if (entries.length === 0) throw new Error("packet zip is unreadable");
  return entries;
}

export async function fetchFigmaFrameJson(url: string, token: string, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const target = parseFigmaTarget(url);
  if (!target) throw new Error("frame locator is not a Figma URL");
  if (!token.trim()) throw new Error("FIGMA_ACCESS_TOKEN is unset");
  const path = target.nodeId
    ? `/v1/files/${encodeURIComponent(target.fileKey)}/nodes?ids=${encodeURIComponent(target.nodeId)}`
    : `/v1/files/${encodeURIComponent(target.fileKey)}`;
  const response = await credentialFetch(
    "figma",
    "figma",
    () =>
      fetchImpl(`https://api.figma.com${path}`, {
        headers: { "X-Figma-Token": token },
      }),
  );
  if (!response.ok) throw new Error(`figma read failed: ${response.status}`);
  return response.json();
}

export async function emitTicketClaims(input: {
  repo: string;
  route: string;
  sources: TicketDesignSource[];
  figmaToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<ClaimDocument> {
  if (input.sources.length === 0) throw new Error("ticket has no design source");
  const claims: DesignClaim[] = [];
  const locators: string[] = [];
  let kind: ClaimDocument["source"]["kind"] = "text";
  for (const source of input.sources) {
    locators.push(source.locator);
    if (source.kind === "frame") {
      kind = "frame";
      const frame = await fetchFigmaFrameJson(source.locator, input.figmaToken ?? "", input.fetchImpl ?? fetch);
      const emitted = emitFrameClaims({
        repo: input.repo,
        route: input.route,
        locator: source.locator,
        frame,
      });
      claims.push(...emitted.claims);
      continue;
    }
    if (source.kind === "image") {
      if (kind === "text") kind = "image";
      claims.push(...emitImageClaims({ repo: input.repo, route: input.route, locator: source.locator }).claims);
      continue;
    }
    if (source.kind === "packet") {
      kind = "packet";
      const response = await credentialFetch("linear", "linear-graphql", () => (input.fetchImpl ?? fetch)(source.locator));
      if (!response.ok) throw new Error(`packet read failed: ${response.status}`);
      const emitted = emitPacketClaims({
        repo: input.repo,
        route: input.route,
        locator: source.locator,
        entries: readZipEntries(Buffer.from(await response.arrayBuffer())),
      });
      claims.push(...emitted.claims);
      continue;
    }
    const structured = source.text.split(/\r?\n/).some((line) => /^(copy|token|primitive|layout|presence)\s*:/.test(line.trim()));
    if (structured) {
      const emitted = emitTextClaims({
        repo: input.repo,
        route: input.route,
        locator: source.locator,
        text: source.text,
      });
      claims.push(...emitted.claims);
    } else {
      claims.push({
        id: claimId(input.repo, input.route, "presence", "ticket-spec"),
        place: { repo: input.repo, route: input.route },
        kind: "presence",
        expected: "screen matches ticket spec",
      });
    }
  }
  const unique: DesignClaim[] = [];
  const ids = new Set<string>();
  for (const claim of claims) {
    if (ids.has(claim.id)) continue;
    ids.add(claim.id);
    unique.push(claim);
  }
  return readClaimDocument({
    source: { kind, locator: locators.join(" "), revision: revisionOf(JSON.stringify(unique)) },
    claims: unique,
  });
}
