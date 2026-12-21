import { useEffect, useState } from 'react';
import { Layout, type NavTab } from './components/Layout';
import { TodayPage } from './pages/TodayPage';
import { CompaniesPage } from './pages/CompaniesPage';
import { CompanyDetailPage } from './pages/CompanyDetailPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { CvPage } from './pages/CvPage';
import { SettingsPage } from './pages/SettingsPage';
import { MapPage } from './pages/MapPage';
import { StatsPage } from './pages/StatsPage';
import { useOfflineQueue } from './lib/offlineQueue';

const VALID_TABS = new Set<NavTab>(['today', 'companies', 'templates', 'cv', 'map', 'stats', 'settings']);

function parseRouteFromHash(): { tab: NavTab; companyId: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw) return { tab: 'today', companyId: null };
  const [segment, id] = raw.split('/');
  if (segment === 'companies' && id) {
    return { tab: 'companies', companyId: decodeURIComponent(id) };
  }
  if (VALID_TABS.has(segment as NavTab)) {
    return { tab: segment as NavTab, companyId: null };
  }
  return { tab: 'today', companyId: null };
}

function buildHash(tab: NavTab, companyId: string | null): string {
  if (companyId) return `#/companies/${encodeURIComponent(companyId)}`;
  return `#/${tab}`;
}

export default function App() {
  const initialRoute = parseRouteFromHash();
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(initialRoute.companyId);
  const [openAddOnCompanies, setOpenAddOnCompanies] = useState(false);

  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('ziyarat_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  const [offline, setOffline] = useState(!navigator.onLine);
  const { pendingCount, syncing, lastSyncMessage, syncNow } = useOfflineQueue();

  useEffect(() => {
    const onHashChange = () => {
      const route = parseRouteFromHash();
      setActiveTab(route.tab);
      setSelectedCompanyId(route.companyId);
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

  const handleNavigate = (tab: NavTab) => {
    setSelectedCompanyId(null);
    setActiveTab(tab);
    const nextHash = buildHash(tab, null);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  const handleOpenCompany = (id: string) => {
    setSelectedCompanyId(id);
    setActiveTab('companies');
    const nextHash = buildHash('companies', id);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  return (
    <Layout
      activeTab={activeTab}
      onNavigate={handleNavigate}
      dark={dark}
      onToggleDark={() => setDark((d) => !d)}
      offline={offline}
      pendingSyncCount={pendingCount}
      syncing={syncing}
      lastSyncMessage={lastSyncMessage}
      onSyncNow={() => void syncNow()}
    >
      {selectedCompanyId ? (
        <CompanyDetailPage
          companyId={selectedCompanyId}
          onBack={() => handleNavigate('companies')}
        />
      ) : activeTab === 'today' ? (
        <TodayPage
          onOpenCompany={handleOpenCompany}
          onGoCompanies={(openAdd) => {
            setOpenAddOnCompanies(Boolean(openAdd));
            handleNavigate('companies');
          }}
        />
      ) : activeTab === 'companies' ? (
        <CompaniesPage
          onOpenCompany={handleOpenCompany}
          initialOpenAdd={openAddOnCompanies}
          onConsumedOpenAdd={() => setOpenAddOnCompanies(false)}
        />
      ) : activeTab === 'templates' ? (
        <TemplatesPage />
      ) : activeTab === 'cv' ? (
        <CvPage />
      ) : activeTab === 'settings' ? (
        <SettingsPage />
      ) : activeTab === 'map' ? (
        <MapPage onOpenCompany={handleOpenCompany} />
      ) : (
        <StatsPage onOpenCompany={handleOpenCompany} />
      )}
    </Layout>
  );
}
