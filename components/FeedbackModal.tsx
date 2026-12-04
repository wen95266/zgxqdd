import React from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onCancel
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="bg-[#FAF7F0] border border-[#D5C7B4] w-full max-w-sm rounded-2xl p-5 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            danger ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'
          }`}>
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-bold font-serif text-[#2B231C]">{title}</h3>
            <p className="text-xs text-[#5C493A] mt-1 leading-relaxed">{message}</p>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 bg-white hover:bg-stone-100 text-[#5C493A] border border-[#DCD1C0] font-semibold rounded-xl text-xs transition whitespace-nowrap cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`px-4 py-2 font-semibold rounded-xl text-xs text-white transition whitespace-nowrap cursor-pointer ${
              danger ? 'bg-[#B93829] hover:bg-[#9B2B1E]' : 'bg-[#2B231C] hover:bg-[#1A1410]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ToastState {
  message: string;
  tone?: 'info' | 'success' | 'warning';
}

interface ToastBannerProps {
  toast: ToastState | null;
  onDismiss: () => void;
}

export const ToastBanner: React.FC<ToastBannerProps> = ({ toast, onDismiss }) => {
  if (!toast) return null;

  const tone = toast.tone || 'info';
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'warning' ? AlertTriangle : Info;
  const styles =
    tone === 'success'
      ? 'bg-emerald-950/95 text-emerald-50 border-emerald-700/60'
      : tone === 'warning'
        ? 'bg-[#8E2417]/95 text-amber-50 border-amber-400/40'
        : 'bg-[#1E2125]/95 text-[#FAF6F0] border-[#D5C7B4]/30';

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md pointer-events-none">
      <div
        role="status"
        className={`pointer-events-auto flex items-center justify-between gap-2.5 px-4 py-2.5 rounded-xl border shadow-lg text-xs font-medium ${styles}`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Icon className="w-4 h-4 shrink-0" />
          <span className="truncate">{toast.message}</span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="p-1 rounded-lg hover:bg-white/10 transition shrink-0 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
