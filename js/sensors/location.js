/**
 * watchPosition 수집기. 페이지가 열려 있는 동안 계속 켜 두면 다음 측정 때 GPS가 이미 수렴해 있다.
 */
export class LocationSensor {
  constructor({ keepSeconds = 180 } = {}) {
    this.keep = keepSeconds;
    this.fixes = [];
    this.watchId = null;
    this.lastError = null;
    this.listeners = new Set();
    this.pending = false;
  }

  static supported() {
    return typeof navigator !== "undefined" && "geolocation" in navigator;
  }

  get running() {
    return this.watchId != null;
  }

  start() {
    if (this.watchId != null || !LocationSensor.supported()) return;
    this.watchId = navigator.geolocation.watchPosition(
      (p) => this.add(p),
      (err) => this.fail(err),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
  }

  add(p) {
    // 판정의 시간 기준을 Date.now()로 통일하려고 수신 시각을 t로 쓴다.
    // position.timestamp는 브라우저에 따라 캐시된 위치의 시각일 수 있어서 따로 남겨만 둔다.
    const now = Date.now();
    const fix = {
      lat: p.coords.latitude,
      lon: p.coords.longitude,
      accuracy: p.coords.accuracy,
      t: now,
      posTimestamp: p.timestamp,
    };
    // watch와 requestFresh가 같은 위치 하나를 둘 다 넘겨줄 수 있다. 두 번 세면 위치 수만 늘고
    // 퍼짐(spread)은 줄어 실제보다 확실해 보이니, 시각과 좌표가 같으면 버린다
    const dup = this.fixes.some((f) => f.posTimestamp === fix.posTimestamp && f.lat === fix.lat && f.lon === fix.lon);
    if (dup) return;
    this.fixes.push(fix);
    this.fixes = this.fixes.filter((f) => now - f.t <= this.keep * 1000);
    this.lastError = null;
    this.listeners.forEach((cb) => cb(fix));
  }

  fail(err) {
    this.lastError = err;
    this.listeners.forEach((cb) => cb(null, err));
  }

  /**
   * 새 위치를 한 번 강제로 요청한다.
   * iOS Safari는 휴대폰이 가만히 있으면 watchPosition 콜백을 10초에 한 번 꼴로 줄여서(현장에서 확인)
   * 거치대에 꽂고 연속으로 재면 위치가 모자랐다. maximumAge 0이면 캐시 말고 새로 받는다.
   * 이미 요청 중이면 겹쳐 보내지 않는다.
   */
  requestFresh() {
    if (this.pending || !LocationSensor.supported()) return;
    this.pending = true;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        this.pending = false;
        this.add(p);
      },
      (err) => {
        this.pending = false;
        // 타임아웃 한 번은 흔해서 상태 표시를 오류로 바꾸지 않는다. 권한 거부만 알린다
        if (err.code === 1) this.fail(err);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 },
    );
  }

  stop() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
  }

  recent(windowSec, now = Date.now()) {
    return this.fixes.filter((f) => (now - f.t) / 1000 <= windowSec);
  }

  latest() {
    return this.fixes[this.fixes.length - 1] ?? null;
  }

  onUpdate(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export function geoErrorText(err) {
  if (!err) return "";
  return { 1: "위치 권한이 거부됐습니다.", 2: "위치를 확인할 수 없습니다.", 3: "위치 응답 시간 초과" }[err.code] ?? err.message;
}
