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
};

export type CheckResult = {
  name: string;
  status: "up_to_date" | "outdated" | "deleted_upstream" | "unknown";
  reason: string | null;
};

export type SkillDoc = { html: string; files: string[] };
export type FoundSkill = { name: string; source: string; installs: number | null; description: string | null };
export type Audit = { scanner: string; risk: string; alerts: number };
export type Preview = SkillDoc & { description: string; tokens: number; audits: Audit[] };
export type Change = { name: string | null; status: string; error: string | null };
/** ready: installed, and used after a restart. */
export type AppVersion = { version: string; next: { version: string; ready: boolean } | null };
export type Outcome = { results: Change[]; backup: string | null };
