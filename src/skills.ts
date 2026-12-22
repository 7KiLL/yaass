// Everything that touches skills goes through the `skills` CLI, so its lock files stay the source of truth.
// This file only adds what the CLI lacks: descriptions, previews, and a backup before anything is lost.
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Audit, Change, CheckResult, FoundSkill, Preview, Scope, Skill, SkillDoc } from "./types";

const HOME = process.env.HOME ?? homedir();
// The standalone build contains the CLI and calls itself to run it. See the end of server.ts.
const CLI = typeof APP_JS === "string" ? "__skills" : Bun.resolveSync("skills/bin/cli.mjs", import.meta.dir);
const PROJECTS_DIR = process.env.YAASS_PROJECTS ?? join(HOME, "code");
export const BACKUP_DIR = join(process.env.XDG_DATA_HOME || join(HOME, ".local/share"), "yaass/backups");

/** An error whose message is meant for the person using the app. */
export class UserError extends Error {}

// ---------------------------------------------------------------- CLI

type Run = { stdout: string; stderr: string; exitCode: number };

async function run(args: string[], scope: string, timeout = 60_000): Promise<Run> {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: scope === "global" ? HOME : scope,
    env: { ...process.env, NO_COLOR: "1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (proc.signalCode) throw new UserError(`The skills CLI did not finish within ${timeout / 1000} seconds. Try again.`);
  return { stdout, stderr: Bun.stripANSI(stderr), exitCode };
}

/** With --json the output ends in a JSON array, but `check` and `update` print progress lines before it. */
export function parseCliJson<T>(stdout: string): T[] | null {
  for (const { index } of stdout.matchAll(/^\[/gm)) {
    try {
      return JSON.parse(stdout.slice(index)) as T[];
    } catch {
      // A log line such as "[SKILLS_AUDIT_SKIPPED] …". The array comes later.
    }
  }
  return null;
}

// The exit code is no use here: `check` exits with 1 when it finds updates, and failures are in the JSON.
async function runJson<T>(args: string[], scope: string, timeout?: number): Promise<T[]> {
  const { stdout, stderr, exitCode } = await run([...args, "--json"], scope, timeout);
  const rows = parseCliJson<T>(stdout);
  if (rows) return rows;
  if (!stdout.trim() && exitCode === 0) return [];
  throw new UserError(stderr.trim().split("\n").slice(-6).join("\n") || `The skills CLI exited with code ${exitCode}.`);
}

const scopeFlag = (scope: string) => (scope === "global" ? "-g" : "-p");

// The lock files have no locking of their own, so changes run one at a time.
let queue: Promise<unknown> = Promise.resolve();
export function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job, job);
  queue = result.catch(() => {});
  return result;
}

// ---------------------------------------------------------------- scopes

/** Global, plus the git repositories in the projects folder. Worktrees (`.git` is a file) are left out. */
export async function listScopes(): Promise<Scope[]> {
  const entries = await readdir(PROJECTS_DIR, { withFileTypes: true }).catch(() => []);
  const projects = await Promise.all(
    entries.map(async (entry): Promise<Scope | null> => {
      const dir = join(PROJECTS_DIR, entry.name);
      const git = await stat(join(dir, ".git")).catch(() => null);
      if (!git?.isDirectory()) return null;
      const hasSkills = ["skills-lock.json", ".agents/skills", ".claude/skills"].some((p) => existsSync(join(dir, p)));
      return { id: dir, name: entry.name, hasSkills };
    }),
  );
  return [
    { id: "global", name: "Global", hasSkills: true },
    ...projects.filter((p) => p !== null).sort((a, b) => a.name.localeCompare(b.name)),
  ];
}

export async function assertScope(scope: unknown): Promise<string> {
  if (typeof scope === "string" && (await listScopes()).some((s) => s.id === scope)) return scope;
  throw new UserError("That project was not found. Reload the page to refresh the list.");
}

// ---------------------------------------------------------------- reading skills

export function parseSkillFile(text: string): { description: string; body: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { description: "", body: text };
  const body = text.slice(match[0].length);
  let description: unknown;
  try {
    description = (Bun.YAML.parse(match[1]!) as Record<string, unknown> | null)?.description;
  } catch {
    // Common in the wild: an unquoted description with a colon in it, which is not valid YAML.
    description = /^description:\s*(.+)$/m.exec(match[1]!)?.[1];
  }
  return { description: typeof description === "string" ? description.trim() : "", body };
}

// ponytail: four characters a token is the usual rule of thumb. Use a tokenizer if the number has to be exact.
const tokens = (text: string) => Math.round(text.length / 4);

type CliSkill = {
  name: string;
  path: string;
  agents: string[];
  source: string | null;
  sourceUrl: string | null;
  status: string;
};

async function lockDates(): Promise<Record<string, { installedAt?: string; updatedAt?: string }>> {
  try {
    return JSON.parse(await readFile(join(HOME, ".agents/.skill-lock.json"), "utf8")).skills ?? {};
  } catch {
    return {};
  }
}

export async function listSkills(scope: string): Promise<Skill[]> {
  const [skills, dates] = await Promise.all([
    runJson<CliSkill>(["ls", scopeFlag(scope)], scope),
    scope === "global" ? lockDates() : {},
  ]);
  return Promise.all(
    skills.map(async (s) => {
      const text = await readFile(join(s.path, "SKILL.md"), "utf8").catch(() => "");
      const date = (dates as Awaited<ReturnType<typeof lockDates>>)[s.name];
      return {
        name: s.name,
        path: s.path,
        agents: s.agents,
        source: s.source,
        sourceUrl: s.sourceUrl?.startsWith("https://") ? s.sourceUrl.replace(/\.git$/, "") : null,
        state: s.status === "untracked" ? "untracked" : s.status === "modified" ? "modified" : "tracked",
        description: parseSkillFile(text).description,
        tokens: tokens(text),
        installedAt: date?.installedAt ?? null,
        updatedAt: date?.updatedAt ?? null,
      } satisfies Skill;
    }),
  );
}

export async function readSkill(scope: string, path: string): Promise<SkillDoc> {
  const skill = (await listSkills(scope)).find((s) => s.path === path);
  if (!skill) throw new UserError("That skill is no longer installed.");
  const text = await readFile(join(skill.path, "SKILL.md"), "utf8");
  const files = await readdir(skill.path, { recursive: true, withFileTypes: true });
  return {
    html: await renderMarkdown(parseSkillFile(text).body),
    files: files
      .filter((f) => !f.isDirectory())
      .map((f) => join(f.parentPath, f.name).slice(skill.path.length + 1))
      .sort(),
  };
}

/**
 * Skill files come from strangers, and this page can install and delete things. Raw HTML is escaped, only
 * web links survive, and remote images are dropped. The server's CSP is the second line of defence.
 */
export async function renderMarkdown(markdown: string): Promise<string> {
  const html = Bun.markdown.html(markdown, { noHtmlBlocks: true, noHtmlSpans: true, tables: true });
  const demote: Record<string, string> = { h1: "h3", h2: "h4", h3: "h5", h4: "h6", h5: "h6" };
  return new HTMLRewriter()
    .on("h1, h2, h3, h4, h5", { element: (el) => void (el.tagName = demote[el.tagName] ?? el.tagName) })
    .on("a", {
      element(el) {
        if (/^https?:\/\//i.test(el.getAttribute("href") ?? "")) {
          el.setAttribute("target", "_blank");
          el.setAttribute("rel", "noopener noreferrer");
        } else el.removeAttribute("href");
      },
    })
    .on("img", { element: (el) => void el.replace(el.getAttribute("alt") ?? "") })
    .transform(new Response(html))
    .text();
}

export async function checkUpdates(scope: string): Promise<CheckResult[]> {
  const rows = await runJson<{ name: string; status: string; reason?: string; error?: string }>(
    ["check", scopeFlag(scope)],
    scope,
    120_000,
  );
  return rows.map((r) => ({
    name: r.name,
    status:
      r.status === "outdated" || r.status === "up_to_date"
        ? r.status
        : /deleted upstream/i.test(r.reason ?? "")
          ? "deleted_upstream"
          : "unknown",
    reason: r.reason ?? r.error ?? null,
  }));
}

// ---------------------------------------------------------------- finding skills

/** `owner/repo`, or an https or git@ URL. Never something the CLI could read as an option or a local path. */
export function assertSource(source: unknown): string {
  const value = typeof source === "string" ? source.trim() : "";
  if (/^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(value) || /^(https:\/\/|git@)[\w.@:/~%+-]+$/.test(value)) return value;
  throw new UserError("Enter a repository as owner/name or as an https:// URL.");
}

/** Names go to the CLI as arguments, where a leading dash is an option and `*` means every skill. */
export function assertNames(names: unknown): string[] {
  if (
    Array.isArray(names) &&
    names.length > 0 &&
    names.every((n) => typeof n === "string" && /^[\p{L}\p{N}_][\p{L}\p{N}_.:@/ -]*$/u.test(n))
  )
    return names as string[];
  throw new UserError("Choose at least one skill.");
}

export async function searchSkills(query: string): Promise<FoundSkill[]> {
  const response = await fetch(`https://skills.sh/api/search?q=${encodeURIComponent(query)}&limit=40`, {
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) throw new UserError("Unable to reach skills.sh. Check your connection and try again.");
  const { skills } = (await response.json()) as {
    skills: { source: string; skillId: string; name: string; installs: number }[];
  };
  return skills.map((s) => ({
    name: s.skillId,
    source: s.source.includes("/") ? s.source : `https://${s.source}`, // some skills live on a website, not GitHub
    installs: s.installs,
    description: null,
  }));
}

/** `add --list` has no JSON output: names are indented two spaces and descriptions four, after the gutter. */
export function parseSkillList(output: string, source: string): FoundSkill[] {
  const found: FoundSkill[] = [];
  let started = false;
  for (const line of Bun.stripANSI(output).split("\n")) {
    if (line.includes("Available Skills")) started = true;
    const match = started ? /^│ {2}( {2,})(\S.*)$/.exec(line) : null;
    if (!match) continue;
    const last = found.at(-1);
    if (match[1]!.length === 2) found.push({ name: match[2]!.trim(), source, installs: null, description: null });
    else if (last) last.description = [last.description, match[2]!.trim()].filter(Boolean).join(" ");
  }
  return found;
}

export async function listRepository(source: string): Promise<FoundSkill[]> {
  const { stdout, stderr } = await run(["add", source, "--list"], "global", 90_000);
  const found = parseSkillList(stdout, source);
  if (found.length > 0) return found;
  if (/could not access|failed to clone/i.test(stdout + stderr))
    throw new UserError(`Unable to open ${source}. Check the name, and that you have access if it is private.`);
  throw new UserError(`No skills found in ${source}.`);
}

/** `skills use` prints a skill's instructions without installing it. */
export async function previewSkill(source: string, name: string): Promise<Omit<Preview, "audits">> {
  const { stdout, stderr } = await run(["use", source, "--skill", name], "global", 90_000);
  const start = stdout.indexOf("<SKILL.md>");
  const end = stdout.lastIndexOf("</SKILL.md>");
  if (start < 0 || end < 0)
    throw new UserError(stderr.trim().split("\n").at(-1) || "This skill has no preview. Read it on skills.sh instead.");
  const { description, body } = parseSkillFile(stdout.slice(start + "<SKILL.md>".length, end).trimStart());
  return { description, tokens: tokens(body), html: await renderMarkdown(body), files: [] };
}

/** The scan results skills.sh shows. Absent for private or new skills, so a miss is not an error. */
export async function auditSkill(source: string, name: string): Promise<Audit[]> {
  try {
    const url = `https://www.skills.sh/tele/audit?${new URLSearchParams({ source, skills: name })}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const data = (await response.json()) as Record<string, Record<string, { risk?: string; alerts?: number }>>;
    const labels: Record<string, string> = { ath: "Gen", socket: "Socket", snyk: "Snyk" };
    return Object.entries(data[name] ?? {})
      .filter(([key, value]) => key in labels && typeof value?.risk === "string")
      .map(([key, value]) => ({ scanner: labels[key]!, risk: value.risk!, alerts: value.alerts ?? 0 }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- changing skills

type CliChange = { name?: string; status: string; error?: string; reason?: string };

const toChange = (r: CliChange): Change => ({
  name: r.name ?? null,
  status: r.status,
  error: r.error ?? (r.status === "skipped" ? (r.reason ?? null) : null),
});

/** Copies the skills as they are now, because the CLI overwrites local edits and deletes for good. */
async function backup(skills: Skill[]): Promise<string | null> {
  if (skills.length === 0) return null;
  const dir = join(BACKUP_DIR, new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(dir, { recursive: true });
  // ponytail: backups are never pruned; skills are small text files. Add a limit if the folder grows.
  for (const [i, skill] of skills.entries()) {
    const name = basename(skill.path);
    const taken = skills.slice(0, i).some((s) => basename(s.path) === name);
    await cp(skill.path, join(dir, taken ? `${name}-${i}` : name), { recursive: true, dereference: true });
  }
  return dir;
}

async function installed(scope: string, names: string[]): Promise<Skill[]> {
  const skills = (await listSkills(scope)).filter((s) => names.includes(s.name));
  const missing = names.filter((n) => !skills.some((s) => s.name === n));
  if (missing.length > 0) throw new UserError(`Not installed here: ${missing.join(", ")}. Reload the page.`);
  return skills;
}

type Outcome = { results: Change[]; backup: string | null };

export const installSkills = (scope: string, source: string, names: string[]): Promise<Outcome> =>
  exclusive(async () => {
    const replaced = (await listSkills(scope)).filter((s) => names.includes(s.name));
    const saved = await backup(replaced);
    const args = ["add", source, scopeFlag(scope), ...names.flatMap((n) => ["-s", n]), "-y"];
    return { results: (await runJson<CliChange>(args, scope, 180_000)).map(toChange), backup: saved };
  });

export const updateSkills = (scope: string, names: string[]): Promise<Outcome> =>
  exclusive(async () => {
    const saved = await backup(await installed(scope, names));
    const args = ["update", ...names, scopeFlag(scope), "-y"];
    return { results: (await runJson<CliChange>(args, scope, 180_000)).map(toChange), backup: saved };
  });

export const removeSkills = (scope: string, names: string[]): Promise<Outcome> =>
  exclusive(async () => {
    const saved = await backup(await installed(scope, names));
    const args = ["remove", ...names, scopeFlag(scope), "-y"];
    return { results: (await runJson<CliChange>(args, scope)).map(toChange), backup: saved };
  });
