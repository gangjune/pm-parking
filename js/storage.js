import { defaultConfig } from "./core/config.js";

const K = {
  config: "pm.config.v1",
  bias: "pm.bias.v1",
  sign: "pm.gravitySign.v1",
  zones: "pm.zones.v1",
  logs: "pm.logs.v1",
};

function read(key, fallback) {
  try {
    const s = localStorage.getItem(key);
    return s == null ? fallback : JSON.parse(s);
  } catch {
    return fallback;
  }
}

/** 용량 초과면 false. 원시 데이터가 쌓이면 localStorage(보통 5 MB)를 넘길 수 있다 */
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// 저장된 설정을 기본값 위에 덮어쓴다. 버전이 올라가며 새로 생긴 키는 기본값을 받게 하려고.
export const loadConfig = () => ({ ...defaultConfig(), ...read(K.config, {}) });
export const saveConfig = (c) => write(K.config, c);
export const resetConfig = () => localStorage.removeItem(K.config);
/** 처음 여는 기기에만 현장 설정 파일을 자동으로 넣으려고 쓴다 */
export function hasStoredConfig() {
  try {
    return localStorage.getItem(K.config) !== null;
  } catch {
    return true;
  }
}

export const loadBias = () => read(K.bias, null);
export const saveBias = (b) => write(K.bias, b);

export const loadSign = () => read(K.sign, null);
export const saveSign = (s) => write(K.sign, s);

export const loadZones = () => read(K.zones, []);
/** 이 브라우저에 구역을 한 번이라도 저장했나. 처음 여는 기기에만 기본 구역 파일을 자동으로 넣으려고 쓴다 */
export function hasStoredZones() {
  try {
    return localStorage.getItem(K.zones) !== null;
  } catch {
    return true; // 저장소를 못 읽으면 자동으로 넣지 않는다
  }
}
export const saveZones = (z) => write(K.zones, z);

export const loadLogs = () => read(K.logs, []);
export const saveLogs = (l) => write(K.logs, l);

export function clearCalibration() {
  localStorage.removeItem(K.bias);
  localStorage.removeItem(K.sign);
}
