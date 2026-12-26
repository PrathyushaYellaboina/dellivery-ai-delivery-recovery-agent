import React, { useEffect } from "react";
import { CheckCircle2, AlertCircle, X } from "lucide-react";

export interface ToastMessage {
  id: number;
  kind: "success" | "error";
  text: string;
}

interface ToastBannerProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function ToastBanner({ toast, onDismiss }: ToastBannerProps) {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onDismiss, 4200);
    return () => clearTimeout(t);
  }, [toast, onDismiss]);

  if (!toast) return null;

  const isSuccess = toast.kind === "success";
  return (
    <div className="fixed bottom-5 right-5 z-50 max-w-sm w-full px-4 pointer-events-none">
      <div
        role="status"
        className={`pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-lg border shadow-md bg-white text-sm ${
          isSuccess ? "border-[#BBF7D0] text-[#14532D]" : "border-[#FECACA] text-[#7F1D1D]"
        }`}
      >
        {isSuccess ? (
          <CheckCircle2 className="w-4 h-4 text-[#16A34A] mt-0.5 shrink-0" />
        ) : (
          <AlertCircle className="w-4 h-4 text-[#DC2626] mt-0.5 shrink-0" />
        )}
        <span className="flex-1 text-xs leading-relaxed font-medium">{toast.text}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="text-[#64748B] hover:text-[#0F172A] shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
