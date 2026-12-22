#!/bin/sh
# Installs yaass, and Bun if you don't have it:
#   curl -fsSL https://raw.githubusercontent.com/7KiLL/yaass/HEAD/install.sh | sh
set -eu

repo="7KiLL/yaass"
min_bun="1.4.3"

say() { printf '%s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "$1 is needed. Install it and run this again."; }

# Everything is in a function, so a download that stops halfway runs nothing.
main() {
  case "$(uname -s)" in
    Linux | Darwin) ;;
    *) fail "yaass runs on Linux and macOS." ;;
  esac
  need curl
  need git

  # Asked before anything is installed: GitHub sends /releases/latest on to /releases/tag/<version>.
  url=$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest") ||
    fail "Unable to reach GitHub, or there is no release yet."
  tag=${url##*/}
  case "$tag" in
    v[0-9]*) ;;
    *) fail "There is no release of $repo yet." ;;
  esac

  bun=$(command -v bun || true)
  [ -n "$bun" ] || bun="${BUN_INSTALL:-$HOME/.bun}/bin/bun"
  if [ ! -x "$bun" ]; then
    say "yaass runs on Bun. Installing it from https://bun.sh"
    need bash
    need unzip
    curl -fsSL https://bun.sh/install | bash
    [ -x "$bun" ] || fail "Bun was not installed. See https://bun.sh/docs/installation"
  fi
  # The older of the two versions has to be the minimum.
  have=$("$bun" --version)
  oldest=$(printf '%s\n%s\n' "$min_bun" "$have" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)
  [ "$oldest" = "$min_bun" ] || fail "Bun $min_bun or newer is needed, you have $have. Upgrade it and run this again."

  say "Installing yaass $tag"
  output=$("$bun" install --global "github:$repo#$tag" 2>&1) || {
    say "$output" >&2
    fail "Bun was unable to install yaass."
  }

  bin=$("$bun" pm bin --global)
  say "Installed in $bin. Updates install themselves."
  say ""
  case ":$PATH:" in
    *":$bin:"*) say "Start it with: yaass" ;;
    *)
      say "Add that folder to your PATH, then start it with: yaass"
      case "${SHELL:-}" in
        */fish) say "  fish_add_path $bin" ;;
        *) say "  export PATH=\"$bin:\$PATH\"" ;;
      esac
      ;;
  esac
}

main
