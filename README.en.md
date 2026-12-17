<div align="center">
  <img src="assets/IdeaLoom-1024.png" width="88" alt="IdeaLoom">
  <h1>IdeaLoom</h1>
  <p><strong>Trace decisions, alternatives and open questions from AI conversations on a native Mac canvas.</strong></p>
  <p><a href="README.md">简体中文</a> · <a href="#quick-start">Quick start</a> · <a href="#connect-a-client">Connect a client</a> · <a href="#data-and-privacy">Data and privacy</a> · <a href="LICENSE">MIT</a></p>
  <p>macOS 13+ · Apple Silicon and Intel · Swift / AppKit / SwiftUI</p>
</div>

![The sample exhibit plan branches into timed admission and a second ticket lane.](assets/canvas.png)

> Why did we choose timed admission last week? What happened to the extra ticket lane?

IdeaLoom groups related discussions into topics. Follow the purple path to see what you decided, then open a branch to revisit an alternative. In the sample exhibit plan, selecting Saturday’s trial reveals the hourly schedule, the two walk-in places and the question to check next. Can visitors get in within ten minutes?

## Quick start

Use macOS 13 or later, Xcode or Command Line Tools with Swift and the macOS SDK, and **Node.js 24+ with npm**. The build compiles a universal application and its connection helper.

```sh
git clone https://github.com/MolMind/IdeaLoom.git
cd IdeaLoom
npm ci
npm run build:native
open native/release/IdeaLoom.app
```

An empty library opens with a fictional exhibition plan. You can explore it without signing in, connecting a client or starting a web server. The build also produces `native/release/IdeaLoom-macOS-preview.zip`. Local builds use an ad hoc signature and have not been notarized by Apple.

| Task | How |
| --- | --- |
| Find a discussion | Press `⌘K` to search topics, titles and card text. Use `⌥⌘K` from another app. |
| Trace a decision | Select a card to highlight its neighbors. Expand the title to read the details. Click the background to see all cards. |
| Arrange the canvas | Drag cards and pinch to zoom. Auto-layout clears manual positions for this topic, groups branches and routes lines around cards. |
| Return later | Pin or archive topics in the sidebar. Reopen a closed window from the menu bar. |

<details>
<summary>See a focused decision and its supporting cards</summary>

![The decision to try timed admission with the relevant cards highlighted.](assets/decision.png)

</details>

## Connect a client

Open the connection panel at the bottom left of the canvas. Select your client, review the plugin source and permissions, and complete the client’s approval flow. The guides below are included in this repository.

| Client | First connection |
| --- | --- |
| [Codex](integrations/guides/en/harness-codex.txt) | Review and enable the IdeaLoom `UserPromptSubmit` and `Stop` hooks in Settings. |
| [Claude Code](integrations/guides/en/harness-claude-code.txt) | Check your sign-in and review user-level hooks alongside existing settings. |
| [DeepSeek Harness](integrations/guides/en/harness-deepseek.txt) | Check version compatibility, confirm installation and enable the plugin in the native manager. |
| [Grok Build / Cursor](integrations/guides/en/harness-grok-build.txt) | Reload the desktop window. Follow the separate terminal steps for the TUI. Enable one at a time. |

**Verify a real turn.** Start a new conversation and discuss a concrete decision, such as trying timed admission on Saturday because the entrance is too narrow for another lane. Check the latest processing receipt and the topic revision in IdeaLoom. Approval grants permission to run. Repeated conclusions may produce no new cards. See [verification coverage](integrations/guides/en/harness-verification.txt) for each client.

**Revisit an existing conversation.** Send this request in the original thread. Results depend on what the client can still see.

```text
Organize this conversation in IdeaLoom. Use only the visible thread. Separate my decisions
from your suggestions. Keep the reasons, deferred options and open questions.
Do not scan other conversations or include credentials.
```

## Data and privacy

- The adapters write topic snapshots to `~/IdeaLoom/` and keep capture state and local databases in `~/.idealoom/`. Layouts, examples and legacy records live in `~/Library/Application Support/IdeaLoom/`. Keep these folders private.
- Reading and layout run locally. Automatic capture uses the connected client’s model. It may send conversation context to the model provider and incur usage charges. Review that client’s data policy before connecting.
- Capture starts with new turns after setup. Pausing refresh or quitting the Mac app can leave plugins running. Disconnect the client or disable the plugin and hooks in the host to stop capture.

## Development

| Directory | Purpose |
| --- | --- |
| [native/](native/) | Windows, topics, search, layout, routing and local storage |
| [connect/](connect/) | Bundled macOS connection helper |
| [integrations/](integrations/) · [src/](src/) | Adapters, extraction, publishing, receipts and the local service |
| [resources/](resources/) · [public/snapshot.js](public/snapshot.js) | Icons, translations, reading rules and the shared snapshot format |
| [scripts/](scripts/) · [test/](test/) | Packaging, checks, fixtures and regression tests |

```sh
npm test
npm run test:native
```

The native checks need a logged-in graphical macOS session and use isolated fixtures. Please include a regression test for changes to branches, cycles or long labels. Use fictional data in screenshots.

The [website](https://molmind.cn/ideaLoom/) and [Docs](https://molmind.cn/ideaLoom/docs?lang=en) live in a separate repository, `IdeaLoom-web`. You can build the app without access to it. The standalone build includes a local service for the connection helper and uses the native app for viewing topics. Maintainers who need the legacy browser canvas can run `npm run build` in the Web repository, then run `IDEALOOM_VIEWER_DIR=../IdeaLoom-web/dist npm run build:native` here.

## License

IdeaLoom source code is available under the [MIT License](LICENSE). [Tabler icons](resources/tabler-icons.svg) retain their original MIT notice. Client names and logos belong to their respective owners.
