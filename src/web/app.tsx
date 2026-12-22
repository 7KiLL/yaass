import { render, type ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import logo from "./logo.svg" with { type: "text" };
import type {
  AppVersion,
  Audit,
  Change,
  CheckResult,
  DiffLine, FileChange,
  FileDoc,
  FoundSkill,
  Outcome,
  Preview,
  Scope,
  Skill,
  SkillDoc,
  SkillFile,
} from "../types";

// ---------------------------------------------------------------- helpers

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, options).catch((error) => {
    if (error instanceof DOMException) throw error; // aborted on purpose
    throw new Error("The app's server is not responding. Start yaass again.");
  });
  const data = await response.json().catch(() => ({ error: `The server answered with ${response.status}.` }));
  if (!response.ok) throw new Error(data.error);
  return data as T;
}

const get = <T,>(path: string, params: Record<string, string>, signal?: AbortSignal) =>
  request<T>(`${path}?${new URLSearchParams(params)}`, { signal });

const post = (path: string, body: unknown) =>
  request<Outcome>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = new Intl.ListFormat("en", { type: "conjunction" });
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const size = new Intl.NumberFormat("en", { notation: "compact", style: "unit", unit: "byte", unitDisplay: "narrow" });
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });
const shorten = (path: string) => path.replace(/^\/(?:home|Users)\/[^/]+/, "~");
const isRepository = (text: string) => /^(https:\/\/|git@)\S+$/.test(text) || /^[\w][\w.-]*\/[\w.-]+$/.test(text);

const short = (tokens: number) => compact.format(tokens).toLowerCase();
const percent = new Intl.NumberFormat("en", { style: "percent", maximumSignificantDigits: 2 });
const words = (tokens: number) => `About ${(Math.round(tokens / 100) * 100 || 100).toLocaleString("en")} tokens when an agent opens it`;

/** The board under the shelf is this long. ponytail: one common size. Models differ, so make it a choice if that matters. */
const CONTEXT_WINDOW = 200_000;

/** In em. The longest skill gets the tallest spine, and a name that doesn't fit its spine gets smaller. */
function spineSize({ name, tokens }: Skill, longest: number) {
  const height = 6.5 + 5.5 * (tokens / longest);
  return {
    spine: { width: `${Math.min(3.2, Math.max(1.3, Math.sqrt(tokens) / 27))}em`, height: `${height}em` },
    name: { fontSize: `${Math.min(1, Math.max(0.5, height / (name.length * 0.38 + 1)))}em` },
  };
}

/**
 * Every source on the shelf gets its own colour, and keeps it. No source, or not installed: no colour.
 * ponytail: seven colours, then they repeat. Add more in style.css if that gets confusing.
 */
const cloths: string[] = JSON.parse(localStorage.getItem("cloths") ?? "[]");
function cloth(source: string | null | undefined): string {
  if (!source) return "plain";
  if (!cloths.includes(source)) {
    cloths.push(source);
    localStorage.setItem("cloths", JSON.stringify(cloths));
  }
  return `cloth-${cloths.indexOf(source) % 7}`;
}

/** Changes what is open while the skill's spine grows into its cover, or shrinks back. */
function turn(path: string, update: () => void) {
  const settle = () => {
    for (const spine of document.querySelectorAll<HTMLElement>(".spine"))
      spine.style.viewTransitionName = spine.dataset.path === path ? "book" : "";
  };
  const change = async () => {
    update();
    await new Promise((done) => setTimeout(done)); // Preact renders before this
    settle();
    document.querySelector(".detail")?.scrollTo(0, 0);
    document.querySelector<HTMLElement>(`.row[data-path="${CSS.escape(path)}"]`)?.focus();
  };
  settle();
  if (document.startViewTransition) document.startViewTransition(change).ready.catch(() => {}); // rejects when skipped
  else void change();
}

/** Runs a request whenever `deps` change, ignoring answers that arrive after a newer request. */
function useLoad<T>(load: ((signal: AbortSignal) => Promise<T>) | null, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({
    data: null,
    error: null,
    loading: load !== null,
  });
  useEffect(() => {
    if (!load) return setState({ data: null, error: null, loading: false });
    const controller = new AbortController();
    setState({ data: null, error: null, loading: true });
    load(controller.signal).then(
      (data) => !controller.signal.aborted && setState({ data, error: null, loading: false }),
      (error) => !controller.signal.aborted && setState({ data: null, error: error.message, loading: false }),
    );
    return () => controller.abort();
  }, deps);
  return state;
}

// ---------------------------------------------------------------- small pieces

const Spinner = () => <span class="spinner" aria-hidden="true" />;

function External({ href, children }: { href: string; children: ComponentChildren }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5 7.5 8.5" />
      </svg>
    </a>
  );
}

function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div class="problem" role="alert">
      <p>{text}</p>
      {retry && (
        <button class="btn" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

const Loading = ({ label }: { label: string }) => (
  <p class="loading" role="status">
    <Spinner /> {label}
  </p>
);

/** Safe: the server escapes raw HTML and strips everything but web links. See renderMarkdown. */
const Markdown = ({ html }: { html: string }) => <div class="markdown" dangerouslySetInnerHTML={{ __html: html }} />;

const isRisky = (a: Audit) => !["safe", "low"].includes(a.risk) || a.alerts > 0;
/** Many ordinary skills are rated medium, so only these are worth pointing out. */
const isHighRisk = (a: Audit) => a.risk === "high" || a.risk === "critical";

const Security = ({ audits }: { audits: Audit[] }) => (
  <dd>
    {audits.length === 0
      ? "No scan results for this skill"
      : audits.map((a, i) => (
          <>
            {i > 0 && " · "}
            <span class={isRisky(a) ? "risky" : undefined}>
              <External href={a.url}>
                {a.scanner}: {a.risk}
                {a.alerts > 0 && `, ${count(a.alerts, "alert")}`}
              </External>
            </span>
          </>
        ))}
  </dd>
);

type Status = "global" | "plugin" | "account" | "outdated" | "deleted_upstream" | "untracked" | "modified" | "unknown" | "current" | "unchecked";

function statusOf(skill: Skill, checks: Map<string, CheckResult>): Status {
  if (skill.shared) return skill.shared;
  if (skill.state === "untracked") return "untracked";
  const check = checks.get(skill.name)?.status;
  if (check === "outdated" || check === "deleted_upstream") return check;
  if (skill.state === "modified") return "modified";
  if (check === "unknown") return "unknown";
  return check ? "current" : "unchecked";
}

const STATUS: Record<Status, { short: string; long: string }> = {
  global: { short: "Global", long: "Installed globally, so every project has it. Update or remove it under Global skills." },
  plugin: { short: "Plugin", long: "Part of a Claude Code plugin. To update it or switch it off, type /plugin in Claude Code." },
  account: { short: "claude.ai", long: "Synced from your claude.ai account. Switch it off in your skills there." },
  outdated: { short: "Update", long: "Update available" },
  deleted_upstream: {
    short: "Deleted upstream",
    long: "Its author deleted it from the source. It still works, but won’t get updates.",
  },
  untracked: {
    short: "Not tracked",
    long: "Added by hand or by another tool, so it can’t be updated or reinstalled from here.",
  },
  modified: { short: "Edited", long: "Edited since it was installed. Updating it replaces those edits." },
  unknown: { short: "Check failed", long: "Unable to check for updates." },
  current: { short: "", long: "Up to date" },
  unchecked: { short: "", long: "Not checked for updates yet" },
};

// ---------------------------------------------------------------- app

/** The app updates itself in the background. This says when the new version is ready. */
function NewVersion({ tell }: { tell: (text: string) => void }) {
  const [app, setApp] = useState<AppVersion | null>(null);
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    const look = () =>
      request<AppVersion>("/api/version").then(
        (now) => {
          const before = localStorage.getItem("version");
          if (restarting && before !== now.version) return location.reload(); // the new page then says what happened
          localStorage.setItem("version", now.version);
          if (before && before !== now.version) tell(`yaass was updated to ${now.version}.`);
          setApp(now);
        },
        () => {}, // restarting, or stopped: the next action says so
      );
    void look();
    const timer = setInterval(look, restarting ? 500 : 10_000);
    return () => clearInterval(timer);
  }, [restarting]);

  if (!app?.next) return null;
  return (
    <p class="news" role="status">
      {app.next.ready ? `Version ${app.next.version} is ready` : `Version ${app.next.version} is out`}
      {app.next.ready && (
        <button
          disabled={restarting}
          onClick={() => {
            setRestarting(true);
            post("/api/restart", {}).catch(() => setRestarting(false));
          }}
        >
          {restarting ? "Restarting…" : "Restart"}
        </button>
      )}
    </p>
  );
}

/** undo: the name of the backup to go back to. */
type Notice = { kind: "done" | "error"; text: string; detail?: string; undo?: string };
type Audits = Record<string, Audit[]>;
type Act = (kind: "install" | "update" | "remove", names: string[], source?: string) => Promise<boolean>;

const VERBS = {
  install: { doing: "Installing", done: "Installed" },
  update: { doing: "Updating", done: "Updated" },
  remove: { doing: "Removing", done: "Removed" },
};

function App() {
  const [scope, setScope] = useState(localStorage.getItem("scope") ?? "global");
  const [view, setView] = useState<"installed" | "discover">("installed");
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Map<string, CheckResult>>(new Map());
  const [checkState, setCheckState] = useState<{ loading: boolean; error: string | null }>({ loading: true, error: null });
  const [checkRun, setCheckRun] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [removing, setRemoving] = useState<Skill[] | null>(null);

  const scopes = useLoad(() => request<Scope[]>("/api/scopes"), []);
  const current = scopes.data?.find((s) => s.id === scope);

  // An agent in a project sees the global skills too.
  const [withGlobal, setWithGlobal] = useState(localStorage.getItem("withGlobal") !== "false");
  const wantsGlobal = withGlobal && scope !== "global";
  const shared = useLoad(
    wantsGlobal
      ? async (signal) =>
          (await get<Skill[]>("/api/skills", { scope: "global", project: scope }, signal)).map(
            (s): Skill => ({ ...s, shared: "global" }),
          )
      : null,
    [wantsGlobal, scope],
  );
  const [withClaude, setWithClaude] = useState(localStorage.getItem("withClaude") !== "false");
  const claude = useLoad(withClaude ? (signal) => get<Skill[]>("/api/claude", { scope }, signal) : null, [withClaude, scope]);

  const audits = useLoad((signal) => get<Audits>("/api/audits", { scope }, signal), [scope]);
  const sharedAudits = useLoad(
    wantsGlobal ? (signal) => get<Audits>("/api/audits", { scope: "global" }, signal) : null,
    [wantsGlobal],
  );
  const auditsOf = (s: Skill) => (s.shared === "global" ? sharedAudits : s.shared ? null : audits)?.data?.[s.name] ?? [];

  useEffect(() => {
    if (scopes.data && !current) setScope("global"); // the remembered project is gone
  }, [scopes.data, current]);

  useEffect(() => {
    localStorage.setItem("scope", scope);
    setSkills(null);
    setChecks(new Map());
  }, [scope]);

  useEffect(() => {
    const controller = new AbortController();
    setSkillsError(null);
    get<Skill[]>("/api/skills", { scope }, controller.signal).then(setSkills, (error) => {
      if (!controller.signal.aborted) setSkillsError(error.message);
    });
    return () => controller.abort();
  }, [scope, version]);

  useEffect(() => {
    const controller = new AbortController();
    setCheckState({ loading: true, error: null });
    get<CheckResult[]>("/api/check", { scope }, controller.signal).then(
      (rows) => {
        setChecks(new Map(rows.map((r) => [r.name, r])));
        setCheckState({ loading: false, error: null });
      },
      (error) => {
        if (!controller.signal.aborted) setCheckState({ loading: false, error: error.message });
      },
    );
    return () => controller.abort();
  }, [scope, checkRun]);

  // Good news leaves on its own, unless you can still undo it. Errors stay until dismissed or replaced.
  useEffect(() => {
    if (notice?.kind !== "done" || notice.undo) return;
    const timer = setTimeout(() => setNotice(null), 12_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const act: Act = async (kind, names, source) => {
    const subject = names.length === 1 ? names[0]! : count(names.length, "skill");
    setNotice(null);
    setBusy(`${VERBS[kind].doing} ${subject}…`);
    try {
      const { results, backup } = await post(`/api/${kind}`, { scope, names, source });
      const failed = results.filter((r: Change) => r.error !== null);
      const done = results.filter((r) => r.error === null && r.name);
      const undo = backup && kind !== "install" && done.length > 0 ? backup.split("/").at(-1) : undefined;
      if (kind !== "remove")
        setChecks((old) => {
          const next = new Map(old);
          for (const r of done) next.set(r.name!, { name: r.name!, status: "up_to_date", reason: null });
          return next;
        });
      if (failed.length > 0)
        setNotice({
          kind: "error",
          text: `${done.length > 0 ? `${VERBS[kind].done} ${count(done.length, "skill")}. ` : ""}Unable to ${kind} ${
            failed.length === 1 && failed[0]!.name ? failed[0]!.name : count(failed.length, "skill")
          }.`,
          detail: failed.map((r) => (r.name ? `${r.name}: ${r.error}` : r.error)).join("\n"),
          undo,
        });
      else
        setNotice({
          kind: "done",
          text: `${VERBS[kind].done} ${subject}.`,
          detail: backup ? `Backup saved in ${shorten(backup)}` : undefined,
          undo,
        });
      return failed.length === 0;
    } catch (error) {
      setNotice({ kind: "error", text: `Unable to ${kind} ${subject}.`, detail: (error as Error).message });
      return false;
    } finally {
      setBusy(null);
      setVersion((v) => v + 1);
    }
  };

  const undo = async (backup: string) => {
    setNotice(null);
    setBusy("Undoing…");
    try {
      const { results } = await post("/api/undo", { backup });
      setNotice({ kind: "done", text: `Put back ${list.format(results.map((r) => r.name!))}, as before.` });
    } catch (error) {
      setNotice({ kind: "error", text: "Unable to undo.", detail: (error as Error).message, undo: backup });
    } finally {
      setBusy(null);
      setVersion((v) => v + 1);
      setCheckRun((n) => n + 1);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]")) return;
      const search = document.querySelector<HTMLInputElement>("input[type=search]");
      const at = document.activeElement as HTMLElement | null;
      if (e.key === "/" && !at?.matches("input[type=search], select")) {
        e.preventDefault();
        search?.focus();
      } else if (e.key === "Escape" && !(at === search && search?.value)) {
        document.querySelector<HTMLElement>(".back")?.click();
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && (at === search || at?.matches(".row, body"))) {
        const rows = [...document.querySelectorAll<HTMLElement>(".row")];
        const next = rows.indexOf(at!) + (e.key === "ArrowDown" ? 1 : -1);
        e.preventDefault();
        (next < 0 ? search : rows[next])?.focus();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const browse = (source: string) => {
    setDiscoverQuery(source);
    setView("discover");
  };

  const withSkills = scopes.data?.filter((s) => s.hasSkills && s.id !== "global") ?? [];
  const without = scopes.data?.filter((s) => !s.hasSkills) ?? [];

  return (
    <>
      <header class="top">
        <h1 aria-label="yaass" dangerouslySetInnerHTML={{ __html: logo }} />
        <nav aria-label="Views">
          <button aria-current={view === "installed" ? "page" : undefined} onClick={() => setView("installed")}>
            Installed
          </button>
          <button aria-current={view === "discover" ? "page" : undefined} onClick={() => setView("discover")}>
            Discover
          </button>
        </nav>
        <NewVersion tell={(text) => setNotice({ kind: "done", text })} />
        <p class="keys">
          <kbd>/</kbd> search <kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Esc</kbd> back
        </p>
        <label class="scope">
          <span>Manage</span>
          <select value={scope} disabled={busy !== null} onChange={(e) => setScope(e.currentTarget.value)}>
            <option value="global">Global skills</option>
            {withSkills.length > 0 && (
              <optgroup label="Projects">
                {withSkills.map((s) => (
                  <option value={s.id}>{s.name}</option>
                ))}
              </optgroup>
            )}
            {without.length > 0 && (
              <optgroup label="Projects without skills">
                {without.map((s) => (
                  <option value={s.id}>{s.name}</option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      </header>

      {view === "installed" ? (
        <Installed
          key={scope}
          scope={scope}
          project={current && current.id !== "global" ? current.name : null}
          skills={skills}
          shared={shared}
          claude={claude}
          withClaude={withClaude}
          setWithClaude={(on) => {
            localStorage.setItem("withClaude", String(on));
            setWithClaude(on);
          }}
          withGlobal={withGlobal}
          setWithGlobal={(on) => {
            localStorage.setItem("withGlobal", String(on));
            setWithGlobal(on);
          }}
          manageGlobal={() => setScope("global")}
          auditsOf={auditsOf}
          error={skillsError}
          reload={() => setVersion((v) => v + 1)}
          checks={checks}
          checkState={checkState}
          recheck={() => setCheckRun((n) => n + 1)}
          busy={busy !== null}
          act={act}
          remove={setRemoving}
          browse={browse}
          discover={() => setView("discover")}
        />
      ) : (
        <Discover
          key={discoverQuery}
          initial={discoverQuery}
          target={current && current.id !== "global" ? `in ${current.name}` : "globally"}
          installed={new Map(skills?.map((s) => [s.name, s.source]))}
          busy={busy !== null}
          act={act}
        />
      )}

      <div class="notices">
        <div role="status">
          {busy && (
            <p class="notice">
              <Spinner /> {busy}
            </p>
          )}
          {!busy && notice?.kind === "done" && <NoticeCard notice={notice} undo={undo} close={() => setNotice(null)} />}
        </div>
        <div role="alert">
          {!busy && notice?.kind === "error" && <NoticeCard notice={notice} undo={undo} close={() => setNotice(null)} />}
        </div>
      </div>

      {removing && (
        <RemoveDialog
          skills={removing}
          close={() => setRemoving(null)}
          confirm={() => {
            setRemoving(null);
            void act(
              "remove",
              removing.map((s) => s.name),
            );
          }}
        />
      )}
    </>
  );
}

function NoticeCard({ notice, undo, close }: { notice: Notice; undo: (backup: string) => void; close: () => void }) {
  return (
    <div class={`notice ${notice.kind}`}>
      <div>
        <p>{notice.text}</p>
        {notice.detail && <p class="detail">{notice.detail}</p>}
      </div>
      {notice.undo && (
        <button class="btn" onClick={() => undo(notice.undo!)}>
          Undo
        </button>
      )}
      <button class="btn quiet" onClick={close}>
        Dismiss
      </button>
    </div>
  );
}

function RemoveDialog({ skills, close, confirm }: { skills: Skill[]; close: () => void; confirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const what = skills.length === 1 ? skills[0]!.name : count(skills.length, "skill");
  const agents = [...new Set(skills.flatMap((s) => s.agents))];
  const untracked = skills.filter((s) => s.state === "untracked");
  return (
    <dialog ref={ref} onClose={close} aria-labelledby="remove-title">
      <h2 id="remove-title">Remove {what}?</h2>
      {skills.length > 1 && <p class="names">{list.format(skills.map((s) => s.name))}</p>}
      <p>
        {list.format(agents)} will no longer see {skills.length === 1 ? "it" : "them"}.
      </p>
      {untracked.length > 0 && (
        <p>
          {skills.length === 1 ? "It has" : `${list.format(untracked.map((s) => s.name))} ${untracked.length === 1 ? "has" : "have"}`}{" "}
          no known source, so the backup is the only way to get {untracked.length === 1 ? "it" : "them"} back.
        </p>
      )}
      <p>A backup is saved first.</p>
      <div class="actions">
        <button class="btn" onClick={() => ref.current?.close()}>
          Cancel
        </button>
        <button class="btn danger" onClick={confirm}>
          Remove {skills.length === 1 ? "skill" : count(skills.length, "skill")}
        </button>
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- installed

type Filter = "all" | "outdated" | "untracked" | "deleted_upstream" | "high_risk";

function Installed(props: {
  scope: string;
  project: string | null;
  skills: Skill[] | null;
  shared: { data: Skill[] | null; error: string | null };
  claude: { data: Skill[] | null; error: string | null };
  withClaude: boolean;
  setWithClaude: (on: boolean) => void;
  withGlobal: boolean;
  setWithGlobal: (on: boolean) => void;
  manageGlobal: () => void;
  auditsOf: (skill: Skill) => Audit[];
  error: string | null;
  reload: () => void;
  checks: Map<string, CheckResult>;
  checkState: { loading: boolean; error: string | null };
  recheck: () => void;
  busy: boolean;
  act: Act;
  remove: (skills: Skill[]) => void;
  browse: (source: string) => void;
  discover: () => void;
}) {
  const { skills, checks, checkState, busy, act } = props;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());

  const all = skills ? [...skills, ...(props.shared.data ?? []), ...(props.claude.data ?? [])] : [];
  const withStatus = (status: Status) => all.filter((s) => statusOf(s, checks) === status);
  const outdated = withStatus("outdated");
  const highRisk = all.filter((s) => props.auditsOf(s).some(isHighRisk));
  const open = all.find((s) => s.path === openPath) ?? null;
  const selected = all.filter((s) => ticked.has(s.path));
  const selectedOutdated = selected.filter((s) => statusOf(s, checks) === "outdated");

  const filters: { id: Filter; label: string; n: number }[] = [
    { id: "all", label: "All", n: all.length },
    { id: "outdated", label: "Updates", n: outdated.length },
    { id: "untracked", label: "Not tracked", n: withStatus("untracked").length },
    { id: "deleted_upstream", label: "Deleted upstream", n: withStatus("deleted_upstream").length },
    { id: "high_risk", label: "High risk", n: highRisk.length },
  ];
  // A filter empties itself once its last skill is updated or removed.
  const active = filters.find((f) => f.id === filter)!.n > 0 ? filter : "all";

  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = all.filter((s) => {
      const text = `${s.name} ${s.description} ${s.source ?? ""}`.toLowerCase();
      const listed = active === "all" || (active === "high_risk" ? highRisk.includes(s) : statusOf(s, checks) === active);
      return listed && words.every((w) => text.includes(w));
    });
    const bySource = new Map<string, Skill[]>();
    for (const s of shown.sort((a, b) => a.name.localeCompare(b.name))) bySource.set(s.source ?? "", [...(bySource.get(s.source ?? "") ?? []), s]);
    // What you can change here comes first, then what comes with Claude Code.
    const rank = ([source, members]: [string, Skill[]]) => {
      const from = members[0]!.shared;
      return from === "account" ? 3 : from === "plugin" ? 2 : source === "" ? 1 : 0;
    };
    return [...bySource].sort((a, b) => rank(a) - rank(b) || a[0].localeCompare(b[0]));
  }, [skills, props.shared.data, props.claude.data, checks, query, active, highRisk.length]);

  const toggle = (paths: string[], on: boolean) =>
    setTicked((old) => {
      const next = new Set(old);
      for (const p of paths) on ? next.add(p) : next.delete(p);
      return next;
    });

  const show = (path: string) => turn(path, () => setOpenPath(path));

  const updateNames = async (targets: Skill[]) => {
    if (
      await act(
        "update",
        targets.map((s) => s.name),
      )
    )
      setTicked(new Set());
  };

  return (
    <main class="split installed" data-open={open !== null} data-ticking={selected.length > 0}>
      <section class="pane list" aria-label="Installed skills">
        <div class="tools">
          <input
            type="search"
            aria-label="Filter installed skills"
            placeholder="Filter by name, source or description"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
          {props.project && (
            <label class="include">
              <input
                type="checkbox"
                checked={props.withGlobal}
                onChange={(e) => props.setWithGlobal(e.currentTarget.checked)}
              />
              Include global skills
            </label>
          )}
          {(!props.withClaude || (props.claude.data?.length ?? 0) > 0) && (
            <label class="include">
              <input
                type="checkbox"
                checked={props.withClaude}
                onChange={(e) => props.setWithClaude(e.currentTarget.checked)}
              />
              Include plugins and claude.ai
            </label>
          )}
          {filters.some((f) => f.id !== "all" && f.n > 0) && (
            <div class="filters" role="group" aria-label="Show">
              {filters
                .filter((f) => f.id === "all" || f.n > 0)
                .map((f) => (
                  <button aria-pressed={active === f.id} onClick={() => setFilter(f.id)}>
                    {f.label} <span class="n">{f.n}</span>
                  </button>
                ))}
            </div>
          )}
          {selected.length > 0 && (
            <div class="bulk" role="group" aria-label="Selected skills">
              <span>{selected.length} selected</span>
              {selectedOutdated.length > 0 && (
                <button class="btn" disabled={busy} onClick={() => updateNames(selectedOutdated)}>
                  Update {selectedOutdated.length}
                </button>
              )}
              <button class="btn danger-quiet" disabled={busy} onClick={() => props.remove(selected)}>
                Remove {selected.length}
              </button>
              <button class="btn quiet" onClick={() => setTicked(new Set())}>
                Clear
              </button>
            </div>
          )}
        </div>

        {props.error && <Problem text={props.error} retry={props.reload} />}
        {props.claude.error && <Problem text={`Unable to load the skills from plugins. ${props.claude.error}`} />}
        {props.shared.error && <Problem text={`Unable to load the global skills. ${props.shared.error}`} />}
        {!skills && !props.error && <Loading label="Loading skills" />}
        {skills?.length === 0 && (
          <div class="empty">
            <h2>This project has no skills of its own</h2>
            <p>Skills installed here are only visible to agents working in this repository. Global skills still apply.</p>
            <button class="btn" onClick={props.discover}>
              Find skills
            </button>
          </div>
        )}
        {all.length > 0 && groups.length === 0 && (
          <div class="empty">
            <p>No skills match “{query}”.</p>
            <button
              class="btn"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              Clear filter
            </button>
          </div>
        )}

        {groups.map(([source, members]) => {
          const paths = members.filter((s) => !s.shared).map((s) => s.path);
          const on = paths.filter((p) => ticked.has(p)).length;
          return (
            <section class="group" key={source}>
              <header>
                <label class="tick">
                  {paths.length > 0 && (
                    <input
                      type="checkbox"
                      aria-label={`Select all from ${source || "untracked skills"}`}
                      checked={on === paths.length}
                      ref={(el) => {
                        if (el) el.indeterminate = on > 0 && on < paths.length;
                      }}
                      onChange={(e) => toggle(paths, e.currentTarget.checked)}
                    />
                  )}
                </label>
                <h2>{source || "Not tracked"}</h2>
                {source.includes("/") && (
                  <button class="btn quiet" onClick={() => props.browse(source)} aria-label={`Browse ${source}`}>
                    Browse
                  </button>
                )}
              </header>
              <ul>
                {members.map((s) => {
                  const status = statusOf(s, checks);
                  return (
                    <li key={s.path} data-current={s.path === openPath}>
                      <label class={`tick swatch ${cloth(s.source)}`}>
                        {!s.shared && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${s.name}`}
                            checked={ticked.has(s.path)}
                            onChange={(e) => toggle([s.path], e.currentTarget.checked)}
                          />
                        )}
                      </label>
                      <button
                        class="row"
                        data-path={s.path}
                        aria-current={s.path === openPath ? "true" : undefined}
                        onClick={() => show(s.path)}
                      >
                        <span class="name">{s.name}</span>
                        <span class="statuses">
                          {s.claude !== "on" && <span class="status">{s.claude === "off" ? "Off" : "Manual"}</span>}
                          {STATUS[status].short && status !== "untracked" && (
                            <span class={`status ${status}`}>{STATUS[status].short}</span>
                          )}
                        </span>
                        <span class="tokens" title={words(s.tokens)}>
                          {short(s.tokens)}
                        </span>
                        <span class="about">{s.description || "No description"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </section>

      <section class="pane detail" aria-label={open ? open.name : "Overview"}>
        {open ? (
          <SkillDetail
            key={open.path}
            skill={open}
            scope={open.shared === "global" ? "global" : props.scope}
            status={statusOf(open, checks)}
            reason={checks.get(open.name)?.reason ?? null}
            busy={busy}
            update={() => updateNames([open])}
            remove={() => props.remove([open])}
            manageGlobal={props.manageGlobal}
            audits={props.auditsOf(open)}
            back={() => turn(open.path, () => setOpenPath(null))}
          />
        ) : (
          all.length > 0 && (
            <Overview
              title={props.project ? `${count(all.length, "skill")} in ${props.project}` : count(all.length, "global skill")}
              project={props.project ? shorten(props.scope) : null}
              skills={all}
              shelf={groups}
              open={show}
              outdated={outdated}
              untracked={withStatus("untracked").length}
              deleted={withStatus("deleted_upstream").length}
              highRisk={highRisk.length}
              failed={withStatus("unknown").length}
              checkState={checkState}
              recheck={props.recheck}
              busy={busy}
              update={() => updateNames(outdated)}
              show={setFilter}
            />
          )
        )}
      </section>
    </main>
  );
}

function Overview(props: {
  title: string;
  project: string | null;
  skills: Skill[];
  shelf: [string, Skill[]][];
  open: (path: string) => void;
  outdated: Skill[];
  untracked: number;
  deleted: number;
  highRisk: number;
  failed: number;
  checkState: { loading: boolean; error: string | null };
  recheck: () => void;
  busy: boolean;
  update: () => void;
  show: (filter: Filter) => void;
}) {
  const { outdated, checkState } = props;
  const agents = [...new Set(props.skills.flatMap((s) => s.agents))].sort();
  const from = (kind: Skill["shared"]) => props.skills.filter((s) => s.shared === kind).length;
  const own = from(undefined);
  const included = [
    from("global") > 0 && count(from("global"), "global skill"),
    from("plugin") > 0 && `${from("plugin")} from plugins`,
    from("account") > 0 && `${from("account")} from claude.ai`,
  ].filter((text) => text !== false);
  const sum = (skills: Skill[]) => skills.reduce((n, s) => n + s.tokens, 0);
  const longest = Math.max(1, ...props.skills.map((s) => s.tokens));
  const total = sum(props.skills);
  const always = props.skills.reduce((n, s) => n + s.always, 0);
  const shown = sum(props.shelf.flatMap(([, members]) => members)); // the shelf follows the filter
  const [hovered, setHovered] = useState<Skill | null>(null);
  return (
    <div class="overview">
      <header>
        <div>
          <h2>{props.title}</h2>
          <p class="lede">
            Used by {list.format(agents)}.{included.length > 0 && ` Includes ${list.format(included)}.`}
          </p>
        </div>
        {own > 0 && !checkState.loading && !checkState.error && (
          <div class="actions">
            <button class="btn" disabled={props.busy} onClick={props.recheck}>
              Check again
            </button>
            {outdated.length > 0 && (
              <button class="btn update" disabled={props.busy} onClick={props.update}>
                Update {count(outdated.length, "skill")}
              </button>
            )}
          </div>
        )}
      </header>
      {own === 0 ? null : checkState.loading ? (
        <Loading label="Checking for updates" />
      ) : checkState.error ? (
        <Problem text={`Unable to check for updates. ${checkState.error}`} retry={props.recheck} />
      ) : (
        <p>
          {outdated.length > 0
            ? "Updating replaces any edits you made to those files. The current versions are backed up first."
            : included.length === 0
              ? "Everything is up to date."
              : props.project
                ? "This project’s own skills are up to date."
                : "The skills you installed are up to date."}
          {props.failed > 0 && ` ${count(props.failed, "skill")} could not be checked.`}
        </p>
      )}

      <div class="figures">
        <h3>
          <b>
            {short(always)}
            <sup>{percent.format(always / CONTEXT_WINDOW)}</sup>
          </b>
          tokens in every session
        </h3>
        <h3>
          <b>
            {short(total)}
            <sup>{percent.format(total / CONTEXT_WINDOW)}</sup>
          </b>
          tokens if all are opened
        </h3>
        {props.highRisk > 0 && (
          <h3 class="risky">
            <b>{props.highRisk}</b>
            <button onClick={() => props.show("high_risk")}>rated high risk</button>
          </h3>
        )}
      </div>

      {/* The list beside it has the same skills in words, so keyboards and screen readers skip the picture. */}
      <div class="shelf" aria-hidden="true">
        {props.shelf.map(([source, members]) =>
          members.map((s, i) => {
            const size = spineSize(s, longest);
            return (
              <button
                key={s.path}
                tabIndex={-1}
                data-path={s.path}
                class={`spine ${cloth(source)} ${i === 0 ? "first" : ""} ${outdated.includes(s) ? "outdated" : ""}`}
                style={size.spine}
                onClick={() => props.open(s.path)}
                onMouseEnter={() => setHovered(s)}
                onMouseLeave={() => setHovered(null)}
              >
                <span style={size.name}>{s.name}</span>
              </button>
            );
          }),
        )}
        <div class="used" data-hovering={hovered !== null}>
          {props.shelf.map(([source, members]) =>
            members.map((s) => (
              <i
                key={s.path}
                class={`${cloth(source)} ${s.path === hovered?.path ? "on" : ""}`}
                style={{ width: `${(s.tokens / CONTEXT_WINDOW) * 100}%` }}
              />
            )),
          )}
        </div>
      </div>
      <p class="window">
        <span>
          {hovered
            ? `${hovered.name}: ${short(hovered.tokens)} tokens, ${percent.format(hovered.tokens / CONTEXT_WINDOW)} of the window`
            : `${short(shown)} tokens if an agent opens them all${shown > CONTEXT_WINDOW ? ", more than fits" : ""}`}
        </span>
        <span>{short(CONTEXT_WINDOW)} context window</span>
      </p>
      <p class="key">
        Colour shows the source. The taller and thicker the spine, the longer the instructions. A ribbon means an update.
      </p>
      <p class="key">
        Percentages are of a {short(CONTEXT_WINDOW)} context window. In every session, Claude Code loads at most the names and
        descriptions, to know when to open a skill.
        {props.highRisk > 0 && " High risk is the rating of a security scanner on skills.sh, not proof of anything bad."}
      </p>

      <div class="facts">
        {props.deleted > 0 && (
          <section>
            <h3>{props.deleted} deleted upstream</h3>
            <p>Their authors removed them from the source. They still work, but won’t get updates.</p>
            <button class="btn" onClick={() => props.show("deleted_upstream")}>
              Show deleted upstream
            </button>
          </section>
        )}
        {props.untracked > 0 && (
          <section>
            <h3>{props.untracked} not tracked</h3>
            <p>Added by hand or by another tool. You can read and remove them here, but not update them.</p>
            <button class="btn" onClick={() => props.show("untracked")}>
              Show not tracked
            </button>
          </section>
        )}
        {props.project && (
          <section>
            <h3>Changes land in the repository</h3>
            <p>
              Installing, updating and removing edits files in <code>{props.project}</code>. Commit them there when you’re
              done.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

function Cover(props: { name: string; class: string; about?: string | null; back: string; onBack: () => void }) {
  return (
    <header class={`cover ${props.class}`}>
      <button class="back" onClick={props.onBack}>
        {props.back}
      </button>
      <h2>{props.name}</h2>
      <p>{props.about}</p>
    </header>
  );
}

function SkillDetail(props: {
  skill: Skill;
  scope: string;
  status: Status;
  reason: string | null;
  busy: boolean;
  update: () => void;
  remove: () => void;
  manageGlobal: () => void;
  audits: Audit[];
  back: () => void;
}) {
  const { skill, status } = props;
  /** What to show instead of the instructions: one of its files, or what an update changes. */
  const [instead, setInstead] = useState<{ file: string } | "changes" | null>(null);
  const reading = useRef<HTMLElement>(null);
  const showInstead = (what: typeof instead) => {
    setInstead(what);
    reading.current?.scrollIntoView({ block: "start" });
  };
  const doc = useLoad(
    (signal) => get<SkillDoc>("/api/skill", { scope: props.scope, path: skill.path }, signal),
    [skill.path, skill.updatedAt],
  );
  return (
    <article>
      <Cover
        name={skill.name}
        class={`${cloth(skill.source)} ${status === "outdated" ? "outdated" : ""}`}
        about={skill.description || "This skill has no description, so agents can’t tell when to use it."}
        back="Back to shelf"
        onBack={props.back}
      />
      <div class="actions">
        {status === "outdated" && (
          <>
            <button class="btn update" disabled={props.busy} onClick={props.update}>
              Update skill
            </button>
            <button class="btn" onClick={() => showInstead("changes")}>
              See what changes
            </button>
          </>
        )}
        {skill.shared === "global" && (
          <button class="btn" disabled={props.busy} onClick={props.manageGlobal}>
            Go to Global skills
          </button>
        )}
        {!skill.shared && (
          <button class="btn danger-quiet" disabled={props.busy} onClick={props.remove}>
            Remove skill
          </button>
        )}
      </div>
      <dl>
        <dt>Status</dt>
        <dd>
          {STATUS[status].long}
          {status === "unknown" && props.reason ? ` ${props.reason}` : ""}
        </dd>
        {skill.source && (
          <>
            <dt>Source</dt>
            <dd>{skill.sourceUrl ? <External href={skill.sourceUrl}>{skill.source}</External> : skill.source}</dd>
          </>
        )}
        <dt>Length</dt>
        <dd>{words(skill.tokens)}</dd>
        {skill.claude !== "on" && (
          <>
            <dt>Claude Code</dt>
            <dd>
              {skill.claude === "off"
                ? "Switched off, so Claude Code doesn’t load it. Other agents still do. Type /skills there to change that."
                : "Not listed to the agent. It only runs when you type its name."}
            </dd>
          </>
        )}
        {skill.state !== "untracked" && (
          <>
            <dt>Security</dt>
            <Security audits={props.audits} />
          </>
        )}
        <dt>Used by</dt>
        <dd>{list.format(skill.agents)}</dd>
        {skill.installedAt && (
          <>
            <dt>Installed</dt>
            <dd>{date.format(new Date(skill.installedAt))}</dd>
          </>
        )}
        {skill.updatedAt && skill.updatedAt !== skill.installedAt && (
          <>
            <dt>Updated</dt>
            <dd>{date.format(new Date(skill.updatedAt))}</dd>
          </>
        )}
        <dt>Folder</dt>
        <dd>
          <code>{shorten(skill.path)}</code>
        </dd>
        {doc.data && doc.data.files.length > 0 && (
          <>
            <dt>Other files</dt>
            <dd>
              <Files files={doc.data.files} open={(file) => showInstead({ file })} />
            </dd>
          </>
        )}
      </dl>
      <section class="doc" ref={reading} aria-label={instead ? "Details" : "Instructions"}>
        {instead && (
          <header>
            <h3>{instead === "changes" ? "What the update changes" : <code>{instead.file}</code>}</h3>
            <button class="btn" onClick={() => showInstead(null)}>
              Back to instructions
            </button>
          </header>
        )}
        {instead === "changes" ? (
          <Changes scope={props.scope} skill={skill} />
        ) : instead ? (
          <FileText key={instead.file} scope={props.scope} path={skill.path} file={instead.file} />
        ) : (
          <>
            {doc.loading && <Loading label="Loading instructions" />}
            {doc.error && <Problem text={doc.error} />}
            {doc.data && <Markdown html={doc.data.html} />}
          </>
        )}
      </section>
    </article>
  );
}

const KINDS: { kind: SkillFile["kind"]; title: string; about: string }[] = [
  { kind: "read", title: "Read when needed", about: "An agent opens these only if the task calls for it." },
  { kind: "run", title: "Scripts and programs", about: "Usually run, not read, so only their output takes up context." },
  { kind: "other", title: "Data and the rest", about: "For the scripts, or to copy from. Rarely read in full." },
];

function Files({ files, open }: { files: SkillFile[]; open: (file: string) => void }) {
  const groups = KINDS.map((k) => ({ ...k, files: files.filter((f) => f.kind === k.kind) })).filter((g) => g.files.length > 0);
  const toRead = groups.find((g) => g.kind === "read")?.files.reduce((n, f) => n + f.tokens, 0) ?? 0;
  return (
    <details>
      <summary>
        {count(files.length, "file")}
        {toRead > 0 && `, with up to ${short(toRead)} more tokens to read when needed`}
      </summary>
      {groups.map((g) => (
        <section class="files">
          <h3>
            {g.title} <span class="n">{g.files.length}</span>
          </h3>
          <p>{g.about}</p>
          <ul>
            {g.files.map((f) => (
              <li>
                {f.binary ? (
                  <code>{f.path}</code>
                ) : (
                  <button onClick={() => open(f.path)}>
                    <code>{f.path}</code>
                  </button>
                )}
                <span>{g.kind === "read" ? `${short(f.tokens)} tokens` : size.format(f.bytes)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}

function FileText(props: { scope: string; path: string; file: string }) {
  const text = useLoad((signal) => get<FileDoc>("/api/file", props, signal), []);
  return (
    <>
      {text.loading && <Loading label="Loading the file" />}
      {text.error && <Problem text={text.error} />}
      {text.data && <Markdown html={text.data.html} />}
      {text.data?.cut && <p class="note">This file is long, so only the beginning is shown.</p>}
    </>
  );
}

function Diff({ lines }: { lines: DiffLine[] }) {
  return (
    <div class="diff">
      {lines.map((line) => {
        if (line.kind === "gap") return <p>{count(line.skipped, "unchanged line")}</p>;
        const text = line.parts.map((part) => (part.changed ? <mark>{part.text}</mark> : part.text));
        return line.kind === "added" ? <ins>{text}</ins> : line.kind === "removed" ? <del>{text}</del> : <div>{text}</div>;
      })}
    </div>
  );
}

/** Draws the lines only once opened: an update can touch a hundred files. */
function ChangedFile({ change: c, ...props }: { change: FileChange; open: boolean }) {
  const [open, setOpen] = useState(props.open);
  return (
    <details class="change" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <code>{c.path}</code>{" "}
        {c.change !== "changed" && <span class="status">{c.change === "added" ? "New file" : "Removed"}</span>}{" "}
        {c.added > 0 && <span class="plus">+{c.added}</span>} {c.removed > 0 && <span class="minus">−{c.removed}</span>}
      </summary>
      {open && (c.lines ? <Diff lines={c.lines} /> : <p class="note">There is no text to compare.</p>)}
      {open && c.cut && <p class="note">This file is long, so only the beginning is shown.</p>}
    </details>
  );
}

function Changes({ scope, skill }: { scope: string; skill: Skill }) {
  const changes = useLoad(
    (signal) => get<FileChange[]>("/api/changes", { scope, path: skill.path }, signal),
    [skill.path, skill.updatedAt],
  );
  return (
    <>
      {changes.loading && <Loading label="Fetching the new version to compare" />}
      {changes.error && <Problem text={changes.error} />}
      {changes.data && (
        <p class="note">
          {changes.data.length > 0
            ? `${count(changes.data.length, "file")} would change. Red goes away, including any edits of yours. Green is new.`
            : "The files stay the same. Updating only renews the record of which version you have."}
        </p>
      )}
      {changes.data?.map((c) => (
        <ChangedFile key={c.path} change={c} open={c.path === "SKILL.md" || changes.data!.length <= 5} />
      ))}
    </>
  );
}

// ---------------------------------------------------------------- discover

function Discover(props: { initial: string; target: string; installed: Map<string, string | null>; busy: boolean; act: Act }) {
  const [text, setText] = useState(props.initial);
  const [submitted, setSubmitted] = useState(props.initial.trim());
  const [open, setOpen] = useState<FoundSkill | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const repository = isRepository(submitted);

  useEffect(() => input.current?.focus(), []);

  // Search as you type. Opening a repository clones it, so that waits for Enter or the button.
  useEffect(() => {
    const value = text.trim();
    if (isRepository(value)) return;
    const timer = setTimeout(() => setSubmitted(value.length >= 2 ? value : ""), 300);
    return () => clearTimeout(timer);
  }, [text]);

  const results = useLoad(
    submitted
      ? (signal) =>
          repository
            ? get<FoundSkill[]>("/api/repository", { source: submitted }, signal)
            : get<FoundSkill[]>("/api/search", { q: submitted }, signal)
      : null,
    [submitted],
  );

  useEffect(() => {
    setOpen(null);
    setTicked(new Set());
  }, [submitted]);

  const pending = isRepository(text.trim()) && text.trim() !== submitted;
  const chosen = results.data?.filter((r) => ticked.has(r.name)) ?? [];

  return (
    <main class="split" data-open={open !== null}>
      <section class="pane list" aria-label="Find skills">
        <form
          class="tools"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(text.trim());
          }}
        >
          <label for="find">Search skills.sh, or enter a repository</label>
          <div class="find">
            <input
              id="find"
              ref={input}
              type="search"
              autocomplete="off"
              spellcheck={false}
              placeholder="react, or vercel-labs/agent-skills"
              value={text}
              onInput={(e) => setText(e.currentTarget.value)}
            />
            {pending && <button class="btn primary">List skills</button>}
          </div>
          {chosen.length > 0 && (
            <div class="bulk" role="group" aria-label="Selected skills">
              <button
                type="button"
                class="btn primary"
                disabled={props.busy}
                onClick={async () => {
                  const names = chosen.map((c) => c.name);
                  if (await props.act("install", names, submitted)) setTicked(new Set());
                }}
              >
                Install {count(chosen.length, "skill")} {props.target}
              </button>
              <button type="button" class="btn quiet" onClick={() => setTicked(new Set())}>
                Clear
              </button>
            </div>
          )}
        </form>

        {results.loading && <Loading label={repository ? `Opening ${submitted}` : "Searching"} />}
        {results.error && <Problem text={results.error} />}
        {results.data?.length === 0 && (
          <div class="empty">
            <p>No skills found for “{submitted}”. Try a broader word, or enter a repository.</p>
          </div>
        )}
        {results.data && results.data.length > 0 && (
          <ul class="results">
            {results.data.map((r) => {
              const here = props.installed.has(r.name);
              const current = open?.name === r.name && open.source === r.source;
              return (
                <li key={`${r.source}/${r.name}`} data-current={current}>
                  {here && <span class={`tick swatch ${cloth(props.installed.get(r.name))}`} />}
                  {repository && !here && (
                    <label class="tick">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.name}`}
                        checked={ticked.has(r.name)}
                        onChange={(e) => {
                          const next = new Set(ticked);
                          e.currentTarget.checked ? next.add(r.name) : next.delete(r.name);
                          setTicked(next);
                        }}
                      />
                    </label>
                  )}
                  <button class="row" aria-current={current ? "true" : undefined} onClick={() => setOpen(r)}>
                    <span class="name">{r.name}</span>
                    {here ? (
                      <span class="status">Installed</span>
                    ) : (
                      r.installs !== null && <span class="status">{compact.format(r.installs)} installs</span>
                    )}
                    <span class="about">{r.description ?? r.source}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section class="pane detail" aria-label={open ? open.name : "Preview"}>
        {open ? (
          <PreviewDetail
            key={`${open.source}/${open.name}`}
            found={open}
            target={props.target}
            here={props.installed.has(open.name)}
            class={cloth(props.installed.get(open.name))}
            busy={props.busy}
            install={() => props.act("install", [open.name], open.source)}
            back={() => setOpen(null)}
          />
        ) : (
          <div class="overview">
            <h2>Read it before you install it</h2>
            <p class="lede">
              A skill is a set of instructions your agents follow, and it can tell them to run commands. Choose a result to
              read the whole thing and see its security scans.
            </p>
          </div>
        )}
      </section>
    </main>
  );
}

function PreviewDetail(props: {
  found: FoundSkill;
  target: string;
  here: boolean;
  class: string;
  busy: boolean;
  install: () => void;
  back: () => void;
}) {
  const { found } = props;
  const preview = useLoad(
    (signal) => get<Preview>("/api/preview", { source: found.source, name: found.name }, signal),
    [found.source, found.name],
  );
  const slug = /^[\w.-]+\/[\w.-]+$/.test(found.source) ? found.source : null;
  return (
    <article>
      <Cover
        name={found.name}
        class={props.class}
        about={preview.data?.description || found.description}
        back="Back to results"
        onBack={props.back}
      />
      <div class="actions">
        {props.here ? (
          <p class="installed-note">A skill with this name is already installed.</p>
        ) : (
          <button class="btn primary" disabled={props.busy} onClick={props.install}>
            Install {props.target}
          </button>
        )}
      </div>
      <dl>
        <dt>Source</dt>
        <dd>{slug ? <External href={`https://github.com/${slug}`}>{slug}</External> : found.source}</dd>
        {slug && (
          <>
            <dt>Listing</dt>
            <dd>
              <External href={`https://skills.sh/${slug}/${found.name}`}>View on skills.sh</External>
            </dd>
          </>
        )}
        {preview.data && (
          <>
            <dt>Length</dt>
            <dd>{words(preview.data.tokens)}</dd>
            <dt>Security</dt>
            <Security audits={preview.data.audits} />
          </>
        )}
      </dl>
      <section class="doc" aria-label="Instructions">
        {preview.loading && <Loading label="Fetching the instructions" />}
        {preview.error && <Problem text={preview.error} />}
        {preview.data && <Markdown html={preview.data.html} />}
      </section>
    </article>
  );
}

render(<App />, document.getElementById("app")!);
