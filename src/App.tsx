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

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('today');
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [openAddOnCompanies, setOpenAddOnCompanies] = useState(false);

  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('ziyarat_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  const [offline, setOffline] = useState(!navigator.onLine);
  const { pendingCount, syncing, lastSyncMessage, syncNow } = useOfflineQueue();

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
  };

  const handleOpenCompany = (id: string) => {
    setSelectedCompanyId(id);
    setActiveTab('companies');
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
          onBack={() => setSelectedCompanyId(null)}
        />
      ) : activeTab === 'today' ? (
        <TodayPage
          onOpenCompany={handleOpenCompany}
          onGoCompanies={(openAdd) => {
            setOpenAddOnCompanies(Boolean(openAdd));
            setActiveTab('companies');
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
