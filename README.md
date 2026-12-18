# Session trash for DeepSeek Harness

DeepSeek Harness has **Archive**, but no way to actually delete a Session. This plugin adds a local, recoverable **Trash**:

- a Trash icon on Session rows that expose hover actions, beside Archive and Pin;
- **Delete session** in the Session's `…` / right-click menu;
- **Settings → Trash**, where deleted Sessions can be restored, permanently deleted, restored all at once, or deleted all at once.

Deletion is two-step by design: the Session's storage directory is moved into a Trash folder first, and only an explicit permanent delete removes it. Restoring moves the original directory back, so the history returns byte for byte.

## Install

```sh
dsh plugin --profile web add github:Awesome-DSH-Mods/dsh-session-trash
```

Replace `web` with your profile name if needed. The command installs the bundle and adds it to the profile's bundle list, so there is no separate enable step. The package is plain JavaScript with no build script, so a GitHub install also needs no `allowBuilds` approval. Then start DSH Web, or restart it if it is already running, and refresh the page once.

## Features

- **Hover Trash icon** — appears with the row's other hover actions (Archive and Pin) and in the Session's keyboard focus strip.
- **Session menu** — a red **Delete session** item with a Trash glyph at the end of the `…` menu, shared with right-click.
- **Confirmation only when needed** — an idle Session moves straight to Trash. A Session with running work first asks for confirmation, lists the work, and stops it only after **Stop and delete**. The current Session is allowed too; after it leaves, a new blank Session opens in the workspace.
- **Undo toast** — after a move, the success notice offers **Restore**.
- **Settings → Trash** — shows every Trash entry with its root Session's title, project path, deletion time, size, archive/pin badges, and a session-count badge when the entry holds hidden descendants. Each entry has **Restore** and **Delete permanently**; the page also has **Restore all** and **Delete all permanently**.
- **Hidden conversation family** — deleting a Session also moves its hidden descendants: subagent Sessions (`origin: 'subagent'`) and side conversations (`origin: 'side'`) have no sidebar row of their own, so leaving either behind would orphan history the sidebar can no longer reach. The success notice says the family moved, and the Trash card shows a session-count badge. Restoring brings the whole family back. Visible children such as ordinary forks and `rewind` Sessions are not touched.
- **State preserving** — a deleted Session's workspace membership and archive/pin flags are captured and reapplied on restore. History itself is never rewritten.
- **No silent destructive work** — permanent deletes and permanent delete-all require confirmation. Trash is never emptied automatically.
- **Zero dependencies, no build step** — the Host half uses only Node built-ins; the Client half uses only the loader-provided React and the host's theme tokens and locale service.
- **Local and owner-only** — operations go to this plugin's same-origin routes and are refused for non-owner Remote Peers. No data leaves the machine.

## Requirements

- DeepSeek Harness `^0.3.0-rc.4` (the version this release targets).
- The shipped Web GUI and the default JSONL Session persistence backend (`@deepseek-ai/dsh-session-persistence-jsonl`).
- Node.js `>= 22.19.0`.

The Trash feature is not available for other persistence backends (for example SQLite), because they do not expose one moveable directory per Session. The plugin refuses such operations instead of guessing.

## Installation options

### From a running DSH Web

Open **Plugins → Add plugin** and enter:

```text
https://github.com/Awesome-DSH-Mods/dsh-session-trash
```

### From the local directory (development)

In DSH Web, open **Plugins → Add plugin** and enter the absolute path to this folder:

```text
/absolute/path/to/dsh-session-trash
```

Or use the profile CLI with the same directory path:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-session-trash
```

A local directory install is linked to the checkout, not copied; do not delete or move that checkout while the plugin is installed. Reload the page once so the Client half gets the new bundle.

### Files

| File | Role |
|---|---|
| `index.js` | Host half: Trash storage, Session shutdown, authenticated routes |
| `client.js` | Browser half: hover icon, Session menu action, Settings page, confirmation dialog |
| `cordis.patch.yml` | Inserts the `session-trash` Host row into the profile |
| `locale/*.json` | Plugin Manager title and description |
| `icon.svg` | Plugin icon |
| `test/` | Node tests for the Host store and Client registration |

## Usage

### Delete a Session

1. Hover a Session row in the sidebar and click the Trash icon.
2. Or open the row's `…` menu (or right-click it) and choose **Delete session**.
3. A quiet Session moves immediately and a **Session moved to Trash** notice offers **Restore**.
4. If the Session still has a turn, subagents, jobs, or active scheduled tasks, a dialog lists that work. Choose **Stop and delete** to stop it and move the Session.

Deleting the Session currently open in the main view also works. Its live writer is stopped, its data leaves the Session list, and the main view moves to a new blank Session in the same workspace.

### Restore or delete permanently

Open **Settings → Trash**.

| Control | Effect |
|---|---|
| **Restore** | Moves that Session's original directory back, rejoins its recorded Workspace, and reapplies its archive/pin state. |
| **Restore all** | Restores every entry that can be restored and reports any that could not. |
| **Delete permanently** | Deletes one Trash entry's data and metadata. Cannot be undone. |
| **Delete all permanently** | Permanently deletes every Trash entry listed on the page. Cannot be undone. |
| **Refresh** | Re-reads Trash without closing Settings. |

Restored Sessions appear in the sidebar again without a page reload. Restoring an archived or pinned Session keeps that state. Archived Sessions may still be hidden by the sidebar's view filter; use **All conversations** there if you want to see them.

### What exactly moves

When a Session is deleted:

1. Its running work is stopped and its live Agent/writer is closed (after confirmation).
2. Its session-owned directory — all format generations plus the lock file — is renamed out of the session store's root into:

   ```text
   <DSH_HOME>/data/dsh-session-trash/<entry-id>/
     meta.json
     data/<directory>/
   ```

3. The Session is detached from every Workspace account and from the archive/pin sets. Those values are saved in `meta.json` for restore.
4. Its projection-cache row and any auto-resume marker are removed.
5. Open Clients are told that the Session left the list.

Deleting does **not** touch attachments stored elsewhere by DSH, files the conversation produced in the project, or worktrees it created. Those follow DSH's own retention rules and are not part of Trash.

The draft **New Session** placeholder is not an ordinary Session row: DSH does not offer row actions or a context menu for it, so it cannot be deleted here. It becomes deletable once it is a Session.

### Lifecycle and uninstalling

Trash lives in a local folder owned by this plugin. Turning the plugin off or uninstalling it hides the Trash UI but leaves the folder in place. Re-enabling the plugin brings the entries back. There is no automatic expiry: entries stay until you restore or permanently delete them.

### Known limitations

- **One DSH Host per `DSH_HOME`.** The plugin serializes its own operations inside one Host process, but it does not take DSH's cross-process JSONL write lease. A second Host using the same session store can open or keep writing a Session while its directory is being moved. Keep one Web Host running for a profile.
- **JSONL session store only.** SQLite-backed persistence (and any store without one moveable JSONL directory per Session) is refused rather than guessed at.
- **Live-session teardown uses private DSH 0.3.0-rc.4 ownership capabilities.** DSH has no public "close this live Session" API, so the Host half uses the same registry ownership entry points as DSH's own Agent lifecycle. Before touching a **live** Session or one with live hidden descendants, it checks that those methods exist; if a future DSH removes or reshapes them, live deletion refuses with a clear error and saved Sessions remain deletable. A behavior change that keeps the same method names cannot be fully detected, so revalidate live deletion after upgrading DSH.
- **Restore is best-effort for metadata.** Session files and the record needed to put them back are kept intact. If a recorded Workspace no longer exists, the Session is restored ungrouped; if its archive/pin state cannot be reapplied, the Trash page reports the incomplete restore.
- **No automatic cleanup.** Trash has no retention window or scheduled sweep. Restore or permanently delete entries yourself.
- **Unreadable entries are skipped.** If an entry's metadata is missing or corrupt, it is not listed and is left untouched by Delete all.

## Implementation notes

- **Host** (`index.js`): the public operations live in `SessionTrash`. All mutations are serialized. Deleting uses the same `workspace/session-activity` and `workspace/session-stop` seams as the official Archive action, then closes a live writer in the same order as DSH's own Agent lifecycle before moving files. Restore validates that every recorded source exists, that no conflicting Session or directory exists, and that every path remains inside the Session store. Session directories are never addressed by untrusted path input; Trash entry IDs are plugin-generated UUIDs.
- **Routes**: `/__dsh-session-trash/{state,delete,restore,restore-all,purge,empty}` are registered on `ctx.webServer` with `auth: 'required'`. Every operation additionally checks for the owner principal. This avoids depending on generated Remote descriptors, which a build-free plugin cannot produce.
- **Client** (`client.js`): registers into `sidebar.workspaces.session.row.action`, `contextMenus` plus `contextMenu.icon`, `settings.section` with its matching `settings.section.icon`, and `shell.overlay` for the confirmation dialog. The dialog uses the host's document portal and follows host modal focus/Escape conventions. Theme colors come from `--dsw-alias-*` tokens; all visible copy follows the host locale and ships with English and Chinese dictionaries.
- **Deletion order**: activity check → optional stop request → cancel/wait/close/detach live Session → move directory → clean Workspace, cache, and auto-resume state → emit removal. A failed move attempts to roll back any directories already moved and reports the failure; if rollback also fails, both failures are logged and the Trash entry is left for inspection. If a live Session was already detached, its row reappears after the Client refreshes, and the error says the delete did not finish cleanly.

## Development

```sh
npm test          # Host filesystem/lifecycle tests + Client registration test
npm run check     # syntax, manifest, locale, and resource checks
```

No install step is required for running tests: there are no runtime or development dependencies.
The Host tests use an in-memory DSH fixture and the Client tests use a stub slot host; they do not render the browser UI.

## License

[MIT](LICENSE)
