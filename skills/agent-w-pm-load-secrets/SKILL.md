---
name: agent-w-pm-load-secrets
description:
    Use this skill when the user asks to load, fetch, apply, or use the
    project's environment variables or secrets that are stored in Bitwarden (for
    example "load the env", "use the staging credentials"), when a command needs
    secrets to run, or when a command fails because environment variables are
    missing.
license: WTFPL
metadata:
    author: with-madrid.com
---

# Agent W PM Load Secrets

Use this skill to make the project's environment variables available to a
command, when those variables are stored in a **Bitwarden secure note**.

The point of this skill is a hard rule:

> **You may use a secret. You must never see it.**

Secret values must never appear in your output, in a file you read back, or
anywhere in the conversation. The `agent-w secrets` command enforces this: it
injects the values into a child process or a file **without ever printing
them**.

## Storage Convention

- One **secure note per project**, named `agent-w:<project>`, for example
  `agent-w:CAWL`.
- The note body is `.env` syntax: one `KEY=VALUE` per line, `#` comments and an
  optional `export ` prefix allowed.
- The note lives in a Bitwarden **organization collection** shared with the PMs
  who may read it. Access is enforced by **Bitwarden**, not by this skill: if
  the signed-in account cannot see the collection, the command reports that the
  item was not found.

The `<project>` value is the `project` field of the project data block in the
current folder's `AGENTS.md`. Read it with `agent-w project-data read` if you
need it. If the user names a different note, use theirs.

## Commands

Always call the command through the shell. It only ever prints counts and
variable **names** — never values.

```bash
agent-w secrets check "<note>"            # verify access; lists variable NAMES only
agent-w secrets load  "<note>"            # write them to .env.local (gitignored)
agent-w secrets load  "<note>" --file "<path>"
agent-w secrets run   "<note>" -- <command...>   # run a command with the vars injected
```

**Prefer `run`.** It injects the variables into the environment of a single
command and returns that command's output, so the values never touch a file and
never enter the conversation. Use `load` only when a long-lived file is
genuinely required, and never write secrets to stdout (`--file -` is refused).

## Workflow

1. Determine the note name: `agent-w:<project>` from the project data, or the
   name the user gave.
2. Verify access with `agent-w secrets check "<note>"`. This confirms the note
   is reachable and shows which variable names are available (names are not
   secrets).
3. If the command reports **"Bitwarden vault is locked"**, STOP and ask the user
   to unlock it themselves:

    > "Your Bitwarden vault is locked. Please run
    > `bw unlock --raw > ~/.config/agent-w/bw-session` (or export `BW_SESSION`)
    > and tell me when it's ready."

    Then retry. Never ask the user for their master password, and never handle
    it yourself.

4. Run the task with `agent-w secrets run "<note>" -- <command>`.

## Hard Rules

- **Never print, echo, `cat`, or otherwise reveal a secret value.** Not in your
  answer, not in a command, not in a file you then read.
- **Never ask for the master password** or for the secret values. If they are
  needed, the user provides them through Bitwarden, not through the chat.
- **Never read the secrets file back** (`.env.local` or the `--file` target). If
  you need to know what is available, use `check` — it shows names only.
- **Do not run `bw` or `bws` directly.** Only `agent-w secrets` may touch the
  vault. The raw CLI can print values; the wrapper cannot.
- **Watch the command's own output.** You control what you run: avoid commands
  that echo a secret (verbose `curl`, `set -x`, dumps of the environment).

## Troubleshooting

- **"not found"**: the note may be new or renamed and the local vault is stale.
  Run `bw sync`, then retry. If it lives in an organization, confirm the
  signed-in account can access its collection.
- **"vault is locked"**: ask the user to unlock the vault (see step 3 above).

## Prerequisites

The user must have, once per machine:

- `bw` installed (`npm install -g @bitwarden/cli`) and `bw login` completed.

And once per session, before or while OpenCode runs:

- the vault unlocked: `bw unlock --raw > ~/.config/agent-w/bw-session`, or
  `BW_SESSION` exported into the environment OpenCode was started from.
