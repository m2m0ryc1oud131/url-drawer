# URL 서랍 (URL Drawer)

[![Security & Quality Scan](https://github.com/m2m0ryc1oud131/url-drawer/actions/workflows/security-scan.yml/badge.svg)](https://github.com/m2m0ryc1oud131/url-drawer/actions/workflows/security-scan.yml)
![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-116b55)
![Zero Runtime Dependencies](https://img.shields.io/badge/runtime%20deps-0-195e42)
![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue)

Chrome에서 열린 탭 묶음, 링크, 마크다운 메모, 오프라인 웹페이지 아카이브를 **로컬 우선(Local-First)** 방식으로 보관·복원하는 오픈소스 확장 프로그램입니다.

- **외부 개발자 서버 없음**: 광고, 추적, 분석 SDK를 일절 사용하지 않습니다.
- **런타임 외부 패키지 0개**: Vanilla ES Modules와 브라우저 표준 API(IndexedDB, File System Access API, Web Crypto)만으로 동작해 공급망 위험을 최소화했습니다.
- **검증 가능한 보안 경계**: 모든 CI 푸시마다 단위 테스트, CodeQL, Gitleaks, Semgrep, 로컬 패키지 무결성 검증을 자동 실행합니다.

---

## 주요 기능

- **통합 링크 서랍 & 빠른 입력**: 단일 URL 1개든 수백 줄이든 한 창에서 즉시 저장·열기할 수 있으며, 일반 링크·즐겨찾기·가져온 북마크를 한곳에서 **목록 / 폴더·사이트 묶음 / 카테고리 묶음**으로 관리합니다.
- **삼성 보안폴더 스타일 `보안 폴더`**: 비밀번호 입력 전까지 목록과 개수를 전혀 노출하지 않는 **AES-256-GCM + PBKDF2-SHA-256(600,000회)** 암호화 비밀 공간을 제공하며, 자동 잠금·시크릿 창 열기·암호화 백업을 지원합니다.
- **카테고리 분류 & Windows 탐색기급 조작**: 기본 8종 + 커스텀 카테고리 자동 추천·필터·일괄 지정, `Shift+좌클릭` 범위 선택, `Ctrl+좌클릭` 토글, 마우스 드래그 박스 선택, `⋮⋮` 드래그 앤 드롭(폴더·휴지통·보안 폴더 이동), `?` 단축키 가이드를 지원합니다.
- **탭 묶음 & 순차 복원**: 현재 창/전체 창 탭을 묶음으로 저장하고 드래그 정렬, 다중 선택 병합, 중복 정리, 과부하 방지 순차 복원을 지원합니다.
- **통합 URL 서랍 휴지통**: 링크·탭 묶음·폴더·탭 복구본을 어디서 지우든 URL 서랍 휴지통에 보관해 원클릭으로 복원할 수 있습니다.
- **AES-256-GCM 9대 영역 종합 암호화 백업 · 클라우드 폴더 동기화 · 마이그레이션**: 미 연방 표준급 **AES-256-GCM + PBKDF2-HMAC-SHA-256(600,000회)** 암호화로 링크·북마크·카테고리·탭 묶음·폴더/휴지통·복구본·설정/테마·보안 폴더(이중 암호화)·최근 닫은 탭 기록·**오프라인 보관 페이지 실물 파일**까지 단일 `.zip` 패키지 또는 OneDrive·Google Drive 데스크톱·iCloud 폴더로 API 설정 없이 증분 암호화 동기화합니다.
- **권한 관리 & 데이터 파쇄 전문 탭**: 브라우저 선택 권한과 연결 폴더 핸들을 실시간으로 확인·허용·해제할 수 있으며, 영구 삭제 작업(휴지통 파쇄 · 로컬 백업 2-Pass 난수/0x00 논리적 파쇄 · 브라우저 DB 초기화)을 별도 탭으로 안전하게 격리했습니다.
- **전용 `테마` 스튜디오 & `언어 (Language)` 탭**: 라이트·다크 수동 전환, 8종 상시 컬러 프리셋, 명암비 자동 보정 커스텀 강조색, 글자 크기·밀도·모서리·배경 분위기 효과(오로라·도트·그리드·눈 내림)와 크리스마스 시즌 테마를 실시간으로 커스터마이징할 수 있으며, 전용 `언어` 탭에서 **한국어 · English · 브라우저 자동 감지**를 새로고침 없이 즉시 전환합니다.
- **오프라인 웹페이지 아카이브**: 사용자가 선택한 페이지의 HTML·이미지·음성·영상을 로컬 폴더나 ZIP으로 저장하며, 미리보기는 스크립트를 차단한 샌드박스 CSP로 격리해 엽니다.
- **선택형 Google Drive OAuth 동기화**: 기본 비활성(OFF)이며, 자체 OAuth 클라이언트 ID로 빌드한 경우 `drive.file` 최소 범위로 추가형(append-only) 백업·동기화를 지원합니다.

---

## 권한 투명성 (Permissions)

| 권한 | 유형 | 사용 목적 | 관련 주요 모듈 |
| :--- | :--- | :--- | :--- |
| `storage` | 필수 | 사용자 설정, 순차 복원 작업 상태, 테마·시즌 테마·언어 선호 저장 | `src/background.js`, `src/theme.js`, `src/i18n.js` |
| `tabs` | 필수 | 열린 탭 목록 조회, 탭 묶음 저장 및 선택·순차 복원 | `src/background.js`, `src/popup-tabs.js` |
| `alarms` | 필수 | 로컬 폴더 예약 백업, 순차 탭 복원 스케줄링 | `src/background.js`, `src/drive-sync.js` |
| `activeTab` | 필수 | 사용자가 실행한 현재 탭 저장 및 아카이브 시작 | `src/popup.js`, `src/archive-ui.js` |
| `contextMenus` | 필수 | 우클릭 메뉴 커스텀(즐겨찾기 저장·페이지 보관 등) | `src/context-menu.js` |
| `scripting` | 필수 | 사용자가 직접 요청한 페이지의 오프라인 DOM/리소스 수집 | `src/archive.js`, `src/image-capture.js` |
| `bookmarks` | 선택 | 북마크 가져오기 실행 시에만 브라우저 북마크 읽기 | `src/background.js`, `src/bookmark-file.js` |
| `sessions` | 선택 | 최근 닫은 탭 조회·복구 기능 허용 시에만 세션 읽기 | `src/background.js`, `src/closed-tab-note.js` |
| `pageCapture` | 선택 | 페이지 아카이브 MHTML 저장 허용 시에만 사용 | `src/archive.js` |
| `http://*/*`, `https://*/*` | 선택 호스트 | 페이지 아카이브 시 사용자가 허용한 리소스 출처만 요청 *(자격 증명은 원본과 같은 HTTPS 출처로 제한)* | `src/archive.js` |

상세한 모듈 구조와 보안 설계는 [ARCHITECTURE.md](ARCHITECTURE.md) 및 [SECURITY.md](SECURITY.md)를 참고하세요.

---

## 설치 및 개발

Node.js 24 기준이며, **기본 테스트와 로컬 빌드에는 `npm install`이 필요하지 않습니다.**

### 브라우저에서 소스 직접 로드
1. 이 저장소를 내려받습니다.
2. Chrome에서 `chrome://extensions`를 열고 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다**에서 이 저장소의 **`src` 폴더**를 선택합니다.

*(Google Drive를 직접 연결하려면 [GOOGLE-DRIVE.md](GOOGLE-DRIVE.md)를 참고해 자체 Chrome Extension OAuth 클라이언트 ID를 설정하세요.)*

### 테스트 및 패키지 빌드
```sh
npm test              # Node.js 내장 테스트 러너로 전체 단위 테스트 실행
npm run build:local   # Drive 연동을 제외한 로컬 배포 ZIP 생성 (dist/url-drawer-버전.zip)
```

브라우저 통합(E2E) 테스트는 선택 설치인 Playwright와 Chromium을 사용합니다 (`smoke` ZIP 검증은 Python 3 필요).

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run smoke
npm run test:drive
```

---

## 피드백, 정책 및 문서

- **버그 제보 · 아이디어 · 사용 문의**: [Discord](https://discord.gg/WveRBwKKDt)
- **기여 및 외부 PR 정책**: [CONTRIBUTING.md](CONTRIBUTING.md) *(피드백은 Discord로 언제든 환영하며, 단독 코드 소유권과 라이선스 일관성을 위해 외부 PR은 직접 머지하지 않습니다)*
- **보안 취약점 비공개 신고**: [SECURITY.md](SECURITY.md) (`Security → Report a vulnerability`)
- **개인정보처리방침**: [PRIVACY.md](PRIVACY.md)
- **시스템 아키텍처**: [ARCHITECTURE.md](ARCHITECTURE.md)
- **버전별 변경 이력**: [CHANGELOG.md](CHANGELOG.md)
- **개발자 GitHub**: [m2m0ryc1oud131](https://github.com/m2m0ryc1oud131)

## 라이선스

Copyright (C) 2026 m2m0ryc1oud

URL 서랍은 GNU General Public License version 3 only (`GPL-3.0-only`)에 따라 배포됩니다. [라이선스 원문](LICENSE)
