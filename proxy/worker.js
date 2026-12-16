/* easy-map 카카오 경로 프록시 (Cloudflare Worker)
 * 브라우저에서 직접 부를 수 없는 카카오 도보/대중교통 경로 REST API를
 * 대신 호출합니다. REST API 키는 Worker 시크릿(KAKAO_REST_KEY)에만 둡니다.
 * 허용 출처: https://ahr011.github.io
 */
const ALLOWED_ORIGIN = 'https://ahr011.github.io';
const ROUTES = {
  '/walk': 'https://dapi.kakao.com/v2/routing/walk',
  '/transit': 'https://dapi.kakao.com/v2/routing/publictraffic'
};
const PARAMS = ['start_x', 'start_y', 'end_x', 'end_y', 's_name', 'e_name', 'route_mode'];
const ROUTE_MODES = ['SHORTEST', 'BROAD_FIRST', 'ACCESSIBLE'];

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : 'null',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin'
  };
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(origin) }
  });
}

function validCoord(v, min, max) {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (request.method !== 'GET' || !ROUTES[url.pathname]) {
      return json({ error: 'not_found' }, 404, origin);
    }
    if (origin !== ALLOWED_ORIGIN) {
      return json({ error: 'forbidden_origin' }, 403, origin);
    }
    if (!env.KAKAO_REST_KEY) {
      return json({ error: 'missing_key' }, 500, origin);
    }

    const q = url.searchParams;
    // 한국 범위 좌표만 허용
    if (!validCoord(q.get('start_x'), 124, 132) || !validCoord(q.get('start_y'), 33, 39.5) ||
        !validCoord(q.get('end_x'), 124, 132) || !validCoord(q.get('end_y'), 33, 39.5)) {
      return json({ error: 'bad_coords' }, 400, origin);
    }

    const upstream = new URL(ROUTES[url.pathname]);
    for (const key of PARAMS) {
      const v = q.get(key);
      if (v === null || v === '') continue;
      if (key === 'route_mode' && !ROUTE_MODES.includes(v)) continue;
      upstream.searchParams.set(key, v.slice(0, 60));
    }

    const res = await fetch(upstream.toString(), {
      headers: { Authorization: 'KakaoAK ' + env.KAKAO_REST_KEY }
    });
    const body = await res.text();
    return new Response(body, {
      status: res.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...corsHeaders(origin)
      }
    });
  }
};
