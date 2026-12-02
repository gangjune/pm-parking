/**
 * 현장 설정 파일(data/preset.json).
 * 설정은 기기 브라우저마다 localStorage에 따로 있어서, 현장에서 맞춘 값을 다른 기기나
 * 홈 화면 앱(Safari와 저장소가 따로)으로 옮기려고 파일로 뺀다.
 */
import { defaultConfig, applyReference } from "./config.js";
import { rad2deg } from "./math.js";

export const PRESET_VERSION = 1;

// 휴대폰이 거치대에 꽂힌 각도와 브라우저의 중력 부호에 묶인 값.
// 다른 휴대폰에 그대로 쓰면 기울기가 엉뚱하게 읽히는데 보정됨으로 보여서, 설정과 따로 불러오게 한다
export const CALIB_KEYS = ["phoneMount", "mountFrame", "referenceLean", "minLean", "maxLean"];

const isNum = Number.isFinite;
const isVec = (v) => v && isNum(v.x) && isNum(v.y) && isNum(v.z);
const deg1 = (r) => (isNum(r) ? Math.round(rad2deg(r) * 10) / 10 : null);

/**
 * 설정은 기본값과 다른 것만 담는다. 파일을 열었을 때 현장에서 바꾼 값만 보이고,
 * 나중에 코드 기본값이 바뀌어도 손대지 않은 항목은 새 기본값을 따르게 하려고.
 */
export function makePreset(cfg, bias, sign, note = "", now = Date.now()) {
  const def = defaultConfig();
  const settings = {};
  for (const k of Object.keys(def)) {
    if (CALIB_KEYS.includes(k)) continue;
    if (JSON.stringify(cfg[k]) !== JSON.stringify(def[k])) settings[k] = cfg[k];
  }
  const calibration = { sign: sign ?? null, bias: bias ?? null };
  for (const k of CALIB_KEYS) calibration[k] = cfg[k] ?? null;
  return {
    version: PRESET_VERSION,
    savedAt: new Date(now).toISOString(),
    note,
    // 사람이 파일을 열어 볼 때용. 불러올 때는 쓰지 않는다(각도는 내부에서 라디안이라 읽기 어려워서)
    summary: {
      mode: cfg.phoneMount === "handlebar" ? "핸들 거치대" : "발판(데크)",
      referenceLeanDeg: deg1(cfg.referenceLean),
      passBandDeg: [deg1(cfg.minLean), deg1(cfg.maxLean)],
      kickstandSide: cfg.kickstandSide,
    },
    settings,
    calibration,
  };
}

/** 저장소에서 받은 파일을 검사한다. 모르는 키나 타입이 다른 값은 버린다. 형식이 아예 틀리면 Error */
export function parsePreset(obj) {
  if (!obj || typeof obj !== "object" || obj.version !== PRESET_VERSION) {
    throw new Error("현장 설정 파일 형식이 아닙니다.");
  }
  const def = defaultConfig();
  const settings = {};
  for (const [k, v] of Object.entries(obj.settings ?? {})) {
    if (!(k in def) || CALIB_KEYS.includes(k)) continue;
    const d = def[k];
    const ok = d === null ? v === null || typeof v === "object" : typeof v === typeof d && (typeof v !== "number" || isNum(v));
    if (ok) settings[k] = v;
  }

  const c = obj.calibration;
  let calibration = null;
  if (c && typeof c === "object") {
    const frameOk = c.mountFrame == null || (isVec(c.mountFrame.b) && isVec(c.mountFrame.f) && isVec(c.mountFrame.d));
    const biasOk = c.bias == null || (isNum(c.bias.roll) && isNum(c.bias.pitch));
    const ok = ["handlebar", "deck"].includes(c.phoneMount) && frameOk && biasOk
      && (c.referenceLean == null || isNum(c.referenceLean)) && isNum(c.minLean) && isNum(c.maxLean) && c.minLean < c.maxLean
      && (c.sign == null || c.sign === 1 || c.sign === -1);
    const usable = c.phoneMount === "handlebar" ? c.mountFrame != null && c.sign != null : c.bias != null && c.sign != null;
    if (ok && usable) calibration = c;
  }
  return { savedAt: obj.savedAt ?? null, note: typeof obj.note === "string" ? obj.note : "", settings, calibration };
}

/** 설정만 덮어쓴다. 여유각이 바뀌었을 수 있으니 이 기기의 기준 θ로 통과 구간을 다시 잡는다 */
export function applyPresetSettings(cfg, settings) {
  const next = { ...cfg, ...settings };
  return next.referenceLean != null ? applyReference(next, next.referenceLean) : next;
}

/** 보정값까지. 통과 구간은 파일을 만든 기기 것을 그대로 쓴다(같은 파일의 설정과 짝이 맞는 값) */
export function applyPresetCalibration(cfg, calibration) {
  const next = { ...cfg };
  for (const k of CALIB_KEYS) next[k] = calibration[k];
  if (next.mountFrame) next.mountFrame = { ...next.mountFrame, fromPreset: true };
  const bias = calibration.bias ? { ...calibration.bias, fromPreset: true } : null;
  return { cfg: next, bias, sign: calibration.sign };
}
