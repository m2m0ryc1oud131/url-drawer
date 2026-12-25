# URL 서랍 Google Drive 설정 가이드

개발판을 먼저 연결하고 마지막에 스토어판에 같은 절차를 반복합니다. 두 환경은 [Google OAuth 정책](https://developers.google.com/identity/protocols/oauth2/policies)에 따라 별도 Cloud 프로젝트로 운영합니다. 이 문서의 명령은 공개 저장소 루트에서 실행합니다.

| 구분 | 개발판 | 배포판 |
|---|---|---|
| Google Cloud 프로젝트 이름 예시 | URL Drawer Dev | URL Drawer Production |
| OAuth 클라이언트 유형 | Chrome Extension | Chrome Extension |
| Item ID에 넣을 값 | Chrome에서 실제 로드한 src의 32자리 ID | 웹스토어 대시보드의 32자리 항목 ID |
| 생성된 공개 클라이언트 ID 사용처 | dev-oauth.mjs | DRAWER_STORE_CLIENT_ID |
| 공개 상태 | Testing | 사전 점검 후 In production |

## 1. 개발판의 확장 ID 확인

1. Windows에서 Google Chrome을 열고 테스트용 Google 계정으로 Chrome 프로필에 로그인합니다. 개인 자료를 분리하려면 테스트 프로필을 따로 사용합니다.
2. 주소창에 `chrome://extensions`를 입력합니다. 오른쪽 위 **개발자 모드**를 켜고 **압축해제된 확장 프로그램을 로드합니다**를 누릅니다.
3. `src` 폴더를 선택합니다. 이미 등록했다면 기존 [DEV] 카드를 사용합니다.
4. **URL 서랍 — 탭 저장과 URL 모음 [DEV]** 카드에서 ID를 복사합니다. 영문 소문자 a~p 32자리입니다. 확장 관리 화면이 좁으면 세부정보를 엽니다. 이 프로젝트는 개발판과 스토어판을 별개로 유지하므로 스토어 공개키를 개발판 manifest에 붙이지 않습니다. 개발 폴더를 옮기거나 다른 PC에서 로드할 때는 ID를 다시 확인하세요.

[Chrome 확장 로드 공식 안내](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world) · [Chrome OAuth 예제](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth)

## 2. Google Cloud에서 개발 프로젝트 만들기

1. [새 프로젝트](https://console.cloud.google.com/projectcreate)에서 이름에 **URL Drawer Dev**를 입력하고 만들기를 누릅니다. 개인 계정에서 조직이 없으면 조직 없음으로 진행합니다.
2. 완료 알림이나 상단 프로젝트 선택기에서 방금 만든 프로젝트를 선택합니다. 아래 링크를 누를 때마다 상단에 선택된 프로젝트를 확인하세요.
3. [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com)를 열고 **사용 설정(Enable)** 버튼을 누릅니다. 이미 관리(Manage)가 표시된다면 활성화 상태입니다.
4. [Google Auth Platform](https://console.cloud.google.com/auth/overview)에서 **시작하기(Get started)** 메뉴를 선택합니다. 기존 설정이 있다면 브랜딩, 대상, 데이터 액세스 메뉴에서 다음 내용을 확인합니다.

[프로젝트 생성](https://developers.google.com/workspace/guides/create-project) · [API 사용 설정](https://developers.google.com/workspace/guides/enable-apis)

## 3. 동의 화면과 테스트 계정

1. **앱 정보**에 앱 이름 `URL 서랍 DEV`와 지원 이메일을 지정합니다.
2. **대상(Audience)** 항목은 일반 Gmail 계정과 일반 소비자가 사용할 수 있는 **외부(External)** 옵션을 선택합니다.
3. 연락처에 Google의 알림을 받을 이메일을 입력합니다. 정책을 읽고 동의하면 계속 → 만들기를 누릅니다.
4. [대상](https://console.cloud.google.com/auth/audience)에서 **테스트 중(Testing)** 상태를 유지하고 **테스트 사용자 → 사용자 추가**에 개발판 Chrome 프로필의 Google 이메일을 등록하고 저장합니다.
5. [데이터 액세스](https://console.cloud.google.com/auth/scopes)에서 **범위 추가 또는 삭제**를 누르고 Google Drive API 아래 다음 한 가지 범위를 검색해 선택합니다. 목록에 없으면 API가 켜졌는지 확인한 후 수동 입력란에 전체 주소를 붙여넣습니다. 업데이트 후 저장합니다.

```text
https://www.googleapis.com/auth/drive.file
```

앱이 생성했거나 사용자가 앱에 허용한 개별 파일을 다루는 권한입니다. 서랍은 이 중 전용 표시가 있는 백업 파일만 목록에 노출합니다. 전체 Drive 읽기·쓰기 범위는 필요 없습니다.

[동의 화면 설정](https://developers.google.com/workspace/guides/configure-oauth-consent) · [Drive 권한 범위](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

## 4. 개발판 OAuth 클라이언트 발급

1. [클라이언트](https://console.cloud.google.com/auth/clients) → **클라이언트 만들기**를 선택합니다.
2. 애플리케이션 유형은 **Chrome 확장 프로그램(Chrome Extension)**, 이름은 **URL Drawer Dev Chrome**을 사용합니다. 웹 애플리케이션의 리디렉션 URI 입력 화면이 뜨면 유형을 다시 확인하세요.
3. **항목 ID(Item ID)** 입력란에 1단계에서 복사한 개발판 확장 ID만 입력합니다. 스토어 링크나 Chrome 주소 전체를 넣지 않습니다. AI 에이전트 옵션이 보여도 이 기능에는 사용하지 않습니다.
4. 만들기 → 생성된 **클라이언트 ID** 전체를 복사합니다. 보통 숫자와 하이픈으로 시작하고 `.apps.googleusercontent.com`으로 끝납니다. 나중에도 클라이언트 목록에서 다시 복사할 수 있습니다.
5. API 키, OAuth 비밀값, 비밀번호, 토큰 및 JSON 파일은 필요 없습니다. 이 프로젝트의 확장 설정에는 공개 클라이언트 ID만 들어갑니다.

[Google 공식 발급 순서](https://developers.google.com/workspace/guides/create-credentials#chrome-extension)

## 5. 개발판에 연결하기

Windows PowerShell을 열어 아래 명령을 실행합니다. 입력 요청이 뜨면 방금 복사한 공개 클라이언트 ID를 붙여넣고 Enter를 누릅니다.

```powershell
# 이 저장소 루트에서 실행
node --version
$devClient = (Read-Host '개발판 OAuth 클라이언트 ID').Trim()
node scripts/dev-oauth.mjs $devClient
```

- Node.js 24 환경에서 검증했습니다. 명령이 없으면 [Node.js](https://nodejs.org/)를 설치하고 PowerShell을 다시 엽니다.
- 성공하면 `src/manifest.json`에 `identity`와 `oauth2`가 설정됩니다. 기존 서랍 페이지를 닫고 `chrome://extensions`의 `[DEV]` 카드에서 새로고침을 누른 뒤 다시 엽니다.
- 일반 창의 **동기화 → Google Drive 연결**에서 권한 안내와 Google 계정을 확인합니다. Drive 연결 시에는 백업 목록만 읽습니다.
- 예시 주소 하나를 저장한 후 **새 백업 저장**을 눌러 전송을 확인합니다. [내 드라이브](https://drive.google.com/)에 `url-drawer-`로 시작하는 JSON이 생기는지 확인합니다. 파일을 선택하고 **불러와서 검토**로 추가·갱신·건너뜀 수를 확인합니다. 테스트 시 실제 병합은 생략해도 됩니다.
- 개발판 OAuth 설정 제거는 `node scripts/dev-oauth.mjs off` 후 확장 새로고침입니다. 이미 부여한 권한은 [Google 계정 연결 관리](https://myaccount.google.com/connections)에서 별도로 철회합니다.

## 6. 스토어판 항목 ID 받기

1. [Chrome 웹스토어 개발자 대시보드](https://chrome.google.com/webstore/devconsole)에 게시자 계정으로 로그인합니다. 개발자 등록이 안 되어 있다면 먼저 대시보드의 등록 절차를 완료합니다.
2. URL 서랍 항목이 이미 있으면 **그 항목**을 열어 ID를 사용합니다. 새 항목을 중복 생성하면 ID가 달라집니다.
3. 최초 등록이면 먼저 `npm run build:local`로 Drive 연동을 제외한 초안 ZIP을 만든 뒤, **새 항목 추가 → 파일 찾아보기**에서 생성된 `dist\url-drawer-<버전>.zip`을 업로드해 초안만 만듭니다. 이 단계에서 검토 제출이나 게시를 누르지 마세요. (이후 7단계에서 운영용 OAuth ID를 포함한 최종 ZIP을 만들기 전에는 기존 초안 ZIP을 삭제하거나 `src/manifest.json`의 version을 올려 충돌을 방지하세요.)
4. 대시보드의 해당 항목에 표시되는 32자리 **Item ID**를 복사합니다. 이 ID가 스토어용 OAuth 클라이언트의 등록 대상입니다.

[미게시 항목으로 ID 얻기](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth) · [스토어 업로드 안내](https://developer.chrome.com/docs/webstore/publish)

## 7. 운영용 OAuth와 최종 ZIP

1. 2~4단계를 새 프로젝트 **URL Drawer Production**에서 진행합니다. Drive API 사용 설정, 외부 대상, 지원 이메일, drive.file 범위도 이 프로젝트에서 다시 지정합니다. 브랜딩 앱 이름은 **URL 서랍**, 클라이언트 이름은 **URL Drawer Production Chrome**으로 구분합니다. **Item ID에는 6단계의 스토어 ID를 입력합니다.**
2. [브랜딩](https://console.cloud.google.com/auth/branding)에서 홈페이지, 개인정보처리방침 등 필요한 공개 URL을 설정합니다. `PRIVACY.md`(또는 공개 개인정보처리방침 페이지)의 운영자·지원 연락처·시행일을 확인하고 공개 URL을 연결합니다. PC 경로나 확장 내부 주소는 공개 URL로 쓸 수 없습니다. 요청되는 도메인 소유권 및 검증 센터 항목을 처리합니다.
3. 운영용 클라이언트 ID를 복사해 아래 PowerShell에서 입력합니다. 이 환경 변수는 현재 PowerShell에서만 사용합니다.

```powershell
# 이 저장소 루트에서 실행
$env:DRAWER_STORE_CLIENT_ID = (Read-Host '스토어판 OAuth 클라이언트 ID').Trim()
npm.cmd run package
```

4. 성공하면 현재 버전 기준 `dist\url-drawer-<버전>.zip`이 생성됩니다. 빌드가 개발판 ID를 제거하고 운영용 ID만 넣습니다. 개발판 원본 설정은 유지됩니다. 빌드 실패 시 예전 ZIP을 제출하지 마세요.
5. 6단계의 **같은 스토어 항목 → 패키지 → 새 패키지 업로드**로 생성한 ZIP을 올립니다. 압축을 풀어 다른 경로에서 로드한 사본은 실제 스토어 ID와 다를 수 있습니다.
6. 공개 전에 운영 프로젝트 [대상](https://console.cloud.google.com/auth/audience)에서 **앱 게시(Publish app)** 버튼을 눌러 **In production** 상태로 전환하고 [검증 센터](https://console.cloud.google.com/auth/verification)의 요구사항을 확인합니다. Google OAuth 앱 공개와 웹스토어 검토·게시는 독립된 절차입니다. 테스트 상태로 둔 개발 프로젝트는 전환하지 않습니다.
7. 웹스토어의 개인정보 공개, 권한 목적, 지원 연락처, 설명 및 스크린샷을 확인하고 검토를 제출합니다. 실계정 테스트에서 개인 자료 대신 예시 링크를 사용하세요. 두 프로젝트의 앱 전용 파일 목록은 공유된다고 가정하지 마세요.

[OAuth 공개 상태](https://support.google.com/cloud/answer/15549945?hl=en) · [브랜드 검증](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification) · [스토어 공개 항목](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

## 자주 막히는 지점

| 증상 | 확인할 항목 |
|---|---|
| 연결 버튼 비활성 | 개발판 명령 실행 경로, 확장 새로고침, Chrome 일반 프로필, manifest의 oauth2 |
| invalid_client, bad client ID | Chrome Extension 유형, 설치된 ID와 Item ID 일치, 공개 클라이언트 ID 전체 복사 여부 |
| access_denied 또는 테스트 사용자 오류 | 현재 Chrome Google 계정과 해당 프로젝트의 테스트 사용자 목록 |
| Drive API 403 | 올바른 프로젝트에서 Drive API 사용 설정, OAuth 동의와 계정 정책, 저장 공간 |
| 백업 목록이 비어 있음 | 같은 계정과 같은 앱에서 저장했는지 확인. 임의로 업로드한 JSON은 로컬 파일 불러오기를 사용 |
| 빌드에서 같은 버전 충돌 | 이전 ZIP을 보존하고 src/manifest.json의 version을 올린 후 다시 빌드 |

스토어용 변수에 `off`를 지정하는 빌드(`npm run build:local`)는 Drive가 꺼진 로컬·초안 전용입니다. 같은 버전의 서로 다른 ZIP은 덮어쓰지 않으므로, 초안 ZIP 업로드 뒤 운영용 OAuth ID로 다시 빌드할 때는 초안 ZIP을 정리하거나 `src/manifest.json`의 version을 올려주세요.

## 기기 간 추가형 동기화 (1.33)

1. 양쪽 기기에서 같은 제품과 같은 Google 계정으로 Drive에 연결합니다. 개발판과 스토어판은 Cloud 프로젝트가 다르므로 서로의 파일이 보인다고 가정하지 않습니다.
2. **지금 동기화**로 한 번만 실행하거나 **자동 동기화 켜기**에서 전송 항목을 확인합니다. 기본값은 OFF입니다. 켜면 처음 한 번, 브라우저 시작, 변경 약 30초 뒤, 15분 간격으로 동기화합니다. 이벤트나 절전 상태에 따라 지연될 수 있습니다. 계정이 바뀌면 자동 전송을 차단합니다.
3. 변경된 저장 항목 단위로만 최대 500개, 5 MB 이하의 JSON 파일을 추가합니다. 같은 제목이나 URL이라도 서로 다른 ID라면 보관합니다. 동일 ID에 다른 내용이 들어오면 기존 항목을 두고 사본을 추가합니다. 묶음은 전체가 한 항목입니다. 새 기기에서는 여러 과거 버전도 사본으로 보일 수 있습니다. 단일 항목이 너무 크면 나누어 저장하세요.
4. 삭제는 기기별입니다. 동기화 이력이 남아 있는 기기에서는 삭제한 항목을 다시 넣지 않습니다. Drive에 과거 버전이 남으므로 기기를 처음 연결하면 과거 자료가 들어올 수 있습니다. 전체 삭제 전에는 모든 기기에서 자동 동기화를 끄고 Drive의 동기화 파일도 따로 검토하세요. 브라우저 비우기는 로컬 이력을 지웁니다. 동기화 파일을 직접 제거해도 기존 기기가 자동으로 재업로드하는 것은 아닙니다.
5. 중복은 **동기화 → 저장 링크 중복 정리**에서 직접 비교합니다. 기본값은 같은 폴더와 전체 URL입니다. 추적 매개변수, 경로 끝 슬래시, 폴더 구분을 무시하는 옵션은 비교에만 적용됩니다. 지우고 싶은 항목만 체크하고 휴지통 이동을 확인합니다. 묶음 내부 URL은 해당 묶음에서 별도로 검사합니다.
6. 전체 백업과 동기화 파일은 서로 다른 전용 표시를 사용합니다. **새 백업 저장**으로 만든 파일만 수동 검토 화면에 표시합니다. Drive에 추가된 파일은 별도 암호화가 없고 저장 용량을 사용하며 자동 정리하지 않습니다.

## 동작 및 검증

- Chrome 로그인 계정에 연결하고 지정한 앱 백업만 50개씩 조회합니다. 개별 파일은 최대 5,000,000바이트입니다. 큰 데이터는 로컬 전체 백업을 사용하세요.
- 저장은 매번 새 JSON 파일을 만듭니다. 기존 파일을 덮어쓰거나 삭제하지 않습니다. 자동 동기화는 별도 선택입니다. 검토 화면은 기존 가져오기 절차를 사용합니다. 해시 검사는 파일 손상 확인용이며 작성자의 신원을 인증하지 않습니다.
- 게시 전 테스트 계정으로 동의 거부, 새 파일 생성, 권한 철회, 다른 기기 복원, 중복 링크 처리와 Drive 삭제를 확인하세요. 브라우저와 Drive 권한이 차단된 경우 로컬 기능이 유지되어야 합니다.
- [Chrome OAuth](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth) · [Drive 범위](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [업로드 방식](https://developers.google.com/workspace/drive/api/guides/manage-uploads)

## Chrome 웹스토어 기입 초안

**단일 목적** — 사용자가 저장한 웹 주소와 탭 묶음을 정리하고 백업한 뒤 필요한 항목을 다시 열 수 있게 합니다.

**데이터 처리 공개** — 사용자가 직접 저장한 주소와 탭 제목, 가져온 북마크, 메모, 태그와 폴더 등 복원 자료를 브라우저에 보관합니다. Drive 연결 시 Google에 인증하고 해당 앱의 백업 목록을 조회합니다. 수동 백업이나 동기화를 선택하면 Google Drive에 HTTPS로 JSON 자료를 전송합니다. 자동 동기화에 동의하면 이후에는 설정 화면을 닫아도 변경 자료를 전송하고 새 항목을 가져옵니다. 계정 변경 감지를 위해 Drive 권한 ID의 해시, 동기화 이력 및 삭제한 항목 ID를 기기에 보관합니다. 별도 파일 암호화는 없습니다. 수동 복원할 파일은 사용자가 선택하고 검토 후 적용합니다. 개발자 서버로 전송하거나 광고, 판매, 신용평가, 모델 학습에 사용하지 않습니다. 권한 철회와 백업 파일 삭제는 별개입니다.

**권한 근거** — tabs는 탭 주소·제목과 순서 확인 및 복원, storage는 설정·상태 유지, alarms는 로컬 예약 백업, Drive 자동 동기화와 순차 복원, contextMenus는 우클릭 저장, activeTab과 scripting은 요청한 페이지 보관에 사용합니다. 선택 권한 bookmarks는 가져오기, sessions는 최근 탭, pageCapture는 페이지 보관에 사용합니다. 사이트 접근은 사용자 요청에 따른 페이지와 리소스 저장 및 Google API 요청에 필요합니다. identity는 로그인과 Drive 접근 토큰 요청에 사용합니다. OAuth 범위는 drive.file입니다.

**제출 점검** — 웹 기록(URL 및 제목), 웹사이트 콘텐츠(페이지 보관 및 메모), 인증 정보(OAuth 및 별도 보관함), 사용자 활동(탭 변경 및 선택 동작)과 식별 정보 처리 여부를 실제 출시판과 대시보드 문항에 대조합니다. 개발자 서버가 없어도 Google 전송을 공개합니다. 스토어 설명과 인앱 안내, Google 동의 화면을 맞추고 운영자·연락처·시행일 및 보유·삭제 절차가 있는 공개 정책 URL을 게시하세요. src/privacy.html은 앱 내 안내이며 단독으로 공개 주소가 되지 않습니다. Google 권한 철회는 Google 계정 연결 관리에서, 파일 삭제는 Drive에서 처리합니다.

[스토어 공개 항목](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) · [개인정보처리방침](https://developer.chrome.com/docs/webstore/program-policies/privacy) · [Google 사용자 데이터 정책](https://developers.google.com/terms/api-services-user-data-policy)
