import { version } from "../package.json";
import { exclusive } from "./skills";
import type { AppVersion } from "./types";

const REPO = "7KiLL/yaass";
// Only a copy that Bun installed can be replaced. A git checkout and the standalone file are left alone.
const REPLACEABLE = import.meta.dir.includes("/node_modules/");

let next: AppVersion["next"] = null;
export const appVersion = (): AppVersion => ({ version, next });

/** The version of a newer release, or null when there is none or the tag isn't a plain version. */
export function newer(tag: unknown, current = version): string | null {
  const found = typeof tag === "string" ? /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1] : undefined;
  return found && Bun.semver.order(found, current) > 0 ? found : null;
}

async function latestTag(): Promise<unknown> {
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { signal: AbortSignal.timeout(8_000) });
  if (response.status === 404) throw new Error("There is no release yet.");
  if (!response.ok) throw new Error(`Unable to look for a new version. GitHub answered with ${response.status}.`);
  return ((await response.json()) as { tag_name?: unknown }).tag_name;
}

// Waits for its turn, so that the skills CLI is never replaced while it runs.
const install = (wanted: string): Promise<boolean> =>
  exclusive(async () => {
    const command = [process.execPath, "install", "--global", `github:${REPO}#v${wanted}`];
    const bun = Bun.spawn(command, { stdio: ["ignore", "ignore", "pipe"] });
    const output = await new Response(bun.stderr).text();
    if ((await bun.exited) === 0) return true;
    console.error(output.trim());
    return false;
  });

/** Installs a newer version in the background. It is used from the next start. Silent when offline. */
export async function autoUpdate(): Promise<void> {
  const wanted = newer(await latestTag().catch(() => null), next?.ready ? next.version : version);
  if (!wanted) return;
  const ready = REPLACEABLE && !process.env.YAASS_NO_UPDATE && (await install(wanted));
  next = { version: wanted, ready };
  console.log(ready ? `Version ${wanted} is installed. Restart to use it.` : `Version ${wanted} is out, this is ${version}.`);
}

/** The `yaass upgrade` command. */
export async function upgrade(): Promise<void> {
  const wanted = newer(await latestTag());
  if (!wanted) return console.log(`You have the latest version, ${version}.`);
  if (!REPLACEABLE) return console.log(`Version ${wanted} is out. Get it from https://github.com/${REPO}`);
  if (!(await install(wanted))) throw new Error(`Unable to install version ${wanted}. You still have ${version}.`);
  console.log(`Upgraded from ${version} to ${wanted}.`);
}

/** Becomes the version that is on disk now, in the same process, so the terminal and Ctrl+C keep working. */
export const restart = () =>
  exclusive(async () => {
    const args = process.argv.slice(2).filter((arg) => arg !== "--no-open");
    setTimeout(() => process.execve!(process.execPath, [process.execPath, process.argv[1]!, ...args, "--no-open"]), 200); // after the answer is sent
    return {};
  });
