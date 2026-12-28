import { getRiyadhTodayDateStr, haversineKm } from '../../shared/utils';

export interface CalendarEventInput {
  title: string;
  description?: string;
  location?: string;
  startIso: string;
  durationMinutes?: number;
}

function toIcsUtc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

export function downloadIcsEvent(ev: CalendarEventInput): void {
  const start = new Date(ev.startIso);
  if (Number.isNaN(start.getTime())) return;
  const end = new Date(start.getTime() + (ev.durationMinutes ?? 45) * 60 * 1000);
  const uid = `${Date.now()}-${Math.random().toString(36).slice(2)}@ziyarat`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ziyarat//Jeddah Job Search//AR',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(new Date())}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(ev.title)}`,
    ev.description ? `DESCRIPTION:${escapeIcsText(ev.description)}` : '',
    ev.location ? `LOCATION:${escapeIcsText(ev.location)}` : '',
    'BEGIN:VALARM',
    'TRIGGER:-PT30M',
    'ACTION:DISPLAY',
    'DESCRIPTION:تذكير من تطبيق زيارات',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);

  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ziyarat-${getRiyadhTodayDateStr(start)}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildGoogleCalendarUrl(ev: CalendarEventInput): string {
  const start = new Date(ev.startIso);
  if (Number.isNaN(start.getTime())) return 'https://calendar.google.com/calendar/render?action=TEMPLATE';
  const end = new Date(start.getTime() + (ev.durationMinutes ?? 45) * 60 * 1000);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: ev.title,
    dates: `${toIcsUtc(start)}/${toIcsUtc(end)}`,
  });
  if (ev.description) params.set('details', ev.description);
  if (ev.location) params.set('location', ev.location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

// --- Client-side Multi-Stop Route Optimizer (Nearest-Neighbor + 2-opt on Haversine) ---
export interface RoutePoint {
  id: string;
  lat: number;
  lng: number;
}

export function optimizeRoute<T extends RoutePoint>(
  stops: T[],
  origin?: { lat: number; lng: number } | null
): { ordered: T[]; totalKm: number } {
  if (stops.length <= 1) {
    const d =
      stops.length === 1 && origin
        ? haversineKm(origin.lat, origin.lng, stops[0].lat, stops[0].lng)
        : 0;
    return { ordered: [...stops], totalKm: Math.round(d * 10) / 10 };
  }

  // 1) Nearest-neighbor greedy construction
  const remaining = [...stops];
  const ordered: T[] = [];
  let curLat = origin?.lat ?? remaining[0].lat;
  let curLng = origin?.lng ?? remaining[0].lng;

  if (!origin) {
    ordered.push(remaining.shift()!);
  }

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineKm(curLat, curLng, remaining[i].lat, remaining[i].lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0];
    ordered.push(next);
    curLat = next.lat;
    curLng = next.lng;
  }

  // 2) 2-opt local improvement
  const pathLen = (arr: T[]): number => {
    let total = origin ? haversineKm(origin.lat, origin.lng, arr[0].lat, arr[0].lng) : 0;
    for (let i = 0; i < arr.length - 1; i++) {
      total += haversineKm(arr[i].lat, arr[i].lng, arr[i + 1].lat, arr[i + 1].lng);
    }
    return total;
  };

  let improved = true;
  let iterations = 0;
  while (improved && iterations < 50) {
    improved = false;
    iterations++;
    const baseDist = pathLen(ordered);
    for (let i = 0; i < ordered.length - 1; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        const candidate = [
          ...ordered.slice(0, i),
          ...ordered.slice(i, j + 1).reverse(),
          ...ordered.slice(j + 1),
        ];
        if (pathLen(candidate) + 0.01 < baseDist) {
          ordered.splice(0, ordered.length, ...candidate);
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
  }

  return {
    ordered,
    totalKm: Math.round(pathLen(ordered) * 10) / 10,
  };
}

export function buildMultiStopGoogleMapsUrl(
  stops: RoutePoint[],
  origin?: { lat: number; lng: number } | null
): string {
  if (stops.length === 0) return 'https://www.google.com/maps';
  const capped = stops.slice(0, 9);
  const dest = capped[capped.length - 1];
  const waypoints = capped.slice(0, -1).map((s) => `${s.lat},${s.lng}`).join('|');
  const params = new URLSearchParams({
    api: '1',
    destination: `${dest.lat},${dest.lng}`,
    travelmode: 'driving',
  });
  if (origin) {
    params.set('origin', `${origin.lat},${origin.lng}`);
  }
  if (waypoints) {
    params.set('waypoints', waypoints);
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
