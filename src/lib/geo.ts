export interface GeoCoords {
  lat: number;
  lng: number;
  accuracy?: number;
  timestamp: number;
}

const LAST_GEO_KEY = 'ziyarat_last_geo';
const DEFAULT_MAX_AGE_MS = 30 * 60_000; // 30 minutes

export function saveLastKnownGeo(coords: { lat: number; lng: number; accuracy?: number }): void {
  try {
    const payload: GeoCoords = {
      lat: coords.lat,
      lng: coords.lng,
      accuracy: coords.accuracy,
      timestamp: Date.now(),
    };
    localStorage.setItem(LAST_GEO_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function loadLastKnownGeo(maxAgeMs = DEFAULT_MAX_AGE_MS): GeoCoords | null {
  try {
    const raw = localStorage.getItem(LAST_GEO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GeoCoords>;
    if (
      typeof parsed.lat !== 'number' ||
      typeof parsed.lng !== 'number' ||
      typeof parsed.timestamp !== 'number'
    ) {
      return null;
    }
    if (Date.now() - parsed.timestamp > maxAgeMs) return null;
    return {
      lat: parsed.lat,
      lng: parsed.lng,
      accuracy: typeof parsed.accuracy === 'number' ? parsed.accuracy : undefined,
      timestamp: parsed.timestamp,
    };
  } catch {
    return null;
  }
}

export function getGeoErrorMessage(err: GeolocationPositionError | null | undefined): string {
  if (!err) return 'تعذر تحديد موقعك حالياً — يمكنك اختيار الحي من الفلتر.';
  switch (err.code) {
    case 1: // PERMISSION_DENIED
      return 'تم رفض صلاحية الموقع — فعّلها دائماً من إعدادات المتصفح لهذا الموقع أو اختر الحي.';
    case 2: // POSITION_UNAVAILABLE
      return 'إشارة الموقع غير متاحة حالياً (تأكد من تفعيل GPS) — يمكنك اختيار الحي.';
    case 3: // TIMEOUT
      return 'انتهت مهلة تحديد الموقع (ربما داخل مبنى) — أعد المحاولة أو اختر الحي.';
    default:
      return 'تعذر تحديد موقعك حالياً — يمكنك اختيار الحي من الفلتر.';
  }
}

/**
 * Requests current position with smart caching (`maximumAge: 60s`) and
 * automatic low-accuracy fallback on timeout inside buildings.
 */
export function requestCurrentPosition(
  onSuccess: (coords: { lat: number; lng: number; accuracy?: number }) => void,
  onError: (message: string, err?: GeolocationPositionError) => void,
  options?: { maxAgeMs?: number; timeoutMs?: number; exactForSave?: boolean }
): void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onError('المتصفح لا يدعم تحديد الموقع — يمكنك اختيار الحي من الفلتر.');
    return;
  }

  const maxAge = options?.exactForSave ? 0 : (options?.maxAgeMs ?? 60_000);
  const timeout = options?.timeoutMs ?? 12_000;

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const coords = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      };
      saveLastKnownGeo(coords);
      onSuccess(coords);
    },
    (err) => {
      // If high-accuracy GPS times out (common inside Jeddah towers), retry once with network/Wi-Fi accuracy
      if (err.code === 3 && !options?.exactForSave) {
        navigator.geolocation.getCurrentPosition(
          (pos2) => {
            const coords = {
              lat: pos2.coords.latitude,
              lng: pos2.coords.longitude,
              accuracy: pos2.coords.accuracy,
            };
            saveLastKnownGeo(coords);
            onSuccess(coords);
          },
          (err2) => onError(getGeoErrorMessage(err2), err2),
          { enableHighAccuracy: false, timeout: 8_000, maximumAge: 5 * 60_000 }
        );
        return;
      }
      onError(getGeoErrorMessage(err), err);
    },
    { enableHighAccuracy: true, timeout, maximumAge: maxAge }
  );
}
