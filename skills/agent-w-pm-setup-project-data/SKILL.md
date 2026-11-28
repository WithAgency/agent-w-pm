---
name: agent-w-pm-setup-project-data
description:
    Use this skill when the user asks to set up, configure, update, review or
    check the project data (Linear team, Sentry org and projects, Notion page,
    Google Drive folders, OneDrive/SharePoint folders, Figma folder) of the
    current project folder, or runs /setup-project-data. Resolves the values
    through the connected MCPs, asks the user to confirm, and stores them in
    the project's AGENTS.md so every future conversation starts with them.
license: WTFPL
metadata:
    author: with-madrid.com
---

# Agent W PM Setup Project Data

Use this skill to create or update the **project data block** in the current
project folder's `AGENTS.md`. OpenCode loads `AGENTS.md` into every
conversation, so once the block exists, MCP calls and other skills can use the
right Linear team, Sentry projects, Notion page, Drive folders,
OneDrive/SharePoint folders, and Figma folder without searching for them.

The block is read and written **only** through the `agent-w project-data`
command. It validates the data, keeps everything else in `AGENTS.md` untouched,
and refuses files that are not plain text. Never edit `AGENTS.md` by hand or
with file tools.

**Talk to the user in plain language.** This skill is for project managers, not
engineers. Never surface internal terms such as "block", "YAML",
"schema_version", "markers", "AGENTS.md" or the command name. Describe what is
happening with simple words: "no project data configured for this workspace",
"setting it up", "updating the project data".

## What Gets Stored

All integrations are optional. This is the full shape (JSON is used when
sending data to the command; it is stored as YAML):

```json
{
    "schema_version": 3,
    "project": "IB Global Data Reconciliation",
    "linear": { "team": "CAWL" },
    "sentry": { "org": "niji", "projects": ["ib-api", "ib-web"] },
    "notion": {
        "page": {
            "id": "35609273-cd88-80fe-9b9b-f057fa3fb46d",
            "title": "IB Global Data Reconciliation",
            "url": "https://app.notion.com/p/…"
        }
    },
    "drive": {
        "folders": [
            { "id": "1AbCdEfGhIjKlMnOp", "name": "Client deliverables" }
        ]
    },
    "onedrive": {
        "folders": [
            {
                "path": "…/OneDrive - NIJI/IB/Client deliverables",
                "name": "Client deliverables"
            },
            {
                "path": "…/OneDrive - NIJI/IB/Meeting notes",
                "name": "Meeting notes"
            }
        ]
    },
    "figma": {
        "folder": {
            "id": "599655676",
            "team_id": "912673193368393001",
            "url": "https://www.figma.com/files/team/912673193368393001/folder/599655676"
        }
    }
}
```

All values above are illustrative placeholders — never reuse them. In particular
the OneDrive folders are examples: always ask the user for the real folder
instead of copying or suggesting one.

Rules that the command enforces:

- `linear.team` is the uppercase team **key** (for example `CAWL`), not the
  name.
- Figma IDs are strings of digits. The `folder.id` is a Figma project.
- Notion `id` is normalized to a dashed UUID.
- `onedrive.folders` holds the **local** folders the OneDrive app keeps on this
  computer. `path` is where the folder is; `name` is a **required** short label.
  OneDrive keeps the remote side in sync, so store the local folder, not a cloud
  ID. The full location on the computer is fine here because `AGENTS.md` is not
  shared or committed.
- `schema_version` must be `3`. When updating a block written by an older
  version, set it to `3`.
- Do not store tokens, passwords or any secret. Authentication stays in the MCP
  configuration.

## Workflow

### 1. Check the Location

Run:

```bash
pwd
ls
```

The current folder must be the **project folder**: the one that contains
`code/` and/or `skills/`, not a repository clone inside `code/`. If the path
contains `/code/<repo>`, stop and tell the user to start OpenCode from the
project folder (the parent of `code/`), so this file is loaded in every
conversation.

### 2. Read the Current State

```bash
agent-w project-data read
```

- `"found": false` → **setup mode**. Tell the user, in plain words, that no
  project data is configured for this workspace yet, then start from an empty
  project.
- `"found": true` → **update mode**. Show the user a short summary of the stored
  values and ask (with the question tool) what they want to change. If `found`
  is true but the value lives in a parent folder, tell the user in plain words
  and ask whether to set up this folder separately or update the parent one
  (run the command from that folder).
- If the command reports that `AGENTS.md` is not plain text, tell the user in
  plain words that the project's file is not a plain text file and cannot be
  updated, then stop; do not try to work around it.

### 3. Choose the Integrations

In setup mode, ask (multi-select) which integrations apply to this project:
Linear, Sentry, Notion, Google Drive, OneDrive/SharePoint, Figma. In update
mode, only the ones the user wants to change.

Settle the project name (the workspace title) here, once, before resolving any
integration: in update mode keep the stored name; in setup mode default to the
Notion page title if a Notion page is available, otherwise to the name of the
project folder. Only ask the user if they want a different name, and never ask
it again while collecting the values of a specific integration (for example the
OneDrive folders).

### 4. Resolve Each Integration

For every selected integration, **discover candidates with the connected MCP,
let the user pick, then verify**. Ask one integration at a time and keep choices
short. If an MCP is not connected, ask the user to type or paste the value and
say clearly at the end that it was **not verified**.

For URLs the user pastes, extract the identifiers with the command instead of
doing it by hand:

```bash
agent-w project-data parse-url "<url>"
```

It understands Notion, Figma folder, Google Drive folder, OneDrive/SharePoint,
Linear and Sentry URLs and prints JSON in the same shape as the stored data.

**Linear**

1. Use the Linear MCP to list the teams. Suggest the team whose name or key
   resembles the project or folder name.
2. Let the user pick and store the team **key**. If a key the user typed does
   not exist in the list, show the closest teams and ask; do not store it.

**Sentry**

1. Use the Sentry MCP to find the organization(s), then the projects in the
   chosen organization.
2. Let the user select the projects that belong to this project (multi-select).
   Store the organization slug and project slugs.

**Notion**

1. Ask for the link of the project's main Notion page (or search Notion by the
   project name and offer the top results).
2. Run `parse-url`, then fetch the page with the Notion MCP to confirm it exists
   and that the title matches what the user expects.

**Google Drive**

1. Ask for the folder links, or search Drive by folder name with the Drive MCP
   and offer results. Several folders are allowed.
2. Run `parse-url` on links, confirm each folder can be opened, and ask for a
   short `name` for each ("Client deliverables", "Meeting notes").

**OneDrive / SharePoint**

The OneDrive app keeps a local copy of the SharePoint/OneDrive folders. Add each
folder the agent should search, using the question tool so it feels native (do
not ask in free-form prose).

1. Ask for the folder and its label in **one `question` call with two prompts**:
   - The folder: "Which folder should I add?" — with **no** suggested options,
     so the user types where it is (it can be a subfolder under the
     OneDrive - NIJI cloud storage). Never show a full example location and
     never invent a folder.
   - The label: "What should I call it?" — a short name; you may offer examples
     such as "Client deliverables" or "Meeting notes".
2. Check the folder is there with a quick `ls`. If it is not, show the error and
   ask for the folder again in a new `question` call, **keeping the label**; then
   check again.
3. Ask "Add another folder or finish?" in a `question` with the options
   "I want to add more" and "I am done":
   - "I want to add more" → repeat from step 1.
   - "I am done" → the folders are complete.

**Figma**

1. Ask for the link of the Figma folder (`…/files/team/<team>/folder/<folder>`).
   A link to a single design file is not enough; ask for the folder link.
2. Run `parse-url`. If the Figma MCP can list the files of that project, do it
   and show the first few names so the user can confirm it is the right folder.

### 5. Preview and Confirm

Build the full JSON (merged with the existing values in update mode), then run a
dry run so the exact block is validated and shown, without writing anything:

```bash
agent-w project-data write --dry-run <<'EOF'
{ …the JSON… }
EOF
```

If the command reports errors, fix them (usually a value the user still needs to
choose) and run the dry run again. Then show the user a summary in plain
language, one line per integration, and mention any value that was not verified.
Ask for confirmation with the question tool.

### 6. Write and Verify

After confirmation, run the same command without `--dry-run`, then check the
result:

```bash
agent-w project-data write <<'EOF'
{ …the JSON… }
EOF
agent-w project-data read
```

Tell the user, in plain words, that the project data is saved and list what was
set up (one line per integration). Do not mention the file, the block, YAML or
any codes. The new values apply to the next message of the conversation; if a
later question does not use them, ask the user to start a new conversation.

## Constraints

- **Only the command writes.** Never create or edit `AGENTS.md` with file tools
  or shell redirection. Never touch anything outside the project folder.
- **No guessing.** Every ID must come from the user, a URL, or an MCP result.
  Never invent or "fix" IDs.
- **No secrets.** Do not store tokens, cookies or credentials.
- **Nothing is written without confirmation.** The dry run comes first.
- **Stay in scope.** Do not modify the code in `./code/` or the skills in
  `./skills/`.
