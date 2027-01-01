# Repository Guide for Agents

Canonical guidance for any coding agent (Claude Code, Pi, Codex, ...) working in
this repository. `CLAUDE.md` is a symlink to this file, so both filenames
resolve to identical content; edit only `AGENTS.md`.

## Dotfiles Management

### Commands

- `stow <folder>`: symlink one configuration package (preferred method)
- `stow -t / <folder>`: symlink system-wide configurations (may need sudo)
- `git add -u` / `git add <file>`: stage changes as usual

**Note:** Stow packages individually based on OS. Do NOT run `stow .` blindly.

### Cross-Platform Strategy

Primary packages by platform. The repo also holds many smaller single-purpose
packages not listed here (e.g. `aws`, `gh`, `gnupg`, `cargo`, `zed`, `picom`,
`tofi`, GTK/Qt theming); stow what you need.

**Cross-platform packages:** bash, git, kitty, ghostty, nvim, bat, btop, lazygit, yazi, assets, claude, pi, opencode, fx, agents, slack
**macOS-only:** macos, macos-keyboard, aerospace, sketchybar, karabiner, rex (trial; see `docs/rex-assessment.md`)
**Linux-only:** hypr, waybar, dunst, fuzzel, mako, rofi, sway, i3, polybar, ptyxis (run `ptyxis/setup-ptyxis.sh` once after stowing), rex-server (Rex host over Tailscale; see `docs/rex-assessment.md`), tmux (chaos only, kept beside Rex; only the `summon` alias starts it)

### Agent-related Packages

Rules that apply on every edit. Layout, rationale, and bootstrap steps are in
`docs/agent-packages.md`; read it before changing any of these packages.

- **`pi/`** tracks `AGENTS.md`, `settings.base.json`, `hosts/*.json`,
  `setup-pi.sh`, `models.json`, `keybindings.json`, `prompts/`, `themes/`,
  `extensions/`, `prose/`. It does not track `auth.json`, `sessions/`,
  `models-store.json`, or the generated `settings.json`. Never edit
  `~/.pi/agent/settings.json` by hand: change `settings.base.json` or a
  `hosts/*.json` fragment, then run `pi/.pi/agent/setup-pi.sh`.
- **`agents/`** stows to `~/.agents/` and is the single source of truth for
  cross-agent skills. `anvil` is a gitignored symlink into
  `~/dev`; regenerate it with `agents/.agents/setup-skill-symlinks.sh`.
  After editing `agents/.agents/verbs.json`, run
  `node agents/.agents/scripts/sync-verbs.mjs`, commit
  `claude/.claude/settings.base.json` with it, and rerun
  `claude/.claude/setup-claude.sh`.
- **`claude/`** tracks Claude Code `settings.base.json`,
  `hosts/settings.<host>.json`, `setup-claude.sh`, `agents/`,
  `statusline.sh` and `guard-selftest.sh`. It does not track the generated
  `settings.json`. Change
  `settings.base.json` or a host fragment, then run
  `claude/.claude/setup-claude.sh`. Runtime writes to `settings.json`
  (/model, /effort, "always allow", `rex skill setup`) are carried over
  and listed on each run; promote them into a tracked file, or drop them
  with `--reset`. `guard:OFF!` in the status line means the destructive
  guard's hook is not checking calls: run `~/.claude/guard-selftest.sh` for
  the reason (`docs/agent-packages.md`, "Guard self-test").
- **Rules as checks.** `.githooks/checks.sh` runs the unit tests, the
  verbs sync check, shellcheck, and the extension typecheck. CI
  (`.github/workflows/checks.yml`) and the `pre-push` hook both run it;
  install the hook once per clone with
  `ln -sfn ../../.githooks/pre-push "$(git rev-parse --git-common-dir)/hooks/pre-push"`.
  New checks go in that script. When agents keep breaking a yes/no rule
  written here, make it a check there or a destructive-guard house rule
  (a `never` hit with a `hint`), not a louder sentence. Guard hits show
  up in the weekly session-audit.
- **`fx/`** (Vercel's fx harness) is a bounded trial, not a Summoner
  runtime. It tracks `~/.fx/AGENTS.md` (a link to the Pi one),
  `hooks.json` (the destructive guard) and `setup-fx.sh`; fx writes
  `settings.json` and `mcp.json` at runtime, so the script sets them. Rerun
  `~/.fx/setup-fx.sh` after a change to `hooks.json`: fx stops a changed
  hook until it is trusted again.
- **`opencode/`** is maintained config only; its trial ended 2026-12-15
  with no standing role, and fx took the trial slot.

### Shell Prompt

The prompt is `bash/.bash_prompt`: bash builtins only, because each program
start can take 0.26 s on PHYREXIA. Do not add a command to it that runs in
the foreground.

### OS Detection Pattern

`USER_OS` (`macos` or `linux`) is exported in `bash/.bash_exports`. In bash,
branch on `$OSTYPE` (`linux-gnu*` / `darwin*`) when a config has no env
interpolation.

### OS-Specific Configs & macOS Defaults

Details live in `docs/os-configs.md` (git GPG setup script, kitty/ghostty
`os-current`/`config-current` symlink pattern, clipboard rules),
`docs/macos.md` (defaults script), and `docs/keybindings.md` (which layer
owns which modifier, plus `scripts/.scripts/keybind-audit.sh`). Read them
when bootstrapping a fresh machine, switching OS, or touching the
kitty/ghostty/macos/aerospace/karabiner/rex packages or any keybinding.
Inline gotcha: never hardcode clipboard commands in nvim configs; nvim
auto-detects the OS tool.

### Style Guidelines

- **Organization**: each application's configs belong in their own directory
- **Naming**: lowercase directories, original case for config files
- **Comments**: brief comments for non-obvious configurations
- **Platform**: distinguish Linux-specific from cross-platform configs
- **Consistency**: consistent theming across applications
- **Scripts**: camelCase variables; executables live in `scripts/`

## Hyprland Configuration

Full guide in `docs/hyprland.md` (hy3 via hyprpm, modular config, host
detection via `hypr/.config/hypr/scripts/host.sh`, key scripts). Read it
before touching `hypr/`. Quick refs: `hyprctl reload`, `hyprctl monitors`,
`hyprctl clients`.
