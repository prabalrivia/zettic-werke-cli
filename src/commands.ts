/** The `zettic` commands. */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";

import { type Agent, AGENT_NAMES, AGENT_QUESTION, agentList, detectAgents, parseAgents, pickAgents, SKILLS_DIR } from "./agents/choice.js";
import { claudeState, connectClaude, disconnectClaude } from "./agents/claude.js";
import { CODEX_FILE, codexPath, codexTrusted, hasWerke, removeCodex, writeCodex } from "./agents/codex.js";
import type { Ctx } from "./context.js";
import { type FolderCredential, getCredential, putCredential, removeCredential } from "./credentials.js";
import { CliError } from "./errors.js";
import { findFolder, type FolderFile, newFolderId, readFolderFile, writeFolderFile } from "./folder.js";
import { addExcludes, isTracked } from "./git.js";
import { runBridge } from "./bridge.js";
import { machineName, tokenName } from "./names.js";
import { normaliseServer, ServerClient, TokenRejected } from "./server.js";
import { signInByCode } from "./signin.js";
import { splitTags, validateTag, validateTags } from "./tags.js";
import { startUpdateCheck } from "./update.js";
import { adoptWerk, folderItems, listWerke, removeSkills, SKILLS, skillExcludes, type SkillsDone, skillPath, tagsInUse, writeSkills } from "./werke.js";

/** The CLI asks for every scope; the user can untick any but read on the approval page. */
export const SCOPES = ["read", "werke", "connectors", "recommendations"];

const HELP = `zettic: set a project folder up for your Zettic werke

Usage: zettic <command> [options]

  zettic init [--server URL] [--tags a,b] [--agent claude|codex] [--no-skills]
      Sign the folder in by code, write .zettic/werke.json, set up the coding agent you pick
      (its skills and its connection to the werke server), keep it all out of git, and sync
      the werke list. Asks for the server every time unless --server is given, and for the
      agent unless --agent is given (--agent claude --agent codex for both). --tags adds to
      the folder's tags.
  zettic login [--new]          Sign the folder in again (the new token replaces the old one);
                                --new gives a copied folder its own id and token.
  zettic logout                 Revoke the folder's token, forget it, remove the agents' entries.
  zettic status                 The folder's server, token, tags, werke list and agents.
  zettic tags [add|remove] [tag ...] [--first]
                                List or change the folder's tags (then sync).
  zettic adopt <werk id> [--tag TAG]
                                Add one of the folder's tags to a werk (then sync).
  zettic sync                   Rewrite the werke list and refresh the werke skills.
  zettic connect [--agent claude|codex]
                                Set the folder's agents up again (after a move), or change
                                them: --agent picks them anew; an agent left out is removed.
  zettic headers                For Claude Code: print the folder's authorization header.
  zettic mcp                    For Codex: the MCP bridge to the werke server.
  zettic --version              The version.

The token never goes into the folder: it is kept in ~/.config/zettic/credentials.json (0600).
ZETTIC_NO_UPDATE_CHECK=1 turns the daily update check off.`;

type Options = NonNullable<ParseArgsConfig["options"]>;

function parse(args: string[], options: Options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new CliError(`${(error as Error).message.split("\n")[0]} Run \`zettic --help\`.`);
  }
}

// ----------------------------------------------------------------------------- shared steps

function client(ctx: Ctx, server: string): ServerClient {
  return new ServerClient(server, { fetch: ctx.fetch, version: ctx.version });
}

function requireFolder(ctx: Ctx): { root: string; file: FolderFile } {
  const root = findFolder(ctx.cwd);
  if (!root) throw new CliError("No werke folder here: run `zettic init` in the project folder.");
  return { root, file: readFolderFile(root)! };
}

function requireCredential(ctx: Ctx, root: string, file: FolderFile): FolderCredential {
  const cred = file.id ? getCredential(ctx.env, file.id) : null;
  if (!cred) throw new CliError(`This folder is not signed in: run \`zettic login\` in ${root}.`);
  return cred;
}

function requireServer(file: FolderFile): string {
  if (!file.server) throw new CliError("The folder file names no server: run `zettic init`.");
  return file.server;
}

async function signIn(ctx: Ctx, root: string, file: FolderFile & { id: string; server: string }): Promise<FolderCredential> {
  const folder = basename(root);
  const machine = machineName(ctx.hostname());
  const name = tokenName(folder, machine, file.id);
  const issued = await signInByCode(client(ctx, file.server), { folder, machine, name, scopes: SCOPES }, {
    out: ctx.out,
    openUrl: ctx.openUrl,
    sleep: ctx.sleep,
    now: () => ctx.now().getTime(),
  });
  const cred: FolderCredential = {
    server: file.server,
    token: issued.token,
    token_id: issued.id ?? null,
    name: issued.name || name,
    scopes: issued.scopes ?? [],
    created_at: ctx.now().toISOString(),
  };
  putCredential(ctx.env, file.id, cred);
  ctx.out(`Signed in: the token ${cred.name} (${cred.scopes.join(", ")}) is kept on this machine, not in the folder.`);
  return cred;
}

/** Rewrites the werke list and saves the folder file. */
async function syncList(ctx: Ctx, root: string, file: FolderFile, cred: FolderCredential, answer?: unknown): Promise<number> {
  const items = folderItems(answer ?? (await listWerke(client(ctx, cred.server), cred.token)), file.tags);
  file.werke = { synced_at: ctx.now().toISOString(), items };
  writeFolderFile(root, file);
  return items.length;
}

async function syncAfterChange(ctx: Ctx, root: string, file: FolderFile): Promise<void> {
  const cred = file.id ? getCredential(ctx.env, file.id) : null;
  if (!cred) {
    writeFolderFile(root, file);
    ctx.out("Not signed in, so the werke list was not synced: run `zettic login`, then `zettic sync`.");
    return;
  }
  const count = await syncList(ctx, root, file, cred);
  ctx.out(`The werke list holds ${count} werk${count === 1 ? "" : "e"} carrying ${file.tags.join(", ")}.`);
}

function excludePaths(agents: readonly Agent[], skills: boolean): string[] {
  return [
    ".zettic/",
    ...(agents.includes("codex") ? [CODEX_FILE.split("\\").join("/")] : []),
    ...(skills ? agents.flatMap(skillExcludes) : []),
  ];
}

async function keepOutOfGit(ctx: Ctx, root: string, paths: string[]): Promise<void> {
  const done = await addExcludes(root, paths, ctx.run);
  if (!done) ctx.out("Not a git repository: nothing was added to git's excludes.");
}

async function connectAgents(ctx: Ctx, root: string, server: string, agents: readonly Agent[]): Promise<void> {
  if (agents.includes("claude")) {
    const claude = await connectClaude(root, server, ctx.self, ctx.run);
    ctx.out(
      claude === "connected"
        ? "Claude Code: the werke server is set for this folder (its local scope). Open Claude Code here and accept the trust dialog once; the werke tools then connect."
        : "Claude Code's `claude` command was not found: install Claude Code, then run `zettic connect` here.",
    );
  }
  if (agents.includes("codex")) {
    if (await isTracked(root, CODEX_FILE, ctx.run)) {
      ctx.out(`Codex: ${CODEX_FILE} is tracked by git, so it was left alone. Untrack it, or add the werke server to Codex by hand.`);
    } else {
      writeCodex(root, ctx.self.node, ctx.self.script);
      ctx.out(`Codex: ${CODEX_FILE} starts the werke bridge. Codex reads it once you trust this project.`);
    }
  }
  if (agents.length && ctx.self.script.includes(`${"/"}_npx${"/"}`)) {
    ctx.out("You ran zettic through npx: the agents call it from npm's cache, which npm may clean. For a lasting setup, `npm i -g @zettic/werke` and run `zettic connect`.");
  }
}

/** Takes an agent the folder no longer uses out: its connection and the skills this CLI wrote. */
async function dropAgent(ctx: Ctx, root: string, agent: Agent): Promise<void> {
  if (agent === "claude") {
    if ((await disconnectClaude(root, ctx.run)) === "removed") ctx.out("Claude Code's werke server for this folder was removed.");
  } else if (removeCodex(root)) {
    ctx.out(`The werke server was removed from ${CODEX_FILE}.`);
  }
  const removed = await removeSkills(root, ctx.run, agent);
  if (removed.length) ctx.out(`${AGENT_NAMES[agent]}'s werke skills were removed: ${removed.join(", ")}.`);
}

function tellSkills(ctx: Ctx, done: SkillsDone): void {
  for (const agent of Object.keys(SKILLS_DIR) as Agent[]) {
    const dir = SKILLS_DIR[agent];
    const mine = done.written.filter((rel) => rel.startsWith(`${dir}/`) || rel.startsWith(`${dir}\\`));
    if (mine.length) ctx.out(`Skills for ${AGENT_NAMES[agent]} in ${dir}/: ${SKILLS.filter((s) => mine.some((rel) => rel.includes(s))).join(", ")}.`);
  }
  for (const swap of done.replaced) ctx.out(`Replaced the older skill ${swap}.`);
  if (done.skipped.length) ctx.out(`Left alone (tracked by git): ${done.skipped.join(", ")}.`);
  if (done.missing.length) ctx.out(`The server does not offer: ${done.missing.join(", ")}.`);
}

/** Sets ``agents`` up in the folder (git excludes, skills, connection) and takes out any agent of
 * ``previous`` no longer among them. Skills need a token; without one they are left for later. */
async function setUpAgents(
  ctx: Ctx,
  root: string,
  server: string,
  agents: readonly Agent[],
  previous: readonly Agent[],
  opts: { skills: boolean; cred: FolderCredential | null; refreshOnly?: readonly Agent[] },
): Promise<void> {
  await keepOutOfGit(ctx, root, excludePaths(agents, opts.skills));
  if (opts.skills && opts.cred) {
    const api = client(ctx, opts.cred.server);
    const refresh = agents.filter((a) => opts.refreshOnly?.includes(a));
    const fresh = agents.filter((a) => !refresh.includes(a));
    if (fresh.length) tellSkills(ctx, await writeSkills(api, opts.cred.token, root, ctx.run, fresh));
    if (refresh.length) tellSkills(ctx, await writeSkills(api, opts.cred.token, root, ctx.run, refresh, { only: "present" }));
  } else if (opts.skills) {
    ctx.out("Not signed in, so no skills were written: run `zettic login`, then `zettic sync`.");
  }
  await connectAgents(ctx, root, server, agents);
  for (const agent of previous.filter((a) => !agents.includes(a))) await dropAgent(ctx, root, agent);
}

/** The folder's coding agents: from --agent, else asked (Enter keeps the folder's), else the
 * folder's own. */
async function chooseAgents(ctx: Ctx, given: string[] | undefined, current: readonly Agent[]): Promise<Agent[]> {
  if (given?.length) {
    const agents = parseAgents(given);
    if (!agents.length) throw new CliError("Give the coding agent with --agent claude or --agent codex.");
    return agents;
  }
  if (!ctx.prompter.interactive) {
    if (current.length) return [...current];
    throw new CliError("Give the coding agent with --agent claude or --agent codex (both: --agent claude --agent codex).");
  }
  ctx.out(AGENT_QUESTION);
  const keep = current.length ? `; Enter keeps ${agentList(current)}` : "";
  const joined = await ask(ctx, `Pick 1 or 2 (1,2 for both${keep}): `, (answer) => {
    if (!answer && current.length) return current.join(",");
    return pickAgents(answer)?.join(",") ?? null;
  });
  return parseAgents([joined]);
}

async function ask(ctx: Ctx, question: string, accept: (answer: string) => string | null): Promise<string> {
  for (let tries = 0; tries < 3; tries++) {
    const answer = (await ctx.prompter.ask(question)).trim();
    try {
      const value = accept(answer);
      if (value !== null) return value;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      ctx.err(error.message);
    }
  }
  throw new CliError("No answer given.");
}

// ----------------------------------------------------------------------------- commands

async function init(args: string[], ctx: Ctx): Promise<void> {
  const { values } = parse(args, {
    server: { type: "string" },
    tags: { type: "string" },
    agent: { type: "string", multiple: true },
    "no-skills": { type: "boolean" },
  });
  const root = ctx.cwd;
  const existing = readFolderFile(root) ?? { version: 2 as const, tags: [], werke: { synced_at: null, items: [] } };
  const given = values.tags !== undefined ? validateTags(splitTags([String(values.tags)])) : null;
  const previous = existing.agents ?? detectAgents(root, ctx.env);
  const givenAgents = values.agent as string[] | undefined;
  if (!ctx.prompter.interactive) {
    if (!values.server) throw new CliError("Give the server with --server <address>: setup asks for it every time, and there is no default.");
    if (!given?.length && !existing.tags.length) throw new CliError("Give the folder's tags with --tags a,b.");
    if (!givenAgents?.length && !existing.agents?.length) {
      throw new CliError("Give the coding agent with --agent claude or --agent codex (both: --agent claude --agent codex).");
    }
  }
  // The server is asked every time, with no default.
  const server = values.server
    ? normaliseServer(String(values.server))
    : await ask(ctx, "Werke server address (the console's Coding agents card shows it): ", (a) => (a ? normaliseServer(a) : null));
  const agents = await chooseAgents(ctx, givenAgents, existing.agents ?? []);
  const skills = !values["no-skills"];
  await keepOutOfGit(ctx, root, excludePaths(agents, skills));

  const file = { ...existing, id: existing.id ?? newFolderId(), server };
  let cred = getCredential(ctx.env, file.id);
  if (cred && cred.server === server) {
    try {
      await client(ctx, server).listTools(cred.token);
      ctx.out(`This folder's token ${cred.name} still works: keeping it.`);
    } catch (error) {
      if (!(error instanceof TokenRejected)) throw error;
      cred = null;
    }
  } else {
    cred = null;
  }
  cred ??= await signIn(ctx, root, file);

  const answer = await listWerke(client(ctx, server), cred.token);
  let tags = validateTags([...existing.tags, ...(given ?? [])]);
  if (!given) {
    const inUse = tagsInUse(answer);
    ctx.out(inUse.length ? `Tags your werke carry: ${inUse.join(", ")}` : "Your werke carry no tags yet.");
    const question = existing.tags.length
      ? `Tags for this folder, comma-separated (it has ${existing.tags.join(", ")}; Enter keeps them, new ones are added): `
      : "Tags for this folder, comma-separated: ";
    tags = await ask(ctx, question, (a) => {
      const added = validateTags([...existing.tags, ...splitTags([a])]);
      return added.length ? added.join(",") : null;
    }).then((joined) => joined.split(","));
  }
  file.tags = tags;
  file.agents = agents;
  writeFolderFile(root, file);

  await setUpAgents(ctx, root, server, agents, previous, { skills, cred });
  try {
    const count = await syncList(ctx, root, file, cred, answer);
    ctx.out(`Done: ${root} is set up for the werke tagged ${tags.join(", ")} (${count} now).`);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    ctx.err(error.message);
    ctx.out(`Done: ${root} is set up for the werke tagged ${tags.join(", ")}.`);
  }
}

async function login(args: string[], ctx: Ctx): Promise<void> {
  const { values } = parse(args, { new: { type: "boolean" } });
  const { root, file } = requireFolder(ctx);
  const server = requireServer(file);
  const id = values.new || !file.id ? newFolderId() : file.id;
  const changed = id !== file.id;
  const next = { ...file, id, server };
  await signIn(ctx, root, next);
  if (changed) writeFolderFile(root, next);
  if (values.new) ctx.out("This folder now has its own id and token; the folder it was copied from keeps its own.");
}

async function logout(args: string[], ctx: Ctx): Promise<void> {
  parse(args, {});
  const { root, file } = requireFolder(ctx);
  const cred = file.id ? getCredential(ctx.env, file.id) : null;
  if (cred) {
    await client(ctx, cred.server).revoke(cred.token);
    removeCredential(ctx.env, file.id!);
  }
  const claude = await disconnectClaude(root, ctx.run);
  const codex = removeCodex(root);
  ctx.out(cred ? `Signed out: the token ${cred.name} was revoked and forgotten.` : "This folder was not signed in.");
  if (claude === "removed") ctx.out("Claude Code's werke server for this folder was removed.");
  if (codex) ctx.out(`The werke server was removed from ${CODEX_FILE}.`);
  ctx.out("The folder file and its tags stay; `zettic login` signs the folder in again.");
}

async function status(args: string[], ctx: Ctx): Promise<void> {
  parse(args, {});
  const { root, file } = requireFolder(ctx);
  const line = (label: string, value: string) => ctx.out(`${label.padEnd(8)}${value}`);
  line("Folder", `${root}${file.id ? ` (${file.id})` : ""}`);
  line("Server", file.server ?? "none: run `zettic init`");
  const cred = file.id ? getCredential(ctx.env, file.id) : null;
  if (!cred) {
    line("Token", "not signed in: run `zettic login`");
  } else {
    try {
      await client(ctx, cred.server).listTools(cred.token);
      line("Token", `${cred.name} (${cred.scopes.join(", ")}): works`);
    } catch (error) {
      if (error instanceof TokenRejected) line("Token", `${cred.name}: no longer works: run \`zettic login\``);
      else if (error instanceof CliError) line("Token", `${cred.name}: could not check (${error.message})`);
      else throw error;
    }
  }
  line("Tags", file.tags.join(", ") || "none: run `zettic tags add <tag>`");
  const count = file.werke.items.length;
  line("Werke", file.werke.synced_at ? `${count}, synced ${file.werke.synced_at}` : "not synced yet: run `zettic sync`");
  const agents = file.agents ?? detectAgents(root, ctx.env);
  line("Agents", agents.length ? agentList(agents) : "none: run `zettic connect --agent claude` (or codex)");
  if (agents.includes("claude")) {
    const claude = claudeState(root, ctx.env);
    line(
      "Claude",
      !claude
        ? "unknown (Claude Code's settings were not found)"
        : !claude.entry
          ? "not connected here: run `zettic connect`"
          : claude.trusted
            ? "connected"
            : "connected; open Claude Code here once and accept the trust dialog",
    );
  }
  if (agents.includes("codex")) {
    const codexText = existsSync(codexPath(root)) ? readFileSync(codexPath(root), "utf8") : "";
    if (!hasWerke(codexText)) line("Codex", "not configured: run `zettic connect`");
    else line("Codex", codexTrusted(root, ctx.env) === false ? "configured; trust this project in Codex so it reads .codex/config.toml" : "configured");
  }
  for (const agent of agents) {
    const present = SKILLS.filter((s) => existsSync(join(root, skillPath(agent, s))));
    const label = agents.length > 1 ? `Skills (${AGENT_NAMES[agent]})` : "Skills";
    ctx.out(`${label}  ${present.length === SKILLS.length ? `all written in ${SKILLS_DIR[agent]}/` : `${present.length} of ${SKILLS.length} written: run \`zettic sync\``}`);
  }
}

async function tags(args: string[], ctx: Ctx): Promise<void> {
  const { values, positionals } = parse(args, { first: { type: "boolean" } });
  const { root, file } = requireFolder(ctx);
  const [action, ...rest] = positionals;
  if (!action) {
    for (const tag of file.tags) ctx.out(tag);
    return;
  }
  const given = validateTags(splitTags(rest));
  if (!given.length) throw new CliError(`Give the tags to ${action}.`);
  if (action === "add") {
    file.tags = values.first ? validateTags([...given, ...file.tags]) : validateTags([...file.tags, ...given]);
  } else if (action === "remove") {
    const unknown = given.filter((t) => !file.tags.includes(t));
    if (unknown.length) throw new CliError(`This folder has no tag ${unknown.join(", ")}.`);
    const left = file.tags.filter((t) => !given.includes(t));
    if (!left.length) throw new CliError("A folder needs at least one tag: add another before removing this one.");
    file.tags = left;
  } else {
    throw new CliError(`Unknown tags action '${action}': use add or remove.`);
  }
  ctx.out(`The folder's tags: ${file.tags.join(", ")}.`);
  await syncAfterChange(ctx, root, file);
}

async function adopt(args: string[], ctx: Ctx): Promise<void> {
  const { values, positionals } = parse(args, { tag: { type: "string" } });
  const werkId = positionals[0];
  if (!werkId || positionals.length > 1) throw new CliError("Give one werk id: zettic adopt <werk id> [--tag TAG].");
  const { root, file } = requireFolder(ctx);
  const cred = requireCredential(ctx, root, file);
  let tag: string;
  if (values.tag !== undefined) {
    tag = validateTag(values.tag);
    if (!file.tags.includes(tag)) throw new CliError(`'${tag}' is not one of this folder's tags (${file.tags.join(", ")}).`);
  } else if (file.tags.length === 1) {
    tag = file.tags[0];
  } else if (ctx.prompter.interactive) {
    file.tags.forEach((t, i) => ctx.out(`  ${i + 1}. ${t}`));
    tag = await ask(ctx, `Which of the folder's tags should ${werkId} get? `, (a) => {
      const picked = /^\d+$/.test(a) ? file.tags[Number(a) - 1] : a ? validateTag(a) : undefined;
      return picked && file.tags.includes(picked) ? picked : null;
    });
  } else {
    throw new CliError(`This folder has several tags: say which with --tag (${file.tags.join(", ")}).`);
  }
  const done = await adoptWerk(client(ctx, cred.server), cred.token, werkId, tag);
  ctx.out(done === "added" ? `The werk ${werkId} now carries ${tag}.` : `The werk ${werkId} already carries ${tag}.`);
  await syncAfterChange(ctx, root, file);
}

async function sync(args: string[], ctx: Ctx): Promise<void> {
  parse(args, {});
  const { root, file } = requireFolder(ctx);
  const cred = requireCredential(ctx, root, file);
  if (!file.agents) {
    const found = detectAgents(root, ctx.env); // a CLI 0.1.0 folder: the agents it has
    if (found.length) file.agents = found;
  }
  const count = await syncList(ctx, root, file, cred);
  ctx.out(`Synced: ${count} werk${count === 1 ? "" : "e"} carry ${file.tags.join(", ")}.`);
  const agents = file.agents ?? [];
  if (agents.length) {
    const done = await writeSkills(client(ctx, cred.server), cred.token, root, ctx.run, agents, { only: "present" });
    // A renamed skill (CLI 0.1.0's) needs its new exclude line; the others are there already.
    if (done.written.length) await keepOutOfGit(ctx, root, excludePaths(agents, true));
    tellSkills(ctx, done);
  }
}

async function connect(args: string[], ctx: Ctx): Promise<void> {
  const { values } = parse(args, { agent: { type: "string", multiple: true }, "no-skills": { type: "boolean" } });
  const { root, file } = requireFolder(ctx);
  const server = requireServer(file);
  const previous = file.agents ?? detectAgents(root, ctx.env);
  const agents = await chooseAgents(ctx, values.agent as string[] | undefined, previous);
  file.agents = agents;
  writeFolderFile(root, file);
  const cred = file.id ? getCredential(ctx.env, file.id) : null;
  // An agent the folder had keeps its skills as they are (refreshed); a new one gets them.
  await setUpAgents(ctx, root, server, agents, previous, { skills: !values["no-skills"], cred, refreshOnly: previous });
}

async function headers(args: string[], ctx: Ctx): Promise<void> {
  parse(args, {});
  const { root, file } = requireFolder(ctx);
  const cred = requireCredential(ctx, root, file);
  ctx.out(JSON.stringify({ Authorization: `Bearer ${cred.token}` }));
}

async function mcp(args: string[], ctx: Ctx): Promise<void> {
  parse(args, {});
  const { root, file } = requireFolder(ctx);
  const cred = requireCredential(ctx, root, file);
  await runBridge({
    input: ctx.stdin,
    output: ctx.stdout,
    log: ctx.err,
    server: cred.server,
    token: cred.token,
    folder: root,
    fetch: ctx.fetch,
    version: ctx.version,
  });
}

const COMMANDS: Record<string, (args: string[], ctx: Ctx) => Promise<void>> = {
  init, login, logout, status, tags, adopt, sync, connect, headers, mcp,
};
const QUIET = new Set(["headers", "mcp"]); // what the agents run prints nothing else

export async function run(argv: string[], ctx: Ctx): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "--help" || name === "-h" || name === "help") {
    ctx.out(HELP);
    return 0;
  }
  if (name === "--version" || name === "-v" || name === "version") {
    ctx.out(ctx.version);
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) {
    ctx.err(`zettic: unknown command '${name}'. Run \`zettic --help\`.`);
    return 1;
  }
  const check = QUIET.has(name) ? null : startUpdateCheck({ env: ctx.env, version: ctx.version, fetch: ctx.fetch });
  try {
    await command(rest, ctx);
    return 0;
  } catch (error) {
    ctx.err(`zettic: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    if (check) {
      const notice = await check.settled();
      check.stop();
      if (notice) ctx.err(notice);
    }
  }
}
