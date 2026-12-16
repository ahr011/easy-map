/* 초간단 약도 · 로드뷰
 * 부모님용 초간단 길찾기 웹앱
 * 카카오맵 JavaScript SDK (services) 사용
 */
(function () {
  'use strict';

  /* 모바일 크롬/사파리 아래 막대가 나타나도 로드뷰 하단이 가려지지 않게
     실제로 보이는 화면 아래쪽에 하단 바를 붙입니다 (숫자 위치 고정) */
  function fitRvFoot() {
    var foot = document.querySelector('.rv-foot');
    if (!foot) return;
    var vv = window.visualViewport;
    var hidden = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    foot.style.bottom = hidden + 'px';
  }
  document.addEventListener('DOMContentLoaded', fitRvFoot);
  window.addEventListener('resize', fitRvFoot);
  window.addEventListener('orientationchange', function () { setTimeout(fitRvFoot, 250); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fitRvFoot);
    window.visualViewport.addEventListener('scroll', fitRvFoot);
  }
  setInterval(fitRvFoot, 1000);


  /* ---------------------------------------------------------------- 상수 */
  var CATS = [
    { code: 'SW8', label: '지하철역', icon: '🚇', prio: 0 },
    { code: 'MT1', label: '대형마트', icon: '🛒', prio: 40 },
    { code: 'SC4', label: '학교', icon: '🏫', prio: 70 },
    { code: 'PO3', label: '공공기관', icon: '🏛️', prio: 90 },
    { code: 'CT1', label: '문화시설', icon: '🏛️', prio: 120 },
    { code: 'BK9', label: '은행', icon: '🏦', prio: 160 },
    { code: 'HP8', label: '병원', icon: '🏥', prio: 200 }
  ];
  var FAV_KEY = 'easymap.favorites.v1';
  var GPS_OK_KEY = 'easy_map_gps_ok';
  var SMALL_CLINIC = /(의원|치과|한의원|약국|동물|요양|보건소|클리닉)/;
  var NOT_A_BUILDING = /(ATM|자동화점|365|무인|주차장|충전소|편의점|부스|금융센터|대표부)/i;
  var WALK_M_PER_MIN = 67;   // 시속 4km
  var ROAD_FACTOR = 1.25;    // 직선거리 → 실제 걷는 거리 보정
  var ME_LABEL = '현재 내 위치';  // GPS 출발지 표기
  // 실제 도보 경로: FOSSGIS OpenStreetMap 보행자 라우터 (키 없음, 가벼운 사용)
  var WALK_ROUTE_URL = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';

  /* ---------------------------------------------------------------- 상태 */
  var S = {
    ready: false,
    myLoc: null,        // {lat,lng} GPS
    heading: null,      // 도(°) · 0 = 북쪽
    absHeading: false,  // 절대(지자기) 방향 값을 받았는지
    compassOn: false,
    watchId: null,
    gpsState: 'idle',   // idle | ok | denied | error
    gpsError: '',
    originPlace: null,  // {name, addr, lat, lng} 수동 출발지
    dest: null,
    points: [],         // [{role, name, kindIcon, kindLabel, addr, latlng:{lat,lng}}]
    targetIdx: 1,
    map: null,
    overlays: [],
    lines: [],
    placeSvc: null,
    rv: null,
    rvClient: null,
    rvPoint: null,
    meOverlay: null,
    meLabelOverlay: null,
    meRotEl: null,
    routeCoords: [],    // 실제 도보 경로 좌표 [{lat,lng}]
    routeCum: [],       // 경로 시작부터의 누적 거리(m)
    routeDistM: 0,
    routeIsReal: false, // 실제 경로를 받았는지 (아니면 직선 약도 폴백)
    mode: 'walk',       // walk | transit
    routeSource: '',    // kakao | osm | sketch
    routeTimeSec: 0,
    routeFare: 0,
    routeTransfers: 0,
    compassUserOff: false,
    autoCompassTried: false,
    rvIdx: 0,           // 지금 보는 빠른 요약 번호의 인덱스 (0 = 1번)
    rvNavBusy: false,
    rvArrived: false,
    rvAimTarget: null,
    rvAimBound: false,
    searchToken: 0,
    busy: false
  };

  /* ---------------------------------------------------------------- 유틸 */
  function $(id) { return document.getElementById(id); }
  function on(el, ev, fn) { if (el) el.addEventListener(ev, fn); }
  function ll(p) { return { lat: Number(p.getLat ? p.getLat() : p.lat), lng: Number(p.getLng ? p.getLng() : p.lng) }; }
  function KL(p) { return new kakao.maps.LatLng(p.lat, p.lng); }
  function round10(m) { return Math.round(m / 10) * 10; }
  function fmtDist(m) {
    if (!isFinite(m)) return '';
    if (m < 950) return Math.max(10, round10(m)) + 'm';
    return (m / 1000).toFixed(m < 9500 ? 1 : 0) + 'km';
  }
  function fmtMin(m) {
    // m은 이미 실제 걷는 거리입니다 (직선 폴백일 때만 호출 전에 보정)
    var min = Math.round(m / WALK_M_PER_MIN);
    return Math.max(1, min) + '분';
  }
  function hav(a, b) {
    var R = 6371000;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function bearing(a, b) {
    var la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
    var dLng = (b.lng - a.lng) * Math.PI / 180;
    var y = Math.sin(dLng) * Math.cos(la2);
    var x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function dirName(deg) {
    var names = ['북쪽', '북동쪽', '동쪽', '남동쪽', '남쪽', '남서쪽', '서쪽', '북서쪽'];
    return names[Math.round(deg / 45) % 8];
  }
  function lerp(a, b, t) {
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
  }

  /* ---------------------------------------------------------------- 화면 */
  var screenOrder = ['home', 'route', 'roadview'];
  function show(name) {
    screenOrder.forEach(function (n) {
      var el = $('screen-' + n);
      if (el) el.classList.toggle('hidden', n !== name);
    });
    window.scrollTo(0, 0);
  }

  function notice(elId, text, opts) {
    var el = $(elId);
    if (!el) return;
    el.textContent = '';
    if (!text) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.classList.toggle('error', !!(opts && opts.error));
    var span = document.createElement('div');
    span.textContent = text;
    el.appendChild(span);
    var acts = (opts && opts.actions) || (opts && opts.action ? [opts.action] : []);
    acts.forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'big-btn ' + (a.primary ? 'primary' : 'ghost');
      b.style.marginTop = '10px';
      b.style.minHeight = '54px';
      b.style.fontSize = '18px';
      b.textContent = a.label;
      b.addEventListener('click', a.fn);
      el.appendChild(b);
    });
  }

  /* ---------------------------------------------------------------- GPS */
  function requestGps() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) { reject(new Error('no-geolocation')); return; }
      navigator.geolocation.getCurrentPosition(function (pos) {
        resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      }, function (err) { reject(err); }, {
        enableHighAccuracy: true, timeout: 12000, maximumAge: 60000
      });
    });
  }

  function startWatch() {
    if (!navigator.geolocation || S.watchId) return;
    S.watchId = navigator.geolocation.watchPosition(function (pos) {
      S.myLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      S.gpsState = 'ok';
      paintOriginChip();
      if (S.meOverlay) { try { S.meOverlay.setPosition(KL(S.myLoc)); } catch (e) { } }
      if (S.meLabelOverlay) { try { S.meLabelOverlay.setPosition(KL(S.myLoc)); } catch (e) { } }
      if (!$('screen-route').classList.contains('hidden')) {
        if (S.points.length && S.points[0].role === 'start' && S.points[0].name === ME_LABEL) {
          S.points[0].latlng = S.myLoc;
        }
        updateGuidance();
      }
    }, function () { /* 조용히 무시: 이미 위치를 못 받은 상태 */ }, {
      enableHighAccuracy: true, maximumAge: 15000, timeout: 20000
    });
  }

  function gpsErrorLines(err) {
    var code = err && (err.code || S.gpsCode);
    if (err && err.message === 'no-geolocation') {
      return ['이 브라우저에서는 위치 기능을 쓸 수 없어요. 아래에서 출발하는 곳을 직접 골라 주세요.'];
    }
    if (code === 1) {
      return [
        '브라우저의 위치 사용이 꺼져 있어요.',
        '· 아이폰: 설정 > 개인정보 보호 및 보안 > 위치 서비스 > Safari(또는 Chrome) > “앱을 사용하는 동안”',
        '· 안드로이드: 설정 > 애플리케이션 > 인터넷(Chrome) > 권한 > 위치 > 허용',
        '고친 뒤 아래 [다시 현재 내 위치 찾기]를 눌러 주세요.'
      ];
    }
    if (code === 2) {
      return ['위치를 잡지 못했어요. 하늘이 보이는 곳이나 창가에서 [다시 현재 내 위치 찾기]를 눌러 주세요.'];
    }
    if (code === 3) {
      return ['위치 확인이 오래 걸려요. 잠시 뒤 [다시 현재 내 위치 찾기]를 눌러 주세요.'];
    }
    return ['현재 내 위치를 찾지 못했어요. [다시 현재 내 위치 찾기]를 누르거나, 출발하는 곳을 직접 골라 주세요.'];
  }

  function renderGpsCard() {
    var card = $('gps-card');
    var txt = $('gps-card-text');
    if (!card || !txt) return;
    if (S.gpsState === 'ok' || S.originPlace) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    txt.textContent = '';
    if (S.gpsState === 'fail') {
      var head = document.createElement('div');
      head.textContent = '허용이 필요해요';
      head.style.cssText = 'font-weight:900;font-size:20px;margin-bottom:6px;color:#7a1712';
      txt.appendChild(head);
      gpsErrorLines({ code: S.gpsCode }).forEach(function (line) {
        var d = document.createElement('div');
        d.textContent = line;
        d.style.marginTop = '3px';
        txt.appendChild(d);
      });
      $('btn-gps-allow').textContent = '📍 다시 현재 내 위치 찾기';
    } else {
      var a = document.createElement('div');
      a.textContent = '지금 서 있는 곳에서 출발하는 길을 알려 드려요.';
      var b = document.createElement('div');
      b.style.marginTop = '3px';
      b.textContent = '화면에 위치를 물으면 [허용]을 눌러 주세요. 허용하지 않아도 출발하는 곳을 직접 골라 길을 볼 수 있어요.';
      txt.appendChild(a); txt.appendChild(b);
      $('btn-gps-allow').textContent = '📍 현재 내 위치 사용 (허용)';
    }
  }

  function gpsOk(p) {
    S.myLoc = p;
    S.gpsState = 'ok';
    S.gpsCode = 0;
    try { localStorage.setItem(GPS_OK_KEY, '1'); } catch (e) { }
    paintOriginChip();
    renderGpsCard();
    notice('home-notice', '');
    startWatch();
  }

  function gpsFail(err) {
    S.gpsState = 'fail';
    S.gpsCode = (err && err.code) || 0;
    if (err && err.code === 1) {
      try { localStorage.removeItem(GPS_OK_KEY); } catch (e) { }
    }
    paintOriginChip();
    renderGpsCard();
    notice('home-notice', '');
  }

  function retryGps() {
    S.gpsState = 'idle';
    paintOriginChip();
    notice('home-notice', '현재 내 위치를 확인하고 있어요…');
    requestGps().then(gpsOk).catch(gpsFail);
  }

  function openOriginPanel() {
    var panel = $('origin-panel');
    panel.classList.remove('hidden');
    $('q-origin').focus();
  }

  function initGps() {
    paintOriginChip();
    renderGpsCard();
    if (!navigator.geolocation) { gpsFail({ message: 'no-geolocation' }); return; }

    // 앱을 열면 자동으로 현재 위치를 잡습니다.
    // 브라우저가 위치 허용을 물으면 그 창에서 [허용]을 누르면 됩니다.
    var auto = function () {
      var card = $('gps-card');
      if (card) card.classList.add('hidden');
      requestGps().then(gpsOk).catch(gpsFail);
    };
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(function (st) {
        if (st.state === 'denied') { gpsFail({ code: 1 }); return; }
        auto();
        st.onchange = function () {
          if (st.state === 'granted' && !S.myLoc) retryGps();
          else if (st.state === 'denied') gpsFail({ code: 1 });
        };
      }).catch(auto);
    } else {
      auto();
    }
  }

  function currentOrigin() {
    if (S.originPlace) {
      return { name: S.originPlace.name || '출발지', addr: S.originPlace.addr, latlng: { lat: S.originPlace.lat, lng: S.originPlace.lng }, kind: 'place' };
    }
    if (S.myLoc) {
      return { name: ME_LABEL, addr: '지금 서 있는 곳', latlng: S.myLoc, kind: 'gps' };
    }
    return null;
  }

  function paintOriginChip() {
    var t = $('origin-text');
    if (!t) return;
    if (S.originPlace) t.textContent = '🏠 ' + (S.originPlace.name || '출발지');
    else if (S.myLoc) t.textContent = '📍 ' + ME_LABEL;
    else if (S.gpsState === 'fail') t.textContent = '❔ 위치를 못 찾음';
    else t.textContent = '📍 ' + ME_LABEL + ' (확인 중…)';
  }

  /* ---------------------------------------------------------------- 장소 서비스 */
  function svc() {
    if (!S.placeSvc) S.placeSvc = new kakao.maps.services.Places();
    return S.placeSvc;
  }

  function keywordSearch(q, cb) {
    var token = ++S.searchToken;
    var done = false;
    var timer = setTimeout(function () {
      if (!done && token === S.searchToken) { done = true; cb([], 'timeout'); }
    }, 12000);
    new kakao.maps.services.Places().keywordSearch(q, function (data, status) {
      if (done || token !== S.searchToken) return;
      done = true;
      clearTimeout(timer);
      cb(status === kakao.maps.services.Status.OK ? data : [], status);
    }, { size: 10 });
  }

  function categorySearch(code, center, radius) {
    return new Promise(function (resolve) {
      new kakao.maps.services.Places().categorySearch(code, function (data, status) {
        resolve(status === kakao.maps.services.Status.OK && data ? data : []);
      }, { location: new kakao.maps.LatLng(center.lat, center.lng), radius: radius, size: 15, sort: 'distance' });
    });
  }

  function placeToDest(p, label) {
    return {
      name: label || p.place_name,
      placeName: p.place_name,
      addr: p.road_address_name || p.address_name || '',
      lat: Number(p.y),
      lng: Number(p.x)
    };
  }

  /* ---------------------------------------------------------------- 장소 카드 */
  function placeCard(p, opts) {
    var d = placeToDest(p);
    var card = document.createElement('button');
    card.type = 'button';
    card.className = 'place-card';

    var badge = document.createElement('div');
    badge.className = 'pc-badge';
    badge.textContent = (opts && opts.icon) || '📍';
    card.appendChild(badge);

    var body = document.createElement('div');
    body.className = 'pc-body';
    var nm = document.createElement('div');
    nm.className = 'pc-name';
    nm.textContent = d.placeName;
    var meta = document.createElement('div');
    meta.className = 'pc-meta';
    var bits = [];
    if (d.addr) bits.push(d.addr);
    var from = currentOrigin();
    if (from) bits.push('여기서 ' + fmtDist(hav(from.latlng, d) * ROAD_FACTOR));
    meta.textContent = bits.join(' · ');
    body.appendChild(nm);
    body.appendChild(meta);
    card.appendChild(body);

    var go = document.createElement('span');
    go.className = 'pc-go';
    go.textContent = (opts && opts.goLabel) || '가기';
    card.appendChild(go);

    card.addEventListener('click', function () {
      if (opts && opts.onPick) opts.onPick(d, p);
      else goTo(d);
    });
    return card;
  }

  function emptyLine(text) {
    var p = document.createElement('p');
    p.style.cssText = 'margin:12px 2px;color:#6b7684;font-size:17px;font-weight:600;';
    p.textContent = text;
    return p;
  }

  /* ---------------------------------------------------------------- 첫 화면 */
  function renderHomeResults(list, status) {
    var wrap = $('home-results-wrap');
    var box = $('home-results');
    box.textContent = '';
    if (!list.length) {
      wrap.classList.remove('hidden');
      box.appendChild(emptyLine(status === 'timeout'
        ? '검색이 오래 걸려요. 잠시 뒤에 다시 눌러 주세요.'
        : '찾는 곳이 없어요. 다른 이름으로 적어 보세요. (예: 구산역, 서울병원)'));
      return;
    }
    wrap.classList.remove('hidden');
    list.forEach(function (p) { box.appendChild(placeCard(p, { icon: '📌', goLabel: '여기로' })); });
  }

  function doHomeSearch() {
    var q = $('q').value.trim();
    if (!q) { notice('home-notice', '가고 싶은 곳 이름을 먼저 적어 주세요.'); $('q').focus(); return; }
    notice('home-notice', '');
    $('home-results-wrap').classList.remove('hidden');
    $('home-results').textContent = '';
    $('home-results').appendChild(emptyLine('찾는 중…'));
    keywordSearch(q, renderHomeResults);
  }

  function doOriginSearch() {
    var q = $('q-origin').value.trim();
    var box = $('origin-results');
    if (!q) return;
    box.textContent = '';
    box.appendChild(emptyLine('찾는 중…'));
    keywordSearch(q, function (list) {
      box.textContent = '';
      if (!list.length) { box.appendChild(emptyLine('찾는 곳이 없어요. 다른 이름으로 적어 보세요.')); return; }
      list.forEach(function (p) {
        box.appendChild(placeCard(p, {
          icon: '📍', goLabel: '출발',
          onPick: function (d) {
            S.originPlace = { name: d.placeName, addr: d.addr, lat: d.lat, lng: d.lng };
            paintOriginChip();
            renderGpsCard();
            notice('home-notice', '');
            $('origin-panel').classList.add('hidden');
            $('origin-results').textContent = '';
            $('q-origin').value = '';
            toastOrigin();
          }
        }));
      });
    });
  }

  function toastOrigin() {
    notice('home-notice', '출발하는 곳을 “' + (S.originPlace ? S.originPlace.name : '') + '”(으)로 정했어요. 이제 갈 곳을 골라 주세요.');
  }

  function doFavSearch() {
    var q = $('fav-q').value.trim();
    var name = $('fav-name').value.trim();
    var box = $('fav-results');
    if (!q) { return; }
    box.textContent = '';
    box.appendChild(emptyLine('찾는 중…'));
    keywordSearch(q, function (list) {
      box.textContent = '';
      if (!list.length) { box.appendChild(emptyLine('찾는 곳이 없어요. 다른 이름으로 적어 보세요.')); return; }
      list.forEach(function (p) {
        box.appendChild(placeCard(p, {
          icon: '⭐', goLabel: '저장',
          onPick: function (d) {
            saveFav(name || d.placeName, d);
            closeFavPanel();
          }
        }));
      });
    });
  }

  /* ---------------------------------------------------------------- 자주 가는 곳 */
  function loadFavs() {
    try {
      var raw = localStorage.getItem(FAV_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function persistFavs(arr) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(arr)); } catch (e) { /* 저장 못 해도 동작 */ }
  }
  function saveFav(name, d) {
    var arr = loadFavs();
    arr.unshift({ name: name, placeName: d.placeName, addr: d.addr, lat: d.lat, lng: d.lng, ts: Date.now() });
    persistFavs(arr.slice(0, 20));
    renderFavs();
  }
  function removeFav(idx) {
    var arr = loadFavs();
    var item = arr[idx];
    if (!item) return;
    if (!window.confirm('“' + item.name + '”을(를) 자주 가는 곳에서 지울까요?')) return;
    arr.splice(idx, 1);
    persistFavs(arr);
    renderFavs();
  }
  function renderFavs() {
    var box = $('fav-list');
    var arr = loadFavs();
    box.textContent = '';
    if (!arr.length) {
      box.appendChild(emptyLine('아직 없어요. [자주 가는 곳 추가]를 눌러 “집”, “병원”처럼 저장해 두면 다음부터 한 번에 갈 수 있어요.'));
      return;
    }
    arr.forEach(function (f, i) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:10px;align-items:stretch;';
      var dest = { name: f.name, placeName: f.placeName || f.name, addr: f.addr || '', lat: f.lat, lng: f.lng };
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'place-card';
      card.style.flex = '1';
      var badge = document.createElement('div');
      badge.className = 'pc-badge';
      badge.textContent = '⭐';
      var body = document.createElement('div');
      body.className = 'pc-body';
      var nm = document.createElement('div');
      nm.className = 'pc-name';
      nm.textContent = f.name;
      var meta = document.createElement('div');
      meta.className = 'pc-meta';
      var bits = [];
      if (f.placeName && f.placeName !== f.name) bits.push(f.placeName);
      if (f.addr) bits.push(f.addr);
      var from = currentOrigin();
      if (from) bits.push('여기서 ' + fmtDist(hav(from.latlng, dest) * ROAD_FACTOR));
      meta.textContent = bits.join(' · ');
      body.appendChild(nm); body.appendChild(meta);
      var go = document.createElement('span');
      go.className = 'pc-go';
      go.textContent = '여기로';
      card.appendChild(badge); card.appendChild(body); card.appendChild(go);
      card.addEventListener('click', function () { goTo(dest); });

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'fav-del';
      del.setAttribute('aria-label', f.name + ' 지우기');
      del.textContent = '✕';
      del.addEventListener('click', function (e) { e.stopPropagation(); removeFav(i); });

      row.appendChild(card); row.appendChild(del);
      box.appendChild(row);
    });
  }

  function openFavPanel() {
    $('fav-panel').classList.remove('hidden');
    $('fav-results').textContent = '';
    $('fav-name').value = '';
    $('fav-q').value = '';
    $('fav-name').focus();
  }
  function closeFavPanel() {
    $('fav-panel').classList.add('hidden');
    $('fav-results').textContent = '';
  }

  /* ---------------------------------------------------------------- 약도 만들기 */
  function paintMode() {
    var w = $('btn-mode-walk'), t = $('btn-mode-transit');
    if (w) w.setAttribute('aria-pressed', S.mode === 'walk' ? 'true' : 'false');
    if (t) t.setAttribute('aria-pressed', S.mode === 'transit' ? 'true' : 'false');
  }

  async function goTo(dest, opts) {
    if (S.busy) return;
    S.busy = true;
    S.dest = dest;
    var wantMode = (opts && opts.mode) || null;
    var origin = currentOrigin();
    show('route');
    $('dest-name').textContent = dest.name;
    notice('route-notice', '');
    $('steps').textContent = '';
    $('steps').appendChild(emptyLine('가는 길을 그리고 있어요…'));
    $('guidance-main').textContent = '길을 찾는 중…';
    $('guidance-sub').textContent = '';
    $('guidance-arrow').style.transform = '';

    try {
      if (!origin) {
        // 위치를 아직 못 받았으면 한 번 더 시도
        try {
          S.myLoc = await requestGps();
          S.gpsState = 'ok';
          paintOriginChip();
          startWatch();
        } catch (e) { /* 아래에서 안내 */ }
        origin = currentOrigin();
      }
      if (!origin) {
        show('home');
        $('origin-panel').classList.remove('hidden');
        notice('home-notice', '출발하는 곳을 먼저 정해 주세요. 아래에서 출발지를 찾아 눌러 주세요.', { error: true });
        $('q-origin').focus();
        return;
      }

      // 멀면 대중교통, 가까우면 도보를 먼저 보여 줍니다 (위 버튼으로 바꿀 수 있어요)
      var straightM = hav(origin.latlng, { lat: dest.lat, lng: dest.lng });
      S.mode = wantMode || (straightM > 3000 ? 'transit' : 'walk');
      paintMode();
      var pts = await buildPoints(origin, dest, S.mode);
      paintMode();
      S.points = pts;
      S.targetIdx = 1;
      renderSteps();
      drawMap();
      paintTotal();
      updateGuidance(true);
      updateKakaoLink(origin, dest, S.mode);

      var total = pts[pts.length - 1].legFromPrev || 0;
      if (origin.kind === 'gps') startWatch();
    } catch (err) {
      notice('route-notice', '길을 만드는 중에 문제가 생겼어요. 잠시 뒤 다시 해 보세요.', { error: true });
      $('steps').textContent = '';
    } finally {
      S.busy = false;
    }
  }


  /* ---------------------------------------------------------------- 빠른 요약 (실제 도보 경로) */
  /* 현재 위치에서 목적지까지 큰길 위주로 단순하게 걸을 수 있는 길을 받아옵니다.
   * 실패하면 기존 직선 랜드마크 약도로 돌아갑니다. */

  /* 카카오 도보/대중교통 경로 (프록시 경유). 프록시가 없으면 실패하고 OSM으로 넘어갑니다. */
  function routeProxyBase() {
    var cfg = window.EASYMAP_CONFIG || {};
    return String(cfg.routeProxyUrl || '').replace(/\/+$/, '');
  }
  function fetchKakao(path, A, B, originName, destName, extra) {
    var base = routeProxyBase();
    if (!base) return Promise.reject(new Error('no-proxy'));
    var q = '?start_x=' + A.lng.toFixed(6) + '&start_y=' + A.lat.toFixed(6) +
      '&end_x=' + B.lng.toFixed(6) + '&end_y=' + B.lat.toFixed(6) +
      '&s_name=' + encodeURIComponent(originName || '출발') +
      '&e_name=' + encodeURIComponent(destName || '도착') + (extra || '');
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    return fetch(base + path + q, ctl ? { signal: ctl.signal } : undefined).then(function (r) {
      if (timer) clearTimeout(timer);
      if (!r.ok) throw new Error('kakao-route-http-' + r.status);
      return r.json();
    }).catch(function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  function fetchKakaoWalk(A, B, originName, destName) {
    // 부모님용: 최단거리보다 큰길로 단순하게 가는 길을 우선합니다
    return fetchKakao('/walk', A, B, originName, destName, '&route_mode=BROAD_FIRST').then(function (d) {
      if (!d || d.status !== 'OK' || !d.route) throw new Error('kakao-walk-' + (d && d.status));
      var coords = [], steps = [], cum = 0;
      (d.route.legs || []).forEach(function (leg) {
        (leg.steps || []).forEach(function (st) {
          var pr = st.properties || {};
          var pts = ((st.path && st.path.points) || []).map(function (c) {
            return { lat: Number(c[1]), lng: Number(c[0]) };
          });
          pts.forEach(function (pt) {
            var last = coords[coords.length - 1];
            if (!last || hav(last, pt) > 1) coords.push(pt);
          });
          steps.push({
            cum: cum, modifier: '', guidance: pr.guidance || '', name: '',
            distAfter: Number(pr.distance) || 0,
            latlng: pts[0] || null, endLatlng: pts[pts.length - 1] || null
          });
          cum += Number(pr.distance) || 0;
        });
      });
      var distM = Number(d.route.properties && d.route.properties.totalDistance) || cum;
      if (coords.length < 2 || !(distM > 0)) throw new Error('kakao-walk-bad');
      return { coords: coords, distM: distM, steps: steps };
    });
  }

  function fetchKakaoTransit(A, B, originName, destName) {
    return fetchKakao('/transit', A, B, originName, destName, '').then(function (d) {
      if (!d || d.status !== 'OK' || !d.routes || !d.routes.length) {
        throw new Error('kakao-transit-' + (d && d.status));
      }
      // 부모님용: 시간보다 환승이 적은 길을 우선합니다
      var best = null, bestScore = Infinity;
      d.routes.forEach(function (r) {
        var pr = r.properties || {};
        var score = (Number(pr.totalTime) || 0) + (Number(pr.transfers) || 0) * 600;
        if (score < bestScore) { bestScore = score; best = r; }
      });
      var pr = best.properties || {};
      var coords = [];
      var steps = (best.steps || []).map(function (st) {
        var sp = st.properties || {};
        var pts = ((st.path && st.path.points) || []).map(function (c) {
          return { lat: Number(c[1]), lng: Number(c[0]) };
        });
        pts.forEach(function (pt) {
          var last = coords[coords.length - 1];
          if (!last || hav(last, pt) > 1) coords.push(pt);
        });
        return {
          type: sp.type || 'WALKING',
          guidance: sp.guidance || '',
          distance: Number(sp.distance) || 0,
          time: Number(sp.time) || 0,
          stops: (sp.stops || []).map(function (x) { return x.name || ''; }).filter(Boolean),
          vehicles: (sp.vehicles || []).map(function (v) {
            return ((v.type || '') + ' ' + (v.name || '')).trim();
          }).filter(Boolean),
          points: pts
        };
      });
      if (!steps.length || coords.length < 2) throw new Error('kakao-transit-bad');
      return {
        coords: coords,
        distM: Number(pr.totalDistance) || 0,
        timeSec: Number(pr.totalTime) || 0,
        transfers: Number(pr.transfers) || 0,
        fare: Number(pr.fare && (pr.fare.value || pr.fare.min)) || 0,
        steps: steps
      };
    });
  }

  /* 대중교통 빠른 요약: 1 출발 → 타는 곳 → 내리는 곳/환승 → … → 목적지 */
  function buildTransitPoints(origin, dest, troute) {
    var A = origin.latlng, B = { lat: dest.lat, lng: dest.lng };
    var pts = [{
      role: 'start', name: origin.name, kindIcon: '📍',
      kindLabel: '여기서 출발해요', addr: origin.addr || '',
      latlng: A, cumM: 0, legFromPrev: 0, legTimeSec: 0
    }];
    var cum = 0, cumTime = 0;
    troute.steps.forEach(function (st, idx) {
      var isVehicle = st.type === 'BUS' || st.type === 'SUBWAY';
      var startPt = st.points[0] || A;
      var endPt = st.points[st.points.length - 1] || B;
      if (isVehicle) {
        var icon = st.type === 'BUS' ? '🚌' : '🚇';
        var veh = st.vehicles.join(', ') || (st.type === 'BUS' ? '버스' : '지하철');
        var boardName = st.stops[0] || '타는 곳';
        var alightName = st.stops[st.stops.length - 1] || '내리는 곳';
        pts.push({
          role: 'stop', name: boardName, kindIcon: icon,
          kindLabel: veh + ' 타기' + (st.stops.length > 1 ? ' · ' + (st.stops.length - 1) + '정거장' : ''),
          addr: st.guidance || '', latlng: startPt,
          cumM: cum, legFromPrev: 0, legTimeSec: 0
        });
        cum += st.distance; cumTime += st.time;
        pts.push({
          role: 'stop', name: alightName, kindIcon: icon,
          kindLabel: '여기서 내려요',
          addr: '', latlng: endPt,
          cumM: cum, legFromPrev: 0, legTimeSec: st.time
        });
      } else {
        cum += st.distance; cumTime += st.time;
        // 긴 도보 구간은 중간 안내를 하나 넣습니다 (처음/마지막 도보는 타는 곳/목적지가 안내)
        if (st.distance >= 500 && idx > 0 && idx < troute.steps.length - 1) {
          pts.push({
            role: 'stop', name: '걸어가는 길', kindIcon: '🚶',
            kindLabel: st.guidance || '다음 타는 곳까지 걸어가요',
            addr: '', latlng: endPt,
            cumM: cum, legFromPrev: 0, legTimeSec: st.time
          });
        }
      }
    });
    pts.push({
      role: 'end', name: dest.name, kindIcon: '🏠',
      kindLabel: dest.placeName && dest.placeName !== dest.name ? dest.placeName : '도착하는 곳',
      addr: dest.addr || '', latlng: B,
      cumM: Math.max(cum, troute.distM || 0), legFromPrev: 0, legTimeSec: 0
    });
    // 너무 가까운 연속 포인트는 하나로 (탑승 직후 하차 등)
    var kept = [];
    pts.forEach(function (pt) {
      var last = kept[kept.length - 1];
      if (last && pt.role === 'stop' && last.role === 'stop' && hav(last.latlng, pt.latlng) < 40) return;
      kept.push(pt);
    });
    for (var i = 1; i < kept.length; i++) {
      kept[i].legFromPrev = Math.max(0, kept[i].cumM - kept[i - 1].cumM);
      if (!kept[i].legTimeSec && kept[i].legFromPrev > 0 && kept[i].role !== 'end') {
        kept[i].legTimeSec = Math.round(kept[i].legFromPrev / WALK_M_PER_MIN * 60);
      }
    }
    kept.forEach(function (pt, i) {
      var nxt = kept[i + 1], prv = kept[i - 1];
      pt.aimBearing = nxt ? bearing(pt.latlng, nxt.latlng)
        : (prv ? bearing(prv.latlng, pt.latlng) : 0);
    });
    return kept;
  }

  function fetchWalkRoute(A, B) {
    var url = WALK_ROUTE_URL +
      A.lng.toFixed(6) + ',' + A.lat.toFixed(6) + ';' +
      B.lng.toFixed(6) + ',' + B.lat.toFixed(6) +
      '?overview=full&geometries=geojson&steps=true';
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 9000) : null;
    return fetch(url, ctl ? { signal: ctl.signal } : undefined).then(function (r) {
      if (timer) clearTimeout(timer);
      if (!r.ok) throw new Error('route-http-' + r.status);
      return r.json();
    }).then(function (d) {
      if (!d || d.code !== 'Ok' || !d.routes || !d.routes.length) throw new Error('no-route');
      var route = d.routes[0];
      var coords = (route.geometry.coordinates || []).map(function (c) {
        return { lat: Number(c[1]), lng: Number(c[0]) };
      });
      if (coords.length < 2 || !(route.distance > 0)) throw new Error('bad-route');
      var steps = [], cum = 0;
      var rawSteps = (route.legs && route.legs[0] && route.legs[0].steps) || [];
      rawSteps.forEach(function (st) {
        steps.push({
          cum: cum,
          type: (st.maneuver && st.maneuver.type) || '',
          modifier: (st.maneuver && st.maneuver.modifier) || '',
          name: st.name || '',
          distAfter: Number(st.distance) || 0,
          latlng: (st.maneuver && st.maneuver.location)
            ? { lat: Number(st.maneuver.location[1]), lng: Number(st.maneuver.location[0]) } : null
        });
        cum += Number(st.distance) || 0;
      });
      return { coords: coords, distM: Number(route.distance), steps: steps };
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
      throw e;
    });
  }

  function routePointAt(cumM) {
    var coords = S.routeCoords, cums = S.routeCum;
    if (!coords.length) return null;
    if (cumM <= 0) return coords[0];
    var last = coords.length - 1;
    if (cumM >= cums[last]) return coords[last];
    var lo = 0, hi = last;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (cums[mid] < cumM) lo = mid + 1; else hi = mid; }
    var i = Math.max(1, lo);
    var seg = cums[i] - cums[i - 1] || 1;
    return lerp(coords[i - 1], coords[i], (cumM - cums[i - 1]) / seg);
  }

  /* 내 위치가 경로의 어디쯤인지 (누적 거리) */
  function nearestRouteCum(latlng) {
    var coords = S.routeCoords;
    if (!coords.length || !latlng) return 0;
    var cosLat = Math.cos(latlng.lat * Math.PI / 180);
    var best = 0, bestD = Infinity;
    for (var i = 0; i < coords.length; i++) {
      var dx = (coords[i].lng - latlng.lng) * cosLat;
      var dy = coords[i].lat - latlng.lat;
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    return S.routeCum[best] || 0;
  }

  function turnText(modifier) {
    switch (modifier) {
      case 'left': return '여기서 왼쪽으로 꺾어요';
      case 'right': return '여기서 오른쪽으로 꺾어요';
      case 'slight left': return '여기서 살짝 왼쪽으로 가요';
      case 'slight right': return '여기서 살짝 오른쪽으로 가요';
      case 'sharp left': return '여기서 왼쪽으로 크게 꺾어요';
      case 'sharp right': return '여기서 오른쪽으로 크게 꺾어요';
      case 'uturn': return '여기서 뒤돌아요';
      default: return '곧장 가요';
    }
  }
  function turnSharp(modifier) {
    if (modifier === 'left' || modifier === 'right') return 2;
    if (modifier.indexOf('sharp') === 0 || modifier === 'uturn') return 3;
    if (modifier.indexOf('slight') === 0) return 1;
    return 0;
  }

  /* 체크포인트 근처에서 눈에 띄는 건물·간판(랜드마크) 하나를 찾습니다 */
  function landmarkNear(center) {
    if (!kakao.maps.services) return Promise.resolve(null);
    var cats = CATS.filter(function (c) { return c.code !== 'CT1'; });
    return Promise.all(cats.map(function (cat) {
      return categorySearch(cat.code, center, 200).then(function (list) {
        return list.map(function (pl) { return { pl: pl, cat: cat }; });
      });
    })).then(function (groups) {
      var best = null, bestScore = Infinity;
      groups.forEach(function (g) {
        g.forEach(function (item) {
          var pl = item.pl, cat = item.cat;
          var pt = { lat: Number(pl.y), lng: Number(pl.x) };
          var d = hav(center, pt);
          if (d > 170) return;
          if (cat.code === 'HP8' && (SMALL_CLINIC.test(pl.place_name) || /과$/.test(pl.place_name))) return;
          if (NOT_A_BUILDING.test(pl.place_name)) return;
          var score = d + cat.prio * 0.45;
          if (score < bestScore) {
            bestScore = score;
            best = {
              name: pl.place_name, cat: cat,
              addr: pl.road_address_name || pl.address_name || '',
              distM: Math.round(d)
            };
          }
        });
      });
      return best;
    }).catch(function () { return null; });
  }

  /* 실제 도보 경로 위에 1번(출발)부터 목적지까지 번호 포인트를 만듭니다.
   * 카카오 경로에서 방향이 꺾이는 곳·횡단보도를 모두 번호로 만들고,
   * 너무 가까운 것만 하나로 합칩니다. 긴 직선 구간은 중간 번호를 넣습니다. */
  async function buildSummaryPoints(origin, dest, route) {
    var A = origin.latlng, B = { lat: dest.lat, lng: dest.lng };
    var D = route.distM;

    function stepBearing(st) {
      if (st.latlng && st.endLatlng && hav(st.latlng, st.endLatlng) > 5) {
        return bearing(st.latlng, st.endLatlng);
      }
      var from = routePointAt(st.cum);
      var to = routePointAt(Math.min(D, st.cum + Math.max(30, st.distAfter || 0)));
      return (from && to) ? bearing(from, to) : null;
    }
    function angleDiff(a, b) {
      var d = Math.abs(a - b) % 360;
      return d > 180 ? 360 - d : d;
    }

    var cands = [];
    route.steps.forEach(function (st, idx) {
      if (idx === 0 || st.type === 'depart' || st.type === 'arrive') return;
      if (st.cum < 35 || st.cum > D - 35) return;
      var guide = st.guidance || '';
      var crosswalk = /(횡단보도|건너)/.test(guide);
      var turnGuide = /(왼쪽|오른쪽|꺾|회전|진출|진입)/.test(guide);
      var prev = route.steps[idx - 1];
      var b0 = stepBearing(prev), b1 = stepBearing(st);
      var turn = (b0 !== null && b1 !== null) ? angleDiff(b0, b1) : 0;
      var signed = (b0 !== null && b1 !== null) ? ((b1 - b0 + 540) % 360) - 180 : 0;
      var sharp = turnSharp(st.modifier || '');
      if (!crosswalk && !turnGuide && turn < 28 && sharp === 0) return;
      var modifier = st.modifier || '';
      if (!modifier) {
        if (turn >= 55) modifier = signed > 0 ? 'right' : 'left';
        else if (turn >= 28) modifier = signed > 0 ? 'slight right' : 'slight left';
        else modifier = crosswalk ? 'crosswalk' : 'straight';
      }
      var roadMatch = guide.match(/\(([^)]+)\)\s*$/);
      cands.push({
        cum: st.cum, modifier: modifier, road: st.name || (roadMatch ? roadMatch[1] : ''),
        guidance: guide, crosswalk: crosswalk,
        prio: turn + sharp * 35 + (crosswalk ? 45 : 0) + (turnGuide ? 20 : 0)
      });
    });

    // 45m 안에 겹치는 후보는 더 중요한 하나만 남깁니다
    cands.sort(function (x, y) { return x.cum - y.cum; });
    var mids = [];
    cands.forEach(function (c) {
      var last = mids[mids.length - 1];
      if (last && c.cum - last.cum < 45) {
        if (c.prio > last.prio) mids[mids.length - 1] = c;
      } else {
        mids.push(c);
      }
    });

    // 번호 사이가 420m 넘게 벌어지면 직선 중간 번호를 넣습니다
    var filled = [], prevCum = 0;
    mids.concat([{ cum: D, endMark: true }]).forEach(function (m) {
      while (m.cum - prevCum > 420) {
        prevCum += 360;
        if (D - prevCum < 80) break;
        filled.push({ cum: prevCum, modifier: 'straight', road: '', guidance: '', prio: 0 });
      }
      if (!m.endMark) { filled.push(m); prevCum = m.cum; }
    });
    mids = filled;

    // 그래도 너무 많으면 덜 꺾이는 곳부터 뺍니다 (최대 중간 14개)
    while (mids.length > 14) {
      var dropIdx = 0, dropPrio = Infinity;
      mids.forEach(function (m, i) {
        if ((m.prio || 0) < dropPrio) { dropPrio = m.prio || 0; dropIdx = i; }
      });
      mids.splice(dropIdx, 1);
    }
    mids.sort(function (x, y) { return x.cum - y.cum; });

    var pts = [];
    pts.push({
      role: 'start', name: origin.name, kindIcon: '📍',
      kindLabel: '여기서 출발해요', addr: origin.addr || '',
      latlng: A, cumM: 0, legFromPrev: 0,
      aimBearing: bearing(A, routePointAt(Math.min(D, 45)) || B)
    });

    var landmarks = await Promise.all(mids.map(function (m) {
      return landmarkNear(routePointAt(m.cum));
    }));
    for (var k = 0; k < mids.length; k++) {
      var m = mids[k];
      var at = routePointAt(m.cum);
      var lm = landmarks[k];
      var tt;
      if (m.crosswalk) tt = '여기서 횡단보도를 건너요';
      else if (m.modifier && m.modifier !== 'straight') tt = turnText(m.modifier);
      else if (m.guidance && !/^\d+m 이동/.test(m.guidance)) tt = m.guidance;
      else tt = '곧장 가요';
      var name, kindLabel, icon, addr = '';
      if (lm) {
        name = lm.name;
        icon = lm.cat.icon;
        kindLabel = lm.cat.label + ' 근처 · ' + tt;
        addr = lm.addr;
      } else if (m.road) {
        name = m.road;
        icon = '🛣️';
        kindLabel = tt;
      } else {
        name = m.modifier === 'straight' ? '곧장 가는 길' : '갈림길';
        icon = m.modifier === 'straight' ? '⬆️' : '↪️';
        kindLabel = tt;
      }
      pts.push({
        role: 'stop', name: name, kindIcon: icon, kindLabel: kindLabel, addr: addr,
        latlng: at, cumM: m.cum, legFromPrev: 0,
        aimBearing: bearing(at, routePointAt(Math.min(D, m.cum + 45)) || B)
      });
    }

    pts.push({
      role: 'end', name: dest.name, kindIcon: '🏠',
      kindLabel: dest.placeName && dest.placeName !== dest.name ? dest.placeName : '도착하는 곳',
      addr: dest.addr || '', latlng: B, cumM: D, legFromPrev: 0,
      aimBearing: bearing(routePointAt(Math.max(0, D - 45)) || A, B)
    });

    for (var q = 1; q < pts.length; q++) pts[q].legFromPrev = Math.max(0, pts[q].cumM - pts[q - 1].cumM);
    return pts;
  }

  async function buildPoints(origin, dest, mode) {
    var A = origin.latlng, B = { lat: dest.lat, lng: dest.lng };
    var straight = hav(A, B);
    S.routeCoords = []; S.routeCum = []; S.routeDistM = 0; S.routeIsReal = false;
    S.routeSource = ''; S.routeTimeSec = 0; S.routeFare = 0; S.routeTransfers = 0;

    function setRoute(route, source) {
      S.routeCoords = route.coords;
      S.routeCum = [0];
      for (var i = 1; i < route.coords.length; i++) {
        S.routeCum.push(S.routeCum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
      }
      S.routeDistM = route.distM;
      S.routeIsReal = true;
      S.routeSource = source;
    }
    function finish(pts) {
      pts.forEach(function (p, idx) { p.num = idx + 1; });
      return pts;
    }

    if (mode === 'transit') {
      try {
        var troute = await fetchKakaoTransit(A, B, origin.name, dest.name);
        setRoute(troute, 'kakao');
        S.routeTimeSec = troute.timeSec;
        S.routeFare = troute.fare;
        S.routeTransfers = troute.transfers;
        return finish(buildTransitPoints(origin, dest, troute));
      } catch (e) {
        S.mode = 'walk';
        paintMode();
        notice('route-notice', '대중교통 경로를 아직 불러올 수 없어 걸어가는 길로 보여드려요.');
      }
    }

    var pts = null;
    if (straight >= 30) {
      // 카카오 도보 경로 우선, 안 되면 OpenStreetMap
      var route = null, source = '';
      try {
        route = await fetchKakaoWalk(A, B, origin.name, dest.name);
        source = 'kakao';
      } catch (e1) {
        try { route = await fetchWalkRoute(A, B); source = 'osm'; } catch (e2) { route = null; }
      }
      if (route) {
        if (route.distM < straight * 0.75 || route.distM > straight * 2.5 + 800) {
          route = null;
        } else {
          setRoute(route, source);
          pts = await buildSummaryPoints(origin, dest, route);
        }
      }
      if (!pts) {
        S.routeCoords = []; S.routeCum = []; S.routeDistM = 0;
        S.routeIsReal = false; S.routeSource = '';
      }
    }
    if (!pts) {
      pts = await buildPointsFallback(origin, dest);
      S.routeCoords = pts.map(function (p) { return p.latlng; });
      var cum = 0;
      pts.forEach(function (p) { cum += p.legFromPrev || 0; p.cumM = cum; });
      S.routeCum = pts.map(function (p) { return p.cumM; });
      S.routeDistM = cum;
      S.routeSource = 'sketch';
      pts.forEach(function (p, idx) {
        var nxt = pts[idx + 1], prv = pts[idx - 1];
        p.aimBearing = nxt ? bearing(p.latlng, nxt.latlng)
          : (prv ? bearing(prv.latlng, p.latlng) : 0);
      });
    }
    return finish(pts);
  }

  async function buildPointsFallback(origin, dest) {
    var A = origin.latlng, B = { lat: dest.lat, lng: dest.lng };
    var total = hav(A, B);
    var wantStops = total < 320 ? 0 : total < 900 ? 1 : total < 3000 ? 2 : 3;
    var stops = [];

    if (wantStops > 0 && kakao.maps.services) {
      var samples = wantStops >= 2 ? [0.26, 0.5, 0.74] : [0.5];
      var radius = Math.max(450, Math.min(2000, Math.round(total * 0.3)));
      var cands = [];
      var seen = {};
      for (var i = 0; i < samples.length; i++) {
        var c = lerp(A, B, samples[i]);
        for (var k = 0; k < CATS.length; k++) {
          var list = await categorySearch(CATS[k].code, c, radius);
          for (var j = 0; j < list.length; j++) {
            var p = list[j];
            if (seen[p.id]) continue;
            seen[p.id] = 1;
            var pt = { lat: Number(p.y), lng: Number(p.x) };
            var ab = Math.max(1, total);
            var t = (((pt.lat - A.lat) * (B.lat - A.lat) + (pt.lng - A.lng) * (B.lng - A.lng)) / (ab * ab));
            // 위도 보정: 미터 기준으로 계산
            var mPerLat = 111320, mPerLng = 111320 * Math.cos(A.lat * Math.PI / 180);
            var vx = (B.lng - A.lng) * mPerLng, vy = (B.lat - A.lat) * mPerLat;
            var px = (pt.lng - A.lng) * mPerLng, py = (pt.lat - A.lat) * mPerLat;
            var len2 = vx * vx + vy * vy;
            t = len2 > 0 ? (px * vx + py * vy) / len2 : 0;
            var projx = vx * t, projy = vy * t;
            var perp = Math.sqrt(Math.pow(px - projx, 2) + Math.pow(py - projy, 2));
            var maxPerp = Math.min(500, Math.max(220, total * 0.18));
            if (t < 0.18 || t > 0.85 || perp > maxPerp) continue;
            var cat = CATS[k];
            // 동네 작은 의원·동물병원은 길잡이로 삼기 어렵습니다
            if (cat.code === 'HP8' && (SMALL_CLINIC.test(p.place_name) || /과$/.test(p.place_name))) continue;
            if (NOT_A_BUILDING.test(p.place_name)) continue;
            if (hav(A, pt) < 220 || hav(pt, B) < 200) continue;
            cands.push({
              t: t, perp: perp,
              score: perp + cat.prio,
              cat: cat,
              name: p.place_name,
              addr: p.road_address_name || p.address_name || '',
              latlng: pt
            });
          }
        }
      }

      // 진행 구간을 나눠 구간마다 가장 좋은 랜드마크 하나 (같은 종류는 되도록 피함)
      var bands = Math.min(wantStops, 3);
      var lo = 0.18, hi = 0.85;
      var usedNames = {}, usedCats = {};
      for (var b = 0; b < bands; b++) {
        var bl = lo + (hi - lo) * (b / bands);
        var bh = lo + (hi - lo) * ((b + 1) / bands);
        var best = null, bestScore = Infinity;
        for (var m = 0; m < cands.length; m++) {
          var cd = cands[m];
          if (cd.t < bl || cd.t >= bh || usedNames[cd.name + '@' + cd.t]) continue;
          var sc = cd.score + (usedCats[cd.cat.code] ? 320 : 0);
          if (sc < bestScore) { bestScore = sc; best = cd; }
        }
        if (best) {
          usedNames[best.name + '@' + best.t] = 1;
          usedCats[best.cat.code] = 1;
          stops.push(best);
        }
      }
      stops.sort(function (x, y) { return x.t - y.t; });

      // 너무 가까운 랜드마크는 하나로
      var kept = [];
      for (var n = 0; n < stops.length; n++) {
        if (!kept.length || hav(kept[kept.length - 1].latlng, stops[n].latlng) > 120) kept.push(stops[n]);
      }
      stops = kept.slice(0, 3);
    }

    var pts = [];
    pts.push({ role: 'start', name: origin.name, kindIcon: '📍', kindLabel: '여기서 출발해요', addr: origin.addr || '', latlng: A, legFromPrev: 0 });
    stops.forEach(function (s, idx) {
      pts.push({
        role: 'stop', name: s.name, kindIcon: s.cat.icon, kindLabel: s.cat.label + ' · 큰 길잡이 ' + (idx + 1),
        addr: s.addr, latlng: s.latlng, legFromPrev: 0
      });
    });
    pts.push({ role: 'end', name: dest.name, kindIcon: '🏠', kindLabel: dest.placeName && dest.placeName !== dest.name ? dest.placeName : '도착하는 곳', addr: dest.addr || '', latlng: B, legFromPrev: 0 });

    for (var q = 1; q < pts.length; q++) {
      pts[q].legFromPrev = hav(pts[q - 1].latlng, pts[q].latlng) * ROAD_FACTOR;
    }
    return pts;
  }

  /* ---------------------------------------------------------------- 걸음 목록 */
  function renderSteps() {
    var box = $('steps');
    box.textContent = '';
    var pts = S.points;
    if (!pts.length) return;

    pts.forEach(function (p, i) {
      var step = document.createElement('div');
      step.className = 'step';

      var rail = document.createElement('div');
      rail.className = 'step-rail';
      var dot = document.createElement('div');
      dot.className = 'step-dot ' + (p.role === 'start' ? 'start' : p.role === 'end' ? 'end' : '');
      dot.textContent = String(p.num || i + 1);
      dot.setAttribute('data-step-dot', String(i));
      rail.appendChild(dot);
      if (i < pts.length - 1) {
        var line = document.createElement('div');
        line.className = 'rail-line';
        rail.appendChild(line);
      }
      step.appendChild(rail);

      var card = document.createElement('div');
      card.className = 'step-card';

      var top = document.createElement('div');
      top.className = 'step-top';
      var nm = document.createElement('div');
      nm.className = 'step-name';
      nm.textContent = p.name;
      var dist = document.createElement('div');
      dist.className = 'step-dist';
      dist.textContent = i === 0 ? '출발' : p.legFromPrev < 30 ? '바로 앞'
        : fmtDist(p.legFromPrev) + ' · ' + (p.legTimeSec ? Math.max(1, Math.round(p.legTimeSec / 60)) + '분' : fmtMin(p.legFromPrev));
      top.appendChild(nm); top.appendChild(dist);

      var kind = document.createElement('div');
      kind.className = 'step-kind';
      kind.textContent = p.kindIcon + ' ' + p.kindLabel;

      card.appendChild(top);
      card.appendChild(kind);
      if (p.addr) {
        var addr = document.createElement('div');
        addr.className = 'step-addr';
        addr.textContent = p.addr;
        card.appendChild(addr);
      }

      var cam = document.createElement('button');
      cam.type = 'button';
      cam.className = 'cam-btn';
      cam.textContent = '📷 ' + (p.num || i + 1) + '번 사진 보기';
      cam.setAttribute('aria-label', (p.num || i + 1) + '번 ' + p.name + ' 실제 모습 보기');
      cam.addEventListener('click', function () { openRoadview(p); });
      card.appendChild(cam);

      step.appendChild(card);
      box.appendChild(step);
    });
  }

  /* ---------------------------------------------------------------- 지도 */
  function ensureMap() {
    var el = $('map');
    if (!S.map) {
      S.map = new kakao.maps.Map(el, {
        center: KL(S.dest ? { lat: S.dest.lat, lng: S.dest.lng } : { lat: 37.5665, lng: 126.9780 }),
        level: 5
      });
      S.map.setZoomable(true);
      S.map.setDraggable(true);
    } else {
      S.map.relayout();
    }
    return S.map;
  }

  function clearMapShapes() {
    S.overlays.forEach(function (o) { o.setMap(null); });
    S.lines.forEach(function (l) { l.setMap(null); });
    S.overlays = [];
    S.lines = [];
    S.meOverlay = null;
    S.meLabelOverlay = null;
    S.meRotEl = null;
  }

  /* 현재 내 위치 + 바라보는 방향 부채꼴 */
  function makeMeOverlay(latlng) {
    var wrap = document.createElement('div');
    wrap.className = 'me-wrap';
    var rot = document.createElement('div');
    rot.className = 'me-rot';
    rot.style.transform = 'rotate(' + Math.round(S.heading || 0) + 'deg)';
    var cone = document.createElement('div');
    cone.className = 'me-cone';
    if (!(S.compassOn && typeof S.heading === 'number')) rot.style.visibility = 'hidden';
    rot.appendChild(cone);
    // 내가 바라보는 방향 화살표 (나침반 방향으로 함께 돕니다)
    var arrow = document.createElement('div');
    arrow.className = 'me-arrow';
    arrow.innerHTML = '<svg viewBox="0 0 40 44" aria-hidden="true">' +
      '<path d="M20 2 L36 40 L20 30 L4 40 Z" fill="#0b57d0" stroke="#ffffff" stroke-width="3" stroke-linejoin="round"/></svg>';
    rot.appendChild(arrow);
    var dot = document.createElement('div');
    dot.className = 'me-dot';
    var ring = document.createElement('div');
    ring.className = 'me-ring';
    wrap.appendChild(rot);
    wrap.appendChild(ring);
    wrap.appendChild(dot);
    S.meRotEl = rot;
    return new kakao.maps.CustomOverlay({
      position: KL(latlng), content: wrap, xAnchor: 0.5, yAnchor: 0.5, zIndex: 5
    });
  }

  function overlayLabel(text, cls, latlng, idx) {
    var d = document.createElement('button');
    d.type = 'button';
    d.className = 'mk ' + cls;
    d.textContent = text;
    if (idx !== undefined) {
      d.setAttribute('data-mk', String(idx));
      var pt = S.points[idx];
      if (pt) {
        d.setAttribute('aria-label', pt.num + '번 ' + pt.name + ' 사진 보기');
        d.title = pt.num + '번 사진 보기';
        d.addEventListener('click', function (e) {
          e.stopPropagation();
          openRoadview(pt);
        });
      }
    }
    return new kakao.maps.CustomOverlay({
      position: KL(latlng), content: d, xAnchor: 0.5, yAnchor: 0.5, zIndex: 4, clickable: true
    });
  }

  function drawMap() {
    if (!S.map && !document.getElementById('map')) return;
    var map = ensureMap();
    clearMapShapes();
    var path = (S.routeCoords.length > 1 ? S.routeCoords : S.points.map(function (p) { return p.latlng; }))
      .map(function (p) { return KL(p); });
    if (path.length < 2) return;

    var casing = new kakao.maps.Polyline({
      path: path, strokeWeight: 18, strokeColor: '#ffffff', strokeOpacity: 1, strokeStyle: 'solid'
    });
    var main = new kakao.maps.Polyline({
      path: path, strokeWeight: 11, strokeColor: '#0b57d0', strokeOpacity: 1, strokeStyle: 'solid'
    });
    casing.setMap(map);
    main.setMap(map);
    S.lines.push(casing, main);

    S.points.forEach(function (p, i) {
      var isMe = i === 0 && p.role === 'start' && p.name === ME_LABEL && S.myLoc;
      if (isMe && S.myLoc) {
        S.meOverlay = makeMeOverlay(S.myLoc);
        S.meOverlay.setMap(map);
        S.overlays.push(S.meOverlay);

        var lab = document.createElement('button');
        lab.type = 'button';
        lab.className = 'mk below start';
        lab.textContent = '1 · ' + ME_LABEL;
        lab.setAttribute('aria-label', '1번 현재 내 위치 사진 보기');
        (function (pt) {
          lab.addEventListener('click', function (e) { e.stopPropagation(); openRoadview(pt); });
        })(p);
        S.meLabelOverlay = new kakao.maps.CustomOverlay({
          position: KL(S.myLoc), content: lab, xAnchor: 0.5, yAnchor: 0, zIndex: 3, clickable: true
        });
        S.meLabelOverlay.setMap(map);
        S.overlays.push(S.meLabelOverlay);
        return;
      }
      var text = p.role === 'start' ? p.num + ' 출발'
        : p.role === 'end' ? p.num + ' 도착' : String(p.num);
      var cls = p.role === 'start' ? 'start' : p.role === 'end' ? 'end' : 'stop';
      var ov = overlayLabel(text, cls, p.latlng, i);
      ov.setMap(map);
      S.overlays.push(ov);
    });

    var bounds = new kakao.maps.LatLngBounds();
    S.points.forEach(function (p) { bounds.extend(KL(p.latlng)); });
    S.routeCoords.forEach(function (c) { bounds.extend(KL(c)); });
    map.setBounds(bounds, 36, 36, 44, 36);
  }

  /* ---------------------------------------------------------------- 안내 문장 */
  function shortName(name) {
    if (!name) return '';
    var n = name.replace(/\([^)]*\)/g, '').trim();
    if (n.length > 15) n = n.slice(0, 14) + '…';
    return n;
  }

  function relName(rel) {
    rel = ((rel % 360) + 360) % 360;
    if (rel < 22 || rel >= 338) return '바로 앞';
    if (rel < 70) return '오른쪽 앞';
    if (rel < 115) return '오른쪽';
    if (rel < 165) return '오른쪽 뒤';
    if (rel < 200) return '뒤쪽';
    if (rel < 245) return '왼쪽 뒤';
    if (rel < 295) return '왼쪽';
    return '왼쪽 앞';
  }

  function paintTotal() {
    var el = $('route-total');
    if (!el) return;
    var sum = S.routeDistM || 0;
    if (!sum) S.points.forEach(function (p) { sum += p.legFromPrev || 0; });
    if (!sum) { el.textContent = ''; return; }
    if (S.mode === 'transit' && S.routeSource === 'kakao') {
      el.textContent = '모두 약 ' + fmtDist(sum) + ' · ' +
        Math.max(1, Math.round(S.routeTimeSec / 60)) + '분' +
        (S.routeTransfers ? ' · 환승 ' + S.routeTransfers + '번' : ' · 환승 없음') +
        (S.routeFare ? ' · 요금 ' + S.routeFare.toLocaleString('ko-KR') + '원' : '');
      return;
    }
    el.textContent = '모두 약 ' + fmtDist(sum) + ' · 걸어서 ' + fmtMin(sum) +
      (S.routeIsReal ? ' · 큰길 우선' : '');
  }

  function updateGuidance(force) {
    if (!S.points.length) return;
    var idx = Math.min(S.targetIdx, S.points.length - 1);
    var target = S.points[idx];
    var me = S.points[0].latlng;

    if (S.points[0].role === 'start' && S.points[0].name === ME_LABEL && S.myLoc) {
      me = S.myLoc;
      S.points[0].latlng = S.myLoc;
    }

    var isGpsStart = S.points[0].role === 'start' && S.points[0].name === ME_LABEL;
    var d;
    if (S.routeIsReal && isGpsStart && S.myLoc) {
      // 실제 경로를 따라 남은 거리
      d = Math.max(0, (target.cumM || 0) - nearestRouteCum(S.myLoc));
    } else if (S.routeIsReal) {
      d = target.cumM || 0;
    } else {
      d = hav(me, target.latlng) * ROAD_FACTOR;
    }
    var next = S.points[idx + 1];

    // 가까워지면 다음 번호 안내로 넘어감
    if (isGpsStart) {
      if (d < 60 && idx < S.points.length - 1) {
        S.targetIdx = idx + 1;
        return updateGuidance(true);
      }
    }

    var mainEl = $('guidance-main');
    var subEl = $('guidance-sub');
    var arrowEl = $('guidance-arrow');

    var brg = bearing(me, target.latlng);
    var headingOn = S.compassOn && typeof S.heading === 'number';
    var dirTxt = headingOn ? relName(brg - S.heading) : dirName(brg);

    if (target.role === 'end' && d < 60) {
      mainEl.textContent = '도착했어요!';
      subEl.textContent = target.name;
    } else {
      mainEl.textContent = target.num + '번 ' + shortName(target.name) + '까지 ' + fmtDist(d);
      var sub = '약 ' + fmtMin(d) + ' · ' + dirTxt;
      if (next) sub += ' · 지나면 ' + next.num + '번 ' + shortName(next.name);
      subEl.textContent = sub;
    }

    var deg = brg - (headingOn ? S.heading : 0);
    arrowEl.style.transform = 'rotate(' + Math.round(deg) + 'deg)';

    // 목록에서 지금 안내 중인 곳 강조
    Array.prototype.forEach.call(document.querySelectorAll('[data-step-dot]'), function (el) {
      var i = Number(el.getAttribute('data-step-dot'));
      el.style.boxShadow = i === S.targetIdx ? '0 0 0 5px #ffd54f' : '';
    });
  }

  /* 카카오맵 '지도 바로가기' 링크
   * by/walk/from/.../to/... 형식이면 앱 없이 웹에서 도보 길찾기 화면이
   * 출발지·도착지가 이미 채워진 채로 열립니다. (2026-12-16 확인)
   * 출발지가 GPS(현재 내 위치)여도 좌표를 반드시 넣습니다. */
  function kakaoPlaceName(name, fallback) {
    var n = String(name || '').replace(/[\r\n\t]+/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (!n) n = fallback;
    return n.length > 40 ? n.slice(0, 40) : n;
  }

  function updateKakaoLink(origin, dest, mode) {
    var a = $('btn-kakaomap');
    if (!a || !dest) return;
    var from = (origin && origin.latlng) || S.myLoc || null;
    var to = encodeURIComponent(kakaoPlaceName(dest.placeName || dest.name, '도착지')) +
      ',' + Number(dest.lat).toFixed(6) + ',' + Number(dest.lng).toFixed(6);

    if (from) {
      var oName = encodeURIComponent(kakaoPlaceName((origin && origin.name) || ME_LABEL, ME_LABEL));
      a.href = 'https://map.kakao.com/link/by/' + (mode === 'transit' ? 'traffic' : 'walk') + '/from/' + oName +
        ',' + Number(from.lat).toFixed(6) + ',' + Number(from.lng).toFixed(6) +
        '/to/' + to;
    } else {
      a.href = 'https://map.kakao.com/link/to/' + to;
    }
    a.textContent = '🗺️ 앱 설치 없이 카카오맵 보기';
  }

  /* ---------------------------------------------------------------- 로드뷰 */
  /* 빠른 요약 번호 버튼: 누르면 그 번호 자리 사진으로 바로 이동합니다 */
  function renderRvNums() {
    var box = $('rv-nums');
    if (!box) return;
    box.textContent = '';
    // 번호는 한 번에 5개만 크게 보이고, 나머지는 옆으로 밀어 봅니다
    box.classList.toggle('few', S.points.length <= 5);
    var guide = document.querySelector('.rv-guide');
    if (guide) guide.innerHTML = S.points.length > 5
      ? '아래 <b>번호</b>를 누르세요 · <b>옆으로 밀면</b> 다음 번호가 나와요'
      : '아래 <b>번호</b>를 누르면 그 자리 사진으로 바로 이동해요';
    S.points.forEach(function (pt, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'rv-num-btn' + (pt.role === 'end' ? ' end' : '');
      b.setAttribute('data-rv-num', String(i));
      b.setAttribute('aria-label', pt.num + '번 ' + pt.name + ' 사진 보기');
      var n = document.createElement('span');
      n.textContent = String(pt.num);
      b.appendChild(n);
      var lab = pt.role === 'start' ? '출발' : pt.role === 'end' ? '도착' : '';
      if (lab) {
        var sm = document.createElement('small');
        sm.textContent = lab;
        b.appendChild(sm);
      }
      b.addEventListener('click', function () { rvGoSummary(i); });
      box.appendChild(b);
    });
  }

  function rvDestName() {
    return (S.dest && (S.dest.name || S.dest.placeName)) || '도착지';
  }

  function rvOriginName() {
    if (S.points.length && S.points[0].role === 'start') {
      return shortName(S.points[0].name) || ME_LABEL;
    }
    return ME_LABEL;
  }

  function paintRvBar() {
    var nav = $('rv-nav'), txt = $('rv-prog-text'), sub = $('rv-prog-sub'), fill = $('rv-bar-fill');
    var arr = $('rv-arrive');
    if (!nav) return;
    var n = S.points.length;
    if (!n) { nav.classList.add('hidden'); return; }
    nav.classList.remove('hidden');
    var i = Math.max(0, Math.min(n - 1, S.rvIdx));
    var pt = S.points[i];
    txt.textContent = pt.num + '번 · ' + shortName(pt.name);
    if (sub) {
      var remain = Math.max(0, (S.routeDistM || 0) - (pt.cumM || 0));
      sub.textContent = pt.role === 'end'
        ? '마지막 번호예요 · 목적지 도착'
        : '목적지까지 약 ' + fmtDist(remain) + ' · ' + (pt.kindLabel || '');
    }
    if (fill) fill.style.width = Math.round(((i + 1) / n) * 100) + '%';
    if (arr) arr.classList.toggle('hidden', !(S.rvArrived && pt.role === 'end'));
    Array.prototype.forEach.call(document.querySelectorAll('[data-rv-num]'), function (el) {
      el.classList.toggle('active', Number(el.getAttribute('data-rv-num')) === i);
    });
  }

  function rvFlash(text, ms) {
    rvMessage(text);
    clearTimeout(rvFlash.t);
    rvFlash.t = setTimeout(function () { rvMessage(''); }, ms || 1500);
  }

  /* 카메라를 지정한 방위각(0=북쪽, 시계방향)으로 돌립니다.
   * 파노라마가 아직 불러오는 중에 setViewpoint를 부르면 무시되기 때문에
   * (2026-12-16 확인) 실제로 시점이 맞을 때까지 잠깐 동안 다시 맞춥니다. */
  function aimAt(deg) {
    if (!S.rv) return;
    S.rvAimTarget = Math.round((((Number(deg) || 0) % 360) + 360) % 360);
    aimLoop(S.rvAimTarget, 20);
  }

  function aimLoop(pan, maxTries) {
    if (!S.rv || typeof pan !== 'number') return;
    clearInterval(S.rvAimTimer);
    var tries = 0;
    var attempt = function () {
      if (!S.rv) { clearInterval(S.rvAimTimer); return; }
      tries++;
      var v = null;
      try { v = S.rv.getViewpoint(); } catch (e) { }
      var diff = 360;
      if (v && typeof v.pan === 'number') {
        diff = ((v.pan - pan) % 360 + 360) % 360;
        if (diff > 180) diff = 360 - diff;
      }
      if (diff <= 2.5) { clearInterval(S.rvAimTimer); return; }   // 이미 목적지 방향
      try { S.rv.setViewpoint({ pan: pan, tilt: 0, zoom: 0 }); } catch (e) { }
      if (tries >= maxTries) clearInterval(S.rvAimTimer);
    };
    attempt();
    S.rvAimTimer = setInterval(attempt, 250);
  }

  /* 파노라마가 (늦게) 바뀌면 그때 다시 진행 방향으로 맞춥니다 */
  function bindRvAim() {
    if (!S.rv || S.rvAimBound) return;
    S.rvAimBound = true;
    var again = function () {
      if (typeof S.rvAimTarget !== 'number') return;
      setTimeout(function () { aimLoop(S.rvAimTarget, 16); }, 120);
    };
    try {
      kakao.maps.event.addListener(S.rv, 'panoid_changed', again);
      kakao.maps.event.addListener(S.rv, 'init', again);
    } catch (e) { }
  }

  /* 번호 자리로 이동: 그 지점 로드뷰를 열고, 다음 번호 쪽(진행 방향)을 바라봅니다.
   * 사진은 손가락으로 끌면 자유롭게 둘러볼 수 있습니다. */
  function rvGoSummary(idx, opts) {
    if (!S.rv || !S.points.length) return;
    var n = S.points.length;
    idx = Math.max(0, Math.min(n - 1, idx));
    if (S.rvNavBusy && !(opts && opts.force)) return;
    S.rvNavBusy = true;
    clearTimeout(rvGoSummary.guard);
    rvGoSummary.guard = setTimeout(function () { S.rvNavBusy = false; }, 6000);
    S.rvIdx = idx;
    S.rvArrived = idx >= n - 1;
    rvMessage('실제 사진을 불러오는 중…');
    paintRvBar();
    var pt = S.points[idx];
    var shown = function () {
      S.rvNavBusy = false;
      aimAt(typeof pt.aimBearing === 'number' ? pt.aimBearing : 0);
    };
    loadNearestPano(pt.latlng, 70, function (id) {
      if (id) { shown(); return; }
      loadNearestPano(pt.latlng, 190, function (id2) {
        if (id2) { shown(); return; }
        S.rvNavBusy = false;
        rvMessage(pt.num + '번 근처에는 로드뷰 사진이 없어요.\n아래 다른 번호를 눌러 보세요.');
      });
    });
  }

  function openRoadview(p) {
    var pos = p && p.latlng ? p.latlng : (S.myLoc || (S.points[0] && S.points[0].latlng));
    if (!pos) {
      notice('route-notice', '로드뷰로 볼 위치를 아직 몰라요.', { error: true });
      return;
    }
    S.rvPoint = pos;
    var idx = 0;
    if (p && typeof p.num === 'number') idx = p.num - 1;
    else if (S.points.length) {
      var bestD = Infinity;
      S.points.forEach(function (pt, i) {
        var d = hav(pos, pt.latlng);
        if (d < bestD) { bestD = d; idx = i; }
      });
    }
    S.rvIdx = Math.max(0, Math.min(S.points.length - 1, idx));
    S.rvArrived = false;
    S.rvNavBusy = false;
    $('rv-title').textContent = rvDestName() + ' 가는 길';
    show('roadview');
    rvMessage('실제 사진을 불러오는 중…');
    renderRvNums();
    paintRvBar();

    requestAnimationFrame(function () {
      setTimeout(function () {
        try {
          var cont = $('roadview');
          if (!S.rv) {
            S.rv = new kakao.maps.Roadview(cont);
            S.rvClient = new kakao.maps.RoadviewClient();
            bindRvAim();
          } else {
            S.rv.relayout();
          }
          rvGoSummary(S.rvIdx, { force: true });
        } catch (e) {
          rvMessage('로드뷰를 열 수 없어요. 잠시 뒤 다시 해 보세요.');
        }
      }, 60);
    });
  }

  function loadNearestPano(pos, radius, cb) {
    S.rvClient.getNearestPanoId(KL(pos), radius, function (panoId) {
      if (panoId) {
        try {
          S.rv.setPanoId(panoId, KL(pos));
          S.rv.relayout();
          rvMessage('');
        } catch (e) {
          rvMessage('사진을 띄우지 못했어요.');
        }
      }
      cb(panoId || null);
    });
  }

  function rvMessage(text) {
    var el = $('rv-msg');
    if (!text) { el.classList.add('hidden'); return; }
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function openRoadviewHere() {
    // 1번(출발) 사진부터 보여 줍니다. 이후는 번호로 이동합니다.
    openRoadview(S.points[0] || null);
  }

  /* ---------------------------------------------------------------- 이벤트 */
  function bind() {
    on($('btn-search'), 'click', doHomeSearch);
    on($('q'), 'keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doHomeSearch(); } });

    on($('btn-origin'), 'click', function () {
      var panel = $('origin-panel');
      panel.classList.toggle('hidden');
      if (!panel.classList.contains('hidden')) $('q-origin').focus();
    });
    on($('btn-origin-search'), 'click', doOriginSearch);
    on($('q-origin'), 'keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doOriginSearch(); } });
    on($('btn-origin-gps'), 'click', function () {
      S.originPlace = null;
      paintOriginChip();
      notice('home-notice', '');
      $('origin-panel').classList.add('hidden');
      $('origin-results').textContent = '';
      if (!S.myLoc) {
        notice('home-notice', '현재 내 위치를 다시 확인하고 있어요…');
        requestGps().then(gpsOk).catch(gpsFail);
      } else {
        startWatch();
      }
    });

    on($('btn-fav-add'), 'click', openFavPanel);
    on($('btn-fav-cancel'), 'click', closeFavPanel);
    on($('btn-fav-search'), 'click', doFavSearch);
    on($('fav-q'), 'keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); doFavSearch(); } });
    on($('fav-name'), 'keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); $('fav-q').focus(); } });

    on($('btn-compass'), 'click', function () {
      if (!S.compassOn) S.compassUserOff = false;
      enableCompass();
    });
    on($('btn-gps-allow'), 'click', retryGps);
    on($('btn-gps-manual'), 'click', openOriginPanel);

    on($('btn-home'), 'click', function () { show('home'); renderFavs(); });
    on($('btn-mode-walk'), 'click', function () { if (S.dest && S.mode !== 'walk') goTo(S.dest, { mode: 'walk' }); });
    on($('btn-mode-transit'), 'click', function () { if (S.dest && S.mode !== 'transit') goTo(S.dest, { mode: 'transit' }); });
    on($('btn-roadview'), 'click', openRoadviewHere);
    on($('btn-rv-back'), 'click', function () { show('route'); relayoutMapSoon(); });
    on($('btn-rv-back2'), 'click', function () { show('route'); relayoutMapSoon(); });

    if (window.DeviceOrientationEvent) {
      // 나침반은 사용자가 [🧭 나침반 켜기]를 눌렀을 때만 켭니다 (권한 동의).
      paintCompass();
    }
    window.addEventListener('resize', function () {
      if (S.map) S.map.relayout();
      if (S.rv) try { S.rv.relayout(); } catch (e) { }
    });
  }

  function relayoutMapSoon() {
    setTimeout(function () {
      if (S.map) { S.map.relayout(); if (S.points.length) drawMap(); }
    }, 80);
  }

  /* ---------------------------------------------------------------- 나침반 */
  var headingRaf = 0;

  function paintCompass() {
    var b = $('btn-compass');
    if (!b) return;
    b.setAttribute('aria-pressed', S.compassOn ? 'true' : 'false');
    b.textContent = S.compassOn ? '🧭 방향 화살표 켜짐' : '🧭 나침반 켜기';
  }

  function compassSupported() { return typeof DeviceOrientationEvent !== 'undefined'; }

  function enableCompass(opts) {
    var auto = !!(opts && opts.auto);
    if (S.compassOn) {
      if (!auto) { S.compassUserOff = true; disableCompass(); }
      return;
    }
    if (auto && S.compassUserOff) return;
    if (!compassSupported()) {
      if (!auto) notice('route-notice', '이 브라우저에서는 나침반을 쓸 수 없어요. 약도와 로드뷰는 그대로 쓸 수 있어요.');
      return;
    }

    var start = function () {
      S.compassOn = true;
      paintCompass();
      notice('route-notice', '');
      window.addEventListener('deviceorientationabsolute', onOrientation, true);
      window.addEventListener('deviceorientation', onOrientation, true);
      if (S.meRotEl) S.meRotEl.style.visibility = 'visible';
      updateGuidance();
      setTimeout(function () {
        if (S.heading === null && S.compassOn) {
          disableCompass();
          if (!auto) notice('route-notice', '이 기기에서는 방향(나침반) 값을 받을 수 없어요. 실내에서는 잘 잡히지 않을 수 있어요. 지도와 약도는 그대로 쓰실 수 있어요.');
        }
      }, 3000);
    };

    // 아이폰(iOS 13+ Safari): 사용자가 버튼을 누를 때만 권한을 물어볼 수 있어요.
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then(function (res) {
        if (res === 'granted') start();
        else if (!auto) notice('route-notice', '나침반 사용을 허용하지 않았어요. 괜찮아요 — 지도와 약도만으로도 길을 찾을 수 있어요. 허용하려면 [🧭 나침반 켜기]를 다시 눌러 주세요.');
      }).catch(function () {
        if (!auto) notice('route-notice', '나침반을 켜려면 [🧭 나침반 켜기] 버튼을 한 번 더 눌러 주세요.');
      });
    } else {
      start();
    }
  }

  function disableCompass() {
    S.compassOn = false;
    S.heading = null;
    S.absHeading = false;
    paintCompass();
    window.removeEventListener('deviceorientationabsolute', onOrientation, true);
    window.removeEventListener('deviceorientation', onOrientation, true);
    if (S.meRotEl) S.meRotEl.style.visibility = 'hidden';
    updateGuidance();
  }

  /* 나침반 자동 켜기: 안드로이드는 바로, 아이폰은 권한 규칙상 첫 터치 때 켭니다.
   * 사용자가 직접 끈 뒤에는 자동으로 다시 켜지 않습니다. */
  function autoCompass() {
    if (S.compassOn || S.compassUserOff || S.autoCompassTried) return;
    if (!compassSupported()) return;
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      var once = function () {
        if (S.autoCompassTried) return;
        S.autoCompassTried = true;
        document.removeEventListener('pointerdown', once, true);
        document.removeEventListener('touchend', once, true);
        enableCompass({ auto: true });
      };
      document.addEventListener('pointerdown', once, true);
      document.addEventListener('touchend', once, true);
    } else {
      S.autoCompassTried = true;
      enableCompass({ auto: true });
    }
  }

  function onOrientation(e) {
    var h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading) && e.webkitCompassHeading >= 0) {
      h = e.webkitCompassHeading;                      // 아이폰: 이미 북쪽 기준으로 보정된 값
    } else if (typeof e.alpha === 'number' && !isNaN(e.alpha)) {
      if (e.type === 'deviceorientationabsolute' || e.absolute === true) S.absHeading = true;
      if (e.type === 'deviceorientation' && S.absHeading) return;   // 상대값이 끼어들지 않게
      var turn = (screen.orientation && typeof screen.orientation.angle === 'number')
        ? screen.orientation.angle : (typeof window.orientation === 'number' ? window.orientation : 0);
      h = (360 - e.alpha + turn + 720) % 360;          // 안드로이드: 알파 → 나침반 방위
    }
    if (h === null) return;
    S.heading = h;
    if (S.meRotEl) S.meRotEl.style.transform = 'rotate(' + Math.round(h) + 'deg)';
    if (!headingRaf) {
      headingRaf = requestAnimationFrame(function () {
        headingRaf = 0;
        if (!$('screen-route').classList.contains('hidden')) updateGuidance();
      });
    }
  }

  /* ---------------------------------------------------------------- 시작 */
  function loadKakao() {
    return new Promise(function (resolve, reject) {
      var cfg = window.EASYMAP_CONFIG || {};
      var key = cfg.kakaoKey;
      if (!key) { reject(new Error('no-key')); return; }
      if (window.kakao && window.kakao.maps) { resolve(); return; }
      var done = false;
      var s = document.createElement('script');
      s.async = true;
      s.src = 'https://dapi.kakao.com/v2/maps/sdk.js?appkey=' + encodeURIComponent(key) + '&libraries=services&autoload=false';
      s.onload = function () { if (done) return; done = true; resolve(); };
      s.onerror = function () { if (done) return; done = true; reject(new Error('sdk-load-failed')); };
      document.head.appendChild(s);
      setTimeout(function () {
        if (done) return;
        done = true;
        if (window.kakao && window.kakao.maps) resolve();
        else reject(new Error('sdk-timeout'));
      }, 12000);
    });
  }

  function sdkFail(err) {
    notice('home-notice',
      '지도(카카오맵)를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요. 계속 안 되면 지도 열쇠(카카오 JavaScript 키)가 이 사이트 주소에 등록되어 있는지 확인해야 해요.',
      { error: true, actions: [{ label: '🔄 다시 시도', fn: function () { location.reload(); } }] });
    var el = $('home-notice');
    if (el) {
      var small = document.createElement('div');
      small.style.cssText = 'margin-top:8px;font-size:14px;font-weight:600;opacity:.75';
      small.textContent = '진단: ' + ((err && err.message) || 'sdk-error');
      el.appendChild(small);
    }
  }

  /* 뮤즈·피클이 만든 링크로 바로 열기: ?to=목적지&from=출발지&mode=walk|transit
     좌표를 알면 ?to=이름&lat=위도&lng=경도 로 정확히 지정할 수 있습니다 */
  function openDeepLink() {
    var params;
    try { params = new URLSearchParams(location.search); } catch (e) { return; }
    var to = (params.get('to') || params.get('dest') || '').trim();
    if (!to) return;
    var from = (params.get('from') || '').trim();
    var mode = params.get('mode') === 'transit' ? 'transit' : params.get('mode') === 'walk' ? 'walk' : null;
    var lat = parseFloat(params.get('lat')), lng = parseFloat(params.get('lng'));
    var goDest = function () {
      if (isFinite(lat) && isFinite(lng)) {
        goTo({ name: to, placeName: to, addr: '', lat: lat, lng: lng }, mode ? { mode: mode } : null);
        return;
      }
      $('q').value = to;
      keywordSearch(to, function (list) {
        if (!list.length) { doHomeSearch(); return; }
        var exact = list.filter(function (p) { return p.place_name === to; });
        if (exact.length === 1 || list.length === 1) {
          goTo(placeToDest(exact[0] || list[0]), mode ? { mode: mode } : null);
        } else {
          renderHomeResults(list);
          notice('home-notice', '“' + to + '” 중 어디로 갈까요? 아래에서 골라 주세요.');
        }
      });
    };
    if (from) {
      keywordSearch(from, function (list) {
        if (list.length) {
          var d = placeToDest(list[0]);
          S.originPlace = { name: d.placeName, addr: d.addr, lat: d.lat, lng: d.lng };
          paintOriginChip(); renderGpsCard();
        }
        goDest();
      });
    } else {
      goDest();
    }
  }

  function boot() {
    bind();
    autoCompass();
    renderFavs();
    paintOriginChip();
    renderGpsCard();

    loadKakao().then(function () {
      if (!window.kakao || !kakao.maps) throw new Error('kakao-missing');
      if (kakao.maps.load) {
        kakao.maps.load(function () {
          S.ready = true;
          initGps();
          openDeepLink();
        });
      } else {
        S.ready = true;
        initGps();
        openDeepLink();
      }
    }).catch(function (err) {
      sdkFail(err);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
