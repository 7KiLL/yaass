// Everything that touches skills goes through the `skills` CLI, so its lock files stay the source of truth.
// This file only adds what the CLI lacks: descriptions, previews, and a backup before anything is lost.
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import hljs from "highlight.js/lib/common";
import { getSupportedAgents } from "skills";
import type { Audit, Change, CheckResult, DiffLine, FileChange, FileDoc, FoundSkill, Preview, Scope, Skill, SkillDoc, SkillFile } from "./types";

const HOME = process.env.HOME ?? homedir();
// The standalone build contains the CLI and calls itself to run it. See the end of server.ts.
const CLI = typeof APP_JS === "string" ? "__skills" : Bun.resolveSync("skills/bin/cli.mjs", import.meta.dir);
const PROJECTS_DIR = process.env.YAASS_PROJECTS ?? join(HOME, "code");
export const BACKUP_DIR = join(process.env.XDG_DATA_HOME || join(HOME, ".local/share"), "yaass/backups");
const UNDO_FILE = ".undo.json";

/** An error whose message is meant for the person using the app. */
export class UserError extends Error {}

// ---------------------------------------------------------------- CLI

type Run = { stdout: string; stderr: string; exitCode: number };

async function run(args: string[], scope: string, timeout = 60_000, env: Record<string, string | undefined> = {}): Promise<Run> {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: scope === "global" ? HOME : scope,
    env: { ...process.env, NO_COLOR: "1", ...env },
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
async function runJson<T>(args: string[], scope: string, timeout?: number, env?: Record<string, string | undefined>): Promise<T[]> {
  const { stdout, stderr, exitCode } = await run([...args, "--json"], scope, timeout, env);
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

const matchFrontmatter = (text: string) =>
  /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);

export function parseSkillFile(text: string): { description: string; body: string } {
  const match = matchFrontmatter(text);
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
  /** null: in the lock file, but its folder is gone. */
  path: string | null;
  agents: string[];
  source: string | null;
  sourceUrl: string | null;
  status: string;
};

type LockEntry = { installedAt?: string; updatedAt?: string };
type Lock = { version: number; skills: Record<string, LockEntry> };

const lockPath = (scope: string) =>
  scope !== "global"
    ? join(scope, "skills-lock.json")
    : process.env.XDG_STATE_HOME
      ? join(process.env.XDG_STATE_HOME, "skills/.skill-lock.json")
      : join(HOME, ".agents/.skill-lock.json");

async function readLock(scope: string): Promise<Lock | null> {
  try {
    const lock = JSON.parse(await readFile(lockPath(scope), "utf8")) as Lock;
    return lock.skills ? lock : null;
  } catch {
    return null;
  }
}

/** What Claude Code lists to the model. It cuts the text at this length. */
const LONGEST_LISTING = 1536;

export function listing(name: string, text: string, override?: unknown): Pick<Skill, "always" | "claude"> {
  if (override === "off") return { always: 0, claude: "off" };
  const manual = /^disable-model-invocation:\s*["']?true\b/m.test(matchFrontmatter(text)?.[1] ?? "");
  if (manual || override === "user-invocable-only") return { always: 0, claude: "manual" };
  const about = override === "name-only" ? "" : parseSkillFile(text).description.slice(0, LONGEST_LISTING);
  return { always: tokens(name + about), claude: "on" };
}

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");

const readJson = (file: string): Promise<Record<string, any>> =>
  readFile(file, "utf8")
    .then((text) => JSON.parse(text) ?? {})
    .catch(() => ({}));

/** Skills switched off in Claude Code, with /skills. The more specific file wins. */
async function skillOverrides(scope: string): Promise<Record<string, unknown>> {
  const files = [join(CLAUDE_DIR, "settings.json")];
  if (scope !== "global") files.push(join(scope, ".claude/settings.json"), join(scope, ".claude/settings.local.json"));
  return Object.assign({}, ...(await Promise.all(files.map(readJson))).map((settings) => settings.skillOverrides));
}

/** `dir` itself if it is a skill, or the skills right inside it. */
async function skillFolders(dir: string): Promise<string[]> {
  if (existsSync(join(dir, "SKILL.md"))) return [dir];
  const names = await readdir(dir).catch(() => []);
  return names.filter((n) => !n.startsWith(".") && existsSync(join(dir, n, "SKILL.md"))).map((n) => join(dir, n));
}

/** A plugin's skills are in `skills` and the folders its manifest adds, or the plugin is itself one skill. */
async function pluginSkills(root: string): Promise<string[]> {
  const manifest = await readJson(join(root, ".claude-plugin/plugin.json"));
  const extra = [manifest.skills ?? []].flat().filter((d) => typeof d === "string" && !d.split("/").includes(".."));
  const dirs = extra.length === 0 && !existsSync(join(root, "skills")) ? [root] : ["skills", ...extra].map((d) => join(root, d));
  return [...new Set((await Promise.all(dirs.map(skillFolders))).flat())];
}

type Plugin = { id: string; enabled: boolean; installPath?: string; projectPath?: string };

/** The plugins that are switched on, by id. A project can switch on others, so Claude Code is asked from inside it. */
async function claudePlugins(cwd: string): Promise<Map<string, string>> {
  const roots = new Map<string, string>();
  const claude = Bun.which("claude", { PATH: process.env.PATH ?? "" });
  if (!claude) return roots;
  const proc = Bun.spawn([claude, "plugin", "list", "--json"], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 20_000,
  });
  const output = await new Response(proc.stdout).text();
  let plugins: Plugin[];
  try {
    plugins = JSON.parse(output);
  } catch {
    throw new UserError("Claude Code did not say which plugins it has. Run `claude plugin list` to see why.");
  }
  for (const { id, enabled, installPath, projectPath } of plugins)
    if (enabled && installPath && (!projectPath || projectPath === cwd)) roots.set(id, installPath);
  return roots;
}

/**
 * Skills that Claude Code loads without the skills CLI knowing: from plugins, and synced from claude.ai.
 * ponytail: plugins can also have old-style commands, and MCP servers can have skills. Add those if the numbers are off.
 */
export async function listClaudeSkills(scope: string): Promise<Skill[]> {
  const accounts = join(CLAUDE_DIR, "skills/synced");
  const [plugins, overrides, accountNames] = await Promise.all([
    claudePlugins(scope === "global" ? HOME : scope),
    skillOverrides(scope),
    readdir(accounts).catch(() => []),
  ]);
  const found = await Promise.all([
    ...[...plugins].map(async ([id, root]) =>
      (await pluginSkills(root)).map((path) => ({ path, source: id, prefix: id.split("@")[0]!, shared: "plugin" as const })),
    ),
    ...accountNames
      .filter((name) => !name.startsWith("."))
      .map(async (name) =>
        (await skillFolders(join(accounts, name))).map((path) => ({
          path,
          source: "claude.ai",
          prefix: "anthropic-skills",
          shared: "account" as const,
        })),
      ),
  ]);
  return Promise.all(
    found.flat().map(async ({ path, source, prefix, shared }) => {
      const text = await readFile(join(path, "SKILL.md"), "utf8");
      const name = basename(path);
      const full = `${prefix}:${name}`;
      return {
        name,
        path,
        agents: ["Claude Code"],
        source,
        sourceUrl: null,
        state: "untracked",
        description: parseSkillFile(text).description,
        tokens: tokens(text),
        ...listing(full, text, shared === "plugin" ? undefined : overrides[full]), // overrides don't apply to plugins
        installedAt: null,
        updatedAt: null,
        shared,
      } satisfies Skill;
    }),
  );
}

/** project: whose Claude Code settings count, when these are the global skills. */
export async function listSkills(scope: string, project = scope): Promise<Skill[]> {
  const [skills, lock, overrides] = await Promise.all([
    runJson<CliSkill>(["ls", scopeFlag(scope)], scope),
    readLock(scope),
    skillOverrides(project),
  ]);
  return Promise.all(
    skills.map(async ({ path, ...s }) => {
      if (!path) return null;
      const text = await readFile(join(path, "SKILL.md"), "utf8").catch(() => "");
      const date = lock?.skills[s.name];
      return {
        name: s.name,
        path,
        agents: s.agents,
        source: s.source,
        sourceUrl: s.sourceUrl?.startsWith("https://") ? s.sourceUrl.replace(/\.git$/, "") : null,
        state: s.status === "untracked" ? "untracked" : s.status === "modified" ? "modified" : "tracked",
        description: parseSkillFile(text).description,
        tokens: tokens(text),
        ...listing(s.name, text, overrides[s.name]),
        installedAt: date?.installedAt ?? null,
        updatedAt: date?.updatedAt ?? null,
      } satisfies Skill;
    }),
  ).then((all) => all.filter((s) => s !== null));
}

async function findSkill(scope: string, path: string): Promise<Skill> {
  const isIt = (s: Skill) => s.path === path;
  const skill = (await listSkills(scope)).find(isIt) ?? (await listClaudeSkills(scope)).find(isIt);
  if (!skill) throw new UserError("That skill is no longer installed.");
  return skill;
}

const PROSE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const SCRIPT = /\.(sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|lua|php|js|mjs|cjs|ts|mts|cts|tsx|jsx|go|rs|swift|exe|wasm|jar)$/i;

/** Like git: a NUL byte near the start means it is not text. */
const isBinary = (bytes: Uint8Array) => bytes.subarray(0, 8000).includes(0);

/**
 * What an agent does with a file. A skill can't say, so this goes by the name, then by the executable bit and the
 * first line. Prose comes first, because some repositories mark every file as executable.
 */
export function kindOf(path: string, mode: number, bytes: Uint8Array): SkillFile["kind"] {
  if (/(^|\/)(licen[cs]e|notice|copying)[^/]*$/i.test(path)) return "other";
  if (PROSE.test(path) && !isBinary(bytes)) return "read";
  return SCRIPT.test(path) || (mode & 0o111) !== 0 || (bytes[0] === 0x23 && bytes[1] === 0x21) ? "run" : "other";
}

/** Everything except SKILL.md. Links are left out: they could point anywhere on this computer. */
export async function listFiles(dir: string): Promise<SkillFile[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((f) => f.isFile())
      .map(async (f): Promise<SkillFile> => {
        const full = join(f.parentPath, f.name);
        const [{ mode, size }, bytes] = await Promise.all([stat(full), readFile(full)]);
        const binary = isBinary(bytes);
        return {
          path: full.slice(dir.length + 1),
          kind: kindOf(f.name, mode, bytes),
          bytes: size,
          tokens: binary ? 0 : tokens(bytes.toString("utf8")),
          binary,
        };
      }),
  );
  return files.filter((f) => f.path !== "SKILL.md").sort((a, b) => a.path.localeCompare(b.path));
}

export async function readSkill(scope: string, path: string): Promise<SkillDoc> {
  const skill = await findSkill(scope, path);
  const [text, files] = await Promise.all([readFile(join(skill.path, "SKILL.md"), "utf8"), listFiles(skill.path)]);
  return { html: await renderMarkdown(parseSkillFile(text).body), files };
}

const LONGEST_FILE = 200_000;

export async function readSkillFile(scope: string, path: string, name: string): Promise<FileDoc> {
  const skill = await findSkill(scope, path);
  // Only names from the list, so a request can't climb out of the folder.
  const file = (await listFiles(skill.path)).find((f) => f.path === name);
  if (!file) throw new UserError("That file is no longer there.");
  if (file.binary) throw new UserError("This is not a text file, so it can’t be shown.");
  const text = await readFile(join(skill.path, file.path), "utf8");
  const shown = text.slice(0, LONGEST_FILE);
  const html = PROSE.test(name) ? await renderMarkdown(parseSkillFile(shown).body) : codeBlock(shown, extname(name).slice(1));
  return { html, cut: shown.length < text.length };
}

const unescape = (html: string) =>
  html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

const codeBlock = (code: string, language: string) =>
  `<pre><code>${hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : Bun.escapeHTML(code)}</code></pre>`;

/** Marks up code blocks that name their language. highlight.js escapes the code again. */
const highlight = (html: string) =>
  html.replace(/(<code class="language-([^"]+)">)([^<]*)/g, (block, tag, language, code) =>
    hljs.getLanguage(language) ? tag + hljs.highlight(unescape(code), { language }).value : block,
  );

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
    .transform(new Response(highlight(html)))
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

const SCANNERS: Record<string, [label: string, page: string]> = {
  ath: ["Gen", "agent-trust-hub"],
  socket: ["Socket", "socket"],
  snyk: ["Snyk", "snyk"],
};

/** The scan results skills.sh shows. Absent for private or new skills, so a miss is not an error. */
export async function auditSkills(source: string, names: string[]): Promise<Record<string, Audit[]>> {
  try {
    const url = `https://www.skills.sh/tele/audit?${new URLSearchParams({ source, skills: names.join(",") })}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const data = (await response.json()) as Record<string, Record<string, { risk?: string; alerts?: number }>>;
    return Object.fromEntries(
      names.map((name) => [
        name,
        Object.entries(data[name] ?? {})
          .filter(([key, value]) => key in SCANNERS && typeof value?.risk === "string")
          .map(([key, value]) => ({
            scanner: SCANNERS[key]![0],
            risk: value.risk!,
            alerts: value.alerts ?? 0,
            url: `https://skills.sh/${source}/${encodeURIComponent(name)}/security/${SCANNERS[key]![1]}`,
          })),
      ]),
    );
  } catch {
    return {};
  }
}

/** Asked without signing in, GitHub only admits to public repositories. */
const isPublic = (source: string) =>
  fetch(`https://github.com/${source}`, { method: "HEAD", signal: AbortSignal.timeout(8_000) }).then(
    (response) => response.ok,
    () => false,
  );

/** Scan results of installed skills, by name. The names of private skills never leave this computer. */
export async function auditInstalled(scope: string): Promise<Record<string, Audit[]>> {
  const bySource = new Map<string, string[]>();
  for (const s of await listSkills(scope))
    if (s.state !== "untracked" && s.source && /^[\w.-]+\/[\w.-]+$/.test(s.source))
      bySource.set(s.source, [...(bySource.get(s.source) ?? []), s.name]);
  const found = await Promise.all(
    [...bySource].map(async ([source, names]) => ((await isPublic(source)) ? auditSkills(source, names) : {})),
  );
  return Object.assign({}, ...found);
}

// ---------------------------------------------------------------- changing skills

type CliChange = { name?: string; status: string; error?: string; reason?: string };

const toChange = (r: CliChange): Change => ({
  name: r.name ?? null,
  status: r.status,
  error: r.error ?? (r.status === "skipped" ? (r.reason ?? null) : null),
});

/** Where a skill was: a folder, copied to `copy` in the backup, or a link. */
type Place = { path: string; link: string } | { path: string; copy: string };
type Undo = { scope: string; lockVersion: number | null; skills: { name: string; lock: LockEntry | null; places: Place[] }[] };

/** Every agent has a folder for skills. A skill is really in one of them, and usually linked from the others. */
async function placesOf(skill: Skill, scope: string): Promise<string[]> {
  const dirs = getSupportedAgents().map((a) => (scope === "global" ? a.globalSkillsDir : join(scope, a.projectSkillsDir)));
  // The library asks the system for the home folder, not $HOME. The tests set $HOME, and must not get the real one.
  const inHome = (dir: string) => (dir.startsWith(`${homedir()}/`) ? join(HOME, dir.slice(homedir().length)) : dir);
  const paths = dirs.filter((d) => d !== null).map((d) => join(scope === "global" ? inHome(d) : d, basename(skill.path)));
  return [...new Set([skill.path, await realpath(skill.path), ...paths])];
}

/** Copies the skills as they are now, because the CLI overwrites local edits and deletes for good. */
async function backup(scope: string, skills: Skill[]): Promise<string | null> {
  if (skills.length === 0) return null;
  const dir = join(BACKUP_DIR, new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(dir, { recursive: true });
  const lock = await readLock(scope);
  const undo: Undo = { scope, lockVersion: lock?.version ?? null, skills: [] };
  // ponytail: backups are never pruned; skills are small text files. Add a limit if the folder grows.
  for (const [i, skill] of skills.entries()) {
    const name = basename(skill.path);
    const taken = skills.slice(0, i).some((s) => basename(s.path) === name);
    const copy = taken ? `${name}-${i}` : name;
    await cp(skill.path, join(dir, copy), { recursive: true, dereference: true });

    const main = await realpath(skill.path);
    const places: Place[] = [];
    for (const [j, path] of (await placesOf(skill, scope)).entries()) {
      const found = await lstat(path).catch(() => null);
      if (found?.isSymbolicLink()) places.push({ path, link: await readlink(path) });
      else if (found?.isDirectory() && (await realpath(path)) === main) places.push({ path, copy });
      else if (found?.isDirectory()) {
        await cp(path, join(dir, ".more", `${i}-${j}`), { recursive: true });
        places.push({ path, copy: join(".more", `${i}-${j}`) });
      }
    }
    undo.skills.push({ name: skill.name, lock: lock?.skills[skill.name] ?? null, places });
  }
  await writeFile(join(dir, UNDO_FILE), JSON.stringify(undo, null, 2));
  return dir;
}

/** Same layout as the CLI writes, so a project's lock file shows no changes in git after an undo. */
const sortKeys = (value: unknown): unknown =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, sortKeys(v)]),
      )
    : value;

async function restoreLock({ scope, lockVersion, skills }: Undo) {
  const lock = (await readLock(scope)) ?? (lockVersion === null ? null : { version: lockVersion, skills: {} });
  if (!lock) return;
  for (const s of skills) {
    if (s.lock) lock.skills[s.name] = s.lock;
    else delete lock.skills[s.name];
  }
  const path = lockPath(scope);
  await writeFile(`${path}.yaass`, `${JSON.stringify(sortKeys(lock), null, 2)}\n`);
  await rename(`${path}.yaass`, path);
}

/** Puts back what an update or a removal changed: files, links and lock entries. What is there now is backed up too. */
export const undoChange = (id: unknown): Promise<Outcome> =>
  exclusive(async () => {
    if (typeof id !== "string" || !/^[\dTZ-]+$/.test(id)) throw new UserError("That backup was not found.");
    const dir = join(BACKUP_DIR, id);
    const undo = await readFile(join(dir, UNDO_FILE), "utf8").then(
      (text) => JSON.parse(text) as Undo,
      () => null,
    );
    if (!undo) throw new UserError("That backup was not found.");
    const scope = await assertScope(undo.scope);
    const names = undo.skills.map((s) => s.name);
    const saved = await backup(scope, (await listSkills(scope)).filter((s) => names.includes(s.name)));
    for (const place of undo.skills.flatMap((s) => s.places)) {
      await mkdir(dirname(place.path), { recursive: true });
      if ("link" in place) {
        await rm(place.path, { recursive: true, force: true });
        await symlink(place.link, place.path);
      } else {
        // Copied in full before anything is replaced, so a full disk can't leave half a skill.
        const next = `${place.path}.yaass`;
        await cp(join(dir, place.copy), next, { recursive: true });
        await rm(place.path, { recursive: true, force: true });
        await rename(next, place.path);
      }
    }
    await restoreLock(undo);
    return { results: names.map((name) => ({ name, status: "restored", error: null })), backup: saved };
  });

// ---------------------------------------------------------------- what an update would change

type Parts = { text: string; changed: boolean }[];

/** Which words differ between two versions of a line, or null if so much does that marking them only adds noise. */
export function wordDiff(before: string, after: string): [Parts, Parts] | null {
  const split = (line: string): string[] => line.match(/[\p{L}\p{N}_]+|\s+|./gu) ?? [];
  const a = split(before);
  const b = split(after);
  if (a.length * b.length > 1_000_000) return null;
  // Longest common subsequence, counted in characters: common[i, j] is for a from i and b from j.
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1]! + a[i]!.length
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  if (common[0]! < Math.max(before.length, after.length) / 2) return null;

  const same: [Set<number>, Set<number>] = [new Set(), new Set()];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      same[0].add(i++);
      same[1].add(j++);
    } else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) i++;
    else j++;
  }
  const parts = (words: string[], kept: Set<number>) => {
    const out: Parts = [];
    words.forEach((text, i) => {
      // A space between two changed words belongs to the change, so it reads as one.
      const between = i > 0 && i < words.length - 1 && !text.trim() && !kept.has(i - 1) && !kept.has(i + 1);
      const changed = !kept.has(i) || between;
      const last = out.at(-1);
      if (last?.changed === changed) last.text += text;
      else out.push({ text, changed });
    });
    return out;
  };
  return [parts(a, same[0]), parts(b, same[1])];
}

function diffLines(hunks: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let next = 1; // the line of the old file that comes next
  let removed: { parts: Parts }[] = []; // lines still waiting for the one that replaces them
  for (const raw of hunks.split("\n")) {
    const start = /^@@ -(\d+)/.exec(raw)?.[1];
    const kind = ({ " ": "same", "+": "added", "-": "removed" } as const)[raw[0] ?? ""];
    if (start) {
      if (Number(start) > next) lines.push({ kind: "gap", skipped: Number(start) - next });
      next = Number(start);
    }
    if (!kind) continue; // also "\ No newline at end of file"
    const text = raw.slice(1);
    const line = { kind, parts: [{ text, changed: false }] };
    if (kind !== "added") next++;
    if (kind === "same") removed = [];
    if (kind === "removed") {
      if (lines.at(-1)?.kind === "added") removed = [];
      removed.push(line);
    }
    if (kind === "added") {
      const old = removed.shift();
      const words = old && wordDiff(old.parts[0]!.text, text);
      if (words) [old.parts, line.parts] = words;
    }
    lines.push(line);
  }
  return lines;
}

/** `git diff` of two folders, a part per file. */
export function parseDiff(diff: string): FileChange[] {
  return diff
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith("diff --git "))
    .map((part) => {
      const start = part.search(/^@@ /m);
      const head = start < 0 ? part : part.slice(0, start);
      const path =
        /^(?:\+\+\+|---) "?(?:old|new)\/(.+?)"?\t?$/m.exec(head)?.[1] ?? /^diff --git "?old\/(.+?)"? "?(?:old|new)\//.exec(head)?.[1] ?? "?";
      const change = /^new file/m.test(head) ? "added" : /^deleted file/m.test(head) ? "removed" : "changed";
      const hunks = start < 0 ? "" : part.slice(start);
      return {
        path,
        change,
        added: hunks.match(/^\+/gm)?.length ?? 0,
        removed: hunks.match(/^-/gm)?.length ?? 0,
        lines: start < 0 ? null : diffLines(hunks.slice(0, LONGEST_FILE)),
        cut: hunks.length > LONGEST_FILE,
      };
    });
}

/**
 * Runs the real update on a copy of the skill in a temporary folder and compares the two. So it shows what
 * the CLI would really do, and nothing here has to know how it finds the new version.
 */
export async function previewUpdate(scope: string, path: string): Promise<FileChange[]> {
  const skill = await findSkill(scope, path);
  const lock = await readLock(scope);
  const entry = skill.shared ? undefined : lock?.skills[skill.name];
  if (!lock || !entry) throw new UserError("This skill is not tracked, so there is nothing to compare it with.");
  const dir = await mkdtemp(join(tmpdir(), "yaass-"));
  try {
    const home = join(dir, "home");
    const copy = join(home, ".agents/skills", basename(await realpath(skill.path)));
    await cp(skill.path, join(dir, "old"), { recursive: true, dereference: true });
    await cp(join(dir, "old"), copy, { recursive: true });
    await writeFile(
      join(home, scope === "global" ? ".agents/.skill-lock.json" : "skills-lock.json"),
      JSON.stringify({ version: lock.version, skills: { [skill.name]: entry } }),
    );
    // With this HOME the CLI can't reach the real skills. Git still needs your settings for private repositories.
    const env = {
      HOME: home,
      XDG_STATE_HOME: undefined,
      XDG_CONFIG_HOME: undefined,
      CLAUDE_CONFIG_DIR: undefined,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? join(HOME, ".gitconfig"),
      GH_CONFIG_DIR: process.env.GH_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME || join(HOME, ".config"), "gh"),
      DISABLE_TELEMETRY: "1",
    };
    const rows = await runJson<CliChange>(["update", skill.name, scopeFlag(scope), "-y"], home, 120_000, env);
    const failed = rows.map(toChange).find((r) => r.error);
    if (failed) throw new UserError(`Unable to get the new version. ${failed.error}`);
    await rename(copy, join(dir, "new"));
    const git = Bun.spawn(["git", "-c", "core.quotePath=false", "diff", "--no-index", "--no-prefix", "--no-color", "--no-ext-diff", "old", "new"], {
      cwd: dir,
      stdout: "pipe",
      stderr: "ignore",
    });
    return parseDiff(await new Response(git.stdout).text());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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
    const saved = await backup(scope, replaced);
    const args = ["add", source, scopeFlag(scope), ...names.flatMap((n) => ["-s", n]), "-y"];
    return { results: (await runJson<CliChange>(args, scope, 180_000)).map(toChange), backup: saved };
  });

export const updateSkills = (scope: string, names: string[]): Promise<Outcome> =>
  exclusive(async () => {
    const saved = await backup(scope, await installed(scope, names));
    const args = ["update", ...names, scopeFlag(scope), "-y"];
    return { results: (await runJson<CliChange>(args, scope, 180_000)).map(toChange), backup: saved };
  });

export const removeSkills = (scope: string, names: string[]): Promise<Outcome> =>
  exclusive(async () => {
    const saved = await backup(scope, await installed(scope, names));
    const args = ["remove", ...names, scopeFlag(scope), "-y"];
    return { results: (await runJson<CliChange>(args, scope)).map(toChange), backup: saved };
  });
