import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
  message: string;
}

const CHUNK_RELOAD_KEY = 'ziyarat_chunk_reloaded_at';

function looksLikeChunkError(err: Error): boolean {
  const msg = `${err.name} ${err.message}`.toLowerCase();
  return (
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk') ||
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed')
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, isChunkError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      isChunkError: looksLikeChunkError(error),
      message: error.message || 'حدث خطأ غير متوقع',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ErrorBoundary caught:', error, info);
    if (looksLikeChunkError(error)) {
      try {
        const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
        // Auto-reload once per 30s to recover seamlessly after a new deploy
        if (Date.now() - last > 30_000) {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
          window.location.reload();
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="p-6 max-w-md mx-auto my-8 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center space-y-3 shadow-xs">
        <h2 className="font-bold text-base">
          {this.state.isChunkError ? 'تم نشر تحديث جديد للتطبيق' : 'تعذر عرض هذه الصفحة'}
        </h2>
        <p className="text-xs text-stone-500 dark:text-stone-400">
          {this.state.isChunkError
            ? 'أعد تحميل الصفحة لجلب أحدث الملفات.'
            : this.state.message}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-2"
        >
          <RefreshCw className="w-4 h-4" />
          <span>إعادة التحميل</span>
        </button>
      </div>
    );
  }
}
