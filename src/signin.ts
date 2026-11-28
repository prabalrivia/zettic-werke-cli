/** Sign-in by code: show the code and the address, open the browser when there is
 * one, and poll until the user approves or denies in the console, or the code expires. */
import { CliError } from "./errors.js";
import type { IssuedToken, ServerClient, SignInRequest } from "./server.js";

export interface SignInDeps {
  out(line: string): void;
  openUrl(url: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

const SLOW_DOWN_MS = 5_000; // RFC 8628: each slow_down adds five seconds

export async function signInByCode(client: ServerClient, req: SignInRequest, deps: SignInDeps): Promise<IssuedToken> {
  const started = await client.startSignIn(req);
  const deadline = deps.now() + started.expires_in * 1000;
  deps.out(`Your one-time code: ${started.user_code}`);
  deps.out(`Approve it in the console: ${started.verification_uri_complete}`);
  deps.out("(Open the address on any device and check the code matches before approving.)");
  if (await deps.openUrl(started.verification_uri_complete).catch(() => false)) {
    deps.out("The address is open in your browser. Waiting for your approval…");
  } else {
    deps.out("Waiting for your approval…");
  }
  let interval = Math.max(started.interval, 0) * 1000;
  for (;;) {
    if (deps.now() + interval > deadline) break;
    await deps.sleep(interval);
    const answer = await client.pollSignIn(started.device_code);
    if (answer.status === "issued") return answer.token;
    if (answer.status === "access_denied") throw new CliError("The sign-in was denied in the console. No token was issued.");
    if (answer.status === "expired_token") break;
    if (answer.status === "slow_down") interval += SLOW_DOWN_MS;
  }
  throw new CliError("The code expired before it was approved. Run the command again for a new one.");
}
