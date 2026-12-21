import { useEffect, useState } from 'react';
import { Layout, type NavTab } from './components/Layout';
import { TodayPage } from './pages/TodayPage';
import { CompaniesPage } from './pages/CompaniesPage';
import { CompanyDetailPage } from './pages/CompanyDetailPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { CvPage } from './pages/CvPage';
import { SettingsPage } from './pages/SettingsPage';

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
        <div className="p-8 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center space-y-2">
          <h2 className="font-bold text-lg">الخريطة + التحقق عبر Google Places</h2>
          <p className="text-sm text-stone-500 max-w-md mx-auto">
            مخطط لها في المرحلة الثالثة (Phase 3) بعد إضافة مفاتيح Google Maps/Places المقيدة.
            حالياً يمكنك استخدام زر «الأقرب لي» وروابط الاتجاهات المباشرة في صفحة الشركات.
          </p>
        </div>
      ) : (
        <div className="p-8 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center space-y-2">
          <h2 className="font-bold text-lg">الإحصائيات وتقييم الأولوية</h2>
          <p className="text-sm text-stone-500 max-w-md mx-auto">
            مخطط لها في المرحلة الرابعة (Phase 4) مع المزامنة الكاملة دون اتصال.
          </p>
        </div>
      )}
    </Layout>
  );
}
