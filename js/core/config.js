import { deg2rad, rad2deg } from "./math.js";
import { Geometry } from "./tilt.js";

/**
 * 판정 임계값. 내부는 전부 SI 단위·라디안이다(설정 화면에서만 도로 바꿔 보여준다).
 * 숫자는 출발점일 뿐이고 실험으로 다시 정해야 한다.
 */
export function defaultConfig() {
  return {
    // 위치
    zonePolicy: "designatedZonesOnly", // | "anywhereExceptForbidden"
    accuracyModel: "drms",
    // median accuracy가 이보다 크면 구역 판정을 하지 않는다. 오차가 구역보다 크면 결론이 늘 애매로 나와서
    // 이유를 분명히 말해주는 편이 낫다.
    maxMedianAccuracy: 10,
    // 위치 오차를 정확도와 퍼짐 중 큰 값으로 잡아서 개수가 적다고 과신하지는 않는다.
    // 2개부터는 서로 다르면 퍼짐으로 드러난다. 3개는 정지한 iOS에서 10초 안에 못 채운 적이 있다
    minFixCount: 2,
    // 걸어오는 동안 찍힌 fix가 섞이면 킥보드가 아니라 사용자 동선을 평균하게 돼서 최근 것만 쓴다
    locationWindow: 10,
    allowedPassProbability: 0.9,
    forbiddenPassProbability: 0.05,
    forbiddenFailProbability: 0.9,
    // 가장 가까운 허용구역이 kσ보다 멀 때만 구역 밖으로 확정한다.
    // 확률로 실패를 정하면 구역이 σ보다 작을 때 실제로 안에 있어도 p가 낮게 나와 정상 주차를 거부하게 된다.
    outsideFailSigmas: 3,
    gridHalfWidthSigmas: 4,
    gridSteps: 81,

    // 정지
    stillGyroThreshold: 0.03, // rad/s
    stillAccelThreshold: 0.02, // g
    stillDuration: 1.5, // s
    // 계속 흔들리면 이 시간이 지난 뒤 흔들린 폭으로 판정한다. 시연 중 기다리는 시간이라 짧게 잡았다
    stillTimeout: 12, // s
    // 정지하지 않을 때 마지막 몇 초의 기울기 폭을 본다. 짧은 진동 성분은 이동평균으로 걷어낸다
    swayWindow: 3, // s
    swaySmoothing: 0.25, // s

    // 자세
    kickstandSide: "left",
    // 휴대폰을 어디에 두고 재나. 핸들 거치대면 주행 지도를 보던 그대로 반납 측정까지 이어진다.
    // 대신 조향축이 뒤로 누워 있어서 핸들 꺾임에 따라 기울기가 몇 도 틀어진다.
    // 펴든 끝까지 꺾든 상관없고, 측정 때 핸들 상태가 보정 때와 같기만 하면 된다(시뮬레이션: ±10° 차이면 0.7~3° 오차)
    phoneMount: "handlebar", // "handlebar" | "deck"
    mountFrame: null, // 거치대 기준 자세에서 잡은 차체 축 {b, f, d}
    // 데크가 이만큼 옆으로 누우면 기울어진 게 아니라 이미 넘어진 것으로 본다
    fallenLean: deg2rad(45),
    // 앞뒤로 이보다 서 있으면 휴대폰이 데크 위가 아니라 손에 있는 것으로 보고 기울기를 믿지 않는다
    maxPlacementPitch: deg2rad(30),
    minLean: deg2rad(4),
    maxLean: deg2rad(20),
    // 바퀴가 안 잠기는 모델은 앞뒤 경사에서 굴러가며 스탠드 각이 바뀌어 넘어진다
    maxAbsPitch: deg2rad(4),
    // 임계값 근처는 센서 오차와 놓는 자세만으로 결과가 뒤집혀서 이 폭 안이면 애매로 돌린다
    angleTolerance: deg2rad(0.7),
    geometry: null, // {h, d, phi, m}
    // 평지에서 잰 기준 자세 θ(=φ). 보정 탭에서 원터치로 잰다. 실측 기하값 없이 시연용으로 통과 구간을 잡을 때 쓴다
    referenceLean: null,
    refLowerMargin: deg2rad(4),
    refUpperMargin: deg2rad(10),
    requiredTipEnergy: 1.0,
    standMargin: 0.2,

    // 바인딩 (웹 버전은 미구현)
    requireBinding: false,

    // 기록·피드백
    saveRawMotion: true,
    sound: true,
  };
}

/** 실측 기하값으로 θ 허용 구간을 다시 계산한다 */
export function applyGeometry(cfg) {
  if (!cfg.geometry) return cfg;
  return {
    ...cfg,
    minLean: Geometry.minLean(cfg.geometry, cfg.requiredTipEnergy),
    maxLean: Geometry.maxLean(cfg.geometry, cfg.standMargin),
  };
}

/**
 * 스탠드로 세운 킥보드는 보통 5° 넘게 기운다. 이보다 작으면 손으로 잡고 있었거나 휴대폰 축이 틀어진 것이라
 * 그대로 저장하면 통과 구간 전체가 엉뚱한 데 잡힌다(현장에서 0.0°가 저장된 적 있음).
 */
export const MIN_REFERENCE_LEAN = deg2rad(2);

/** 기준 θ를 저장해도 되는지. 문제가 있으면 사용자에게 보여줄 문장, 없으면 null */
export function referenceProblem(phi, mode, maxRef = Infinity) {
  const deg = `${rad2deg(phi).toFixed(1)}°`;
  if (!Number.isFinite(phi)) return "기울기를 읽지 못했습니다. 다시 해 보세요.";
  if (phi < 0) {
    return mode === "handlebar"
      ? `기준 θ가 ${deg}로 스탠드 반대쪽으로 나왔습니다. 설정 탭의 스탠드 위치가 맞는지, 휴대폰 화면이 타는 사람 쪽을 보는지 확인하세요.`
      : `기준 θ가 ${deg}로 스탠드 반대쪽으로 나왔습니다. 설정 탭의 스탠드 위치가 맞는지 확인하세요.`;
  }
  if (phi < MIN_REFERENCE_LEAN) {
    return `기준 θ가 ${deg}로 거의 똑바로 섰습니다. 스탠드로 세운 킥보드는 보통 5° 넘게 기웁니다. 킥보드를 손으로 잡고 있지 않았는지, 스탠드를 폈는지`
      + (mode === "handlebar" ? ", 휴대폰 한 변이 핸들과 나란한지 확인하세요." : " 확인하세요.");
  }
  if (phi > maxRef) {
    return `기준 θ가 ${deg}로 너무 큽니다. 휴대폰 한 변이 핸들과 나란하게 꽂혔는지, 킥보드를 스탠드로 세웠는지 확인하세요.`;
  }
  return null;
}

/**
 * 평지에서 잰 기준 θ로 통과 구간을 정한다.
 * 실측 기하값이 있으면 그쪽(에너지·스탠드 여유) 계산을 따르고 φ만 바꾼다.
 * 없으면 여유 각만 둔다. 시연용 간이 설정이라 하한이 너무 작아지지 않게 2°를 바닥으로 둔다.
 */
export function applyReference(cfg, phi) {
  const next = { ...cfg, referenceLean: phi };
  if (cfg.geometry) return applyGeometry({ ...next, geometry: { ...cfg.geometry, phi } });
  return {
    ...next,
    minLean: Math.max(MIN_REFERENCE_LEAN, phi - cfg.refLowerMargin),
    maxLean: phi + cfg.refUpperMargin,
  };
}
