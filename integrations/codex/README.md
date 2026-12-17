# IdeaLoom Codex plugin distribution

This directory is an authoring template, **not an installed plugin**. The build function combines it with the same complete runtime kit and installer used by the web distribution. No local Codex/DSH installation or configuration is changed by building or testing it.

## Build interface

`buildCodexPlugin({ kit, installer, version = '0.1.9' })` is exported from `scripts/build-codex-plugin.js`. `kit` is the complete runtime object (including package.json, web assets, and src/codex-plugin-state.js / src/codex-plugin-runtime.js); values may be strings or Buffers. `installer` is the completed harness-connect.mjs bytes. The result contains `files` (Map of marketplace-root-relative paths to Buffer), `archive` (deterministic tar.gz bytes), and `archiveName` (`idealoom-codex-plugin.tar.gz`). Generate before appending the resulting archive to web assets to avoid self-embedding.

The archive is a **local marketplace root**, not a public-directory upload ZIP or an executable installer:

```text
.agents/plugins/marketplace.json
plugins/idealoom/plugin.json
plugins/idealoom/hooks/hooks.json
plugins/idealoom/scripts/capture.mjs
plugins/idealoom/skills/setup/SKILL.md
plugins/idealoom/docs/harness-codex.txt
plugins/idealoom/harness-connect.mjs
plugins/idealoom/runtime/{complete shared kit}
```

## User-controlled installation, not performed here

1. Extract into a dedicated directory. Inspect files and disclosure first.
2. In a compatible local Codex environment, `codex plugin marketplace add /absolute/path/to/extracted-directory` is the documented catalog-registration command. It does **not** install or trust a plugin. Do not invent `codex plugin install` or an archive-upload command.
3. Restart the ChatGPT desktop app; choose **IdeaLoom Local** in the Plugins Directory and manually install/enable **IdeaLoom**. Host installation uses its cached copy, not the marketplace source. Invoke the setup skill or use `scripts/capture.mjs` from the **installed cached plugin**.
4. Grant capture consent, enable IdeaLoom state, then review both native hooks in **Review hooks / Settings > Hooks**. Never bypass review or organization policy. Verify a new real conversation and real worker before saying connected.
5. Disconnect IdeaLoom with the installed script's `disable` before disabling/uninstalling the host plugin, to revoke in-flight workers too. Keep topics.

Official docs currently limit lifecycle-hook plugin installation to **manually installed Codex desktop plugins** and exclude hook packages from the universal public directory. Although CLI supports marketplace management and `/hooks`, this does not prove CLI plugin installation or equivalent all-surface hook support. The tested desktop CLI (0.177.1) installed the registered package with `codex plugin add idealoom@idealoom-local`. Check availability with `codex plugin add --help` before using this route on another installation.

## Configured state and trust

The wrapper validates the installed root manifest and exact two-hook definition, requires explicit IdeaLoom enablement in a private activation record, and invokes the existing `viewer-hook` / `viewer-worker` path. The existing collector rechecks that record, installed runtime provenance, and hook definitions before capture, claims, retry, and publish. It keeps existing event bounds, session/turn pairing, read-only extraction sandbox, recursive hooks/plugins disabled in the worker, no-history policy, and configured-to-connected transition.

The activation record proves **IdeaLoom configuration**, not Codex enablement or native trust. The host is the authority for those and won't launch unreviewed bundled hooks. The implementation never writes host config, hooks.json, hook trust, marketplace settings, or managed requirements. Host disable stops future events; explicit IdeaLoom disable also invalidates queued/in-flight workers. A same-user process can invoke a hook script directly, just as with legacy command hooks; simulated inputs are test data, never live authorization or connection evidence.

## Auxiliary token accounting (0.1.1+)

The shared worker requests native `codex exec --json` events only from its own fresh auxiliary invocation. It records `turn.completed.usage` input/output/cache counters, never the original user's chat/session/account total. Cached input is already included in input; reasoning/cache-write details are not added again. Native incomplete/missing values, failed turns and interrupted calls stay unknown, not zero. Complete usage is preserved independently of result parsing and publishing, and repeated terminal events do not add it twice. A private per-call ledger is mirrored as cumulative connection metadata; topics do not multiply it and removing a connection does not erase already-spent tokens. Update the complete package/runtime with normal permission and native hook re-review; old collectors cannot be metered by replacing only HTML. No history scan or new provider credentials are needed. Isolated fake-executable tests are not live Codex billing validation.

## Evidence and limitations

**Preview 0.1.9** distinguishes capture progress and processing failures. Verify it and the suggestion behavior introduced in 0.1.7 in a fresh session. **0.1.6** verified automatic save on macOS 27.3 with the desktop app (26.1209.22210) bundled CLI 0.177.1 after native hook re-review. **0.1.5** (2026-12-14) verified a manually sent desktop follow-up and a bundled-CLI conversation: receipts, auxiliary token usage, and the updated map were confirmed in Chrome.

The first tool-created desktop turn had no matching queue entry. The first CLI attempt failed during processing. Linux, other project directories, and projectless sessions remain untested. Each installation requires explicit consent, native review, and a fresh conversation. See `docs/harness-verification.txt` in the repository or the installed plugin for the tested build and scope.

Requires macOS or Linux and Node.js 24+. No npm package is published.

Official references checked:

- https://developers.openai.com/plugins/build/plugins.md — portable manifest, OpenAI extension, local marketplace schema/path resolution, CLI marketplace add, manual desktop installation, installed cache, bundled hooks and public-directory restriction.
- https://learn.chatgpt.com/docs/hooks.md — plugin environment, input events, trust/review, script updates requiring review, policy limitations.
