import { Suspense, lazy, useEffect, useState } from 'react';
import { Layout, type NavTab } from './components/Layout';
import { TodayPage } from './pages/TodayPage';
import { useOfflineQueue } from './lib/offlineQueue';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { SubTab } from './components/company/types';

const TAB_LABELS: Record<NavTab, string> = {
  today: 'اليوم',
  companies: 'الشركات',
  templates: 'القوالب',
  cv: 'السيرة الذاتية',
  map: 'الخريطة',
  stats: 'الإحصائيات',
  settings: 'الإعدادات',
};

// Code-split heavy secondary pages so Today loads blazingly fast on Jeddah 4G
const CompaniesPage = lazy(() => import('./pages/CompaniesPage').then((m) => ({ default: m.CompaniesPage })));
const CompanyDetailPage = lazy(() => import('./pages/CompanyDetailPage').then((m) => ({ default: m.CompanyDetailPage })));
const TemplatesPage = lazy(() => import('./pages/TemplatesPage').then((m) => ({ default: m.TemplatesPage })));
const CvPage = lazy(() => import('./pages/CvPage').then((m) => ({ default: m.CvPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const MapPage = lazy(() => import('./pages/MapPage').then((m) => ({ default: m.MapPage })));
const StatsPage = lazy(() => import('./pages/StatsPage').then((m) => ({ default: m.StatsPage })));

const VALID_TABS = new Set<NavTab>(['today', 'companies', 'templates', 'cv', 'map', 'stats', 'settings']);

interface ParsedRoute {
  tab: NavTab;
  companyId: string | null;
  quickAddText: string | null;
  initialStatus: string | null;
  initialHiringStage: string | null;
  startTour: boolean;
}

function parseRouteFromUrl(): ParsedRoute {
  // Check top-level query params (used by PWA share_target & iOS Shortcuts)
  const searchParams = new URLSearchParams(window.location.search);
  const sharedParts = [
    searchParams.get('title'),
    searchParams.get('text'),
    searchParams.get('url'),
    searchParams.get('quickAdd'),
  ]
    .map((s) => (s ?? '').trim())
    .filter(Boolean);

  if (sharedParts.length > 0) {
    // Clean URL search params so refresh doesn't re-trigger
    window.history.replaceState({}, '', `${window.location.pathname}#/companies`);
    return {
      tab: 'companies',
      companyId: null,
      quickAddText: sharedParts.join('\n'),
      initialStatus: null,
      initialHiringStage: null,
      startTour: false,
    };
  }

  const rawHash = window.location.hash.replace(/^#\/?/, '').trim();
  if (!rawHash) {
    return { tab: 'today', companyId: null, quickAddText: null, initialStatus: null, initialHiringStage: null, startTour: false };
  }

  const [pathPart, queryPart] = rawHash.split('?');
  const hashParams = new URLSearchParams(queryPart ?? '');
  const [segment, id] = pathPart.split('/');

  const quickAddHash = hashParams.get('quickAdd')?.trim() || null;
  const initialStatus = hashParams.get('status')?.trim() || null;
  const initialHiringStage = hashParams.get('hiring_stage')?.trim() || null;
  const startTour = hashParams.get('tour') === '1';

  if (segment === 'companies' && id) {
    return {
      tab: 'companies',
      companyId: decodeURIComponent(id),
      quickAddText: null,
      initialStatus: null,
      initialHiringStage: null,
      startTour: false,
    };
  }
  if (VALID_TABS.has(segment as NavTab)) {
    return {
      tab: segment as NavTab,
      companyId: null,
      quickAddText: quickAddHash,
      initialStatus,
      initialHiringStage,
      startTour,
    };
  }
  return { tab: 'today', companyId: null, quickAddText: null, initialStatus: null, initialHiringStage: null, startTour: false };
}

function buildHash(tab: NavTab, companyId: string | null): string {
  if (companyId) return `#/companies/${encodeURIComponent(companyId)}`;
  return `#/${tab}`;
}

export default function App() {
  const initialRoute = parseRouteFromUrl();
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [returnTab, setReturnTab] = useState<NavTab>(initialRoute.tab);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(initialRoute.companyId);
  const [openAddOnCompanies, setOpenAddOnCompanies] = useState(Boolean(initialRoute.quickAddText));
  const [openAddMode, setOpenAddMode] = useState<'manual' | 'paste' | 'scan'>('manual');
  const [quickAddText, setQuickAddText] = useState<string | null>(initialRoute.quickAddText);
  const [initialCompanyFilter, setInitialCompanyFilter] = useState<{ status?: string; hiringStage?: string; missingFollowUp?: boolean } | null>(
    initialRoute.initialStatus || initialRoute.initialHiringStage
      ? { status: initialRoute.initialStatus ?? undefined, hiringStage: initialRoute.initialHiringStage ?? undefined }
      : null
  );
  const [autoStartTour, setAutoStartTour] = useState(initialRoute.startTour);
  const [showPalette, setShowPalette] = useState(false);

  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('ziyarat_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  const [offline, setOffline] = useState(!navigator.onLine);
  const { pendingCount, failedActions, syncing, lastSyncMessage, syncNow, retryFailed, discardFailed } = useOfflineQueue();

  useEffect(() => {
    const onHashChange = () => {
      const route = parseRouteFromUrl();
      setActiveTab(route.tab);
      setSelectedCompanyId(route.companyId);
      if (route.quickAddText) {
        setQuickAddText(route.quickAddText);
        setOpenAddOnCompanies(true);
      }
      if (route.initialStatus || route.initialHiringStage) {
        setInitialCompanyFilter({
          status: route.initialStatus ?? undefined,
          hiringStage: route.initialHiringStage ?? undefined,
        });
      }
      if (route.startTour) {
        setAutoStartTour(true);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('ziyarat_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowPalette((v) => !v);
        return;
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return;
        const searchInput = document.querySelector<HTMLInputElement>('input[type="search"]');
        if (searchInput) {
          e.preventDefault();
          searchInput.focus();
          searchInput.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleNavigate = (tab: NavTab) => {
    setSelectedCompanyId(null);
    setInitialCompanyTab('overview');
    setActiveTab(tab);
    const nextHash = buildHash(tab, null);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  const [initialCompanyTab, setInitialCompanyTab] = useState<SubTab>('overview');

  const handleOpenCompany = (id: string, tab: SubTab = 'overview') => {
    setReturnTab(activeTab);
    setInitialCompanyTab(tab);
    setSelectedCompanyId(id);
    setActiveTab('companies');
    const nextHash = buildHash('companies', id);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  const handleBackFromCompany = () => {
    const dest = returnTab || 'companies';
    handleNavigate(dest);
  };

  return (
    <Layout
      activeTab={activeTab}
      onNavigate={handleNavigate}
      dark={dark}
      onToggleDark={() => setDark((d) => !d)}
      offline={offline}
      pendingSyncCount={pendingCount}
      failedActions={failedActions}
      syncing={syncing}
      lastSyncMessage={lastSyncMessage}
      onSyncNow={() => void syncNow()}
      onRetryFailed={retryFailed}
      onDiscardFailed={discardFailed}
      hideMobileNav={Boolean(selectedCompanyId)}
    >
      <ErrorBoundary>
        <Suspense
          fallback={
            <div className="space-y-3 py-2">
              <div className="h-24 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 animate-pulse" />
              <div className="h-40 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 animate-pulse" />
            </div>
          }
        >
          {selectedCompanyId ? (
            <CompanyDetailPage
              key={`${selectedCompanyId}:${initialCompanyTab}`}
              companyId={selectedCompanyId}
              initialTab={initialCompanyTab}
              backLabel={TAB_LABELS[returnTab] ?? 'الشركات'}
              onBack={handleBackFromCompany}
            />
          ) : activeTab === 'today' ? (
          <TodayPage
            onOpenCompany={handleOpenCompany}
            onGoCompanies={(opts) => {
              if (typeof opts === 'boolean') {
                setOpenAddOnCompanies(opts);
                setOpenAddMode('manual');
              } else if (opts) {
                setOpenAddOnCompanies(Boolean(opts.openAdd));
                setOpenAddMode(opts.addMode ?? 'manual');
                setInitialCompanyFilter({
                  status: opts.status,
                  hiringStage: opts.hiringStage,
                  missingFollowUp: opts.missingFollowUp,
                });
              }
              handleNavigate('companies');
            }}
            onStartTour={() => {
              setAutoStartTour(true);
              handleNavigate('map');
            }}
            onNavigateTab={(tab) => handleNavigate(tab)}
          />
        ) : activeTab === 'companies' ? (
          <CompaniesPage
            onOpenCompany={handleOpenCompany}
            initialOpenAdd={openAddOnCompanies}
            initialAddMode={openAddMode}
            initialQuickAddText={quickAddText}
            initialFilter={initialCompanyFilter}
            onConsumedOpenAdd={() => {
              setOpenAddOnCompanies(false);
              setOpenAddMode('manual');
              setQuickAddText(null);
            }}
            onConsumedFilter={() => setInitialCompanyFilter(null)}
          />
        ) : activeTab === 'templates' ? (
          <TemplatesPage />
        ) : activeTab === 'cv' ? (
          <CvPage onOpenCompany={handleOpenCompany} />
        ) : activeTab === 'settings' ? (
          <SettingsPage />
        ) : activeTab === 'map' ? (
          <MapPage
            onOpenCompany={handleOpenCompany}
            initialStartTour={autoStartTour}
            onConsumedStartTour={() => setAutoStartTour(false)}
          />
        ) : (
          <StatsPage onOpenCompany={handleOpenCompany} />
        )}
      </Suspense>
      </ErrorBoundary>

      {showPalette && (
        <CommandPalette
          onClose={() => setShowPalette(false)}
          onNavigate={handleNavigate}
          onOpenCompany={handleOpenCompany}
          onAddCompany={() => {
            setOpenAddOnCompanies(true);
            handleNavigate('companies');
          }}
          onToggleDark={() => setDark((d) => !d)}
        />
      )}
    </Layout>
  );
}
