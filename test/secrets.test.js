import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

import {
    SecretsError,
    extractEnvFromItem,
    parseDotenv,
    runSecrets,
} from "../src/secrets.js";

const NOTE = {
    name: "agent-w:CAWL",
    notes: [
        "# staging credentials",
        "API_BASE=https://api.example.com",
        "export STRIPE_KEY=sk_live_123",
        'QUOTED="a value with spaces"',
        "SINGLE='single quoted'",
        "",
    ].join("\n"),
};

/** Build an injectable `exec` that serves `bw` and reports files as unignored. */
function makeExec(item) {
    const fn = (cmd, args, opts) => {
        fn.calls.push({ cmd, args, opts });
        if (cmd === "git") {
            const e = new Error("not ignored");
            e.status = 1;
            throw e;
        }
        return JSON.stringify(item);
    };
    fn.calls = [];
    return fn;
}

/** Collect output from a `runSecrets` run. */
function runCapture(argv, overrides = {}) {
    const out = [];
    const err = [];
    const code = runSecrets(argv, {
        cwd: overrides.cwd ?? process.cwd(),
        env: { BW_SESSION: "session-token", ...(overrides.env ?? {}) },
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        exec: overrides.exec,
        spawn: overrides.spawn,
        ...overrides,
    });
    return { code, out: out.join(""), err: err.join("") };
}

test("parseDotenv reads assignments, comments, quotes and export prefix", () => {
    const { vars, errors } = parseDotenv(NOTE.notes);
    assert.deepEqual(errors, []);
    assert.deepEqual(vars, {
        API_BASE: "https://api.example.com",
        STRIPE_KEY: "sk_live_123",
        QUOTED: "a value with spaces",
        SINGLE: "single quoted",
    });
});

test("parseDotenv reports invalid lines and names without throwing", () => {
    const { vars, errors } = parseDotenv("not an assignment\n1BAD=x\nGOOD=y");
    assert.equal(vars.GOOD, "y");
    assert.equal(vars["1BAD"], undefined);
    assert.equal(errors.length, 2);
});

test("extractEnvFromItem requires a note body", () => {
    assert.throws(() => extractEnvFromItem({ notes: "  " }, "x"), SecretsError);
    assert.throws(() => extractEnvFromItem(null, "x"), SecretsError);
    assert.deepEqual(
        extractEnvFromItem(NOTE, "x").vars.API_BASE,
        "https://api.example.com"
    );
});

test("runSecrets refuses to run while the vault is locked", () => {
    const { code, out, err } = runCapture(["check", "agent-w:CAWL"], {
        env: { BW_SESSION: "" },
        sessionFile: path.join(os.tmpdir(), "agent-w-does-not-exist"),
    });
    assert.equal(code, 1);
    assert.match(err, /locked/i);
    assert.equal(out, "");
});

test("check prints variable names, never values", () => {
    const { code, out } = runCapture(["check", "agent-w:CAWL"], {
        exec: makeExec(NOTE),
    });
    assert.equal(code, 0);
    assert.match(out, /API_BASE/);
    assert.doesNotMatch(out, /sk_live_123/);
    assert.doesNotMatch(out, /api\.example\.com/);
});

test("load writes the file and does not print values", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-w-secrets-"));
    const exec = makeExec(NOTE);
    const { code, out } = runCapture(["load", "agent-w:CAWL"], {
        cwd: dir,
        exec,
    });
    assert.equal(code, 0);
    assert.doesNotMatch(out, /sk_live_123/);
    const written = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
    assert.match(written, /STRIPE_KEY=sk_live_123/);
    const mode = fs.statSync(path.join(dir, ".env.local")).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.ok(exec.calls.some((c) => c.cmd === "bw"));
});

test("load refuses to write to stdout", () => {
    const { code, err } = runCapture(["load", "agent-w:CAWL", "--file", "-"], {
        exec: makeExec(NOTE),
    });
    assert.equal(code, 1);
    assert.match(err, /stdout/);
});

test("run injects variables into the child and strips the session token", () => {
    let seen = null;
    const spawn = (cmd, args, opts) => {
        seen = { cmd, args, env: opts.env };
        return { status: 0 };
    };
    const { code, out } = runCapture(
        ["run", "agent-w:CAWL", "--", "pnpm", "test"],
        { exec: makeExec(NOTE), spawn }
    );
    assert.equal(code, 0);
    assert.equal(seen.cmd, "pnpm");
    assert.deepEqual(seen.args, ["test"]);
    assert.equal(seen.env.STRIPE_KEY, "sk_live_123");
    assert.equal(seen.env.BW_SESSION, undefined);
    // The wrapper's own output must not contain any secret value.
    assert.doesNotMatch(out, /sk_live_123/);
});

test("run surfaces the child's exit code", () => {
    const spawn = () => ({ status: 3 });
    const { code } = runCapture(["run", "agent-w:CAWL", "--", "false"], {
        exec: makeExec(NOTE),
        spawn,
    });
    assert.equal(code, 3);
});

test("not-found errors suggest bw sync", () => {
    const exec = () => {
        const e = new Error("not found");
        e.stderr = "Item not found.";
        throw e;
    };
    const { code, err } = runCapture(["check", "agent-w:missing"], { exec });
    assert.equal(code, 1);
    assert.match(err, /not found/i);
    assert.match(err, /bw sync/);
});

test("run requires the -- separator", () => {
    const { code, err } = runCapture(["run", "agent-w:CAWL", "pnpm", "test"], {
        exec: makeExec(NOTE),
    });
    assert.equal(code, 1);
    assert.match(err, /Usage: agent-w secrets run/);
});
