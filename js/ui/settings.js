import { deg2rad, rad2deg } from "../core/math.js";
import { defaultConfig, applyGeometry } from "../core/config.js";
import { makePreset, parsePreset, applyPresetSettings, applyPresetCalibration } from "../core/preset.js";
import * as store from "../storage.js";
import { $, h, fmt, toast, download } from "./util.js";

const PRESET_URL = "data/preset.json";

const num = (key, label, unit, hint, { toUI = (v) => v, fromUI = (v) => v, step = "any" } = {}) => ({ key, label, unit, hint, type: "number", toUI, fromUI, step });
const deg = (key, label, hint) => num(key, label, "°", hint, { toUI: rad2deg, fromUI: deg2rad, step: "0.1" });
const pct = (key, label, hint) => num(key, label, "%", hint, { toUI: (v) => v * 100, fromUI: (v) => v / 100, step: "1" });
const sel = (key, label, options, hint) => ({ key, label, type: "select", options, hint });

const GROUPS = [
  {
    title: "위치",
    fields: [
      sel("zonePolicy", "구역 정책", [["designatedZonesOnly", "지정 구역에서만 반납"], ["anywhereExceptForbidden", "금지구역만 피하면 반납"]]),
      sel("accuracyModel", "정확도 해석", [["drms", "2D RMS (iOS 해석, 가장 보수적)"], ["cep68", "68% 반경 (Android 해석)"], ["p95", "95% 반경 (웹 명세)"]],
        "브라우저가 주는 정확도 값이 어떤 신뢰수준인지 플랫폼마다 다릅니다. 실측 비교로 고르세요."),
      num("maxMedianAccuracy", "허용 최대 정확도", "m", "이보다 나쁘면 구역 판정 없이 사진으로 넘깁니다."),
      num("minFixCount", "최소 위치 수", "개", "", { step: "1" }),
      num("locationWindow", "위치 사용 구간", "초", "이보다 오래된 위치는 버립니다. 걸어오던 위치가 섞이지 않게."),
      pct("allowedPassProbability", "허용구역 통과 확률"),
      pct("forbiddenPassProbability", "금지구역 통과 상한"),
      pct("forbiddenFailProbability", "금지구역 확정 확률"),
      num("outsideFailSigmas", "구역 밖 확정 거리", "σ", "가장 가까운 허용구역이 이만큼 멀어야 구역 밖(✕)으로 표시합니다. 넘어짐과 무관해서 판정은 사진입니다."),
    ],
  },
  {
    title: "정지",
    fields: [
      num("stillGyroThreshold", "회전 속도 상한", "rad/s", "", { step: "0.001" }),
      num("stillAccelThreshold", "선가속도 상한", "g", "", { step: "0.001" }),
      num("stillDuration", "정지 유지 시간", "초", "", { step: "0.1" }),
      num("stillTimeout", "최대 대기 시간", "초", "이 시간 안에 멈추지 않으면 흔들린 폭으로 넘어질 위험을 판정합니다.", { step: "1" }),
      num("swayWindow", "흔들림을 볼 구간", "초", "대기 시간이 끝나기 전 이만큼의 기울기 범위를 봅니다.", { step: "0.5" }),
    ],
  },
  {
    title: "자세",
    fields: [
      sel("kickstandSide", "스탠드 위치(뒤에서 볼 때)", [["left", "왼쪽"], ["right", "오른쪽"]]),
      deg("fallenLean", "넘어졌다고 볼 좌우 기울기", "이보다 옆으로 누우면 기울기 판정 없이 넘어짐으로 봅니다."),
      deg("maxPlacementPitch", "데크 위로 볼 앞뒤 각도 상한", "이보다 앞뒤로 서 있으면 휴대폰이 손에 있는 것으로 보고 사진으로 넘깁니다."),
      deg("minLean", "좌우 기울기 하한 θmin", "이보다 작으면 바퀴 쪽으로 넘어질 수 있습니다."),
      deg("maxLean", "좌우 기울기 상한 θmax", "이보다 크면 스탠드 쪽으로 넘어갈 수 있습니다."),
      deg("maxAbsPitch", "앞뒤 경사 상한"),
      deg("angleTolerance", "경계 애매 구간", "임계값에서 이 폭 안이면 통과도 거부도 아닌 사진으로 넘깁니다."),
      deg("refLowerMargin", "기준 자세 아래 여유", "보정 탭에서 기준 자세를 저장하면 θmin = 기준 θ − 이 값(최소 2°)"),
      deg("refUpperMargin", "기준 자세 위 여유", "θmax = 기준 θ + 이 값"),
    ],
  },
];

const GEO_FIELDS = [
  num("h", "접지선~무게중심 h", "m", "", { step: "0.01" }),
  num("d", "접지선~스탠드 끝 d", "m", "무게중심 앞뒤 위치에서의 실효 거리", { step: "0.01" }),
  num("phi", "평지 스탠드 기울기 φ", "°", "평평한 바닥에서 이 앱으로 잰 좌우 기울기", { toUI: rad2deg, fromUI: deg2rad, step: "0.1" }),
  num("m", "질량 m", "kg", "", { step: "0.1" }),
];

function inputFor(f, value) {
  const id = `set-${f.key}`;
  const control = f.type === "select"
    ? h("select", { id, name: f.key }, ...f.options.map(([v, t]) => h("option", { value: v, selected: v === value }, t)))
    : h("input", { id, name: f.key, type: "number", inputmode: "decimal", step: f.step, value: round(f.toUI(value)) });
  return h("div", { class: "row" },
    h("label", { for: id }, `${f.label}${f.unit ? ` (${f.unit})` : ""}`, f.hint ? h("small", {}, f.hint) : null),
    control,
  );
}

const round = (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : "");

export function initSettings(ctx) {
  const form = $("#settingsForm");

  function render() {
    const cfg = ctx.state.cfg;
    const geo = cfg.geometry ?? { h: 0.5, d: 0.25, phi: deg2rad(10), m: 25 };
    const useGeo = cfg.geometry != null;

    const geoSet = h("fieldset", {},
      h("legend", {}, "킥보드 실측값"),
      h("div", { class: "row" },
        h("label", { for: "set-useGeometry" }, "실측값으로 θ 구간 계산", h("small", {}, "켜면 위의 θmin, θmax 대신 넘기는 데 드는 에너지와 스탠드 여유로 구간을 정합니다.")),
        h("input", { id: "set-useGeometry", type: "checkbox", checked: useGeo, style: "width: 28px; height: 28px; justify-self: end" }),
      ),
      ...GEO_FIELDS.map((f) => inputFor({ ...f, key: `geo-${f.key}` }, geo[f.key])),
      inputFor(num("requiredTipEnergy", "넘기는 데 필요한 최소 에너지", "J", "실제로 밀어서 넘어뜨려 보며 정하세요.", { step: "0.1" }), cfg.requiredTipEnergy),
      inputFor(pct("standMargin", "스탠드 끝 여유"), cfg.standMargin),
      h("p", { class: "computed", id: "geoComputed" }),
    );

    const misc = h("fieldset", {},
      h("legend", {}, "기록과 알림"),
      h("div", { class: "row" },
        h("label", { for: "set-saveRawMotion" }, "원시 모션 데이터 저장", h("small", {}, "측정마다 마지막 5초 원시값을 남깁니다. 저장 공간을 씁니다.")),
        h("input", { id: "set-saveRawMotion", type: "checkbox", checked: cfg.saveRawMotion, style: "width: 28px; height: 28px; justify-self: end" }),
      ),
      h("div", { class: "row" },
        h("label", { for: "set-sound" }, "결과 알림음", h("small", {}, "측정이 끝나면 결과별로 다른 소리를 냅니다. Android는 진동도 같이 옵니다.")),
        h("input", { id: "set-sound", type: "checkbox", checked: cfg.sound, style: "width: 28px; height: 28px; justify-self: end" }),
      ),
      h("div", { class: "row" },
        h("label", {}, "NFC 바인딩", h("small", {}, "웹 버전에서는 구현하지 않았습니다. iPhone 브라우저는 Web NFC를 지원하지 않습니다.")),
        h("input", { type: "checkbox", disabled: true, style: "width: 28px; height: 28px; justify-self: end" }),
      ),
    );

    form.replaceChildren(
      ...GROUPS.map((g) => h("fieldset", {}, h("legend", {}, g.title), ...g.fields.map((f) => inputFor(f, cfg[f.key])))),
      geoSet,
      misc,
    );
    syncGeo();
  }

  function collect() {
    const cfg = { ...ctx.state.cfg };
    const bad = [];
    const readNum = (f, key = f.key) => {
      const raw = form.elements[key]?.value;
      const v = Number(raw);
      if (raw === "" || !Number.isFinite(v)) bad.push(f.label);
      return f.fromUI(v);
    };
    for (const g of GROUPS) {
      for (const f of g.fields) {
        cfg[f.key] = f.type === "select" ? form.elements[f.key].value : readNum(f);
      }
    }
    const useGeo = $("#set-useGeometry").checked;
    cfg.requiredTipEnergy = readNum(num("requiredTipEnergy", "최소 에너지"));
    cfg.standMargin = readNum(pct("standMargin", "스탠드 끝 여유"));
    if (useGeo) {
      const geo = {};
      for (const f of GEO_FIELDS) geo[f.key] = readNum({ ...f }, `geo-${f.key}`);
      cfg.geometry = geo;
    } else {
      cfg.geometry = null;
    }
    cfg.saveRawMotion = $("#set-saveRawMotion").checked;
    cfg.sound = $("#set-sound").checked;
    return { cfg: useGeo && !bad.length ? applyGeometry(cfg) : cfg, bad };
  }

  function syncGeo() {
    const useGeo = $("#set-useGeometry")?.checked;
    for (const k of ["minLean", "maxLean"]) {
      const el = form.elements[k];
      if (el) el.disabled = !!useGeo;
    }
    const out = $("#geoComputed");
    if (!out) return;
    if (!useGeo) {
      out.textContent = "";
      return;
    }
    const { cfg, bad } = collect();
    out.textContent = bad.length
      ? `숫자를 확인하세요: ${bad.join(", ")}`
      : `계산된 구간: θmin ${fmt(rad2deg(cfg.minLean), 2)}°, θmax ${fmt(rad2deg(cfg.maxLean), 2)}°`;
  }

  form.addEventListener("input", syncGeo);

  $("#btnSaveSettings").addEventListener("click", () => {
    const { cfg, bad } = collect();
    if (bad.length) return toast(`숫자를 확인하세요: ${bad.join(", ")}`, 4000);
    if (cfg.minLean >= cfg.maxLean) return toast("θmin이 θmax보다 작아야 합니다.", 4000);
    ctx.state.cfg = cfg;
    store.saveConfig(cfg);
    ctx.emit("config-changed");
    render();
    toast("설정을 저장했습니다.");
  });

  $("#btnResetSettings").addEventListener("click", () => {
    store.resetConfig();
    ctx.state.cfg = defaultConfig();
    ctx.emit("config-changed");
    render();
    toast("기본값으로 되돌렸습니다.");
  });

  // ---- 현장 설정 파일 ----
  async function fetchPreset() {
    // GitHub Pages 캐시(10분쯤) 때문에 막 올린 파일을 못 받는 일이 없게 재검증을 강제한다
    const res = await fetch(PRESET_URL, { cache: "no-cache" });
    if (res.status === 404) throw new Error("저장소에 data/preset.json이 없습니다.");
    if (!res.ok) throw new Error(`현장 설정 파일을 받지 못했습니다(HTTP ${res.status}).`);
    let obj;
    try {
      obj = await res.json();
    } catch {
      throw new Error("data/preset.json을 읽지 못했습니다. 앱에서 내보낸 파일인지 확인하세요.");
    }
    return parsePreset(obj);
  }

  const describe = (p) => {
    const when = p.savedAt ? new Date(p.savedAt).toLocaleString("ko-KR") : "저장 시각 없음";
    const n = Object.keys(p.settings).length;
    return `${when} 파일${p.note ? `(${p.note})` : ""}, 바꾼 설정 ${n}개${p.calibration ? ", 보정값 있음" : ", 보정값 없음"}`;
  };

  function useSettings(p) {
    ctx.state.cfg = applyPresetSettings(ctx.state.cfg, p.settings);
    store.saveConfig(ctx.state.cfg);
    ctx.emit("config-changed");
    render();
  }

  function useCalibration(p) {
    const r = applyPresetCalibration(ctx.state.cfg, p.calibration);
    ctx.state.cfg = r.cfg;
    store.saveConfig(r.cfg);
    // 거치대 파일엔 발판 오프셋이 없다. 이 기기에 있던 발판 보정은 지우지 않고 둔다
    if (r.bias) {
      ctx.state.bias = r.bias;
      store.saveBias(r.bias);
    }
    ctx.state.sign = r.sign;
    store.saveSign(r.sign);
    ctx.emit("config-changed");
    ctx.emit("calib-changed");
    render();
  }

  $("#btnPresetExport").addEventListener("click", () => {
    const preset = makePreset(ctx.state.cfg, ctx.state.bias, ctx.state.sign, $("#presetNote").value.trim());
    // 이름을 고정해 둬야 저장소에 올릴 때 이름을 바꾸지 않아도 된다
    download("preset.json", JSON.stringify(preset, null, 1));
    $("#presetInfo").textContent = ctx.isCalibrated()
      ? "preset.json을 받았습니다. 저장소의 data 폴더에 올리세요."
      : "preset.json을 받았습니다. 아직 보정 전이라 보정값은 불러와도 쓸 수 없습니다.";
  });

  $("#btnPresetSettings").addEventListener("click", async () => {
    try {
      const p = await fetchPreset();
      useSettings(p);
      $("#presetInfo").textContent = `설정을 불러왔습니다. ${describe(p)}`;
      toast("현장 설정을 불러왔습니다.");
    } catch (e) {
      $("#presetInfo").textContent = e.message;
    }
  });

  $("#btnPresetCalib").addEventListener("click", async () => {
    try {
      const p = await fetchPreset();
      if (!p.calibration) {
        $("#presetInfo").textContent = `파일에 쓸 수 있는 보정값이 없습니다. ${describe(p)}`;
        return;
      }
      if (!confirm("파일을 만든 휴대폰을 같은 거치대 위치에 꽂았을 때만 맞는 값입니다. 이 기기의 보정값을 덮어쓸까요?")) return;
      useSettings(p);
      useCalibration(p);
      $("#presetInfo").textContent = `설정과 보정값을 불러왔습니다. ${describe(p)}. 킥보드를 세워 두고 판정 탭 미리보기의 θ가 기준과 비슷한지 한 번 확인하세요.`;
      toast("현장 설정과 보정값을 불러왔습니다.");
    } catch (e) {
      $("#presetInfo").textContent = e.message;
    }
  });

  // 처음 여는 기기는 설정만 자동으로. 보정값은 휴대폰마다 달라서 사람이 골라야 한다
  if (!store.hasStoredConfig()) {
    fetchPreset()
      .then((p) => {
        if (!Object.keys(p.settings).length) return;
        useSettings(p);
        $("#presetInfo").textContent = `처음 열어서 현장 설정을 자동으로 넣었습니다. ${describe(p)}`;
        toast("현장 설정 파일을 불러왔습니다. 보정은 따로 해야 합니다.", 4000);
      })
      .catch(() => { /* 파일이 없으면 기본값으로 시작 */ });
  }

  render();
  return render;
}
