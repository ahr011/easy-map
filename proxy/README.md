# 카카오 경로 프록시 (Cloudflare Worker)

easy-map 프론트(GitHub Pages)가 카카오 도보/대중교통 경로 REST API를
브라우저에서 직접 부를 수 없어서(CORS 차단, REST 키 노출 방지) 대신 호출하는 작은 서버입니다.

## 배포
1. Cloudflare 계정에서 Workers 사용을 시작합니다 (무료).
2. 이 폴더에서 `npx wrangler deploy` 를 실행하거나, 대시보드에서 Worker를 만들어 `worker.js` 내용을 붙여넣습니다.
3. Worker 설정 > 변수 및 시크릿에 `KAKAO_REST_KEY` (카카오 REST API 키)를 **시크릿**으로 추가합니다.
4. 배포된 주소(예: `https://easy-map-route-proxy.<계정>.workers.dev`)를
   상위 폴더 `config.js`의 `routeProxyUrl`에 넣고 캐시 버전(`?v=`)을 올려 배포합니다.

## 동작
- `GET /walk?start_x=&start_y=&end_x=&end_y=&route_mode=SHORTEST`
- `GET /transit?start_x=&start_y=&end_x=&end_y=`
- `https://ahr011.github.io` 출처만 허용하고, 한국 범위 좌표만 받습니다.
- 카카오 무료 쿼터는 도보/대중교통 각 하루 1,000건입니다. 초과 과금을 막으려면
  비즈월렛 유료 설정을 켜지 않거나 한도를 걸어 두세요.
