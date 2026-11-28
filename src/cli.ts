#!/usr/bin/env node
/** `zettic`: set a project folder up for your werke. */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { run } from "./commands.js";
import { realCtx } from "./context.js";

const script = realpathSync(fileURLToPath(import.meta.url));
process.exitCode = await run(process.argv.slice(2), realCtx(script));
