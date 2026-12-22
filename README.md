<h1><img src="src/web/logo.svg" alt="yaass" height="130"></h1>

**Yet another AI skill shelf.** Yes, another one. See, read, and update the skills that your coding agents use. yaass
shows them on a local web page, not in the terminal.

https://github.com/user-attachments/assets/a53b1e5e-97af-4cf4-998c-34eac081c19a

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/shelf-dark.webp">
  <img src="docs/shelf-light.webp" alt="A list of 24 installed skills on the left. On the right, the same skills are colored book spines on two shelves. Above the shelves: 2.3k tokens in every session, 92.9k if all are opened, and 10 rated high risk. A yellow ribbon marks each skill that has an update." width="100%">
</picture>

A skill is a folder of instructions for an agent, such as Claude Code or Codex. Skills accumulate and change, and few
people read them. yaass puts them on a shelf:

- **Color** shows the repository that a skill came from.
- **Height and thickness** show the length of a skill. Your agent must read more text when a skill is longer.
- **The board** shows a context window of 200,000 tokens. The context window is the text that an agent can hold at one time.
  The colored part shows how much of it your skills fill if an agent opens all of them.
- **A yellow ribbon** shows that a skill has an update.

The numbers above the shelf show what your skills cost:

- **Tokens in every session** counts only the names and the descriptions.
- **Tokens if all are opened** counts the full instructions of every skill.

yaass runs the [`skills`](https://github.com/vercel-labs/skills) CLI and uses the same files. You can use yaass and
`bunx skills` on the same skills at any time.

## Install

yaass runs on Linux and macOS. It needs `git`.

1. Run the install script:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/7KiLL/yaass/HEAD/install.sh | sh
   ```

2. Start yaass:

   ```sh
   yaass
   ```

yaass opens http://localhost:4747 in your browser. To stop yaass, press `Ctrl+C` in the terminal.

yaass also needs [Bun](https://bun.sh). If you do not have Bun, the [script](install.sh) installs it. If you have Bun 1.4.3
or newer, you can use this command instead of the script:

```sh
bun install -g github:7KiLL/yaass
```

To uninstall yaass, run `bun remove -g yaass`. This command does not remove your skills.

## What you can do

### Manage your skills

- Read the full instructions of a skill. See its source and the agents that use it.
- Update or remove one skill, several skills, or all skills from one source.
- Select **See what changes** before you update. yaass compares your copy with the new version.
- Use the menu at the top to change between your global skills and the skills of a project.

![The changes in an update to a skill. Removed lines are red, new lines are green, and the changed words have a mark.](docs/changes.webp)

The page of a project also shows your global skills, because the agents in that project use them too. To hide them, clear
**Include global skills**.

yaass also shows skills from Claude Code plugins and from your claude.ai account. You can read these skills, but you cannot
change them in yaass. The label **Off** marks a skill that you turned off in Claude Code.

![The page of one skill. A pink cover shows its name. Below the cover are the buttons to update it, see what changes, or remove it. Then come its source, length, security scans, and full instructions.](docs/skill.webp)

### See what a skill contains

A skill can contain more than its instructions. yaass lists these files in separate groups:

- Files that an agent reads when it needs them. Only these files cost tokens to read.
- Scripts that an agent runs.
- Data.

yaass also shows the security scans of your installed skills. To get the scans, yaass sends the names of skills from public
GitHub repositories to skills.sh. It never sends the names of skills from private repositories.

### Read a skill before you install it

1. Search [skills.sh](https://skills.sh), or enter a repository.
2. Read the instructions and the results of the security scans.
3. Install the skill if you want it.

![Search results for "testing" on the left. On the right is a skill that is not installed, with its scan results and instructions.](docs/discover.webp)

### Use the keyboard

| Key | What it does |
|---|---|
| `/` | Search |
| `↑` `↓` | Move through the list |
| `Enter` | Open a skill |
| `Esc` | Go back |

## Backups

The `skills` CLI deletes files permanently. Its global updates overwrite your edits and do not ask first. For this reason,
yaass saves a backup before every update, removal, and reinstall. The backup goes to
`~/.local/share/yaass/backups/<time>/`.

After an update or a removal, you can select **Undo**. **Undo** restores the files, the links from each agent, and the entry
in the lock file.

To restore an older backup, copy its skill folder to `~/.agents/skills/` or `~/.claude/skills/`.

yaass never deletes old backups.

## Updates to yaass

yaass looks for a new release when it starts, and then every six hours. It installs the new release in the background. Then
the page shows a **Restart** button. Select **Restart** to use the new release.

To update yaass manually, run `yaass upgrade`.

## Options

| Option | What it does |
|---|---|
| `--no-open` | Starts yaass but does not open a browser |
| `PORT` | Sets the port. The default is `4747` |
| `YAASS_PROJECTS` | Sets the folder that contains your git repositories. The menu shows these repositories. The default is `~/code` |
| `YAASS_NO_UPDATE=1` | Tells you about a new release but does not install it |
| `DISABLE_TELEMETRY=1` | Turns off the usage statistics of the `skills` CLI |

The options in capital letters are environment variables. For example: `PORT=5000 yaass`.

## What leaves your computer

Only your computer can open the page, because yaass listens on `127.0.0.1`. yaass refuses requests from other websites. It
has no accounts and no analytics of its own.

yaass connects to these services:

- **GitHub**, or the other host of a skill. yaass looks for updates there and downloads skills.
- **skills.sh**, for search results and security scans. yaass sends three things:
  - The text that you type in the search field.
  - The name of each skill that you preview.
  - The names of your installed skills that come from public GitHub repositories.
- **skills.sh**, for the usage statistics of the `skills` CLI. The CLI sends
  [anonymous usage statistics](https://github.com/vercel-labs/skills#telemetry) unless you turn them off.

## Vibe coded

I built yaass with Claude Code. I decided what it does and how it looks. Claude Code wrote the code.

yaass deletes and overwrites files, so it saves a backup first. The automated tests cover the backup for a removal, but not
for an update. I tested the installation and the update of skills only by hand. If you find a problem, please open an issue.

## Development

```sh
./try.sh             # starts yaass with sample skills in a temporary home folder
bun install          # installs the dependencies
bun dev              # starts yaass, and restarts it when a file changes
bun test             # runs the tests in a temporary home folder, never on your skills
bun run check        # checks the types
bun run build        # optional: builds one file of about 85 MB for a computer without Bun
```

| File | What it does |
|---|---|
| `src/skills.ts` | Runs the `skills` CLI and adds descriptions, previews, search, and backups |
| `src/server.ts` | Serves the page and its API |
| `src/upgrade.ts` | Finds and installs new releases of yaass, and restarts yaass |
| `src/web/` | Contains the page: Preact and one stylesheet |
| [`DESIGN.md`](DESIGN.md) | Explains why yaass looks the way it does |

### Update the `skills` CLI

`src/skills.ts` depends on the output of the `skills` CLI, so `package.json` pins one version of the CLI. After you change
this version:

1. Run the tests.
2. Install one skill by hand.
3. Update one skill by hand.

### Release a new version

Test the new version before you release it. Installed copies of yaass update themselves to each new release.

1. Set `version` in `package.json`.
2. Commit the change and push it.
3. Push a tag with the same number, such as `v0.1.0`.

## License

[MIT](LICENSE)
