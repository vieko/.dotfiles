# Tmux Configuration

Kept for chaos only. Both machines use Rex for agent work
(`docs/rex-assessment.md`); this package is for plain terminal use on
chaos. The `summon` alias (`scripts/.scripts/tmux-start.sh`) attaches to
the standing `CHAOS` session; nothing else in the dotfiles starts tmux or
reads its state.

## Installation

1. Stow the package:
   ```bash
   cd ~/.dotfiles && stow tmux
   ```

2. Install TPM (Tmux Plugin Manager) if `~/.tmux/plugins/tpm` is missing:
   ```bash
   git clone https://github.com/tmux-plugins/tpm ~/.tmux/plugins/tpm
   ```

3. Start tmux, or reload a running server:
   ```bash
   tmux source-file ~/.config/tmux/tmux.conf
   ```

4. Install plugins: press `prefix + I` (`Ctrl+a` then `I`).
   TPM clones them into `~/.config/tmux/plugins/`, which is inside this
   package and gitignored.

## What depends on plugins

- Pane navigation and splits on `prefix + h/j/k/l`, `|`, `-`: tmux-pain-control
- Copy to the system clipboard with `y` in copy mode: tmux-yank
- Sensible defaults (escape time, history, focus events): tmux-sensible
- Save and restore sessions (`prefix + Ctrl-s` / `Ctrl-r`): tmux-resurrect

The status line colors are set in `tmux.conf` and work without plugins.

## Plugin Version Pinning (Recommended)

For stability and security, consider pinning plugin versions in `tmux.conf`:

```bash
# Instead of:
set -g @plugin 'tmux-plugins/tmux-yank'

# Use specific commits:
set -g @plugin 'tmux-plugins/tmux-yank@v2.3.0'
```

## Usage

- Prefix key: `Ctrl+a`
- Plugin management: `prefix + I` (install), `prefix + U` (update)
- Reload config: `tmux source-file ~/.config/tmux/tmux.conf`
- Key list: `prefix + ?` (tmux's own table)

A server started before a config change keeps its old hooks and options
until it is restarted; `source-file` adds to them and does not remove any.
