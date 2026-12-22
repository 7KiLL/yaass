// Shared by the server and the page.
export type Scope = { id: string; name: string; hasSkills: boolean };

export type Skill = {
  name: string;
  path: string;
  description: string;
  /** Roughly what the instructions cost an agent to read. */
  tokens: number;
  agents: string[];
  source: string | null;
  sourceUrl: string | null;
  /** modified: edited by hand since install. The CLI only knows this for project skills. */
  state: "tracked" | "untracked" | "modified";
  installedAt: string | null;
  updatedAt: string | null;
  /** Roughly what its name and description cost in every Claude Code session. */
  always: number;
  /** Changed in Claude Code. off: hidden. manual: only runs when you type its name. */
  claude: "on" | "off" | "manual";
  /**
   * Shown, but can't be changed here. global: a global skill, while looking at a project. plugin: part of a Claude
   * Code plugin. account: synced from claude.ai.
   */
  shared?: "global" | "plugin" | "account";
};

export type CheckResult = {
  name: string;
  status: "up_to_date" | "outdated" | "deleted_upstream" | "unknown";
  reason: string | null;
};

/** read: text an agent may open when it needs it. run: scripts and programs. other: data, images, settings. */
export type SkillFile = { path: string; kind: "read" | "run" | "other"; bytes: number; tokens: number; binary: boolean };
export type SkillDoc = { html: string; files: SkillFile[] };
/** cut: too long, so this is only the beginning. */
export type FileDoc = { html: string; cut: boolean };
export type FileChange = { path: string; change: "added" | "removed" | "changed"; html: string | null };
export type FoundSkill = { name: string; source: string; installs: number | null; description: string | null };
export type Audit = { scanner: string; risk: string; alerts: number; url: string };
export type Preview = SkillDoc & { description: string; tokens: number; audits: Audit[] };
export type Change = { name: string | null; status: string; error: string | null };
/** ready: installed, and used after a restart. */
export type AppVersion = { version: string; next: { version: string; ready: boolean } | null };
/** backup: the folder with the copies. Undo takes its name. */
export type Outcome = { results: Change[]; backup: string | null };
