import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Building2,
  CalendarCheck2,
  FileText,
  Map as MapIcon,
  MessageSquareText,
  Moon,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useBodyScrollLock } from '../lib/scrollLock';
import { normalizeText } from '../../shared/utils';
import type { NavTab } from './Layout';

interface CommandPaletteProps {
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenCompany: (id: string) => void;
  onAddCompany: () => void;
  onToggleDark: () => void;
}

interface SearchCompany {
  id: string;
  name_display: string;
  district: string | null;
  company_class: string;
  fit_score?: number | null;
}

interface PaletteItem {
  key: string;
  run: () => void;
}

const NAV_ACTIONS: { id: NavTab; label: string; keywords: string; icon: typeof CalendarCheck2 }[] = [
  { id: 'today', label: 'الذهاب إلى: اليوم', keywords: 'اليوم متابعة جولة', icon: CalendarCheck2 },
  { id: 'companies', label: 'الذهاب إلى: الشركات', keywords: 'شركات بحث قائمة كانبان', icon: Building2 },
  { id: 'map', label: 'الذهاب إلى: الخريطة والجولة', keywords: 'خريطة موقع قريبة جولة', icon: MapIcon },
  { id: 'templates', label: 'الذهاب إلى: القوالب', keywords: 'قوالب رسائل واتساب ايميل', icon: MessageSquareText },
  { id: 'cv', label: 'الذهاب إلى: السيرة الذاتية (CV)', keywords: 'سيرة ذاتية cv pdf رابط', icon: FileText },
  { id: 'stats', label: 'الذهاب إلى: الإحصائيات والأولوية', keywords: 'احصائيات اولوية تقارير', icon: BarChart3 },
  { id: 'settings', label: 'الذهاب إلى: الإعدادات والنسخ الاحتياطي', keywords: 'اعدادات نسخ احتياطي حصص', icon: Settings },
];

export function CommandPalette({
  onClose,
  onNavigate,
  onOpenCompany,
  onAddCompany,
  onToggleDark,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchCompany[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useBodyScrollLock(true);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setActiveIdx(0);
      return;
    }
    const timer = window.setTimeout(() => {
      setLoading(true);
      apiFetch<{ items: SearchCompany[] }>(`/api/companies?class=active&q=${encodeURIComponent(q)}&limit=8`)
        .then((res) => {
          setResults(res.items ?? []);
          setActiveIdx(0);
        })
        .catch(() => setResults([]))
        .finally(() => setLoading(false));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query]);

  const normQuery = normalizeText(query);
  const filteredNav = useMemo(
    () =>
      NAV_ACTIONS.filter(
        (a) => !normQuery || normalizeText(`${a.label} ${a.keywords}`).includes(normQuery)
      ),
    [normQuery]
  );

  const flatItems = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];
    if (!query.trim()) {
      list.push({
        key: 'add',
        run: () => {
          onClose();
          onAddCompany();
        },
      });
      list.push({
        key: 'dark',
        run: () => {
          onToggleDark();
          onClose();
        },
      });
    } else {
      for (const c of results) {
        list.push({
          key: `co-${c.id}`,
          run: () => {
            onClose();
            onOpenCompany(c.id);
          },
        });
      }
    }
    for (const a of filteredNav) {
      list.push({
        key: `nav-${a.id}`,
        run: () => {
          onClose();
          onNavigate(a.id);
        },
      });
    }
    return list;
  }, [query, results, filteredNav, onClose, onAddCompany, onToggleDark, onOpenCompany, onNavigate]);

  useEffect(() => {
    if (activeIdx >= flatItems.length) setActiveIdx(Math.max(0, flatItems.length - 1));
  }, [flatItems.length, activeIdx]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (flatItems.length > 0) setActiveIdx((i) => (i + 1) % flatItems.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (flatItems.length > 0) setActiveIdx((i) => (i - 1 + flatItems.length) % flatItems.length);
      } else if (e.key === 'Enter' && flatItems[activeIdx]) {
        e.preventDefault();
        flatItems[activeIdx].run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, flatItems, activeIdx]);

  let cursor = 0;

  return (
    <div
      className="fixed inset-0 z-[140] bg-black/55 backdrop-blur-xs flex items-start justify-center pt-[12vh] p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 border-b border-stone-100 dark:border-stone-800">
          <Search className="w-4 h-4 text-stone-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ابحث بكلمة أو أكثر (مثلاً: react الروضة أو 055482)..."
            className="flex-1 h-13 bg-transparent text-sm focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-600"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2 space-y-2">
          {/* Quick Actions */}
          {!query.trim() && (
            <div className="space-y-0.5">
              <div className="px-2.5 py-1 text-[10px] font-bold text-stone-400">إجراءات سريعة</div>
              {(() => {
                const i = cursor++;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onAddCompany();
                    }}
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-2.5 text-sm text-right ${
                      activeIdx === i ? 'bg-teal-50 dark:bg-teal-950/60' : 'hover:bg-teal-50 dark:hover:bg-teal-950/40'
                    }`}
                  >
                    <Plus className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                    <span>إضافة شركة جديدة</span>
                  </button>
                );
              })()}
              {(() => {
                const i = cursor++;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleDark();
                      onClose();
                    }}
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-2.5 text-sm text-right ${
                      activeIdx === i ? 'bg-stone-100 dark:bg-stone-800' : 'hover:bg-stone-100 dark:hover:bg-stone-800'
                    }`}
                  >
                    <Moon className="w-4 h-4 text-stone-500" />
                    <span>تبديل الوضع الداكن / الفاتح</span>
                  </button>
                );
              })()}
            </div>
          )}

          {/* Company Search Results */}
          {query.trim() && (
            <div className="space-y-0.5">
              <div className="px-2.5 py-1 text-[10px] font-bold text-stone-400">
                الشركات {loading ? '(جارٍ البحث...)' : `(${results.length})`}
              </div>
              {results.map((c) => {
                const i = cursor++;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCompany(c.id);
                    }}
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-2 text-sm text-right ${
                      activeIdx === i ? 'bg-teal-50 dark:bg-teal-950/60' : 'hover:bg-teal-50 dark:hover:bg-teal-950/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{c.name_display}</div>
                      <div className="text-[11px] text-stone-500">{c.district || 'جدة'} · فئة {c.company_class}</div>
                    </div>
                    {(c.fit_score ?? 0) > 0 && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                        ملاءمة {c.fit_score}
                      </span>
                    )}
                  </button>
                );
              })}
              {!loading && results.length === 0 && (
                <p className="px-3 py-2 text-xs text-stone-400">لا توجد شركات مطابقة.</p>
              )}
            </div>
          )}

          {/* Navigation Shortcuts */}
          {filteredNav.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2.5 py-1 text-[10px] font-bold text-stone-400">التنقل</div>
              {filteredNav.map((a) => {
                const i = cursor++;
                const Icon = a.icon;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigate(a.id);
                    }}
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-2.5 text-sm text-right ${
                      activeIdx === i ? 'bg-stone-100 dark:bg-stone-800' : 'hover:bg-stone-100 dark:hover:bg-stone-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 text-stone-500" />
                    <span>{a.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="hidden sm:flex items-center justify-between px-4 py-2 border-t border-stone-100 dark:border-stone-800 text-[10px] text-stone-400">
          <span>↑/↓ للتنقل · Enter للفتح · Esc للإغلاق</span>
          <span>يدعم البحث متعدد الكلمات والأرقام الجزئية</span>
        </div>
      </div>
    </div>
  );
}
