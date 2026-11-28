/** The werke server: sign-in by code, the token's own endpoints, and werke tools
 * over the stateless MCP endpoint (`/mcp`, JSON answers). */
import { CliError } from "./errors.js";

export class TokenRejected extends CliError {}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The server's address: https (plain http only on this machine), no trailing slash. */
export function normaliseServer(raw: string): string {
  let text = raw.trim();
  if (!text) throw new CliError("Give the server's address, for example https://app.example.com.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new CliError(`Not a server address: ${raw.trim()}`);
  }
  const ok = url.protocol === "https:" || (url.protocol === "http:" && LOCAL.has(url.hostname));
  if (!ok) throw new CliError(`The server must use https (plain http only for localhost): ${raw.trim()}`);
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** The JSON-RPC messages in an MCP answer: a JSON body, or server-sent events' `data:` lines. */
export function parseRpcMessages(contentType: string | null, body: string): unknown[] {
  if (!body.trim()) return [];
  if ((contentType ?? "").includes("text/event-stream")) {
    const out: unknown[] = [];
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data.trim()) out.push(JSON.parse(data));
    }
    return out;
  }
  const value = JSON.parse(body);
  return Array.isArray(value) ? value : [value];
}

export interface SignInRequest {
  folder: string;
  machine: string;
  name: string;
  scopes: string[];
}

export interface SignInStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

export interface IssuedToken {
  id: number | null;
  name: string;
  scopes: string[];
  token: string;
  url: string;
}

export type PollAnswer =
  | { status: "issued"; token: IssuedToken }
  | { status: "authorization_pending" | "slow_down" | "access_denied" | "expired_token" };

const POLL_ERRORS = new Set(["authorization_pending", "slow_down", "access_denied", "expired_token"]);

export class ServerClient {
  readonly base: string;
  private readonly fetch: typeof fetch;
  private readonly agent: string;
  private nextId = 1;

  constructor(base: string, opts: { fetch?: typeof fetch; version: string }) {
    this.base = base;
    this.fetch = opts.fetch ?? fetch;
    this.agent = `zettic/${opts.version}`;
  }

  private async request(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
    const headers: Record<string, string> = { "user-agent": this.agent, ...(init.headers as Record<string, string>) };
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    try {
      return await this.fetch(`${this.base}${path}`, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(90_000) });
    } catch (error) {
      throw new CliError(`Could not reach ${this.base}: ${(error as Error).message}`);
    }
  }

  private async postJson(path: string, body: unknown, token?: string): Promise<Response> {
    return this.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), token });
  }

  async startSignIn(req: SignInRequest): Promise<SignInStart> {
    const res = await this.postJson("/cli/device", { ...req, client: this.agent });
    if (res.status === 429) throw new CliError("Too many sign-ins from this address: wait a few minutes and try again.");
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 201 || res.status === 200) return data as unknown as SignInStart;
    const errors = data && typeof data.errors === "object" ? Object.values(data.errors as Record<string, string>) : [];
    throw new CliError(errors.length ? errors.join(" ") : `The server refused the sign-in (HTTP ${res.status}).`);
  }

  async pollSignIn(deviceCode: string): Promise<PollAnswer> {
    const res = await this.postJson("/cli/device/token", { device_code: deviceCode });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 200 && typeof data.token === "string") return { status: "issued", token: data as unknown as IssuedToken };
    if (typeof data.error === "string" && POLL_ERRORS.has(data.error)) return { status: data.error } as PollAnswer;
    if (res.status === 429) return { status: "slow_down" };
    throw new CliError(`The server answered the sign-in with HTTP ${res.status}.`);
  }

  /** Revokes the token itself; a token that already stopped working is fine. */
  async revoke(token: string): Promise<void> {
    const res = await this.request("/cli/token/revoke", { method: "POST", token });
    if (res.ok || res.status === 401) return;
    throw new CliError(`The server did not revoke the token (HTTP ${res.status}).`);
  }

  /** A werke skill's SKILL.md; null when the server has no such skill. */
  async skill(token: string, name: string): Promise<string | null> {
    const res = await this.request(`/cli/skills/${encodeURIComponent(name)}`, { token });
    if (res.status === 404) return null;
    if (res.status === 401) throw rejected();
    if (!res.ok) throw new CliError(`The server did not give the ${name} skill (HTTP ${res.status}).`);
    return res.text();
  }

  private async rpc(token: string, method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const res = await this.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }),
      token,
    });
    if (res.status === 401) throw rejected();
    const text = await res.text();
    if (!res.ok) throw new CliError(`The werke server answered HTTP ${res.status}: ${text.slice(0, 200)}`);
    const reply = parseRpcMessages(res.headers.get("content-type"), text).find(
      (m) => (m as { id?: unknown }).id === id,
    ) as { result?: Record<string, unknown>; error?: { message?: string } } | undefined;
    if (!reply) throw new CliError("The werke server gave no answer.");
    if (reply.error) throw new CliError(reply.error.message ?? "The werke server refused the call.");
    return reply.result ?? {};
  }

  /** Checks the token: a 401 throws TokenRejected. */
  async listTools(token: string): Promise<void> {
    await this.rpc(token, "tools/list");
  }

  /** A werke tool's answer (the JSON its text holds); a refusal throws its sentence. */
  async callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await this.rpc(token, "tools/call", { name, arguments: args });
    const content = Array.isArray(result.content) ? (result.content as { type?: string; text?: string }[]) : [];
    const text = content.find((c) => c.type === "text")?.text ?? "";
    if (result.isError) throw new CliError(text || `${name} failed.`);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
}

function rejected(): TokenRejected {
  return new TokenRejected("This folder's token no longer works: run `zettic login` in the folder.");
}
