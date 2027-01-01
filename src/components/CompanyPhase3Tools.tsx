import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Globe,
  Loader2,
  MapPin,
  SearchCheck,
  ShieldAlert,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import type { Company, PhoneType } from '../../shared/types';
import {
  PHONE_TYPE_LABELS,
  PIPELINE_LABELS,
  classifySaudiPhone,
} from '../../shared/utils';

interface CompanyPhase3ToolsProps {
  company: Company;
  onUpdated: () => void;
}

type PlaceCandidate =
  | string
  | {
      place_id?: string;
      id?: string;
      name?: string;
      displayName?: string | { text?: string };
      address?: string;
      businessStatus?: string | null;
      lat?: number | null;
      lng?: number | null;
    };

interface MatchResponse {
  matched?: boolean;
  ambiguous?: boolean;
  place_id?: string;
  candidates?: PlaceCandidate[];
  message?: string;
}

interface LivePlaceDetails {
  id?: string;
  name?: string;
  displayName?: string | { text?: string };
  formattedAddress?: string | null;
  phone?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  website?: string;
  websiteUri?: string;
  status?: string;
  businessStatus?: string;
  rating?: number | null;
  userRatingCount?: number | null;
  openingHours?: {
    openNow: boolean | null;
    weekdayDescriptions: string[];
  } | null;
  location?: { latitude?: number; longitude?: number; lat?: number; lng?: number };
}

interface VerifyResponse {
  live?: LivePlaceDetails;
  google?: LivePlaceDetails;
  place?: LivePlaceDetails;
  saved?: Partial<Company> & { phones?: string[] };
}

interface WebsitePhoneCandidate {
  value: string;
  phone_type?: PhoneType;
}

interface WebsiteFetchResponse {
  title?: string;
  source_url?: string;
  url?: string;
  phones?: (string | WebsitePhoneCandidate)[];
  emails?: string[];
  pages_fetched?: string[];
}

function getCandidateId(c: PlaceCandidate): string {
  if (typeof c === 'string') return c;
  return c.place_id || c.id || '';
}

function getCandidateLabel(c: PlaceCandidate): string {
  if (typeof c === 'string') return c;
  const dn = typeof c.displayName === 'string' ? c.displayName : c.displayName?.text;
  return dn || c.name || c.place_id || c.id || 'مرشح';
}

function formatBusinessStatus(status?: string | null): { label: string; className: string } | null {
  if (!status) return null;
  if (status === 'OPERATIONAL') {
    return { label: 'يعمل', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' };
  }
  if (status === 'CLOSED_TEMPORARILY') {
    return { label: 'مغلق مؤقتاً', className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' };
  }
  if (status === 'CLOSED_PERMANENTLY') {
    return { label: 'مغلق نهائياً', className: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' };
  }
  return { label: status, className: 'bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300' };
}

function normalizeLiveDetails(res: VerifyResponse): {
  name: string;
  address: string;
  phone: string;
  website: string;
  status: string;
  rating: number | null;
  userRatingCount: number | null;
  openingHours: { openNow: boolean | null; weekdayDescriptions: string[] } | null;
  lat: number | null;
  lng: number | null;
} {
  const src = res.live ?? res.google ?? res.place ?? (res as unknown as LivePlaceDetails);
  const dn = typeof src.displayName === 'string' ? src.displayName : src.displayName?.text;
  const lat = src.location?.latitude ?? src.location?.lat ?? null;
  const lng = src.location?.longitude ?? src.location?.lng ?? null;
  return {
    name: dn || src.name || '—',
    address: src.formattedAddress || '—',
    phone: src.internationalPhoneNumber || src.nationalPhoneNumber || src.phone || '—',
    website: src.websiteUri || src.website || '—',
    status: src.businessStatus || src.status || '—',
    rating: typeof src.rating === 'number' ? src.rating : null,
    userRatingCount: typeof src.userRatingCount === 'number' ? src.userRatingCount : null,
    openingHours: src.openingHours ?? null,
    lat: typeof lat === 'number' ? lat : null,
    lng: typeof lng === 'number' ? lng : null,
  };
}

export function CompanyPhase3Tools({ company, onUpdated }: CompanyPhase3ToolsProps) {
  const [busy, setBusy] = useState<'match' | 'confirm' | 'verify' | 'coords' | 'website' | 'save-contacts' | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'warn' | 'error'; text: string } | null>(null);

  // Ambiguous Place ID candidates
  const [candidates, setCandidates] = useState<PlaceCandidate[] | null>(null);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string>('');
  const [matchedCoords, setMatchedCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [showHoursList, setShowHoursList] = useState(false);

  // Live Google Places verification result (read-only!)
  const [liveData, setLiveData] = useState<ReturnType<typeof normalizeLiveDetails> | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);

  // Website extraction review modal
  const [webModal, setWebModal] = useState<{
    title: string;
    sourceUrl: string;
    phones: { value: string; phoneType: PhoneType }[];
    emails: string[];
  } | null>(null);
  const [checkedPhones, setCheckedPhones] = useState<Record<string, boolean>>({});
  const [checkedEmails, setCheckedEmails] = useState<Record<string, boolean>>({});

  const handleApiError = (err: unknown, fallback: string) => {
    if (err instanceof ApiError) {
      const isQuota =
        err.status === 429 ||
        Boolean(err.data && typeof err.data === 'object' && 'quota_reached' in err.data);
      if (isQuota) {
        setNotice({
          type: 'warn',
          text: 'تم الوصول للحد المسموح لاستعلامات Google Places اليوم/الشهر (Quota Reached). حاول لاحقاً أو استخدم روابط البحث اليدوية.',
        });
        return;
      }
      if (err.status === 503) {
        setNotice({
          type: 'warn',
          text: err.message || 'مفتاح Google Places غير مهيأ على الخادم (GOOGLE_PLACES_API_KEY).',
        });
        return;
      }
      setNotice({ type: 'error', text: err.message || fallback });
      return;
    }
    setNotice({ type: 'error', text: err instanceof Error ? err.message : fallback });
  };

  const handleMatchPlaceId = async () => {
    setBusy('match');
    setNotice(null);
    setCandidates(null);
    setMatchedCoords(null);
    try {
      const res = await apiFetch<MatchResponse>(`/api/companies/${company.id}/places/match`, {
        method: 'POST',
      });
      if (res.ambiguous && Array.isArray(res.candidates) && res.candidates.length > 0) {
        setCandidates(res.candidates);
        setSelectedPlaceId(getCandidateId(res.candidates[0]));
        setNotice({
          type: 'warn',
          text: 'تم العثور على أكثر من فرع/نتيجة — اختر الفرع الصحيح في جدة من القائمة أدناه.',
        });
      } else if (res.place_id) {
        const first = Array.isArray(res.candidates) ? res.candidates[0] : undefined;
        if (first && typeof first !== 'string' && typeof first.lat === 'number' && typeof first.lng === 'number') {
          setMatchedCoords({ lat: first.lat, lng: first.lng });
        }
        setNotice({ type: 'success', text: 'تمت مطابقة وحفظ Place ID بنجاح ✓' });
        onUpdated();
      } else {
        setNotice({ type: 'warn', text: res.message || 'لم يتم العثور على مطابقة في Google Places.' });
      }
    } catch (err) {
      handleApiError(err, 'تعذر مطابقة Place ID');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmPlaceId = async () => {
    if (!selectedPlaceId) return;
    setBusy('confirm');
    setNotice(null);
    try {
      await apiFetch(`/api/companies/${company.id}/places/confirm`, {
        method: 'POST',
        body: JSON.stringify({ place_id: selectedPlaceId }),
      });
      const picked = candidates?.find((c) => getCandidateId(c) === selectedPlaceId);
      if (picked && typeof picked !== 'string' && typeof picked.lat === 'number' && typeof picked.lng === 'number') {
        await apiFetch(`/api/companies/${company.id}/places/save-coords`, {
          method: 'POST',
          body: JSON.stringify({ lat: picked.lat, lng: picked.lng }),
        });
      }
      setCandidates(null);
      setNotice({ type: 'success', text: 'تم تأكيد وحفظ الفرع وإحداثياته المؤقتة (30 يوماً) ✓' });
      onUpdated();
    } catch (err) {
      handleApiError(err, 'تعذر تأكيد Place ID');
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyLive = async () => {
    setBusy('verify');
    setNotice(null);
    try {
      const res = await apiFetch<VerifyResponse>(`/api/companies/${company.id}/places/verify`, {
        method: 'POST',
      });
      setVerifyResult(res);
      setLiveData(normalizeLiveDetails(res));
      setNotice({ type: 'success', text: 'تم جلب البيانات الحية من Google Places (عرض للقراءة فقط).' });
    } catch (err) {
      handleApiError(err, 'تعذر التحقق الحي من Google Places');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveLiveCoords = async () => {
    if (!liveData || liveData.lat === null || liveData.lng === null) return;
    setBusy('coords');
    setNotice(null);
    try {
      await apiFetch(`/api/companies/${company.id}/places/save-coords`, {
        method: 'POST',
        body: JSON.stringify({ lat: liveData.lat, lng: liveData.lng }),
      });
      setNotice({ type: 'success', text: 'تم حفظ الإحداثيات المؤقتة (صالحة لمدة 30 يوماً كحد أقصى) ✓' });
      onUpdated();
    } catch (err) {
      handleApiError(err, 'تعذر حفظ الإحداثيات');
    } finally {
      setBusy(null);
    }
  };

  const handleFetchWebsite = async () => {
    setBusy('website');
    setNotice(null);
    try {
      const res = await apiFetch<WebsiteFetchResponse>(`/api/companies/${company.id}/fetch-website`, {
        method: 'POST',
      });
      const rawPhones = res.phones ?? [];
      const phones = rawPhones
        .map((p) => {
          const val = typeof p === 'string' ? p : p.value;
          const pt = typeof p === 'string' ? classifySaudiPhone(val) : (p.phone_type ?? classifySaudiPhone(val));
          return { value: val, phoneType: pt };
        })
        .filter((p) => Boolean(p.value));

      const emails = Array.from(new Set((res.emails ?? []).filter(Boolean)));

      if (phones.length === 0 && emails.length === 0) {
        setNotice({ type: 'warn', text: 'تم فحص الموقع ولكن لم يتم العثور على أرقام هواتف أو بريد إلكتروني.' });
        return;
      }

      const initPhones: Record<string, boolean> = {};
      phones.forEach((p) => { initPhones[p.value] = true; });
      const initEmails: Record<string, boolean> = {};
      emails.forEach((e) => { initEmails[e] = true; });

      setCheckedPhones(initPhones);
      setCheckedEmails(initEmails);
      setWebModal({
        title: res.title || company.name_display,
        sourceUrl: res.source_url || res.url || company.website || '',
        phones,
        emails,
      });
    } catch (err) {
      handleApiError(err, 'تعذر جلب البيانات من الموقع الإلكتروني');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveSelectedContacts = async () => {
    if (!webModal) return;
    const selectedPhones = webModal.phones.filter((p) => checkedPhones[p.value]);
    const selectedEmails = webModal.emails.filter((e) => checkedEmails[e]);

    if (selectedPhones.length === 0 && selectedEmails.length === 0) {
      setWebModal(null);
      return;
    }

    setBusy('save-contacts');
    try {
      let savedCount = 0;
      for (const p of selectedPhones) {
        await apiFetch(`/api/companies/${company.id}/contacts`, {
          method: 'POST',
          body: JSON.stringify({
            contact_type: 'phone',
            value: p.value,
            source_type: 'website',
            source_url: webModal.sourceUrl || null,
          }),
        });
        savedCount++;
      }
      for (const email of selectedEmails) {
        await apiFetch(`/api/companies/${company.id}/contacts`, {
          method: 'POST',
          body: JSON.stringify({
            contact_type: 'email',
            value: email,
            source_type: 'website',
            source_url: webModal.sourceUrl || null,
          }),
        });
        savedCount++;
      }
      setWebModal(null);
      setNotice({ type: 'success', text: `تم حفظ ${savedCount} جهة اتصال من الموقع الإلكتروني ✓` });
      onUpdated();
    } catch (err) {
      handleApiError(err, 'تعذر حفظ بعض جهات الاتصال');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <h3 className="font-bold text-sm">أدوات التحقق والموقع (المرحلة 3)</h3>
        </div>
        {company.place_id && (
          <span
            dir="ltr"
            className="text-[11px] px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950 text-teal-800 dark:text-teal-300 font-mono max-w-[200px] truncate"
            title={company.place_id}
          >
            Place ID: {company.place_id}
          </span>
        )}
      </div>

      {/* Action Buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={handleMatchPlaceId}
          className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-950 hover:bg-stone-100 dark:hover:bg-stone-800 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          {busy === 'match' ? <Loader2 className="w-4 h-4 animate-spin" /> : <MapPin className="w-4 h-4 text-teal-700 dark:text-teal-400" />}
          <span>مطابقة Place ID</span>
        </button>

        <button
          type="button"
          disabled={busy !== null || !company.place_id}
          onClick={handleVerifyLive}
          title={!company.place_id ? 'طابق Place ID أولاً لتفعيل التحقق الحي' : undefined}
          className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-950 hover:bg-stone-100 dark:hover:bg-stone-800 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
        >
          {busy === 'verify' ? <Loader2 className="w-4 h-4 animate-spin" /> : <SearchCheck className="w-4 h-4 text-sky-700 dark:text-sky-400" />}
          <span>تحقق حي (Google Places)</span>
        </button>

        <button
          type="button"
          disabled={busy !== null || !company.website}
          onClick={handleFetchWebsite}
          title={!company.website ? 'أضف رابط الموقع الإلكتروني للشركة أولاً' : undefined}
          className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-950 hover:bg-stone-100 dark:hover:bg-stone-800 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
        >
          {busy === 'website' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />}
          <span>جلب من الموقع الإلكتروني</span>
        </button>
      </div>

      {/* Feedback Notice */}
      {notice && (
        <div
          className={`p-3 rounded-xl text-xs flex items-start gap-2 border ${
            notice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : notice.type === 'warn'
              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : notice.type === 'warn' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span className="leading-relaxed">{notice.text}</span>
        </div>
      )}

      {/* Quick save coords after single exact match */}
      {matchedCoords && (
        <div className="p-3 rounded-xl bg-teal-50/60 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-900 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-teal-900 dark:text-teal-200">
            تم جلب إحداثيات الموقع — هل تريد تثبيتها على الخريطة (30 يوماً)؟
          </span>
          <button
            type="button"
            disabled={busy !== null}
            onClick={async () => {
              setBusy('coords');
              try {
                await apiFetch(`/api/companies/${company.id}/places/save-coords`, {
                  method: 'POST',
                  body: JSON.stringify(matchedCoords),
                });
                setMatchedCoords(null);
                setNotice({ type: 'success', text: 'تم حفظ الإحداثيات المؤقتة على الخريطة ✓' });
                onUpdated();
              } catch (err) {
                handleApiError(err, 'تعذر حفظ الإحداثيات');
              } finally {
                setBusy(null);
              }
            }}
            className="touch-target px-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium disabled:opacity-50"
          >
            {busy === 'coords' ? 'جارٍ الحفظ...' : 'حفظ الإحداثيات'}
          </button>
        </div>
      )}

      {/* Ambiguous Place ID Picker */}
      {candidates && candidates.length > 0 && (
        <div className="p-3.5 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-2.5">
          <div className="text-xs font-bold">اختر الفرع المطابق في جدة:</div>
          <div className="space-y-1.5">
            {candidates.map((cand) => {
              const id = getCandidateId(cand);
              const label = getCandidateLabel(cand);
              const address = typeof cand !== 'string' ? cand.address : undefined;
              const statusMeta = typeof cand !== 'string' ? formatBusinessStatus(cand.businessStatus) : null;
              return (
                <label
                  key={id}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer text-xs ${
                    selectedPlaceId === id
                      ? 'border-teal-600 bg-teal-50/50 dark:bg-teal-950/30'
                      : 'border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900'
                  }`}
                >
                  <input
                    type="radio"
                    name="place_candidate"
                    checked={selectedPlaceId === id}
                    onChange={() => setSelectedPlaceId(id)}
                    className="mt-1"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-stone-900 dark:text-stone-100">{label}</span>
                      {statusMeta && (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                      )}
                    </div>
                    {address && <div className="text-[11px] text-stone-600 dark:text-stone-400 leading-snug">{address}</div>}
                    <div dir="ltr" className="text-[10px] text-stone-400 font-mono truncate">{id}</div>
                  </div>
                </label>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy !== null || !selectedPlaceId}
              onClick={handleConfirmPlaceId}
              className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
            >
              {busy === 'confirm' ? 'جارٍ التأكيد...' : 'تأكيد الفرع وتثبيت الإحداثيات'}
            </button>
            <button
              type="button"
              onClick={() => setCandidates(null)}
              className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs"
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {/* Side-by-side Live Google Places vs Saved D1 Data (Read-Only!) */}
      {liveData && (
        <div className="p-3.5 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold">مقارنة البيانات الحية (Google Places) مع بياناتك المحفوظة</h4>
              <p className="text-[11px] text-stone-500">
                عرض حي للقراءة فقط — لا يتم نسخ بيانات Google إلى قاعدة البيانات تلقائياً.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setLiveData(null);
                setVerifyResult(null);
              }}
              className="touch-target flex items-center justify-center rounded-xl text-stone-400"
              aria-label="إغلاق المقارنة"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            {/* Saved D1 Column */}
            <div className="p-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-1.5">
              <div className="text-[11px] font-bold text-stone-500">المحفوظ لديك (D1)</div>
              <div><span className="text-stone-500">الاسم:</span> <span className="font-medium">{company.name_display}</span></div>
              <div><span className="text-stone-500">الهاتف:</span> <span dir="ltr" className="font-medium">{(verifyResult?.saved?.phones?.join(' ، ')) || company.primary_phone || '—'}</span></div>
              <div className="truncate"><span className="text-stone-500">الموقع:</span> <span dir="ltr" className="font-medium">{company.website || '—'}</span></div>
              <div><span className="text-stone-500">الحالة:</span> <span className="font-medium">{PIPELINE_LABELS[company.pipeline_status] ?? company.pipeline_status}</span></div>
            </div>

            {/* Live Google Places Column (Read-only) */}
            <div className="p-3 rounded-xl bg-sky-50/60 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="text-[11px] font-bold text-sky-800 dark:text-sky-300">بيانات Google Places الحية (للقراءة فقط)</div>
                {(() => {
                  const st = formatBusinessStatus(liveData.status);
                  return st ? (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${st.className}`}>
                      {st.label}
                    </span>
                  ) : null;
                })()}
              </div>
              <div><span className="text-stone-500">الاسم:</span> <span className="font-medium">{liveData.name}</span></div>
              {liveData.address !== '—' && (
                <div><span className="text-stone-500">العنوان:</span> <span className="font-medium">{liveData.address}</span></div>
              )}
              <div><span className="text-stone-500">الهاتف:</span> <span dir="ltr" className="font-medium">{liveData.phone}</span></div>
              <div className="truncate"><span className="text-stone-500">الموقع:</span> <span dir="ltr" className="font-medium">{liveData.website}</span></div>
              {liveData.rating !== null && (
                <div className="inline-flex items-center gap-1 pt-0.5 text-[11px]">
                  <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                  <span className="font-bold">{liveData.rating.toFixed(1)}</span>
                  {liveData.userRatingCount !== null && (
                    <span className="text-stone-500">({liveData.userRatingCount} تقييم)</span>
                  )}
                </div>
              )}
              {liveData.openingHours && (
                <div className="pt-1.5 border-t border-sky-200/70 dark:border-sky-900/60 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1 text-[11px] font-medium">
                      <Clock className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400" />
                      {liveData.openingHours.openNow === true ? (
                        <span className="text-emerald-700 dark:text-emerald-400 font-bold">مفتوح الآن</span>
                      ) : liveData.openingHours.openNow === false ? (
                        <span className="text-red-600 dark:text-red-400 font-bold">مغلق الآن</span>
                      ) : (
                        <span className="text-stone-600 dark:text-stone-400">ساعات الدوام</span>
                      )}
                    </div>
                    {liveData.openingHours.weekdayDescriptions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowHoursList((v) => !v)}
                        className="text-[11px] text-sky-700 dark:text-sky-400 underline"
                      >
                        {showHoursList ? 'إخفاء الأيام' : 'عرض الأسبوع'}
                      </button>
                    )}
                  </div>
                  {showHoursList && liveData.openingHours.weekdayDescriptions.length > 0 && (
                    <ul className="space-y-0.5 text-[11px] text-stone-600 dark:text-stone-300 pt-1">
                      {liveData.openingHours.weekdayDescriptions.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>

          {liveData.lat !== null && liveData.lng !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-stone-200 dark:border-stone-800">
              <span className="text-[11px] text-stone-500" dir="ltr">
                {liveData.lat.toFixed(5)}, {liveData.lng.toFixed(5)}
              </span>
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleSaveLiveCoords}
                className="touch-target px-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
              >
                {busy === 'coords' ? 'جارٍ الحفظ...' : 'حفظ الإحداثيات المؤقتة (30 يوماً)'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Website Extraction Review Modal */}
      {webModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white dark:bg-stone-900 w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-base">مراجعة البيانات المستخرجة من الموقع</h3>
                <p className="text-xs text-stone-500 truncate max-w-xs" dir="ltr">{webModal.sourceUrl}</p>
              </div>
              <button
                type="button"
                onClick={() => setWebModal(null)}
                className="touch-target flex items-center justify-center rounded-xl"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-stone-500 dark:text-stone-400">
              اختر الأرقام والإيميلات التي ترغب بحفظها في جهات اتصال الشركة:
            </p>

            {webModal.phones.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-bold text-stone-700 dark:text-stone-300">
                  أرقام الهواتف ({webModal.phones.length})
                </div>
                <div className="space-y-1.5">
                  {webModal.phones.map((p) => (
                    <label
                      key={p.value}
                      className="flex items-center justify-between gap-2 p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={Boolean(checkedPhones[p.value])}
                          onChange={(e) => setCheckedPhones((prev) => ({ ...prev, [p.value]: e.target.checked }))}
                          className="w-4 h-4 rounded"
                        />
                        <span dir="ltr" className="text-sm font-medium">{p.value}</span>
                      </div>
                      <span className={`text-[11px] px-2 py-0.5 rounded font-medium ${PHONE_TYPE_LABELS[p.phoneType].badge}`}>
                        {PHONE_TYPE_LABELS[p.phoneType].ar}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {webModal.emails.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-bold text-stone-700 dark:text-stone-300">
                  البريد الإلكتروني ({webModal.emails.length})
                </div>
                <div className="space-y-1.5">
                  {webModal.emails.map((email) => (
                    <label
                      key={email}
                      className="flex items-center gap-2.5 p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(checkedEmails[email])}
                        onChange={(e) => setCheckedEmails((prev) => ({ ...prev, [email]: e.target.checked }))}
                        className="w-4 h-4 rounded"
                      />
                      <span dir="ltr" className="text-sm font-medium break-all">{email}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                disabled={busy === 'save-contacts'}
                onClick={handleSaveSelectedContacts}
                className="flex-1 touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium disabled:opacity-50"
              >
                {busy === 'save-contacts' ? 'جارٍ الحفظ...' : 'حفظ المحدد في جهات الاتصال'}
              </button>
              <button
                type="button"
                onClick={() => setWebModal(null)}
                className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-sm"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
