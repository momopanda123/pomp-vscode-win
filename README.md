# POMP

**한국어** | [English](README.en.md)

**VS Code 안의 AI 코딩 파트너.** 편집기 옆 창에서 AI 에이전트에게 코드 읽기·수정·빌드·테스트·디버깅을 맡긴다.
Visual Studio용 [POMP](https://github.com/momopanda123/pomp)를 VS Code로 옮긴 확장이다. Windows x64의 VS Code 1.95 이상을 지원한다.

| 구성 요소 | 버전 | 맡는 일 |
|---|---|---|
| POMP | 0.8.1 | VS Code 확장: 채팅 화면, 편집기 도구, 승인 카드, 에이전트·팀 관리 |
| omp | PC에 설치된 버전 | [oh-my-pi](https://github.com/can1357/oh-my-pi)(MIT) 대화·에이전트 엔진. VSIX에 포함되지 않으며, 없으면 처음 사용할 때 자동으로 설치한다 |

![POMP 소개](docs/media/pomp-intro.gif)

<!-- howto-videos -->
## 기능별 영상

영상은 영어 화면이다. POMP의 메뉴·채팅 언어는 설정 `pomp.language`에서 한국어로 바꾼다. 계정·모델·답변은 시연용 데이터다.

**편집기 코드 연동** — 코드를 선택하고 우클릭해 `파일:줄` 코드 참조를 입력창에 바로 넣거나, `Alt+M`으로 그 자리에서 질문한다.

![편집기 코드 연동](docs/media/howto-code-ref.gif)

**파일 탐색기 연동** — 파일과 폴더를 여러 개 선택하고 우클릭해 경로 참조를 넣는다. 탐색기나 Windows에서 채팅으로 끌어 놓아도 된다.

![파일 탐색기 연동](docs/media/howto-explorer.gif)

**코드 수정 제안 승인** — 고칠 내용을 승인 카드의 Diff로 검토하고 허용하면 편집기 버퍼에 바로 반영된다. 저장은 사용자가 결정한다.

![코드 수정 제안 승인](docs/media/howto-fix.gif)

**Live 추적 · 변경 표시 · POMP 책갈피** — Live(`Alt+L`)와 책갈피(`Alt+K`)를 켜면 편집기가 수정 위치를 따라가고 바뀐 줄에 `+`/`−` 표시를 붙인다. 표시를 누르면 이전·이후를 비교하고 되돌릴 수 있다.

![Live 추적 · 변경 표시 · POMP 책갈피](docs/media/howto-live.gif)

<table>
  <tr>
    <td align="center" valign="top" width="50%"><b>인라인 자동완성 · AI 설명 캡션</b><br>편집 중 나타나는 제안을 <code>Tab</code>으로 수락하고, 선언 줄의 AI 설명 캡션으로 메서드 동작을 바로 확인한다.</td>
    <td align="center" valign="top" width="50%"><b>지식 추가</b><br>선택한 코드 줄을 지식에 저장하고, 대화나 에이전트 요청에 함께 전달한다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-editor-ai.gif" width="100%" alt="인라인 자동완성 · AI 설명 캡션"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-knowledge.gif" width="100%" alt="지식 추가"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>컨텍스트 바구니 · 구성 막대</b><br><code>@</code> 멘션으로 파일과 지식을 바구니에 담고, 구성 막대에서 항목별 토큰 비중을 확인한다.</td>
    <td align="center" valign="top" width="50%"><b>작업 중 지시 · <code>/btw</code></b><br>작업이 도는 동안 대기열의 메시지를 지금 보내기로 바로 전달하고, <code>/btw</code>로 작업을 건드리지 않고 곁다리 질문을 한다. <code>/btw</code> 패널은 대화별로 유지되어 탭을 옮겨도 답이 이어진다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-basket.gif" width="100%" alt="컨텍스트 바구니 · 구성 막대"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-steer.gif" width="100%" alt="작업 중 지시 · /btw"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>추론 모드 (<code>Ultra</code> · <code>Persistent</code>)</b><br><code>Ultra</code>에서 서브모델과 추론 수준을 고르거나, <code>Persistent</code>(∞)로 실행 시간 한도를 정해 긴 작업을 이어간다. 두 모드는 함께 켤 수 있다.</td>
    <td align="center" valign="top" width="50%"><b>화면 제어 (Computer Use)</b><br>대화별로 화면·입력 제어를 켜고 승인 카드로 확인한 뒤 데스크톱 화면을 읽고 조작한다. 기본은 한 대화만 쓰며 <code>pomp.computerMultipleConversations</code>로 여러 대화에서 동시에 켤 수 있다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-modes.gif" width="100%" alt="추론 모드 (Ultra · Persistent)"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-computer.gif" width="100%" alt="화면 제어 (Computer Use)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>에이전트·팀 탭 · 되돌리기/재실행/분기/전달</b><br>역할 에이전트나 팀을 탭으로 열어 대화하고, 각 답변에서 복사·되돌리기·다시 실행·분기·다른 대화로 전달을 바로 실행한다.</td>
    <td align="center" valign="top" width="50%"><b>조언자 (Advisor)</b><br>조언자를 켜두면 주 에이전트의 변경을 지켜보고 리뷰 메모와 이력을 남긴다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-partner.gif" width="100%" alt="에이전트·팀 탭 · 되돌리기/재실행/분기"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-advisor.gif" width="100%" alt="조언자 (Advisor)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>역할 · 팀 구성 및 실행</b><br>역할마다 아이콘과 모델을 지정하고, 여러 역할을 팀으로 묶어 협업을 실행한다.</td>
    <td align="center" valign="top" width="50%"><b>작업 탭 (워크플로 · 코드 점검)</b><br>대화별 워크플로와 저장된 워크플로를 관리하고, 코드 점검에서 오류와 에이전트 지적 항목을 한 번에 수정 요청한다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-team.gif" width="100%" alt="역할 · 팀 구성 및 실행"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-work.gif" width="100%" alt="작업 탭 (워크플로 · 코드 점검)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>자동화 규칙</b><br>빌드 실패·파일 저장·일정 같은 신호에 알림, 채팅 전달, 워크플로, 스크립트 실행을 연결한다.</td>
    <td align="center" valign="top" width="50%"><b>도구 탭 (대화 · 스킬 · MCP · 규칙)</b><br>대화별 도구 스위치, 스킬, MCP 서버, 지식, 규칙을 한 화면에서 관리한다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-automation.gif" width="100%" alt="자동화 규칙"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-tools.gif" width="100%" alt="도구 탭 (대화 · 스킬 · MCP · 규칙)"></td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><b>계정 · 모델 선택 · 사용량</b><br>구독 계정(Antigravity ACP 포함)을 연결하고 역할별 모델을 고르며, 입력창 아래에서 사용량을 확인한다.</td>
    <td align="center" valign="top" width="50%"><b>원격 모델 공유 · 연결</b><br>공유 PC의 주소와 일회용 연결 코드로 다른 PC에서 모델을 연결해 사용한다. 연결 정보는 시연용이다.</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-accounts.gif" width="100%" alt="계정 · 모델 선택 · 사용량"></td>
    <td align="center" valign="top" width="50%"><img src="docs/media/howto-remote.gif" width="100%" alt="원격 모델 공유 · 연결"></td>
  </tr>
</table>
<!-- /howto-videos -->

## POMP와 omp

- **omp**는 모델 호출, 도구 호출 반복, 하위 에이전트, 스킬·MCP, 대화 기록을 맡는 엔진이다. POMP는 PC에 설치된 공식 omp를 그대로 실행한다. 설정 `pomp.ompExecutablePath`에 지정한 경로, `PATH`, 기본 설치 폴더 순으로 찾고, 없으면 처음 사용할 때 공식 설치 스크립트로 자동 설치한다(인터넷 연결 필요). 스크립트는 POMP에 고정된 SHA-256과 일치할 때만 실행한다.
- **POMP**는 omp를 VS Code에 연결한다. 편집기·작업 영역·빌드와 테스트 작업·디버거·Git을 에이전트 도구로 주고, 변경과 실행은 승인 카드로 묻는다.
- omp 버전은 고정하지 않는다. 이미 설치된 omp는 POMP가 바꾸지 않으며, 업데이트는 사용자가 한다. **POMP: 엔진 상태** 명령으로 사용 중인 경로와 버전을 확인한다.

## 주요 기능

| 기능 | 설명 |
|---|---|
| 편집기에서 바로 | 선택한 코드를 우클릭 메뉴나 단축키로 채팅에 넣거나, **POMP에게 질문**으로 그 자리에서 묻는다. |
| VS Code 조작 | 에이전트가 승인을 받아 VS Code 명령을 직접 실행한다. 예: Simple Browser로 로컬 페이지 열기, 파일 열기, 디버그 시작. |
| 승인한 것만 적용 | 변경은 Diff로 보여 주고, 허용한 것만 편집기 버퍼에 넣는다. 저장은 사용자가 한다. |
| Live 표시 | 에이전트가 고친 위치로 편집기가 따라가고, 바뀐 줄에 `+`/`−` 표시가 붙는다. 언어와 관계없다. 누르면 이전·이후 비교와 **원복**. |
| POMP 책갈피 | 요청마다 바뀐 파일의 첫 줄을 왼쪽 **POMP** 버튼의 **POMP 책갈피** 보기의 대화별 폴더에 남긴다. |
| 끌어 놓기 | VS Code 탐색기나 Windows 탐색기의 파일을 채팅에 놓으면 입력창과 컨텍스트 바구니에 함께 들어간다. |
| 컨텍스트 바구니 · 지식 | 파일·폴더·심볼을 담아 질문 범위로 쓰고, 선택한 줄은 지식으로 저장해 함께 보낸다. |
| 작업 중 지시 · BTW | 작업 중에 대기열 메시지의 **지금 보내기**(또는 `/steer`)로 하던 작업에 바로 전하고, `/btw`로 작업과 별도로 잠깐 묻는다. `/btw` 패널은 대화마다 따로 유지된다. |
| 대화 간 연결 · 전달 | 답변의 **전달**로 해당 턴을 다른 에이전트·팀 대화로 넘겨 이어 진행하거나, 대화 목록에서 복사한 세션 ID로 모델이 `chat_sessions`를 통해 다른 대화를 읽고 승인을 받아 메시지를 보낸다. |
| 추론 모드 | `Persistent`(시간·토큰 한도 기반 장기 실행), `Ultra`(서브모델 병렬 위임), `Fast`를 따로 켜고 끌 수 있으며 `Persistent + Ultra` 동시 사용을 지원한다. |
| 에이전트 · 팀 · 조언자 | 역할 에이전트와 팀에게 일을 맡기고, 조언자가 작업을 지켜보며 의견을 낸다. |
| 작업 탭 · 기록 탭 · 도구 탭 | 대화별·저장된 워크플로, 코드 점검과 자동화. **기록** 탭에서 위임 작업 진행·이력 관리. 대화 설정·스킬·MCP·지식·규칙 관리. |
| 계정 · 모델 | 구독 로그인, API 키, 직접 띄운 모델 서버. 채팅·에이전트마다 모델을 고르고 사용량을 본다. |
| 원격 탭 | 인터넷 없는 PC가 같은 네트워크에서 로그인한 PC의 모델을 연결 코드로 빌려 쓴다. |
| 메신저 원격 제어 | Telegram·Discord·Slack·Mattermost·Matrix·사내 메신저에서 대화를 이어 가고, 승인에 답하고, 방마다 에이전트·팀을 정한다. |
| 15개 언어 | 한국어, 영어, 일본어, 중국어(간체·번체), 독일어, 프랑스어, 스페인어, 포르투갈어(브라질), 이탈리아어, 러시아어, 폴란드어, 체코어, 튀르키예어, 노르웨이어. VS Code 표시 언어를 따르며 설정 `pomp.language`에서 바꿀 수 있다. |
| Visual Studio와 함께 쓰기 | 프로젝트의 `.pomp` 폴더(에이전트·규칙·스킬·지식)를 Visual Studio용 POMP와 공유한다. 대화는 명령 팔레트의 **Visual Studio와 대화 및 작업 기록 동기화…**로 맞춘다. |

## 화면

<table>
  <tr>
    <td align="center"><img src="docs/media/chat-explain.png" width="260" alt="선택한 코드 설명"><br>선택한 코드 설명</td>
    <td align="center"><img src="docs/media/approval-card.png" width="260" alt="승인 카드"><br>실행 전 승인</td>
    <td align="center"><img src="docs/media/partner-delegation.png" width="260" alt="에이전트 위임"><br>에이전트에게 위임</td>
  </tr>
</table>

![VS Code 안의 POMP](docs/media/vscode-overview.png)

## 설치

필요한 것
- Windows 10/11 x64, VS Code 1.95 이상(데스크톱). WSL·SSH 같은 원격 창과 웹 버전은 지원하지 않는다.
- AI 모델 공급자 계정(구독 로그인) 또는 API 키

설치
1. VS Code 마켓플레이스에서 **POMP (VSCode-Win)** (`momopanda123.pomp-vscode-windows`)을 설치하거나, GitHub Releases에서 `pomp-vscode-<버전>-win32-x64.vsix`를 받는다. 직접 만들려면 [빌드](#빌드)를 따른다. omp가 없는 PC는 처음 사용할 때 인터넷 연결이 필요하다.
2. VSIX 파일로 설치할 때는 VS Code **확장** 보기의 `…` 메뉴 > **VSIX에서 설치…**를 고르거나 터미널에서 실행한다.
   `code --install-extension pomp-vscode-0.8.1-win32-x64.vsix`
3. 왼쪽 활동 표시줄의 **POMP** 버튼(또는 `Shift+Alt+Q`)을 누른다. 채팅은 오른쪽 사이드바에 열리고, VS Code 1.105 이하에서는 왼쪽에 열린다. 처음에는 계정 탭이 열린다 —
   로그인하거나 API 키를 넣으면 바로 시작한다. 인터넷이 없는 PC는 원격 탭에서 같은 네트워크의 다른 PC 모델에 연결한다.

## 빠른 시작

1. **코드에 대해 묻는다.** 코드를 선택하고 `Alt+M`을 누른다. `Enter`로 채팅에서 답을 받는다.
2. **대화한다.** `Enter` 전송, `Shift+Enter` 줄바꿈, `@` 파일·폴더·심볼 멘션, `/` 명령. 입력창 아래에서 모델, 추론 수준, 권한 모드를 고른다.
3. **변경을 승인한다.** 파일을 바꾸거나 무언가를 실행할 때 승인 카드가 뜬다. 허용한 변경은 파일마다 `Ctrl+Z` 한 번으로 되돌린다.
4. **에이전트에게 맡긴다.** 채팅 탭 줄의 `+`에서 역할(예: **reviewer**)을 고르면 그 에이전트와의 대화가 따로 열린다.

## 단축키

| 키 | 동작 |
|---|---|
| `Shift+Alt+Q` | POMP 열기 |
| `Shift+Alt+N` | 새 대화 |
| `Shift+Alt+I` | 현재 파일을 컨텍스트에 추가 |
| `Shift+Alt+L` | 요청 범위 지정 |
| `Alt+M` | POMP에게 질문 |
| `Alt+/` | 선택한 줄을 지식에 추가 |
| `Alt+J` | 편집기 ↔ 채팅 포커스 전환 |
| `Alt+;` / `Alt+'` | 컨텍스트 바구니 열기 / 편집기 컨텍스트 포함 켜고 끄기 |
| `Alt+L` / `Alt+K` | Live 수정 따라가기 / POMP 변경 책갈피 켜고 끄기 |
| `Ctrl+Alt+T`, `Alt+,` / `Alt+.` | 보낼 대상(에이전트·팀) 목록 / 이전·다음 대상 |
| `Enter` / `Ctrl+Enter` | 메시지 보내기(작업 중이면 대기열에 추가) / 작업 중인 에이전트에게 바로 전달(`/steer`와 같음) |
| `Alt+Q` | 권한 모드 고르기 |
| `Alt+A` / `Alt+D` | 승인 카드 허용 / 거부 |

모두 설정 `pomp.shortcuts`에서 바꾼다. 비워 두면 단축키를 쓰지 않는다.

## 빌드

Windows에서 .NET 10 SDK와 Node.js 22.12 이상이 필요하다.

```powershell
powershell -NoProfile -File build\build.ps1
```

결과는 `artifacts/pomp-vscode-<버전>-win32-x64.vsix`다.

## 문서

| 문서 | 내용 |
|---|---|
| [기능 대응표](docs/FEATURE_PARITY_MATRIX.md) | Visual Studio용 POMP의 기능이 VS Code에서 어떻게 동작하는지, 다른 점과 제약 |
| [호스트 RPC](docs/HOST_RPC_PROTOCOL.md) | 확장과 Windows 호스트 사이의 통신 규약 |
| [원본 대조 기록](docs/UPSTREAM_PROVENANCE.md) | 릴리스마다 원본에서 가져온 것과 바꾼 것 |

## 안전에 관해

- 기본 승인 모드는 매번 묻기(`Always ask`)다. 파일 변경, 빌드·테스트·셸 실행, Git·디버거 조작은 승인 뒤에만 한다.
  "이 세션 동안 허용"·"항상 허용"을 고르면 그 도구는 다시 묻지 않는다.
- 하위 에이전트 실행(`task`)을 허용하면 그 에이전트는 작업이 끝날 때까지 도구별로 다시 묻지 않는다 — 승인 카드가 이를 알려 준다.
- VS Code의 제한 모드에서는 POMP가 시작하지 않는다. 신뢰한 뒤에도 저장소의 도구 규칙·MCP 설정 같은 실행 설정은 신뢰 카드에서 검토한다.
- 화면 입력 제어는 기본으로 한 PC에서 한 대화만 쓴다. 설정 `pomp.computerMultipleConversations`를 켜면 여러 대화에서 함께 켤 수 있지만, 캡처와 입력은 한 번에 하나씩 순차 실행되고 다른 대화가 승인·질문을 기다리는 동안에는 화면을 쓰지 못한다.
- POMP는 OS 샌드박스가 아니다.
- 메신저 원격 제어는 페어링한 사용자만 쓸 수 있고, 기본으로 모든 도구 승인을 묻는다. 메신저에서는 "항상 허용"을 줄 수 없다.
- 네트워크 도구(웹 검색·URL 읽기·GitHub·브라우저)는 기본으로 허용되고 모두 기록된다. 설정 `pomp.blockOmpNetworkTools`로 막는다.
- 사용 통계는 이 PC의 확장 저장 폴더에만 남고 어디로도 보내지 않는다.

## 라이선스

**POMP**는 소스 공개(source-available) 소프트웨어로 **PolyForm Noncommercial License 1.0.0**을 따른다. 개인·비상업적 사용은 무료이며 상업적
사용은 허용하지 않는다. 전체 조건은 [`LICENSE.txt`](LICENSE.txt).

POMP의 대화·에이전트 엔진 **omp**는 [oh-my-pi](https://github.com/can1357/oh-my-pi)의 **MIT 라이선스** 공식 배포본을 사용한다. VSIX에는 `omp.exe`나 Bun 런타임이 포함되지 않는다. 포함된 구성 요소의 고지는
VSIX의 `THIRD-PARTY-NOTICES.txt`에 있다.

이 문서와 화면에 나오는 다른 회사의 제품·서비스 이름은 각 소유자의 상표다. POMP는 그 회사들과 관계가 없고, 그 이름은 연동·호환 대상을 가리키는 데만 쓴다.
