/** One credential call. The line carries the slot, the endpoint class, and the status. */

export type CredentialNote = {
  slot: string;
  endpoint: string;
  status: number;
  /** Set when the mint ran again because the previous token was near expiry. */
  refresh?: boolean;
  /** Short API reason. A token, a header, or a URL is not a reason. */
  detail?: string;
};

export type CredentialNoteFn = (call: CredentialNote) => void;

const SLOTS = new Set([
  "mint",
  "gh-token",
  "linear",
  "figma",
  "primary",
  "jira",
  "fallback",
  "worker-http",
  "codex",
  "claude",
]);

const ENDPOINTS = new Set([
  "mint",
  "check-runs",
  "pulls",
  "contents",
  "commits",
  "compare",
  "actions",
  "issues",
  "git",
  "user",
  "rate-limit",
  "github",
  "linear-graphql",
  "jira-rest",
  "cursor-launch",
  "figma",
  "worker-http",
  "worker-http-start",
  "worker-http-status",
  "worker-http-seed",
  "worker-request-issue",
  "worker-request-assign",
  "copilot",
  "codex",
  "claude",
]);

type CountKey = { slot: string; endpoint: string; status: number; count: number };

const counts = new Map<string, CountKey>();

function cleanToken(value: string, allowed: Set<string>): string {
  return allowed.has(value) ? value : "unknown";
}

function cleanStatus(status: number): number {
  if (!Number.isInteger(status) || status < 0 || status > 599) return 0;
  return status;
}

/** GitHub path or URL, reduced to an endpoint class. The path itself is not logged. */
export function githubEndpointClass(path: string): string {
  const clean = path.replace(/^https:\/\/api\.github\.com/i, "").split("?")[0] ?? "";
  if (clean.includes("/check-runs")) return "check-runs";
  if (clean.includes("/contents")) return "contents";
  if (clean.includes("/pulls")) return "pulls";
  if (clean.includes("/issues")) return "issues";
  if (clean.includes("/actions/")) return "actions";
  if (clean.includes("/compare/")) return "compare";
  if (clean.includes("/commits")) return "commits";
  if (clean.includes("/git/")) return "git";
  if (clean === "/user" || clean.startsWith("/user/")) return "user";
  if (clean === "/rate_limit" || clean.startsWith("/rate_limit/")) return "rate-limit";
  return "github";
}

function cleanDetail(detail: string | undefined): string {
  if (!detail) return "";
  const clean = detail.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!clean || /https?:\/\//i.test(clean) || /bearer\s/i.test(clean)) return "";
  return clean;
}

export function formatCredentialLine(call: CredentialNote): string {
  const slot = cleanToken(call.slot, SLOTS);
  const endpoint = cleanToken(call.endpoint, ENDPOINTS);
  const status = cleanStatus(call.status);
  const refresh = call.refresh ? " refresh=1" : "";
  const detail = cleanDetail(call.detail);
  const suffix = detail ? ` detail=${detail}` : "";
  return `credential slot=${slot} endpoint=${endpoint} status=${status}${refresh}${suffix}`;
}

export function formatCredentialSummary(row: CountKey): string {
  return `credential summary slot=${row.slot} endpoint=${row.endpoint} status=${row.status} count=${row.count}`;
}

/** The run log prefixes every credential line. */
export function credentialLogText(line: string): string {
  return `[delivery-loop] ${line}`;
}

function remember(call: CredentialNote, bucket: Map<string, CountKey>): void {
  const slot = cleanToken(call.slot, SLOTS);
  const endpoint = cleanToken(call.endpoint, ENDPOINTS);
  const status = cleanStatus(call.status);
  const key = `${slot}\0${endpoint}\0${status}`;
  const row = bucket.get(key);
  if (row) row.count += 1;
  else bucket.set(key, { slot, endpoint, status, count: 1 });
}

export function summaryLines(bucket: Map<string, CountKey>): string[] {
  return [...bucket.values()]
    .sort((a, b) =>
      a.slot === b.slot
        ? a.endpoint === b.endpoint
          ? a.status - b.status
          : a.endpoint < b.endpoint
            ? -1
            : 1
        : a.slot < b.slot
          ? -1
          : 1,
    )
    .map(formatCredentialSummary);
}

function defaultWrite(line: string): void {
  process.stderr.write(`${credentialLogText(line)}\n`);
}

/** Record one call. `write` receives the line without the run-log prefix. */
export function noteCredential(call: CredentialNote, write?: (line: string) => void): void {
  const line = formatCredentialLine(call);
  (write ?? defaultWrite)(line);
  remember(call, counts);
}

export function credentialSummaryLines(): string[] {
  return summaryLines(counts);
}

/** One line per slot, endpoint class, and status. Nothing is written when no call was recorded. */
export function writeCredentialSummary(): void {
  for (const line of credentialSummaryLines()) defaultWrite(line);
}

export function mintCallStatus(exitStatus: number | null, ok: boolean): number {
  if (ok) return 200;
  if (typeof exitStatus === "number" && exitStatus > 0 && exitStatus <= 599) return exitStatus;
  return 0;
}

export function noteMint(input: {
  exitStatus: number | null;
  ok: boolean;
  refresh?: boolean;
  note?: CredentialNoteFn;
}): void {
  const note = input.note ?? noteCredential;
  note({
    slot: "mint",
    endpoint: "mint",
    status: mintCallStatus(input.exitStatus, input.ok),
    refresh: input.refresh,
  });
}

/** Runs once after HTTP 401. True means the next attempt must send a new credential. */
export type CredentialReacquire = () => boolean | Promise<boolean>;

/** Wait budget for a vendor throttle. The same call is retried. A second credential slot is not used. */
export type CredentialWait = {
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  maxWaitMs?: number;
  nowMs?: () => number;
};

export const DEFAULT_VENDOR_WAIT_ATTEMPTS = 3;
export const DEFAULT_VENDOR_WAIT_MS = 60_000;

const RATE_LIMIT_BODY =
  /rate limit exceeded|rate_limit_exceeded|secondary rate limit|too many requests/i;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retry-After is seconds or an HTTP date. A missing or unreadable value is null. */
export function retryAfterMs(header: string | null, nowMs = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Math.ceil(Number(trimmed) * 1000));
  const when = Date.parse(trimmed);
  if (!Number.isFinite(when)) return null;
  return Math.max(0, when - nowMs);
}

export function vendorWaitBody(text: string): boolean {
  return RATE_LIMIT_BODY.test(text);
}

/**
 * A vendor wait is HTTP 429, a Retry-After header, or a body that means the same thing.
 * HTTP 401 stays a credential refresh. HTTP 403 and 404 stay access failures unless the body is a wait.
 */
export async function isVendorWait(response: Response, nowMs = Date.now()): Promise<boolean> {
  if (response.status === 429) return true;
  if (response.ok) return false;
  const retry = retryAfterMs(response.headers.get("retry-after"), nowMs);
  if (retry !== null) return true;
  try {
    return vendorWaitBody(await response.clone().text());
  } catch {
    return false;
  }
}

function backoffMs(attempt: number): number {
  return 1000 * 2 ** Math.max(0, attempt - 1);
}

/**
 * One authenticated call.
 *
 * HTTP 401 is an invalid credential (RFC 6750 `invalid_token`): expired,
 * revoked, or malformed. GitHub's expired installation token and Linear's
 * rejected app token are both 401, and either can happen before the stated
 * expiry. When `reacquire` is set it runs once and the call runs once more.
 * The request closure must read the credential when it runs. A second 401
 * is returned. HTTP 403 is a scope or permission denial, not a new
 * credential, and is not retried. A static secret passes no `reacquire`.
 * A vendor wait retries this same call until the read succeeds or the wait
 * budget is spent. The spent budget returns the wait response.
 */
export async function credentialFetch(
  slot: string,
  endpoint: string,
  run: () => Promise<Response>,
  note: CredentialNoteFn = noteCredential,
  detailOf?: (response: Response) => Promise<string | undefined>,
  reacquire?: CredentialReacquire,
  wait?: CredentialWait,
): Promise<Response> {
  const once = async (refresh: boolean): Promise<Response> => {
    let response: Response;
    try {
      response = await run();
    } catch (error) {
      note({ slot, endpoint, status: 0 });
      throw error;
    }
    let detail: string | undefined;
    if (!response.ok && detailOf) {
      try {
        detail = await detailOf(response.clone());
      } catch {
        detail = undefined;
      }
    }
    note({ slot, endpoint, status: response.status, detail, ...(refresh ? { refresh: true } : {}) });
    return response;
  };
  const authenticated = async (): Promise<Response> => {
    const response = await once(false);
    if (response.status !== 401 || !reacquire) return response;
    if (!(await reacquire())) return response;
    return once(true);
  };
  const sleep = wait?.sleep ?? defaultSleep;
  const maxAttempts = wait?.maxAttempts ?? DEFAULT_VENDOR_WAIT_ATTEMPTS;
  const maxWaitMs = wait?.maxWaitMs ?? DEFAULT_VENDOR_WAIT_MS;
  const nowMs = wait?.nowMs ?? Date.now;
  let waited = 0;
  let attempt = 0;
  for (;;) {
    const response = await authenticated();
    if (!(await isVendorWait(response, nowMs()))) return response;
    attempt += 1;
    if (attempt >= maxAttempts || waited >= maxWaitMs) return response;
    const asked = retryAfterMs(response.headers.get("retry-after"), nowMs());
    const delay = Math.min(asked ?? backoffMs(attempt), Math.max(0, maxWaitMs - waited));
    if (delay > 0) await sleep(delay);
    waited += delay;
  }
}

/** Isolated recorder for tests. It does not write to the process log. */
export function createCredentialRecorder(): {
  note: CredentialNoteFn;
  lines: () => string[];
  summaryLines: () => string[];
} {
  const lines: string[] = [];
  const bucket = new Map<string, CountKey>();
  return {
    note(call) {
      lines.push(formatCredentialLine(call));
      remember(call, bucket);
    },
    lines: () => [...lines],
    summaryLines: () => summaryLines(bucket),
  };
}
