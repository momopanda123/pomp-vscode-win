# Upstream Provenance (`C:\\Project\\pomp` -> `pomp-vscode`)

## 기준선과 증거

아래 커밋은 **원본 `C:\Project\pomp`**의 이력이다. VS Code 쪽 커밋이나 배포 이력과 구분한다.

| 시점 (+0900) | 원본 기준 | 해석 |
|---|---|---|
| 2026-12-19 최초 이관 | `v0.7.5` `3b37272248f3ef8da7e69e9b91cd77e66e1fa69c` + 당시 작업 트리 | 문서 끝의 미커밋 포함 107개·제외 13개는 **최초 이관 기록**이다. |
| 2026-12-20 약 16:50 재동기화 | `0.7.6` 릴리스 직전 작업 트리 | 별도 커밋·트리 해시가 기록되지 않았다. 아래 태그와 내용이 동일하다고 간주하지 않는다. |
| 2026-12-20 17:00:26 | `v0.7.6` `93f99264259cad0f68f90543e127ddb3f29b230b` | 변경 분류의 **비교 시작점**. 이전 작업 트리를 소급해 식별하는 값이 아니다. |
| 2026-12-21 18:05:00 | `v0.7.7` `dfd83680c8899fe2d0529edf87c548dcbb00cdf8` | **이식 기준 커밋**. 부모는 위 `v0.7.6`. 확인 당시 `HEAD`·`update`·`origin/update`가 이 커밋을 가리켰다. |

- **0.7.7 대조 시점의 원본 미커밋분**: `git -C C:/Project/pomp status --porcelain=v1 -b --untracked-files=all`에서 브랜치 행만 출력. 스테이징 0개·미스테이징 0개·무시되지 않은 미추적 0개. 이전 작업 트리의 107개를 더하지 않는다.
- **별도 설계 원안**: 원본 `docs/work-targets-plan.md`는 `.git/info/exclude`에 지정된 로컬 파일이다. `0.7.6` 기준 설계지만 두 태그의 변경 목록에는 없다. 대조한 원본 바이트의 SHA-256은 `50dbc439b2da39fe3c2bf1736c238c92ba77f6d9fa93340000b6781171e2960a`. T01~T16은 [이관 계획 §7](MIGRATION_PLAN.md)과 [기능 대응표](FEATURE_PARITY_MATRIX.md)에서 릴리스 명령과 구분한다.
- **엔진**: 두 태그 사이 `engines/omp/` 변경 없음. 양쪽 `engines/omp/engine.props`의 고정값은 `omp.exe` `19.8.6`, `336,630,272`바이트, SHA-256 `5bea8ab0fb13e436d2c7436538fff4cef02e9d00d6dedb3c1ea503d585efb31b`, 고지 SHA-256 `4a2f7a46dc964fa1b1d3ff7c1d911399150d18a441bb8f9b5856eb02594da8eb`.
- **제품 버전**: 확장·호스트·WebUI는 이식 기준인 POMP와 일치시킨다. 빌드·실행에 원본 경로나 링크를 사용하지 않는다. 이전 `0.1.x` 표기는 당시 산출물과 검증 대상을 식별하기 위한 것이다.

## POMP 0.8.1

- **고정 기준**: `v0.8.1` `f220373a060afa24747bb08a871a74da47767afb`. `v0.8.0` 이후 먼저 이식한 기능은 [기능 대응표](FEATURE_PARITY_MATRIX.md)에 정리했다. 이 버전부터 원본과 VS Code 이식본에서 테스트 프로젝트와 테스트 스크립트를 유지하지 않는다.
- **Marketplace 업데이트 ID**: `momopanda123.pomp-vscode-windows`. 기존 Marketplace 항목을 업데이트하려면 이 ID를 유지한다. Git 저장소 이름은 확장 ID와 별개다. `v0.8.1` 태그는 그대로 유지하며, 교체한 VSIX의 소스 커밋과 SHA-256은 릴리스 노트에 기록한다.

## POMP 0.8.0 — 외부 `omp` 분리

- **고정 기준**: `v0.8.0` `75bdeb8536824d95edbd89bfd7271c689d7d9824`. `node build/check-upstream.mjs C:\Project\pomp` 기준 `611 identical, 279 adapted`.
- **엔진**: VSIX에서 번들 `omp.exe`와 `engines/omp/` 패치를 제거하고 PC에 설치된 공식 `oh-my-pi`(`omp`)를 사용한다. 미설치 PC에서는 `OmpInstaller`가 SHA-256이 고정된 공식 설치 스크립트로 자동 설치한다.
- **호스트·확장 정렬**: `StrictEnginePolicy.cs`와 `BundledEngine*.cs`를 제거하고, `OmpInspector.cs`·`WorkspaceProcessLauncher`(워크스페이스 내부 실행 파일 차단)·`pomp.ompExecutablePath`·`pomp.extraArguments`(`scope: "application"`)를 반영했다. `HostControlTools`는 `AllowedToolRegistry`와 `VsCodeSupportedTools`에 허용 예외를 등록했다.
- **태그 이후 작업 트리 반영**: `v0.8.0`(`75bdeb8`) 위의 원본 작업 트리 변경을 반영했다. 공통 `src/` 124건(`Persistent + Ultra` 동시 모드, `chat_sessions`, 답변 `forwardTurn`, `DesktopTurn` 및 여러 대화 화면 제어, `/btw` 탭별 유지, 기록 탭 분리, `chat/loadOlder` 재생 압축 보관, `Recipient` 모델 고정, `local-models.ts` 추론 단계 판별, ACP 호스트 도구·누락 맥락 전달), VS Code 설정(`pomp.computerMultipleConversations`)·도구(`VsCodeSupportedTools`의 `chat_sessions`)·문서(`README*.md`, `FEATURE_PARITY_MATRIX.md`)를 정렬했고, 원본과 동일하게 테스트 코드(`tests/`, `extension/test/`, 테스트 프로젝트·패키지 참조)를 모두 제거했다.

## POMP 0.7.9 — omp 19.8.10

- **고정 기준**: `v0.7.9` `164ffe4659a7f82701fc7a55820759e7ed782531` (2026-12-23 10:45:13 +0900). `git diff --name-status v0.7.8 v0.7.9` 기준 132개(추가 16, 수정 115, 이름 변경 1)다. 태그 이후의 원본 작업 트리 변경은 포함하지 않는다.
- **엔진**: `oh-my-pi` `3d15822d37f008300c4512b7f279aa3894829b45` + `engines/omp/pomp-v19.8.10.patch`(패치 SHA-256 `a9b7bde3f3f1ecfe1c4fc3ac5996314296ccd74df6e47129c2895f4e6940205e`). `omp.exe`는 388,104,704바이트, SHA-256 `95a77ed4894256fb20e4a9ef54e06d52771282f6bbfc66ca660ec11c7b45c94c`. 고지 해시는 19.8.8과 같다. 공급자 목록에 `Neuralwatt`가 추가됐다.
- **공통 반영**: 바뀐 공통 경로 115개를 줄 단위로 대조했다. 69개는 원본과 같고 46개는 VS Code 적응분을 유지한 채 병합했다. 기록 패널과 선택 삭제, 턴 이동, 코드 점검의 에이전트 해결 요청, ACP Ultra·추론 선택, 다중 Ultra 워커, 조언자 기록 삭제가 포함된다.
- **이식 제외**: `Pomp.VisualStudio`, VSIX 매니페스트, 마켓플레이스 게시 스크립트와 원본 문서.
- **태그 이후 먼저 반영한 수정**: `v0.7.9`의 코드 점검 에이전트 해결 요청(`workspace/problems`의 `solve`)은 실제 엔진에서 실패했다. 새 탭의 자동 도구 조회가 단일 `_toolsTicket`을 덮어쓰고, 안정되기 전의 엔진이 전송을 거절했기 때문이다. 원본의 **커밋 전 작업 트리**에서 `PompSession.Problems.cs`, `ProblemAgentChecks.cs`, `ProblemEngineIntegration.cs`와 이를 실행하는 테스트 연결만 가져왔다. 다음 태그에서 이 항목을 다시 대조한다.
- **Antigravity 첫 연결(이식본 수정)**: 다른 모델 공급자가 없을 때 복원된 탭은 저장된 omp 대화 ID를 Antigravity에 넘겨 로그인이 항상 실패했다. `PompSession.AcpSelection.cs`에서 CLI 응답을 먼저 확인하고, 성공하면 그 탭에서 새 Antigravity 대화를 시작한다. 이전 대화 파일과 기록은 그대로 두고, 실패하면 탭을 바꾸지 않는다. 검사 `--acp-sign-in`.
- **태그 이후 먼저 반영한 기능**: 같은 작업 트리의 도구 프리셋(`ToolPresetStore.cs`, `AgentRoster.cs`, `PompSession.Tools.cs`, `extensions/tools.ts`, `ToolPresets.tsx`와 역할 편집기, 검사 `--tool-presets`)을 줄 단위로 병합했다. 검사의 엔진용 역할 사본 경로만 `.pomp/local/vscode/`에 맞췄다. 이어서 같은 작업 트리의 나머지 변경도 병합했다. 스킬의 적용 범위 표시(`SkillCatalog.cs`, `SkillsView.tsx`, 검사 `--skill-scopes`), 지식 목록에 합친 에이전트 제안(`KnowledgeView.tsx`), 한글 규칙 이름(`RuleCatalog.cs`), 대화별 규칙 제외와 되돌리기·재시도·분기 때의 선택 유지(`RuleSelection.cs`, `KnowledgeSelection.cs`, `project-rules.ts`, `ContextBasket.tsx`, 검사 `--knowledge-files`·`--retry-settle`)다. 원본에서도 아직 커밋되지 않았으므로 다음 태그에서 다시 대조하고, `tests/webui-parity.mjs`의 태그 이후 문구 목록을 뺀다.
- **태그 이후 고친 결함**: 원본의 커밋 전 작업 트리에도 같은 수정이 있다(마지막 항목의 목표 카드·계획 편집 제외). 다음 태그에서 다시 대조하고, 원본과 같아진 파일은 적응분에서 뺀다.
  - **메시지 재시도**: `v0.7.9`는 분기한 대화에 에이전트를 적용한 직후 보내므로, 엔진이 안정되기 전이면 `원래 요청을 보내지 못했어요`로 실패한다. `PompSession.MessageActions.cs`는 엔진이 안정된 뒤 보낸다. 회귀 검사는 `--retry-settle`(`RetrySettleChecks.cs`)이다.
  - **여러 대화에서 호스트가 멈춤**: `Process`의 출력 파이프는 동기 핸들이라, 기다리는 읽기마다 .NET 스레드 풀의 스레드를 하나씩 붙잡는다. 엔진마다 둘이므로 대화 몇 개로 풀이 바닥나고, CPU가 바쁘면 .NET이 스레드를 천천히 늘려 호스트 전체가 몇 초씩 멈춘다. `SystemOmpProcessLauncher.cs`는 파이프마다 전용 스레드에서 기다린다. 회귀 검사는 `--engine-output`(`EngineOutputChecks.cs`)이다.
  - **시작 중인 엔진을 종료**: 설치·업데이트 직후의 첫 시작이나 바쁜 PC에서는 엔진이 정상으로 시작하는 데 30초가 넘기도 한다. 이때 종료하고 다시 시작하면 처음부터 반복한다. 시작 제한을 90초로(`PompSession.cs`, `PompSession.AcpNativeWorker.cs`), 명령 목록 확인을 5초에서 30초로(`PompSession.Ui.cs`) 늘렸다. 회귀 검사는 `--engine-start`(`EngineStartChecks.cs`)이다.
  - **늦은 응답을 먼저 포기**: 엔진은 도구 선택 명령을 실행하기 전에 접수부터 알리므로 결과가 몇 초 늦을 수 있다. 결과 대기를 3초에서 15초로 늘렸다(`PompSession.Tools.cs`). 에이전트 해결 요청과 메시지 재시도도 이 결과를 기다린다. 화면이 호스트보다 먼저 `응답을 받지 못했어요`로 끝나지 않도록 도구 탭은 15초에서 60초로(`toolsState.ts`, 여기까지 원본에서 가져옴), 목표 카드는 15초에서 75초로(`GoalCard.tsx`), 작업 계획 편집은 30초에서 90초로(`AgentPlan.tsx`) 늘렸다. 뒤의 두 화면은 VS Code에서만 고쳤다.
- **검사 폴더 분리**: `tests/AgentRoles`의 임시 폴더는 원본의 `pomp-roster-*`와 다른 `pomp-vscode-roster-*`다. 이름이 같으면 한쪽 저장소의 검사 잔여물을 정리할 때 다른 쪽에서 실행 중인 엔진과 파일까지 지워진다.

## POMP 0.7.8 — omp 19.8.8

- **고정 기준**: `v0.7.8` `aba186a0e6c9b4934f5b74ed96ce7fdd14610b50`. 최초 엔진 이식 당시에는 `dfd8368` 위의 작업 트리였고, 이후 태그와 일치하는 깨끗한 원본으로 비교한다. 아래 172개 파일은 이전 태그 간 변경 분류다.
- `oh-my-pi` `70577af35713198c959a130d1bc7b650e6d0d3ad` + `engines/omp/pomp-v19.8.8.patch`(패치 SHA-256 `de6d0c4af9c791e916a33a7c6d7233da0761d27b7c4e6b1de2b50bc7efcc95a5`). 원본 POMP 빌드의 `omp.exe`는 386,915,840바이트, SHA-256 `dd61703c434a12d3bd8a4c9e154968665d1aa8e1b67f2474f3200eae7c1a0134`. 고지 해시는 19.8.6과 같다.
- 공통 반영: 제품 버전, 엔진 빌드 입력, 패치와 공급자 목록(`Sarvam` 추가). VS Code는 독립 패키징과 호스트 내장 검증을 유지한다. Visual Studio 패키지 등록 및 VSIX 매니페스트는 이식하지 않는다.

### 릴리스 대조

- 원본 태그를 체크아웃한 경로로 `node build/check-upstream.mjs C:\Project\pomp`를 실행한다. 릴리스 빌드는 `.\build\build.ps1 -UpstreamRoot C:\Project\pomp` 또는 `POMP_UPSTREAM_ROOT`로 같은 검사를 먼저 한다. 원본이 없는 독립 빌드는 고정 제품 버전과 엔진 검증을 유지하지만 원본 변경을 탐지하지 않는다.
- `build/upstream.json`은 원본 커밋, 메뉴의 언어별 표시 및 명령 배치·노출 조건 지문, 경로별 Git blob ID 쌍(`원본:이식본`, 공통 폴더 내 VS Code 추가분은 `-:이식본`)이다. 공통 소스, 테스트, 엔진, 아이콘을 비교한다. 줄바꿈 차이는 텍스트만 허용한다. VS 편집기·IME 테스트와 WebView2 전용 `focusMemory.ts`는 대상이 아니다. VS Code에서 메뉴는 중첩을 피하도록 그룹으로 펼치고, 구독 항목은 모델 선택과 같은 세로 여백을 유지한다.
- 다음 태그에서 먼저 일반 검사를 실행해 변경 목록을 확인한다. VS 전용 변경과 공통 이식분을 나누고, 버전·테스트·이식본을 반영한 뒤 `--candidate`로 **표준 출력에만** 새 기준 후보를 만든다. 기존 예외의 원본만 바뀐 경우와 새 예외의 실제 차이를 반드시 검토한다. 누락된 파일, 바뀐 아이콘·엔진 고정값·패치·공급자 목록은 예외로 등록할 수 없다. 검토한 후보만 기준 파일로 교체하고 다시 일반 검사를 실행한다.

### 번역

한국어와 영어는 코드에 쓰고, 나머지 13개 언어(`ja`, `zh-Hans`, `zh-Hant`, `de`, `fr`, `es`, `pt-BR`, `it`, `ru`, `pl`, `cs`, `tr`, `nb`)는 번역 파일에 둔다. 번역이 없는 문구는 영어로 보인다.

| 문구 | 번역 파일 | 열쇠 |
| --- | --- | --- |
| 호스트, 카탈로그 (`PompLanguage.Pick`) | `src/Pomp.Contracts/Texts/<언어>.json` | 영어 문구 |
| 엔진 확장 (`pick`, `POMP_LANGUAGE`) | `src/Pomp.OmpExtension/lib/texts/<언어>.json` | 영어 문구 |
| 채팅 화면 | `src/Pomp.WebUI/src/i18n/locales/<언어>.json` | `i18n/messages.ts`의 키 |
| VS Code 확장 (`t`) | `extension/texts/<언어>.json` | 영어 문구 |
| 메뉴, 설정 | `extension/package.nls.<언어>.json` | `package.nls.json`의 키 |

- 값이 들어가는 문구는 이어 붙이지 않고 `{0}` 자리표시자로 쓴다. 문구의 내용으로 동작을 정하지 않는다.
- 앞의 세 곳은 원본과 같은 구조다. Visual Studio에만 있는 문구는 빼고, `VS`는 `VS Code`로 바꾸고, VS Code에만 있는 문구를 더했다.
- 문구를 바꾸면 13개 번역 파일도 함께 고쳐 누락·잔여 키와 자리표시자 일치를 유지한다. 메뉴 문구를 바꾸면 `node build/menu-languages.mjs`도 실행한다.
- 원본의 언어 추가는 `v0.7.9` 이후 변경이다. 태그가 나오기 전에는 `webui-parity.mjs`의 `addedKeys`에 차이를 적어 둔다.

## POMP 0.7.7 (`93f9926..dfd8368`, 172 files) Classification

`git -C C:/Project/pomp diff --name-status 93f9926 dfd8368` 기준 **추가 32개 + 수정 140개**다. 직전 작업 트리와의 차이나 VS Code에서 새로 수정한 파일 수가 아니다. 각 경로를 한 번만 분류한다.

- **공통 이식**: 공통 구현·회귀 사례를 가져온다. 실행 환경만 바꾼 JS 6개도 포함한다.
- **VS Code 유지**: 다중 언어, 프로필 격리, 도구 정책, Webview 전송·테마 등 기존 차이를 유지하면서 병합하거나 이미 충족한 변경을 유지한다.
- **VS 전용**: VS 패키지·편집기·VSIX 및 해당 테스트. 구현 파일은 제외하되 실제 명령 동작과 제약은 참고한다.
- **문서·루트 참고**: 원본 설명·버전 파일. 로컬 빌드 입력이나 지원 증거로 복사하지 않는다.

| 영역 | 합계 | 공통 이식 | VS Code 유지 | VS 전용 | 문서·루트 참고 |
|---|---:|---:|---:|---:|---:|
| `src/Pomp.Contracts/` | 4 | 3 | 1 | 0 | 0 |
| `src/Pomp.Core/` | 42 | 36 | 6 | 0 | 0 |
| `src/Pomp.Tools/` | 10 | 4 | 6 | 0 | 0 |
| `src/Pomp.WebUI/` | 34 | 24 | 10 | 0 | 0 |
| `src/Pomp.OmpExtension/` | 5 | 1 | 4 | 0 | 0 |
| `tests/` | 21 | 9 | 4 | 8 | 0 |
| `src/Pomp.VisualStudio/`, `src/Pomp.Vsix.*` | 47 | 0 | 0 | 47 | 0 |
| `docs/`, `README*`, `Directory.Build.props` | 9 | 0 | 0 | 0 | 9 |
| **합계** | **172** | **77** | **31** | **55** | **9** |

### 분류와 명령 연동 전의 파일 대조

여섯 영역의 **116개**를 원본의 깨끗한 `dfd8368` 체크아웃과 로컬 동일 상대 경로에서 바이트 단위로 대조했다. 다음 수치는 VS Code 명령을 연결하기 **전**의 기준선이다. 이후 바뀐 공통 코드와 회귀 검사까지 현재 원본과 일치한다는 뜻이 아니다.

| 이식 분류 | 원본과 동일 | 내용 다름 | 로컬에 없음 | 내역 |
|---|---:|---:|---:|---|
| 공통 이식 77 | 71 | 6 | 0 | 공통 소스 68 + 테스트 3 동일, JS 회귀 6은 실행 환경 적응 |
| VS Code 유지 31 | 0 | 31 | 0 | 기존 반영 기록상 수동 병합 30 + `tests/AgentRoles/AgentRoles.csproj` 1 |
| VS 전용 테스트 8 | 0 | 0 | 8 | `InlineEditor/` 7 + `inline-editor.ps1` 1 |
| **합계 116** | **71** | **37** | **8** | **로컬 존재 108** |

- `AgentRoles.csproj`의 원본 변경은 `Pomp.Tools` 참조 추가다. 로컬은 해당 참조와 `net10.0` 구성을 유지한다. `HostIsolationChecks.cs`는 별도 로컬 파일이다.
- 원본 변경 172개 외의 **Host 정합 5개**: `src/Pomp.VSCode.Host/Adapters/{VsCodeTextBufferAdapter,WorkspaceSource}.cs`, `src/Pomp.VSCode.Host/Hosting/WorkspaceSession.Inline.cs`, `tests/Pomp.VSCode.Host.Tests/{Program,WorkspaceLanguageTests}.cs`. 마지막 두 파일은 아래 독자 유지 106개에도 포함되므로 합산하지 않는다.
- 이때 `WorkspaceSession.Inline.cs`는 `InlineSource`를 썼지만 `WorkspaceSession.cs`는 `editorRequest`에 `IncludeEditorContext`, `addContextFiles`에 `draft.Files`를 썼다. 이후 `0.1.1` 후보에서 구조화된 대상·참고·질문 전송으로 변경했다.

### 검증 기록의 범위

- **0.7.6 작업 트리**: `artifacts/final-package.log`의 VSIX는 `207,824,765`바이트다. `extension-unit.log` 18건, `extension-test.log` 9건, `live-slash.log` 9건 통과는 이 시점의 결과다. `native.log`는 명령명만 기록한다.
- **0.7.7 공통 이식**: 기존 기록은 `dotnet build Pomp.VSCode.sln`, `tests/AgentRoles`, `tests/Pomp.VSCode.Host.Tests`, WebUI 빌드, 확장 `tsc --noEmit`, 일부 `.mjs` 및 아래 JS 6개 통과를 보고한다. `artifacts/`의 이전 로그로 이 결과를 재확인할 수는 없다.
- **VS Code 연동 후**: `0.1.1` 후보의 재패키징·호스트 통합·설치본 검증 결과는 [기능 대응표](FEATURE_PARITY_MATRIX.md#검증-범위)에 따로 기록한다. 이 문서의 원본 커밋 분류 및 이식 전후 비교에 합산하지 않는다.

### 1. `src/Pomp.Contracts/` (4 files)

- **공통 이식 (3)**: `Ui/WorkRange.cs` (신규), `Hosting/HostingContracts.cs`, `Ui/UiProtocol.cs`
- **VS Code 유지 (1)**:
  - `Adapters/AdapterModels.cs`: `BufferSnapshot.LanguageId`, `TestListResult.TaskName`, `TestRunResult.TaskName`/`TaskExitCode`, `OpenDocumentInfo.DocumentVersion` 유지

### 2. `src/Pomp.Core/` (42 files)

- **공통 이식 (36)**:
  - 신규 (4): `Hosting/IWorkSymbolResolver.cs`, `Hosting/PompConversationHost.PromptPicker.cs`, `Hosting/PompSession.WorkTargets.cs`, `Hosting/WorkspaceSymbolSearch.cs`
  - 수정 (32): `AgentClients/AcpControlTools.cs`, `Features/AgentRoster.cs`, `Features/AgentRunHistory.cs`, `Features/InlineAssistant.cs`, `Hosting/EditorContextBuilder.cs`, `Hosting/PompConversationHost.Relay.cs`, `Hosting/PompSession.{AcpBranchActions,AcpControl,AcpDelegation,AcpMessageActions,AcpMode,AcpProjection,AcpTeams,AcpWorker,Automation,ContextUsage,Conversations,EditorActions,Inline,Knowledge,KnowledgeBatch,KnowledgeMigration,MessageActions,Mode,Recovery,Relay,Restore,Steer,TokenCount,Trust,Ui}.cs`, `Hosting/UiHub.cs`
- **VS Code 유지 (6)**:
  - `Hosting/PompSession.cs`: `PompSessionOptions.ForHost`, `IPompProfileEnvironment`, `IPompToolAllowlist` 유지
  - `Hosting/PompSession.Acp.cs`, `Hosting/PompSession.AcpNativeWorker.cs`, `Hosting/PompSession.Agents.cs`, `Hosting/PompSession.Frames.cs`: VS Code 호스트 환경·도구 필터·세션 분기 유지
  - `Hosting/PromptDisplay.cs`: `query_solution`을 VS Code 파일 트리로 안내하는 작업 영역 문구 유지

### 3. `src/Pomp.Tools/` (10 files)

- **공통 이식 (4)**: `Internal/BufferView.cs`, `Internal/TextUtil.cs`, `Tools/EditBufferHashlineTool.cs`, `Tools/QuerySolutionTool.cs`
- **VS Code 유지 (6)**:
  - `Internal/ScannedLanguage.cs`: VS Code 편집기 언어 모드(`ByLanguageId`) 우선 매핑과 `languageId` 인자 유지
  - `Internal/DeclarationScanner.cs`, `Internal/SymbolOutline.cs`, `SourceDeclarations.cs`, `Tools/GetEditorContextTool.cs`, `Tools/ReadBufferTool.cs`: `BufferSnapshot.LanguageId` 전달 경로 유지 (0.7.7의 `read_buffer` 초대형 행 `startColumn`/`nextColumn` 및 선언 스캐너 개선과 병합)

### 4. `src/Pomp.WebUI/` (34 files)

- **공통 이식 (24)**: `package-lock.json`, `src/components/{AttachmentInputElement.ts,AttachmentSummary.tsx,BubbleFooter.tsx,ChatQueue.tsx,ComposerMeters.tsx,ContextBasket.tsx,DraftTokenCounter.tsx,EditorContextChip.tsx,Icon.tsx,Messages.tsx,ModelPickers.tsx,SentCaseFeedback.tsx,UltraWorkerPicker.tsx,useRecipients.ts}`, `src/{composerState.ts,conversationProtocol.ts,copiedMessage.ts,inlineFileReferences.ts,modeContext.ts,promptHistory.ts,reasoningMode.tsx,referenceDraft.ts}`, `src/styles/chat.css`
- **VS Code 유지 (10)**:
  - `package.json`, `src/App.tsx`, `src/codeReferences.ts`, `src/components/Composer.tsx`, `src/dev/mockHost.ts`, `src/i18n.ts`, `src/protocol.ts`, `src/state.ts` (`host/theme` 분기 유지), `src/styles/agents.css`, `src/styles/shell.css`: VS Code `acquireVsCodeApi()` 전송·CSP·테마·단축키·파일 첨부 적응 유지

### 5. `src/Pomp.OmpExtension/` (5 files)

- **공통 이식 (1)**: `extensions/plan-guard.ts`
- **VS Code 유지 (4)**:
  - `extensions/inline.ts`, `extensions/relay.ts`: VS Code host 설명 문구 유지
  - `extensions/permissions.ts`: VS Code 호스트 도구 정책 및 제한 유지
  - `extensions/teams.ts`: `lib/profile.ts`의 `userTeamsDirectory()` 격리 경로 유지

### 6. `tests/` (21 files)

- **공통 이식 (9)**:
  - `tests/AgentRoles/RecipientChecks.cs` (신규), `tests/AgentRoles/WorkTargetChecks.cs` (신규), `tests/team-discussion.mjs` (수정)
  - JS 회귀 6개(`chat-commands.mjs`, `code-references.mjs`, `composer-file-chips.mjs`, `extension-slash-commands.mjs`, `inline-concurrency.mjs`, `reasoning-modes.mjs`): Webview 브리지(`acquireVsCodeApi`/`pompMockHost.send`), `./lib/puppeteer.mjs`, VS Code 정책·호스트 문구에 맞게 변경
- **VS Code 유지 (4)**:
  - `tests/AgentRoles/AgentRoles.csproj` (`net10.0`·`HostIsolationChecks`), `tests/AgentRoles/OfflineKnowledgeHost.cs`, `tests/AgentRoles/Program.cs`, `tests/send-targets.mjs`
- **VS 전용 (8)**:
  - `tests/InlineEditor/{InlineEditor.csproj,Program.cs,InlinePreviewCases.cs,MenuCapabilityChecks.cs,NativeAnchorChecks.cs,NativeProviderChecks.cs,ShortcutBindingChecks.cs}`, `tests/inline-editor.ps1`

### 7. VS 전용 · 문서 · 루트 (56 files)

- **VS 전용 (47)**: `src/Pomp.VisualStudio/*` (신규 20, 수정 23: `Scope*`, `InlineEditPreview`, `ContinuousSelection`, `ShortcutBindings`, `Pomp.vsct`, `PompOptionsPage.cs` 등), `src/Pomp.Vsix.VS2017/*` (2), `src/Pomp.Vsix.VS2019/*` (1), `src/Pomp.Vsix.VS2022/*` (1)
- **문서·루트 참고 (9)**: `Directory.Build.props`, `README.md`, `README.en.md`, `docs/{agent-teams.md,architecture.md,development.md,screen-guide.md,settings.md,ui-protocol.md}`

## Existing VS Code-Only / Customized Paths Outside 0.7.7 Diff (106 files)

0.7.7 변경 목록에는 없지만 `pomp-vscode`가 독자 유지 중인 공통 경로 적응·신규 파일(업스트림 동기화 시 덮어쓰기 금지):

- `src/Pomp.Contracts/` (1): `Hosting/VsCodeHostContracts.cs` (0.7.8의 `Hosting/HostCapabilities.cs`)
- `src/Pomp.Core/` (29): 신규 3개(`Hosting/BundledEngineVerifier.cs`, `Hosting/EngineEnvironment.cs`, `Tools/AllowedToolRegistry.cs`) + 적응 26개(`.pomp/local/vscode/` 저장 분리, 엔진 무결성 검증, VS Code 코드 색인/리뷰/도구 디스패치 등)
- `src/Pomp.Tools/` (2): `HostToolCatalog.cs`, `Tools/ManageTestsTool.cs`
- `src/Pomp.WebUI/` (22): 신규 1개(`public/assets/favicon.png`) + 적응 21개(`index.html`, `vite.config.ts`, `scripts/bundle-integrity.mjs`, `src/{main,hooks,theme,shortcuts,limits,statusBar,tooltips,transcriptFind,useInputSelection,conversationI18n}.ts`, `src/i18n/{toolsStrings,uiStrings}.ts`, `src/styles/base.css`, 주요 컴포넌트 5개)
- `src/Pomp.OmpExtension/` (29): 신규 1개(`lib/profile.ts`) + 적응 28개(VS Code 프로필 경로, 디스크 쓰기 보호 `pre-edit.ts`/`vs-state.ts`/`live-edits.ts`, 프롬프트·스킬 안내 문구)
- `tests/` (23): 신규 8개(`tests/AgentRoles/HostIsolationChecks.cs`, `tests/host-engine-e2e.mjs`, `tests/lib/puppeteer.mjs`, `tests/package*.json`, `tests/Pomp.VSCode.Host.Tests/*`) + 적응 15개

## Migrated Paths

- `src/Pomp.Contracts/`, `src/Pomp.Core/`, `src/Pomp.Tools/`
- `src/Pomp.WebUI/`, `src/Pomp.OmpExtension/`
- `engines/omp/`, `build/build-omp.ps1`, `build/omp-providers.mjs`
- `LICENSE.txt`, `.gitattributes`
- `tests/AgentRoles/` and selected `tests/*.mjs` regression scripts

## Excluded VS-Specific / Runtime Paths

- `src/Pomp.VisualStudio/`, `src/Pomp.Vsix.*`, `src/Pomp.CodeLens.*`, `src/Pomp.McpServer/`
- `.vs/`, `.pomp/local/`, `bin/`, `obj/`, `node_modules/`, `artifacts/*.vsix`, `build/marketplace/`

## 최초 이관 당시 원본 미커밋분 — 포함 (2026-12-19, 107 files)

```text
 M src/Pomp.Core/AgentClients/AcpControlTools.cs
 M src/Pomp.Core/AgentClients/AcpEditGate.cs
 M src/Pomp.Core/AgentClients/AcpMcpServer.Protocol.cs
 M src/Pomp.Core/AgentClients/AcpToolPolicy.cs
 M src/Pomp.Core/Features/AgentHookStore.cs
 M src/Pomp.Core/Features/AgentRoster.cs
 M src/Pomp.Core/Features/BackgroundAgents.cs
 M src/Pomp.Core/Features/CodeReviewController.cs
 M src/Pomp.Core/Features/CodeSummaryCache.cs
 M src/Pomp.Core/Features/ConversationTabStore.cs
 M src/Pomp.Core/Features/KnowledgeMigrationService.cs
 M src/Pomp.Core/Features/KnowledgeSelection.cs
 M src/Pomp.Core/Features/KnowledgeStorageLayout.cs
 M src/Pomp.Core/Features/KnowledgeStore.cs
 M src/Pomp.Core/Features/LocalVectorIndex.cs
 M src/Pomp.Core/Features/OmpUsage.cs
 M src/Pomp.Core/Features/PompCatalog.cs
 M src/Pomp.Core/Features/ProjectData.cs
 M src/Pomp.Core/Features/ProjectHookController.cs
 M src/Pomp.Core/Features/ProviderCredentialStore.cs
 M src/Pomp.Core/Features/ProviderSetup.Logout.cs
 M src/Pomp.Core/Features/ProviderSetup.cs
 M src/Pomp.Core/Features/RecentSessionStore.cs
 M src/Pomp.Core/Features/SkillSwitchStore.cs
 M src/Pomp.Core/Features/TerminalJobs.cs
 M src/Pomp.Core/Features/WorkspaceJsonFile.cs
 M src/Pomp.Core/Hosting/KnowledgeBatchJournal.cs
 M src/Pomp.Core/Hosting/PompConversationHost.cs
 M src/Pomp.Core/Hosting/PompSession.Acp.cs
 M src/Pomp.Core/Hosting/PompSession.AcpControl.cs
 M src/Pomp.Core/Hosting/PompSession.AcpProjection.cs
 M src/Pomp.Core/Hosting/PompSession.AcpQuestions.cs
 M src/Pomp.Core/Hosting/PompSession.AgentHooks.cs
 M src/Pomp.Core/Hosting/PompSession.Conversations.cs
 M src/Pomp.Core/Hosting/PompSession.Knowledge.cs
 M src/Pomp.Core/Hosting/PompSession.KnowledgeMigration.cs
 M src/Pomp.Core/Hosting/PompSession.SlashCommands.cs
 M src/Pomp.Core/Hosting/PompSession.Tools.cs
 M src/Pomp.Core/Hosting/PompSession.Ui.cs
 M src/Pomp.Core/Hosting/PompSession.cs
 M src/Pomp.Core/Internal/Utilities.cs
 M src/Pomp.Core/Permissions/KnowledgeFileGuard.cs
 M src/Pomp.Core/Permissions/PermissionGate.cs
 M src/Pomp.OmpExtension/extensions/inline.ts
 M src/Pomp.OmpExtension/extensions/permissions.ts
 M src/Pomp.OmpExtension/package.json
 M src/Pomp.WebUI/src/App.tsx
 M src/Pomp.WebUI/src/agentRoster.ts
 M src/Pomp.WebUI/src/chatUsage.ts
 M src/Pomp.WebUI/src/components/AccountsSection.tsx
 M src/Pomp.WebUI/src/components/AgentDialog.tsx
 M src/Pomp.WebUI/src/components/AgentRulesView.tsx
 M src/Pomp.WebUI/src/components/AgentsPanel.tsx
 M src/Pomp.WebUI/src/components/ApiKeySection.tsx
 M src/Pomp.WebUI/src/components/BubbleMeta.tsx
 M src/Pomp.WebUI/src/components/Composer.tsx
 M src/Pomp.WebUI/src/components/ComposerMeters.tsx
 M src/Pomp.WebUI/src/components/ProjectHooks.tsx
 M src/Pomp.WebUI/src/components/ProvidersSection.tsx
 M src/Pomp.WebUI/src/components/RemotePanel.tsx
 M src/Pomp.WebUI/src/components/SetupPanel.tsx
 M src/Pomp.WebUI/src/components/SubscriptionUsage.tsx
 M src/Pomp.WebUI/src/components/TabBar.tsx
 M src/Pomp.WebUI/src/components/tools/KnowledgeUpdateDialog.tsx
 M src/Pomp.WebUI/src/components/tools/KnowledgeView.tsx
 M src/Pomp.WebUI/src/components/tools/ToolsTab.tsx
 M src/Pomp.WebUI/src/components/tools/ViewChips.tsx
 M src/Pomp.WebUI/src/components/tools/knowledge.css
 M src/Pomp.WebUI/src/components/ui.tsx
 M src/Pomp.WebUI/src/components/work/ConversationPlans.tsx
 M src/Pomp.WebUI/src/conversationI18n.ts
 M src/Pomp.WebUI/src/dev/mockHost.ts
 M src/Pomp.WebUI/src/dev/mockKnowledge.ts
 M src/Pomp.WebUI/src/dev/mockTools.ts
 M src/Pomp.WebUI/src/i18n.ts
 M src/Pomp.WebUI/src/i18n/toolsStrings.ts
 M src/Pomp.WebUI/src/i18n/uiStrings.ts
 M src/Pomp.WebUI/src/knowledge.ts
 M src/Pomp.WebUI/src/protocol.ts
 M src/Pomp.WebUI/src/setup.ts
 M src/Pomp.WebUI/src/setupCommands.ts
 M src/Pomp.WebUI/src/slashCommands.ts
 M src/Pomp.WebUI/src/styles/agents.css
 M src/Pomp.WebUI/src/styles/setup.css
 M src/Pomp.WebUI/src/styles/shell.css
 M src/Pomp.WebUI/src/styles/ui.css
 M src/Pomp.WebUI/src/styles/work-tab.css
 M src/Pomp.WebUI/src/tabBadges.ts
 M src/Pomp.WebUI/src/toolsState.ts
 M src/Pomp.WebUI/src/usage.ts
 M src/Pomp.WebUI/src/useTranscriptFind.ts
 M src/Pomp.WebUI/src/work/store.ts
 M src/Pomp.WebUI/src/workAttention.ts
 M tests/AgentRoles/AcpPermissions.cs
 M tests/AgentRoles/KnowledgeGuardChecks.cs
 M tests/AgentRoles/KnowledgeMigrationChecks.cs
 M tests/AgentRoles/Program.cs
 M tests/knowledge-guard.mjs
 M tests/slash-routing.mjs
 M tests/workflows.mjs
?? src/Pomp.Core/Features/LegacyStoreUpdates.cs
?? src/Pomp.OmpExtension/extensions/doctor.ts
?? src/Pomp.OmpExtension/lib/doctor.ts
?? tests/AgentRoles/MultiAccountChecks.cs
?? tests/doctor.mjs
?? tests/multi-accounts.mjs
?? tests/tab-badges.mjs
```

## 최초 이관 당시 원본 미커밋분 — 제외 (2026-12-19, 13 files)

```text
 M README.en.md
 M README.md
 M docs/agent-teams.md
 M docs/architecture.md
 M docs/development.md
 M docs/knowledge-update-plan.md
 M docs/overview.md
 M docs/screen-guide.md
 M docs/ui-protocol.md
 M src/Pomp.VisualStudio/Options/PompOptionsPage.cs
 M tests/knowledge-mode-ui.mjs
 M tests/role-model-and-bubble-actions.mjs
 M tests/user-resource-ui.mjs
```
