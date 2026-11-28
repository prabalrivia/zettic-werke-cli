/** Questions in the terminal; a run without one has no prompter answers and must use flags. */
import { createInterface } from "node:readline/promises";

export interface Prompter {
  interactive: boolean;
  ask(question: string): Promise<string>;
}

export function terminalPrompter(): Prompter {
  return {
    interactive: !!(process.stdin.isTTY && process.stdout.isTTY),
    async ask(question: string) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return (await rl.question(question)).trim();
      } finally {
        rl.close();
      }
    },
  };
}
