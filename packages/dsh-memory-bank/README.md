# dsh-memory-bank

Persistent memory, structured vault, diary archive, and session recall for **DeepSeek Harness (DSH)**. Part of the [DSH Plugins](https://github.com/Asti-Z/dsh-plugins) monorepo.

## Features

- **Per-preset persistent files**
  - `SOUL.md` — identity / persona notes for the preset
  - `USER.md` — what the agent knows about the user
  - `MEMORY.md` — the agent's durable notes
- **Structured vault**
  - searchable entries with title, tags, keywords and timestamps
  - tag pool, merge, export/import, health check
  - daily diary archive and newest-day digest injection
- **Memory and recall tools**
  - `memory`, `memory_save`, `memory_recall`, `memory_archive`, `memory_tags`
  - `memory_checkup`, `memory_merge`, `memory_export`, `memory_import`
  - `memory_refresh`, `memory_pin`, `memory_unpin`, `memory_source`, `memory_digest`
  - `session_search` for recalling archived session history after compaction
- **Browser UI**
  - a **Settings → Memory Vault** section and a first-class sidebar page for browsing, editing, diary and import/export
- **Safety**
  - atomic writes, timestamped `.bak` snapshots, drift detection for externally edited files
  - no network calls from this plugin

This package contains **only the memory capability**. It does not install any agent presets, roleplay personas, or compaction policy.

## Install

This package is maintained in the [DSH Plugins monorepo](https://github.com/Asti-Z/dsh-plugins). The repository root is not a plugin package, so install this subpackage from its commit-pinned Git address.

Copy the current `dsh-memory-bank` address from the [repository install table](https://github.com/Asti-Z/dsh-plugins#install). It has this form:

```text
git+https://github.com/Asti-Z/dsh-plugins.git#<full-commit>&path:/packages/dsh-memory-bank
```

In DSH, open **Plugins → Add plugin**, paste the address, and install. No npm account is required; DSH fetches the plugin and its runtime dependencies directly.

## Compatibility

- DeepSeek Harness: `>=0.2.2-rc.5`
- Node.js: `>=22`

The plugin uses the host-provided services `tools`, `systemPrompt`, `agentPresets`, and the web/client module system. It does not bundle or replace DSH core packages.

## Data locations

The plugin stores data under `$DSH_HOME` (default `~/.dsh`):

```text
$DSH_HOME/
  memories/                      # fallback when a session has no preset
    MEMORY.md
    USER.md
  presets/<presetId>/
    SOUL.md
    USER.md
    MEMORY.md
    vault/
      entries.jsonl
      tags.json
      settings.json
      diary/YYYY-MM/YYYY-MM-DD.md
```

All data stays local on the machine.

## Configuration

Settings are available from **Plugins → Memory** and exposed as volatile config fields:

| Field | Default | Meaning |
|---|---:|---|
| `memoryCharLimit` | `12000` | Character budget for `MEMORY.md` injection |
| `userCharLimit` | `8000` | Character budget for `USER.md` injection |
| `memoryNudgeInterval` | `10` | Steps between memory-save reminders; `0` disables |
| `backupKeep` | `5` | Number of `.bak` snapshots kept per memory file |
| `recentSessionMessages` | `6` | Messages copied from the most recent previous session for continuity |
| `recentSessionChars` | `2000` | Character budget for that recap |

The `/memory on|off|status` command controls injection for the current session (in-memory switch).

## Privacy and security

- No telemetry, analytics, or external network requests.
- Memory content is injected into the model's prompt; do not store secrets you would not send to the configured model provider.
- Vault entries and diary files are plain local files. Back up or export them before reinstalling or changing machines.

## Development

The package is plain ESM JavaScript, with no build step.

```bash
node --check index.js
node --check client.js
npm pack --dry-run
```

## License

MIT — see [LICENSE](./LICENSE).
