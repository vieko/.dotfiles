# Keys (macOS / phyrexia)

Cmd = OS and Aerospace. Ctrl = Rex, Pi, nvim, readline. Alt = word motion.
Full layer map and collision audit: `docs/keybindings.md`, `keybind-audit.sh`.

## Aerospace (Cmd)

- `Cmd+H/J/K/L`: focus pane. `Cmd+Shift+H/J/K/L`: move pane.
- `Cmd+1..9, 0`: workspace. `Cmd+Shift+1..9, 0`: send window to workspace.
- `Cmd+Space`: float / tile toggle. `Cmd+Shift+F`: fullscreen.
- `Cmd+Esc`: toggle SketchyBar (Karabiner).

## System

- `Cmd+D`: Spotlight. `Alt+Cmd+D`: Dock toggle.
- `Shift+F13`: screenshot to file. `Ctrl+Shift+F13`: selection to clipboard.
  (Kinesis `hk3` sends F13.)
- `Cmd+Shift+Enter`: new Rex window, from anywhere (Aerospace; Ghostty's during the Rex trial is off).
- Outside terminals and Zed: `Ctrl+{C,V,X,A,F,Z,Y,T,W,N,R}` act as Cmd.
- Inside terminals: `Ctrl+Shift+C/V` copy / paste.

## Rex (prefix `C-a`, rex/.config/rex/init.lua)

- `c` new tab. `n` / `p` next / prev. `1..9` go to tab, `0` last tab. `,` rename. `<` / `>` move tab. `&` close tab.
- `|` / `-` split. `\` / `_` full-width / full-height split.
- `h/j/k/l` focus pane. `o` / `;` next / previous pane. `H/J/K/L` resize. `z` zoom. `x` close pane.
- `r` resize mode (`hjkl` 5%, `HJKL` 15%, `=` balance, Esc leaves). `=` balance outside the mode too.
- `Space` / `Shift+Space` next / previous layout (even-h, even-v, main-h, main-v, tiled).
- `f` float pane. `!` pane to new tab. `s` / `w` session picker. `C` new session. `$` rename session. `(` / `)` previous / next session.
- `[` copy mode (vi; `v` select, `y` yank, `q` leaves). Find is `Cmd+F`. `:` command palette. `Y` copy pane directory.
- `a` Activity: every agent and golem across sessions, blocked first.
- `g` Sigil console in a pane at the right of the tab; `g` again closes it.
- `?` this card. `rex keymap` the raw table.
- No bare Ctrl chords: they belong to the program in the pane. `C-a C-a` sends a literal `C-a`.

## Pi (Ctrl)

- `Ctrl+Shift+N/R/T/F`: new / resume / tree / fork. `Ctrl+Shift+S`: search.
- `Ctrl+P` / `Ctrl+N`: prompt history. `Ctrl+.`: cycle model. `Ctrl+L`: pick.
- `Ctrl+X`: copy last reply. `Ctrl+O`: expand tool output. `Ctrl+G`: edit in nvim.
- `Shift+Tab`: thinking level. `Alt+Enter`: queue follow-up. `/cheat`, `/hotkeys`.

## nvim

- `C-h/j/k/l`: move between nvim splits.
