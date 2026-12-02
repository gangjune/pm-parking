import { LocalProjection, estimatePosition, squareAround } from "../core/geo.js";
import * as store from "../storage.js";
import { $, h, fmt, toast, download, DECISION_TEXT } from "./util.js";

const COLOR = { allowed: "#1B7F45", forbidden: "#BF2E25" };
const DECISION_COLOR = { returnWithoutPhoto: "#1B7F45", requirePhoto: "#A86A00", reject: "#BF2E25" };
const KIND_TEXT = { allowed: "허용 구역", forbidden: "금지 구역" };
const DEFAULT_CENTER = [37.4505, 126.6537]; // 위치를 아직 못 받았을 때만 쓰는 시작점
// 저장소에 같이 올리는 기본 구역. 구역은 기기마다 localStorage에 따로 있어서,
// 이 파일이 있어야 다른 휴대폰에서 열어도 같은 구역으로 시연할 수 있다
const PRESET_URL = "data/zones.geojson";

export function polygonArea(poly) {
  if (poly.length < 3) return 0;
  const proj = new LocalProjection(poly[0]);
  const pts = poly.map((p) => proj.toLocal(p));
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  return Math.abs(a) / 2;
}

/** GeoJSON(경도, 위도 순서) ↔ 내부 형식 */
export function zonesToGeoJSON(zones) {
  return {
    type: "FeatureCollection",
    features: zones.map((z) => ({
      type: "Feature",
      properties: { id: z.id, kind: z.kind, name: z.name ?? "" },
      geometry: { type: "Polygon", coordinates: [[...z.polygon, z.polygon[0]].map((p) => [p.lon, p.lat])] },
    })),
  };
}

export function zonesFromGeoJSON(gj) {
  const feats = gj.type === "FeatureCollection" ? gj.features : gj.type === "Feature" ? [gj] : [];
  const out = [];
  for (const f of feats) {
    const g = f.geometry;
    if (!g) continue;
    const rings = g.type === "Polygon" ? [g.coordinates[0]] : g.type === "MultiPolygon" ? g.coordinates.map((p) => p[0]) : [];
    const k = String(f.properties?.kind ?? "").trim();
    const kind = ["forbidden", "금지", "금지구역"].includes(k) ? "forbidden" : "allowed";
    for (const ring of rings) {
      let poly = ring.map(([lon, lat]) => ({ lat, lon }));
      const a = poly[0], b = poly[poly.length - 1];
      if (poly.length > 1 && a.lat === b.lat && a.lon === b.lon) poly = poly.slice(0, -1);
      if (poly.length >= 3) out.push({ id: newId(), kind, name: f.properties?.name ?? "", polygon: poly });
    }
  }
  return out;
}

const newId = () => `z-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function initZones(ctx) {
  let map = null;
  let zoneLayer = null;
  let posLayer = null;
  let drawing = false;
  let drawPts = [];
  let drawLayer = null;
  let kind = "allowed";
  let logLayer = null;

  const save = () => {
    store.saveZones(ctx.state.zones);
    ctx.emit("zones-changed");
  };

  /** 기본 구역 파일을 읽어 기존 기본 구역만 갈아 끼운다. 사용자가 현장에서 만든 구역은 그대로 둔다 */
  async function loadPreset() {
    // GitHub Pages는 10분쯤 캐시해서, 파일을 막 올렸을 때도 새 내용을 받게 재검증을 강제한다
    const res = await fetch(PRESET_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const added = zonesFromGeoJSON(await res.json()).map((z) => ({ ...z, preset: true }));
    if (!added.length) return 0;
    ctx.state.zones = [...ctx.state.zones.filter((z) => !z.preset), ...added];
    save();
    renderZones();
    return added.length;
  }

  function ensureMap() {
    if (map || typeof L === "undefined") return;
    const f = ctx.location.latest();
    map = L.map("map", { zoomControl: true, maxZoom: 21 }).setView(f ? [f.lat, f.lon] : DEFAULT_CENTER, 18);
    const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 21,
      maxNativeZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
    // 보도 위 구역을 그리려면 항공사진이 훨씬 낫다. 사용 조건은 README 참고
    const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 21,
      maxNativeZoom: 19,
      attribution: "Imagery &copy; Esri",
    });
    L.control.layers({ "지도": osm, "항공사진": sat }, {}, { position: "topright" }).addTo(map);
    zoneLayer = L.layerGroup().addTo(map);
    logLayer = L.layerGroup().addTo(map);
    posLayer = L.layerGroup().addTo(map);
    map.on("click", (e) => {
      if (!drawing) return;
      drawPts.push({ lat: e.latlng.lat, lon: e.latlng.lng });
      renderDraft();
    });
    ctx.location.onUpdate(() => renderPosition());
    renderZones();
    renderPosition();
    renderLogs();
  }

  /** 측정 위치를 결과 색으로 찍는다. 어디서 잘못 세우는 일이 잦은지 보면 구역을 어디에 더 둘지 근거가 된다 */
  function renderLogs() {
    if (!logLayer) return;
    logLayer.clearLayers();
    if (!$("#showLogs").checked) return;
    for (const l of ctx.state.logs) {
      const m = l.checks.find((c) => c.name === "location")?.metrics;
      if (m?.lat == null) continue;
      L.circleMarker([m.lat, m.lon], {
        radius: 6, color: "#FFFFFF", weight: 1.5, fillColor: DECISION_COLOR[l.decision], fillOpacity: 0.9,
      }).bindPopup(`${DECISION_TEXT[l.decision]}<br>${new Date(l.time).toLocaleString("ko-KR")}${l.label ? `<br>정답: ${l.label === "correct" ? "올바른 주차" : "잘못된 주차"}` : ""}`).addTo(logLayer);
    }
  }

  function renderZones() {
    if (zoneLayer) {
      zoneLayer.clearLayers();
      for (const z of ctx.state.zones) {
        L.polygon(z.polygon.map((p) => [p.lat, p.lon]), {
          color: COLOR[z.kind],
          weight: 2,
          fillOpacity: 0.22,
        }).addTo(zoneLayer);
      }
    }
    const list = $("#zoneList");
    if (!ctx.state.zones.length) {
      list.replaceChildren(h("li", { class: "muted" }, "아직 구역이 없습니다. 지도에 그리거나 현재 위치에 정사각형을 추가하세요."));
      return;
    }
    list.replaceChildren(
      ...ctx.state.zones.map((z, i) =>
        h("li", {},
          h("span", { class: "swatch", style: `background:${COLOR[z.kind]}` }),
          h("span", { class: "grow" }, `${z.name || `${KIND_TEXT[z.kind]} ${i + 1}`}`, h("br"), h("small", { class: "muted" }, `${fmt(polygonArea(z.polygon), 0)} m², 꼭짓점 ${z.polygon.length}개${z.preset ? ", 기본 구역 파일" : ""}`)),
          h("button", { class: "btn btn-small", type: "button", onclick: () => focusZone(z) }, "보기"),
          h("button", { class: "btn btn-small btn-ghost btn-danger", type: "button", onclick: () => removeZone(z.id) }, "삭제"),
        ),
      ),
    );
  }

  function renderPosition() {
    if (!posLayer) return;
    posLayer.clearLayers();
    const f = ctx.location.latest();
    if (!f) return;
    L.circle([f.lat, f.lon], { radius: f.accuracy, color: "#1452B0", weight: 1, fillOpacity: 0.08 }).addTo(posLayer);
    L.circleMarker([f.lat, f.lon], { radius: 6, color: "#FFFFFF", weight: 2, fillColor: "#1452B0", fillOpacity: 1 }).addTo(posLayer);
  }

  function renderDraft() {
    drawLayer?.remove();
    drawLayer = null;
    if (!drawPts.length) {
      $("#drawHint").textContent = "지도를 눌러 꼭짓점을 찍으세요. 세 점 이상이면 완료할 수 있습니다.";
      return;
    }
    const ll = drawPts.map((p) => [p.lat, p.lon]);
    drawLayer = L.layerGroup([
      L.polyline(drawPts.length >= 3 ? [...ll, ll[0]] : ll, { color: COLOR[kind], weight: 2, dashArray: "6 4" }),
      ...ll.map((p) => L.circleMarker(p, { radius: 4, color: COLOR[kind], fillOpacity: 1 })),
    ]).addTo(map);
    $("#drawHint").textContent = `꼭짓점 ${drawPts.length}개${drawPts.length >= 3 ? `, 넓이 ${fmt(polygonArea(drawPts), 1)} m²` : ""}`;
    $("#btnDrawDone").disabled = drawPts.length < 3;
  }

  function setDrawing(on) {
    drawing = on;
    drawPts = [];
    renderDraft();
    $("#btnDraw").hidden = on;
    $("#btnDrawUndo").hidden = !on;
    $("#btnDrawDone").hidden = !on;
    $("#btnDrawCancel").hidden = !on;
    if (!on) {
      $("#drawHint").textContent = "";
      drawLayer?.remove();
    }
  }

  function focusZone(z) {
    ensureMap();
    map?.fitBounds(L.latLngBounds(z.polygon.map((p) => [p.lat, p.lon])), { maxZoom: 20, padding: [30, 30] });
  }

  function removeZone(id) {
    ctx.state.zones = ctx.state.zones.filter((z) => z.id !== id);
    save();
    renderZones();
  }

  $("#zoneKindSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-kind]");
    if (!b) return;
    kind = b.dataset.kind;
    document.querySelectorAll("#zoneKindSeg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    if (drawing) renderDraft();
  });

  $("#btnDraw").addEventListener("click", () => {
    ensureMap();
    setDrawing(true);
  });
  $("#btnDrawUndo").addEventListener("click", () => {
    drawPts.pop();
    renderDraft();
  });
  $("#btnDrawCancel").addEventListener("click", () => setDrawing(false));
  $("#btnDrawDone").addEventListener("click", () => {
    if (drawPts.length < 3) return;
    ctx.state.zones.push({ id: newId(), kind, name: "", polygon: drawPts.slice() });
    save();
    setDrawing(false);
    renderZones();
    toast(`${KIND_TEXT[kind]}을 추가했습니다.`);
  });

  $("#btnSquare").addEventListener("click", () => {
    const side = Number($("#squareSide").value);
    if (!(side > 0)) return toast("한 변 길이를 m 단위 양수로 넣으세요.");
    const recent = ctx.location.recent(ctx.state.cfg.locationWindow);
    if (!recent.length) {
      // 가만히 서 있으면 iOS가 위치를 잘 안 보내 준다. 하나 요청해 두고 다시 누르게 한다
      ctx.location.requestFresh();
      return toast("최근 위치가 없어 새로 받는 중입니다. 2~3초 뒤 다시 누르세요. 센서를 아직 안 켰다면 위쪽 센서 켜기를 먼저 누르세요.", 4500);
    }
    // fix 하나보다 최근 여러 개의 가중평균이 덜 튄다
    const center = estimatePosition(recent, ctx.state.cfg.accuracyModel).center;
    ctx.state.zones.push({ id: newId(), kind, name: "", polygon: squareAround(center, side) });
    save();
    renderZones();
    focusZone(ctx.state.zones[ctx.state.zones.length - 1]);
    toast(`현재 위치 기준 ${side} m 정사각형 ${KIND_TEXT[kind]}을 추가했습니다.`);
  });

  $("#btnZonesExport").addEventListener("click", () => {
    // 이름을 고정해 둬야 저장소 data 폴더에 올릴 때 이름을 바꾸지 않아도 된다
    download("zones.geojson", JSON.stringify(zonesToGeoJSON(ctx.state.zones), null, 1), "application/geo+json");
  });

  $("#zonesImport").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const added = zonesFromGeoJSON(JSON.parse(await file.text()));
      if (!added.length) return toast("가져올 다각형이 없습니다. Polygon 또는 MultiPolygon인지 확인하세요.", 4000);
      ctx.state.zones.push(...added);
      save();
      renderZones();
      focusZone(added[0]);
      toast(`구역 ${added.length}개를 가져왔습니다.`);
    } catch {
      toast("GeoJSON을 읽지 못했습니다. 파일 형식을 확인하세요.", 4000);
    }
  });

  $("#btnZonesPreset").addEventListener("click", async () => {
    try {
      const n = await loadPreset();
      toast(n ? `기본 구역 ${n}개를 불러왔습니다. 직접 만든 구역은 그대로 둡니다.` : "기본 구역 파일(data/zones.geojson)이 비어 있습니다.", 4000);
    } catch {
      toast("기본 구역 파일을 받지 못했습니다. 인터넷 연결과 data/zones.geojson 업로드 여부를 확인하세요.", 4500);
    }
  });

  $("#showLogs").addEventListener("change", renderLogs);
  ctx.on("logs-changed", renderLogs);

  renderZones();
  // 처음 여는 기기면 기본 구역을 자동으로 넣는다. 한 번 저장된 뒤에는 사용자가 지운 구역을 되살리지 않는다
  if (!store.hasStoredZones()) {
    loadPreset()
      .then((n) => n && toast(`기본 주차구역 ${n}개를 불러왔습니다.`))
      .catch(() => { /* 파일이 없거나 오프라인이면 빈 구역으로 시작 */ });
  }

  return () => {
    ensureMap();
    // 숨겨진 상태에서 만들어진 지도는 크기를 0으로 잡아서 탭이 보일 때 다시 재게 한다
    setTimeout(() => map?.invalidateSize(), 80);
    renderPosition();
    renderLogs();
  };
}
