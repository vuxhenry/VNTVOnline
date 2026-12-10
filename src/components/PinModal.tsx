import { useCallback, useEffect, useState } from 'react';
import { Delete, Lock, ShieldAlert, Unlock, X } from 'lucide-react';

interface PinModalProps {
  open: boolean;
  isUnlocked: boolean;
  expectedPin: string;
  onClose: () => void;
  onUnlockSuccess: () => void;
  onLock: () => void;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function PinModal({
  open,
  isUnlocked,
  expectedPin,
  onClose,
  onUnlockSuccess,
  onLock
}: PinModalProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setPin('');
      setError('');
    }
  }, [open]);

  const verifyPin = useCallback(
    (candidate: string) => {
      if (candidate === expectedPin) {
        setError('');
        setPin('');
        onUnlockSuccess();
      } else {
        setError('Mã PIN không đúng. Vui lòng nhập lại (mặc định: 1234).');
        setPin('');
      }
    },
    [expectedPin, onUnlockSuccess]
  );

  const appendDigit = useCallback(
    (d: string) => {
      setError('');
      setPin((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + d;
        if (next.length === 4) {
          window.setTimeout(() => verifyPin(next), 120);
        }
        return next;
      });
    },
    [verifyPin]
  );

  const backspace = useCallback(() => {
    setError('');
    setPin((prev) => prev.slice(0, -1));
  }, []);

  // Keyboard & TV numeric remote support
  useEffect(() => {
    if (!open || isUnlocked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        e.stopPropagation();
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        backspace();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, isUnlocked, appendDigit, backspace, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-3xl bg-[#10141f] border border-white/15 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-rose-500/20 border border-rose-500/35 flex items-center justify-center text-rose-400">
              {isUnlocked ? <Unlock className="w-5 h-5 text-emerald-400" /> : <Lock className="w-5 h-5" />}
            </div>
            <div>
              <h2 className="text-base font-bold text-white">Nội dung 18+ (Khóa PIN)</h2>
              <p className="text-xs text-slate-400">
                {isUnlocked ? 'Kênh 18+ đang được mở khóa' : 'Nhập mã PIN 4 số để xem kênh 18+'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tv-focus p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5">
          {isUnlocked ? (
            <div className="space-y-4 text-center">
              <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 text-sm">
                Các kênh 18+ hiện đang hiển thị trong danh sách kênh. Bạn có thể khóa lại bất cứ lúc nào.
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onLock();
                    onClose();
                  }}
                  className="tv-focus flex-1 h-11 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Lock className="w-4 h-4" /> Khóa lại 18+
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="tv-focus flex-1 h-11 rounded-2xl bg-white/10 hover:bg-white/20 text-white font-semibold text-sm cursor-pointer"
                >
                  Đóng
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* 4-dot PIN display */}
              <div className="flex items-center justify-center gap-3 py-2">
                {[0, 1, 2, 3].map((idx) => {
                  const filled = idx < pin.length;
                  return (
                    <div
                      key={idx}
                      className={`w-12 h-12 rounded-2xl border-2 flex items-center justify-center text-2xl font-bold transition-all ${
                        filled
                          ? 'bg-rose-500/20 border-rose-400 text-white scale-105'
                          : 'bg-white/[0.04] border-white/15 text-slate-600'
                      }`}
                    >
                      {filled ? '•' : ''}
                    </div>
                  );
                })}
              </div>

              {error && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* TV-Remote & Tablet Touch Keypad */}
              <div className="grid grid-cols-3 gap-2.5">
                {DIGITS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => appendDigit(d)}
                    className="tv-focus h-13 rounded-2xl bg-white/[0.06] hover:bg-white/[0.14] active:scale-95 border border-white/10 text-xl font-bold text-white transition-all cursor-pointer"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={onClose}
                  className="tv-focus h-13 rounded-2xl bg-white/[0.04] hover:bg-white/[0.12] border border-white/10 text-sm font-semibold text-slate-300 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={() => appendDigit('0')}
                  className="tv-focus h-13 rounded-2xl bg-white/[0.06] hover:bg-white/[0.14] active:scale-95 border border-white/10 text-xl font-bold text-white transition-all cursor-pointer"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={backspace}
                  aria-label="Xóa số"
                  className="tv-focus h-13 rounded-2xl bg-white/[0.04] hover:bg-rose-500/20 border border-white/10 text-slate-200 flex items-center justify-center cursor-pointer"
                >
                  <Delete className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
