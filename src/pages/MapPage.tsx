import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LocateFixed,
  MapPin,
  Navigation,
  Phone,
  RefreshCw,
  Route,
  Search,
  Square,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { useToast } from '../components/ToastConfirm';
import { PlacesBatchSyncCard } from '../components/PlacesBatchSyncCard';
import { loadLastKnownGeo, requestCurrentPosition } from '../lib/geo';
import { buildMultiStopGoogleMapsUrl, optimizeRoute } from '../lib/ics';
import type { MapPin as MapPinItem, PipelineStatus } from '../../shared/types';
import type { SubTab } from '../components/company/types';
import {
  ACCESS_TYPE_LABELS,
  HIRING_STAGE_LABELS,
  JEDDAH_DISTRICTS,
  PHONE_TYPE_LABELS,
  PIPELINE_LABELS,
  haversineKm,
  normalizeSaudiPhone,
  normalizeText,
} from '../../shared/utils';

interface MapPageProps {
  onOpenCompany: (id: string, initialTab?: SubTab) => void;
  initialStartTour?: boolean;
  onConsumedStartTour?: () => void;
}

interface MapPinsResponse {
  pins: MapPinItem[];
  total: number;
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
  items: MapPinItem[];
}

function clusterCompanies(companies: MapPinItem[], zoom: number): ClusterBucket[] {
  if (companies.length <= 1) {
    return companies.map((c) => ({ id: c.id, lat: c.lat, lng: c.lng, items: [c] }));
  }

  // At high zoom (>= 15), still group co-located tower tenants (~35m) so overlapping pins stay clickable!
  const cellDeg = zoom >= 15 ? 0.00035 : (360 / Math.pow(2, zoom)) * 0.45;
  const buckets = new Map<string, MapPinItem[]>();

  for (const c of companies) {
    const gx = Math.floor(c.lat / cellDeg);
    const gy = Math.floor(c.lng / cellDeg);
    const key = `${gx}:${gy}`;
    const list = buckets.get(key);
    if (list) list.push(c);
    else buckets.set(key, [c]);
  }

  const result: ClusterBucket[] = [];
  for (const [key, list] of buckets.entries()) {
    const avgLat = list.reduce((acc, x) => acc + x.lat, 0) / list.length;
    const avgLng = list.reduce((acc, x) => acc + x.lng, 0) / list.length;
    result.push({ id: key, lat: avgLat, lng: avgLng, items: list });
  }
  return result;
}

function pinFillColor(comp: MapPinItem, isInTour: boolean): string {
  if (isInTour) return '#1d4ed8';
  if (comp.hiring_stage === 'offer') return '#eab308';
  if (comp.hiring_stage === 'interview' || comp.hiring_stage === 'tech_test') {
    return '#7c3aed';
  }
  if (comp.pipeline_status === 'visited' || comp.pipeline_status === 'follow_up') return '#0284c7';
  if (comp.pipeline_status === 'visit_scheduled') return '#d97706';
  if ((comp.fit_score ?? 0) >= 60) return '#16a34a';
  return comp.company_class === 'A' ? '#059669' : '#ea580c';
}

export function MapPage({ onOpenCompany, initialStartTour, onConsumedStartTour }: MapPageProps) {
  const { toastSuccess, toastError } = useToast();
  const effectiveKey = getEnvMapsKey();

  const [companies, setCompanies] = useState<MapPinItem[]>([]);
  const [showPlacesSync, setShowPlacesSync] = useState(false);
  const [loggingStopId, setLoggingStopId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [mapQuery, setMapQuery] = useState('');
  const [clsFilter, setClsFilter] = useState<'active' | 'A' | 'B'>('active');
  const [hotOnly, setHotOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'' | PipelineStatus>('');
  const [districtFilter, setDistrictFilter] = useState('');
  const districtSelectRef = useRef<HTMLSelectElement>(null);

  // Active Tour Mode (persisted in sessionStorage so opening Stop #1 never wipes your tour!)
  const TOUR_STORAGE_KEY = 'ziyarat_active_tour_v1';
  const loadSavedTour = () => {
    try {
      const raw = sessionStorage.getItem(TOUR_STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as { tourMode?: boolean; tourIds?: string[]; tourStepIdx?: number; visitedStopIds?: string[] };
    } catch {
      return null;
    }
  };
  const savedTour = useRef(loadSavedTour()).current;
  const [tourMode, setTourMode] = useState(Boolean(savedTour?.tourMode));
  const [tourIds, setTourIds] = useState<string[]>(savedTour?.tourIds ?? []);
  const [tourStepIdx, setTourStepIdx] = useState(savedTour?.tourStepIdx ?? 0);
  const [visitedStopIds, setVisitedStopIds] = useState<string[]>(savedTour?.visitedStopIds ?? []);
  const [radarKm, setRadarKm] = useState<number | null>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        TOUR_STORAGE_KEY,
        JSON.stringify({ tourMode, tourIds, tourStepIdx, visitedStopIds })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [tourMode, tourIds, tourStepIdx, visitedStopIds]);

  // Selected company on map + Tower Stack Drawer + list pagination
  const [selected, setSelected] = useState<MapPinItem | null>(null);
  const [towerStack, setTowerStack] = useState<MapPinItem[] | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(30);

  // User location for sorting nearest companies in fallback or centering map
  const [userPos, setUserPos] = useState<{ lat: number; lng: number } | null>(() => {
    const cached = loadLastKnownGeo(30 * 60_000);
    return cached ? { lat: cached.lat, lng: cached.lng } : null;
  });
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
      const res = await apiFetch<MapPinsResponse>('/api/companies/map-pins');
      setCompanies(res.pins ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الشركات للخريطة');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchGeocodedCompanies();
  }, []);

  useEffect(() => {
    if (initialStartTour && !loading && companies.length > 0) {
      const scheduled = companies.filter((c) => c.pipeline_status === 'visit_scheduled').slice(0, 9);
      if (scheduled.length > 0) {
        setTourIds(scheduled.map((c) => c.id));
        setTourStepIdx(0);
        setTourMode(true);
      } else {
        setTourMode(true);
      }
      onConsumedStartTour?.();
    }
  }, [initialStartTour, loading, companies, onConsumedStartTour]);

  const filtered = useMemo(() => {
    const qRaw = mapQuery.trim().toLowerCase();
    const qNorm = normalizeText(mapQuery);
    const qPhone = qRaw ? normalizeSaudiPhone(qRaw) : null;
    return companies.filter((c) => {
      if (clsFilter === 'A' && c.company_class !== 'A') return false;
      if (clsFilter === 'B' && c.company_class !== 'B') return false;
      if (hotOnly && (c.fit_score ?? 0) < 60) return false;
      if (statusFilter && c.pipeline_status !== statusFilter) return false;
      if (districtFilter && c.district !== districtFilter) return false;
      if (qRaw) {
        const hayNorm = normalizeText(
          `${c.name_display} ${c.district ?? ''} ${c.address ?? ''} ${c.hub_building ?? ''} ${c.category ?? ''} ${c.specialty ?? ''}`
        );
        const techHit = (c.detected_tech_stack ?? '').toLowerCase().includes(qRaw);
        const emailHit = (c.primary_email ?? '').toLowerCase().includes(qRaw);
        const phoneHit =
          (c.primary_phone ?? '').toLowerCase().includes(qRaw) ||
          Boolean(qPhone && (c.primary_phone ?? '').includes(qPhone));
        const nameHit = Boolean(qNorm && hayNorm.includes(qNorm));
        if (!nameHit && !techHit && !emailHit && !phoneHit) return false;
      }
      return true;
    });
  }, [companies, mapQuery, clsFilter, hotOnly, statusFilter, districtFilter]);

  const gapFillerPicks = useMemo(() => {
    if (!radarKm) return [];
    const origin = userPos ?? JEDDAH_CENTER;
    return filtered
      .filter((c) => c.pipeline_status === 'new' || c.pipeline_status === 'called' || c.pipeline_status === 'visit_scheduled')
      .map((c) => ({
        company: c,
        distanceKm: Number(haversineKm(origin.lat, origin.lng, c.lat, c.lng).toFixed(2)),
      }))
      .filter((x) => x.distanceKm <= radarKm)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 3);
  }, [filtered, radarKm, userPos]);

  const nearestList = useMemo(() => {
    const origin = userPos ?? JEDDAH_CENTER;
    return filtered
      .map((c) => ({
        company: c,
        distanceKm: Number(haversineKm(origin.lat, origin.lng, c.lat, c.lng).toFixed(1)),
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [filtered, userPos]);

  const tourIdSet = useMemo(() => new Set(tourIds), [tourIds]);

  const optimizedTour = useMemo(() => {
    const picked = companies.filter((c) => tourIdSet.has(c.id));
    return optimizeRoute(picked, userPos);
  }, [companies, tourIdSet, userPos]);

  const toggleTourStop = (id: string) => {
    setTourIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 9) return prev;
      return [...prev, id];
    });
    setTourStepIdx(0);
  };

  const pickNearestUnvisited = (count = 5) => {
    const picks = nearestList
      .filter(({ company }) => company.pipeline_status === 'new' || company.pipeline_status === 'called' || company.pipeline_status === 'visit_scheduled')
      .slice(0, count)
      .map(({ company }) => company.id);
    setTourIds(picks);
    setTourStepIdx(0);
    setTourMode(true);
  };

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

    const isDark = document.documentElement.classList.contains('dark');
    const map = new gmaps.Map(mapElRef.current, {
      center: userPos ?? JEDDAH_CENTER,
      zoom: 12,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: true,
      ...(isDark
        ? {
            styles: [
              { elementType: 'geometry', stylers: [{ color: '#1f2937' }] },
              { elementType: 'labels.text.stroke', stylers: [{ color: '#111827' }] },
              { elementType: 'labels.text.fill', stylers: [{ color: '#9ca3af' }] },
              { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#374151' }] },
              { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0f172a' }] },
            ],
          }
        : {}),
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
          if (curZoom >= 15) {
            // Same-tower tenants: open Vertical Tower Drawer instead of futile zooming
            const sorted = [...bucket.items].sort((a, b) => {
              const aNew = a.pipeline_status === 'new' ? 0 : 1;
              const bNew = b.pipeline_status === 'new' ? 0 : 1;
              if (aNew !== bNew) return aNew - bNew;
              return (b.fit_score ?? 0) - (a.fit_score ?? 0);
            });
            setTowerStack(sorted);
            setSelected(null);
          } else {
            map.setZoom(Math.min(curZoom + 2, 16));
          }
        });
        markersRef.current.push(marker);
      } else {
        const comp = bucket.items[0];
        const inTour = tourIdSet.has(comp.id);
        const fillColor = pinFillColor(comp, inTour);
        const isHotOrHiring =
          (comp.fit_score ?? 0) >= 60 ||
          comp.hiring_stage === 'interview' ||
          comp.hiring_stage === 'tech_test' ||
          comp.hiring_stage === 'offer';
        const marker = new gmaps.Marker({
          position: { lat: bucket.lat, lng: bucket.lng },
          map,
          icon: {
            path: gmaps.SymbolPath.CIRCLE,
            scale: selected?.id === comp.id || inTour ? 11.5 : isHotOrHiring ? 10 : 8.5,
            fillColor,
            fillOpacity: 0.95,
            strokeColor: comp.hiring_stage === 'offer' ? '#fef08a' : '#ffffff',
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
  }, [mapsReady, filtered, zoomLevel, selected, tourIdSet]);

  const handleLocateMe = () => {
    setGeoError(null);
    setGeoLoading(true);
    requestCurrentPosition(
      (coords) => {
        const pt = { lat: coords.lat, lng: coords.lng };
        setUserPos(pt);
        setGeoLoading(false);
        if (mapRef.current) {
          mapRef.current.panTo(pt);
          const curZoom = mapRef.current.getZoom();
          if (typeof curZoom !== 'number' || curZoom < 13) {
            mapRef.current.setZoom(13);
          }
        }
      },
      (msg, err) => {
        setGeoLoading(false);
        setGeoError(msg);
        if (err?.code === 1) {
          districtSelectRef.current?.focus();
        }
      }
    );
  };

  const handleFocusOnMap = (comp: MapPinItem) => {
    setSelected(comp);
    if (mapRef.current) {
      mapRef.current.panTo({ lat: comp.lat, lng: comp.lng });
      mapRef.current.setZoom(16);
      mapElRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const handleQuickCompleteStop = async (cur: MapPinItem, safeIdx: number) => {
    if (visitedStopIds.includes(cur.id)) {
      if (safeIdx < optimizedTour.ordered.length - 1) {
        const next = safeIdx + 1;
        setTourStepIdx(next);
        handleFocusOnMap(optimizedTour.ordered[next]);
      }
      return;
    }
    setLoggingStopId(cur.id);
    try {
      const res = await apiFetchWithOfflineQueue(`/api/companies/${cur.id}/visits`, {
        method: 'POST',
        offlineLabel: `زيارة سريعة: ${cur.name_display}`,
        body: JSON.stringify({
          outcome: 'worth_researching',
          cv_handed: true,
          notes: 'تمت الزيارة خلال جولة اليوم الميدانية',
        }),
      });
      setVisitedStopIds((prev) => (prev.includes(cur.id) ? prev : [...prev, cur.id]));
      setCompanies((prev) =>
        prev.map((c) => (c.id === cur.id ? { ...c, pipeline_status: 'visited' } : c))
      );
      toastSuccess(
        isQueuedResult(res)
          ? `تم حفظ زيارة ${cur.name_display} في طابور الأوفلاين ✓`
          : `تم تسجيل زيارة ${cur.name_display} في قاعدة البيانات ✓`
      );
      if (safeIdx < optimizedTour.ordered.length - 1) {
        const next = safeIdx + 1;
        setTourStepIdx(next);
        handleFocusOnMap(optimizedTour.ordered[next]);
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر تسجيل الزيارة');
    } finally {
      setLoggingStopId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight">خريطة الشركات</h2>
          <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400 flex flex-wrap items-center gap-2">
            <span>{loading ? 'جارٍ تحميل الإحداثيات...' : `${filtered.length} شركة بإحداثيات جغرافية في جدة`}</span>
            <button
              type="button"
              onClick={() => setShowPlacesSync((v) => !v)}
              className="text-xs font-medium text-teal-700 dark:text-teal-400 underline underline-offset-2"
            >
              {showPlacesSync ? 'إخفاء المزامنة' : 'تثبيت المواقع الناقصة'}
            </button>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTourMode((v) => !v)}
            className={`touch-target px-3.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-colors ${
              tourMode
                ? 'bg-blue-600 text-white'
                : 'border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800'
            }`}
          >
            <Route className="w-4 h-4" />
            <span>جولة ميدانية{tourIds.length > 0 ? ` (${tourIds.length})` : ''}</span>
          </button>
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

      {/* Collapsible Google Places Batch Sync Panel */}
      {showPlacesSync && (
        <PlacesBatchSyncCard compact onSynced={() => fetchGeocodedCompanies()} />
      )}

      {/* Active Tour Mode Panel */}
      {tourMode && (
        <section className="p-4 rounded-2xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-sm text-blue-950 dark:text-blue-100 flex items-center gap-1.5">
                <Route className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>وضع الجولة الميدانية ({optimizedTour.ordered.length}/9 محطات)</span>
              </h3>
              <p className="text-xs text-blue-800/80 dark:text-blue-300/80">
                {optimizedTour.ordered.length > 0
                  ? `مسار مرتب تلقائياً لأقصر مسافة (~${optimizedTour.totalKm} كم)`
                  : 'اختر حتى 9 شركات من القائمة بالأسفل أو اضغط «أقرب 5 لم تُزر»'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => pickNearestUnvisited(5)}
                className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
              >
                أقرب 5 لم تُزر
              </button>
              {tourIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => { setTourIds([]); setTourStepIdx(0); }}
                  className="px-2.5 py-1.5 rounded-xl border border-blue-300 dark:border-blue-800 text-xs text-blue-800 dark:text-blue-200"
                >
                  مسح
                </button>
              )}
            </div>
          </div>

          {optimizedTour.ordered.length > 0 && (() => {
            const safeIdx = Math.min(tourStepIdx, optimizedTour.ordered.length - 1);
            const cur = optimizedTour.ordered[safeIdx];
            return (
              <div className="p-3.5 rounded-xl bg-white dark:bg-stone-900 border border-blue-200 dark:border-blue-900 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-200">
                    المحطة {safeIdx + 1} من {optimizedTour.ordered.length}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={safeIdx === 0}
                      onClick={() => {
                        const prev = Math.max(0, safeIdx - 1);
                        setTourStepIdx(prev);
                        handleFocusOnMap(optimizedTour.ordered[prev]);
                      }}
                      className="p-1.5 rounded-lg border border-stone-200 dark:border-stone-700 disabled:opacity-40"
                      aria-label="المحطة السابقة"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={safeIdx >= optimizedTour.ordered.length - 1}
                      onClick={() => {
                        const next = Math.min(optimizedTour.ordered.length - 1, safeIdx + 1);
                        setTourStepIdx(next);
                        handleFocusOnMap(optimizedTour.ordered[next]);
                      }}
                      className="p-1.5 rounded-lg border border-stone-200 dark:border-stone-700 disabled:opacity-40"
                      aria-label="المحطة التالية"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div>
                  <div className="font-bold text-sm">{cur.name_display}</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">
                    {cur.district || cur.address || 'جدة'}
                    {cur.access_type !== 'unknown' ? ` · ${ACCESS_TYPE_LABELS[cur.access_type]}` : ''}
                    {cur.hub_building ? ` · ${cur.hub_building}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {cur.primary_phone && (
                    <a
                      href={`tel:${cur.primary_phone}`}
                      className="touch-target px-3.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>اتصال</span>
                    </a>
                  )}
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${cur.lat},${cur.lng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="touch-target px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    <span>اتجاهات لهذه المحطة</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => onOpenCompany(cur.id, 'visit')}
                    className="touch-target px-3.5 rounded-xl bg-stone-100 dark:bg-stone-800 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    <span>فتح لتسجيل الزيارة</span>
                  </button>
                  <button
                    type="button"
                    disabled={loggingStopId === cur.id}
                    onClick={() => void handleQuickCompleteStop(cur, safeIdx)}
                    className={`touch-target px-3.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 ${
                      visitedStopIds.includes(cur.id)
                        ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    }`}
                  >
                    <span>
                      {loggingStopId === cur.id
                        ? 'جارٍ التسجيل...'
                        : visitedStopIds.includes(cur.id)
                        ? 'تمت المحطة ✓'
                        : safeIdx < optimizedTour.ordered.length - 1
                        ? 'تمت الزيارة ← التالية'
                        : 'تسجيل وإنهاء المحطة ✓'}
                    </span>
                  </button>
                  <a
                    href={buildMultiStopGoogleMapsUrl(optimizedTour.ordered, userPos)}
                    target="_blank"
                    rel="noreferrer"
                    className="touch-target px-3 rounded-xl border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>المسار كاملاً</span>
                  </a>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* Search Box */}
      <div className="relative">
        <Search className="w-4 h-4 text-stone-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={mapQuery}
          onChange={(e) => setMapQuery(e.target.value)}
          placeholder="ابحث داخل الخريطة (اسم، حي، تقنية، هاتف، برج)..."
          className="w-full touch-target pr-10 pl-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
        />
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
          <button
            type="button"
            onClick={() => setHotOnly((v) => !v)}
            className={`touch-target px-3.5 rounded-xl text-xs font-medium shrink-0 transition-colors ${
              hotOnly
                ? 'bg-green-600 text-white'
                : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
            }`}
          >
            ملاءمة 60+
          </button>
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

        {/* Nearby Gap-Filler Radar Chips */}
        <div className="flex items-center gap-1 mr-auto">
          <span className="text-[11px] text-stone-500 hidden sm:inline">رادار قريب:</span>
          {[
            { km: 0.5, label: '500م' },
            { km: 1, label: '1كم' },
            { km: 3, label: '3كم' },
          ].map((r) => (
            <button
              key={r.km}
              type="button"
              onClick={() => {
                setRadarKm((cur) => {
                  const next = cur === r.km ? null : r.km;
                  if (next !== null && !userPos && !geoLoading) handleLocateMe();
                  return next;
                });
              }}
              className={`px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
                radarKm === r.km
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Gap-Filler Radar Result Strip */}
      {radarKm !== null && (
        <section className="p-3.5 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-amber-900 dark:text-amber-200">
              أقرب 3 شركات لم تُزر ضمن {radarKm < 1 ? `${radarKm * 1000} متر` : `${radarKm} كم`}
              {!userPos && ' (من وسط جدة — اضغط «حدد موقعي» للدقة)'}
            </span>
            <button type="button" onClick={() => setRadarKm(null)} className="text-amber-800 dark:text-amber-300 underline">
              إغلاق
            </button>
          </div>
          {gapFillerPicks.length === 0 ? (
            <p className="text-xs text-stone-500">لا توجد شركات غير مُزارة ضمن هذا النطاق.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {gapFillerPicks.map(({ company: c, distanceKm }) => (
                <div key={c.id} className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-amber-200/70 dark:border-amber-900/60 flex items-center justify-between gap-2">
                  <button type="button" onClick={() => onOpenCompany(c.id)} className="text-right min-w-0 flex-1">
                    <div className="font-bold text-xs truncate">{c.name_display}</div>
                    <div className="text-[11px] text-stone-500">
                      {distanceKm < 1 ? `${Math.round(distanceKm * 1000)} م` : `${distanceKm} كم`} · فئة {c.company_class}
                    </div>
                  </button>
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-2 rounded-lg bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300"
                    aria-label="اتجاهات"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                  </a>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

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
            <div className="absolute top-3 left-3 max-w-[78%] px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-stone-900/95 text-stone-800 dark:text-stone-100 border border-stone-200 dark:border-stone-700 shadow-sm flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-medium">
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-green-600" />60+</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-purple-600" />مقابلة</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-yellow-500" />عرض</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-600" />زُرت</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-600" />موعد</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-600" />A</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-orange-600" />B</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-teal-700" />برج/تجمع</span>
              {userPos && (
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-600" />موقعي</span>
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
                    {selected.fit_score !== null && selected.fit_score !== undefined && selected.fit_score > 0 && (
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                          selected.fit_score >= 60
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            : selected.fit_score >= 35
                            ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
                            : 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300'
                        }`}
                      >
                        ملاءمة {selected.fit_score}
                      </span>
                    )}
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
            {nearestList.slice(0, visibleLimit).map(({ company: comp, distanceKm }) => (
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
                      {comp.fit_score !== null && comp.fit_score !== undefined && comp.fit_score > 0 && (
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                            comp.fit_score >= 60
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                              : comp.fit_score >= 35
                              ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
                              : 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300'
                          }`}
                        >
                          ملاءمة {comp.fit_score}
                        </span>
                      )}
                      {comp.has_developers === 'yes' && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-medium">
                          لديهم مطورون
                        </span>
                      )}
                      {comp.hiring_stage !== 'none' && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 font-medium">
                          {HIRING_STAGE_LABELS[comp.hiring_stage]}
                        </span>
                      )}
                      {comp.access_type !== 'unknown' && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300">
                          {ACCESS_TYPE_LABELS[comp.access_type]}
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
                  {tourMode && (
                    <button
                      type="button"
                      onClick={() => toggleTourStop(comp.id)}
                      className={`touch-target px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1 ${
                        tourIdSet.has(comp.id)
                          ? 'bg-blue-600 text-white'
                          : 'border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                      }`}
                    >
                      {tourIdSet.has(comp.id) ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                      <span>{tourIdSet.has(comp.id) ? 'في الجولة' : 'أضف للجولة'}</span>
                    </button>
                  )}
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
            {nearestList.length > visibleLimit && (
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 30)}
                className="w-full touch-target rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-sm font-medium text-teal-700 dark:text-teal-400 hover:bg-stone-50 dark:hover:bg-stone-800"
              >
                عرض المزيد ({nearestList.length - visibleLimit} متبقية)
              </button>
            )}
          </div>
        )}
      </section>

      {/* Vertical Tower Drawer (same-tower tenants grouped together) */}
      {towerStack && (
        <div
          className="fixed inset-0 z-[105] bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setTowerStack(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[82vh] overflow-y-auto bg-white dark:bg-stone-900 rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-3 shadow-2xl border-t sm:border border-stone-200 dark:border-stone-800"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-base">
                  🏢 {towerStack[0]?.hub_building || 'مكاتب في نفس الموقع'} ({towerStack.length})
                </h3>
                <p className="text-[11px] text-stone-500">مرتبة: غير المُزارة أولاً ثم الأعلى ملاءمة</p>
              </div>
              <button
                type="button"
                onClick={() => setTowerStack(null)}
                aria-label="إغلاق"
                className="touch-target w-11 h-11 rounded-xl flex items-center justify-center hover:bg-stone-100 dark:hover:bg-stone-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {towerStack.map((comp) => (
                <div key={comp.id} className="py-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTowerStack(null);
                      onOpenCompany(comp.id);
                    }}
                    className="flex-1 min-w-0 text-right space-y-0.5"
                  >
                    <div className="font-bold text-sm truncate">{comp.name_display}</div>
                    <div className="text-[11px] text-stone-500 flex flex-wrap items-center gap-1.5">
                      <span>{PIPELINE_LABELS[comp.pipeline_status] ?? comp.pipeline_status}</span>
                      {comp.floor_suite && <span>· {comp.floor_suite}</span>}
                      {(comp.fit_score ?? 0) > 0 && (
                        <span className="font-bold text-emerald-700 dark:text-emerald-400">· ملاءمة {comp.fit_score}</span>
                      )}
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {comp.primary_phone && (
                      <a
                        href={`tel:${comp.primary_phone}`}
                        className="touch-target w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300 flex items-center justify-center"
                        aria-label="اتصال"
                      >
                        <Phone className="w-4 h-4" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setTowerStack(null);
                        onOpenCompany(comp.id);
                      }}
                      className="touch-target px-3 rounded-xl bg-teal-700 text-white text-xs font-medium"
                    >
                      فتح
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
