/**
 * Agent W Secrets
 *
 * Loads `.env`-style variables stored in a Bitwarden secure note and injects
 * them into a child process or a local file, without ever printing their
 * values. Powers the `agent-w secrets` command.
 *
 * Storage convention:
 * - One secure note per project, named `agent-w:<project>`.
 * - Its body is `.env` syntax (one `KEY=VALUE` per line).
 * - The note lives in an organization collection shared with the PMs who may
 *   read it, so access is enforced by Bitwarden -- not by the prompt.
 *
 * Security contract:
 * - This module never writes a secret VALUE to stdout or stderr. It only
 *   reports counts and variable NAMES, which are not secrets.
 * - The Bitwarden session token is passed to `bw` through the environment and
 *   is stripped from any child process it starts.
 *
 * @module src/secrets
 */

import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync, execFileSync } from "child_process";

/** Prefix used by the project convention for note names. */
export const NOTE_PREFIX = "agent-w:";

/** Default file written by `secrets load`. */
export const DEFAULT_FILE = ".env.local";

/** Default location of the unlocked-session token, when BW_SESSION is unset. */
export const DEFAULT_SESSION_FILE = path.join(
    os.homedir(),
    ".config",
    "agent-w",
    "bw-session"
);

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Error type for expected `secrets` failures. Rendered without a stack trace.
 */
export class SecretsError extends Error {
    /**
     * @param {string} message - Human-readable message.
     * @param {string[]} [details] - Extra lines printed under the message.
     */
    constructor(message, details = []) {
        super(message);
        this.name = "SecretsError";
        this.details = details;
    }
}

/**
 * Parse a `.env`-style body into variables.
 *
 * Supports blank lines, `#` comments, an optional `export ` prefix, and values
 * wrapped in single or double quotes. Inline `#` comments are left in the value
 * (quote the value to be explicit). Variable names must match
 * `[A-Za-z_][A-Za-z0-9_]*`; anything else is reported as an error and skipped.
 *
 * @param {string} text - The note body.
 * @returns {{vars: Record<string, string>, errors: string[]}}
 */
export function parseDotenv(text) {
    const vars = {};
    const errors = [];
    const lines = String(text ?? "").split(/\r?\n/);

    lines.forEach((raw, index) => {
        const line = raw.trim();
        if (!line || line.startsWith("#")) {
            return;
        }
        const match = line.match(/^(?:export\s+)?([^=\s]+)\s*=\s*(.*)$/);
        if (!match) {
            errors.push(`line ${index + 1}: not a KEY=VALUE assignment`);
            return;
        }
        const key = match[1];
        if (!KEY_RE.test(key)) {
            errors.push(`line ${index + 1}: invalid variable name "${key}"`);
            return;
        }
        let value = match[2];
        const quoted =
            (value.startsWith('"') &&
                value.endsWith('"') &&
                value.length >= 2) ||
            (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
        if (quoted) {
            value = value.slice(1, -1);
        }
        vars[key] = value;
    });

    return { vars, errors };
}

/**
 * Extract variables from a decrypted Bitwarden item.
 *
 * @param {object} item - The item returned by `bw get item <ref> --raw`.
 * @param {string} ref - The reference used to fetch it (for error messages).
 * @returns {{vars: Record<string, string>, errors: string[]}}
 */
export function extractEnvFromItem(item, ref) {
    if (!item || typeof item !== "object") {
        throw new SecretsError(`Bitwarden item "${ref}" was not found.`);
    }
    const notes = typeof item.notes === "string" ? item.notes : "";
    if (!notes.trim()) {
        throw new SecretsError(`Bitwarden item "${ref}" has no note content.`, [
            "Expected a secure note whose body is KEY=VALUE lines.",
        ]);
    }
    return parseDotenv(notes);
}

/**
 * Resolve the unlocked session token from the environment or the session file.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} [sessionFile]
 * @returns {string|null}
 */
function resolveSession(env, sessionFile) {
    if (env.BW_SESSION && env.BW_SESSION.trim()) {
        return env.BW_SESSION.trim();
    }
    const file = sessionFile || DEFAULT_SESSION_FILE;
    try {
        const token = fs.readFileSync(file, "utf8").trim();
        if (token) {
            return token;
        }
    } catch {
        // No session file: fall through to the locked error below.
    }
    return null;
}

/**
 * Map a `bw` failure to a friendly, secret-free error.
 *
 * @param {string} ref - The requested reference.
 * @param {string} stderr - Captured stderr.
 * @param {Error} cause - The original error.
 * @returns {SecretsError}
 */
function mapBwError(ref, stderr, cause) {
    const s = String(stderr).toLowerCase();
    if (s.includes("not logged in")) {
        return new SecretsError("Not logged in to Bitwarden.", [
            "Run `bw login` once in a terminal, then unlock your vault.",
        ]);
    }
    if (
        s.includes("vault is locked") ||
        s.includes("session key") ||
        s.includes("invalid session")
    ) {
        return new SecretsError("Bitwarden vault is locked.", [
            "Run `bw unlock --raw` and export BW_SESSION, or write it to the session file.",
        ]);
    }
    if (
        s.includes("more than one result") ||
        s.includes("more than one item")
    ) {
        return new SecretsError(
            `More than one Bitwarden item matches "${ref}".`,
            ["Use the item's exact id instead of a name."]
        );
    }
    if (s.includes("not found")) {
        return new SecretsError(
            `Bitwarden item "${ref}" was not found, or your account cannot access it.`,
            [
                "If the note was just created or renamed, run `bw sync` and retry.",
                "If it lives in an organization, check that your account can access its collection.",
            ]
        );
    }
    return new SecretsError(
        `Bitwarden CLI failed: ${String(stderr).trim() || cause.message}`
    );
}

/**
 * Fetch and decrypt a Bitwarden item by reference, without printing it.
 *
 * @param {string} ref - Note id, exact name, or unique search term.
 * @param {object} ctx
 * @param {string} ctx.bw - Path to the `bw` binary.
 * @param {string} ctx.session - Unlocked session token.
 * @param {Record<string, string|undefined>} ctx.env - Base environment.
 * @param {typeof execFileSync} ctx.exec - `execFileSync` (injectable for tests).
 * @returns {object} The parsed item.
 */
function fetchItem(ref, { bw, session, env, exec }) {
    if (ref.startsWith("-")) {
        throw new SecretsError(`Invalid reference "${ref}".`, [
            "References must not start with '-'.",
        ]);
    }
    let raw;
    try {
        raw = exec(bw, ["get", "item", ref, "--raw"], {
            encoding: "utf8",
            env: { ...env, BW_SESSION: session },
            stdio: ["ignore", "pipe", "pipe"],
        });
    } catch (e) {
        const stderr = e && e.stderr ? String(e.stderr) : "";
        throw mapBwError(ref, stderr, e);
    }
    try {
        return JSON.parse(raw);
    } catch {
        throw new SecretsError(
            `Could not parse the Bitwarden response for "${ref}".`
        );
    }
}

/**
 * Check whether a file is ignored by git. Returns null when undeterminable.
 *
 * @param {string} file - Absolute path.
 * @param {string} cwd - Working directory.
 * @param {typeof execFileSync} exec
 * @returns {boolean|null}
 */
function isGitIgnored(file, cwd, exec) {
    try {
        exec("git", ["check-ignore", "-q", file], {
            cwd,
            stdio: "ignore",
        });
        return true;
    } catch (e) {
        if (e && e.status === 1) {
            return false;
        }
        return null;
    }
}

/** Usage text for `agent-w secrets`. */
export const HELP = `Usage: agent-w secrets <command> [options]

Load .env-style variables stored in a Bitwarden secure note and inject them
without ever printing their values.

Storage convention:
  One secure note per project, named "agent-w:<project>", whose body is
  KEY=VALUE lines, placed in an organization collection shared with the PMs
  who may read it. Access is enforced by Bitwarden, not by the prompt.

Commands:
  check <note>              Verify the note is readable and list variable NAMES.
  load <note> [--file <p>]  Write the variables to a file (default ${DEFAULT_FILE}).
  run <note> -- <command>   Run <command> with the variables in its environment.

Authentication (per session):
  The vault must be unlocked. Export BW_SESSION, or write it to the session
  file (default ${DEFAULT_SESSION_FILE}):
    bw unlock --raw > ${DEFAULT_SESSION_FILE}

Environment:
  AGENT_W_BW_SESSION_FILE   Session file path.
  AGENT_W_BW                Path to the bw binary (default: bw).

Examples:
  agent-w secrets check "agent-w:CAWL"
  agent-w secrets load "agent-w:CAWL"
  agent-w secrets run "agent-w:CAWL" -- pnpm test
`;

/**
 * Run the `secrets` command.
 *
 * @param {string[]} argv - Arguments after `secrets`.
 * @param {object} [io] - Injection points for tests.
 * @param {string} [io.cwd] - Working directory.
 * @param {(s: string) => void} [io.out] - stdout writer.
 * @param {(s: string) => void} [io.err] - stderr writer.
 * @param {Record<string, string|undefined>} [io.env] - Base environment.
 * @param {typeof execFileSync} [io.exec] - `execFileSync` override.
 * @param {typeof spawnSync} [io.spawn] - `spawnSync` override.
 * @param {string} [io.sessionFile] - Session file override.
 * @param {string} [io.bw] - `bw` binary override.
 * @returns {number} Process exit code.
 */
export function runSecrets(argv, io = {}) {
    const cwd = io.cwd ?? process.cwd();
    const out = io.out ?? ((s) => process.stdout.write(s));
    const err = io.err ?? ((s) => process.stderr.write(s));
    const env = io.env ?? process.env;
    const exec = io.exec ?? execFileSync;
    const spawn = io.spawn ?? spawnSync;
    const bw = io.bw ?? env.AGENT_W_BW ?? "bw";
    const sessionFile =
        io.sessionFile ?? env.AGENT_W_BW_SESSION_FILE ?? DEFAULT_SESSION_FILE;

    try {
        const command = argv[0];
        if (!command || command === "-h" || command === "--help") {
            out(HELP);
            return command ? 0 : 1;
        }
        if (!["check", "load", "run"].includes(command)) {
            throw new SecretsError(`Unknown secrets command: ${command}`, [
                "Run `agent-w secrets --help` for usage.",
            ]);
        }

        const rest = argv.slice(1);
        const note = rest[0];
        if (!note) {
            throw new SecretsError(`Usage: agent-w secrets ${command} <note>`);
        }

        const session = resolveSession(env, sessionFile);
        if (!session) {
            throw new SecretsError("Bitwarden vault is locked.", [
                "Ask the user to run `bw unlock --raw` and export BW_SESSION,",
                `or write the token to ${sessionFile}.`,
            ]);
        }

        const item = fetchItem(note, { bw, session, env, exec });
        const { vars, errors } = extractEnvFromItem(item, note);
        const keys = Object.keys(vars);
        for (const warning of errors) {
            err(`warning: ${warning}\n`);
        }

        if (command === "check") {
            out(`✔ ${note} — readable, ${keys.length} variable(s)\n`);
            out(`  ${keys.join(", ") || "(none)"}\n`);
            return 0;
        }

        if (command === "load") {
            const fileIndex = rest.indexOf("--file");
            const target = fileIndex >= 0 ? rest[fileIndex + 1] : DEFAULT_FILE;
            if (!target || target === "-") {
                throw new SecretsError("Refusing to write secrets to stdout.", [
                    "Pass --file <path> to choose a destination.",
                ]);
            }
            const file = path.resolve(cwd, target);
            const body = keys.map((k) => `${k}=${vars[k]}`).join("\n") + "\n";
            fs.writeFileSync(file, body, { mode: 0o600 });
            out(`✔ Loaded ${keys.length} variable(s) into ${file}\n`);
            out(`  ${keys.join(", ") || "(none)"}\n`);
            out("  Values were not printed.\n");
            if (isGitIgnored(file, cwd, exec) === false) {
                err(
                    `warning: ${target} is not gitignored — add it to .gitignore.\n`
                );
            }
            return 0;
        }

        // command === "run"
        const sep = rest.indexOf("--");
        if (sep < 0 || sep >= rest.length - 1) {
            throw new SecretsError(
                "Usage: agent-w secrets run <note> -- <command...>"
            );
        }
        const childArgs = rest.slice(sep + 1);
        const childEnv = { ...env, ...vars };
        delete childEnv.BW_SESSION;
        out(
            `▶ ${note}: ${keys.length} variable(s) injected into the environment of "${childArgs[0]}"\n`
        );
        const result = spawn(childArgs[0], childArgs.slice(1), {
            stdio: "inherit",
            cwd,
            env: childEnv,
        });
        if (result.error) {
            throw new SecretsError(
                `Could not run "${childArgs[0]}": ${result.error.message}`
            );
        }
        return result.status ?? 1;
    } catch (e) {
        if (e instanceof SecretsError) {
            err(`Error: ${e.message}\n`);
            for (const d of e.details) {
                err(`  ${d}\n`);
            }
            return 1;
        }
        throw e;
    }
}
