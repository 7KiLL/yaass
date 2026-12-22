import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A throwaway HOME, set before the module reads it, so these tests can never touch real skills.
const home = await mkdtemp(join(tmpdir(), "yaass-"));
process.env.HOME = home;
process.env.XDG_DATA_HOME = ""; // empty counts as unset, so backups must still land in HOME
delete process.env.XDG_STATE_HOME;
delete process.env.YAASS_PROJECTS;
const skills = await import("../src/skills");
const { isAllowed } = await import("../src/server");
const { newer } = await import("../src/upgrade");

beforeAll(async () => {
  await mkdir(join(home, ".claude/skills/mine"), { recursive: true });
  await writeFile(join(home, ".claude/skills/mine/SKILL.md"), "---\nname: mine\ndescription: By hand\n---\n# Hi\n");
  await mkdir(join(home, "code/repo/.git"), { recursive: true });
  await mkdir(join(home, "code/worktree"), { recursive: true });
  await writeFile(join(home, "code/worktree/.git"), "gitdir: elsewhere");
});
afterAll(() => rm(home, { recursive: true, force: true }));

describe("parsing", () => {
  test("frontmatter, including the invalid YAML people really write", () => {
    expect(skills.parseSkillFile("---\nname: a\ndescription: >\n  Two\n  lines\n---\nBody")).toEqual({
      description: "Two lines",
      body: "Body",
    });
    expect(skills.parseSkillFile("---\ndescription: Use when: always: yes\n---\nBody").description).toBe(
      "Use when: always: yes",
    );
    expect(skills.parseSkillFile("No frontmatter")).toEqual({ description: "", body: "No frontmatter" });
  });

  test("JSON that follows progress lines", () => {
    const output = 'Fetching 2 sources…\n[SKILLS_X] a warning\n  Tip: do this\n[\n  { "name": "a" }\n]\n';
    expect(skills.parseCliJson(output)).toEqual([{ name: "a" }]);
    expect(skills.parseCliJson("[]\n")).toEqual([]);
    expect(skills.parseCliJson("No skills\n")).toBeNull();
  });

  test("the plain-text list from `add --list`", () => {
    const output = [
      "│  a line before the list",
      "◇  Available Skills",
      "│",
      "│    first",
      "│",
      "│      Does one thing.",
      "│",
      "General",
      "│    second",
      "│",
      "│      Does another,",
      "│      over two lines.",
      "└  Use --skill <name>",
    ].join("\n");
    expect(skills.parseSkillList(output, "a/b")).toEqual([
      { name: "first", source: "a/b", installs: null, description: "Does one thing." },
      { name: "second", source: "a/b", installs: null, description: "Does another, over two lines." },
    ]);
  });
});

describe("input that reaches the CLI", () => {
  test("sources can't be options or local paths", () => {
    expect(skills.assertSource(" vercel-labs/agent-skills ")).toBe("vercel-labs/agent-skills");
    expect(skills.assertSource("https://github.com/a/b/tree/main/x")).toBe("https://github.com/a/b/tree/main/x");
    for (const bad of ["--all", "/etc/passwd", "../x", "./x", "file:///x", "a/b --yes", "", null])
      expect(() => skills.assertSource(bad)).toThrow();
  });

  test("names can't be options or wildcards", () => {
    expect(skills.assertNames(["react:components", "better-ui"])).toHaveLength(2);
    for (const bad of [["*"], ["--all"], ["a*"], [], [1], "a"]) expect(() => skills.assertNames(bad)).toThrow();
  });
});

test("a skill's markdown can't run code, load images or navigate the app", async () => {
  const html = await skills.renderMarkdown(
    "# T\n<script>x()</script>\n\n[bad](javascript:x) [local](./a.md) [web](https://a.b) ![pic](https://t.co/p.png)",
  );
  expect(html).not.toMatch(/<script|javascript:|<img|\.\/a\.md/);
  expect(html).toContain("<h3>T</h3>");
  expect(html).toContain('href="https://a.b"');
  expect(html).toContain("noopener");
});

test("only a newer plain version counts as an upgrade", () => {
  expect(newer("v0.10.0", "0.9.0")).toBe("0.10.0");
  for (const tag of ["v0.9.0", "v0.8.9", "0.10.0", "v1.0.0-beta", "v1.0.0 --force", null]) expect(newer(tag, "0.9.0")).toBeNull();
});

describe("who may call the server", () => {
  const request = (method: string, headers: Record<string, string>) =>
    isAllowed(new Request("http://localhost:4747/api/remove", { method, headers }), 4747);
  const own = { host: "localhost:4747", origin: "http://localhost:4747", "content-type": "application/json" };

  test("our own page", () => {
    expect(request("POST", own)).toBe(true);
    expect(request("GET", { host: "127.0.0.1:4747" })).toBe(true);
  });
  test("not other sites", () => {
    expect(request("POST", { ...own, origin: "https://evil.example" })).toBe(false);
    expect(request("POST", { host: own.host, "content-type": "application/json" })).toBe(false);
    expect(request("POST", { ...own, "content-type": "text/plain" })).toBe(false);
    expect(request("GET", { host: "evil.example:4747" })).toBe(false);
    expect(request("GET", { host: own.host, "sec-fetch-site": "cross-site" })).toBe(false);
  });
});

describe("with the real CLI in a throwaway home", () => {
  test("lists repositories but not worktrees, and rejects anything else", async () => {
    expect((await skills.listScopes()).map((s) => s.name)).toEqual(["Global", "repo"]);
    expect(skills.assertScope("/etc")).rejects.toThrow();
  });

  test("removing a hand-written skill keeps a copy", async () => {
    expect(await skills.listSkills("global")).toMatchObject([
      { name: "mine", state: "untracked", description: "By hand", source: null },
    ]);
    expect(skills.removeSkills("global", ["other"])).rejects.toThrow("Not installed");

    const { results, backup } = await skills.removeSkills("global", ["mine"]);
    expect(results).toEqual([{ name: "mine", status: "removed", error: null }]);
    expect(existsSync(join(home, ".claude/skills/mine"))).toBe(false);
    expect(backup).toStartWith(join(home, ".local/share/yaass/backups"));
    expect(await readFile(join(backup!, "mine/SKILL.md"), "utf8")).toContain("By hand");
  }, 30_000);
});
