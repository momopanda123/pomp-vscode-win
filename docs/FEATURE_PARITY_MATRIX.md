# POMP for VS Code 기능 대응표 · 5단계

[이관 계획](MIGRATION_PLAN.md)의 기능을 **로컬 Windows x64용 VS Code Desktop**에서 어떻게 사용하는지 정리한다. 본문의 지원 등급은 2026-12-20에 동기화한 **0.7.6 릴리스 전 작업 트리** 기준이다. 이후 `pomp` `v0.7.7`(`dfd8368`)의 [변경 분류와 로컬 반영분](UPSTREAM_PROVENANCE.md)은 아래 T01~T16에서 별도 대조한다. 공통 소스 반영은 VS Code 명령 연결이나 설치본 검증을 뜻하지 않는다.

현재 원본 고정 기준은 `v0.8.1` (`f220373`, 외부 `omp`)이다. [릴리스 대조](UPSTREAM_PROVENANCE.md#릴리스-대조)는 공통 파일, 메뉴·번역, 아이콘 변경을 찾는다. OS와 VS Code가 직접 그리는 사이드바 제목·메뉴 아이콘·하위 메뉴 위치, IME 및 실제 계정은 설치본에서 별도로 확인한다. 이전 실측 결과는 새 버전의 실측 결과가 아니다.

**대화와 작업 기록**: Visual Studio를 닫은 뒤 VS Code에서 `POMP: Visual Studio와 대화 및 작업 기록 동기화…`를 실행한다. 두 호스트가 같은 파일에 동시에 쓰는 방식이 아니다. 마지막 동기화 이후 한쪽에서만 제목을 바꾸거나 이어 쓴 대화는 다른 쪽에서 계속할 수 있다. 양쪽에서 따로 진행했거나 어느 쪽의 제목이 바뀌었는지 확인할 수 없으면 덮어쓰지 않는다. 계정·승인·실행 중인 작업은 공유하지 않는다.

- **동등 지원**: 원본의 사용자 작업과 핵심 동작을 유지한다.
- **대체 UX**: 같은 목적을 VS Code의 다른 화면, 명령 또는 CLI로 달성한다.
- **플랫폼 제약**: 원본 범위의 일부만 가능하거나 별도 OS·런타임·어댑터가 필요하다. 가능한 동작과 제외 항목을 함께 적었다.

경로는 저장소 루트 기준이다. 편집기 API는 `extension/src/`, 대화·권한·도구는 `src/Pomp.Core/`와 `src/Pomp.Tools/`, 둘 사이의 [양방향 RPC](HOST_RPC_PROTOCOL.md)는 `src/Pomp.VSCode.Host/`가 담당한다. **도구 노출은 기능 이름만으로 결정하지 않는다.** `src/Pomp.VSCode.Host/Adapters/VsCodeSupportedTools.cs`가 확장 기능 목록과 로컬 환경을 확인하고, `src/Pomp.Core/Hosting/PompSession.cs`가 등록된 도구를 엔진에 전달한다. 역할·프로젝트 정책·사용자 승인은 별도로 적용된다.

## 설치, 채팅, 작업 영역

| 원본 기능 | 분류 | VS Code에서의 동작과 한계 | 근거 경로 |
|---|---|---|---|
| 독립 설치 및 엔진 실행 | 플랫폼 제약 | Windows x64 VSIX에 자체 포함 .NET 호스트를 동봉하고, 대화·에이전트 엔진은 사용자 PC에 설치된 공식 `omp`를 사용한다. `pomp.ompExecutablePath`, `PATH`, 기본 설치 폴더 순으로 찾으며 없으면 첫 실행 시 SHA-256이 고정된 공식 설치 스크립트로 자동 설치한다. 워크스페이스 폴더 내부의 실행 파일은 거부한다. ARM64, macOS/Linux, SSH·WSL·컨테이너 원격 창 및 브라우저 전용 환경은 지원 범위 밖이다. | `build/build.ps1`, `src/Pomp.Core/Hosting/OmpExecutableResolver.cs`, `src/Pomp.Core/Hosting/OmpInstaller.cs`, `src/Pomp.VSCode.Host/Hosting/OmpInspector.cs`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.cs`, `extension/src/workspace/workspaceManager.ts` |
| ToolWindow, WebView2, 옵션 | 대체 UX | POMP 채팅 뷰는 원본의 채팅 창처럼 오른쪽(보조 사이드바)에 있고, 왼쪽 Activity Bar의 POMP 버튼과 `Shift+Alt+Q`로 연다. 버튼은 책갈피·작업 대상 보기도 왼쪽에 보여 준다. 확장이 오른쪽을 쓸 수 없는 VS Code 1.105 이하에서는 왼쪽 Activity Bar에 있다. 설정과 명령은 VS Code 설정·명령 팔레트를 쓴다. VS Code가 Activity Bar 아이콘을 한 가지 색으로만 칠하므로 원본의 `>_` 모양을 선으로 그린 아이콘을 쓴다. 채팅 색은 원본 `ThemeBridge`와 같은 계산으로 사이드바 테마에서 만든다. 웹뷰는 로컬 리소스·CSP·nonce를 사용한다. 허용된 메시지만 전달하고 임의 확장 명령은 실행하지 않는다. | `extension/package.json`, `extension/src/webview/chatViewProvider.ts`, `extension/src/webview/security.ts`, `src/Pomp.VSCode.Host/Hosting/JsonRpcUiChannel.cs` |
| 채팅·스트리밍·중지·재질문 | 동등 지원 | `chat/send` 후 텍스트·추론·도구 진행 및 턴 종료를 표시한다. 화면의 중지는 `chat/stop`으로 전달한다. 중단한 요청을 자동 재실행하지 않고 사용자가 다시 보낸다. 대기열·실행 중 추가 지시·메시지 작업(복사·되돌리기·재실행·분기·다른 대화로 **전달**), 대화별 `/btw` 패널 유지, 넘친 재생 기록 압축 보관(대화당 32 MiB) 및 `chat/loadOlder` 로딩, 전송 시점의 수신 모델 고정(`Recipient`)도 공통 코어가 처리한다. | `src/Pomp.WebUI/src/App.tsx`, `src/Pomp.WebUI/src/forwardTurn.ts`, `src/Pomp.WebUI/src/protocol.ts`, `src/Pomp.Core/Hosting/PompSession.Ui.cs`, `src/Pomp.Core/Hosting/PompSession.Frames.cs`, `src/Pomp.Core/Hosting/PompSession.MessageActions.cs`, `src/Pomp.Core/Hosting/PompSession.Btw.cs` |
| 대화 탭·기록 복구·승인과 질문 | 동등 지원 | 대화 호스트가 엔진을 소유한다. 뷰를 닫아도 세션을 종료하지 않는다. 다시 열린 뷰의 `ui/ready`에 `host/hello`, 대화 내역, 아직 유효한 승인·질문을 돌려준다. 종료된 호스트를 다시 시작해도 미결 작업을 자동 승인하지 않는다. | `src/Pomp.Core/Hosting/PompConversationHost.cs`, `src/Pomp.Core/Hosting/UiHub.cs`, `src/Pomp.Core/Hosting/PompSession.Recovery.cs`, `src/Pomp.Core/Features/ConversationTabStore.cs` |
| 입력 보조·음성 입력 | 동등 지원 | 입력 예측·단어 완성을 설정할 수 있다. 음성은 엔진이 로컬 기본 마이크로 받아 초안에 넣으며 녹음만으로 메시지를 보내지 않는다. 마이크와 엔진의 받아쓰기 기능이 필요하다. | `src/Pomp.WebUI/src/components/Composer.tsx`, `src/Pomp.Core/Hosting/PompSession.Predictions.cs`, `src/Pomp.Core/Hosting/PompSession.Dictation.cs`, `extension/package.json` |
| Workspace Trust·프로젝트 실행 설정 | 동등 지원 | 제한 모드에서는 확장이 자식 호스트를 시작하지 않는다. 호스트도 미신뢰 루트에서 엔진·도구 실행을 거부한다. VS Code 신뢰 후에도 프로젝트의 실행 설정 검토와 도구별 승인은 유지한다. 저장소 설정으로 전역 실행 권한을 낮추거나 엔진 경로를 바꿀 수 없다. | `extension/src/settingsManager.ts`, `extension/src/rpc/hostClient.ts`, `src/Pomp.VSCode.Host/Hosting/VsCodeHostApplication.cs`, `src/Pomp.VSCode.Host/Hosting/VsCodePompSettings.cs`, `src/Pomp.Core/Features/WorkspaceTrust.cs` |
| 솔루션 탐색기·다중 루트 | 대체 UX | 폴더가 여럿일 때 상태 표시줄에서 하나를 고른다. 폴더가 없으면 원본처럼 확장 전용 폴더에서 채팅한다. 루트 전환 시 `rootGeneration`이 증가하고 이전 요청·승인을 무효화한다. | `extension/src/workspace/workspaceManager.ts`, `extension/src/adapters/workspaceAdapter.ts`, `src/Pomp.VSCode.Host/Rpc/JsonRpcModels.cs`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.cs` |
| VS와 VS Code의 기록·설정 공존 | 대체 UX | 프로젝트 규칙·역할·스킬·공유 지식은 `.pomp/`를 공유한다. 평소에는 `.pomp/local/vscode/`를 분리하고 `host.lock`으로 VS Code 중복 쓰기를 막는다. VS 종료 후 `pomp.syncHistory`로 같은 루트의 대화·첨부·탭·팀 메시지·완료 기록과 저장된 워크플로를 양방향으로 병합한다. 기존 탭 선택과 각 IDE의 설정은 유지한다. VS 네이티브 책갈피, ACP 세션, 인증·승인 및 작업 실행 상태는 교환하지 않는다. | `src/Pomp.Core/Features/ProjectHistory.cs`, `src/Pomp.Core/Features/ExchangePlan.cs`, `src/Pomp.VSCode.Host/Program.cs`, `extension/src/extension.ts` |
| 종료·장애 복구·로그 | 대체 UX | `POMP` 출력 채널과 호스트 재시작 명령을 제공한다. 호스트 연결이 끊기면 대기 요청을 취소한다. 작업 중에 창을 닫으면 원본은 종료 전에 묻지만, VS Code 확장은 종료를 막을 수 없어 다음에 열 때 작업이 중단됐다고 알린다. 표준 입력 종료·부모 프로세스 소실·정상 종료를 감시하고 엔진 수명은 Windows Job Object로 관리한다. | `extension/src/extension.ts`, `extension/src/rpc/hostClient.ts`, `src/Pomp.VSCode.Host/Program.cs`, `src/Pomp.Core/Bridge/WindowsJobObject.cs` |

## 편집기와 변경 보호

| 원본 기능 | 분류 | VS Code에서의 동작과 한계 | 근거 경로 |
|---|---|---|---|
| 미저장 버퍼 읽기·Hashline 편집·Diff·Undo | 동등 지원 | `read_buffer`로 실제 버퍼를 읽고 `edit_buffer_hashline`으로 표시된 원본 줄만 편집한다. 승인 카드의 Diff를 고정하고 URI·문서 ID·버전·편집기 전환·루트 세대·입출력 해시를 검증한다. 거부·변경 시 적용하지 않는다. 파일당 한 `WorkspaceEdit`과 한 번의 Undo이며, POMP는 저장하거나 Auto Save 설정을 바꾸지 않는다. 여러 파일 전체의 원자적 롤백은 아니다. | `src/Pomp.Tools/Tools/ReadBufferTool.cs`, `src/Pomp.Tools/Tools/EditBufferHashlineTool.cs`, `src/Pomp.VSCode.Host/Adapters/VsCodeTextBufferAdapter.cs`, `extension/src/adapters/bufferAdapter.ts`, `extension/src/adapters/editPlan.ts` |
| 디스크 직접 쓰기 보호 | 플랫폼 제약 | 버퍼 편집과 별도다. 기본 `guarded`는 원본처럼 승인 후 저장된 파일 수정과 새 파일 생성을 허용하고, 대상에 미저장 변경이 있거나 편집기 상태를 확인할 수 없으면 차단한다. 승인하는 동안 새로 미저장 상태가 된 파일이 있으면 다시 요청해야 한다. `deny`는 엔진의 `edit`, `write`, `ast_edit`, 단계적 변경 적용 등을 모두 차단한다. 격리 팀과 네이티브 작업자의 작업 사본에는 적용하지 않는다. VS의 재로드 억제를 흉내 내 디스크를 복원하지 않는다. 셸·MCP·외부 프로세스 전체를 가두는 장치는 아니다. | `src/Pomp.OmpExtension/extensions/pre-edit.ts`, `src/Pomp.OmpExtension/lib/vs-state.ts`, `src/Pomp.OmpExtension/extensions/live-edits.ts`, `src/Pomp.Core/Hosting/VsStateWriter.cs`, `src/Pomp.Core/Hosting/PompSession.DiskEdits.cs` |
| Live 추적·따라가기·원복 | 동등 지원 | Live가 켜져 있으면 대화별 변경을 줄 끝 단추·줄 배경·개요 눈금에 표시한다. 사용자의 다른 편집은 표시를 옮기기만 하고, 변경 구간 안을 고치면 `POMP 충돌`이 된다. 단추를 누르면 그 자리에 이전·이후 비교 창이 열리고, 원복은 그 구간만 되돌린다(저장하지 않음, 실행 취소 가능). 표시 위치가 왼쪽이면 줄 번호 옆 여백에 그리며, 여백 클릭을 받을 수 없어 줄에 마우스를 올려 링크로 연다. | `extension/src/features/liveEdits.ts`, `extension/src/features/liveTracker.ts`, `src/Pomp.VSCode.Prompt/ComparisonWindow.cs`, `src/Pomp.VSCode.Host/Adapters/VsCodeTextBufferAdapter.cs` |
| 대화별 책갈피 | 대체 UX | VS Code에는 기본 책갈피가 없어 `POMP 책갈피` 트리에 대화별 폴더로 보여 주고 편집기 여백에 그림을 그린다. `pomp.liveBookmarks`는 요청별로 각 파일의 첫 변경에 만든다. 정리 명령은 이번 실행에서 POMP가 만든 것만 확인 없이 지운다. | `extension/src/features/bookmarksView.ts` |
| 실시간 변경 옵션 | 동등 지원 | 편집기·탐색기의 POMP 메뉴에 변경 내용 표시·지우기와 책갈피 정리가 있고, 따라가기와 책갈피는 단축키로 켜고 끈다. 설정에서 배경, 기호, 표시 위치, 비교 방향, 보관 기간과 파일별 기록 수를 지정한다. 색은 `workbench.colorCustomizations`의 `pomp.liveAddedBackground` 등으로 변경한다. | `extension/src/features/liveEdits.ts`, `extension/src/features/liveMarks.ts` |
| 인라인 자동 완성 | 대체 UX | `InlineCompletionItemProvider`로 현재 편집기의 단일 커서에 제안한다. 1~16자를 입력했을 때만 요청하고, 커서 뒤에 코드가 있거나 완성 목록이 열려 있으면 요청하지 않는다. 제안대로 계속 입력하면 새 요청 없이 나머지를 보여 준다. `Esc`는 기다리는 요청을 취소한다. 문서 버전·위치·호스트 세대가 달라지거나 요청이 취소되면 결과를 버린다. 흐린 글씨의 색과 단어 단위 수락은 VS Code 기본값이다. | `extension/src/features/inlineCompletion.ts`, `extension/src/features/inlineText.ts`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.Inline.cs`, `src/Pomp.Core/Hosting/PompSession.Inline.cs` |
| 설명 캡션·CodeLens | 대체 UX | 형식·멤버 선언의 줄 끝에 `AI 설명` 단추를 그린다. 누르면 바로 요청하고 한 문장을 단추 옆에 보여 준다. 그 줄이 바뀔 때까지 남는다. 긴 문장은 편집기 폭에서 잘리고, 문장을 누르거나 단추에 마우스를 올리면 전체가 보인다. `pomp.nativeCodeLensCaptions`도 켜면 C#·VB는 CodeLens `POMP AI`를 쓴다. 단추의 마우스 올림·누름 색은 VS Code 장식에 없다. | `extension/src/features/codeCaptions.ts`, `extension/src/features/captionTargets.ts`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.Captions.cs`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.Inline.cs` |
| 편집기 → POMP | 대체 UX | 질문은 커서 옆에 뜨는 별도 창에서 바로 전송하거나 초안으로 옮긴다. 선택이 없으면 커서를 감싸는 멤버(없으면 현재 줄)를 창이 떠 있는 동안 편집기에 칠해 보여 준다. 에이전트·팀 지정은 원본의 하위 메뉴와 같은 목록(최대 8개, 넘으면 최근 7개와 `에이전트·팀 찾기`)을 마우스 위치에 띄우고, 고르면 보내지 않고 채팅의 받는 대상과 요청 범위만 채운다. 코드 참조는 미저장 텍스트까지 복사·삽입한다. 지식에 추가는 선택 줄로 작성 창을 열고, 연결된 줄은 지식 색상으로 표시한다. 거절 사유는 알림이 아니라 상태 표시줄에 한 줄로 나온다. 원본 메뉴에 없는 설명·리뷰·수정·테스트, 선택 영역 편집, 문제 설명, 프로젝트 전체 요청 명령은 제거했다. | `extension/src/features/contextCommands.ts`, `extension/src/features/questionWindow.ts`, `extension/src/features/nativePopup.ts`, `src/Pomp.VSCode.Prompt/`, `extension/src/features/knowledgeLines.ts` |
| 탐색기 → POMP | 대체 UX | 파일·폴더 다중 선택을 요청 범위로 지정하거나 경로 참조로 복사·삽입한다. 작업 영역 폴더와 `.sln`·`.slnx`는 솔루션, 확인된 프로젝트 파일은 프로젝트로 지정한다. 단축키 `Shift+Alt+L`은 탐색기 선택을 알려 주는 API가 없어 VS Code의 경로 복사 명령으로 읽고 클립보드를 되돌린다. | `extension/src/features/contextCommands.ts`, `src/Pomp.VSCode.Host/Adapters/ClipboardSnapshot.cs` |
| 파일·폴더 첨부, 바구니, 드롭·붙여넣기 | 대체 UX | 탐색기 다중 선택을 바구니에 담는다. 웹뷰 첨부 경로는 루트 또는 사용자가 고른 파일을 기준으로 검증한다. 붙여넣기는 원본처럼 호스트가 Windows 클립보드의 파일·PNG·비트맵을 읽고, 이미지는 `.pomp/local/vscode/clipboard/`에 저장한다. 작업 영역 밖 파일도 끌어 놓을 수 있고 폴더는 뺀다. VS Code와 Chromium은 끌어온 파일을 웹뷰에 넘기지 않으므로(VS Code 탐색기에서 끌면 `Shift`를 눌러도 같다), 끄는 동안 호스트가 채팅 위에 보이지 않는 드롭 창을 겹쳐 원본 경로를 바로 받는다(`ChatDropTarget`). `Shift`는 필요 없다. 놓은 곳이 입력칸이면 그 자리에, 채팅의 다른 곳이면 커서 위치에 칩이 생긴다. **원본과 다른 점(사용자 요청)**: 입력칸의 파일 칩은 넣은 방법과 상관없이 바구니에도 나온다. 한쪽에서 빼면 다른 쪽에서도 빠진다. | `extension/src/webview/chatViewProvider.ts`, `src/Pomp.VSCode.Host/Adapters/ClipboardFiles.cs`, `src/Pomp.VSCode.Host/Adapters/DroppedFiles.cs`, `extension/src/webview/security.ts`, `src/Pomp.WebUI/src/components/Composer.tsx` |

## 개발 도구

| 원본 기능 | 분류 | VS Code에서의 동작과 한계 | 근거 경로 |
|---|---|---|---|
| 오류 목록·진단 설명·코드 리뷰 | 대체 UX | `languages.getDiagnostics()` 및 변경 이벤트로 선택한 루트의 문제를 수집한다. 리뷰는 현재 언어 서비스 결과와 버퍼 근거를 활용한다. 컴파일러·분석기를 새로 돌린 결과라고 가정하지 않는다. | `extension/src/adapters/diagnosticsAdapter.ts`, `src/Pomp.VSCode.Host/Adapters/WorkspaceSource.cs` |
| Output 창 | 플랫폼 제약 | POMP가 직접 수집한 빌드 로그·결과만 `Build`/`POMP`로 읽는다. 다른 확장의 비공개 출력 채널이나 임의 Task 터미널 전체를 읽을 수 없다. | `extension/src/adapters/buildAdapter.ts`, `src/Pomp.VSCode.Host/Adapters/VsCodeEditorAdapter.cs` |
| 언어·프로젝트 인식 | 대체 UX | 열린 문서의 언어 모드, `files.associations`, 설치된 언어 확장의 파일 이름·패턴·확장자를 반영한다. `pomp.projectFiles`로 프로젝트 파일 패턴을 추가한다. 예: `{"**/Cargo.toml":"Cargo"}`. 임의 언어의 심벌·진단 품질은 언어 서비스에 달려 있다. | `extension/src/adapters/languageAdapter.ts`, `extension/src/adapters/workspaceAdapter.ts` |
| 빌드·테스트 작업 | 대체 UX | 선택한 루트에서 `pomp.buildTask`·`pomp.testTask`에 작업 이름을 지정한다. 예: `"[rust]": {"pomp.buildTask":"cargo build", "pomp.testTask":"cargo test"}`. 작업은 VS Code에 먼저 등록해야 한다. 미지정 시 해당 그룹의 기본 또는 유일한 작업을 찾으며, 모호하면 실행하지 않는다. `query_solution({tasks:true})`로 목록을 볼 수 있다. 승인 후 종료 코드로 성공 여부를 판단한다. | `extension/src/adapters/taskSelection.ts`, `extension/src/adapters/buildAdapter.ts` |
| Test Explorer | 플랫폼 제약 | 일반 테스트 작업은 전체 프로세스 결과만 제공한다. 다른 확장의 비공개 테스트 트리를 읽지 않는다. 지원되는 .NET 프로젝트는 `dotnet test`의 목록·필터·TRX 개별 결과도 지원한다. | `src/Pomp.VSCode.Host/Adapters/VsCodeTestAdapter.cs` |
| .NET 프로젝트·NuGet·MSBuild | 플랫폼 제약 | 지원되는 C# 프로젝트와 `dotnet`이 필요하다. 평가 자체가 코드를 실행할 수 있어 속성·패키지 조회에도 승인을 적용한다. 패키지 설치·제거와 SDK 방식의 파일 추가·이름 변경을 지원한다. 프로젝트 포함 여부를 별도 평가하며 파일 변경이 남을 수 있다. 프로젝트 항목 제거는 노출하지 않는다. | `src/Pomp.VSCode.Host/Adapters/VsCodeSolutionAdapter.cs`, `src/Pomp.VSCode.Host/Adapters/DotNetWorkspace.cs`, `src/Pomp.VSCode.Host/Adapters/VsCodeSupportedTools.cs` |
| Git | 대체 UX | 선택 루트를 포함하는 저장소를 찾아(하위 폴더를 열어도 된다) Git CLI로 상태·스테이징 전후 Diff·승인된 커밋·푸시를 처리한다. 푸시는 구성된 원격과 유효한 브랜치만 지정하며 강제·미러 푸시는 허용하지 않는다. | `src/Pomp.VSCode.Host/Adapters/VsCodeGitAdapter.cs`, `src/Pomp.VSCode.Host/Adapters/WorkspaceProcess.cs` |
| 디버거·중단점 | 플랫폼 제약 | `vscode.debug`와 활성 디버그 어댑터로 시작·중지·일시 중지·단계 실행, 스택·지역 변수 및 소스/함수 중단점을 다룬다. 소스 중단점은 파일·줄로 제어한다. 변경 시 조건, 일부 적중 횟수 모드 등 표현할 수 없는 조건은 거부한다. | `extension/src/adapters/debuggerAdapter.ts`, `src/Pomp.VSCode.Host/Adapters/VsCodeEditorAdapter.cs` |
| 터미널·백그라운드 작업 | 대체 UX | 코어의 터미널 작업·상태 조회와 선택적으로 켜는 대화형 터미널을 쓴다. 백그라운드 상태는 VS Code 상태 표시줄에도 표시한다. 임의의 기존 VS Code 터미널을 제어하는 기능과는 다르다. | `src/Pomp.Core/Features/TerminalJobs.cs`, `src/Pomp.Core/Features/InteractiveTerminal.cs`, `src/Pomp.VSCode.Host/Hosting/VsCodeHostEnvironment.cs`, `extension/src/extension.ts` |
| VS Code 자체 조작 | VS Code 전용 | `vscode_state`가 명령·탭·확장·설정·작업·디버그 구성과 이전 실행의 결과를 승인 없이 읽는다. 비밀로 보이는 설정 값은 가린다. `run_vscode_command`는 명령 하나를, `vscode_action`은 설정 변경·작업 실행과 중지·디버깅 시작을 매번 승인받아 실행한다. 승인은 기억하지 않으며 모두 자동 모드에서도 묻는다. POMP와 보안 설정은 바꾸지 못한다. 원본에는 없는 도구다. | `src/Pomp.VSCode.Host/Adapters/VsCodeCommandTool.cs`, `extension/src/adapters/commandAdapter.ts` |
| 모델별 호스트 도구 | 코어 공유 | Antigravity 대화와 네이티브 워커도 omp 대화와 같은 호스트 도구를 같은 승인으로 쓴다. omp 엔진이 직접 처리하는 `interactive_terminal`은 omp 대화에만 있다. 지식·스킬·MCP 관리, 사례 카드, 목표 실행 제안(`request_goal_run`), 세션 간 조회·전달(`chat_sessions`)은 사용자와 대화하는 에이전트만 쓴다. 격리된 복사본에서 일하는 워커는 편집기 도구를 받지 않고, 읽기 전용 역할은 읽기 도구만 받는다. | `src/Pomp.Core/AgentClients/AcpEditGate.cs`(`SharedHostTools`), `src/Pomp.Core/AgentClients/AcpMcpServer.Protocol.cs`, `src/Pomp.Core/Hosting/PompSession.AcpNativeWorker.cs` |

## 지식, 계정, 에이전트와 외부 연결

| 원본 기능 | 분류 | VS Code에서의 동작과 한계 | 근거 경로 |
|---|---|---|---|
| 지식 관리·검색·마이그레이션 | 동등 지원 | 프로젝트·사용자 지식과 대화별 선택을 구분한다. 이전 형식과 저장 위치를 검사하고 동의한 업데이트를 백업과 함께 실행한다. VS 대화·계정 전체의 자동 이관이 아니다. | `src/Pomp.Core/Features/KnowledgeStore.cs`, `src/Pomp.Core/Features/KnowledgeMigrationService.cs`, `src/Pomp.Core/Features/KnowledgeStorageLayout.cs`, `src/Pomp.Core/Hosting/PompSession.KnowledgeMigration.cs` |
| 코드 검색·컨텍스트·요약 | 동등 지원 | 열린 소스는 버퍼를 우선하고 나머지는 디스크에서 읽는다. 파일 유형·크기·개수 예산을 두며 빌드 결과와 `.pomp` 등은 색인하지 않는다. 선택한 로컬 임베딩은 루프백 엔드포인트를 사용한다. | `src/Pomp.VSCode.Host/Adapters/WorkspaceSource.cs`, `src/Pomp.Core/Features/CodeSearchTool.cs`, `src/Pomp.Core/Features/LocalEmbeddings.cs`, `src/Pomp.Core/Features/CodeSummaryCache.cs` |
| 멀티 계정·모델 선택·로컬 서버 | 동등 지원 | 기존 계정·로그인·API 키·모델 선택 화면과 역할별 모델 설정을 쓴다. 공유가 아닌 로컬 서버의 주소·API 형식·키 변경과 삭제는 재시작 없이 반영한다. ‘반영 대기’가 남으면 계정에서 새로고침한다. 마지막 서버를 지운 경우에도 표시하며, 반영 전에는 이전 로컬 모델로 전송하지 않는다. 로컬 모델의 추론 단계는 `/models` 메타·채팅 템플릿·계열 규칙·`omp` 카탈로그 순으로 판별하고 `requiresEffort`와 `anthropic-messages` 적응형 추론을 반영한다. 채팅에서 고른 모델은 VS Code 사용자 설정에 저장한다. VS의 계정·연결·승인 내역을 자동 복사하지 않는다. | `src/Pomp.WebUI/src/components/AccountsSection.tsx`, `src/Pomp.Core/Features/ProviderSetup.cs`, `src/Pomp.Core/Features/ProviderCredentialStore.LocalServers.cs`, `src/Pomp.OmpExtension/extensions/local-models.ts` |
| 자격 증명·DPAPI·SecretStorage | 플랫폼 제약 | 사용자 데이터와 엔진 프로필은 확장 전용 `globalStorageUri` 아래 `data`와 `profile`로 분리한다. 엔진이 실행하는 명령과 MCP 서버는 사용자의 실제 홈 폴더를 쓰므로 Git·NuGet·npm 설정이 그대로 적용된다. 프로필이 홈과 다른 드라이브에 있을 때만 프로필이 홈이 된다. 코어의 API 키·로컬 서버 키는 Windows 사용자 DPAPI로 보호한다. 현재 TypeScript 확장이 따로 관리하는 비밀은 없어 `SecretStorage`에 복제하지 않는다. | `extension/src/rpc/hostClient.ts`, `src/Pomp.Core/Hosting/EngineEnvironment.cs`, `src/Pomp.Core/Features/ProviderCredentialStore.cs`, `src/Pomp.Core/Internal/Dpapi.cs` |
| 역할·팀·조언자·기록 | 동등 지원 | 역할별 도구 목록과 실제 등록된 도구를 대조한다. 팀 위임·메시지·백그라운드 실행과 조언자 의견은 대화별로 관리한다. 위임 작업기록은 **기록** 탭에서 작업 단위로 추적하며 실패·중단된 미확인 작업 수를 배지로 표시한다. 역할에 도구가 있어도 프로젝트 정책과 도구 승인을 우회하지 않는다. | `src/Pomp.Core/Features/AgentRoster.cs`, `src/Pomp.Core/Features/AdvisorController.cs`, `src/Pomp.OmpExtension/extensions/tools.ts`, `src/Pomp.OmpExtension/extensions/teams.ts`, `src/Pomp.Core/Permissions/PermissionGate.cs`, `src/Pomp.WebUI/src/tabBadges.ts` |
| ACP | 플랫폼 제약 | 명시적으로 선택한 Antigravity ACP는 별도 설치·인증된 `agy.exe`가 필요하다. 작업 영역 안의 실행 파일을 허용하지 않는다. ACP 카탈로그는 비밀이 아닌 연결·모델 정보만 저장하며 임의 실행 파일을 `omp` 대신 쓰지 않는다. 다른 모델을 쓰다 ACP로 돌아오면 누락된 대화·릴레이 결과를 다음 질문에 한 번 참고용으로 전달하고, 빈 이전 ACP 세션이 사라졌으면 자동으로 새 세션을 연다. 기본 대화에서는 `manage_knowledge`, `propose_knowledge`, `manage_skills`, `manage_mcp`, `present_case_feedback`, `request_goal_run`, `chat_sessions`를 공통 정책·승인 규칙으로 제공한다. | `src/Pomp.Core/Features/AcpCatalog.cs`, `src/Pomp.Core/Hosting/PompSession.Acp.cs`, `src/Pomp.Core/Hosting/PompSession.AcpSelection.cs`, `src/Pomp.Core/Hosting/PompSession.AcpNativeWorker.cs`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.cs` |
| 워크플로·자동화·이벤트 | 동등 지원 | 워크플로를 실행 계획에 반영하고 예약·누락분·수동·이벤트 실행을 기록한다. 예약 슬롯을 먼저 선점하고 실행 중인 같은 규칙의 중복을 검사한다. 저장 이벤트, 그리고 POMP나 사용자가 실행한 빌드 작업의 종료를 연계한다. VS와 VS Code의 실행 이력은 분리되므로 두 제품 간 중복 방지까지 보장하지 않는다. | `src/Pomp.Core/Features/AgentHookStore.Workflows.cs`, `src/Pomp.Core/Features/AutomationSchedule.cs`, `src/Pomp.Core/Hosting/PompConversationHost.Automation.cs`, `src/Pomp.VSCode.Host/Adapters/VsCodeAdapterFactory.cs` |
| 격리 실행·결과 검토 | 플랫폼 제약 | 팀 작업 사본과 실험적 Windows AppContainer 명령은 다른 기능이다. 후자는 설정·일회성 승인 후 검증한 입력 사본만 전달한다. 컨테이너를 만들지 못하면 일반 프로세스로 대신 실행하지 않는다. 원본 작업 영역에 결과를 자동 적용하지 않는다. | `src/Pomp.Core/Features/IsolationResults.cs`, `src/Pomp.Core/Features/IsolatedExecutionTool.cs`, `src/Pomp.VSCode.Host/Adapters/AppContainerRunner.cs`, `src/Pomp.OmpExtension/extensions/teams.ts` |
| MCP·스킬·규칙·후크 | 동등 지원 | 공통 카탈로그와 프로젝트의 `.pomp` 리소스를 사용한다. MCP 실행 구성, 스킬 활성화, 규칙과 후크 정책을 구분한다. 프로젝트가 제공하는 실행 설정은 신뢰 검토 대상이다. | `src/Pomp.Core/Features/NativeMcpConfig.cs`, `src/Pomp.Core/Features/SkillCatalog.cs`, `src/Pomp.Core/Features/RuleCatalog.cs`, `src/Pomp.Core/Features/ProjectHookController.cs`, `src/Pomp.Core/Features/WorkspaceTrust.cs` |
| 원격 모델 공유 | 동등 지원 | 로컬 호스트의 모델 공유 서비스와 TLS 연결·인증서 고정을 사용한다. 원격 PC의 모델을 이용하는 기능이지 VS Code Remote의 파일·프로세스 지원이 아니다. | `src/Pomp.Core/Features/ModelShare/ModelShareService.cs`, `src/Pomp.Core/Features/ModelShare/ModelShareTlsFront.cs`, `src/Pomp.Core/Features/ModelShare/SharedModelConnector.cs`, `src/Pomp.VSCode.Host/Hosting/VsCodeHostEnvironment.cs` |
| 메신저·원격 승인 | 동등 지원 | 허용된 사용자·방 및 전달된 턴의 접근 모드·한도를 확인한다. 원격 도구 승인 선택지는 이번 한 번의 허용·거부이며 영구 승인이 아니다. 읽기 전용 메시지의 대화상자와 승인 형태의 질문 등은 로컬에서만 답할 수 있다. | `src/Pomp.Core/Features/RemoteChannels/RemoteChannelHubInbound.cs`, `src/Pomp.Core/Hosting/PompConversationHost.Remote.cs`, `src/Pomp.Core/Hosting/PompSession.Relay.cs`, `src/Pomp.Core/Hosting/UiHub.cs` |
| 화면 제어·브라우저·로컬 동의 | 플랫폼 제약 | 기본은 원본처럼 `대화별`이다. 해당 대화에서 화면 제어 버튼을 눌러 동의해야 켜진다. 소유권을 확인하며 일반 승인 모드 변경이나 입력한 `/computer`로 켤 수 없다. 화면 보기의 매번 확인(기본 꺼짐), 브라우저 제어(기본 꺼짐), 여러 대화에서 동시에 화면 제어(`pomp.computerMultipleConversations`, 기본 꺼짐·재시작 불필요)는 별도 설정이다. 동시 사용을 켜면 `DesktopTurn`이 PC 전체에서 캡처·입력을 순차 실행하고, 다른 대화가 입력한 뒤에는 재캡처를 요구하며, 다른 대화가 승인·질문을 기다리는 동안에는 화면을 쓰지 못한다. 동시 사용을 끄면 먼저 켠 대화만 남는다. | `extension/package.json`, `src/Pomp.Core/Hosting/PompSession.Computer.cs`, `src/Pomp.Core/Features/ComputerOwner.cs`, `src/Pomp.Core/Features/DesktopTurn.cs`, `src/Pomp.OmpExtension/extensions/computer-guard.ts`, `src/Pomp.VSCode.Host/Hosting/WindowsDesktop.cs` |

## 언어와 접근성

| 원본 기능 | 분류 | VS Code에서의 동작과 한계 | 근거 경로 |
|---|---|---|---|
| 15개 언어, 한글 조합 | 동등 지원 | 설정 이름과 명령 팔레트는 VS Code 표시 언어를 따른다. 우클릭 메뉴, 메시지와 채팅은 `pomp.language`에서 자동 또는 15개 언어 중 하나를 선택한다. 자동은 VS Code 표시 언어이며 없는 언어는 영어로 보인다. 문구 위치와 고치는 방법은 [번역](UPSTREAM_PROVENANCE.md#번역)에 있다. 한글 조합 중 Enter는 전송하지 않는다. | `extension/src/language.ts`, `src/Pomp.Contracts/Hosting/PompLanguage.cs` |
| 테마·고대비 | 대체 UX | VS Code의 밝은·어두운 테마와 고대비 두 종류를 웹뷰에 전달한다. CSS 변수와 편집기 테마 색을 사용한다. 실제 대비·포커스 가시성은 설치 환경에서 별도로 확인해야 한다. | `extension/src/webview/chatViewProvider.ts`, `src/Pomp.WebUI/src/styles/base.css`, `extension/src/features/liveEdits.ts` |
| 키 바인딩·메뉴 | 대체 UX | VSCT 대신 `contributes`를 사용한다. 기본 단축키는 원본과 같다: `Shift+Alt+Q` 열기, `Shift+Alt+N` 새 대화, `Alt+J` 편집기 ↔ 채팅, `Shift+Alt+L` 요청 범위 지정(편집기나 탐색기에 포커스가 있을 때), `Alt+L` Live 따라가기, `Alt+K` 변경 북마크, `Shift+Alt+I` 컨텍스트에 추가, `Alt+M` 질문, `Alt+/` 지식에 추가. 한 번에 누르는 조합이라 한글 입력 상태에서도 IME가 가로채지 않는다. `Alt+L`은 찾기 상자가 열려 있으면 VS Code의 선택 영역에서 찾기로 남는다. 입력칸의 `Enter`는 보내고 `Ctrl+Enter`는 `/steer`처럼 작업 중인 에이전트에게 바로 전달한다(설정 `보내기`가 `Ctrl+Enter`이면 보통 전송). 채팅 안 단축키는 설정의 `단축키` 범주, 편집기 단축키는 VS Code 바로 가기 키에서 바꾼다. | `extension/package.json`, `src/Pomp.WebUI/src/protocol.ts`, `src/Pomp.Core/Hosting/UiShortcutChords.cs` |

편집기·탐색기 우클릭에서 POMP 섹션은 잘라내기·복사·붙여넣기보다 위에 있다. `POMP`를 펼치면 `컨텍스트에 추가`, `지식에 추가`(편집기만) | `에이전트·팀에게` | `POMP 열기`, `새 대화` | `인라인 자동완성`, `코드 캡션`, `변경 내용 표시`, `변경 내용 지우기`, `POMP 책갈피 정리`가 원본 순서와 구분선대로 나온다. 원본의 `채팅`·`편집기 기능` 하위 메뉴는 한 단계로 펼쳤다. 세 단계로 중첩하면 VS Code가 마지막 단을 반대쪽에 펼쳐 다른 메뉴를 가리기 때문이다. 켜져 있는 기능은 이름 앞에 `✓`를 붙인다. 확장 명령에는 체크 상태가 없어 켜짐용 명령(`….on`)을 따로 두고 설정에 따라 바꿔 보여 준다. 쓸 수 없는 항목은 숨기지 않고 흐리게 표시한다. 메뉴 언어는 원본처럼 `pomp.language`를 따른다. VS Code는 메뉴 글을 자신의 표시 언어로만 고르므로 메뉴 명령마다 한국어·영어 짝(`….ko`, `….en`)을 `build/menu-languages.mjs`로 만든다. 메뉴·문구·단축키를 바꾸면 이 스크립트를 다시 실행한다. VS Code 우클릭 메뉴는 POMP 로고를 표시하지 않는다. 왼쪽 POMP 버튼은 `POMP 책갈피`(켜면 `작업 대상`도)를 왼쪽에, 채팅을 오른쪽에 연다. `Shift+Alt+I`는 VS Code의 `줄 끝에 커서 추가`와 겹치며 POMP가 우선한다. 원본에서 책갈피는 채팅 창이 아니라 Visual Studio의 책갈피 창에 나온다.

설정은 원본 옵션 페이지와 같은 11개 범주(`고급`, `권한`, `규칙`, `단축키`, `에이전트`, `지식`, `채팅`, `추론 모드`, `컴퓨터 사용`, `코드 검색`, `편집기`)로 나뉘고 이름·선택지·기본값·범위가 같다. VS Code에만 필요한 것은 `VS Code 전용` 범주에 있다. 범위를 벗어난 수는 가장 가까운 한계값으로 적용한다. 설정 편집기의 굵은 제목은 VS Code가 키에서 만들기 때문에 원본 이름은 설명 첫 줄에 나온다. 편집기 단축키도 원본처럼 `pomp.shortcuts`에서 바꾼다. 기본값과 다른 키는 POMP가 사용자의 `keybindings.json`에 자기 줄로만 적고, 바로 가기 키 편집기에서 직접 바꾼 키는 그대로 둔다. 원본 옵션에만 남은 `이 코드 설명`·`리뷰`·`고치기`·`테스트 작성` 단축키는 원본에도 연결된 명령이 없어 넣지 않았다. 에이전트 실행 파일 경로와 추가 실행 인자는 번들 엔진만 실행하는 정책 때문에 없다.

## 원안 T01~T16 및 `pomp` 0.7.7 최신 동작 차이

**대조 기준**: 원안은 원본의 Git 제외 파일 `docs/work-targets-plan.md`다. VS 열은 `dfd8368`의 `Pomp.vsct`·`PompCommands.cs`에 실제로 연결된 명령과 보조 코드를 구분한다. VS Code 열은 제품 버전을 `0.7.7`로 맞추기 전 `0.1.4` 후보에서 대조한 구현이다. 아래의 설치본·일반 창·물리 IME 실측 기록은 `0.1.1`에만 해당한다.

| ID | 원안 시나리오 | `pomp` 0.7.7의 명령·구현 | `pomp-vscode` 현황과 차이 |
|---|---|---|---|
| T01 | 질문·복사·삽입·POMP 순서 | VSCT에 최상위 메뉴 등록, 프리셋 4종 삭제 | **대체 UX**: 편집기·탐색기 모두 `POMP에게 질문` → 참조 복사 → 참조 삽입 → `POMP`. WPF 가로 아이콘 대신 명령 두 줄을 사용한다. 원본에 없는 프리셋 명령과 단축키도 0.7.9에서 제거했다. |
| T02 | 논리 프로젝트·설정 파일·실제/가상 폴더 | `ScopeExplorer`가 프로젝트 소속과 가상 그룹을 해석 | **제약**: `.NET` 또는 `pomp.projectFiles`로 확인한 프로젝트만 지정. 일반 파일 요청과 별개. VS의 가상 그룹은 제공하지 않음 |
| T03 | 혼합 선택·순서·중복·다중 루트 | `ScopeItem.Identity`로 중복 제거, 해석 실패 시 전체 거절 | **동등**: 현재 루트의 파일·폴더 순서 유지, 중복 제거. 빈 목록·누락된 대상은 활성 편집기로 대체하지 않음. 루트 밖의 파일·폴더도 전체를 지정할 수 있고, 코드 범위는 루트 안만 허용 |
| T04 | 질문 범위 고정 | `CodeScopeSelection`과 커서 스냅숏 | **대체 UX**: 직접 선택 → 가장 안쪽 멤버 → 공백 제외 줄 → 제한된 `editorSnapshot`. 선택을 움직이지 않으며 무제 문서는 일회성 스냅숏만 사용 |
| T05 | 동명·오버로드·부분 선언·연결 파일 | `FindSymbolsAsync`와 `ResolveSymbolsAsync`로 검색·재해석. 부분 선언 선택 UI는 별개 | **제약**: 문서·소속·선언 ID·정확한 원문 지문으로만 재연결. 연결 프로젝트 소속과 부분 선언 간 동일성을 증명하지 못하면 합치지 않음. TypeScript 2번째 이후 오버로드 `selectionRange===range` 복구 반영 완료 |
| T06 | 여러 심벌 선택·이동·고정 | `ScopeTree` 구현과 고정 트리 진입점은 별개 | **대체 UX**: VS Code 설정에서 `pomp.showWorkTree`를 켜면(기본 꺼짐) `작업 대상`에서 선언을 개별 체크하거나 다중 선택한다. 체크한 항목을 우클릭하면 체크한 순서대로 처리한다. 필터로 숨겨진 항목도 체크를 유지한다. 문서 변경 시 이전 선택은 무효화한다. |
| T07 | 제공자 지원·0건·실패·취소 | VS 선언 검색과 `ScopePeekProvider`의 관계 검사 | **제약**: 방향별 공개 제공자를 호출. 0건·결과 불명·실패·시간 초과·취소 구분. 미지원과 빈 결과가 같은 API는 불명으로 표시 |
| T08 | 호출·상속·테스트·영향 | `ScopeRelations.*`와 별개로 관련 코드·영향 메뉴 미등록 | **대체 UX**: 관계 결과는 참고가 기본. .NET XML의 명시적 참조와 이름 추정을 구분하고 MSBuild를 실행하지 않음. 영향 분석만 명시적으로 읽기 전용 요청 |
| T09 | 질문·초안·취소·수신자 | `InlineEditPrompt`로 상대와 세션 선택, 범위 변경 없음 | **동등 지원**: 아래 0.7.9의 질문 창. 채팅 초안은 `retainContextWhenHidden: true`와 가시성 전환 시 페이지 유지로 사이드바 숨김(`Ctrl+B`)/재오픈(`Alt+J`) 시 초안·범위 보존 확인(일반 VS Code `1.151.1` 창 및 Extension Host 검증 완료). 한글 IME 확정 `Enter` 가드 역시 실측 통과 |
| T10 | 참조·바구니·지식 | VS의 컨텍스트 추가는 `AppendRequestFiles`. 편집기 구간이 없으면 파일 추가 | **대체 UX**: 작업 범위 지정은 교체, 추가는 중복 없이 누적. 참고 파일·코드 원문·경로·지식·`@#` 위치를 구분. 코드와 파일 순서는 `referenceOrder`로 유지 |
| T11 | 승인·다중 편집·Undo | 단일 참조·지식에 다중 선택 거절. 질문 창에 수정 동작 미연결 | **동등**: 질문 창과 메뉴에 원본처럼 수정 동작이 없다. 버퍼 편집은 채팅의 승인 카드로만 확인한다 |
| T12 | 한글·보조 평면·개행·역방향·끝 0열 | `WorkRange`는 0 기반 UTF-16, 끝 제외 | **동등**: CRLF·LF·유니코드 개행의 논리 위치를 변환. 원문 지문과 버퍼 편집 해시 분리. 긴 행 부분 읽기는 행 편집을 허용하지 않음 |
| T13 | 미지원·과대·슬래시 거절 | `host/hello.workTargets`, `queue_rejected`와 `draft_rejected` | **동등**: 범위를 전체 파일로 확대하지 않음. 명시적으로 거절된 `clientMessageId`만 복구. 타임아웃은 자동 재전송하지 않음 |
| T14 | 큐·전달·탭·재시도 | 범위 재검증, 읽기 전용 `steer` 거절, `rewind` 정책 복원 | **제약**: 원래 대상·참고·수신자·정책을 고정. 대화 선택 실패 시 대체 전송 없음. 열린 대화와 백그라운드는 같은 `isOpen` 표시 |
| T15 | 한영·테마·좁은 창·IME·키 | VS의 `VsKeyBindings`가 사용자 키 보존 | **대체 UX**: 좁은 고대비 창의 한영 질문 폼과 사용자 키 우선 적용, Windows 물리 한글 IME(`가`)에서 `g k s Enter`/`r k Enter` 비전송 확정 및 `Alt+J` 입력 포커스 실측 통과. 일반 실행 창(VS Code `1.151.1`·`1.95.3`)에서 `Ctrl+Alt+P` → `Ctrl+Alt+Q`/`Ctrl+Alt+O` 2연타로 질문 모달 열기·컴포저 포커스 실측 통과(2026-12-22 포커스 유실 수정 포함). 기존 기본 16개를 보존하면서 13개 수식 2차 코드 키(`Ctrl+Alt+P Ctrl+Alt+O/Q` 등, 설명은 `Ctrl+Alt+P Ctrl+E`)를 추가해 한글 IME의 무수식 2차 키 가로채기를 회피함 |
| T16 | 지원 버전·네이티브 트리 유무 | `ScopeNativeAnchor`는 있지만 클래스 뷰·개체 브라우저에서 트리를 여는 명령 미확인 | **대체 UX**: VS Code `^1.95.0`의 별도 `작업 대상` 뷰. 전체 언어별 제공자 조합은 미검증 |

### `pomp` 0.7.7 추가 변경 (T01~T16 외)

- **모델·추론**: `pomp.modePolicy.maxUltraWorkers`(기본 4, 1~16)와 `pomp.defaultStrictWorkScope`(기본 `false`)는 사용자 단위다. 네이티브는 첫 워커만 엔진에 전달하고 ACP는 동시 실행 수를 제한하며 순환 배정한다. 설치된 외부 공급자의 실제 워커 실행은 별도 검증 대상이다.
- **VS Code 차이 유지**: `BufferSnapshot.LanguageId` → `ScannedLanguage.ByLanguageId` 및 `pomp.projectFiles`·`pomp.buildTask`·`pomp.testTask`를 유지한다. VS 전용 언어·프로젝트 서비스로 바꾸지 않는다.

### `pomp` 0.7.9 추가 변경

- **기록**: 통합 기록 패널, 활동 시각, 대화 안에서 해당 턴으로 이동, 끝난 기록의 선택 삭제는 공통 코어와 WebUI로 **동등 지원**한다. VS Code 대화 기록은 `.pomp/local/vscode/`에 있다.
- **모델·추론**: 네이티브 엔진도 여러 Ultra 워커를 받는다. 위 0.7.7의 “첫 워커만 엔진에 전달”은 더 이상 적용되지 않는다. VS Code는 엔진이 `session_busy`로 거절한 모드 전환을 유휴 상태에서 한 번만 다시 보낸다.
- **코드 점검의 에이전트 해결 요청**: **동등 지원**. 새 에이전트 탭을 열고 선택한 모델·추론 수준으로 요청을 보낸다. `v0.7.9` 태그의 결함은 원본의 후속 수정으로 해결했다.
- **질문 창**: **동등 지원**. 원본처럼 편집기 커서 바로 아래(탐색기에서는 마우스 위치)에 별도 창으로 뜨고, 빈 곳을 끌어 옮긴다. 에이전트·대화 선택, `Enter`(채팅으로 질문), `Shift+Enter`(채팅 입력창으로), `Esc`(취소)가 같다. VS Code 확장은 편집기 위에 화면을 그릴 수 없어 작은 WPF 프로그램 `Pomp.VSCode.Prompt.exe`(.NET Framework 4.7.2, Windows 기본 포함)로 만들었다. 색은 현재 테마를 따른다. 채팅 웹뷰 안에 있던 이전 질문 화면과 그 안의 대상 변경·편집 미리 보기 버튼은 원본에 없어 제거했다. 대상 변경은 `요청 범위 지정` 명령을 쓴다.
- **우클릭 메뉴 문구**: 편집기·탐색기 최상위 참조 메뉴는 원본 POMP와 동일하게 `POMP` 식별자를 포함한다. `Copy Code Reference for POMP`(POMP용 코드 참조 복사), `Insert Code Reference into POMP Input`(POMP 입력창에 코드 참조 삽입), `Copy Path Reference for POMP`(POMP용 경로 참조 복사), `Insert Path Reference into POMP Input`(POMP 입력창에 경로 참조 삽입)이며 15개 언어 리소스에 모두 반영돼 있다. `POMP` 하위 메뉴 안의 `채팅`·`편집기 기능`은 VS Code의 2단 하위 메뉴 좌우 겹침을 피하려고 구분선 그룹으로 평탄화해 유지한다.
- **메시지 재시도**: 분기한 대화의 엔진이 안정된 뒤 요청을 보낸다. 원본 `v0.7.9`에는 없는 [VS Code 전용 수정](UPSTREAM_PROVENANCE.md#pomp-079--omp-19810)이다.
- **엔진 시작과 여러 대화**: 엔진이 느리게 시작해도 90초까지 기다리고, 대화를 여러 개 열어도 호스트의 응답이 멈추지 않는다. 역시 VS Code 전용 수정이다.
- **도구 프리셋**: **동등 지원**. 도구 탭에서 현재 도구 선택을 이름 붙여 저장·수정·삭제하고, 에이전트 역할의 도구 범위에서 고른다. 프리셋을 고치면 연결된 역할의 도구도 바뀌고, 삭제하면 역할은 쓰던 도구를 유지한다. `기본`과 `읽기 도구`는 수정·삭제할 수 없다. Antigravity 대화에서는 저장할 수 없다. 프리셋은 다른 사용자 설정처럼 확장 전용 프로필(`globalStorage/profile/.pomp/tool-presets.json`)에 저장하므로 Visual Studio의 `~/.pomp/tool-presets.json`과 목록을 공유하지 않는다. 프로젝트 역할 파일은 함께 쓰므로, 한쪽에만 있는 프리셋에 연결된 역할은 다른 쪽에서 저장된 도구 목록을 그대로 쓴다. 원본 `v0.7.9` 이후의 기능이다.
- **대화별 규칙 선택**: **동등 지원**. 컨텍스트 바구니의 규칙 묶음에서 체크를 풀면 그 대화에서만 규칙이 빠진다. 되돌리기·재시도·분기한 대화는 체크한 지식과 규칙을 이어받는다. 선택은 `.pomp/local/vscode/rule-sessions.json`에 저장하므로 Visual Studio의 대화에는 영향을 주지 않는다. 토큰 합계에는 적용되는 규칙도 들어간다. 원본 `v0.7.9` 이후의 기능이다.
- **스킬·지식·규칙 화면**: **동등 지원**. 스킬 종류는 프로젝트·전역과 커스텀 배지로 표시한다. 에이전트가 제안한 지식은 별도 묶음 대신 지식 목록에 나온다. 규칙 이름에 한글을 쓸 수 있다. 원본 `v0.7.9` 이후의 변경이다.
- **Ultra 서브모델 진행·대화창 및 다국어 (`ea0ff82`)**: **동등 지원**. Ultra 워커별 실시간 진행 메시지(`ultra/workerUpdate`·`ultra/workerDelta`), 워커 합산 토큰 집계, 축소된 서브모델 선택기·단일 `+` 버튼·변경 없음 Apply, `/btw` 위치의 서브모델 진행 대화창(`UltraWorkerPanel`) 및 리플레이·폴딩, 15개 언어 번역과 초기 로드·기본 팀 템플릿 비교 정규화, `Ctrl+Enter` `/steer` 조향 및 수신자 목록에서 실행 중 서브에이전트 제외를 반영했다.

### `pomp` 0.8.1 반영

- **Persistent + Ultra 동시 모드**: **동등 지원**. `Persistent`, `Ultra`, `Fast`를 개별 토글할 수 있으며 `persistent-ultra` 결합 모드에서 서브모델 토큰과 시간 한도를 공유한다. Ultra 서브모델 패널 높이 조절·접기와 모델 변경 시 `Persistent` 해제·`Ultra` 유지도 반영했다.
- **세션 간 조회·전달 (`chat_sessions`) 및 답변 전달 (`forwardTurn`)**: **동등 지원**. `VsCodeSupportedTools`와 ACP `SharedHostTools`에 `chat_sessions`와 `request_goal_run`을 노출했다. 답변 하단의 **전달** 버튼과 `chat_sessions`(`list`/`read`/`send`, `send`는 승인 후 릴레이 응답 반환)를 지원한다.
- **여러 대화에서 동시에 화면 제어**: **동등 지원**. `pomp.computerMultipleConversations`(기본 `false`, 재시작 불필요)와 `DesktopTurn` 순차화·재캡처·승인 대기 중 화면 잠금을 반영했다.
- **기록 탭 독립 · `/btw` 탭별 유지 · 재생 압축 보관**: **동등 지원**. 작업기록을 **기록** 탭으로 분리하고 실패·중단 미확인 배지를 표시한다. `/btw` 패널은 대화별로 유지되고, 넘친 재생 기록은 대화당 32 MiB까지 압축 보관해 `chat/loadOlder`로 불러온다.
- **로컬 모델 추론 단계 판별 · 수신 모델 고정 · ACP 보완**: **동등 지원**. 로컬 서버 추론 단계 자동 판별(`local-models.ts`), `Recipient` 수신 모델 고정, ACP 재선택 시 누락 대화·릴레이 결과 참고 전달과 빈 이전 ACP 세션 자동 복구를 반영했다.
- **테스트 코드 제거**: 원본 `pomp`의 `tests/` 제거에 맞춰 `pomp-vscode`의 `tests/`, `extension/test/`, 솔루션 테스트 프로젝트와 `InternalsVisibleTo`·테스트 패키지 의존성을 모두 제거했다.

## 검증 범위

- **0.7.6 작업 트리의 보존 로그**: `artifacts/final-package.log`는 `pomp-vscode-0.1.0-win32-x64.vsix` 생성, `extension-unit.log`는 18건, `extension-test.log`는 9건 통과를 기록한다. 당시 테스트의 `includeEditorContext`·바구니 `files` 기대값은 새 구조화 범위의 증거가 아니다.
- **0.7.7 공통 이식의 이전 보고**: .NET 빌드·두 실행형 테스트, WebUI 빌드·확장 타입 검사, JS 회귀 결과는 [기준선 문서](UPSTREAM_PROVENANCE.md)에 구분했다. 현재 `artifacts/`에 이 시점의 별도 통과 로그는 없다.
### VS Code 0.1.1 후보에서 확인한 것
- **빌드·격리**: `build/build.ps1`로 omp `19.8.6` 고정, 독립 호스트와 WebUI를 포함한 `artifacts/pomp-vscode-0.1.1-win32-x64.vsix` 생성(207,906,824바이트, `artifacts/package-0.1.1.log`). 이전 명령 47개와 기본 키 16개 보존, 한영 리소스 키 대응 및 패키지 JS·TS·JSON·HTML·CSS의 원본 프로젝트 절대 경로 부재 확인. 이 검사는 바이너리 전체 분석이 아니다.
- **패키지 대조**: VSIX의 `extension/dist/extension.js`와 `extension/bundled/` 아래 파일을 합친 481개가 로컬 빌드 결과와 각각 SHA-256으로 일치했다. 패키지 안의 `omp.exe` 크기·해시와 고지 파일 해시도 `engines/omp/engine.props`와 일치했다. 빌드·프로젝트 참조에서 원본 저장소 경로 의존은 발견되지 않았다. 확장은 `bundled/host`와 `bundled/WebUI`를 사용하고, 호스트는 같은 번들의 `omp/omp.exe` 경로를 검사한다.
- **공통·호스트**: `dotnet run --project tests/AgentRoles --no-build`와 `dotnet run --project tests/Pomp.VSCode.Host.Tests` 통과. 기존 파일 호환성, 긴 행 조회와 편집 경계, 수신자·ACP·로컬 저장소 격리, 인라인 재검증, 네이티브 첫 워커와 ACP 순환·동시 상한 포함. `npm --prefix extension run test:unit` 32건 통과.
- **전송·거절·승인**: `node --test tests/host-engine-e2e.mjs` 5건 통과. 실제 호스트·엔진과 루프백 모델, 모의 VS Code 역방향 RPC를 사용했다. 엔진 위변조·종료, 잘못된 세대·범위·상대·과대 요청 차단, 동일 행 다중 편집과 단일 승인·거절·승인 중 변경, 스트리밍·재생, VS와 저장소 분리를 확인했다.
- **WebUI·엔진 회귀**: `tests/`의 `chat-commands.mjs`, `code-references.mjs`, `composer-file-chips.mjs`, `send-targets.mjs`, `reasoning-modes.mjs`, `editor-question.mjs`, `mode-settings.mjs`, `extension-slash-commands.mjs`, `inline-concurrency.mjs`, `team-discussion.mjs` 통과. 묶음 실행 제한 시간과 첫 로딩 지연으로 끝나지 않은 검사는 별도로 실행했다. 질문 폼은 헤드리스 Edge에서 한영, 270×550, 밝은 고대비 테마 요청, 조합 이벤트와 키 동작을 확인했다.
- **설치·업데이트·제거**: Windows x64 VS Code CLI에서 별도 사용자·확장 폴더로 `0.1.0` 설치 → `0.1.1` 업그레이드 → 제거 후 목록 부재 확인. 사용자 프로필과 기존 설치본은 대상이 아니다.
- **Extension Host**: 제거 전에 `POMP_TEST_EXTENSION_PATH`를 위 설치 폴더로 지정해 `node extension/test/runTest.mjs`를 실행했다. `VSCODE_EXECUTABLE_PATH`로 지정한 `1.95.3`·`1.151.1`에서 **각 13건** 통과. 설치된 파일을 테스트 모드로 로드한 결과다. 루프백 모델 목록만 제공했으며 초안·탐색 중 추론 요청은 없었다. 다중 루트·혼합 대상, 시작 중 질문과 취소·문서 변경, 오버로드 두 개의 이동·변조, 프로젝트 참조, 언어별 작업, 미저장 편집·Undo, 호스트 재시작을 확인했다.
- **신뢰·초기 설정**: `1.151.1`의 별도 프로필에서 `POMP_TEST_RESTRICTED=1` 및 `POMP_TEST_SETUP=1` 각 1건 통과. 전자는 실제 `workspace.isTrusted === false`에서 호스트가 시작되지 않음을, 후자는 모델 등록 전 질문 차단·설정 안내와 로컬 코드 참조 삽입을 확인했다.
- **기록 분리**: `node --test --test-name-pattern="Stage 2: trust, VS coexistence" tests/host-engine-e2e.mjs` 재검증 1건 통과. 신뢰 전에는 VS Code 기록을 쓰지 않았고 신뢰 후에도 기존 VS `chat-tabs.json`의 내용·파일 ID·수정 시각이 유지됐다. `.pomp/local/vscode/`에 별도 탭과 세션이 생성됐고 VS 전용 탭은 복사되지 않았다.

### 일반 실행 창에서 확인한 것

Windows x64 VS Code `1.151.1`의 별도 포터블 프로필에 `0.1.1` VSIX의 확장 파일을 풀고 테스트 모드 없이 실행했다. 아래 결과는 이 창에서만 확인했다. `1.95.3`은 위 Extension Host 결과와 구분한다. 모델은 루프백 시험 서버만 등록했고, 추론 요청은 외부로 전달하지 않고 `404`로 거절했다.

- **T01 메뉴(수정 전 실측)**: JavaScript 편집기에서 선택 후 `Shift+F10`을 누르면 `Paste` 다음에 `Ask About Code…` → `Copy Code Reference` → `Insert Code Reference` → `POMP`가 표시됐다. 메뉴를 여는 것만으로는 추론 요청이 없었다. 이 기록은 새 메뉴 문구·아이콘의 실측 결과가 아니다.
- **T05·T06·T10 다중 선택**: 파일 구조에서 `alpha`와 `gamma`만 `Ctrl`로 선택해 우클릭 → `Set Work Targets` → 다시 우클릭 → `Insert as References`를 실행했다. 요청 범위는 1–3행과 9–11행 두 개를 유지했고 입력란에도 이 순서로 참조가 들어갔다. TypeScript의 동명 `choose` 선언 1·2행도 구현부 3–5행을 제외하고 두 범위와 두 참조를 유지했다. 바구니에는 1행이 `Symbol`, 2행이 `Code range`로 표시돼 두 선언 모두 심벌로 재연결된다고 볼 수 없다.
- **T16 파일 전환**: 일반 텍스트로 전환하면 이전 파일의 선언 대신 “POMP: 사용할 수 있는 문서 심벌이 없습니다.”가 표시됐다. JavaScript로 돌아오면 세 선언이 다시 나타났다.
- **T15 표시·키 우선순위**: VS Code 표시 언어는 영어, 테마는 `Default High Contrast`였다. `pomp.language`가 `ko`일 때 약 300px, `en`일 때 약 250px 너비의 사이드바에서 질문 입력란과 네 동작의 키 안내가 잘리지 않았다. 편집기에서 `Ctrl+Alt+P Q`로 질문이 열렸고, 같은 키에 사용자 명령 `workbench.action.showCommands`를 지정한 뒤에는 질문 대신 명령 팔레트가 열렸다.

### 인수를 막던 재현 사례 (2026-12-21 수정 · `0.1.1` VSIX 재패키징 · 일반 VS Code `1.151.1` 창 실측 검증 완료)

- **재패키징·E2E**: `build/build.ps1`로 수정 반영된 `artifacts/pomp-vscode-0.1.1-win32-x64.vsix`(207,907,750바이트, 489개 파일)를 재패키징하고 `node --test tests/host-engine-e2e.mjs` 5/5 및 `npm --prefix extension run test:unit` 36/36 통과를 확인했다. 새 VSIX를 격리된 포터블 프로필에 설치하고 루프백 시험 모델(`POST /v1/chat/completions` 404 기록)을 연결한 일반 VS Code `1.151.1` 창에서 아래 항목을 실측했다.
- **T09·T15 한글 조합 확정 시 전송 (해결 확인)**: Windows 한글 IME(`가`)가 켜진 일반 창 질문 모달에서 `g k s`로 밑줄이 있는 `한` 조합 후 첫 `Enter`를 누르자 전송 0건(`posts.log` 비어 있음), 줄바꿈 없이 `한`(1/2000)으로 확정되고 모달이 유지됐다. 이어 `r k`(`가`) 조합 후 첫 `Enter`도 전송 0건으로 `한가`(2/2000)만 확정됐다. 두 번째 `Enter`에서만 정상 전송(1 POST)됐고 배경 초안과 바구니 2개는 유지됐다. (`tests/editor-question.mjs` 8/8 통과)
- **T09 초안·범위 소실 (해결 확인)**: `chatViewProvider.ts`의 `retainContextWhenHidden: true` 및 가시성 전환 시 페이지 유지 수정 후, 일반 창에서 `draftcheck` 초안과 바구니 2개가 있는 상태로 편집기 포커스 → `Ctrl+B` 사이드바 숨김 → `Alt+J` 재오픈 시 초안과 바구니 2개가 그대로 유지됨을 확인했다. (`1.151.1`·`1.95.3` Extension Host 각 16/16 통과)

### 2026-12-22 2연타 코드 키·컴포저 포커스 수정 및 검증

- **원인·수정**: `pomp.openChat`(및 `pomp.toggleFocus`)이 보낸 `host/focus`로 컴포저 입력란이 잠시 포커스를 받았지만, VS Code가 웹뷰에 포커스를 옮기는 과정에서 문서가 `blur`→`focus`를 거치며 `document.activeElement`가 `body`로 돌아가 포커스가 사라졌다. `src/Pomp.WebUI/src/App.tsx`의 `host/focus` 처리를 보완해 포커스 요청이 남아 있는 동안 `window` `focus` 이벤트와 50ms 간격 재시도(최대 2초)로 컴포저에 포커스를 되돌리고, 사용자 입력(`pointerdown`/`keydown`)이나 질문 모달이 열리면 중단한다. `tests/editor-question.mjs`에 회귀 테스트 2건(늦게 도착하는 window focus, 포커스가 body로 돌아간 뒤 window focus)을 추가했다.
- **재패키징**: `build/build.ps1`로 `artifacts/pomp-vscode-0.1.1-win32-x64.vsix`(207,907,986바이트, 489개 파일)를 재패키징했다. 패키지 안의 WebUI·`dist/extension.js` 111개 파일 해시가 로컬 빌드와 일치한다.
- **자동 검증**: `npm --prefix extension run test:unit` 36/36, `node --test tests/editor-question.mjs` 10/10, `node --test tests/host-engine-e2e.mjs` 5/5, `node extension/test/runTest.mjs`가 VS Code `1.151.1`·`1.95.3`에서 각각 16/16 통과했다.
- **일반 실행 창 실측(격리 포터블 프로필, Windows 한글 IME `가`, 루프백 모델)**: VS Code `1.151.1`과 `1.95.3` 각각에서 편집기 포커스 상태로 `Ctrl+Alt+P` → `Ctrl+Alt+Q`를 연속 입력해 “편집기에서 질문” 모달이 열리고 모달 입력란에 한글 `한`이 들어갔으며, `Ctrl+Alt+P` → `Ctrl+Alt+O`로 POMP 채팅 컴포저 입력란이 포커스되어 `한`이 들어갔다. 사이드바를 숨긴 상태(`Ctrl+B`)에서 `Ctrl+Alt+P` → `Ctrl+Alt+O`로 채팅 뷰를 열어 컴포저에 입력하는 동작과 `Alt+J` 토글 포커스도 확인했다. 영문 IME에서 기존 무수식 2차 키(`Ctrl+Alt+P` `Q`/`O`)의 모달·컴포저 포커스 동작도 유지됐다.
- **남은 제약**: Windows 한글 IME에서 무수식 2차 키(`Ctrl+Alt+P` `O` 등)는 Windows IME가 문자로 소비하므로 수식 2차 키(`Ctrl+Alt+P Ctrl+Alt+O/Q` 등)를 사용해야 한다.

### 추가 제약과 미검증 범위

- **T15 포커스 · 한글 IME 2차 코드 키 (해결 반영 및 실측)**: 채팅이 이미 보일 때 편집기에서 `Alt+J` 입력 시 `host/focus`로 컴포저에 포커스가 들어가며, Windows 한글 IME(`가`)가 켜진 편집기에서도 `Alt+J`가 `pomp.toggleFocus`를 정상 실행(한글 입력 없음)함을 확인했다. 무수식 2차 키(`Ctrl+Alt+P O` 등)가 Windows 한글 IME에서 자모(`ㅐ`)로 소비되는 문제는 기존 16개 기본 바인딩을 모두 유지한 채 13개 수식 2차 코드 키(`Ctrl+Alt+P Ctrl+Alt+O/N/L/B/Q/R/F/T/K/I/S`, `pomp.explainCode`는 `Ctrl+Alt+P Ctrl+E`)를 추가해 해결했고, 충돌·보존 단위 테스트(`keybindings.test.ts` 포함 36/36)를 통과했다. 일반 VS Code `1.151.1`·`1.95.3` 실행 창에서 `Ctrl+Alt+P` → `Ctrl+Alt+Q`/`Ctrl+Alt+O` 2연타(5초 코드 제한 이내)로 질문 모달 열기·컴포저 포커스가 동작함을 확인했다. 영문 전용 기존 무수식 2차 키는 한글 모드에서 여전히 Windows IME의 제약을 받는다.
- **T05·T06 TypeScript 동명 오버로드 `Code range` 강등 (해결 확인)**: `symbolIdentity.ts`(`findDeclarationNameSpan`)와 `symbolAdapter.ts` 수정 후 일반 창 파일 구조에서 `overloads.ts`의 동명 `choose` 1·2행을 바구니에 추가했을 때 둘 다 `심벌`(`</>`)로 표시됨을 실측했다. (단위 테스트 34/34 및 `1.151.1`·`1.95.3` Extension Host 실제 TypeScript 오버로드 재바인딩 각 16/16 통과)
- **0.7.8 실계정 대화 전환**: 빈 작업 폴더에서 응답 중인 A를 백그라운드로 보내고 B를 열었다. A의 미확인 완료 표시와 A로 복귀했을 때 동일 요청의 답변 복원을 확인했다.
- **0.7.8 Ultra**: 실제 계정의 모델 목록에서 선택한 모델로 `developer` 워커 하나를 실행했다. `task` 실행, `wait`가 받은 결과와 상위 대화의 최종 응답을 대조했다. 모든 제공자·모델 조합의 검증을 뜻하지 않는다.
- **0.7.9**: VS Code `1.95.3`과 `1.151.1`에서 `0.7.8` → `0.7.9` 업그레이드·새 설치·제거, Extension Host 각 16건, 원본 `0.7.9`와의 양방향 대화 기록 교환을 확인했다. 새 기록 패널의 실제 창 표시와 실계정 모델 호출은 확인하지 않았다.
- **설치 환경과 화면**: 한국어 언어 팩 설치와 한영 메뉴 리소스·WebUI 검사는 VS Code 창의 한국어 표시 실측과 구분한다. 같은 PC의 격리 프로필은 별도 PC 설치가 아니다. 별도 Windows PC, 한국어 VS Code 창, 모든 언어 제공자·테마 조합은 확인하지 않았다.
- **T05·T07·T11·T14 및 메뉴**: 위 표의 공개 API 제약은 남아 있다. [VS Code 메뉴 사양](https://code.visualstudio.com/api/references/contribution-points#contributes.menus)은 버튼으로 표시되는 명령의 아이콘을 지원하지만, [기본 우클릭 메뉴](https://github.com/microsoft/vscode/blob/1.95.3/src/vs/base/browser/ui/menu/menu.ts#L551-L554)의 체크 표시 위치에 확장 이미지를 넣을 수는 없다.
