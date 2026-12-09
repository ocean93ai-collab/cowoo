# Local Trial: Running a Second Cowoo Beside the Installed App

Run the multi-account branch in dev mode without touching the installed app or its data.

## Isolation

- Data lives in `COWOO_HOME=~/.cowoo-dev`, not `~/.cowoo`.
- The dev launcher uses app name `Cowoo Dev`, bundle id `dev.cowoo.desktop.dev`, its own Electron userData, and `daemon-dev.json`.
- The daemon binds a random port (do not set `COWOO_DAEMON_PORT` unless it differs from the installed app's port).

## Launch (one line)

```sh
export PATH="$HOME/.local/node/bin:$PATH"; cd <repo>/cowoo && env -u COWOO_DAEMON_RUNTIME_FILE COWOO_HOME="$HOME/.cowoo-dev" pnpm --filter @cowoo/desktop dev
```

Requires Node >= 24 and pnpm 12.18.0 (`corepack enable`). Quit the trial with Cmd-Q on the `Cowoo Dev` window only.

## Never run tests from inside the installed app

Terminals started by Cowoo inherit `COWOO_DAEMON_RUNTIME_FILE=~/.cowoo/daemon.json`. Test daemons then
overwrite and delete the installed app's runtime file. Always run:

```sh
env -u COWOO_DAEMON_RUNTIME_FILE COWOO_HOME="$(mktemp -d)" pnpm test
```

## Prepare a second Claude account

```sh
CLAUDE_CONFIG_DIR=~/.claude-acc2 claude   # then run /login and sign in with the second account
```

In Settings, add a Claude account with profile directory `~/.claude-acc2` (use an absolute path), and
keep the default account for `~/.claude`. Cowoo stores only the directory path, never tokens.

## Verify the installed app was not touched

```sh
sqlite3 ~/.cowoo/cowoo.db "select max(version) from schema_migrations"   # unchanged by the trial
```
