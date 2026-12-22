<h1><img src="src/web/logo.svg" alt="yaass" height="130"></h1>

**Yet another AI skill shelf.** Yes, another one. See, update and read the skills your coding agents use, on a local page
instead of in the terminal.

https://github.com/user-attachments/assets/a53b1e5e-97af-4cf4-998c-34eac081c19a

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/shelf-dark.webp">
  <img src="docs/shelf-light.webp" alt="24 installed skills listed on the left, and drawn as coloured book spines on two shelves on the right. Above the shelves: 2.3k tokens in every session, 92.9k if all are opened, and 10 rated high risk. Yellow ribbons mark the ones with an update." width="100%">
</picture>

Skills are folders of instructions that agents such as Claude Code and Codex follow. They pile up, they change, and few
people read them. This app puts them on a shelf:

- **Colour** is the repository a skill came from.
- **Height and thickness** are how long it is, so how much your agent has to read.
- **The board** is a 200k-token context window. Its coloured part is what your skills would fill if an agent opened them all.
- **A yellow ribbon** means there is an update.

The numbers above the shelf say what that costs you: the tokens in every session, for names and descriptions alone, and the
tokens if every skill is opened.

It runs the [`skills`](https://github.com/vercel-labs/skills) CLI underneath and uses its files, so you can switch between
this page and `bunx skills` at any time.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/7KiLL/yaass/HEAD/install.sh | sh
yaass
```

This opens http://localhost:4747. `Ctrl+C` in the terminal stops it.

It runs on Linux and macOS and needs `git`. The [script](install.sh) also installs [Bun](https://bun.sh) if you don't have
it. With Bun 1.4.3 or newer you can skip the script:

```sh
bun install -g github:7KiLL/yaass
```

To uninstall, run `bun remove -g yaass`. Your skills stay where they are.

## What you can do

**Look after what you have.** Read a skill in full, see where it came from and which agents use it. Update or remove one,
several or everything from one source. Switch between your global skills and those of a project with the menu at the top.
**See what changes** compares your copy with the new version before you update.

![What an update to a skill changes: removed lines in red, new lines in green, and the changed words marked](docs/changes.webp)

A project also shows the global skills, because its agents see them too. Turn that off with “Include global skills”.
Skills from Claude Code plugins and from your claude.ai account are shown too, to read but not to change. Skills that you
switched off in Claude Code are marked “Off”.

![The page of one skill: a pink cover with its name, buttons to update it, see what changes or remove it, its source, length and security scans, and its full instructions](docs/skill.webp)

**Know what is in it.** Next to its instructions, a skill can have files that an agent reads when needed, scripts that it
runs, and data. The app lists them apart, because only the first kind costs tokens to read. It also shows the security
scans of what you installed. For that it sends the names of skills from public GitHub repositories to skills.sh, and never
those from private ones.

**Read before you install.** Search [skills.sh](https://skills.sh) or enter a repository, and read the instructions and
the security scan results before anything is installed.

![Search results for "testing" on the left. On the right, a skill that isn't installed yet, with its scan results and instructions](docs/discover.webp)

**Stay on the keyboard.** `/` searches, `↑` `↓` move through the list, `Enter` opens and `Esc` goes back.

## Backups

The CLI deletes for good, and its global updates overwrite your edits without asking. So before every update, removal and
reinstall, the app copies the skill to `~/.local/share/yaass/backups/<time>/`.

After an update or a removal, **Undo** puts back the files, the links from each agent and the entry in the lock file. For an
older backup, copy its folder back to `~/.agents/skills/` or `~/.claude/skills/`. Old backups are never deleted.

## Updates to the app

The app looks for a new release when it starts and every six hours after that. It installs one in the background, then the
page shows a **Restart** button. `yaass upgrade` does the same by hand.

## Options

| Option | What it does |
|---|---|
| `--no-open` | Start without opening a browser |
| `PORT` | Port to listen on, `4747` by default |
| `YAASS_PROJECTS` | Folder whose git repositories appear in the menu, `~/code` by default |
| `YAASS_NO_UPDATE=1` | Say when there is a new version, but don't install it |
| `DISABLE_TELEMETRY=1` | Turn off the usage statistics of the `skills` CLI |

The ones in capitals are environment variables: `PORT=5000 yaass`.

## What leaves your computer

The page is served on `127.0.0.1` only, and refuses requests from other websites. The app has no account and no analytics of
its own. It does contact:

- **GitHub**, or wherever a skill lives, to check for updates and to fetch skills.
- **skills.sh**, with what you type in the search field and the name of a skill you preview, to get results and scans.
  Also with the names of your installed skills that come from public GitHub repositories, to get their scans.
- **skills.sh** again, from the `skills` CLI, which sends
  [anonymous usage statistics](https://github.com/vercel-labs/skills#telemetry) unless you turn them off.

## Vibe coded

I built this with Claude Code. I decided what it should do and how it should look, and it wrote the code.

Since the app deletes and overwrites files, it saves a backup first, and the tests check that for removals. Installing and
updating skills have only been tried by hand so far. If something goes wrong, please open an issue.

## Development

```sh
./try.sh             # try it with sample skills in a temporary home folder
bun install
bun dev              # restarts on change
bun test             # uses a throwaway home folder, never your skills
bun run check        # types
bun run build        # optional: one file for a machine without Bun, about 85 MB
```

| File | What it does |
|---|---|
| `src/skills.ts` | Runs the CLI and adds what it lacks: descriptions, previews, search, backups |
| `src/server.ts` | Serves the page and its API |
| `src/upgrade.ts` | Finds, installs and restarts into new versions of the app |
| `src/web/` | The page: Preact and one stylesheet |
| [`DESIGN.md`](DESIGN.md) | Why it looks this way |

The version of the `skills` CLI is pinned, because `src/skills.ts` depends on its output. After raising it, run the tests and
try one install and one update by hand.

To release, set `version` in `package.json`, commit, and push a tag with the same number, such as `v0.1.0`. Every installed
copy then updates itself to it, so try the version first.

## License

[MIT](LICENSE)
