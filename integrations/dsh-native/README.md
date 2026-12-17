# IdeaLoom native autosave for DeepSeek Harness

Reusable bundle **`@local/idealoom-dsh-native@1.0.10`**, plugin row `idealoom-dsh-native`, connection/harness ID **`deepseek-harness`**. DeepSeek Harness / DSH / DeepSeek Harness Desktop are host names, not interchangeable package or connection IDs. Prefer this existing implementation over developing another plugin. The host-specific Agent guide is `docs/harness-deepseek.txt` in the IdeaLoom release/source tree.

## Compatibility and authorization

The manifest deliberately targets **DSH 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0-rc.2 only**, with Node.js 24+. The installed DSH 0.2.2-rc.5 documentation and source were inspected for bundle metadata, native session events, Agent creation and scoped tool restrictions. This is not a claim that every DSH version, operating system, profile or model has been tested. The subprocess adapter uses POSIX process groups (macOS/Linux); Windows operation is not established. It now uses `process.execPath`, setting `ELECTRON_RUN_AS_NODE=1` for Desktop Electron, rather than requiring a machine-specific Homebrew Node. The inspected Desktop runtime supplies Node 24.21.0 / Electron 44.7.0; portability tests do not establish real native-turn success on additional hosts.

Installation is native in-process Host code, outside the workspace sandbox, affecting every session of the selected profile. Explain data access, model costs and this scope, and obtain explicit authorization before installing, enabling, replacing or removing it. A generic “connect IdeaLoom” request is not blanket authorization to install full-trust code. Do not change sandbox policy, create compatibility exemptions, approve scripts or hand-edit the profile to bypass a refusal. This package has no dependencies or install/build scripts.

## Auxiliary token accounting (1.0.3+)

Only this plugin's own extraction agents are metered from native `agent/assistant-stream` frames, including retries and failed/cancelled attempts. DSH input/cache counters are disjoint: normalized input includes cache reads/writes; cache hits are an input subset and reasoning is an output subset, never added twice. Native request IDs are hashed, duplicate frames do not add usage twice, and missing usage stays unknown rather than zero. A separate connector `usage` call persists accounting even if parsing or publishing fails; it cannot verify/reactivate a connection. No user-session token totals, personal logs or historical scans are used. Counts start after the complete matching plugin/runtime is installed and activated with permission; updating only the viewer does not meter old collectors. Force-kill, unreported native usage and persistent I/O failure can leave incomplete totals. This release has isolated native-frame tests, not a newly deployed real-model billing test.

## Install an existing release

Use the trusted IdeaLoom release's `idealoom-deepseek-plugin.tgz`, checking its SHA-256 against that release's `SHA256SUMS` from the same user-confirmed source (a checksum from the same compromised origin is not an independent signature). Inspect the packed package manifest; its name must be `@local/idealoom-dsh-native`, not a guessed registry package. No npm publication of this private/local name is asserted.

Prefer **Plugins → Add plugin** or the authorized `plugin_manager` `install_bundle` action with the **absolute local tarball path**. The same operation accepts an absolute directory containing this manifest. Directory installs link the checkout: retain its complete directory, do not move/delete it, and restart/reload according to the Host result after code changes. A tarball contains its own runtime and does not depend on the IdeaLoom checkout.

For a non-Desktop CLI profile managed by the user, the inspected CLI spelling is singular:

```sh
dsh plugin --profile <actual-profile> add /absolute/path/idealoom-deepseek-plugin.tgz
# Or: dsh plugin --profile <actual-profile> add /absolute/path/dsh-native
```

Do not use `plugins add`, run pnpm in the profile, or assume an ordinary CLI can manage Desktop's reserved profile. Desktop package operations belong to its application. Check `application`, `warnings` and `nextStep`: saved/installed does not mean running; `restart-required`, `failed` and `overridden` are not live activation. Do not overwrite or reinstall an already-active package silently.

## Configuration and registration

There is **no exported `Config` schema and no required plugin configuration field**. The bundle patch inserts `config: {}`. Required runtime capabilities are the Host's `agents`, `sessions` and `tools` services, a usable selected conversation model, and write access to the intended local IdeaLoom directories. Do not invent API-key, endpoint, project-directory or permission settings. Model credentials stay managed by DSH; none are copied into the bundle.

After authorized activation, use Node 24+ to run the **installed/extracted package's** connector (absolute path; no repository cwd required):

```sh
node /absolute/path/dsh-native/runtime/harness-connect.mjs attach deepseek-harness
node /absolute/path/dsh-native/runtime/harness-connect.mjs read deepseek-harness
```

If only the inspected Desktop Electron runtime is available, use its actual executable path with `ELECTRON_RUN_AS_NODE=1`, not a guessed Homebrew path. New registration is `automatic + configured`, not verification. Use the same environment for registration and the DSH Host: optional `IDEALOOM_PRIVATE_DIR` changes the private runtime/database/receipt root (default `~/.idealoom`), `IDEALOOM_DATA_DIR` changes the display graph root (default `~/IdeaLoom`), `IDEALOOM_VIEWER_PORT` selects the first of ten loopback ports (default 4173), and `IDEALOOM_NO_OPEN=1` suppresses opening a browser. These are environment variables, not plugin Config keys. Private and display directories must remain separate; there is no browser directory grant to configure. The plugin always suppresses unsolicited browser opening in its background subprocesses.

## Data, native events and model calls

Only a completed native `turn/end` with a `turn/start` and real human `user/message` observed after activation qualifies. In-progress installation turns, cancelled/interrupted answers, internal extractor Agents and other subagents do not count. The listener does not enumerate sessions, search transcripts or replay historical logs.

The adapter reads existing topic summaries and selected full topics, then calls the conversation's selected model through independent native Agents. Current user/final-assistant text is capped at 16,000 characters each. Those Agents have no permitted tools and cannot search files/history; their ordinary DSH session/request logs nevertheless contain the model-visible current text and related graph data. Do not promise “no chat data ever persists”: the plugin receipt omits chat, but the Host's ordinary model logging remains. Auxiliary requests incur the provider's normal charges and transmit that input to the selected model provider. The planner deduplicates/revises topics, requires current-turn quotes for substantive changes, and keeps other Harness topics read-only. Recognized credentials cause a skipped turn; the heuristic is not a guarantee of complete secret detection. Avoid secrets and unrelated personal information in conversations intended for archiving.

The pending texts are memory-only and cleared after processing. Private `capture.sqlite`, extracted runtime and viewer assets live under the private root. Display snapshots are under the graph root. The receipt `dsh-native-status.json` in the private root records timestamps, hashed session ID, native turn ID and changed topic IDs/revisions, not conversation text. Local SQLite/file writes and a loopback viewer are required; no extra remote IdeaLoom service or credentials are required by this adapter.

## Verify with a real new conversation

Start a fresh ordinary session after activation and finish a real user turn with useful, non-sensitive content. Installation/registration/`listening-unverified` is only pending. The callback alone can reach `publish`; do not invoke it manually, manufacture events, simulate a worker or replay history as a substitute. No-value turns may legitimately produce zero cards.

Check a **new** `verified-native-publish` receipt with the expected time/native turn, then connector `read`, connection identity/status and changed topic revisions. An old `connected` receipt does not prove current health. Open the returned `viewerUrl` and confirm the intended graph changes; without browser control ask the user to confirm rendering. Repeat in another directory and in a no-project session before claiming those scopes. Only evidence for the actual host/version/profile/model and tested scope may be reported as verified. Package/lifecycle tests use isolated fixtures and do not prove real DSH model extraction, native event delivery or browser rendering.

## Disable/remove without deleting knowledge

Use the Host manager to disable this plugin/bundle first. Wait for unload and its `stopped` receipt (or required restart), then run the package connector's `detach deepseek-harness`. Topics remain. If removing the package, detach before removal or retain an extracted verified connector to do so afterwards. Remove with the Host manager using the actual bundle name, not by deleting profile files. Removing a connection in the viewer stops acceptance but does not uninstall native code; uninstalling native code alone may leave an old connected receipt. Do not delete the graph, private database or unrelated connections as part of uninstall.

Unload cancels in-flight extractor work and the POSIX connector process group; an already-committed publish cannot be undone. The adapter checks connection timestamps before publishing and the storage transaction rejects disconnected connections, but there is no atomic generation token. Do not rapidly detach/reattach while old work is running: disable and wait for stopped first. Failures must be reported from the latest receipt, not masked by an old successful one.

## Maintainer distribution interface

`distribution.json` is the builder contract: `artifact`, `harness`, generated source-to-package mappings, and `requiredFiles`. Build the latest connector, stage this complete package, replace `runtime/harness-connect.mjs` with that build's `dist/harness-connect.mjs`, and replace `snapshot.js` with `public/snapshot.js`. Do not ship the old checked-in connector merely because it imports successfully. The connector embeds storage/server/web modules; it must come from the same release as the downloadable runtime and graph schema. A standalone bundle needs no checkout or postinstall downloads.

Run `npm pack --ignore-scripts` on the staged package; inspect the actual packed file list against `requiredFiles`, including manifest, patch, both locales, icon, README, planner, snapshot, runtime-options and bundled connector. Rename/copy its output to `idealoom-deepseek-plugin.tgz` and generate release SHA-256 integrity metadata. `test/dsh-distribution.test.js` checks actual pack contents, relocated module load, receipt-root isolation, and bundled connector storage startup without changing a DSH profile or claiming native verification. The release builder must additionally assert that packed generated files match the newest build inputs. Code replacement/relinking requires the Host's supported reload/restart path; Client HMR alone does not establish updated Host code.
