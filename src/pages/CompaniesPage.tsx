import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ClipboardPaste,
  ExternalLink,
  Filter,
  GitMerge,
  LocateFixed,
  MessageCircle,
  Navigation,
  Phone,
  PhoneCall,
  Plus,
  Search,
  Upload,
  X,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, parseCsv, parsePastedText, loadDraft, saveDraft, clearDraft, ApiError } from '../lib/api';
import { loadLastKnownGeo, requestCurrentPosition } from '../lib/geo';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { useBodyScrollLock } from '../lib/scrollLock';
import { DedupModal } from '../components/DedupModal';
import { CallSprintModal } from '../components/CallSprintModal';
import { GlobalCardScanTab } from '../components/GlobalCardScanTab';
import type { CardScanResult } from '../lib/cardParser';
import { useToast } from '../components/ToastConfirm';
import type { Company, PhoneType } from '../../shared/types';
import {
  ACCESS_TYPE_LABELS,
  HIRING_SIGNAL_LABELS,
  HIRING_STAGE_LABELS,
  JEDDAH_DISTRICTS,
  PHONE_TYPE_LABELS,
  PIPELINE_LABELS,
  classifySaudiPhone,
  normalizeSaudiPhone,
} from '../../shared/utils';

interface CompaniesPageProps {
  onOpenCompany: (id: string, initialTab?: 'overview' | 'call' | 'visit' | 'interview' | 'outreach') => void;
  initialOpenAdd?: boolean;
  initialAddMode?: 'manual' | 'paste' | 'scan';
  initialQuickAddText?: string | null;
  initialFilter?: { status?: string; hiringStage?: string; missingFollowUp?: boolean } | null;
  onConsumedOpenAdd?: () => void;
  onConsumedFilter?: () => void;
}

interface ListResponse {
  items: Company[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

const FILTERS_STORAGE_KEY = 'ziyarat_companies_filters_v1';

interface SavedFilters {
  q: string;
  cls: string;
  status: string;
  hiringStage: string;
  accessType: string;
  hiringSignal: string;
  district: string;
  hubBuilding: string;
  hasDev: string;
  hasPhone: string;
  hasEmail: string;
  phoneType: '' | PhoneType;
  lastContact: string;
  sort: string;
  page: number;
}

function loadSavedFilters(): Partial<SavedFilters> {
  try {
    const raw = sessionStorage.getItem(FILTERS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<SavedFilters>) : {};
  } catch {
    return {};
  }
}

export function CompaniesPage({
  onOpenCompany,
  initialOpenAdd,
  initialAddMode = 'manual',
  initialQuickAddText,
  initialFilter,
  onConsumedOpenAdd,
  onConsumedFilter,
}: CompaniesPageProps) {
  const { confirm, toastSuccess, toastInfo } = useToast();
  const showToast = (msg: string) => toastSuccess(msg);
  const initialSaved = useRef(loadSavedFilters()).current;
  const [items, setItems] = useState<Company[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(initialSaved.page ?? 1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters (persisted in sessionStorage so returning from a company keeps context)
  const [q, setQ] = useState(initialSaved.q ?? '');
  const [cls, setCls] = useState(initialSaved.cls ?? 'active');
  const [status, setStatus] = useState(initialFilter?.status ?? initialSaved.status ?? '');
  const [hiringStage, setHiringStage] = useState(initialFilter?.hiringStage ?? initialSaved.hiringStage ?? '');
  const [accessType, setAccessType] = useState(initialSaved.accessType ?? '');
  const [hiringSignal, setHiringSignal] = useState(initialSaved.hiringSignal ?? '');
  const [district, setDistrict] = useState(initialSaved.district ?? '');
  const [hubBuilding, setHubBuilding] = useState(initialSaved.hubBuilding ?? '');
  const [hubOptions, setHubOptions] = useState<{ name: string; total: number; unvisited: number }[]>([]);
  const [hasDev, setHasDev] = useState(initialSaved.hasDev ?? '');
  const [hasPhone, setHasPhone] = useState(initialSaved.hasPhone ?? '');
  const [hasEmail, setHasEmail] = useState(initialSaved.hasEmail ?? '');
  const [phoneType, setPhoneType] = useState<'' | PhoneType>(initialSaved.phoneType ?? '');
  const [lastContact, setLastContact] = useState(initialSaved.lastContact ?? '');
  const [missingFollowUp, setMissingFollowUp] = useState(Boolean(initialFilter?.missingFollowUp));
  const [sort, setSort] = useState(initialSaved.sort ?? 'default');
  const [showFilters, setShowFilters] = useState(Boolean(initialFilter?.status || initialFilter?.hiringStage || initialFilter?.missingFollowUp));

  // Geolocation (Nearest to me)
  const [geo, setGeo] = useState<{ lat: number; lng: number; maxKm: number } | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);

  // Modals
  const [showAdd, setShowAdd] = useState(Boolean(initialOpenAdd));
  const [addMode, setAddMode] = useState<'manual' | 'paste' | 'scan'>(initialAddMode);
  const [pasteText, setPasteText] = useState('');
  const [addForm, setAddForm] = useState(() =>
    loadDraft('new_company', {
      name_ar: '',
      name_en: '',
      company_class: 'A',
      district: '',
      address: '',
      phone: '',
      email: '',
      website: '',
      cr_number: '',
      specialty: '',
      has_developers: 'unknown',
      source_type: 'manual',
      notes: '',
      floor_suite: '',
      work_hours: '',
      linkedin_url: '',
      contact_owner_name: '',
      contact_owner_role: '',
      extra_phones: [] as string[],
      extra_emails: [] as string[],
      lat: null as number | null,
      lng: null as number | null,
    })
  );
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [dupWarning, setDupWarning] = useState<{ id: string; name_display: string }[] | null>(null);

  // CSV Import Modal, Dedup, Call Sprint & Warm Pipeline View
  const [showImport, setShowImport] = useState(false);
  const [showDedup, setShowDedup] = useState(false);
  const [showCallSprint, setShowCallSprint] = useState(false);
  useBodyScrollLock(showAdd || showImport || showDedup);
  const [viewMode, setViewMode] = useState<'list' | 'pipeline'>('list');
  const [warmItems, setWarmItems] = useState<Company[]>([]);
  const [warmLoading, setWarmLoading] = useState(false);
  const [pendingCsvRows, setPendingCsvRows] = useState<Record<string, string>[] | null>(null);
  const [importPreview, setImportPreview] = useState<{ total: number; will_insert: number; will_update: number } | null>(null);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number; inserted: number; updated: number; running: boolean; error?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialOpenAdd) {
      setShowAdd(true);
      if (initialQuickAddText) {
        setPasteText(initialQuickAddText);
        setAddMode('paste');
      } else {
        setAddMode(initialAddMode);
      }
      onConsumedOpenAdd?.();
    }
  }, [initialOpenAdd, initialAddMode, initialQuickAddText, onConsumedOpenAdd]);

  useEffect(() => {
    if (initialFilter) {
      if (initialFilter.status !== undefined) setStatus(initialFilter.status);
      if (initialFilter.hiringStage !== undefined) setHiringStage(initialFilter.hiringStage);
      setMissingFollowUp(Boolean(initialFilter.missingFollowUp));
      setShowFilters(true);
      onConsumedFilter?.();
    }
  }, [initialFilter, onConsumedFilter]);

  useEffect(() => {
    saveDraft('new_company', addForm);
  }, [addForm]);

  useEffect(() => {
    apiFetch<{ hubs?: { name: string; total: number; unvisited: number }[] }>('/api/companies/hubs')
      .then((res) => setHubOptions(res.hubs ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        FILTERS_STORAGE_KEY,
        JSON.stringify({
          q, cls, status, hiringStage, accessType, hiringSignal,
          district, hubBuilding, hasDev, hasPhone, hasEmail, phoneType, lastContact, sort, page,
        })
      );
    } catch { /* ignore */ }
  }, [q, cls, status, hiringStage, accessType, hiringSignal, district, hubBuilding, hasDev, hasPhone, hasEmail, phoneType, lastContact, sort, page]);

  const fetchList = async (targetPage = page) => {
    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams();
      sp.set('page', String(targetPage));
      sp.set('limit', '25');
      sp.set('class', cls);
      if (sort && sort !== 'default') sp.set('sort', sort);
      if (q.trim()) sp.set('q', q.trim());
      if (status) sp.set('status', status);
      if (hiringStage) sp.set('hiring_stage', hiringStage);
      if (accessType) sp.set('access_type', accessType);
      if (hiringSignal) sp.set('hiring_signal', hiringSignal);
      if (district) sp.set('district', district);
      if (hubBuilding) sp.set('hub_building', hubBuilding);
      if (hasDev) sp.set('has_developers', hasDev);
      if (hasPhone) sp.set('has_phone', hasPhone);
      if (hasEmail) sp.set('has_email', hasEmail);
      if (phoneType) sp.set('phone_type', phoneType);
      if (lastContact) sp.set('last_contact', lastContact);
      if (missingFollowUp) sp.set('missing_followup', '1');
      if (geo) {
        sp.set('lat', String(geo.lat));
        sp.set('lng', String(geo.lng));
        sp.set('max_km', String(geo.maxKm));
      }

      const res = await apiFetch<ListResponse>(`/api/companies?${sp.toString()}`);
      setItems(res.items);
      setTotal(res.total);
      setPage(res.page);
      setTotalPages(res.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل قائمة الشركات');
    } finally {
      setLoading(false);
    }
  };

  // Debounced instant search & filter refresh
  const firstMountRef = useRef(true);
  useEffect(() => {
    const targetPage = firstMountRef.current ? page : 1;
    firstMountRef.current = false;
    const t = setTimeout(() => {
      fetchList(targetPage);
    }, 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, cls, status, hiringStage, accessType, hiringSignal, district, hubBuilding, hasDev, hasPhone, hasEmail, phoneType, lastContact, missingFollowUp, sort, geo]);

  useEffect(() => {
    if (viewMode !== 'pipeline') return;
    let cancelled = false;
    setWarmLoading(true);
    Promise.all([
      apiFetch<ListResponse>('/api/companies?class=active&status=visit_scheduled&limit=30'),
      apiFetch<ListResponse>('/api/companies?class=active&status=visited&limit=30'),
      apiFetch<ListResponse>('/api/companies?class=active&status=follow_up&limit=30'),
      apiFetch<ListResponse>('/api/companies?class=active&hiring_stage=active_hiring&limit=30'),
    ])
      .then((results) => {
        if (cancelled) return;
        const map = new Map<string, Company>();
        for (const r of results) {
          for (const c of r.items) map.set(c.id, c);
        }
        setWarmItems(Array.from(map.values()));
      })
      .catch(() => { if (!cancelled) setWarmItems([]); })
      .finally(() => { if (!cancelled) setWarmLoading(false); });
    return () => { cancelled = true; };
  }, [viewMode]);

  const handleNearestMe = () => {
    if (geo) {
      setGeo(null);
      setGeoError(null);
      return;
    }
    const cached = loadLastKnownGeo(10 * 60_000);
    if (cached) {
      setGeo({ lat: cached.lat, lng: cached.lng, maxKm: 15 });
    }
    setGeoLoading(true);
    setGeoError(null);
    requestCurrentPosition(
      (coords) => {
        setGeo({ lat: coords.lat, lng: coords.lng, maxKm: 15 });
        setGeoLoading(false);
      },
      (msg) => {
        setGeoLoading(false);
        if (!cached) {
          setGeoError(msg);
          setShowFilters(true);
        }
      }
    );
  };

  const handleParsePaste = () => {
    const parsed = parsePastedText(pasteText);
    if (parsed.invalidPhones.length > 0) {
      toastInfo(`تم استبعاد ${parsed.invalidPhones.length} رقم غير صالح (${parsed.invalidPhones.map((x) => x.value).join(', ')})`);
    }
    setAddForm((prev) => ({
      ...prev,
      name_ar: /[\u0600-\u06ff]/.test(parsed.suggestedName) ? parsed.suggestedName : prev.name_ar,
      name_en: !/[\u0600-\u06ff]/.test(parsed.suggestedName) ? parsed.suggestedName : prev.name_en,
      phone: parsed.phones[0] ?? prev.phone,
      extra_phones: parsed.phones.slice(1),
      email: parsed.emails[0] ?? prev.email,
      extra_emails: parsed.emails.slice(1),
      website: parsed.website || prev.website,
      cr_number: parsed.crNumber || prev.cr_number,
      district: parsed.district || prev.district,
      lat: parsed.lat ?? prev.lat ?? null,
      lng: parsed.lng ?? prev.lng ?? null,
      notes: parsed.notes,
      source_type: 'manual_paste',
    }));
    setAddMode('manual');
  };

  const handleCreateCompany = async (force = false) => {
    setAddSaving(true);
    setAddError(null);
    setDupWarning(null);
    try {
      const res = await apiFetchWithOfflineQueue<{ id: string }>('/api/companies', {
        method: 'POST',
        offlineLabel: 'إضافة شركة جديدة',
        body: JSON.stringify({ ...addForm, force }),
      });
      clearDraft('new_company');
      setAddForm({
        name_ar: '', name_en: '', company_class: 'A', district: '', address: '',
        phone: '', email: '', website: '', cr_number: '', specialty: '',
        has_developers: 'unknown', source_type: 'manual', notes: '',
        floor_suite: '', work_hours: '', linkedin_url: '',
        contact_owner_name: '', contact_owner_role: '',
        extra_phones: [], extra_emails: [],
        lat: null, lng: null,
      });
      setShowAdd(false);
      if (isQueuedResult(res)) {
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال');
      } else {
        onOpenCompany(res.id);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data && typeof err.data === 'object' && 'duplicates' in err.data) {
        setDupWarning((err.data as { duplicates: { id: string; name_display: string }[] }).duplicates);
        setAddError(err.message);
      } else {
        setAddError(err instanceof Error ? err.message : 'تعذر حفظ الشركة');
      }
    } finally {
      setAddSaving(false);
    }
  };

  const handleCsvFile = async (file: File) => {
    const text = await file.text();
    const rows = parseCsv(text);
    if (rows.length === 0) {
      setImportProgress({ done: 0, total: 0, inserted: 0, updated: 0, running: false, error: 'الملف فارغ أو غير صالح' });
      return;
    }

    setPendingCsvRows(rows);
    setImportProgress(null);
    setLastBatchId(null);
    try {
      const sourceIds = rows.map((r) => (r.source_id || '').trim()).filter(Boolean);
      const prev = await apiFetch<{ total_with_source_id: number; will_insert: number; will_update: number }>(
        '/api/companies/import-preview',
        { method: 'POST', body: JSON.stringify({ source_ids: sourceIds }) }
      );
      setImportPreview({
        total: rows.length,
        will_update: prev.will_update,
        will_insert: rows.length - prev.will_update,
      });
    } catch {
      setImportPreview({ total: rows.length, will_insert: rows.length, will_update: 0 });
    }
  };

  const handleConfirmCsvImport = async () => {
    if (!pendingCsvRows || pendingCsvRows.length === 0) return;
    const rows = pendingCsvRows;
    const batchId = `batch_${Date.now()}`;
    let inserted = 0;
    let updated = 0;
    const chunkSize = 25;
    setImportProgress({ done: 0, total: rows.length, inserted: 0, updated: 0, running: true });

    try {
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        const res = await apiFetch<{ inserted: number; updated: number }>('/api/companies/import-chunk', {
          method: 'POST',
          body: JSON.stringify({ rows: chunk, batch_id: batchId }),
        });
        inserted += res.inserted;
        updated += res.updated;
        setImportProgress({
          done: Math.min(i + chunkSize, rows.length),
          total: rows.length,
          inserted,
          updated,
          running: true,
        });
      }
      setLastBatchId(batchId);
      setPendingCsvRows(null);
      setImportPreview(null);
      setImportProgress({ done: rows.length, total: rows.length, inserted, updated, running: false });
      fetchList(1);
    } catch (err) {
      setImportProgress((prev) => ({
        done: prev?.done ?? 0,
        total: rows.length,
        inserted,
        updated,
        running: false,
        error: err instanceof Error ? err.message : 'توقف الاستيراد — يمكنك إعادة الرفع للاستكمال بأمان',
      }));
    }
  };

  const handleUndoLastImport = async () => {
    if (
      !lastBatchId ||
      !(await confirm({
        title: 'التراجع عن آخر استيراد',
        message: 'حذف الشركات الجديدة التي أُضيفت في آخر استيراد (دون المساس بما عدّلته)؟',
        confirmText: 'حذف الدفعة',
        danger: true,
      }))
    ) {
      return;
    }
    const res = await apiFetch<{ deleted: number }>(`/api/companies/import-batch/${encodeURIComponent(lastBatchId)}`, {
      method: 'DELETE',
    });
    setLastBatchId(null);
    showToast(`تم التراجع وحذف ${res.deleted} شركة جديدة`);
    fetchList(1);
  };

  useEffect(() => {
    if (!showAdd && !showImport && !showDedup && !showCallSprint) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showCallSprint) setShowCallSprint(false);
      else if (showDedup) setShowDedup(false);
      else if (showImport) setShowImport(false);
      else if (showAdd) setShowAdd(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAdd, showImport, showDedup, showCallSprint]);

  const activeFilterCount = [
    status,
    hiringStage,
    accessType,
    hiringSignal,
    district,
    hubBuilding,
    hasDev,
    hasPhone,
    hasEmail,
    phoneType,
    lastContact,
    missingFollowUp ? '1' : '',
    geo ? '1' : '',
    sort && sort !== 'fit_desc' ? sort : '',
  ].filter(Boolean).length;
  const previewPhoneNorm = addForm.phone ? normalizeSaudiPhone(addForm.phone) : null;
  const previewPhoneType = previewPhoneNorm ? classifySaudiPhone(previewPhoneNorm) : null;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight">الشركات</h2>
          <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400">
            {loading ? 'جارٍ البحث...' : `${total} شركة`}
            {geo ? ` ضمن ${geo.maxKm} كم من موقعك` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium ${viewMode === 'list' ? 'bg-teal-700 text-white' : 'text-stone-600 dark:text-stone-300'}`}
            >
              قائمة
            </button>
            <button
              type="button"
              onClick={() => setViewMode('pipeline')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium ${viewMode === 'pipeline' ? 'bg-teal-700 text-white' : 'text-stone-600 dark:text-stone-300'}`}
            >
              المسار الدافئ
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowCallSprint(true)}
            className="touch-target px-3.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center gap-1.5 shadow-sm"
          >
            <PhoneCall className="w-4 h-4" />
            <span>جلسة اتصالات</span>
          </button>
          <button
            type="button"
            onClick={() => setShowDedup(true)}
            className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-sm font-medium inline-flex items-center gap-1.5"
          >
            <GitMerge className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>كشف المكررات</span>
          </button>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-sm font-medium inline-flex items-center gap-1.5"
          >
            <Upload className="w-4 h-4" />
            <span>استيراد CSV</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAddMode('scan');
              setShowAdd(true);
            }}
            className="touch-target px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium inline-flex items-center gap-1.5 shadow-sm"
          >
            <Camera className="w-4 h-4" />
            <span>مسح كرت</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAddMode('manual');
              setShowAdd(true);
            }}
            className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة شركة</span>
          </button>
        </div>
      </div>

      {/* Missing Follow-up Chip */}
      {missingFollowUp && (
        <div className="flex items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 font-medium">
            تصفية: شركات نشطة بدون تاريخ متابعة
          </span>
          <button
            type="button"
            onClick={() => setMissingFollowUp(false)}
            className="text-stone-500 underline"
          >
            إزالة
          </button>
        </div>
      )}

      {/* Search + Nearest Me + Filter Toggle */}
      <div className="space-y-2">
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-stone-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="بحث ذكي متعدد الكلمات: اسم، حي، رقم جزئي (055482)، تقنية (React)، شخص، برج..."
            className="w-full touch-target pr-10 pl-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleNearestMe}
            disabled={geoLoading}
            className={`touch-target px-3.5 rounded-xl text-sm font-medium inline-flex items-center gap-1.5 border transition-colors ${
              geo
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800 text-stone-700 dark:text-stone-200'
            }`}
          >
            <LocateFixed className={`w-4 h-4 ${geoLoading ? 'animate-pulse' : ''}`} />
            <span>{geo ? 'الأقرب لي ✓' : 'الأقرب لي'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`touch-target px-3.5 rounded-xl text-sm font-medium inline-flex items-center gap-1.5 border ${
              showFilters || activeFilterCount > 0
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 border-transparent'
                : 'bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800'
            }`}
          >
            <Filter className="w-4 h-4" />
            <span>فلاتر{activeFilterCount ? ` (${activeFilterCount})` : ''}</span>
          </button>
        </div>
      </div>

      {/* 1-tap Smart Search Chips (Tech stack & quick intent) */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        <span className="text-[11px] text-stone-400 shrink-0 ml-1">بحث سريع:</span>
        {['React', 'Next', 'Flutter', 'Laravel', 'Node', 'Python', 'WordPress', 'ERP'].map((chip) => {
          const active = q.trim().toLowerCase() === chip.toLowerCase();
          return (
            <button
              key={chip}
              type="button"
              onClick={() => setQ(active ? '' : chip)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium shrink-0 transition-colors border ${
                active
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-stone-50 dark:bg-stone-900 text-stone-600 dark:text-stone-300 border-stone-200 dark:border-stone-800 hover:border-teal-500'
              }`}
            >
              {chip}
            </button>
          );
        })}
      </div>
      </div>

      {/* Quick Class & Phone Type Strip */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
        {[
          { id: 'active', label: 'النشطة (A+B)' },
          { id: 'A', label: 'فئة A' },
          { id: 'B', label: 'فئة B' },
          { id: 'pending_contact', label: 'ناقصة التواصل' },
          { id: 'excluded', label: 'المستبعدة' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setCls(tab.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-medium shrink-0 transition-colors ${
              cls === tab.id
                ? 'bg-teal-700 text-white'
                : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
            }`}
          >
            {tab.label}
          </button>
        ))}

        <span className="h-5 w-px bg-stone-200 dark:bg-stone-800 mx-1 shrink-0" />

        {(['mobile', 'landline', 'unified', 'toll_free'] as PhoneType[]).map((pt) => (
          <button
            key={pt}
            type="button"
            onClick={() => setPhoneType((cur) => (cur === pt ? '' : pt))}
            className={`px-3 py-2 rounded-xl text-xs font-medium shrink-0 transition-colors ${
              phoneType === pt
                ? 'bg-emerald-700 text-white'
                : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
            }`}
          >
            {PHONE_TYPE_LABELS[pt].ar}
          </button>
        ))}

        <span className="h-5 w-px bg-stone-200 dark:bg-stone-800 mx-1 shrink-0" />

        <select
          aria-label="ترتيب الشركات"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="h-9 px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs font-medium shrink-0"
        >
          <option value="default">الترتيب: الافتراضي</option>
          <option value="fit_score">الأعلى ملاءمة (Fit Score)</option>
          <option value="has_careers">لديها رابط وظائف ومطورون</option>
          <option value="never_contacted">لم يتم التواصل معها</option>
          <option value="recent_contact">الأحدث تواصلاً</option>
        </select>
      </div>

      {geoError && (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs">
          {geoError}
        </div>
      )}

      {/* Expanded Filters Panel */}
      {showFilters && (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-stone-500 mb-1">الحالة</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              {Object.entries(PIPELINE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">مرحلة التوظيف</label>
            <select
              value={hiringStage}
              onChange={(e) => setHiringStage(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              <option value="active_hiring">نشط (مقابلة / اختبار / عرض)</option>
              {Object.entries(HIRING_STAGE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">سياسة الدخول</label>
            <select
              value={accessType}
              onChange={(e) => setAccessType(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              {Object.entries(ACCESS_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">إشارة التوظيف</label>
            <select
              value={hiringSignal}
              onChange={(e) => setHiringSignal(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              {Object.entries(HIRING_SIGNAL_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">الحي</label>
            <select
              value={district}
              onChange={(e) => setDistrict(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">كل الأحياء</option>
              {JEDDAH_DISTRICTS.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">البرج / المجمع</label>
            <select
              value={hubBuilding}
              onChange={(e) => setHubBuilding(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">كل الأبراج والمجمعات</option>
              {hubOptions.map((h) => (
                <option key={h.name} value={h.name}>
                  {h.name.split('(')[0].trim()} ({h.unvisited}/{h.total})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">نوع الرقم</label>
            <select
              value={phoneType}
              onChange={(e) => setPhoneType(e.target.value as '' | PhoneType)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              {Object.entries(PHONE_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v.ar}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">لديه مطورون؟</label>
            <select
              value={hasDev}
              onChange={(e) => setHasDev(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              <option value="yes">نعم</option>
              <option value="no">لا</option>
              <option value="unknown">غير معروف</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">رقم هاتف</label>
            <select
              value={hasPhone}
              onChange={(e) => setHasPhone(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              <option value="1">يوجد رقم</option>
              <option value="0">بدون رقم</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">بريد إلكتروني</label>
            <select
              value={hasEmail}
              onChange={(e) => setHasEmail(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              <option value="1">يوجد إيميل</option>
              <option value="0">بدون إيميل</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">آخر تواصل</label>
            <select
              value={lastContact}
              onChange={(e) => setLastContact(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="">الكل</option>
              <option value="never">لم يتم التواصل</option>
              <option value="7d">أكثر من 7 أيام</option>
              <option value="14d">أكثر من 14 يوم</option>
              <option value="30d">أكثر من 30 يوم</option>
            </select>
          </div>
          {geo && (
            <div>
              <label className="block text-xs text-stone-500 mb-1">المسافة القصوى</label>
              <select
                value={geo.maxKm}
                onChange={(e) => setGeo({ ...geo, maxKm: Number(e.target.value) })}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              >
                {[3, 5, 10, 15, 25, 50].map((km) => (
                  <option key={km} value={km}>{km} كم</option>
                ))}
              </select>
            </div>
          )}
          {activeFilterCount > 0 && (
            <div className="col-span-full flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setStatus(''); setHiringStage(''); setAccessType(''); setHiringSignal('');
                  setDistrict(''); setHubBuilding(''); setHasDev(''); setHasPhone('');
                  setHasEmail(''); setPhoneType(''); setLastContact(''); setMissingFollowUp(false); setSort('default');
                }}
                className="text-xs text-red-600 dark:text-red-400 hover:underline px-2 py-1"
              >
                مسح كل الفلاتر
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Warm Pipeline Kanban View OR Companies List */}
      {viewMode === 'pipeline' ? (
        warmLoading ? (
          <div className="h-48 rounded-2xl bg-white dark:bg-stone-900 animate-pulse" />
        ) : warmItems.length === 0 ? (
          <div className="p-8 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center text-sm text-stone-500">
            لا توجد فرص دافئة بعد (موعد زيارة / تمت الزيارة / متابعة / مقابلة). ابدأ من «جلسة اتصالات»!
          </div>
        ) : (
          <div className="flex gap-3 overflow-x-auto pb-3 snap-x">
            {[
              { key: 'visit_scheduled', label: 'موعد زيارة', tone: 'border-amber-400', filter: (c: Company) => c.pipeline_status === 'visit_scheduled' && !['interview', 'tech_test', 'offer'].includes(c.hiring_stage ?? '') },
              { key: 'visited', label: 'تمت الزيارة', tone: 'border-teal-500', filter: (c: Company) => c.pipeline_status === 'visited' && !['interview', 'tech_test', 'offer'].includes(c.hiring_stage ?? '') },
              { key: 'follow_up', label: 'متابعة', tone: 'border-emerald-500', filter: (c: Company) => c.pipeline_status === 'follow_up' && !['interview', 'tech_test', 'offer'].includes(c.hiring_stage ?? '') },
              { key: 'interview', label: 'مقابلة', tone: 'border-purple-500', filter: (c: Company) => c.hiring_stage === 'interview' },
              { key: 'tech_test', label: 'اختبار تقني', tone: 'border-indigo-500', filter: (c: Company) => c.hiring_stage === 'tech_test' },
              { key: 'offer', label: 'عرض وظيفي', tone: 'border-amber-500', filter: (c: Company) => c.hiring_stage === 'offer' },
            ].map((col) => {
              const colItems = warmItems.filter(col.filter);
              return (
                <div
                  key={col.key}
                  className={`snap-start shrink-0 w-72 rounded-2xl bg-stone-100/80 dark:bg-stone-900/70 border-t-4 ${col.tone} border border-stone-200 dark:border-stone-800 p-3 space-y-2.5`}
                >
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>{col.label}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white dark:bg-stone-800">{colItems.length}</span>
                  </div>
                  {colItems.length === 0 ? (
                    <p className="text-[11px] text-stone-400 text-center py-4">فارغ</p>
                  ) : (
                    <div className="space-y-2">
                      {colItems.map((comp) => {
                        const waDigits = (normalizeSaudiPhone(comp.primary_phone ?? '') ?? comp.primary_phone ?? '').replace(/\D/g, '');
                        const isMobile = comp.primary_phone_type === 'mobile' || (!comp.primary_phone_type && (normalizeSaudiPhone(comp.primary_phone ?? '') ?? '').startsWith('+9665'));
                        return (
                          <div
                            key={comp.id}
                            className="w-full p-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 hover:border-teal-500 transition-colors space-y-2"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenCompany(comp.id)}
                              className="w-full text-right space-y-1"
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="font-bold text-xs leading-snug truncate">{comp.name_display}</div>
                                {comp.do_not_contact === 1 && (
                                  <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 font-medium">
                                    عدم تواصل
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-stone-500 flex items-center gap-1.5 truncate">
                                <span>{comp.district || 'جدة'}</span>
                                {comp.primary_phone && (
                                  <>
                                    <span>·</span>
                                    <bdi dir="ltr" className="font-mono">{comp.primary_phone}</bdi>
                                  </>
                                )}
                              </div>
                            </button>
                            {comp.primary_phone && comp.do_not_contact !== 1 && (
                              <div className="flex items-center gap-1.5 pt-0.5">
                                <a
                                  href={`tel:${comp.primary_phone}`}
                                  className="flex-1 h-9 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 text-[11px] font-bold flex items-center justify-center gap-1 hover:bg-sky-100"
                                >
                                  <Phone className="w-3.5 h-3.5" />
                                  <span>اتصال</span>
                                </a>
                                {isMobile && waDigits && (
                                  <a
                                    href={`https://wa.me/${waDigits}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="flex-1 h-9 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold flex items-center justify-center gap-1 hover:bg-emerald-100"
                                  >
                                    <MessageCircle className="w-3.5 h-3.5" />
                                    <span>واتساب</span>
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : loading ? (
        <div className="space-y-2.5">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center space-y-2">
          <p className="font-medium">لا توجد شركات مطابقة للبحث أو الفلاتر الحالية.</p>
          <p className="text-xs text-stone-500">جرّب تعديل الفلاتر أو استيراد ملف companies.csv.</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((comp) => (
            <div
              key={comp.id}
              className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 hover:border-teal-500/50 transition-colors"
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
                          : comp.company_class === 'B'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-stone-200 text-stone-600 dark:bg-stone-800 dark:text-stone-400'
                      }`}
                    >
                      {comp.company_class === 'excluded' ? 'مستبعدة' : `فئة ${comp.company_class}`}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300">
                      {PIPELINE_LABELS[comp.pipeline_status] ?? comp.pipeline_status}
                    </span>
                    {comp.hiring_stage && comp.hiring_stage !== 'none' && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 font-medium">
                        {HIRING_STAGE_LABELS[comp.hiring_stage]}
                      </span>
                    )}
                    {comp.fit_score !== null && comp.fit_score !== undefined && comp.fit_score > 0 && (
                      <span
                        title={comp.score_reason ?? undefined}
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
                    {comp.ats_platform && (
                      <span
                        dir="ltr"
                        className="hidden sm:inline-block text-[11px] px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-medium"
                      >
                        {comp.ats_platform}
                      </span>
                    )}
                    {comp.has_mobile_app === 1 && (
                      <span className="hidden sm:inline-block text-[11px] px-2 py-0.5 rounded-md bg-cyan-50 dark:bg-cyan-950/70 text-cyan-700 dark:text-cyan-300 font-medium">
                        تطبيق جوال
                      </span>
                    )}
                    {comp.careers_url && (
                      <span className="hidden sm:inline-block text-[11px] px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 font-medium">
                        رابط وظائف ✓
                      </span>
                    )}
                    {comp.has_developers === 'yes' && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-medium">
                        مطورون
                      </span>
                    )}
                    {comp.distance_km !== null && comp.distance_km !== undefined && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-medium">
                        {comp.distance_km} كم
                      </span>
                    )}
                    {comp.do_not_contact === 1 && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300">
                        عدم التواصل
                      </span>
                    )}
                    {comp.low_confidence === 1 && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 text-stone-500">
                        ثقة منخفضة
                      </span>
                    )}
                  </div>

                  <h3 className="font-bold text-base leading-snug">{comp.name_display}</h3>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
                    {(comp.district || comp.address) && <span>{comp.district || comp.address}</span>}
                    {comp.hub_building && <span>· {comp.hub_building.split('(')[0].trim()}</span>}
                    {comp.category && <span>· {comp.category}</span>}
                    {comp.primary_phone && (
                      <span className="inline-flex items-center gap-1" dir="ltr">
                        {comp.primary_phone}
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
                  </div>

                  {comp.detected_tech_stack && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {comp.detected_tech_stack.split(',').slice(0, 3).map((tech) => (
                        <span
                          key={tech.trim()}
                          dir="ltr"
                          className="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300"
                        >
                          {tech.trim()}
                        </span>
                      ))}
                    </div>
                  )}
                </button>

                {/* Quick 1-tap actions (respect do_not_contact flag!) */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {comp.do_not_contact !== 1 && comp.primary_phone && comp.primary_phone_type === 'mobile' && (
                    <a
                      href={`https://wa.me/${comp.primary_phone.replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="واتساب"
                      className="touch-target w-11 h-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center hover:bg-emerald-100"
                    >
                      <MessageCircle className="w-4 h-4" />
                    </a>
                  )}
                  {comp.do_not_contact !== 1 && comp.primary_phone && (
                    <a
                      href={`tel:${comp.primary_phone}`}
                      aria-label="اتصال"
                      className="touch-target w-11 h-11 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 flex items-center justify-center hover:bg-sky-100"
                    >
                      <Phone className="w-4 h-4" />
                    </a>
                  )}
                  {comp.linkedin_url && (
                    <a
                      href={comp.linkedin_url.startsWith('http') ? comp.linkedin_url : `https://${comp.linkedin_url}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      aria-label="LinkedIn"
                      className="hidden sm:flex touch-target w-11 h-11 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 items-center justify-center hover:bg-sky-100 text-xs font-bold"
                    >
                      in
                    </a>
                  )}
                  {comp.careers_url && (
                    <a
                      href={comp.careers_url.startsWith('http') ? comp.careers_url : `https://${comp.careers_url}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="صفحة الوظائف"
                      className="hidden sm:flex touch-target w-11 h-11 rounded-xl bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 items-center justify-center hover:bg-purple-100"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                  {comp.lat !== null && comp.lng !== null && (
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${comp.lat},${comp.lng}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="اتجاهات Google Maps"
                      className="touch-target w-11 h-11 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center hover:bg-teal-100"
                    >
                      <Navigation className="w-4 h-4" />
                    </a>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination (hidden in Kanban view) */}
      {viewMode !== 'pipeline' && totalPages > 1 && (
        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => {
              fetchList(page - 1);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 disabled:opacity-40 text-sm inline-flex items-center gap-1"
          >
            <ChevronRight className="w-4 h-4" />
            <span>السابق</span>
          </button>
          <span className="text-xs text-stone-500">صفحة {page} من {totalPages}</span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => {
              fetchList(page + 1);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 disabled:opacity-40 text-sm inline-flex items-center gap-1"
          >
            <span>التالي</span>
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Add Company Modal (Manual + Quick Paste) */}
      {showAdd && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowAdd(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-stone-900 w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg">إضافة شركة جديدة</h3>
              <button type="button" onClick={() => setShowAdd(false)} className="touch-target flex items-center justify-center rounded-xl">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-stone-100 dark:bg-stone-800">
              <button
                type="button"
                onClick={() => setAddMode('manual')}
                className={`py-2 rounded-lg text-xs font-medium ${addMode === 'manual' ? 'bg-white dark:bg-stone-900 shadow-xs' : ''}`}
              >
                إدخال مباشر
              </button>
              <button
                type="button"
                onClick={() => setAddMode('scan')}
                className={`py-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1 ${
                  addMode === 'scan'
                    ? 'bg-white dark:bg-stone-900 text-indigo-700 dark:text-indigo-300 shadow-xs'
                    : 'text-indigo-700 dark:text-indigo-300'
                }`}
              >
                <Camera className="w-3.5 h-3.5" />
                <span>مسح كرت</span>
              </button>
              <button
                type="button"
                onClick={() => setAddMode('paste')}
                className={`py-2 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 ${addMode === 'paste' ? 'bg-white dark:bg-stone-900 shadow-xs' : ''}`}
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>لصق نص</span>
              </button>
            </div>

            {addMode === 'scan' ? (
              <GlobalCardScanTab
                onOpenMatch={(companyId) => {
                  setShowAdd(false);
                  onOpenCompany(companyId, 'visit');
                }}
                onFillNewCompany={(res: CardScanResult) => {
                  const hasArabic = /[\u0600-\u06FF]/.test(res.company_name ?? '');
                  const noteParts = [
                    res.person_name || res.person_role
                      ? `جهة اتصال من الكرت: ${[res.person_name, res.person_role].filter(Boolean).join(' — ')}`
                      : '',
                    res.extra_notes ?? '',
                  ].filter(Boolean);
                  setAddForm({
                    name_ar: hasArabic && res.company_name ? res.company_name : '',
                    name_en: !hasArabic && res.company_name ? res.company_name : '',
                    company_class: 'A',
                    district: '',
                    address: '',
                    phone: res.phones[0]?.normalized ?? '',
                    email: res.emails[0] ?? '',
                    website: res.website ?? '',
                    cr_number: '',
                    specialty: '',
                    has_developers: 'unknown',
                    source_type: 'card_scan',
                    notes: noteParts.join('\n'),
                    floor_suite: res.floor_suite ?? '',
                    work_hours: res.work_hours ?? '',
                    linkedin_url: res.linkedin_url ?? '',
                    contact_owner_name: res.person_name ?? '',
                    contact_owner_role: res.person_role ?? '',
                    extra_phones: res.phones.slice(1).map((p) => p.normalized),
                    extra_emails: res.emails.slice(1),
                    lat: null,
                    lng: null,
                  });
                  setAddMode('manual');
                  showToast('تمت تعبئة كل بيانات الكرت — راجعها واضغط حفظ ✓');
                }}
              />
            ) : addMode === 'paste' ? (
              <div className="space-y-3">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const txt = await navigator.clipboard.readText();
                        if (txt) setPasteText(txt);
                      } catch {
                        showToast('لم يُسمح بقراءة الحافظة — الصق النص يدوياً في المربع');
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    <span>لصق من الحافظة</span>
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="الصق هنا بيانات الشركة من السجل التجاري، منصة مقاول، LinkedIn، أو ملاحظاتك — سيتم استخراج الاسم والرقم والإيميل والموقع ورقم السجل تلقائياً..."
                  className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                />
                <button
                  type="button"
                  onClick={handleParsePaste}
                  disabled={!pasteText.trim()}
                  className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm disabled:opacity-50"
                >
                  تحليل النص وتعبئة الحقول
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">الاسم بالعربي *</label>
                    <input
                      value={addForm.name_ar}
                      onChange={(e) => setAddForm({ ...addForm, name_ar: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">الاسم بالإنجليزي</label>
                    <input
                      dir="ltr"
                      value={addForm.name_en}
                      onChange={(e) => setAddForm({ ...addForm, name_en: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">الفئة</label>
                    <select
                      value={addForm.company_class}
                      onChange={(e) => setAddForm({ ...addForm, company_class: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    >
                      <option value="A">فئة A (تطوير برمجيات)</option>
                      <option value="B">فئة B (يحتاج تأكيد)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">الحي</label>
                    <select
                      value={addForm.district}
                      onChange={(e) => setAddForm({ ...addForm, district: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    >
                      <option value="">اختر الحي</option>
                      {JEDDAH_DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">
                      رقم الهاتف (+966)
                      {previewPhoneType && (
                        <span className={`mr-1.5 text-[10px] px-1.5 py-0.5 rounded ${PHONE_TYPE_LABELS[previewPhoneType].badge}`}>
                          {PHONE_TYPE_LABELS[previewPhoneType].ar}
                        </span>
                      )}
                    </label>
                    <input
                      dir="ltr"
                      placeholder="05XXXXXXXX"
                      value={addForm.phone}
                      onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">البريد الإلكتروني</label>
                    <input
                      dir="ltr"
                      type="email"
                      value={addForm.email}
                      onChange={(e) => setAddForm({ ...addForm, email: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">الموقع الإلكتروني</label>
                    <input
                      dir="ltr"
                      placeholder="https://..."
                      value={addForm.website}
                      onChange={(e) => setAddForm({ ...addForm, website: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">رقم السجل التجاري</label>
                    <input
                      dir="ltr"
                      value={addForm.cr_number}
                      onChange={(e) => setAddForm({ ...addForm, cr_number: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-stone-500 mb-1">ملاحظات / النشاط</label>
                  <textarea
                    rows={2}
                    value={addForm.notes}
                    onChange={(e) => setAddForm({ ...addForm, notes: e.target.value })}
                    className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                  />
                </div>

                {(addForm.extra_phones.length > 0 || addForm.extra_emails.length > 0 || addForm.floor_suite || addForm.work_hours) && (
                  <div className="p-2.5 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-[11px] text-indigo-900 dark:text-indigo-200 space-y-1">
                    <div className="font-bold">بيانات إضافية من الكرت ستُحفظ تلقائياً:</div>
                    {addForm.extra_phones.length > 0 && (
                      <div>أرقام إضافية: <bdi dir="ltr" className="font-mono">{addForm.extra_phones.join(' · ')}</bdi></div>
                    )}
                    {addForm.extra_emails.length > 0 && (
                      <div>إيميلات إضافية: <bdi dir="ltr" className="font-mono">{addForm.extra_emails.join(' · ')}</bdi></div>
                    )}
                    {addForm.floor_suite && <div>الطابق / المكتب: {addForm.floor_suite}</div>}
                    {addForm.work_hours && <div>الدوام: {addForm.work_hours}</div>}
                  </div>
                )}

                {addError && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-200 text-xs space-y-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{addError}</span>
                    </div>
                    {dupWarning && (
                      <div className="space-y-1">
                        {dupWarning.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => { setShowAdd(false); onOpenCompany(d.id); }}
                            className="block underline text-teal-700 dark:text-teal-300"
                          >
                            فتح الشركة الموجودة: {d.name_display}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => handleCreateCompany(true)}
                          className="mt-1 px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs"
                        >
                          حفظ كشركة منفصلة رغم التشابه
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={addSaving || (!addForm.name_ar.trim() && !addForm.name_en.trim())}
                  onClick={() => handleCreateCompany(false)}
                  className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm disabled:opacity-50"
                >
                  {addSaving ? 'جارٍ الحفظ...' : 'حفظ الشركة'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showImport && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => {
            if (!importProgress?.running) setShowImport(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-stone-900 w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg">استيراد companies.csv</h3>
              <button
                type="button"
                disabled={Boolean(importProgress?.running)}
                onClick={() => setShowImport(false)}
                className="touch-target flex items-center justify-center rounded-xl disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
              يتم الاستيراد على دفعات (25 شركة/دفعة) للحفاظ على حدود Cloudflare المجانية. إعادة الاستيراد تحدّث حسب <code className="px-1 rounded bg-stone-100 dark:bg-stone-800">source_id</code> ولا تستبدل أبداً أي حقل قمت بتعديله يدوياً.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleCsvFile(f);
              }}
              className="w-full text-sm file:ml-3 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:bg-teal-700 file:text-white file:font-medium"
            />
            {importPreview && (
              <div className="p-3 rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-900 text-xs space-y-2">
                <div className="font-bold text-teal-900 dark:text-teal-200">معاينة قبل التنفيذ:</div>
                <div className="flex justify-between">
                  <span>إجمالي الصفوف: <strong>{importPreview.total}</strong></span>
                  <span>جديد: <strong className="text-emerald-700 dark:text-emerald-400">{importPreview.will_insert}</strong> · تحديث: <strong className="text-sky-700 dark:text-sky-400">{importPreview.will_update}</strong></span>
                </div>
                <button
                  type="button"
                  onClick={handleConfirmCsvImport}
                  className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm"
                >
                  تأكيد وبدء الاستيراد
                </button>
              </div>
            )}
            {importProgress && (
              <div className="space-y-2 p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs">
                <div className="flex justify-between">
                  <span>التقدم: {importProgress.done} / {importProgress.total}</span>
                  <span>جديد: {importProgress.inserted} · محدّث: {importProgress.updated}</span>
                </div>
                <div className="h-2 rounded-full bg-stone-200 dark:bg-stone-800 overflow-hidden">
                  <div
                    className="h-full bg-teal-600 transition-all"
                    style={{ width: `${importProgress.total ? Math.round((importProgress.done / importProgress.total) * 100) : 0}%` }}
                  />
                </div>
                {importProgress.error && <div className="text-red-600">{importProgress.error}</div>}
                {!importProgress.running && !importProgress.error && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">اكتمل الاستيراد بنجاح ✓</span>
                    {lastBatchId && importProgress.inserted > 0 && (
                      <button
                        type="button"
                        onClick={handleUndoLastImport}
                        className="text-xs text-red-600 underline"
                      >
                        تراجع عن الدفعة
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Dedup Modal */}
      {showDedup && (
        <DedupModal
          onClose={() => setShowDedup(false)}
          onMerged={() => fetchList(1)}
          onOpenCompany={onOpenCompany}
        />
      )}
      {/* Call Sprint Mode */}
      {showCallSprint && (
        <CallSprintModal
          companies={items}
          onClose={() => setShowCallSprint(false)}
          onLogged={() => fetchList(page)}
          onOpenCompany={onOpenCompany}
        />
      )}
    </div>
  );
}
