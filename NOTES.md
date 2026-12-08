# USA Civ 분석 & H3 헥스 지도 메모 (2026-12-08)

## USA Civ (karpathy.ai/usaciv)
- Claude Code 데스크톱, Opus 5.5 (medium) + Ultracode, 약 7시간 / 4.5만 줄, 31개 공공 데이터 출처
- 원본 프롬프트는 비공개. **소스 코드는 공개**: karpathy.ai/usaciv/usaciv-source.zip (MIT, 파이프라인 + docs/DATA_CONTRACTS.md 포함, 앱 도움말에 링크)
- 데이터 파일: world.json (그리드 radius 25, 117x90 = 10,530셀, 셀별 owner/county/elev/cover 등), cities.json, lenses.json (19개 렌즈, 셀별 values 배열), states/trade/infrastructure/military/wonders/resources/nation.json
- **H3 아님**: 투영 평면 위의 오프셋 좌표 헥스 그리드 (행·열 구조, 단일 해상도)
- 줌: 데이터는 단일 해상도. 렌더링만 지형 비트맵 캐시 3~4단계, 줌별 라벨·레이어 전환 (Vibecode 복제 명세 기준)
- 다른 나라 버전: 스페인, 영국, 필리핀, 호주, 인도. 한국판은 아직 없음

## H3 vs S2
- H3: 셀 하나가 자식 약 7개로 나뉨 (지오메트리는 근사, 인덱스 계층은 정확), 이웃 간 거리가 같아 시각화에 유리
- S2: 4분할 쿼드트리, 정확히 포개짐, 힐버트 곡선 → 인덱싱/타일링에 유리, 시각화엔 덜 예쁨
- 조합 패턴: 저장·집계는 S2, 표시는 H3

## H3 타일 서빙
- 방식 1: z/x/y 타일에 헥스를 MVT/래스터로 구워 넣기 (h3-pg + ST_AsMVT, tippecanoe). 웹·모바일 공통으로 쓸 수 있음
- 방식 2: H3 부모 셀을 타일 키로 삼고 인덱스+값만 내려주기, 지오메트리는 클라이언트가 계산
- 줌↔해상도: 줌 +1 = 면적 1/4, res +1 = 면적 1/7 → "헥스 하나가 화면에서 N픽셀" 기준으로 매핑 (줌 14에 res 9면 타일당 약 60셀)
- 남한 기준: res 7 약 2만 셀, res 8 약 14만 셀 → 파일 하나로 충분. res 9(약 100만)부터 타일링 필요

## 클라이언트
- MapLibre GL JS + h3j-h3t (INSPIDE, MIT): h3tiles:// 프로토콜, .h3t = z/x/y 타일 안에 {h3id, 속성} 배열. MVT보다 약 6배 작지만 클라이언트 비용이 타일당 약 261ms. 요구 버전이 MapLibre 1.14 → v4+ addProtocol(Promise 기반) 호환은 확인 필요
- MapLibre addProtocol로 직접 구현하는 것도 가능
- deck.gl H3HexagonLayer (레이어당 단일 해상도), @deck.gl/carto H3TileLayer (CARTO용)
- 모바일 네이티브: 서버에서 MVT로 굽는 게 현실적

## 다음 아이디어
- 한국판 Civ 스타일 지도: 한국 공공 데이터 + H3 다중 해상도 (줌별 res 전환)
