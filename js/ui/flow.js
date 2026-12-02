import { $, h, toast, sleep } from "./util.js";
import { shrinkImage } from "./check.js";

const PHOTO_MAX_PX = 480; // 기록에 같이 저장하므로 작게. 480px JPEG는 보통 30~60 KB
const WAIT_MS = 1300; // 사진 처리·제출 화면. 실제 서버가 없어서 연출로만 잠깐 보여준다

/**
 * 판정 로직이 없는 화면(대여, 도착 안내, 사진, 결제, 시연 시작)을 정의 하나로 그린다.
 * Figma 프레임마다 HTML을 따로 쓰면 문구 하나 고칠 때 여러 곳을 맞춰야 해서 데이터로 뺐다.
 * 화면 사이 이동은 Figma 프로토타입 연결을 그대로 따른다(design-ref/figma-tree.txt의 ▶ 표시).
 */
export function initFlow(ctx) {
  const root = $("#screenRoot");
  // 측정 없이 찍은 사진(entryId 없음)은 기록에 남기지 않고 미리보기용으로만 들고 있는다
  const photo = { entryId: null, url: null };
  let current = null;
  let timer = null;

  const go = (id) => () => show(id);
  const toCheck = () => ctx.showTab("check");
  const toRide = () => ctx.showTab("ride");

  const S = {
    // ---------- 대여와 주행 ----------
    s01: { title: "주변 킥보드", visual: () => mapVisual({ scooter: true, me: [49, 70] }),
      tag: "대여할 킥보드", heading: "주변 킥보드 찾기", text: "지도에서 가까운 기기를 고른 뒤\n핸들의 QR 코드를 찍어 주세요.",
      primary: ["QR 코드 찍기", go("s02")] },
    s02: { title: "QR 대여", visual: qrVisual, tone: "brand",
      tag: "QR 인식 대기", heading: "QR 코드를 맞춰 주세요", text: "핸들에 붙은 QR 코드가\n가운데에 보이게 해 주세요.",
      primary: ["QR 촬영하고 이용 시작", go("s02B")], secondary: ["인식이 안 돼요", go("s02A")] },
    s02A: { title: "QR 인식 실패", visual: () => circle("warn", "!"), tone: "warn",
      tag: "다시 인식 필요", heading: "코드를 읽지 못했어요", text: "코드가 잘 보이게 휴대폰을 옮겨 주세요.",
      primary: ["다시 스캔하기", go("s02")], secondary: ["다른 킥보드 찾기", go("s01")] },
    s02B: { title: "이용 안내", visual: () => scooter("ok"),
      tag: "지정구역 반납 할인", heading: "목적지 근처의 P를 찾아요", text: "지정구역에 반납하면 할인돼요.\n출발 전에 휴대폰을 거치대에 고정해 주세요.",
      // 모션 권한은 이 탭 안에서 첫 await로 물어야 iOS가 창을 띄운다(ctx.startRide 안에서 처리)
      primary: ["이용 시작", () => ctx.startRide()] },
    s03H: { fake: "home" },
    s03L: { fake: "lock" },

    // ---------- 주차 지점 확인 (반납하기를 눌렀을 때 그 순간 위치로 고른다) ----------
    s04: { title: "주차 지점 도착", visual: () => mapVisual({ p: [63, 12], me: [66, 16] }),
      tag: "지정구역 안 · 할인 예정", heading: "지정구역에 도착했어요", text: "통행로를 비워 두고 킥보드를 세워 주세요.",
      primary: ["주차 상태 확인", toCheck] },
    s04A: { title: "지정구역 밖", visual: () => mapVisual({ p: [63, 12], me: [49, 58] }), tagTone: "warn",
      tag: "구역 밖 · 할인 제외", heading: "지정구역 밖이에요", text: "가까운 P로 이동하면 할인받을 수 있어요.\n여기서 반납하려면 주차 사진이 필요해요.",
      primary: ["지정구역 보기", toRide], secondary: ["사진으로 확인하기", () => startPhoto(null)] },
    // 금지구역은 디자인대로 반납을 막고 이동만 안내한다(판정 로직은 그대로, 측정은 실험 도구에서 가능)
    s04B: { title: "주차 금지", visual: () => mapVisual({ p: [63, 12], me: [34, 46], forbid: [22, 36] }), tagTone: "danger",
      tag: "반납 금지구역", heading: "여기는 반납할 수 없어요", text: "빨간 구역을 벗어나 가까운 P로 이동해 주세요.",
      primary: ["이동할 구역 보기", toRide] },
    s04C: { title: "위치 확인 필요", visual: () => mapVisual({ p: [63, 12], me: [49, 58], wide: true }), tagTone: "warn",
      tag: "위치 정확도 낮음", heading: "위치를 확인하기 어려워요", text: "잠시 기다린 뒤 위치를 다시 확인해 주세요.\n사진으로도 확인을 요청할 수 있어요.",
      primary: ["위치 다시 확인", () => show(ctx.arrivalScreen())], secondary: ["사진으로 확인하기", () => startPhoto(null)] },

    // ---------- 측정·판정 예시 (시연 시작에서 바로 여는 정적 화면. 실제 판정은 check 탭) ----------
    s06A: { title: "측정 중단", visual: () => circle("warn", "!"), tone: "warn", tagTone: "warn",
      tag: "측정 중단", heading: "측정을 마치지 못했어요", text: "휴대폰을 거치대에 고정하고 다시 시도하거나\n사진 한 장으로 확인을 요청하세요.",
      primary: ["다시 측정하기", toCheck], secondary: ["사진으로 확인하기", () => startPhoto(null)] },
    s07P: { title: "판정 보류", visual: () => scooter("warn", { frame: true }), tone: "warn", tagTone: "warn",
      tag: "자세 확인 필요", heading: "사진 한 장이 필요해요", text: "휴대폰으로 주차 자세를 확인하기 어려워요.\n킥보드 전체와 바닥이 나오게 찍어 주세요.",
      primary: ["사진 찍기", () => startPhoto(null)] },
    ex07R: { title: "재주차", visual: () => scooter("danger", { hint: "lean" }), tone: "danger", tagTone: "danger",
      tag: "좌우 기울기 큼 · 예시", heading: "킥보드가 옆으로 기울었어요", text: "평평한 곳에 지지대를 펴고 다시 세워 주세요.\n핸들을 곧게 펴고 다시 측정하세요.",
      primary: ["다시 세우고 측정", toCheck] },
    ex07F: { title: "재주차", visual: () => scooter("danger", { hint: "pitch" }), tone: "danger", tagTone: "danger",
      tag: "앞뒤 경사 큼 · 예시", heading: "바닥 경사가 가팔라요", text: "평평한 곳으로 옮겨 지지대를 펴 주세요.\n핸들을 곧게 펴고 다시 측정하세요.",
      primary: ["다시 세우고 측정", toCheck] },
    ex07W: { title: "재주차", visual: () => scooter("danger", { hint: "sway" }), tone: "danger", tagTone: "danger",
      tag: "흔들림 큼 · 예시", heading: "킥보드가 계속 흔들려요", text: "단단한 바닥에 지지대를 펴 주세요.\n킥보드가 멈추면 다시 측정하세요.",
      primary: ["다시 세우고 측정", toCheck] },

    // ---------- 사진 제출과 복구 ----------
    s08: { title: "사진 촬영", visual: () => scooter("warn", { frame: true }), tone: "warn", tagTone: "warn",
      tag: "주차 사진", heading: "주차 모습을 찍어 주세요", text: "킥보드 전체와 지지대가 닿은 바닥,\n통행로가 한 장에 보이게 찍어 주세요.",
      primary: () => cameraButton("촬영하기"), secondary: ["카메라가 열리지 않아요", go("s10B")] },
    s09: { title: "사진 처리", visual: () => progress(true),
      tag: "사진 처리 중", heading: "사진을 준비하고 있어요", text: "촬영한 사진을 확인 화면으로 가져오고 있어요." },
    s10A: { title: "사진 미리보기", visual: photoVisual, tone: "warn", tagTone: "warn",
      tag: "촬영 사진 미리보기", heading: "이 사진을 제출할까요?", text: "킥보드와 주변 통행로가 잘 보이는지 확인하세요.",
      primary: ["사진 제출", go("s10")], secondary: () => cameraButton("다시 촬영", "btn-sub") },
    s10: { title: "사진 제출", visual: () => progress(true),
      tag: "사진 전송 중", heading: "사진을 제출하고 있어요", text: "접수가 끝나면 반납 상태를 알려드려요.",
      auto: [WAIT_MS, "s11P"] },
    s10B: { title: "카메라 권한", visual: () => circle("warn", "!"), tone: "warn", tagTone: "warn",
      tag: "카메라 권한 필요", heading: "카메라 접근을 허용해 주세요", text: "설정에서 카메라 권한을 허용한 뒤\n촬영 화면으로 돌아와 주세요.",
      primary: ["권한 설정 안내", go("s10D")], secondary: ["촬영 화면으로 돌아가기", go("s08")] },
    s10D: { title: "권한 설정 안내", visual: () => circle("warn", "!"), tone: "warn", tagTone: "warn",
      tag: "권한 설정", heading: "카메라 권한을 켜 주세요", text: "휴대폰 설정에서 브라우저의 카메라 접근을 허용하세요.\n브라우저로 열었다면 사이트 권한을 확인하세요.",
      primary: ["촬영으로 돌아가기", go("s08")] },
    s10C: { title: "업로드 실패", visual: () => circle("warn", "!"), tone: "warn", tagTone: "warn",
      tag: "업로드 실패 · 예시", heading: "사진이 전송되지 않았어요", text: "찍은 사진은 보관했어요.\n연결을 확인하고 같은 사진을 다시 제출하세요.",
      primary: ["다시 제출", go("s10")], secondary: ["다시 촬영", go("s08")] },

    // ---------- 반납과 결제 (정적 데모. 입력 폼 없음) ----------
    s11: { title: "반납 및 결제", visual: () => receipt("−200원", true),
      tag: "지정구역 할인 적용 · 예시", heading: "반납이 접수됐어요", text: "이용 시간 요금 산정을 마쳤어요.\n지정구역 할인 내역을 확인하세요.",
      primary: ["결제하기", go("s12")] },
    s11P: { title: "사진 반납 및 결제", visual: () => receipt("확인 중", true),
      tag: "할인 확인 중 · 예시", heading: "사진 반납이 접수됐어요", text: "이용 시간 요금 산정을 마쳤어요.\n구역 확인 결과에 따라 할인이 결정돼요.",
      primary: ["결제하기", go("s12P")] },
    s11A: { title: "결제 실패", visual: () => circle("warn", "!"), tone: "warn", tagTone: "warn",
      tag: "이용 종료 · 결제 미완료 · 예시", heading: "결제를 마치지 못했어요", text: "반납은 접수됐고 이용 시간은 늘어나지 않아요.\n결제를 다시 시도해 주세요.",
      primary: ["다시 결제", go("s12N")], secondary: ["결제수단 변경", go("s11B")] },
    s11B: { title: "결제수단 변경", visual: () => receipt("확인 중", true),
      tag: "다른 등록 카드 · 예시", heading: "다른 결제수단을 선택하세요", text: "선택한 카드로 이번 이용 요금을 결제해요.",
      primary: ["이 카드로 결제", go("s12N")] },
    s12: { title: "완료", titleTone: "ok", visual: () => circle("ok", "check"),
      tag: "반납 완료", heading: "반납과 결제가 끝났어요", text: "지정구역 주차 할인이 적용됐어요.",
      primary: ["주변 킥보드 보기", go("s01")] },
    s12P: { title: "사진 반납 완료", titleTone: "ok", visual: () => circle("ok", "check"),
      tag: "사진 반납 완료", heading: "반납과 결제가 끝났어요", text: "주차 사진이 접수됐어요.\n할인 확인 결과는 이용 내역에서 볼 수 있어요.",
      primary: ["주변 킥보드 보기", go("s01")] },
    s12N: { title: "완료", titleTone: "ok", visual: () => circle("ok", "check"),
      tag: "반납 완료", heading: "반납과 결제가 끝났어요", text: "이번 이용의 결제가 완료됐어요.\n할인 내역은 영수증에서 확인하세요.",
      primary: ["주변 킥보드 보기", go("s01")] },

    // ---------- 디자인에 없는 필수 상태 ----------
    permMotion: { title: "권한 필요", visual: () => circle("warn", "!"), tone: "warn", tagTone: "warn",
      tag: "모션 권한 필요", heading: "동작 및 방향 접근을 허용해 주세요",
      text: "기울기를 읽어야 주차 상태를 확인할 수 있어요.\niPhone은 설정 › 앱 › Safari › 동작 및 방향 접근을 켠 뒤\nSafari를 완전히 닫고 다시 열어 주세요.",
      primary: ["돌아가기", () => ctx.showTab(ctx.lastFlowTab ?? "demo")] },
  };

  /** 시연 시작 목록. Figma '시연 시작 · 상황 선택' 프레임 순서 그대로 */
  const DEMO = [
    ["앱 실행부터 시작", "s01", true],
    ["지정구역 밖에서 반납", "s04A"],
    ["금지구역에서 이동", "s04B"],
    ["위치가 부정확할 때", "s04C"],
    ["측정이 중단됐을 때", "s06A"],
    ["좌우 기울기 교정", "ex07R"],
    ["앞뒤 경사 교정", "ex07F"],
    ["흔들림 교정", "ex07W"],
    ["자세를 확인할 수 없을 때", "s07P"],
    ["사진 업로드 재시도", "s10C"],
    ["결제 재시도", "s11A"],
    ["실시간 측정 · 경사가 큰 경우", "check", true],
  ];
  $("#demoList").replaceChildren(...DEMO.map(([label, to, live]) =>
    h("li", {}, h("button", { type: "button", onclick: () => (to === "check" ? ctx.showTab("check") : show(to)) },
      h("span", {}, label), live ? h("span", { class: "live" }, "실제 판정") : null))));

  // ---------- 그리기 ----------
  function show(id, opts = {}) {
    const def = S[id];
    if (!def) return;
    clearTimeout(timer);
    current = id;
    if (opts.entryId !== undefined) photo.entryId = opts.entryId;
    $("#tab-screen").dataset.screen = id;

    if (def.fake) root.replaceChildren(fakeOs(def.fake));
    else {
      root.replaceChildren(h("div", { class: "scr" },
        h("div", { class: "scr-visual", dataset: { tone: def.tone === "warn" ? "warn" : def.tone === "danger" ? "danger" : "ok" } }, def.visual?.()),
        h("div", { class: "scr-body" },
          h("p", { class: "scr-tag", dataset: { tone: def.tagTone ?? "" } }, def.tag),
          h("h2", { class: "scr-title" }, def.heading),
          h("p", { class: "scr-text" }, def.text)),
        h("div", { class: "scr-actions" }, button(def.primary, "btn-main"), button(def.secondary, "btn-sub"))));
    }
    ctx.showTab("screen");
    ctx.setTitle(def.title ?? "", def.titleTone);
    window.scrollTo(0, 0);
    if (def.auto) timer = setTimeout(() => current === id && show(def.auto[1]), def.auto[0]);
  }

  function button(spec, cls) {
    if (!spec) return null;
    if (typeof spec === "function") return spec(cls);
    const [label, onclick] = spec;
    return h("button", { class: cls, type: "button", onclick }, label);
  }

  /**
   * 카메라 버튼. iOS는 input.click()을 대신 부르면 카메라가 안 열리는 경우가 있어서
   * label이 input을 감싸는 구조를 그대로 둔다. 같은 사진을 다시 골라도 change가 나게 매번 새로 만든다
   */
  function cameraButton(label, cls = "btn-main") {
    const input = h("input", { type: "file", accept: "image/*", capture: "environment", id: "photoInput" });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      show("s09");
      const t0 = Date.now();
      try {
        const data = await shrinkImage(file, PHOTO_MAX_PX);
        photo.url = data;
        if (photo.entryId) ctx.updateLog(photo.entryId, { photo: data, photoAt: new Date().toISOString() });
        // 줄이는 시간은 기기마다 달라서, 처리 화면은 사진이 준비된 뒤에 넘긴다
        await sleep(Math.max(0, WAIT_MS - (Date.now() - t0)));
        if (current === "s09") show("s10A");
      } catch {
        toast("사진을 읽지 못했어요. 다시 찍어 주세요.", 4000);
        show("s08");
      }
    });
    return h("label", { class: `${cls} file-btn` }, label, input);
  }

  function startPhoto(entryId) {
    photo.url = null;
    show("s08", { entryId });
  }

  function fakeOs(kind) {
    const now = new Date();
    const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const lock = kind === "lock";
    return h("div", { class: `fake-os${lock ? " lock" : ""}` },
      h("div", { class: "clock" }, clock),
      h("p", { class: "what" }, lock ? "화면이 잠겼어요" : "휴대폰 홈"),
      h("div", { class: "noti" }, h("b", {}, "GCOO · 이용 중"), h("p", {}, "킥보드 이용이 계속되고 있어요.")),
      h("button", { class: "btn-main", type: "button", onclick: toRide }, lock ? "잠금 해제" : "지쿠 열기"));
  }

  // ---------- 시각 요소 ----------
  function circle(tone, mark) {
    return h("div", { class: `vis-circle tone-${tone}` },
      mark === "check"
        ? svgEl("svg", { viewBox: "0 0 54 42" }, svgEl("path", { d: "M5 22 L20 36 L49 6" }))
        : h("span", {}, mark));
  }

  function scooter(tone, { frame = false, hint = null } = {}) {
    const svg = svgEl("svg", { class: "vis-scooter", viewBox: "0 0 230 140", "aria-hidden": "true" },
      svgEl("path", { d: "M18 108 H112 L146 68" }),
      svgEl("path", { d: "M146 68 L131 10" }),
      svgEl("path", { d: "M116 10 H150" }),
      svgEl("path", { d: "M146 68 L172 108" }),
      svgEl("path", { d: "M42 108 L34 124" }),
      svgEl("circle", { class: "wheel", cx: 32, cy: 112, r: 15 }),
      svgEl("circle", { class: "wheel", cx: 172, cy: 112, r: 15 }),
      svgEl("path", { class: "ground", d: "M0 134 H230" }),
      hint === "lean" ? svgEl("path", { class: "hint", d: "M150 -8 L186 6 M174 -4 L186 6 L176 16" }) : null,
      hint === "pitch" ? svgEl("text", { x: 160, y: 20 }, "↗") : null,
      hint === "sway" ? svgEl("text", { x: 164, y: 20 }, "≈") : null);
    return h("div", { class: `tone-${tone}`, style: "display:grid;place-items:center;width:100%;height:100%" },
      frame ? h("div", { class: "guide-frame" }) : null, svg);
  }

  function progress(run) {
    return h("div", { class: `vis-progress${run ? " run" : ""}` },
      h("div", { class: "pills" }, ...Array.from({ length: 5 }, () => h("i"))), "확인 중");
  }

  function receipt(discount) {
    return h("div", { class: "vis-receipt" },
      h("h3", {}, "이용 내역"),
      h("div", { class: "row" }, h("span", {}, "이용 요금"), h("b", {}, "2,000원")),
      h("div", { class: "row" }, h("span", {}, "주차 할인"), h("b", { class: "ok" }, discount)),
      h("div", { class: "foot" }, "예시 금액"));
  }

  function qrVisual() {
    return h("div", { class: "vis-qr" }, h("p", {}, "킥보드의 QR 코드를", h("br"), "인식해 주세요"), h("div", { class: "frame" }));
  }

  function photoVisual() {
    return h("div", { class: "vis-photo" }, photo.url ? h("img", { src: photo.url, alt: "찍은 주차 사진" }) : null);
  }

  /** 위치는 그림 속 백분율 좌표. 실제 지도가 아니라 상황 설명용이라 고정 배치로 충분하다 */
  function mapVisual({ p = null, me = null, forbid = null, wide = false, scooter: kick = false }) {
    const at = ([x, y]) => `left:${x}%;top:${y}%`;
    return h("div", { class: "vis-map" },
      h("span", { class: "chip-demo" }, "시연용 위치"),
      forbid ? h("div", { class: "no-zone", style: at(forbid) }) : null,
      h("div", { class: "p-zone", style: at(p ?? [63, 12]) }, "P  지정"),
      kick ? h("div", { class: "scooter-chip", style: at([36, 32]) }, "킥보드 01") : null,
      me ? h("div", { class: `me${wide ? " wide" : ""}`, style: at(me) }) : null,
      h("div", { class: "legend" }, h("span", {}, "P 지정구역"), h("span", {}, "▧ 금지구역"), h("span", {}, "┄ 구역 밖")));
  }

  ctx.showScreen = show;
  ctx.startPhoto = startPhoto;
  // 결과에서 사진을 찍고 돌아온 뒤 같은 기록에 사진이 붙었는지 확인할 때 쓴다(e2e도 사용)
  ctx.photoState = () => ({ ...photo, screen: current });

  return {
    screen: { show() {}, hide() { clearTimeout(timer); } },
  };
}

function svgEl(tag, attrs = {}, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
