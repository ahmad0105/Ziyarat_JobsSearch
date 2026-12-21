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
  WifiOff,
} from 'lucide-react';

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
  children: React.ReactNode;
}

const PRIMARY_NAV: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'today', label: 'اليوم', icon: CalendarCheck2 },
  { id: 'companies', label: 'الشركات', icon: Building2 },
  { id: 'templates', label: 'القوالب', icon: MessageSquareText },
  { id: 'cv', label: 'السيرة', icon: FileText },
  { id: 'settings', label: 'الإعدادات', icon: Settings },
];

const SECONDARY_NAV: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }>; phase: string }[] = [
  { id: 'map', label: 'الخريطة', icon: MapPin, phase: 'المرحلة 3' },
  { id: 'stats', label: 'الإحصائيات', icon: BarChart3, phase: 'المرحلة 4' },
];

export function Layout({ activeTab, onNavigate, dark, onToggleDark, offline, children }: LayoutProps) {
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
                  className={`w-full touch-target flex items-center justify-between px-3.5 rounded-xl text-sm font-medium transition-colors ${
                    active
                      ? 'bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300'
                      : 'text-stone-500 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800/70'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-5 h-5 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-500 dark:text-stone-400">
                    {item.phase}
                  </span>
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
          <button
            type="button"
            onClick={onToggleDark}
            aria-label={dark ? 'الوضع الفاتح' : 'الوضع الداكن'}
            className="touch-target flex items-center justify-center rounded-xl text-stone-600 dark:text-stone-300"
          >
            {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
        </header>

        {offline && (
          <div className="bg-amber-600 text-white text-xs sm:text-sm px-4 py-2 flex items-center justify-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>أنت غير متصل بالإنترنت — يتم حفظ مسوداتك محلياً ولن تضيع أي مدخلات.</span>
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

      {/* Mobile Bottom Navigation */}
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
    </div>
  );
}
