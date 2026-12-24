# URL 서랍

Chrome에서 링크, 탭 묶음, 마크다운 메모와 웹 페이지를 보관하는 확장 프로그램입니다. 로컬 폴더와 JSON으로 백업하고 복원할 수 있습니다. Google Drive는 선택 기능입니다.

## 설치

1. 이 저장소를 내려받습니다.
2. Chrome에서 `chrome://extensions`를 열고 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다**에서 이 저장소의 `src` 폴더를 선택합니다.

Google Drive를 연결하려면 자체 Chrome 확장용 OAuth 클라이언트 ID를 등록하세요. [Google Drive 설정](GOOGLE-DRIVE.md)

## 개발 및 테스트

Node.js 24 기준이며, 기본 테스트와 빌드에는 npm 패키지 설치가 필요하지 않습니다.

```sh
npm test
npm run build:local
```

`build:local`은 Drive 연동을 제외한 ZIP을 `dist/`에 만듭니다. Drive를 포함한 배포 안내는 [Google Drive 설정](GOOGLE-DRIVE.md)에 있습니다.

브라우저 테스트는 Playwright와 Chromium을 사용합니다. `smoke`의 ZIP 검증에는 Python 3이 필요합니다.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run smoke
npm run test:drive
```

## 피드백 및 문의 (Discord)

- 버그 제보, 개선 아이디어, 사용 문의는 모두 **[Discord](https://discord.gg/WveRBwKKDt)** 로 알려주세요.
- 기여 정책 안내: [CONTRIBUTING.md](CONTRIBUTING.md) *(피드백은 Discord로 언제든 환영하며, 코드 소유권·유지보수 일관성을 위해 외부 PR은 직접 머지하지 않습니다)*
- 보안 점검 범위: [SECURITY.md](SECURITY.md)
- 버전별 변경 이력: [CHANGELOG.md](CHANGELOG.md)
- 개발자 GitHub: [m2m0ryc1oud131](https://github.com/m2m0ryc1oud131)

## 라이선스

Copyright (C) 2026 m2m0ryc1oud

URL 서랍은 GNU General Public License version 3 only (`GPL-3.0-only`)에 따라 배포됩니다. [라이선스 원문](LICENSE)
