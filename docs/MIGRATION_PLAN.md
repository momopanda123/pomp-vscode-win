# POMP for VS Code 마이그레이션 계획

대상: `C:\Project\pomp-vscode` (원본 POMP와 같은 제품 버전을 사용하며 별도로 빌드·설치하는 VS Code 확장).

- **기존 구현**: §1~6은 `pomp` 0.7.5에서 시작한 이관 계획이다. 기존 로컬 VSIX와 로그는 2026-12-20 **0.7.6 릴리스 전 작업 트리** 기준이다. 설치 후보의 모든 통과 조건을 입증하지 않는다.
- **현재 이식 기준**: `v0.8.1` (`f220373a060afa24747bb08a871a74da47767afb`, 외부 `omp`). [기준선과 릴리스 대조 절차](UPSTREAM_PROVENANCE.md)에서 `v0.7.7`~`v0.8.1` 변경을 구분한다.
- **제품 버전**: 이식 기준 릴리스의 `Directory.Build.props` 버전을 호스트·확장·WebUI에 동일하게 적용한다. VS Code 수정이나 재패키징만으로 버전을 올리지 않는다. 엔진과 통신 규격은 별도 버전을 유지한다.
- **VS Code 연동**: 편집기·탐색기·파일 구조에서 작업 범위, 질문, 참고 자료를 연결했다. §7의 이식 결정, [기능 대응표의 검증 범위](FEATURE_PARITY_MATRIX.md#검증-범위), [통신 규격](HOST_RPC_PROTOCOL.md)을 함께 본다. 소스 연결이나 제품 버전 일치만으로 설치본 인수를 완료 처리하지 않는다.

### 릴리스 검증 경로

- `node build/check-upstream.mjs <원본>` → `.\build\build.ps1 -UpstreamRoot <원본>`: 깨끗한 태그, 공통 경로 누락, 호스트 적응분, 메뉴·아이콘, 버전 및 패키지 무결성을 검사한다.
- `node tests/webui-parity.mjs <원본>`: 양쪽 번역표와 모델 선택·구독 연결의 React 출력 비교. 두 저장소의 WebUI 코드를 실행하므로 검토한 원본만 사용한다. 화면 픽셀이나 실제 키 입력 검사는 아니다.
- `dotnet run --project tests/AgentRoles -- --host-parity`, `dotnet run --project tests/Pomp.VSCode.Host.Tests`, `node --test tests/host-engine-e2e.mjs`: 호스트 기능 분리, 프로필, 승인, 실행·종료·재시도 및 활성 기록 보호. `$env:POMP_TEST_ENGINE`에 고정된 `omp.exe`를 지정한 `dotnet run --project tests/AgentRoles -- --problem-engine`은 에이전트 해결 요청을 실제 엔진으로 검사한다.
- `$env:POMP_UPSTREAM_ROOT = '<원본>'` 후 `node --test tests/history-interop.mjs`: 두 제품의 저장소와 실제 엔진을 별도 프로필에서 실행한다. 추론은 로컬 테스트 서버로 제한한다. 실행 중인 IDE에 연결하거나 사용자 대화를 교환하지 않는다.
- `.\tests\extension-install.ps1 -CodeCli <code.cmd> -PreviousVersion 0.7.8`: `artifacts`의 이전·현재 VSIX로 임시 프로필 업그레이드와 새 프로필 설치, 엔진·고지 해시 및 제거를 검사한다. 최소 버전과 최신 지원 버전에서 각각 실행한다. 편집기 화면·IME·사용자 계정은 별도 인수 항목이다.

## 1. 목표와 첫 완료 기준

기존 Visual Studio 제품은 그대로 유지한다. Visual Studio, VS SDK, WebView2를 설치하지 않은 PC에서 VS Code 확장 하나로 사용할 수 있게 만든다. 두 제품은 버전을 맞추고 별도 패키지로 배포한다.

**첫 데모:** VS Code에서 폴더를 열고, 저장하지 않은 코드를 선택해 POMP에게 수정을 요청한다. 에이전트가 디스크가 아닌 현재 코드를 읽고, 사용자가 Diff를 승인하면 해당 편집기 버퍼만 바뀐다. 한 번의 Undo로 돌아갈 수 있다. 거부하거나 승인 대기 중 원문이 바뀌면 아무것도 적용하지 않는다.

- 첫 지원 범위는 Windows x64의 로컬 VS Code Desktop이다. 현재 `omp.exe`, DPAPI, 프로세스 정리용 Windows Job Object, 보호 경로 판정이 Windows에 묶여 있다.
- 여러 폴더가 열린 창에서는 대상 루트를 명시적으로 선택한다. 해당 루트에 대화·도구·승인을 귀속한다. 폴더가 없으면 작업 폴더 선택을 안내한다.
- macOS/Linux, ARM64, Remote SSH·WSL·Dev Containers는 플랫폼별 엔진·인증·경로·프로세스 검증 후 별도 지원한다. 브라우저 전용 vscode.dev는 로컬 프로세스를 시작할 수 없어 이 설계의 대상이 아니다. 기존 POMP의 **원격 모델 공유**는 별개의 이관 기능이다.

## 2. 아키텍처 결정

**VS Code API는 TypeScript 확장이 담당하고, 기존 C# 코어는 확장이 관리하는 로컬 자식 프로세스에서 실행한다.** 채팅과 권한 처리를 TypeScript로 다시 작성하지 않는다. 대신 프로세스 하나와 양방향 통신 비용이 추가되므로 첫 단계에서 패키지 크기·시작 시간·종료 처리를 먼저 검증한다.

```mermaid
flowchart LR
    UI[React WebviewView] <-->|postMessage| Ext[TypeScript 확장]
    Ext <-->|편집기·탐색기·진단·작업| IDE[VS Code API]
    Ext <-->|양방향 JSON-RPC · stdio| Host[Pomp.VSCode.Host · .NET]
    Host <-->|기존 omp RPC · NDJSON| Engine[omp.exe + Pomp.OmpExtension]
```

| 새 저장소 경로 | 작업 |
|---|---|
| `extension/` | 신설. `package.json`, 명령·메뉴·키 바인딩·설정, WebviewView, 프로세스 관리, VS Code API 호출과 이벤트 전달 |
| `src/Pomp.VSCode.Host/` | 신설. .NET 10 Windows x64 실행 파일, `PompConversationHost` 조립, `IUiChannel`, 설정·환경·로그, 편집기 어댑터 RPC 구현 |
| `src/Pomp.Contracts/`, `src/Pomp.Core/`, `src/Pomp.Tools/` | 기존 `netstandard2.0` 프로젝트 재사용. 세션·권한·도구·엔진 통신 유지. VS 전용 가정은 실제 필요한 경계에서만 변경 |
| `src/Pomp.WebUI/` | 기존 React/Vite 화면과 상태 처리 재사용. WebView2 전송·파일 첨부·테마·포커스·정적 리소스 로딩 교체 |
| `src/Pomp.OmpExtension/`, `engines/omp/`, `build/` | 패치·해시·공급자 카탈로그·엔진 훅 유지. 프롬프트, 제공 도구, 빌드·패키징을 VS Code 기준으로 변경 |
| `tests/` | 재사용 가능한 코어·엔진·UI 테스트와 새 RPC 및 VS Code Extension Host 통합 테스트 |

### 원본과 동기화

- 첫 이관 때 원본 기준 커밋과 미커밋 변경을 구분해 기록한다. 공통 소스와 빌드 입력만 선별해 가져온다. 원본의 `Directory.Build.props`, 잠금 파일, `Pomp.Contracts`가 포함하는 `Pomp.WebUI/src/rpc-slash-fallbacks.json`, 라이선스 및 서드파티 고지를 빠뜨리지 않는다.
- `Pomp.VisualStudio`, 기존 `Pomp.Vsix.*`, VS CodeLens 공급자, `.vs`, `.pomp/local`, 계정·로그, `bin/obj`, `node_modules`, 기존 VSIX는 통째로 복사하지 않는다. 필요한 순수 로직만 선별한다.
- 새 저장소가 `..\pomp`를 참조하거나 심볼릭 링크에 의존하지 않게 한다. 이후 원본 개선은 기록한 기준점부터 공통 경로의 변경만 검토해 가져오고 계약 테스트를 실행한다. 호스트별 변경은 가능한 한 신규 프로젝트에 둔다.

## 3. 반드시 지킬 경계

### 통신과 수명

- VS Code 창별로 선택한 루트에 호스트 하나를 두고, 대화별 엔진 소유권은 `PompConversationHost`에 둔다. Webview를 닫거나 새로 그린다고 대화나 엔진을 다시 만들지 않는다.
- 기존 `{type, id?, payload?}` UI 메시지는 유지한다. `ui/ready` 이후 `host/hello`, 대화 재생, 미결 승인·질문, 계정·도구 상태를 복구한다. Webview에서는 `acquireVsCodeApi()`를 한 번만 호출한다.
- 확장↔호스트는 기존 omp 스트림과 **별도**인 양방향 JSON-RPC를 쓴다. 시작 시 프로토콜 버전·기능 목록을 교환하고, 요청 ID·루트 세대·취소·시간 제한·종료 오류를 처리한다. stdout은 프로토콜 전용, 로그는 stderr와 POMP 출력 채널로 분리한다. 호스트가 편집기 응답을 기다리는 중에도 확장이 역방향 요청을 처리해야 한다.
- Webview 메시지가 임의의 확장 명령이나 호스트 RPC를 호출하지 못하게 한다. 메시지 종류·크기·경로를 검증하고 CSP, nonce, `asWebviewUri`, 제한된 `localResourceRoots`를 적용한다. 편집기 API는 명시한 작업만 허용한다.
- 루트 전환·창 종료·확장 비활성화·부모 프로세스 소실 시 요청과 승인을 무효화하고 자식 프로세스를 정리한다. 중단된 변경·명령을 자동 재시도하지 않는다.

### 신뢰·데이터·권한

- VS Code Restricted Mode에서는 호스트와 엔진을 시작하지 않는다. Workspace Trust 승인 후에도 POMP 자체의 프로젝트 실행 설정 검토와 도구별 승인 절차는 유지한다. 저장소 설정으로 승인 수준을 낮추거나 실행 파일 경로를 바꾸지 못하게 한다.
- `.pomp`의 프로젝트 규칙·역할·스킬·정책은 공유한다. 실행 중에는 VS의 `.pomp/local/`과 VS Code의 `.pomp/local/vscode/` 기록을 분리한다. 다른 IDE에서 대화를 이어가려면 진행 중인 작업을 마치고 Visual Studio를 모두 종료한 뒤 VS Code 명령 팔레트에서 **POMP: Visual Studio와 대화 및 작업 기록 동기화…**를 실행한다. VS Code 호스트를 중지한 뒤 파일을 양방향으로 병합하고 다시 시작한다. 동기화가 끝날 때까지 Visual Studio를 열지 않는다.
- 한쪽에만 있는 대화와 저장된 워크플로를 추가한다. 삭제는 전파하지 않으므로 지운 항목이 다시 나타날 수 있다. 같은 대화에 양쪽에서 서로 다르게 기록했거나 같은 ID의 워크플로 내용이 다르면 덮어쓰지 않고 중단한다. 교체 전 파일은 같은 폴더에 `.bak`으로 보관한다. 가져온 자동화 규칙은 꺼진 상태로 둔다. IDE 책갈피·인증·승인·실행 중인 작업은 옮기지 않는다.
- 사용자 데이터와 엔진 프로필은 확장 전용 `globalStorageUri` 아래에 둔다. 기존 코어가 관리하는 비밀은 Windows 보호 방식을 유지하고, 확장이 직접 보관하는 비밀만 `SecretStorage`에 둔다. 원본 계정·토큰·영구 승인·원격 연결은 자동 복사하지 않는다. 같은 루트를 두 창에서 열면 단일 쓰기 소유권을 확인한다.
- 지원 도구 목록은 호스트 등록, `POMP_HOST_TOOLS`, 엔진 안내문, UI, 역할별 허용 목록에서 일치시킨다. 현재 `HostToolCatalog.CreateDefault()`를 그대로 등록하지 않는다. 미지원 기능은 숨기며, 직접 호출해도 실행하지 않는다.

### 편집 안전성: 두 경로를 따로 검증

1. **버퍼 수정:** `read_buffer` → `edit_buffer_hashline` → 기존 승인 카드 → 대상 URI·루트·문서 버전·내용 해시 재검사 → VS Code 편집 API로 한 번에 적용. POMP가 저장을 호출하지 않는다. VS Code의 사용자 Auto Save 설정은 변경하지 않는다.
2. **엔진의 디스크 수정:** `edit`, `write`, `ast_edit` 적용 등은 버퍼 수정과 다르다. `pre-edit.ts`는 현재 상태 파일을 읽지 못하면 통과하므로 그대로 의존하지 않는다. 미저장 문서·상태 누락·연결 단절·승인 중 생긴 미저장 변경은 차단한다. 이 경로를 검증한 뒤 기본값을 원본과 같은 허용(`guarded`)으로 열었다. VS의 파일 재로드 억제 동작을 흉내 내려고 이전 내용을 디스크에 다시 쓰지 않는다. 셸·MCP는 별도 실행 권한이며 이 보호가 OS 샌드박스는 아니다.

## 4. 구현 순서와 통과 조건

| 단계 | 구현 범위 | 다음 단계로 넘어가는 조건 |
|---|---|---|
| 0. 독립 빌드와 설치 | 공통 소스 이관, 확장 매니페스트·F5 구성, 자체 포함 .NET 호스트, 고정 엔진·고지 검증, `vsce package --target win32-x64` | 원본 폴더와 Visual Studio가 없는 환경에서 로컬 VSIX 설치, 호스트↔확장 왕복, 엔진 버전 확인과 종료 성공. 압축 크기·시작 시간·메모리 실측 |
| 1. 실제 채팅 | 사이드바, Webview 전송, 설정·로그, 계정 연결·모델 선택, 실제 omp 스트리밍·중지·새 대화·기록 복구 | 실제 엔진으로 두 턴 대화. 중지 뒤 재질문, 뷰 재생성 뒤 대화·승인 복구, 한글 조합 중 Enter 처리 확인 |
| 2. 첫 데모 | 문서·선택·탐색기 참조, 컨텍스트 바구니, 진단 조회, 버퍼 읽기·수정, Diff·승인·거부·Undo | 첫 완료 기준 통과. 승인 중 다른 파일로 전환하거나 원문을 수정해도 잘못된 파일에 적용되지 않음. 미신뢰 폴더 실행 차단 |
| 3. 편집기 사용성 | Live 추적·변경 표시·원복, 대화별 책갈피, 인라인 완성, 설명 캡션, 선택 영역 질문, 파일 첨부·붙여넣기, 디스크 편집 보호 | 탭 전환·동시 요청·외부 수정 시 표시와 원복 대상이 유지됨. 미저장 작업을 덮어쓰지 않음. 드롭에서 원본 경로가 없으면 파일 선택으로 연결 |
| 4. 개발 도구 | 빌드·테스트·Git·디버거·중단점·출력, .NET 프로젝트와 패키지 작업 | .NET과 비.NET 예제에서 지원 작업만 표시. 승인·거부·취소·실패가 실제 결과와 일치하며 다른 작업을 중단하지 않음 |
| 5. POMP 전체 기능 | 지식·검색·마이그레이션, 멀티 계정, 역할·팀·조언자, ACP, 워크플로·격리 실행·자동화, MCP·스킬·규칙, 원격 모델·메신저, 화면 제어 | 원본 기능별로 동등 지원·대체 UX·플랫폼 제약을 기록. 역할별 권한, 자동화 중복 실행 방지, 원격 승인 제한, 화면 제어의 로컬 동의 확인 |
| 6. 설치 후보 검증 | 깨끗한 환경에서 설치·업데이트·제거, 오류 복구, 한·영 UI, 키 충돌, 고대비, 라이선스·무결성, 크기 예산 점검 | VS와 VS Code로 같은 저장소를 열어도 기록·승인이 섞이지 않음. 엔진 변조 시 실행 거부. 종료 후 고아 프로세스 없음. 로컬 설치본과 검증 결과 확보 |

단계 0에서 크기를 확인하는 이유: `omp.exe`의 압축 전 크기는 `engines/omp/engine.props`의 `PompOmpSize`로 고정한다. 자체 포함 .NET 런타임을 더한 **실제 VSIX**로 배포 경로의 용량 제한을 확인한다. 초과하면 오프라인 설치본을 유지하면서 검증된 런타임 분리 방식을 비교한다. 임의의 시스템 `omp`로 대체하지 않는다.

## 5. Visual Studio 기능을 옮기는 방식

| 원본 | VS Code 설계 |
|---|---|
| ToolWindow·WebView2·테마 | Activity Bar + `WebviewViewProvider`, VS Code CSS 변수, CSP를 적용한 로컬 번들 |
| VSCT·옵션 페이지 | `contributes.commands`, `menus`, `keybindings`, `configuration`. 기존 키는 기본 단축키와 충돌하지 않을 때만 `when` 조건으로 등록 |
| DTE·솔루션 탐색기 | `activeTextEditor`, `workspaceFolders`, Explorer 다중 선택 URI, `workspace.fs`. 폴더와 실제 .NET 솔루션을 구분 |
| Error List·Output | `languages.getDiagnostics()`와 변경 이벤트. 출력은 POMP가 직접 수집한 로그·작업 결과로 한정하고 타 확장의 출력 전체를 읽는다고 가정하지 않음 |
| Live·책갈피·캡션·자동완성 | `TextEditorDecorationType`, 대화별 `TreeView`, `CodeLensProvider`, `InlineCompletionItemProvider`. VS 전용 네이티브 창 대신 제공자 API 사용 |
| 빌드·Test Explorer·Git | 구성된 VS Code Task와 승인된 프로젝트별 CLI 사용. 다른 확장의 테스트 목록을 전부 열람할 수 있다고 가정하지 않음. Git은 저장소와 대상 변경을 확정한 뒤 기존 승인 정책 적용 |
| 디버거·MSBuild·NuGet | `vscode.debug`와 지원되는 디버그 어댑터 기능만 노출. 프로젝트 평가·패키지 작업은 .NET 환경에서 별도 승인 후 실행. 파일 생성과 프로젝트 포함을 같은 작업으로 간주하지 않음 |

## 6. 검증 자료와 첫 작업 단위

- 원본 기준: `src/Pomp.VisualStudio/Composition/PompServices.cs`의 `CreateSession`, `src/Pomp.Contracts/Adapters/AdapterContracts.cs`, `src/Pomp.Tools/HostToolCatalog.cs`, `docs/ui-protocol.md`, `src/Pomp.WebUI/src/{protocol,hooks}.ts`, `src/Pomp.OmpExtension/extensions/pre-edit.ts`, `engines/omp/engine.props`.
- 회귀 검사: `tests/AgentRoles`의 코어 검사를 새 런타임에서 실행할 수 있도록 분리한다. `editor-session-routing.mjs`, `live-edits.mjs`, `chat-edit-choice.mjs`, `ask-form.mjs`, `knowledge-guard.mjs` 등은 기존 WebView2·경로 의존을 확인한 뒤 이관한다. VS UI 자동화는 그대로 재사용하지 않는다.
- 통합 검사: `@vscode/test-electron`으로 실제 Extension Host에서 다중 루트, 미저장 버퍼, 승인 대기 중 편집·취소, 이모지·한글·CRLF, 창 재시작, 호스트 비정상 종료를 검증한다. 화면·포커스·IME는 실제 VS Code 설치본에서도 확인한다.
- 최초 이관의 단계 0 산출물과 이후 번들을 구분한다. 0.7.7 반영분은 공통 회귀 사례와 구형 파일 요청 호환성부터 확인하고 명령 연동 후 새 번들로 단계 6을 검증한다. 원본 제품 수정이나 원격 게시 작업은 포함하지 않는다.

## 7. 원안 T01~T16과 최신 동작(`pomp` 0.7.7)의 차이 및 이식 지침

원본 `docs/work-targets-plan.md`는 Git에서 제외된 설계 원안이다. `dfd8368`의 `docs/screen-guide.md`와 `docs/architecture.md`에도 실제 명령 등록보다 넓은 설명이 있다. VS 사용자에게 노출된 동작은 `src/Pomp.VisualStudio/Pomp.vsct`, `Commands/PompCommands.cs`, `Commands/PompCommandActions*.cs`, `Editor/InlineEditPrompt.cs`의 연결을 기준으로 판단한다. 보조 클래스만 있는 기능은 **원안 보완**으로 남긴다. 아래 항목은 인수 기준이지 통과 기록이 아니다.

### 7.1 시나리오별 차이와 이식 결정

| ID | 원안과 0.7.7의 차이 | VS Code 이식 기준 |
|---|---|---|
| T01 | 질문·복사·삽입·POMP 및 채팅·편집기 기능 그룹은 등록됐다. VS의 설명·리뷰·고치기·테스트 프리셋 등록은 삭제됐고 대상 선택·관련 코드 메뉴도 없다. | 원본 한영 문구와 우클릭 순서를 따른다. VS Code 전용 프리셋·관련 코드·대상 선택은 명령 팔레트·단축키·작업 대상 뷰에 분리한다. 메뉴 표시만으로 검색·모델 호출을 시작하지 않는다. |
| T02 | `ScopeExplorer`는 프로젝트 노드와 설정 파일을 구분하고 가상 그룹을 구성원으로 푼다. | `pomp.projectFiles`와 확인된 소속으로만 논리 프로젝트를 지정한다. 물리 폴더·파일을 임의로 승격하지 않는다. |
| T03 | `projectPath`를 포함해 중복을 제거하며 해석 실패 시 일부만 보내지 않는다. | 같은 루트의 혼합 선택 순서를 유지한다. 다른 루트가 섞이면 전체를 거절하고 빈 탐색기 선택은 편집기로 대체하지 않는다. |
| T04 | 질문은 직접 선택 → 멤버 → 공백을 뺀 줄 → 대상이 없으면 `editorSnapshot` 순이다. | 호출 당시 문서와 모든 선택을 고정한다. 클래스 전체를 자동 선택하거나 다른 편집기로 다시 읽지 않는다. |
| T05 | VS는 심벌 검색·이동한 선언 재확인을 제공하지만 현재/전체 부분 선언을 고르는 메뉴는 별개다. | `IWorkspaceSymbolSearch`와 `IWorkSymbolResolver`를 언어 제공자에 연결한다. 소속·선언 ID·원문 지문이 일치하지 않거나 모호하면 재선택한다. |
| T06 | `ScopeTree` 구현은 있으나 고정 트리를 여는 VS 명령은 없다. | **원안 보완**: `TreeView`로 검색·정렬·이동·강조·고정·문서 갱신과 여러 심벌의 우클릭을 지원한다. 참고 추가 시 기존 범위를 보존한다. |
| T07 | VS의 선언 검색·Peek 보조 코드는 모든 관계의 제공자 지원을 보장하지 않는다. | 기능별로 정상 0건·미지원·실패·시간 초과·취소를 구분한다. 늦은 결과는 버리고 텍스트 일치를 실제 참조로 계산하지 않는다. |
| T08 | `ScopeRelations`가 있어도 관련 코드·영향 분석의 메뉴 진입점은 없다. | **원안 보완**: 요청한 관계만 조회하고 순환을 막는다. 결과는 기본 참고 자료로 두며 명시적 영향 분석만 읽기 전용 모델 요청으로 보낸다. |
| T09 | 질문 창은 작업 대상 변경이 아니라 에이전트/팀과 대화를 고른다. `Enter`는 질문, `Shift+Enter`는 초안, `Esc`는 취소다. | `GetPromptTargetCatalog` 조회와 `SelectPromptSessionAsync` 확정을 나눈다. 일회성 `target`/`pickTarget`과 구분하고, 전환 실패 시 다른 대화로 보내지 않는다. |
| T10 | 컨텍스트 추가는 `requestFiles`에 `appendRequestFiles`로 누적한다. `files`는 참고 첨부다. | 범위 지정은 교체, 추가는 누적한다. 원문·경로·지식·`@#` 위치 참조를 구분하고 `codeReferences`·`referenceOrder`로 혼합 순서를 보존한다. |
| T11 | 다중·사각 선택은 단일 코드 참조·지식에 쓸 수 없다. `ScopeSpan`의 편집 검사와 달리 질문 창에는 `Ctrl+Enter` 미리 보기가 없다. | 독립 편집 명령을 유지한다. **원안 보완**: 동일 문서 500,000자 이하, 비중첩 1~5구간, 각 24,000자 이하만 허용한다. 승인 시 버전·쓰기 가능 여부를 다시 확인하고 한 번에 적용·실행 취소한다. |
| T12 | `WorkRange`는 0 기반 UTF-16, 끝 제외다. 이름 위치는 본문 범위가 아니다. | 역방향·다음 행 0열·한글·보조 평면·CRLF/LF를 검증한다. 원래 줄바꿈을 포함한 선택 지문과 버퍼 편집 해시를 구분한다. |
| T13 | `host/hello.workTargets`와 거절 응답이 추가됐다. 범위와 슬래시 명령을 함께 보내지 않는다. | 지원되지 않는 범위·과대 요청을 파일 전체로 확대하지 않는다. `clientMessageId`로 거절된 초안만 복구한다. 초대형 행의 `startColumn`/`nextColumn` 조각은 편집 근거가 아니다. |
| T14 | 큐·재시도·이력에 범위와 읽기 전용 상태가 추가됐다. 읽기 전용 요청은 `steer`할 수 없다. | 전송 시점의 수신자·대화·참고·정책을 유지한다. 실행 직전 허가된 버퍼로 재검증하며 다른 탭에 결과를 보내지 않는다. `strict`는 범위 지시이지 권한이 아니다. |
| T15 | `VsKeyBindings`가 VS의 사용자 지정 키를 보존한다. VS 키 조합을 그대로 복사할 이유는 없다. | 기존 `Ctrl+Alt+P` 조합과 `Alt+J`, Live·책갈피를 유지한다. 한영·IME·포커스·좁은 창·테마·고대비는 설치본에서 검증한다. |
| T16 | 클래스 뷰·개체 브라우저 연결과 대체 트리는 안내서만으로 확인할 수 없다. | **원안 보완**: 공개 API로 소속과 위치를 확인할 때만 원래 노드를 사용한다. VS Code 1.95와 현재 버전에서 대체 트리까지 별도 검증한다. |

**원안 밖 변경**: 사용자 설정 `pomp.modePolicy.maxUltraWorkers`는 기본 4, 범위 1~16이다. 네이티브 omp에는 첫 워커와 추론 단계만 전달하고, 세션은 순서 있는 목록을 보존한다. ACP는 실행 중인 작업 수로 상한을 적용하고, 다음 배치도 이전 순서에 이어서 배정한다. `pomp.defaultStrictWorkScope`는 기본 `false`이며 새 대상에 대한 지시일 뿐 도구 권한을 바꾸지 않는다.

### 7.2 `pomp-vscode`가 유지해야 할 다중 언어·호스트 고유 경계

- **편집기 언어 모드 우선(`LanguageId`)**: `Pomp.Contracts/Adapters/AdapterModels.cs`의 `BufferSnapshot.LanguageId`, `Pomp.Tools/Internal/ScannedLanguage.cs`의 `ByLanguageId`, `DeclarationScanner`/`SymbolOutline`/`SourceDeclarations`/`GetEditorContextTool`/`ReadBufferTool`의 `languageId` 전달은 VS Code의 `files.associations`·수동 언어 모드 전환 지원을 위해 유지한다.
- **작업·테스트 및 프로젝트 인식**: `TestListResult.TaskSelector`는 호스트가 만든 선택자를 그대로 전달한다. VS Code의 `task:` 구문, `TestRunResult.TaskName`/`TaskExitCode`, `pomp.projectFiles`, `pomp.buildTask`/`pomp.testTask`, `query_solution`의 VS Code 파일 트리 안내는 호스트에서 관리한다.
- **호스트 격리·보안**: `.pomp/local/vscode/` 저장 분리, `IPompProfileEnvironment`/`IPompToolAllowlist`, `Pomp.OmpExtension/lib/profile.ts`, `BundledEngineVerifier` 무결성 검증, VS Code Webview CSP/전송/테마(`host/theme`)는 덮어쓰지 않고 병합한다.

참고: [VS Code Webview](https://code.visualstudio.com/api/extension-guides/webview) · [Workspace Trust](https://code.visualstudio.com/api/extension-guides/workspace-trust) · [VS Code API](https://code.visualstudio.com/api/references/vscode-api) · [플랫폼별 확장 패키징](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platformspecific-extensions) · [확장 테스트](https://code.visualstudio.com/api/working-with-extensions/testing-extension)
