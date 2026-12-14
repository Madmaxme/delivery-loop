import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { WorkerResult } from "../adapters/types.ts";
import type { TraceConfig } from "../schema/pack.ts";
import type { OwnerChangeKind } from "./stall.ts";

/** One finished worker run. The ticket loop does not read this back. */
export type RunObservation = {
  schemaVersion: 1;
  install: string;
  ticket: string;
  phase: string;
  engineRef: string;
  runId: string;
  status: "finished" | "failed";
  head?: string;
  branches?: { repoUrl: string; branch: string }[];
  vendor?: string;
  vendorRunId?: string;
  heal?: {
    key: string;
    choice: "edit" | "wait" | "login" | "unparsed" | "unchanged";
    counted: boolean;
    cause?: string;
    owner?: string;
    ownerChange?: OwnerChangeKind;
  };
};

export type TraceSink = {
  record(observation: RunObservation): Promise<void>;
};

export const noopTraceSink: TraceSink = {
  async record() {},
};

const VENDOR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const VENDOR_RUN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const CURSOR_RUN = /^bc-[A-Za-z0-9-]+$/;

let cachedEngineRef: string | undefined;

export function engineRef(): string {
  if (cachedEngineRef) return cachedEngineRef;
  const packagePath = join(dirname(fileURLToPath(import.meta.url)), "../../package.json");
  const version = (JSON.parse(readFileSync(packagePath, "utf8")) as { version: string }).version;
  cachedEngineRef = `v${version}`;
  return cachedEngineRef;
}

export function vendorOf(runId: string, result?: WorkerResult): { vendor?: string; vendorRunId?: string } {
  const vendor = result?.vendor?.trim() ?? "";
  const vendorRunId = result?.vendorRunId?.trim() ?? "";
  if (VENDOR.test(vendor) && VENDOR_RUN.test(vendorRunId)) return { vendor, vendorRunId };
  if (CURSOR_RUN.test(runId)) return { vendor: "cursor", vendorRunId: runId };
  return {};
}

export function buildRunObservation(input: {
  install: string;
  ticket: string;
  phase: string;
  runId: string;
  status: "finished" | "failed";
  engineRef?: string;
  result?: WorkerResult;
  heal?: RunObservation["heal"];
}): RunObservation {
  const vendor = vendorOf(input.runId, input.result);
  const head = input.result?.head?.trim() ?? "";
  const branches = input.result?.branches?.filter((row) => row.repoUrl && row.branch);
  return {
    schemaVersion: 1,
    install: input.install,
    ticket: input.ticket,
    phase: input.phase,
    engineRef: input.engineRef ?? engineRef(),
    runId: input.runId,
    status: input.status,
    ...(head ? { head } : {}),
    ...(branches && branches.length > 0 ? { branches } : {}),
    ...vendor,
    ...(input.heal ? { heal: input.heal } : {}),
  };
}

export function traceSink(
  config: TraceConfig | undefined,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
): TraceSink {
  if (!config || config.kind === "none") return noopTraceSink;
  const urlEnv = config.urlEnv;
  return {
    async record(observation) {
      const url = env[urlEnv]?.trim() ?? "";
      if (!url) return;
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(observation),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`trace sink status ${response.status}`);
    },
  };
}

/** A sink failure stays here. The ticket still moves. */
export async function recordTrace(sink: TraceSink, observation: RunObservation): Promise<void> {
  try {
    await sink.record(observation);
  } catch {
    return;
  }
}
