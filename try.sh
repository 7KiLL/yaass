#!/bin/sh
# Tries yaass with sample skills in a temporary home folder. Your own skills are never touched: ./try.sh
set -eu
cd "$(dirname "$0")"

command -v git >/dev/null || { echo "git is needed. Install it and run this again." >&2; exit 1; }
# The first Bun on PATH may be an old one, so take the first that is new enough. execPath is the real file, because a
# version manager's shim looks in HOME, and that changes below.
bun=
IFS=:
for dir in $PATH; do
  [ -x "$dir/bun" ] || continue
  bun=$("$dir/bun" -e 'if (Bun.semver.order(Bun.version, "1.4.3") >= 0) console.log(process.execPath)')
  [ -z "$bun" ] || break
done
unset IFS
[ -n "$bun" ] || { echo "Bun 1.4.3 or newer is needed. Get it from https://bun.sh and run this again." >&2; exit 1; }
port=${PORT:-4748}

echo "Installing what the app needs"
"$bun" install --frozen-lockfile >/dev/null

home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
trap 'exit 0' INT TERM
# These could point back to your real home folder.
unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME YAASS_PROJECTS
export HOME="$home" PORT="$port" DISABLE_TELEMETRY=1 YAASS_NO_UPDATE=1

echo "Adding sample skills"
sample="$home/.claude/skills/hello-yaass"
mkdir -p "$sample" "$home/.codex"
git init -q "$home/code/sample-project"
cat >"$sample/SKILL.md" <<'EOF'
---
name: hello-yaass
description: A sample skill. Use when someone wants to be greeted with far too much enthusiasm.
---

# Hello, yaass

1. Greet the person by name.
2. Add at least two extra letters to the word "yas".
3. Say one nice thing about their code, and mean it.
EOF
"$bun" node_modules/skills/bin/cli.mjs add anthropics/skills -g -y -s pdf -s frontend-design -s skill-creator >/dev/null 2>&1 ||
  echo "Unable to fetch the sample skills from GitHub, so you only get hello-yaass."
# Makes one skill look out of date, so there is an update to try.
"$bun" -e '
  const file = Bun.file(process.env.HOME + "/.agents/.skill-lock.json");
  if (await file.exists()) {
    const lock = await file.json();
    if (lock.skills["frontend-design"]) lock.skills["frontend-design"].skillFolderHash = "0".repeat(40);
    await Bun.write(file, JSON.stringify(lock));
  }'

cat <<EOF

Open http://localhost:$port and try this:

  1. Click a spine on the shelf to read that skill. Esc goes back.
  2. Open frontend-design, the one with the yellow ribbon, and update it.
  3. Open hello-yaass and remove it. The message says where the backup is.
  4. Go to Discover, search for "testing", read a skill and install it.
  5. Switch to sample-project in the menu at the top right.

The sample file is $sample/SKILL.md
Edit it and reload the page to see the change.

Ctrl+C stops the app and deletes all of this.

EOF
"$bun" src/server.ts --no-open
