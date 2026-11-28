/** The folder's token name (the server's rule: up to 40 letters, digits, spaces, '.', '-', '_',
 * starting with a letter or digit): the folder, the machine and the folder id's first four
 * characters, so two folders with the same name on one machine never replace each other's token
 * (approving a sign-in replaces a token of the same name). */
const NAME_MAX = 40;

function clean(part: string): string {
  return part
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[-._]+$/, "");
}

export function machineName(hostname: string): string {
  return clean(hostname.split(".")[0] ?? "") || "machine";
}

export function tokenName(folder: string, machine: string, folderId: string): string {
  const suffix = clean(folderId.replace(/^f_/, "").slice(0, 4)) || "0000";
  const host = (clean(machine) || "machine").slice(0, 15).replace(/[-._]+$/, "");
  const room = NAME_MAX - host.length - suffix.length - 2;
  const dir = (clean(folder) || "folder").slice(0, Math.max(room, 1)).replace(/[-._]+$/, "") || "folder";
  return `${dir}-${host}-${suffix}`.slice(0, NAME_MAX);
}
