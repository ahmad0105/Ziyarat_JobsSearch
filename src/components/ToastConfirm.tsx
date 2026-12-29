import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useBodyScrollLock } from '../lib/scrollLock';

type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

interface ToastConfirmContextValue {
  showToast: (message: string, kind?: ToastKind) => void;
  toastError: (message: string) => void;
  toastSuccess: (message: string) => void;
  toastInfo: (message: string) => void;
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
}

const ToastConfirmContext = createContext<ToastConfirmContextValue | null>(null);

export function useToast() {
  const ctx = useContext(ToastConfirmContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastConfirmProvider');
  }
  return ctx;
}

export function ToastConfirmProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<(ConfirmOptions & { resolve: (val: boolean) => void }) | null>(null);
  const nextId = useRef(1);
  useBodyScrollLock(Boolean(confirmState));

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = nextId.current++;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => dismissToast(id), kind === 'error' ? 4500 : 3200);
  }, [dismissToast]);

  const toastError = useCallback((message: string) => showToast(message, 'error'), [showToast]);
  const toastSuccess = useCallback((message: string) => showToast(message, 'success'), [showToast]);
  const toastInfo = useCallback((message: string) => showToast(message, 'info'), [showToast]);

  const confirm = useCallback((options: ConfirmOptions | string) => {
    const opts: ConfirmOptions = typeof options === 'string' ? { message: options } : options;
    return new Promise<boolean>((resolve) => {
      setConfirmState({ ...opts, resolve });
    });
  }, []);

  const resolveConfirm = useCallback((value: boolean) => {
    setConfirmState((prev) => {
      prev?.resolve(value);
      return null;
    });
  }, []);

  useEffect(() => {
    if (!confirmState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        resolveConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmState, resolveConfirm]);

  return (
    <ToastConfirmContext.Provider value={{ showToast, toastError, toastSuccess, toastInfo, confirm }}>
      {children}

      {/* Toast stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[120] w-[calc(100%-2rem)] max-w-md space-y-2 pointer-events-none"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              role="status"
              className={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-3 rounded-2xl shadow-lg border text-sm backdrop-blur-md transition-all ${
                t.kind === 'error'
                  ? 'bg-red-50/95 dark:bg-red-950/95 border-red-200 dark:border-red-800 text-red-900 dark:text-red-100'
                  : t.kind === 'success'
                  ? 'bg-emerald-50/95 dark:bg-emerald-950/95 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100'
                  : 'bg-white/95 dark:bg-stone-900/95 border-stone-200 dark:border-stone-700 text-stone-900 dark:text-stone-100'
              }`}
            >
              {t.kind === 'error' ? (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
              ) : t.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-teal-600 dark:text-teal-400" />
              )}
              <span className="flex-1 leading-snug">{t.message}</span>
              <button
                type="button"
                aria-label="إغلاق التنبيه"
                onClick={() => dismissToast(t.id)}
                className="p-0.5 rounded-lg opacity-60 hover:opacity-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Bottom-Sheet Confirm Modal (mobile) / Centered Modal (laptop) */}
      {confirmState && (
        <div
          className="fixed inset-0 z-[130] bg-black/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => resolveConfirm(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white dark:bg-stone-900 border-t sm:border border-stone-200 dark:border-stone-800 rounded-t-3xl sm:rounded-2xl shadow-2xl p-5 pb-6 sm:pb-5 space-y-4"
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-stone-300 dark:bg-stone-700 mx-auto -mt-1" />
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center ${
                  confirmState.danger
                    ? 'bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-400'
                    : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-400'
                }`}
              >
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1 flex-1 min-w-0">
                <h3 className="font-bold text-base text-stone-900 dark:text-stone-100">
                  {confirmState.title ?? 'تأكيد الإجراء'}
                </h3>
                <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed whitespace-pre-line">
                  {confirmState.message}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => resolveConfirm(false)}
                className="touch-target rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 text-stone-800 dark:text-stone-200 text-sm font-medium hover:bg-stone-100 dark:hover:bg-stone-700"
              >
                {confirmState.cancelText ?? 'إلغاء'}
              </button>
              <button
                type="button"
                onClick={() => resolveConfirm(true)}
                className={`touch-target rounded-xl text-white text-sm font-medium ${
                  confirmState.danger
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                {confirmState.confirmText ?? 'تأكيد'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ToastConfirmContext.Provider>
  );
}
