# POMP

[한국어](README.md) | **English**

**An AI coding partner inside VS Code.** In a view next to the editor, an AI agent reads and changes code, builds, runs tests and debugs for you.
This is the VS Code edition of [POMP](https://github.com/momopanda123/pomp) for Visual Studio. It runs on VS Code 1.95 or later on Windows x64.

| Component | Version | What it does |
|---|---|---|
| POMP | 0.8.1 | The VS Code extension: chat UI, editor tools, approval cards, agents and teams |
| omp | The one installed on your PC | [oh-my-pi](https://github.com/can1357/oh-my-pi) (MIT), the conversation and agent engine. Not part of the VSIX; installed automatically on first use when missing |

![POMP intro](docs/media/pomp-intro.gif)

<!-- howto-videos -->
## Feature videos

Accounts, models and answers in these videos are demo data.

**Editor code integration** — Select code and right-click to put a `file:lines` reference in the chat input, or press `Alt+M` to ask on the spot.

![Editor code integration](docs/media/howto-code-ref.gif)

**File Explorer integration** — Multi-select files and folders and right-click to insert path references. You can also drag them into the chat, from VS Code or from Windows.

![File Explorer integration](docs/media/howto-explorer.gif)

**Approve a code fix** — Review the proposed diff on the approval card. Once allowed, the change goes straight into the editor buffer; saving stays with you.

![Approve a code fix](docs/media/howto-fix.gif)

**Live follow, change marks and POMP bookmarks** — Turn on Live (`Alt+L`) and bookmarks (`Alt+K`): the editor follows each edit and marks changed lines with `+`/`−`. Click a mark to compare before and after, and to revert.

![Live follow, change marks and POMP bookmarks](docs/media/howto-live.gif)

<table>
  <tr>
    <td align="center" valign="top" width="50%"><b>Inline completions &amp; AI summary captions</b><br>Accept the suggestion that appears while you type with <code>Tab</code>, and click the AI summary caption on a declaration to explain it in place.</td>
    <td align="center" valign="top" width="50%"><b>Add to knowledge</b><br>Save selected lines as named knowledge and include them with chats and agents.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-editor-ai.gif" width="100%" alt="Inline completions &amp; AI summary captions"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-knowledge.gif" width="100%" alt="Add to knowledge"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>Context basket &amp; breakdown bar</b><br>Add files and knowledge to the basket with <code>@</code> mentions and see what fills the context, category by category.</td>
    <td align="center" valign="top" width="50%"><b>Steer (Send now) &amp; <code>/btw</code></b><br>Steer a running turn with Send now on a queued message, and ask side questions with <code>/btw</code> without interrupting the work. Each conversation keeps its own <code>/btw</code> panel across tab switches.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-basket.gif" width="100%" alt="Context basket &amp; breakdown bar"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-steer.gif" width="100%" alt="Steer (Send now) &amp; /btw"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>Reasoning modes (<code>Ultra</code> · <code>Persistent</code>)</b><br>Pick submodels and thinking levels in <code>Ultra</code>, or switch on <code>Persistent</code> (∞) with a time limit for longer tasks. Both modes can be combined.</td>
    <td align="center" valign="top" width="50%"><b>Screen control (Computer Use)</b><br>Turn on screen &amp; input control per conversation and approve each action. By default one conversation holds it per PC; <code>pomp.computerMultipleConversations</code> allows multiple conversations at once.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-modes.gif" width="100%" alt="Reasoning modes (Ultra · Persistent)"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-computer.gif" width="100%" alt="Screen control (Computer Use)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>Agent/team tabs &amp; rewind/retry/fork/forward</b><br>Open role agents or teams in their own tabs, and copy, rewind, retry, fork or forward a turn to another conversation right from a reply.</td>
    <td align="center" valign="top" width="50%"><b>Advisors</b><br>Turn on an advisor to watch the main agent, post review notes in the chat, and keep their history.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-partner.gif" width="100%" alt="Agent/team tabs &amp; rewind/retry/fork"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-advisor.gif" width="100%" alt="Advisors"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>Roles, team setup &amp; run</b><br>Give roles their own avatars and models, group them into a team, and run it.</td>
    <td align="center" valign="top" width="50%"><b>Work tab (workflows &amp; code check)</b><br>Track conversation and saved workflows, see errors and agent findings in Code check, and send the selected ones to be fixed.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-team.gif" width="100%" alt="Roles, team setup &amp; run"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-work.gif" width="100%" alt="Work tab (workflows &amp; code check)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>Automation rules</b><br>Trigger notifications, chat messages, workflows or scripts on events such as failed builds or schedules.</td>
    <td align="center" valign="top" width="50%"><b>Tools tab (conversation, skills, MCP, rules)</b><br>Manage per-conversation tools, skills, MCP servers, knowledge and rules in one place.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-automation.gif" width="100%" alt="Automation rules"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-tools.gif" width="100%" alt="Tools tab (conversation, skills, MCP, rules)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>Accounts, model selection &amp; usage</b><br>Connect subscriptions (including Antigravity ACP), assign a model to each role, and check usage below the input.</td>
    <td align="center" valign="top" width="50%"><b>Remote model sharing &amp; connection</b><br>Use the models of another PC with its address and one-time code. Demo connection details.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-accounts.gif" width="100%" alt="Accounts, model selection &amp; usage"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-remote.gif" width="100%" alt="Remote model sharing &amp; connection"></td>
  </tr>
</table>
<!-- /howto-videos -->

## POMP and omp

- **omp** is the engine: model calls, the tool-call loop, subagents, skills and MCP, conversation history. POMP runs the official omp installed on your PC. It looks at the path in the `pomp.ompExecutablePath` setting, then `PATH`, then the usual install folders, and installs omp with the official install script on first use when there is none (needs an internet connection). The script runs only when it matches the SHA-256 pinned in POMP.
- **POMP** connects omp to VS Code: the editor, workspace, build and test tasks, debugger and Git become the agent's tools, and every change or run waits for an approval card.
- The omp version is not pinned. POMP never changes an omp that is already installed; you update it yourself. **POMP: Show Engine Status** shows the path and version in use.

## Features

| Feature | What it does |
|---|---|
| Right from the editor | Put the selected code in the chat from the right-click menu or with a shortcut; **Ask POMP** asks in place. |
| Operating VS Code | The agent runs VS Code commands itself after your approval, for example opening a local page in Simple Browser, opening a file or starting the debugger. |
| Only what you approve | Changes are shown as a diff; only what you allow goes into the editor buffer. Saving stays with you. |
| Live marks | The editor follows the agent's edits in any language and marks changed lines with `+`/`−`; click one for a before/after comparison and **Revert**. |
| POMP bookmarks | Each request leaves the first changed line of each file in a per-conversation folder of the **POMP Bookmarks** view of the **POMP** button on the left. |
| Drag and drop | Files dropped on the chat, from the VS Code Explorer or Windows Explorer, go into the input and the context basket together. |
| Context basket · knowledge | Put files, folders and symbols in the basket as the scope of a question; keep selected lines as knowledge to send along. |
| Steer · BTW | While the agent works, **Send now** on a queued message (or `/steer`) delivers it to the running turn; `/btw` asks a side question without touching the work, kept per conversation tab. |
| Cross-chat forward · `chat_sessions` | **Forward** a reply's turn to another agent or team tab, or paste a copied session ID so the model can read other workspace conversations and send messages to them after approval via `chat_sessions`. |
| Reasoning modes | Toggle `Persistent` (time/token-bounded long runs), `Ultra` (parallel submodel delegation) and `Fast` independently, including `Persistent + Ultra` together. |
| Agents · teams · advisors | Hand work to role agents and teams; advisors watch the work and comment. |
| Work · History · Tools tabs | Conversation plans, saved workflows, code checks and automation; delegated task tracking in the **History** tab; conversation tools, skills, MCP, knowledge and rules. |
| Accounts · models | Subscription sign-in, API keys or your own model server; pick a model per chat and agent and see usage. |
| Remote tab | A PC without internet borrows the models of a signed-in PC on the same network, with a connection code. |
| Messenger remote control | Continue conversations from Telegram, Discord, Slack, Mattermost, Matrix or an in-house messenger, answer approvals there, and route each room to an agent or team. |
| 15 languages | English, Korean, Japanese, Chinese (Simplified and Traditional), German, French, Spanish, Portuguese (Brazil), Italian, Russian, Polish, Czech, Turkish and Norwegian. POMP follows the VS Code display language; the `pomp.language` setting overrides it. |
| Together with Visual Studio | The project's `.pomp` folder (agents, rules, skills, knowledge) is shared with POMP for Visual Studio. **Sync Conversations and Work History with Visual Studio…** in the Command Palette brings the conversations over. |

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/media/chat-explain.png" width="260" alt="Explaining selected code"><br>Explaining selected code</td>
    <td align="center"><img src="docs/media/approval-card.png" width="260" alt="Approval card"><br>Approval before running</td>
    <td align="center"><img src="docs/media/partner-delegation.png" width="260" alt="Delegating to an agent"><br>Delegating to an agent</td>
  </tr>
</table>

![POMP in VS Code](docs/media/vscode-overview.png)

## Install

Requirements
- Windows 10/11 x64 with VS Code 1.95 or later (desktop). Remote windows such as WSL and SSH, and the web version, are not supported.
- An AI model provider account (subscription sign-in) or an API key

Steps
1. Install **POMP (VSCode-Win)** (`momopanda123.pomp-vscode-windows`) from the VS Code Marketplace, or get `pomp-vscode-<version>-win32-x64.vsix` from GitHub Releases (or [build it](#build)). A PC without omp needs an internet connection on first use.
2. To install from a VSIX file, open the **Extensions** view and choose `…` > **Install from VSIX…**, or run
   `code --install-extension pomp-vscode-0.8.1-win32-x64.vsix`
3. Press the **POMP** button in the Activity Bar on the left (or `Shift+Alt+Q`). The chat opens in the right side bar, in VS Code 1.105 and earlier on the left. The Accounts
   tab opens the first time: sign in or enter an API key to start. A PC without internet connects to another PC's models in the Remote tab.

## Quick start

1. **Ask about code.** Select some code and press `Alt+M`; `Enter` sends the question to the chat.
2. **Chat.** `Enter` sends, `Shift+Enter` adds a line, `@` mentions files, folders and symbols, `/` lists commands. Choose the model, thinking level and permission mode below the input.
3. **Approve changes.** An approval card appears when the agent wants to change a file or run something. An applied change undoes with one `Ctrl+Z` per file.
4. **Hand work to an agent.** Click `+` in the tab row of the chat and pick a role (for example **reviewer**) for a conversation of its own.

## Shortcuts

| Keys | Action |
|---|---|
| `Shift+Alt+Q` | Open POMP |
| `Shift+Alt+N` | New conversation |
| `Shift+Alt+I` | Add the current file to the context |
| `Shift+Alt+L` | Set the request scope |
| `Alt+M` | Ask POMP |
| `Alt+/` | Add the selected lines to knowledge |
| `Alt+J` | Switch focus between editor and chat |
| `Alt+;` / `Alt+'` | Open the context basket / toggle editor context |
| `Alt+L` / `Alt+K` | Toggle Live edit following / POMP change bookmarks |
| `Ctrl+Alt+T`, `Alt+,` / `Alt+.` | Send-target (agent or team) list / previous and next target |
| `Enter` / `Ctrl+Enter` | Send the message (queued while the agent works) / deliver it to the working agent now (same as `/steer`) |
| `Alt+Q` | Choose the permission mode |
| `Alt+A` / `Alt+D` | Allow / deny the approval card |

Change any of them in the `pomp.shortcuts` settings. A blank value means no key.

## Build

On Windows you need the .NET 10 SDK and Node.js 22.12 or later.

```powershell
powershell -NoProfile -File build\build.ps1
```

The result is `artifacts/pomp-vscode-<version>-win32-x64.vsix`.

## Documentation

These documents are in Korean.

| Document | Contents |
|---|---|
| [Feature parity](docs/FEATURE_PARITY_MATRIX.md) | How each feature of POMP for Visual Studio works in VS Code, with the differences and limits |
| [Host RPC](docs/HOST_RPC_PROTOCOL.md) | The protocol between the extension and its Windows host |
| [Upstream provenance](docs/UPSTREAM_PROVENANCE.md) | What each release took from the original and what it changed |

## Safety

- The default approval mode asks every time (`Always ask`). File changes, builds, tests, shell commands, Git and debugger actions run only after
  approval. "Allow for this session" and "Always allow" stop asking for that tool.
- Allowing a subagent (`task`) lets it run to the end without asking per tool; the approval card says so.
- POMP does not start in VS Code's Restricted Mode. Even in a trusted folder, review the repository's tool rules, MCP settings and other executable
  configuration in the trust card.
- By default only one conversation on the PC holds screen control. Enabling `pomp.computerMultipleConversations` allows multiple conversations to keep it on, while serializing captures and inputs one at a time and blocking screen access while another conversation waits on an approval or dialog.
- POMP is not an OS sandbox.
- Messenger remote control answers only paired users and, by default, asks for every tool approval. "Always allow" cannot be granted from a messenger.
- The network tools (web search, URL reads, GitHub, browser) are allowed by default and logged; the setting `pomp.blockOmpNetworkTools` turns them off.
- Usage statistics stay in the extension's storage folder on this PC and are never sent anywhere.

## License

**POMP** is source-available software under the **PolyForm Noncommercial License 1.0.0**: free for personal and noncommercial use, no commercial use.
See [`LICENSE.txt`](LICENSE.txt).

POMP's conversation and agent engine **omp** is the official **MIT-licensed** release of [oh-my-pi](https://github.com/can1357/oh-my-pi). The VSIX contains no `omp.exe` or Bun runtime. The notices of the bundled components are
in `THIRD-PARTY-NOTICES.txt` in the VSIX.

Other companies' product and service names in this document and in the product are trademarks of their owners. POMP is not affiliated with them and
uses the names only to refer to what it works with.
