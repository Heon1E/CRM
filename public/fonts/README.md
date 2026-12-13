# 서체

**문서(견적서·명세서·발주서)는 브랜드 서체, 화면은 화면 서체다** (2026-12 나눔).

## 브랜드 서체 — 문서·인쇄

회사 e카탈로그(`IND_eCatalog_2026.pdf`)에서 실제로 쓰인 서체다. 규격은 `DESIGN.md`.

| 파일 | 서체 | 출처 | 라이선스 |
|---|---|---|---|
| `NanumSquareNeo-400/700/800.woff2` | 나눔스퀘어 네오 | 네이버 | 나눔글꼴 라이선스 — 자유 이용·재배포 허용 |
| `Montserrat-var.woff2` | Montserrat (가변, 라틴만) | Google Fonts | SIL Open Font License 1.1 |

**CDN을 쓰지 않고 직접 담는다.** 외부에서 받아오면 인쇄하는 순간 글꼴이 안 와서
견적서가 다른 모양으로 나갈 수 있다. 고객에게 가는 문서라 그러면 안 된다.

나눔스퀘어 네오는 굵기별 파일이라 400/700/800 셋만 담았다. 카탈로그의
Light(300)는 400으로 대체한다 — 파일 하나(380KB)를 더 받을 값어치가 없다.
Montserrat는 가변 폰트 하나(37KB)가 100~900을 전부 덮는다.

## 화면 서체 — 2026-12부터

사용자가 Cursor 에이전트 화면의 한/영 조합을 좋아해서 화면만 바꿨다.
Cursor가 쓰는 Berkeley Mono는 유료라 생김새가 가까운 무료 서체로 옮겼다.

| 파일 | 서체 | 출처 | 라이선스 |
|---|---|---|---|
| `GeistMono-var.woff2` | Geist Mono (가변, 라틴만) | Vercel (npm `geist@1.3.1`) | SIL Open Font License 1.1 |
| `pretendard/PretendardVariable.subset.0~91.woff2` | Pretendard (가변, 한글 동적 분할 92조각) | orioncactus/pretendard v1.3.9 | SIL Open Font License 1.1 |

선언은 `src/fonts-ui.css`. 영문·숫자는 Geist Mono가, 한글은 Pretendard가 그린다
(`unicode-range`로 Geist Mono를 라틴에만 걸었다). 한글 조각은 화면에 나온 글자가
든 것만 받는다 — 3.1MB를 다 받지 않는다.

**고정폭은 띄어쓰기도 넓다.** 그래서 `body`에 `word-spacing: -0.18em`을 걸었고,
문서(`.doc-sheet`)에서는 `normal`로 되돌린다.
