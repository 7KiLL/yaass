import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// A throwaway HOME, set before the module reads it, so these tests can never touch real skills.
const home = await mkdtemp(join(tmpdir(), "yaass-"));
process.env.HOME = home;
process.env.XDG_DATA_HOME = ""; // empty counts as unset, so backups must still land in HOME
delete process.env.XDG_STATE_HOME;
for (const name of ["XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR", "HERMES_HOME"]) delete process.env[name];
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

test("code blocks are highlighted, and stay escaped", async () => {
  const html = await skills.renderMarkdown('```bash\necho "<img src=x>" &lt; # hi\n```\n\n```nope\n<b>\n```\n');
  expect(html).toContain('<span class="hljs-comment"># hi</span>');
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).toContain("&amp;lt;");
  expect(html).toContain('<code class="language-nope">&lt;b&gt;');
});

test("what Claude Code lists in every session", () => {
  const file = (more: string) => `---\nname: a\ndescription: abcdefgh\n${more}---\nBody`;
  expect(skills.listing("abcd", file(""))).toEqual({ always: 3, claude: "on" });
  expect(skills.listing("abcd", file(""), "name-only")).toEqual({ always: 1, claude: "on" });
  expect(skills.listing("abcd", file(""), "off")).toEqual({ always: 0, claude: "off" });
  expect(skills.listing("abcd", file("disable-model-invocation: true\n"))).toEqual({ always: 0, claude: "manual" });
  expect(skills.listing("", `---\ndescription: ${"x".repeat(9999)}\n---\n`).always).toBe(384);
});

test("what an agent does with a file", () => {
  const text = (s: string) => new TextEncoder().encode(s);
  expect(skills.kindOf("references/a.md", 0o755, text("# Hi"))).toBe("read"); // some repositories mark everything executable
  expect(skills.kindOf("scripts/a.py", 0o644, text("print()"))).toBe("run");
  expect(skills.kindOf("bin/tool", 0o755, new Uint8Array([0x7f, 0x45, 0]))).toBe("run");
  expect(skills.kindOf("tool", 0o644, text("#!/bin/sh\n"))).toBe("run");
  expect(skills.kindOf("LICENSE.txt", 0o644, text("MIT"))).toBe("other");
  expect(skills.kindOf("data/a.csv", 0o644, text("a,b"))).toBe("other");
});

test("a diff becomes one part per file", () => {
  const changes = skills.parseDiff(
    [
      "diff --git old/SKILL.md new/SKILL.md\nindex 1..2 100644\n--- old/SKILL.md\n+++ new/SKILL.md\n@@ -1 +1 @@\n-old\n+<img src=x>\n",
      "diff --git new/a b.md new/a b.md\nnew file mode 100644\nindex 0..2\n--- /dev/null\n+++ new/a b.md\t\n@@ -0,0 +1 @@\n+x\n",
      "diff --git old/gone.md old/gone.md\ndeleted file mode 100644\nindex 2..0\n--- old/gone.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n",
      "diff --git old/p.png new/p.png\nindex 1..2 100644\nBinary files old/p.png and new/p.png differ\n",
    ].join(""),
  );
  expect(changes.map((c) => [c.path, c.change, c.added, c.removed, c.lines !== null])).toEqual([
    ["SKILL.md", "changed", 1, 1, true],
    ["a b.md", "added", 1, 0, true],
    ["gone.md", "removed", 0, 1, true],
    ["p.png", "changed", 0, 0, false],
  ]);
});

test("a diff marks the changed words and counts the lines it leaves out", () => {
  const head = "diff --git old/a.md new/a.md\n--- old/a.md\n+++ new/a.md\n";
  const hunks = "@@ -4,2 +4,2 @@ # Title\n kept\n-has 98 good rules, all short\n+has 141 good rules, all short\n@@ -10 +10 @@\n-one thing\n+unrelated text\n\\ No newline at end of file\n";
  const part = (text: string, changed = false) => ({ text, changed });
  expect(skills.parseDiff(head + hunks)[0]!.lines).toEqual([
    { kind: "gap", skipped: 3 },
    { kind: "same", parts: [part("kept")] },
    { kind: "removed", parts: [part("has "), part("98", true), part(" good rules, all short")] },
    { kind: "added", parts: [part("has "), part("141", true), part(" good rules, all short")] },
    { kind: "gap", skipped: 4 },
    { kind: "removed", parts: [part("one thing")] },
    { kind: "added", parts: [part("unrelated text")] },
  ]);
  expect(skills.wordDiff("keep this one two and the rest", "keep this three four and the rest")![1]).toEqual([
    part("keep this "),
    part("three four", true),
    part(" and the rest"),
  ]);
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

  test("skills from Claude Code plugins and claude.ai, and the ones switched off", async () => {
    const skill = async (dir: string) => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), "---\ndescription: Hi\n---\n");
    };
    const plugin = join(home, "plugins/kit");
    await skill(join(plugin, "skills/one"));
    await skill(join(plugin, "extra/two"));
    await skill(join(plugin, "elsewhere/three"));
    await skill(join(home, "outside/four"));
    await mkdir(join(plugin, ".claude-plugin"));
    await writeFile(join(plugin, ".claude-plugin/plugin.json"), '{"skills":["./extra/","../../outside"]}');
    await skill(join(home, "plugins/off/skills/five"));
    await skill(join(home, ".claude/skills/synced/account/pdf"));
    await writeFile(join(home, ".claude/settings.json"), '{"skillOverrides":{"mine":"off","one":"off"}}');
    // A stand-in, so the real Claude Code never runs here.
    const list = [
      { id: "kit@shop", enabled: true, installPath: plugin },
      { id: "kit@shop", enabled: true, installPath: plugin, projectPath: "/somewhere/else" },
      { id: "off@shop", enabled: false, installPath: join(home, "plugins/off") },
    ];
    await mkdir(join(home, "bin"));
    await writeFile(join(home, "bin/claude"), `#!/bin/sh\necho '${JSON.stringify(list)}'\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${join(home, "bin")}:${path}`;
    const found = await skills.listClaudeSkills("global").finally(() => (process.env.PATH = path));

    expect(found.map((s) => [s.name, s.source, s.shared, s.claude])).toEqual([
      ["one", "kit@shop", "plugin", "on"], // switching skills off by name doesn't work for plugins
      ["two", "kit@shop", "plugin", "on"],
      ["pdf", "claude.ai", "account", "on"],
    ]);
    expect((await skills.listSkills("global")).find((s) => s.name === "mine")).toMatchObject({ claude: "off", always: 0 });
  }, 30_000);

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

  test("undoing a removal puts back files, links and the lock entry", async () => {
    const dir = join(home, ".agents/skills/linked");
    const link = join(home, ".claude/skills/linked");
    const lockFile = join(home, ".agents/.skill-lock.json");
    await mkdir(join(dir, "scripts"), { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "---\nname: linked\ndescription: Linked\n---\n# Hi\n");
    await writeFile(join(dir, "scripts/run.sh"), "echo hi\n");
    await symlink("/etc/hostname", join(dir, "outside.txt"));
    await symlink("../../.agents/skills/linked", link);
    const entry = { installedAt: "2026-01-01T00:00:00.000Z", skillFolderHash: "a", skillPath: "SKILL.md", source: "a/b", sourceType: "github", sourceUrl: "https://github.com/a/b.git", updatedAt: "2026-01-01T00:00:00.000Z" };
    const lock = `${JSON.stringify({ skills: { linked: entry, other: entry }, version: 3 }, null, 2)}\n`;
    await writeFile(lockFile, lock);

    const path = (await skills.listSkills("global")).find((s) => s.name === "linked")!.path;
    expect((await skills.listFiles(dir)).map((f) => f.path)).toEqual(["scripts/run.sh"]);
    expect((await skills.readSkillFile("global", path, "scripts/run.sh")).html).toContain("hi");
    for (const bad of ["outside.txt", "../../.skill-lock.json", "/etc/hostname"])
      expect(skills.readSkillFile("global", path, bad)).rejects.toThrow("no longer there");

    const { backup } = await skills.removeSkills("global", ["linked"]);
    // Undo writes to these paths, so make sure that they are all in the throwaway HOME.
    const { places } = JSON.parse(await readFile(join(backup!, ".undo.json"), "utf8")).skills[0];
    expect(places).toHaveLength(2);
    for (const place of places) expect(place.path).toStartWith(home);
    expect(existsSync(dir) || existsSync(link)).toBe(false);
    expect(JSON.parse(await readFile(lockFile, "utf8")).skills.linked).toBeUndefined();

    await skills.undoChange(basename(backup!));
    expect(await readFile(join(dir, "scripts/run.sh"), "utf8")).toBe("echo hi\n");
    expect(await readlink(link)).toBe("../../.agents/skills/linked");
    expect(await readFile(lockFile, "utf8")).toBe(lock);
    for (const bad of ["../x", "nope", "", null]) expect(skills.undoChange(bad)).rejects.toThrow("not found");
  }, 30_000);
});
