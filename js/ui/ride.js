import { LocalProjection, LocalPolygon, nearestAllowed } from "../core/geo.js";
import { geoErrorText } from "../sensors/location.js";
import { $, fmt } from "./util.js";

const DEFAULT_CENTER = [37.4505, 126.6537]; // 위치를 아직 못 받았을 때만 쓰는 시작점(인하대 근처)
const FIT_INTERVAL_MS = 2500; // 매 fix마다 범위를 다시 맞추면 지도가 계속 출렁여서 간격을 둔다
const LOW_ACCURACY_M = 100; // 정밀 위치를 끄면 오차가 수백 m로 나온다. 이 정도면 구역 안내가 의미 없다
// 디자인에서 지정구역은 파란 P, 금지구역은 빨강이다
const STYLE = {
  allowed: { color: "#255986", weight: 2, fillOpacity: 0.16 },
  forbidden: { color: "#A43732", weight: 1.5, dashArray: "4 4", fillOpacity: 0.14 },
  nearest: { color: "#255986", weight: 4, fillOpacity: 0.32, className: "zone-nearest" },
};
// 반납하기를 눌렀을 때 그 순간 지도 상태로 고르는 도착 화면(Figma 04 계열)
const ARRIVAL = { inside: "s04", far: "s04A", nozones: "s04A", forbidden: "s04B" };

/**
 * 주행 화면. 달리는 동안 내 위치를 따라가며 가장 가까운 허용구역을 강조한다.
 * 반납 직전에 구역 밖이라고 알려주면 이미 세운 뒤라 옮기지 않는 경우가 많아서,
 * 세우기 전에 구역이 눈에 들어오게 하는 쪽을 택했다.
 */
export function initRide(ctx) {
  let map = null;
  let zoneLayer = null;
  let meLayer = null;
  let follow = true;
  let programmatic = false;
  let lastFitAt = 0;
  let lastNearestId = null;
  let wakeLock = null;
  // 주행거리·탑승 시간. 화면 표시용이고 판정과 기록에는 쓰지 않는다
  const trip = { startedAt: null, meters: 0, last: null };

  function ensureMap() {
    if (map || typeof L === "undefined") return;
    // 핀치 확대가 기본이라 +/− 버튼은 빼고, 저작권 표기는 아래 카드에 가리지 않게 위로 올린다
    map = L.map("rideMap", { zoomControl: false, attributionControl: false, maxZoom: 20 }).setView(DEFAULT_CENTER, 16);
    L.control.attribution({ position: "topright", prefix: false }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20,
      maxNativeZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
    zoneLayer = L.layerGroup().addTo(map);
    meLayer = L.layerGroup().addTo(map);

    // 손으로 지도를 움직이면 따라가기를 멈춘다. 코드가 움직인 건 programmatic으로 구분한다
    map.on("dragstart", () => setFollow(false));
    map.on("zoomstart", () => {
      if (!programmatic) setFollow(false);
    });
    map.on("moveend", () => (programmatic = false));

    const zones = ctx.state.zones;
    if (zones.length && !ctx.location.latest()) {
      fit(L.latLngBounds(zones.flatMap((z) => z.polygon.map((p) => [p.lat, p.lon]))), false);
    }
  }

  function setFollow(on) {
    follow = on;
    $("#btnRecenter").hidden = on;
    if (on) update(true);
  }

  function fit(bounds, animate = true) {
    programmatic = true;
    // 위쪽은 시연용 위치 표시와 P 태그가 잘리지 않게 여백을 더 준다
    map.fitBounds(bounds, { paddingTopLeft: [36, 64], paddingBottomRight: [36, 30], maxZoom: 19, animate });
    lastFitAt = Date.now();
  }

  /** 현재 fix 하나만 쓴다. 판정과 달리 움직이는 중이라 평균을 내면 뒤처진 위치가 나온다 */
  function locate() {
    const f = ctx.location.latest();
    if (!f || Date.now() - f.t > 15000) return null;
    return f;
  }

  function forbiddenHere(f) {
    const proj = new LocalProjection({ lat: f.lat, lon: f.lon });
    return ctx.state.zones.some((z) => z.kind === "forbidden" && new LocalPolygon(z.polygon.map((p) => proj.toLocal(p))).contains({ x: 0, y: 0 }));
  }

  function renderZones(nearestId) {
    zoneLayer.clearLayers();
    // 강조할 구역을 맨 나중에 그려야 다른 구역 테두리에 가리지 않는다
    const sorted = [...ctx.state.zones].sort((a, b) => (a.id === nearestId) - (b.id === nearestId));
    for (const z of sorted) {
      const isNearest = z.id === nearestId;
      L.polygon(z.polygon.map((p) => [p.lat, p.lon]), { ...STYLE[isNearest ? "nearest" : z.kind], interactive: false }).addTo(zoneLayer);
    }
  }

  function renderTag(zone, text) {
    if (!zone) return;
    // 구역 위쪽 가장자리에 단다. 가운데 달면 구역 안에 있을 때 내 위치 점을 가린다
    const bounds = L.latLngBounds(zone.polygon.map((p) => [p.lat, p.lon]));
    L.marker([bounds.getNorth(), bounds.getCenter().lng], {
      interactive: false,
      icon: L.divIcon({ className: "zone-tag", html: `<span class="zone-tag-p">P</span><span>${text}</span>`, iconSize: null }),
    }).addTo(zoneLayer);
  }

  function renderMe(f) {
    meLayer.clearLayers();
    if (!f) return;
    L.circle([f.lat, f.lon], { radius: f.accuracy, color: "#1452B0", weight: 1, fillOpacity: 0.08, interactive: false }).addTo(meLayer);
    L.circleMarker([f.lat, f.lon], { radius: 8, color: "#FFFFFF", weight: 3, fillColor: "#1452B0", fillOpacity: 1, interactive: false }).addTo(meLayer);
  }

  function setCard(state, { label = "", dist = "", sub = "" } = {}) {
    const card = $("#rideCard");
    card.dataset.state = state;
    $("#rideLabel").textContent = label;
    $("#rideDist").textContent = dist;
    $("#rideSub").textContent = sub;
    const on = ctx.location.running;
    $("#btnRideStart").hidden = on;
    $("#btnRideReturn").hidden = !on;
    $("#ridePair").hidden = !on;
    // 구역 안이면 지금 반납하는 게 맞는 행동이라 반납 버튼을 강조한다
    $("#btnRideReturn").classList.toggle("btn-go", state === "inside");
    // 구역이 바뀌면 다른 화면에 있어도 update가 돈다. 그때 남의 화면 제목을 덮지 않게
    if (ctx.currentTab === "ride") ctx.setTitle(on ? "주행 중" : "주행 준비", on ? "ok" : "");
  }

  function update(forceFit = false) {
    if (!map) return;
    const f = locate();
    renderMe(f);

    if (!ctx.location.running) {
      renderZones(null);
      return setCard("off", { dist: "이용을 시작해 주세요", sub: "이용 시작을 누르면 내 위치와 가까운 지정 주차구역을 지도에 보여드려요." });
    }
    if (!f) {
      renderZones(null);
      const err = ctx.location.lastError;
      // 권한 거부(code 1)는 기다려도 안 풀려서 찾는 중과 따로 보여준다
      if (err?.code === 1) return setCard("denied", { label: "위치 권한 필요", dist: "위치 접근을 허용해 주세요", sub: "휴대폰 설정에서 브라우저의 위치 접근을 켜고 정확한 위치도 켠 뒤 페이지를 다시 열어 주세요." });
      return setCard("searching", { label: "위치 찾는 중", dist: "내 위치를 찾고 있어요", sub: err ? geoErrorText(err) : "하늘이 보이는 곳에서 더 빨리 잡혀요." });
    }

    const near = nearestAllowed({ lat: f.lat, lon: f.lon }, ctx.state.zones);
    const zone = near ? ctx.state.zones.find((z) => z.id === near.zoneId) : null;
    renderZones(near?.zoneId ?? null);
    const accText = f.accuracy > 15 ? ` 위치 오차가 ±${fmt(f.accuracy, 0)} m라 실제와 다를 수 있어요.` : "";

    if (f.accuracy > LOW_ACCURACY_M) {
      if (zone) renderTag(zone, distText(near.distance));
      setCard("lowacc", { label: "위치 정확도 낮음", dist: "위치 오차가 너무 커요", sub: `지금 오차가 ±${fmt(f.accuracy, 0)} m예요. 설정에서 정확한 위치를 켜 주세요.` });
    } else if (!near) {
      setCard("nozones", { label: "주변 지정구역 없음", dist: "가까운 지정구역이 없어요", sub: "등록된 주차구역이 없어요. 실험 도구 › 구역에서 추가하세요." });
    } else if (forbiddenHere(f)) {
      renderTag(zone, distText(near.distance));
      setCard("forbidden", { label: "반납 금지구역", dist: "여기는 반납할 수 없어요", sub: `가까운 P까지 ${distText(near.distance)}예요. 빨간 구역을 벗어나 주세요.${accText}` });
    } else if (near.distance === 0) {
      renderTag(zone, "여기");
      setCard("inside", { label: "지정구역 안", dist: "지정구역에 도착했어요", sub: `여기서 세우고 반납하면 할인돼요.${accText}` });
    } else {
      renderTag(zone, distText(near.distance));
      setCard("far", { label: "가장 가까운 지정구역", dist: `P까지 ${distText(near.distance)}`, sub: `파란 P는 지정구역이에요. 이곳에 반납하면 할인돼요.${accText}` });
    }

    if (!follow) return;
    const changed = (near?.zoneId ?? null) !== lastNearestId;
    lastNearestId = near?.zoneId ?? null;
    if (!forceFit && !changed && Date.now() - lastFitAt < FIT_INTERVAL_MS) return;
    // 내 위치와 강조한 구역이 한 화면에 같이 들어오게 맞춘다
    const pts = [[f.lat, f.lon]];
    if (zone) pts.push(...zone.polygon.map((p) => [p.lat, p.lon]));
    if (pts.length === 1) {
      programmatic = true;
      map.setView(pts[0], 18);
      lastFitAt = Date.now();
    } else fit(L.latLngBounds(pts));
  }

  // 지도는 아래 카드와 버튼을 뺀 나머지를 채운다. 화면을 상단 바들 아래 높이에 딱 맞춰야 지도 칸이 정해진다
  function sizeMap() {
    const top = (document.querySelector(".proto-bar")?.offsetHeight ?? 0) + (document.querySelector(".topbar")?.offsetHeight ?? 0);
    document.querySelector("#tab-ride .ride").style.height = `calc(100dvh - ${top}px)`;
    map?.invalidateSize();
  }

  // ---------- 주행거리·탑승 시간 ----------
  function startTrip() {
    if (trip.startedAt) return;
    trip.startedAt = Date.now();
    trip.meters = 0;
    trip.last = null;
  }

  function addFix(f) {
    // 오차가 큰 fix끼리 이으면 서 있어도 거리가 늘어서, 오차보다 크게 움직였을 때만 더한다
    if (!trip.startedAt || !f || f.accuracy > 30) return;
    if (!trip.last) return void (trip.last = f);
    const p = new LocalProjection({ lat: trip.last.lat, lon: trip.last.lon }).toLocal({ lat: f.lat, lon: f.lon });
    const d = Math.hypot(p.x, p.y);
    if (d > Math.max(3, f.accuracy)) {
      trip.meters += d;
      trip.last = f;
    }
  }

  function renderTrip() {
    const sec = trip.startedAt ? Math.floor((Date.now() - trip.startedAt) / 1000) : 0;
    const p = (n) => String(n).padStart(2, "0");
    $("#rideTime").textContent = `${p(Math.floor(sec / 60))}:${p(sec % 60)}`;
    $("#rideDistance").textContent = trip.meters >= 1000 ? `${(trip.meters / 1000).toFixed(1)} km` : `${Math.round(trip.meters)} m`;
  }
  setInterval(() => ctx.currentTab === "ride" && renderTrip(), 1000);

  /** 반납하기 순간의 도착 화면. 위치를 못 받았거나 오차가 크면 위치 확인 필요(04C) */
  function arrivalScreen() {
    if (map) update();
    return ARRIVAL[$("#rideCard").dataset.state] ?? "s04C";
  }

  async function syncWakeLock() {
    const want = ctx.currentTab === "ride" && ctx.location.running && !document.hidden;
    try {
      if (want && !wakeLock) {
        wakeLock = await navigator.wakeLock?.request("screen");
        wakeLock?.addEventListener("release", () => (wakeLock = null));
      } else if (!want && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch {
      /* 지원 안 하거나 거부되면 화면이 꺼질 수 있다. 기능은 그대로 */
    }
  }

  /** 이용 시작. iOS 모션 권한 때문에 ensureSensors가 이 탭 핸들러의 첫 await여야 한다 */
  async function startRide() {
    const ok = await ctx.ensureSensors();
    if (!ok) return ctx.showScreen("permMotion");
    startTrip();
    if (ctx.currentTab !== "ride") ctx.showTab("ride");
    setFollow(true);
    syncWakeLock();
  }
  ctx.startRide = startRide;
  ctx.arrivalScreen = arrivalScreen;

  $("#btnRideStart").addEventListener("click", startRide);
  $("#btnRideReturn").addEventListener("click", () => ctx.showScreen(arrivalScreen()));
  $("#btnMapClose").addEventListener("click", () => ctx.showScreen("s03H"));
  $("#btnScreenLock").addEventListener("click", () => ctx.showScreen("s03L"));
  $("#btnRecenter").addEventListener("click", () => setFollow(true));

  ctx.location.onUpdate(() => {
    addFix(locate());
    if (ctx.currentTab === "ride") update();
  });
  ctx.on("zones-changed", () => {
    if (map) update(true);
  });
  document.addEventListener("visibilitychange", syncWakeLock);
  window.addEventListener("resize", () => ctx.currentTab === "ride" && sizeMap());

  return {
    show() {
      ensureMap();
      sizeMap();
      setTimeout(() => {
        sizeMap();
        update(true);
      }, 60);
      renderTrip();
      syncWakeLock();
    },
    hide: syncWakeLock,
  };
}

function distText(m) {
  if (!Number.isFinite(m)) return "–";
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  // 50 m 넘으면 5 m 단위로. GPS가 흔들릴 때마다 숫자가 1 m씩 바뀌면 읽기 어렵다
  return `${m >= 50 ? Math.round(m / 5) * 5 : Math.max(1, Math.round(m))} m`;
}

