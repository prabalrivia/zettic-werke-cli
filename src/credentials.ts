/** The folders' tokens on this machine: `~/.config/zettic/credentials.json`, mode
 * 0600 in a 0700 folder, one entry per folder id. Never inside a project folder. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { CliError } from "./errors.js";
import { writeAtomic } from "./fsutil.js";

export type Env = Record<string, string | undefined>;

export interface FolderCredential {
  server: string;
  token: string;
  token_id: number | null;
  name: string;
  scopes: string[];
  created_at: string;
}

export interface Credentials {
  version: 1;
  folders: Record<string, FolderCredential>;
}

export function configDir(env: Env): string {
  return env.ZETTIC_CONFIG_DIR || join(env.HOME || homedir(), ".config", "zettic");
}

export function credentialsPath(env: Env): string {
  return join(configDir(env), "credentials.json");
}

export function loadCredentials(env: Env): Credentials {
  const path = credentialsPath(env);
  if (!existsSync(path)) return { version: 1, folders: {} };
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    const folders = data && typeof data.folders === "object" && data.folders ? data.folders : {};
    return { version: 1, folders };
  } catch {
    throw new CliError(`${path} is not valid JSON: fix it or remove it and sign the folders in again.`);
  }
}

function save(env: Env, creds: Credentials): void {
  writeAtomic(credentialsPath(env), `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
}

export function getCredential(env: Env, id: string): FolderCredential | null {
  return loadCredentials(env).folders[id] ?? null;
}

export function putCredential(env: Env, id: string, cred: FolderCredential): void {
  const creds = loadCredentials(env);
  creds.folders[id] = cred;
  save(env, creds);
}

export function removeCredential(env: Env, id: string): boolean {
  const creds = loadCredentials(env);
  if (!(id in creds.folders)) return false;
  delete creds.folders[id];
  save(env, creds);
  return true;
}
