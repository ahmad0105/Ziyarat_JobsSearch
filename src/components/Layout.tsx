import React from 'react';
import {
  Building2,
  CalendarCheck2,
  FileText,
  MapPin,
  MessageSquareText,
  Moon,
  Settings,
  Sun,
  BarChart3,
  CheckCircle2,
  RefreshCw,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import type { OfflineAction } from '../lib/offlineQueue';

export type NavTab =
  | 'today'
  | 'companies'
  | 'templates'
  | 'cv'
  | 'map'
  | 'stats'
  | 'settings';

interface LayoutProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  dark: boolean;
  onToggleDark: () => void;
  offline: boolean;
  pendingSyncCount?: number;
  failedActions?: OfflineAction[];
  syncing?: boolean;
  lastSyncMessage?: string | null;
  onSyncNow?: () => void;
  onRetryFailed?: (id: string) => void;
  onDiscardFailed?: (id: string) => void;
  hideMobileNav?: boolean;
  children: React.ReactNode;
}

const PRIMARY_NAV: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'today', label: 'اليوم', icon: CalendarCheck2 },
  { id: 'companies', label: 'الشركات', icon: Building2 },
  { id: 'map', label: 'الخريطة', icon: MapPin },
  { id: 'cv', label: 'السيرة', icon: FileText },
  { id: 'settings', label: 'الإعدادات', icon: Settings },
];

const SECONDARY_NAV: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'templates', label: 'القوالب', icon: MessageSquareText },
  { id: 'stats', label: 'الإحصائيات', icon: BarChart3 },
];

export function Layout({
  activeTab,
  onNavigate,
  dark,
  onToggleDark,
  offline,
  pendingSyncCount = 0,
  failedActions = [],
  syncing = false,
  lastSyncMessage = null,
  onSyncNow,
  onRetryFailed,
  onDiscardFailed,
  hideMobileNav = false,
  children,
}: LayoutProps) {
  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100">
      {/* Desktop Right Sidebar (RTL) */}
      <aside className="hidden md:flex md:flex-col md:w-64 md:shrink-0 border-l border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 sticky top-0 h-screen">
        <div className="p-5 flex items-center justify-between border-b border-stone-200 dark:border-stone-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center font-bold text-lg shadow-sm">
              ز
            </div>
            <div>
              <h1 className="font-bold text-lg leading-tight">زيارات</h1>
              <p className="text-xs text-stone-500 dark:text-stone-400">شركات التقنية — جدة</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleDark}
            aria-label={dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن'}
            className="touch-target flex items-center justify-center rounded-xl text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
          >
            {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`w-full touch-target flex items-center gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300'
                    : 'text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800/70'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}

          <div className="pt-4 mt-4 border-t border-stone-200 dark:border-stone-800 space-y-1">
            {SECONDARY_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`w-full touch-target flex items-center gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors ${
                    active
                      ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300'
                      : 'text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800/70'
                  }`}
                >
                  <Icon className="w-5 h-5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="p-4 border-t border-stone-200 dark:border-stone-800 text-[11px] text-stone-500 dark:text-stone-400">
          © Overture Maps Foundation,{' '}
          <a href="https://overturemaps.org" target="_blank" rel="noreferrer" className="underline hover:text-teal-700">
            overturemaps.org
          </a>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 pb-20 md:pb-0">
        {/* Mobile Top Bar */}
        <header className="md:hidden sticky top-0 z-30 flex items-center justify-between px-4 h-14 bg-white/95 dark:bg-stone-900/95 backdrop-blur border-b border-stone-200 dark:border-stone-800">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center font-bold">
              ز
            </div>
            <span className="font-bold text-base">زيارات</span>
          </div>
          <div className="flex items-center gap-1">
            {SECONDARY_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  aria-label={item.label}
                  className={`touch-target px-2.5 flex items-center justify-center gap-1 rounded-xl text-xs font-medium transition-colors ${
                    active
                      ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300'
                      : 'text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={onToggleDark}
              aria-label={dark ? 'الوضع الفاتح' : 'الوضع الداكن'}
              className="touch-target flex items-center justify-center rounded-xl text-stone-600 dark:text-stone-300"
            >
              {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
          </div>
        </header>

        {offline && (
          <div className="bg-amber-600 text-white text-xs sm:text-sm px-4 py-2 flex items-center justify-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>أنت غير متصل بالإنترنت — يتم حفظ مسوداتك محلياً ولن تضيع أي مدخلات.</span>
          </div>
        )}

        {pendingSyncCount > 0 && (
          <div className="bg-teal-700 dark:bg-teal-900 text-white text-xs sm:text-sm px-4 py-2 flex flex-wrap items-center justify-center gap-3">
            <span>بانتظار المزامنة: {pendingSyncCount} عملية</span>
            {onSyncNow && (
              <button
                type="button"
                onClick={onSyncNow}
                disabled={syncing || offline}
                className="touch-target px-3 py-1 rounded-lg bg-white/15 hover:bg-white/25 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? 'جارٍ المزامنة...' : 'مزامنة الآن'}</span>
              </button>
            )}
          </div>
        )}

        {lastSyncMessage && pendingSyncCount === 0 && failedActions.length === 0 && (
          <div className="bg-emerald-600 dark:bg-emerald-800 text-white text-xs sm:text-sm px-4 py-2 flex items-center justify-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{lastSyncMessage}</span>
          </div>
        )}

        {failedActions.length > 0 && (
          <div className="bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-900 text-red-800 dark:text-red-200 text-xs px-4 py-2.5 space-y-1.5">
            <div className="flex items-center justify-center gap-1.5 font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>فشلت مزامنة {failedActions.length} عملية (أخطاء بيانات — يرجى المراجعة):</span>
            </div>
            <div className="max-w-3xl mx-auto space-y-1">
              {failedActions.slice(0, 3).map((fa) => (
                <div key={fa.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/70 dark:bg-stone-900/60 rounded-lg px-2.5 py-1.5">
                  <span className="min-w-0 truncate">
                    <strong>{fa.label || fa.method}</strong>
                    {fa.lastError ? ` — ${fa.lastError}` : ''}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onRetryFailed && (
                      <button
                        type="button"
                        onClick={() => onRetryFailed(fa.id)}
                        className="px-2 py-0.5 rounded bg-red-700 text-white font-medium"
                      >
                        إعادة المحاولة
                      </button>
                    )}
                    {onDiscardFailed && (
                      <button
                        type="button"
                        onClick={() => onDiscardFailed(fa.id)}
                        className="px-2 py-0.5 rounded border border-red-300 dark:border-red-800"
                      >
                        حذف
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <main className="flex-1 w-full max-w-5xl mx-auto px-3.5 sm:px-6 py-4 sm:py-6">
          {children}
          <footer className="md:hidden mt-8 pt-4 border-t border-stone-200 dark:border-stone-800 text-center text-[11px] text-stone-500 dark:text-stone-400">
            © Overture Maps Foundation,{' '}
            <a href="https://overturemaps.org" target="_blank" rel="noreferrer" className="underline">
              overturemaps.org
            </a>
          </footer>
        </main>
      </div>

      {/* Mobile Bottom Navigation (hidden on detail screens that provide their own sticky action bar) */}
      {!hideMobileNav && (
        <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-stone-900/95 backdrop-blur border-t border-stone-200 dark:border-stone-800 pb-[env(safe-area-inset-bottom)]">
          <div className="grid grid-cols-5">
            {PRIMARY_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`flex flex-col items-center justify-center py-2 min-h-[56px] gap-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? 'text-teal-700 dark:text-teal-400'
                      : 'text-stone-500 dark:text-stone-400'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}
