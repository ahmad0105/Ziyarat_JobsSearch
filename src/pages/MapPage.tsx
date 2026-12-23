import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  ExternalLink,
  LocateFixed,
  MapPin,
  Navigation,
  Phone,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { Company, PipelineStatus } from '../../shared/types';
import {
  JEDDAH_DISTRICTS,
  PHONE_TYPE_LABELS,
  PIPELINE_LABELS,
  haversineKm,
} from '../../shared/utils';

interface MapPageProps {
  onOpenCompany: (id: string) => void;
}

interface ListResponse {
  items: Company[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// Minimal runtime shape for Google Maps JS API (loaded dynamically only when key is provided)
interface GMapInstance {
  getZoom: () => number | undefined;
  setZoom: (z: number) => void;
  panTo: (pos: { lat: number; lng: number }) => void;
  fitBounds: (bounds: unknown, padding?: number) => void;
  addListener: (event: string, cb: () => void) => { remove: () => void };
}

interface GMarkerInstance {
  setMap: (map: GMapInstance | null) => void;
  addListener: (event: string, cb: () => void) => void;
}

interface GWindow extends Window {
  gm_authFailure?: () => void;
  google?: {
    maps?: {
      Map: new (el: HTMLElement, opts: Record<string, unknown>) => GMapInstance;
      Marker: new (opts: Record<string, unknown>) => GMarkerInstance;
      LatLngBounds: new () => { extend: (pos: { lat: number; lng: number }) => void };
      SymbolPath: { CIRCLE: unknown };
    };
  };
}

const JEDDAH_CENTER = { lat: 21.5433, lng: 39.1728 };

function getEnvMapsKey(): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return (env?.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();
}

let activeScriptKey = '';
let mapsLoadPromise: Promise<void> | null = null;

function loadGoogleMapsScript(apiKey: string): Promise<void> {
  const win = window as GWindow;
  if (win.google?.maps && activeScriptKey === apiKey) {
    return Promise.resolve();
  }
  if (mapsLoadPromise && activeScriptKey === apiKey) {
    return mapsLoadPromise;
  }

  activeScriptKey = apiKey;
  mapsLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-ziyarat-gmaps="1"]');
    if (existing) existing.remove();

    (window as GWindow).gm_authFailure = () => {
      mapsLoadPromise = null;
      reject(new Error('تم رفض مفتاح Google Maps API — تأكد من تفعيل Maps JavaScript API وإضافة رابط الموقع في HTTP Referrers.'));
    };

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=ar&region=SA`;
    script.async = true;
    script.defer = true;
    script.dataset.ziyaratGmaps = '1';
    script.onload = () => {
      if ((window as GWindow).google?.maps) {
        resolve();
      } else {
        reject(new Error('لم يتم تهيئة خرائط Google بشكل صحيح'));
      }
    };
    script.onerror = () => {
      mapsLoadPromise = null;
      reject(new Error('تعذر تحميل Google Maps JS API — تحقق من المفتاح والاتصال'));
    };
    document.head.appendChild(script);
  });

  return mapsLoadPromise;
}

interface ClusterBucket {
  id: string;
  lat: number;
  lng: number;
  items: Company[];
}

function clusterCompanies(companies: Company[], zoom: number): ClusterBucket[] {
  if (zoom >= 15 || companies.length <= 1) {
    return companies.map((c) => ({
      id: c.id,
      lat: c.lat as number,
      lng: c.lng as number,
      items: [c],
    }));
  }

  // Grid-based clustering scaled by zoom level
  const cellDeg = (360 / Math.pow(2, zoom)) * 0.45;
  const buckets = new Map<string, Company[]>();

  for (const c of companies) {
    if (c.lat === null || c.lng === null) continue;
    const gx = Math.floor(c.lat / cellDeg);
    const gy = Math.floor(c.lng / cellDeg);
    const key = `${gx}:${gy}`;
    const list = buckets.get(key);
    if (list) list.push(c);
    else buckets.set(key, [c]);
  }

  const result: ClusterBucket[] = [];
  for (const [key, list] of buckets.entries()) {
    const avgLat = list.reduce((acc, x) => acc + (x.lat as number), 0) / list.length;
    const avgLng = list.reduce((acc, x) => acc + (x.lng as number), 0) / list.length;
    result.push({ id: key, lat: avgLat, lng: avgLng, items: list });
  }
  return result;
}

export function MapPage({ onOpenCompany }: MapPageProps) {
  const effectiveKey = getEnvMapsKey();

  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [clsFilter, setClsFilter] = useState<'active' | 'A' | 'B'>('active');
  const [statusFilter, setStatusFilter] = useState<'' | PipelineStatus>('');
  const [districtFilter, setDistrictFilter] = useState('');
  const districtSelectRef = useRef<HTMLSelectElement>(null);

  // Selected company on map
  const [selected, setSelected] = useState<Company | null>(null);

  // User location for sorting nearest companies in fallback or centering map
  const [userPos, setUserPos] = useState<{ lat: number; lng: number } | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  // Google Map state
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<GMapInstance | null>(null);
  const markersRef = useRef<GMarkerInstance[]>([]);
  const userMarkersRef = useRef<GMarkerInstance[]>([]);
  const [mapsReady, setMapsReady] = useState(false);
  const [mapsError, setMapsError] = useState<string | null>(null);
  const [zoomLevel, setZoomLevel] = useState(12);

  const fetchGeocodedCompanies = async () => {
    setLoading(true);
    setError(null);
    try {
      const first = await apiFetch<ListResponse>('/api/companies?class=active&limit=50&page=1');
      let all = [...first.items];
      const maxPages = Math.min(first.totalPages, 6);
      if (maxPages > 1) {
        const rest = await Promise.all(
          Array.from({ length: maxPages - 1 }, (_, idx) =>
            apiFetch<ListResponse>(`/api/companies?class=active&limit=50&page=${idx + 2}`)
          )
        );
        for (const r of rest) {
          all = all.concat(r.items);
        }
      }
      setCompanies(all.filter((c) => c.lat !== null && c.lng !== null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الشركات للخريطة');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchGeocodedCompanies();
  }, []);

  const filtered = useMemo(() => {
    return companies.filter((c) => {
      if (clsFilter === 'A' && c.company_class !== 'A') return false;
      if (clsFilter === 'B' && c.company_class !== 'B') return false;
      if (statusFilter && c.pipeline_status !== statusFilter) return false;
      if (districtFilter && c.district !== districtFilter) return false;
      return true;
    });
  }, [companies, clsFilter, statusFilter, districtFilter]);

  const nearestList = useMemo(() => {
    const origin = userPos ?? JEDDAH_CENTER;
    return filtered
      .map((c) => ({
        company: c,
        distanceKm: Number(haversineKm(origin.lat, origin.lng, c.lat as number, c.lng as number).toFixed(1)),
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [filtered, userPos]);

  // Load Google Maps script when key is available
  useEffect(() => {
    if (!effectiveKey) {
      setMapsReady(false);
      setMapsError(null);
      mapRef.current = null;
      return;
    }

    let cancelled = false;
    setMapsError(null);
    const prevAuthFailure = (window as GWindow).gm_authFailure;
    (window as GWindow).gm_authFailure = () => {
      if (!cancelled) {
        setMapsReady(false);
        setMapsError('تم رفض مفتاح Google Maps API — تأكد من تفعيل Maps JavaScript API وإضافة رابط الموقع في HTTP Referrers.');
      }
      prevAuthFailure?.();
    };
    loadGoogleMapsScript(effectiveKey)
      .then(() => {
        if (!cancelled) setMapsReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setMapsReady(false);
          setMapsError(err instanceof Error ? err.message : 'فشل تحميل خرائط Google');
        }
      });

    return () => {
      cancelled = true;
      (window as GWindow).gm_authFailure = prevAuthFailure;
    };
  }, [effectiveKey]);

  // Initialize Google Map instance
  useEffect(() => {
    if (!mapsReady || !mapElRef.current) return;
    const gmaps = (window as GWindow).google?.maps;
    if (!gmaps) return;

    const map = new gmaps.Map(mapElRef.current, {
      center: userPos ?? JEDDAH_CENTER,
      zoom: 12,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: true,
    });
    mapRef.current = map;

    const idleListener = map.addListener('idle', () => {
      const z = map.getZoom();
      if (typeof z === 'number') setZoomLevel(z);
    });

    return () => {
      idleListener.remove();
      markersRef.current.forEach((m) => m.setMap(null));
      markersRef.current = [];
      userMarkersRef.current.forEach((m) => m.setMap(null));
      userMarkersRef.current = [];
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsReady]);

  // Render blue dot marker for user's current location
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = (window as GWindow).google?.maps;
    if (!mapsReady || !map || !gmaps) return;

    userMarkersRef.current.forEach((m) => m.setMap(null));
    userMarkersRef.current = [];

    if (!userPos) return;

    const halo = new gmaps.Marker({
      position: userPos,
      map,
      clickable: false,
      icon: {
        path: gmaps.SymbolPath.CIRCLE,
        scale: 20,
        fillColor: '#2563eb',
        fillOpacity: 0.18,
        strokeColor: '#2563eb',
        strokeOpacity: 0.35,
        strokeWeight: 1,
      },
      zIndex: 998,
    });
    const dot = new gmaps.Marker({
      position: userPos,
      map,
      icon: {
        path: gmaps.SymbolPath.CIRCLE,
        scale: 7.5,
        fillColor: '#2563eb',
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2.5,
      },
      title: 'موقعي الحالي',
      zIndex: 999,
    });
    userMarkersRef.current.push(halo, dot);
  }, [mapsReady, userPos]);

  // Render clustered markers on Google Map
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = (window as GWindow).google?.maps;
    if (!mapsReady || !map || !gmaps) return;

    markersRef.current.forEach((m) => m.setMap(null));
    markersRef.current = [];

    const clusters = clusterCompanies(filtered, zoomLevel);

    for (const bucket of clusters) {
      if (bucket.items.length > 1) {
        const count = bucket.items.length;
        const marker = new gmaps.Marker({
          position: { lat: bucket.lat, lng: bucket.lng },
          map,
          label: {
            text: String(count),
            color: '#ffffff',
            fontWeight: 'bold',
            fontSize: '12px',
          },
          icon: {
            path: gmaps.SymbolPath.CIRCLE,
            scale: count >= 20 ? 22 : count >= 10 ? 19 : 16,
            fillColor: '#0f766e',
            fillOpacity: 0.92,
            strokeColor: '#ffffff',
            strokeWeight: 2,
          },
          title: `${count} شركة`,
        });
        marker.addListener('click', () => {
          const curZoom = map.getZoom() ?? 12;
          map.panTo({ lat: bucket.lat, lng: bucket.lng });
          map.setZoom(Math.min(curZoom + 2, 16));
        });
        markersRef.current.push(marker);
      } else {
        const comp = bucket.items[0];
        const fillColor =
          comp.company_class === 'A'
            ? '#059669'
            : comp.company_class === 'B'
            ? '#d97706'
            : '#78716c';
        const marker = new gmaps.Marker({
          position: { lat: bucket.lat, lng: bucket.lng },
          map,
          icon: {
            path: gmaps.SymbolPath.CIRCLE,
            scale: selected?.id === comp.id ? 11 : 8.5,
            fillColor,
            fillOpacity: 0.95,
            strokeColor: '#ffffff',
            strokeWeight: 2,
          },
          title: comp.name_display,
        });
        marker.addListener('click', () => {
          setSelected(comp);
          map.panTo({ lat: bucket.lat, lng: bucket.lng });
        });
        markersRef.current.push(marker);
      }
    }
  }, [mapsReady, filtered, zoomLevel, selected]);

  const handleLocateMe = () => {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError('تم رفض صلاحية الموقع — يمكنك اختيار الحي من الفلتر');
      districtSelectRef.current?.focus();
      return;
    }
    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserPos(coords);
        setGeoLoading(false);
        if (mapRef.current) {
          mapRef.current.panTo(coords);
          const curZoom = mapRef.current.getZoom();
          if (typeof curZoom !== 'number' || curZoom < 13) {
            mapRef.current.setZoom(13);
          }
        }
      },
      () => {
        setGeoLoading(false);
        setGeoError('تم رفض صلاحية الموقع — يمكنك اختيار الحي من الفلتر');
        districtSelectRef.current?.focus();
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleFocusOnMap = (comp: Company) => {
    setSelected(comp);
    if (mapRef.current && comp.lat !== null && comp.lng !== null) {
      mapRef.current.panTo({ lat: comp.lat, lng: comp.lng });
      mapRef.current.setZoom(16);
      mapElRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight">خريطة الشركات</h2>
          <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400">
            {loading ? 'جارٍ تحميل الإحداثيات...' : `${filtered.length} شركة بإحداثيات جغرافية في جدة`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={geoLoading}
            className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-xs sm:text-sm font-medium inline-flex items-center gap-1.5"
          >
            <LocateFixed className={`w-4 h-4 text-teal-700 dark:text-teal-400 ${geoLoading ? 'animate-pulse' : ''}`} />
            <span>موقعي</span>
          </button>
          <button
            type="button"
            onClick={fetchGeocodedCompanies}
            aria-label="تحديث"
            className="touch-target w-11 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filter Strip: Class (A / B / الكل) + Pipeline Status */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {[
            { id: 'active', label: 'الكل' },
            { id: 'A', label: 'فئة A' },
            { id: 'B', label: 'فئة B' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setClsFilter(tab.id as 'active' | 'A' | 'B')}
              className={`touch-target px-3.5 rounded-xl text-xs font-medium shrink-0 transition-colors ${
                clsFilter === tab.id
                  ? 'bg-teal-700 text-white'
                  : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <select
          aria-label="تصفية حسب المرحلة"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as '' | PipelineStatus)}
          className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs sm:text-sm font-medium"
        >
          <option value="">كل المراحل</option>
          {Object.entries(PIPELINE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>

        <select
          ref={districtSelectRef}
          aria-label="تصفية حسب الحي"
          value={districtFilter}
          onChange={(e) => {
            setDistrictFilter(e.target.value);
            if (e.target.value) setGeoError(null);
          }}
          className={`h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border text-xs sm:text-sm font-medium ${
            geoError
              ? 'border-amber-500 ring-2 ring-amber-400/50'
              : 'border-stone-200 dark:border-stone-800'
          }`}
        >
          <option value="">كل الأحياء</option>
          {JEDDAH_DISTRICTS.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
      </div>

      {geoError && (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs flex items-center justify-between gap-2">
          <span>{geoError}</span>
          <button
            type="button"
            onClick={() => setGeoError(null)}
            aria-label="إغلاق التنبيه"
            className="p-1 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Interactive Google Map OR Setup Guide + Nearest List */}
      {effectiveKey ? (
        <div className="space-y-3">
          {mapsError && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-sm">
              <span>{mapsError}</span>
            </div>
          )}

          <div className="relative rounded-2xl overflow-hidden border border-stone-200 dark:border-stone-800 bg-stone-100 dark:bg-stone-900">
            <div ref={mapElRef} className="w-full h-[55vh] min-h-[340px]" />
            {!mapsReady && !mapsError && (
              <div className="absolute inset-0 flex items-center justify-center bg-stone-100/80 dark:bg-stone-900/80 text-sm text-stone-600 dark:text-stone-300">
                جارٍ تحميل خرائط Google...
              </div>
            )}

            {/* Legend (moved left so it never overlaps fullscreen control) */}
            <div className="absolute top-3 left-3 px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-stone-900/95 text-stone-800 dark:text-stone-100 border border-stone-200 dark:border-stone-700 shadow-sm flex items-center gap-3 text-[11px] font-medium">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" /> فئة A
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-600" /> فئة B
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-teal-700" /> تجمع
              </span>
              {userPos && (
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-600" /> موقعي
                </span>
              )}
            </div>

            {/* Prominent Floating Locate-Me Button on the Map */}
            <button
              type="button"
              onClick={handleLocateMe}
              disabled={geoLoading}
              aria-label="تحديد موقعي على الخريطة"
              className={`absolute bottom-8 right-3 z-10 touch-target px-3.5 rounded-xl shadow-md border text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                userPos
                  ? 'bg-blue-600 text-white border-blue-700 hover:bg-blue-700'
                  : 'bg-white dark:bg-stone-900 text-teal-800 dark:text-teal-300 border-stone-300 dark:border-stone-700 hover:bg-teal-50 dark:hover:bg-stone-800'
              }`}
            >
              <LocateFixed className={`w-4 h-4 ${geoLoading ? 'animate-pulse' : ''}`} />
              <span>{geoLoading ? 'جارٍ التحديد...' : userPos ? 'موقعي ✓' : 'حدد موقعي'}</span>
            </button>
          </div>

          {/* Selected Company Info Card */}
          {selected && (
            <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border-2 border-teal-600/60 shadow-sm space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                        selected.company_class === 'A'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                      }`}
                    >
                      فئة {selected.company_class}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300">
                      {PIPELINE_LABELS[selected.pipeline_status] ?? selected.pipeline_status}
                    </span>
                  </div>
                  <h3 className="font-bold text-base leading-snug">{selected.name_display}</h3>
                  <p className="text-xs text-stone-500 dark:text-stone-400">
                    {selected.district ? `حي ${selected.district}` : selected.address || 'جدة'}
                    {selected.category ? ` · ${selected.category}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="touch-target flex items-center justify-center rounded-xl text-stone-400 hover:text-stone-600"
                  aria-label="إغلاق"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenCompany(selected.id)}
                  className="flex-1 touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Building2 className="w-4 h-4" />
                  <span>فتح الشركة</span>
                </button>
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${selected.lat},${selected.lng}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 hover:bg-stone-50 dark:hover:bg-stone-800 text-sm font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Navigation className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  <span>اتجاهات Google Maps</span>
                </a>
                {selected.primary_phone && (
                  <a
                    href={`tel:${selected.primary_phone}`}
                    className="touch-target w-11 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 flex items-center justify-center"
                    aria-label="اتصال"
                  >
                    <Phone className="w-4 h-4" />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
            <MapPin className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="font-bold text-sm">خريطة Google غير مفعلة</h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
              للتفعيل، أضف <code dir="ltr" className="px-1 rounded bg-stone-100 dark:bg-stone-800">VITE_GOOGLE_MAPS_API_KEY</code> في ملف <code dir="ltr">.env</code> ثم أعد البناء والنشر.
            </p>
          </div>
        </div>
      )}

      {/* Full List of Companies Below the Map (always visible, sorted by distance) */}
      <section className="space-y-2.5 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-sm sm:text-base text-stone-800 dark:text-stone-100">
            الشركات على الخريطة ({nearestList.length})
          </h3>
          <span className="text-[11px] text-stone-500 dark:text-stone-400">
            {userPos ? 'مرتبة من الأقرب لموقعك الحالي' : 'مرتبة من وسط جدة — اضغط «حدد موقعي» للترتيب حسب مكانك'}
          </span>
        </div>

        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 animate-pulse" />
            ))}
          </div>
        ) : nearestList.length === 0 ? (
          <div className="p-8 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center text-sm text-stone-500">
            لا توجد شركات بإحداثيات جغرافية مطابقة للفلاتر الحالية.
          </div>
        ) : (
          <div className="space-y-2.5">
            {nearestList.map(({ company: comp, distanceKm }) => (
              <div
                key={comp.id}
                className={`p-4 rounded-2xl bg-white dark:bg-stone-900 border transition-colors space-y-3 ${
                  selected?.id === comp.id
                    ? 'border-teal-600 ring-2 ring-teal-500/20'
                    : 'border-stone-200 dark:border-stone-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onOpenCompany(comp.id)}
                    className="flex-1 min-w-0 text-right space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                          comp.company_class === 'A'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                        }`}
                      >
                        فئة {comp.company_class}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 font-bold">
                        {distanceKm} كم
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300">
                        {PIPELINE_LABELS[comp.pipeline_status] ?? comp.pipeline_status}
                      </span>
                      {comp.has_developers === 'yes' && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-medium">
                          لديهم مطورون
                        </span>
                      )}
                    </div>

                    <h4 className="font-bold text-sm sm:text-base leading-snug">{comp.name_display}</h4>

                    <div className="text-xs text-stone-500 dark:text-stone-400 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{comp.district ? `حي ${comp.district}` : comp.address || 'جدة'}</span>
                        {comp.district && comp.address && <span className="truncate max-w-full">· {comp.address}</span>}
                        {(comp.specialty || comp.category) && <span>· {comp.specialty || comp.category}</span>}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {comp.primary_phone && (
                          <span className="inline-flex items-center gap-1" dir="ltr">
                            <span>{comp.primary_phone}</span>
                            {comp.primary_phone_type && (
                              <span
                                dir="rtl"
                                className={`text-[10px] px-1.5 py-0.5 rounded ${PHONE_TYPE_LABELS[comp.primary_phone_type].badge}`}
                              >
                                {PHONE_TYPE_LABELS[comp.primary_phone_type].ar}
                              </span>
                            )}
                          </span>
                        )}
                        {comp.primary_email && (
                          <span dir="ltr" className="truncate">{comp.primary_email}</span>
                        )}
                      </div>
                    </div>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-stone-100 dark:border-stone-800">
                  {effectiveKey && (
                    <button
                      type="button"
                      onClick={() => handleFocusOnMap(comp)}
                      className="touch-target px-3 rounded-xl bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-xs font-medium inline-flex items-center gap-1"
                    >
                      <MapPin className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                      <span>على الخريطة</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenCompany(comp.id)}
                    className="touch-target px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    <span>التفاصيل</span>
                  </button>
                  {comp.primary_phone && (
                    <a
                      href={`tel:${comp.primary_phone}`}
                      className="touch-target px-3 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 text-xs font-medium inline-flex items-center gap-1"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>اتصال</span>
                    </a>
                  )}
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${comp.lat},${comp.lng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 hover:bg-stone-50 dark:hover:bg-stone-800 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Navigation className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    <span>اتجاهات</span>
                    <ExternalLink className="w-3 h-3 opacity-70" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
