import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  CheckCircle2,
  CloudDownload,
  Cpu,
  Delete,
  Download,
  Keyboard,
  Link2,
  Loader2,
  Lock,
  Plus,
  QrCode,
  RefreshCw,
  Settings,
  Trash2,
  Unlock,
  Upload,
  X
} from 'lucide-react';
import type { CustomPlaylist } from '../types';
import { detectDeviceFormFactor } from '../utils/device';
import {
  APP_VERSION,
  checkAppUpdate,
  downloadAndInstallApk,
  getInstalledAppVersion,
  getUpdateManifestUrl,
  isNativeAndroidUpdaterSupported,
  saveUpdateManifestUrl,
  type UpdateInfo,
  type UpdateProgressEvent
} from '../utils/updateChecker';
import { getSavedCloudCatalogUrl, saveCloudCatalogUrl } from '../utils/cloudCatalog';
import { isNativeExoPlayerSupported } from '../utils/nativePlayer';

interface CustomPlaylistModalProps {
  open: boolean;
  playlists: CustomPlaylist[];
  privateUnlocked: boolean;
  useExoPlayer: boolean;
  autoSyncOnStartup: boolean;
  autoAppUpdate: boolean;
  syncState: 'idle' | 'syncing' | 'done' | 'error';
  onToggleExoPlayer: (enabled: boolean) => void;
  onToggleAutoSync: (enabled: boolean) => void;
  onToggleAutoAppUpdate: (enabled: boolean) => void;
  onSyncRemoteNow: () => Promise<void>;
  onClose: () => void;
  onAddPlaylist: (name: string, url: string, isPrivate: boolean) => Promise<void>;
  onDeletePlaylist: (id: string) => void;
  onToggleUnlockPrivate: (pin: string) => boolean;
  onUpdatePin: (newPin: string) => void;
  onSyncCloudCatalog: (url: string) => Promise<number>;
  onExportBackup: () => void;
  onImportBackup: (jsonText: string) => void;
}

const PIN_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'DEL', '0', 'OK'] as const;

type VirtualKeyboardTarget = 'm3u-name' | 'm3u-url' | 'cloud-url' | 'update-url';

const VK_CHAR_ROWS: string[][] = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '/'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm', '.', ':', '-']
];

const VK_SHORTCUT_ROW: string[] = ['https://', 'http://', '.m3u', '.m3u8', '.json', '_', '?', '='];

const VK_LABELS: Record<VirtualKeyboardTarget, string> = {
  'm3u-name': 'Tên nguồn kênh',
  'm3u-url': 'Đường dẫn Playlist (.m3u / .m3u8)',
  'cloud-url': 'URL Cloud Catalog JSON',
  'update-url': 'URL version.json cập nhật'
};

export function CustomPlaylistModal({
  open,
  playlists,
  privateUnlocked,
  useExoPlayer,
  autoSyncOnStartup,
  autoAppUpdate,
  syncState,
  onToggleExoPlayer,
  onToggleAutoSync,
  onToggleAutoAppUpdate,
  onSyncRemoteNow,
  onClose,
  onAddPlaylist,
  onDeletePlaylist,
  onToggleUnlockPrivate,
  onUpdatePin,
  onSyncCloudCatalog,
  onExportBackup,
  onImportBackup
}: CustomPlaylistModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const vkPanelRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isTvDevice = detectDeviceFormFactor() === 'tv';

  const [tab, setTab] = useState<'m3u' | 'qr' | 'system'>('m3u');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [showChangePin, setShowChangePin] = useState(false);
  const [pinPadTarget, setPinPadTarget] = useState<'unlock' | 'change' | null>(null);
  const [vkTarget, setVkTarget] = useState<VirtualKeyboardTarget | null>(null);
  const [vkUpper, setVkUpper] = useState(false);
  const [editingInputId, setEditingInputId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // QR Phone-to-TV sync state
  const [qrTargetUrl, setQrTargetUrl] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrStatus, setQrStatus] = useState('Quét mã QR bằng điện thoại cùng Wi-Fi để đẩy link M3U lên màn hình.');

  // Cloud Catalog & In-App Update state
  const [cloudUrl, setCloudUrl] = useState(() => getSavedCloudCatalogUrl());
  const [updateUrl, setUpdateUrl] = useState(() => getUpdateManifestUrl());
  const [installedVersion, setInstalledVersion] = useState<string>(APP_VERSION);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);

  useEffect(() => {
    void getInstalledAppVersion().then((v) => setInstalledVersion(v.versionName));
  }, []);

  const getFocusableElements = useCallback((): HTMLElement[] => {
    const scope = vkTarget && vkPanelRef.current ? vkPanelRef.current : modalRef.current;
    if (!scope) return [];
    return Array.from(scope.querySelectorAll<HTMLElement>('[data-modal-focus="true"]')).filter(
      (el) => el.offsetParent !== null && !(el as HTMLButtonElement).disabled
    );
  }, [vkTarget]);

  const exitInputEdit = useCallback((hideIme = true) => {
    setEditingInputId(null);
    window.VNTVNative?.setTextInputActive?.(false);
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      active.blur();
    }
    if (hideIme) window.VNTVNative?.hideSoftKeyboard?.();
  }, []);

  const enterInputEdit = useCallback((el: HTMLInputElement, forceNativeIme = false) => {
    const id = el.dataset.inputId || el.name || 'input';
    setVkTarget(null);
    setPinPadTarget(null);
    setEditingInputId(id);
    window.VNTVNative?.setTextInputActive?.(true);
    if (document.activeElement !== el) {
      el.focus();
    }
    if (forceNativeIme) {
      window.VNTVNative?.showSoftKeyboard?.();
    }
  }, []);

  const openVirtualKeyboard = useCallback(
    (target: VirtualKeyboardTarget) => {
      exitInputEdit(true);
      setPinPadTarget(null);
      setVkTarget(target);
    },
    [exitInputEdit]
  );

  const closeVirtualKeyboard = useCallback(
    (refocusInput = true) => {
      const prev = vkTarget;
      setVkTarget(null);
      if (refocusInput && prev) {
        window.setTimeout(() => {
          const el = modalRef.current?.querySelector<HTMLElement>(`[data-input-id="${prev}"]`);
          el?.focus({ preventScroll: true });
        }, 30);
      }
    },
    [vkTarget]
  );

  const focusElementSmooth = useCallback((el: HTMLElement | undefined) => {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, []);

  // Spatial 2D D-Pad candidate finder (falls back smoothly to sequential DOM order)
  const findNextInDirection = useCallback(
    (current: HTMLElement | null, dir: 'up' | 'down' | 'left' | 'right'): HTMLElement | undefined => {
      const items = getFocusableElements();
      if (items.length === 0) return undefined;
      if (!current || !items.includes(current)) {
        return dir === 'up' || dir === 'left' ? items[items.length - 1] : items[0];
      }

      const curIdx = items.indexOf(current);
      const r1 = current.getBoundingClientRect();
      const cx1 = r1.left + r1.width / 2;
      const cy1 = r1.top + r1.height / 2;

      if (dir === 'left' || dir === 'right') {
        // Prefer controls on the same visual row first
        let bestSameRow: { el: HTMLElement; dist: number } | null = null;
        for (const cand of items) {
          if (cand === current) continue;
          const r2 = cand.getBoundingClientRect();
          const cx2 = r2.left + r2.width / 2;
          const cy2 = r2.top + r2.height / 2;
          const dy = Math.abs(cy2 - cy1);
          const dx = dir === 'right' ? cx2 - cx1 : cx1 - cx2;
          if (dy <= 28 && dx > 6) {
            const dist = dx + dy * 2;
            if (!bestSameRow || dist < bestSameRow.dist) {
              bestSameRow = { el: cand, dist };
            }
          }
        }
        if (bestSameRow) return bestSameRow.el;
        const delta = dir === 'right' ? 1 : -1;
        return items[(curIdx + delta + items.length) % items.length];
      }

      // Up / Down: find nearest control strictly above or below
      let bestVert: { el: HTMLElement; score: number } | null = null;
      for (const cand of items) {
        if (cand === current) continue;
        const r2 = cand.getBoundingClientRect();
        const cx2 = r2.left + r2.width / 2;
        const cy2 = r2.top + r2.height / 2;
        const dy = dir === 'down' ? cy2 - cy1 : cy1 - cy2;
        if (dy > 14) {
          const dx = Math.abs(cx2 - cx1);
          // Strongly favor the next closest row, breaking ties by horizontal alignment
          const score = dy * 3 + dx;
          if (!bestVert || score < bestVert.score) {
            bestVert = { el: cand, score };
          }
        }
      }
      if (bestVert) return bestVert.el;
      const delta = dir === 'down' ? 1 : -1;
      return items[(curIdx + delta + items.length) % items.length];
    },
    [getFocusableElements]
  );

  // Auto-focus the active tab button whenever modal opens
  useEffect(() => {
    if (!open) {
      exitInputEdit(true);
      setPinPadTarget(null);
      setVkTarget(null);
      return;
    }
    const t = window.setTimeout(() => {
      const activeTabBtn = modalRef.current?.querySelector<HTMLElement>(`[data-tab-btn="${tab}"]`);
      focusElementSmooth(activeTabBtn ?? getFocusableElements()[0]);
    }, 50);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Reset edit state on tab switch
  useEffect(() => {
    if (!open) return;
    exitInputEdit(true);
    setPinPadTarget(null);
    setVkTarget(null);
  }, [tab, open, exitInputEdit]);

  // Auto-focus first key when built-in Virtual Keyboard opens on Google TV
  useEffect(() => {
    if (!vkTarget) return;
    const t = window.setTimeout(() => {
      const firstKey = vkPanelRef.current?.querySelector<HTMLElement>('[data-vk-default="true"]') ??
        vkPanelRef.current?.querySelector<HTMLElement>('[data-modal-focus="true"]');
      focusElementSmooth(firstKey ?? undefined);
    }, 35);
    return () => window.clearTimeout(t);
  }, [vkTarget, focusElementSmooth]);

  // Cleanup native textInputActive flag on unmount
  useEffect(() => {
    return () => {
      window.VNTVNative?.setTextInputActive?.(false);
    };
  }, []);

  // Initialize QR code & poll incoming phone M3U pushes while QR tab is open
  useEffect(() => {
    if (!open || tab !== 'qr') return;
    let active = true;

    const initQr = async () => {
      try {
        let lanUrl = window.VNTVNative?.getQrSyncUrl?.() || '';
        if (!lanUrl) {
          const res = await fetch('/__qr-sync/info');
          if (res.ok) {
            const j = (await res.json()) as { lanUrl?: string };
            lanUrl = j.lanUrl || '';
          }
        }
        if (!lanUrl) {
          lanUrl = `${window.location.origin}/__qr-sync`;
        }
        if (!active) return;
        setQrTargetUrl(lanUrl);
        const img = await QRCode.toDataURL(lanUrl, {
          width: 220,
          margin: 2,
          color: { dark: '#090b10', light: '#ffffff' }
        });
        if (active) setQrDataUrl(img);
      } catch {
        if (active) setQrStatus('Không tạo được mã QR LAN (cần kết nối mạng Wi-Fi cục bộ).');
      }
    };

    void initQr();

    const pollTimer = window.setInterval(async () => {
      try {
        let items: Array<{ name: string; url: string; isPrivate: boolean }> = [];
        const nativeRaw = window.VNTVNative?.pollQrSyncItems?.();
        if (nativeRaw) {
          items = JSON.parse(nativeRaw) as typeof items;
        } else {
          const r = await fetch('/__qr-sync/poll');
          if (r.ok) {
            const j = (await r.json()) as { items?: typeof items };
            items = j.items || [];
          }
        }
        for (const item of items) {
          if (!active) return;
          setQrStatus(`Đã nhận "${item.name}" từ điện thoại — đang nạp kênh...`);
          await onAddPlaylist(item.name, item.url, item.isPrivate);
          setQrStatus(`Đã thêm thành công "${item.name}" từ điện thoại!`);
        }
      } catch {}
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
    };
  }, [open, tab, onAddPlaylist]);

  const handleUnlock = useCallback(
    (overridePin?: string) => {
      const code = overridePin ?? pinInput;
      setError('');
      setNotice('');
      if (!/^\d{4}$/.test(code)) {
        setError('Mã PIN gồm 4 chữ số (mặc định: 1234).');
        return;
      }
      const ok = onToggleUnlockPrivate(code);
      if (!ok) {
        setError('Mã PIN không đúng.');
      } else {
        setPinInput('');
        setPinPadTarget(null);
        exitInputEdit(true);
        setNotice('Đã mở khóa — các kênh riêng tư hiện đã hiển thị trong danh sách kênh.');
      }
    },
    [pinInput, onToggleUnlockPrivate, exitInputEdit]
  );

  const handleSaveNewPin = useCallback(
    (overridePin?: string) => {
      const code = overridePin ?? newPinInput;
      setError('');
      setNotice('');
      if (!/^\d{4}$/.test(code)) {
        setError('Mã PIN mới cần gồm đúng 4 chữ số.');
        return;
      }
      onUpdatePin(code);
      setNewPinInput('');
      setShowChangePin(false);
      setPinPadTarget(null);
      exitInputEdit(true);
      setNotice('Đã cập nhật mã PIN mới.');
    },
    [newPinInput, onUpdatePin, exitInputEdit]
  );

  // Full Google TV / Android TV D-Pad + OK + Back navigation inside the Settings Modal
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const isInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA';
      const inputEl = isInput ? (active as HTMLInputElement) : null;
      const isEditingThisInput = Boolean(
        inputEl && editingInputId && (inputEl.dataset.inputId || inputEl.name || 'input') === editingInputId
      );

      // Escape / Backspace (outside text editing) -> step out of virtual keyboard / edit / numpad first, then close modal
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (vkTarget) {
          closeVirtualKeyboard(true);
          return;
        }
        if (isEditingThisInput || editingInputId || isInput) {
          exitInputEdit(true);
          return;
        }
        if (pinPadTarget) {
          setPinPadTarget(null);
          return;
        }
        onClose();
        return;
      }

      if (e.key === 'Backspace' && !isEditingThisInput) {
        e.preventDefault();
        e.stopPropagation();
        if (vkTarget) {
          closeVirtualKeyboard(true);
          return;
        }
        if (pinPadTarget) {
          setPinPadTarget(null);
          return;
        }
        onClose();
        return;
      }

      // Arrow Up / Down: ALWAYS move cleanly between modal controls (exiting input edit mode if needed!)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (isEditingThisInput) exitInputEdit(true);
        const target = findNextInDirection(active, e.key === 'ArrowDown' ? 'down' : 'up');
        focusElementSmooth(target);
        return;
      }

      // Arrow Left / Right: move text cursor when actively editing text; otherwise navigate horizontally between controls
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (isEditingThisInput) {
          // Let cursor move inside the text box; only leave if at edge? Keep cursor navigation natural!
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const target = findNextInDirection(active, e.key === 'ArrowRight' ? 'right' : 'left');
        focusElementSmooth(target);
        return;
      }

      // OK / Enter key handling on Google TV / Android TV
      if (e.key === 'Enter') {
        if (inputEl && !vkTarget) {
          e.preventDefault();
          e.stopPropagation();
          const inputId = inputEl.dataset.inputId || '';

          if (inputId === 'pin-unlock' || inputId === 'pin-change') {
            if (isTvDevice) {
              // On Google TV keep D-Pad active so user can immediately tap digits on the inline TV PIN pad
              exitInputEdit(true);
              setPinPadTarget(inputId === 'pin-unlock' ? 'unlock' : 'change');
              window.setTimeout(() => {
                const firstDigit = modalRef.current?.querySelector<HTMLElement>('[data-pin-digit="1"]');
                focusElementSmooth(firstDigit ?? undefined);
              }, 40);
            } else if (!isEditingThisInput) {
              enterInputEdit(inputEl);
              setPinPadTarget(inputId === 'pin-unlock' ? 'unlock' : 'change');
            } else {
              exitInputEdit(true);
              if (inputId === 'pin-unlock') handleUnlock();
              else handleSaveNewPin();
            }
            return;
          }

          if (
            isTvDevice &&
            (inputId === 'm3u-name' || inputId === 'm3u-url' || inputId === 'cloud-url' || inputId === 'update-url')
          ) {
            // On Google TV open the built-in D-Pad Virtual Keyboard (with option to also pop up Gboard IME)
            openVirtualKeyboard(inputId);
            return;
          }

          if (!isEditingThisInput) {
            // First OK press on an input -> enter edit mode
            enterInputEdit(inputEl, isTvDevice);
          } else {
            // Second OK press while editing -> confirm value & advance cleanly!
            exitInputEdit(true);
            const nextEl = findNextInDirection(inputEl, 'down') ?? findNextInDirection(inputEl, 'right');
            focusElementSmooth(nextEl);
          }
          return;
        }

        // Focused on a button or link inside modal
        if (active && modalRef.current?.contains(active)) {
          e.preventDefault();
          e.stopPropagation();
          active.click();
          return;
        }

        // Nothing focused yet -> focus first tab
        e.preventDefault();
        e.stopPropagation();
        focusElementSmooth(getFocusableElements()[0]);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    isTvDevice,
    editingInputId,
    pinPadTarget,
    vkTarget,
    exitInputEdit,
    enterInputEdit,
    openVirtualKeyboard,
    closeVirtualKeyboard,
    findNextInDirection,
    focusElementSmooth,
    getFocusableElements,
    handleUnlock,
    handleSaveNewPin,
    onClose
  ]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    exitInputEdit(true);
    setError('');
    setNotice('');
    if (!url.trim().startsWith('http')) {
      setError('Vui lòng nhập đường dẫn M3U/M3U8 hợp lệ (bắt đầu bằng http:// hoặc https://).');
      return;
    }
    setLoading(true);
    try {
      await onAddPlaylist(name.trim() || 'Nguồn tùy chỉnh', url.trim(), isPrivate);
      setName('');
      setUrl('');
      setNotice(
        isPrivate
          ? 'Đã thêm nguồn khóa PIN. Khi mở khóa, các kênh sẽ tự động hiển thị trong danh sách kênh.'
          : 'Đã thêm nguồn kênh vào danh sách.'
      );
      setIsPrivate(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tải được danh sách M3U.');
    } finally {
      setLoading(false);
    }
  };

  const handlePinPadPress = (key: (typeof PIN_DIGITS)[number], target: 'unlock' | 'change') => {
    const current = target === 'unlock' ? pinInput : newPinInput;
    const setter = target === 'unlock' ? setPinInput : setNewPinInput;
    if (key === 'DEL') {
      setter(current.slice(0, -1));
      return;
    }
    if (key === 'OK') {
      if (target === 'unlock') handleUnlock(current);
      else handleSaveNewPin(current);
      return;
    }
    if (current.length < 4) {
      const next = current + key;
      setter(next);
      if (next.length === 4 && target === 'unlock') {
        // Convenience: auto-unlock as soon as 4 digits are tapped on D-Pad numpad
        window.setTimeout(() => handleUnlock(next), 120);
      }
    }
  };

  const handleCloudSync = async () => {
    exitInputEdit(true);
    setError('');
    setNotice('');
    saveCloudCatalogUrl(cloudUrl);
    if (!cloudUrl.trim()) {
      setNotice('Đã xóa URL Cloud Catalog tùy chỉnh.');
      return;
    }
    setLoading(true);
    try {
      const count = await onSyncCloudCatalog(cloudUrl.trim());
      setNotice(`Đồng bộ Cloud Catalog thành công: ${count} kênh hoạt động.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi tải Cloud Catalog.');
    } finally {
      setLoading(false);
    }
  };

  const handleManualRemoteSync = async () => {
    setError('');
    setNotice('');
    try {
      await onSyncRemoteNow();
      setNotice('Đã cập nhật danh sách kênh mới nhất từ internet.');
    } catch {
      setError('Không thể cập nhật danh sách kênh từ internet.');
    }
  };

  const handleInstallUpdate = async (info: UpdateInfo) => {
    if (!info.apkUrl) return;
    setError('');
    setNotice('');
    setUpdateProgress({ status: 'downloading', progress: 0 });
    try {
      const res = await downloadAndInstallApk(info.apkUrl, (ev) => {
        setUpdateProgress(ev);
      });
      if (res.status === 'installing') {
        setUpdateProgress({ status: 'installing', progress: 100 });
        setNotice(`Đã tải xong v${info.latestVersion} — đang mở trình cài đặt...`);
      } else if (res.status === 'permission_required') {
        setNotice('Hãy bật quyền "Cài đặt ứng dụng không xác định" cho VNTVOnline rồi quay lại để tự cài đặt.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi tải và cài đặt bản cập nhật.';
      setUpdateProgress({ status: 'error', progress: 0, message: msg });
      setError(msg);
    }
  };

  const handleCheckUpdate = async () => {
    exitInputEdit(true);
    setError('');
    setNotice('');
    setUpdateProgress(null);
    saveUpdateManifestUrl(updateUrl);
    if (!updateUrl.trim()) {
      setNotice(`Bạn đang dùng VNTVOnline phiên bản mới nhất v${installedVersion}.`);
      return;
    }
    setCheckingUpdate(true);
    try {
      const info = await checkAppUpdate(updateUrl.trim());
      setUpdateInfo(info);
      if (!info.hasUpdate) {
        setNotice(`Bạn đang dùng phiên bản mới nhất (v${info.currentVersion}).`);
      } else if (info.apkUrl && isNativeAndroidUpdaterSupported()) {
        // Automatically download & install on Android mobile / tablet / TV when a new version is found
        void handleInstallUpdate(info);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không kiểm tra được bản cập nhật.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        onImportBackup(String(reader.result || ''));
        setNotice('Đã khôi phục cấu hình yêu thích & nguồn M3U thành công.');
      } catch {
        setError('Tệp sao lưu JSON không hợp lệ.');
      }
    };
    reader.readAsText(file);
  };

  const renderInlinePinPad = (target: 'unlock' | 'change') => (
    <div className="mt-2.5 p-2.5 rounded-xl bg-black/35 border border-white/10 space-y-2">
      <div className="flex items-center justify-between text-[11px] text-slate-300 px-1">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <Keyboard className="w-3.5 h-3.5 text-amber-400" /> Bàn phím số TV (dùng ↑↓←→ &amp; OK)
        </span>
        <button
          type="button"
          data-modal-focus="true"
          onClick={() => setPinPadTarget(null)}
          className="tv-focus px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/20 text-[10px] text-slate-200 cursor-pointer"
        >
          Ẩn phím số
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {PIN_DIGITS.map((digit) => (
          <button
            key={digit}
            type="button"
            data-modal-focus="true"
            data-pin-digit={digit}
            onClick={() => handlePinPadPress(digit, target)}
            className={`tv-focus h-9 rounded-xl font-bold text-sm flex items-center justify-center cursor-pointer border transition-colors ${
              digit === 'OK'
                ? 'bg-emerald-600/80 hover:bg-emerald-500 border-emerald-400/50 text-white'
                : digit === 'DEL'
                  ? 'bg-rose-600/25 hover:bg-rose-600/45 border-rose-400/35 text-rose-200'
                  : 'bg-white/[0.08] hover:bg-white/[0.18] border-white/12 text-white'
            }`}
          >
            {digit === 'DEL' ? (
              <Delete className="w-4 h-4" />
            ) : digit === 'OK' ? (
              <Check className="w-4 h-4" />
            ) : (
              digit
            )}
          </button>
        ))}
      </div>
    </div>
  );

  const getVkValue = (target: VirtualKeyboardTarget): string => {
    if (target === 'm3u-name') return name;
    if (target === 'm3u-url') return url;
    if (target === 'cloud-url') return cloudUrl;
    return updateUrl;
  };

  const setVkValue = (target: VirtualKeyboardTarget, next: string) => {
    if (target === 'm3u-name') setName(next);
    else if (target === 'm3u-url') setUrl(next);
    else if (target === 'cloud-url') setCloudUrl(next);
    else setUpdateUrl(next);
  };

  const handleVkKey = (key: string) => {
    if (!vkTarget) return;
    const cur = getVkValue(vkTarget);
    if (key === 'SHIFT') {
      setVkUpper((u) => !u);
      return;
    }
    if (key === 'SPACE') {
      setVkValue(vkTarget, cur + ' ');
      return;
    }
    if (key === 'DEL') {
      setVkValue(vkTarget, cur.slice(0, -1));
      return;
    }
    if (key === 'CLEAR') {
      setVkValue(vkTarget, '');
      return;
    }
    if (key === 'DONE') {
      closeVirtualKeyboard(true);
      return;
    }
    if (key === 'SYS_IME') {
      const targetId = vkTarget;
      setVkTarget(null);
      window.setTimeout(() => {
        const el = modalRef.current?.querySelector<HTMLInputElement>(`[data-input-id="${targetId}"]`);
        if (el) enterInputEdit(el, true);
      }, 40);
      return;
    }
    const text = key.length === 1 && /[a-z]/i.test(key) ? (vkUpper ? key.toUpperCase() : key.toLowerCase()) : key;
    setVkValue(vkTarget, cur + text);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-transparent p-4"
      onClick={onClose}
    >
      <div
        ref={modalRef}
        className="w-full max-w-xl rounded-2xl bg-[#111520]/95 border border-white/15 shadow-2xl shadow-black/80 overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-sky-500/20 border border-sky-500/30 flex items-center justify-center text-sky-400">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">Cấu hình nguồn &amp; Hệ thống</h2>
              <p className="text-[11px] text-slate-400">VNTVOnline v{installedVersion}</p>
            </div>
          </div>
          <button
            type="button"
            data-modal-focus="true"
            onClick={onClose}
            aria-label="Đóng cấu hình"
            className="tv-focus p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Clean 3-tab Switcher */}
        <div className="shrink-0 px-5 pt-3 flex items-center gap-1.5 border-b border-white/[0.08] pb-3 flex-wrap">
          <button
            type="button"
            data-modal-focus="true"
            data-tab-btn="m3u"
            onClick={() => {
              setTab('m3u');
              setError('');
              setNotice('');
            }}
            className={`tv-focus inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer border ${
              tab === 'm3u'
                ? 'bg-rose-600 border-rose-400 text-white'
                : 'bg-white/[0.05] border-white/10 text-slate-300 hover:bg-white/10'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" /> Nguồn M3U &amp; PIN
          </button>

          <button
            type="button"
            data-modal-focus="true"
            data-tab-btn="qr"
            onClick={() => {
              setTab('qr');
              setError('');
              setNotice('');
            }}
            className={`tv-focus inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer border ${
              tab === 'qr'
                ? 'bg-rose-600 border-rose-400 text-white'
                : 'bg-white/[0.05] border-white/10 text-slate-300 hover:bg-white/10'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" /> Gửi bằng QR
          </button>

          <button
            type="button"
            data-modal-focus="true"
            data-tab-btn="system"
            onClick={() => {
              setTab('system');
              setError('');
              setNotice('');
            }}
            className={`tv-focus inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer border ${
              tab === 'system'
                ? 'bg-rose-600 border-rose-400 text-white'
                : 'bg-white/[0.05] border-white/10 text-slate-300 hover:bg-white/10'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" /> Hệ thống &amp; Cloud
          </button>
        </div>

        <div className="flex-1 min-h-0 p-5 space-y-4 overflow-y-auto thin-scroll">
          {error && (
            <p className="text-xs text-rose-300 bg-rose-500/15 border border-rose-500/30 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          {notice && (
            <p className="text-xs text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 rounded-xl px-3 py-2">
              {notice}
            </p>
          )}

          {/* TAB 1: M3U & PIN Lock */}
          {tab === 'm3u' && (
            <>
              <form onSubmit={handleSubmit} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Tên nguồn kênh</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      data-modal-focus="true"
                      data-input-id="m3u-name"
                      value={name}
                      onFocus={(e) => {
                        if (!isTvDevice) enterInputEdit(e.currentTarget, false);
                      }}
                      onClick={() => {
                        if (isTvDevice) openVirtualKeyboard('m3u-name');
                      }}
                      onBlur={() => {
                        if (editingInputId === 'm3u-name') {
                          setEditingInputId(null);
                          window.VNTVNative?.setTextInputActive?.(false);
                        }
                      }}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ví dụ: Thể thao, Phim, Kênh riêng tư..."
                      className={`tv-focus flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border text-sm text-white placeholder:text-slate-500 ${
                        editingInputId === 'm3u-name' || vkTarget === 'm3u-name'
                          ? 'border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40'
                          : 'border-white/10'
                      }`}
                    />
                    <button
                      type="button"
                      data-modal-focus="true"
                      onClick={() => openVirtualKeyboard('m3u-name')}
                      title="Mở bàn phím ảo nhập liệu"
                      className="tv-focus h-9 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/12 text-amber-300 cursor-pointer shrink-0"
                    >
                      <Keyboard className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Đường dẫn Playlist (.m3u / .m3u8)</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="url"
                      data-modal-focus="true"
                      data-input-id="m3u-url"
                      value={url}
                      onFocus={(e) => {
                        if (!isTvDevice) enterInputEdit(e.currentTarget, false);
                      }}
                      onClick={() => {
                        if (isTvDevice) openVirtualKeyboard('m3u-url');
                      }}
                      onBlur={() => {
                        if (editingInputId === 'm3u-url') {
                          setEditingInputId(null);
                          window.VNTVNative?.setTextInputActive?.(false);
                        }
                      }}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://example.com/playlist.m3u"
                      className={`tv-focus flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border text-sm text-white placeholder:text-slate-500 ${
                        editingInputId === 'm3u-url' || vkTarget === 'm3u-url'
                          ? 'border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40'
                          : 'border-white/10'
                      }`}
                    />
                    <button
                      type="button"
                      data-modal-focus="true"
                      onClick={() => openVirtualKeyboard('m3u-url')}
                      title="Mở bàn phím ảo nhập liệu"
                      className="tv-focus h-9 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/12 text-amber-300 cursor-pointer shrink-0"
                    >
                      <Keyboard className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isPrivate}
                  data-modal-focus="true"
                  onClick={() => setIsPrivate((v) => !v)}
                  className="tv-focus w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/10 text-left text-xs text-slate-200 cursor-pointer select-none"
                >
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                      isPrivate ? 'bg-rose-600 border-rose-400 text-white' : 'bg-white/5 border-white/25'
                    }`}
                  >
                    {isPrivate && <Check className="w-3 h-3" />}
                  </span>
                  <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Khóa nguồn này bằng mã PIN (ẩn khi khóa, hiện trong danh sách khi mở)</span>
                </button>

                <button
                  type="submit"
                  data-modal-focus="true"
                  disabled={loading}
                  className="tv-focus w-full h-10 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  {loading ? 'Đang tải danh sách...' : 'Thêm nguồn M3U'}
                </button>
              </form>

              {/* Discreet PIN Lock / Unlock control */}
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                    {privateUnlocked ? (
                      <Unlock className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Lock className="w-4 h-4 text-amber-400" />
                    )}
                    <span>
                      Nguồn khóa PIN: {privateUnlocked ? 'Đang mở (hiện trong danh sách)' : 'Đang khóa (đã ẩn)'}
                    </span>
                  </div>
                  {privateUnlocked && (
                    <button
                      type="button"
                      data-modal-focus="true"
                      onClick={() => {
                        onToggleUnlockPrivate('__LOCK__');
                        setNotice('Đã khóa và ẩn các kênh riêng tư khỏi danh sách.');
                      }}
                      className="tv-focus px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-xs text-rose-200 font-semibold cursor-pointer"
                    >
                      Khóa lại
                    </button>
                  )}
                </div>

                {!privateUnlocked ? (
                  <div>
                    <div className="flex items-center gap-2">
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={4}
                        data-modal-focus="true"
                        data-input-id="pin-unlock"
                        value={pinInput}
                        onFocus={(e) => {
                          if (!isTvDevice) enterInputEdit(e.currentTarget, false);
                        }}
                        onClick={() => {
                          if (isTvDevice) {
                            exitInputEdit(true);
                            setPinPadTarget('unlock');
                          }
                        }}
                        onBlur={() => {
                          if (editingInputId === 'pin-unlock') {
                            setEditingInputId(null);
                            window.VNTVNative?.setTextInputActive?.(false);
                          }
                        }}
                        onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                        placeholder="Nhập mã PIN 4 số (mặc định: 1234)"
                        className={`tv-focus flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border text-sm text-white placeholder:text-slate-500 ${
                          editingInputId === 'pin-unlock'
                            ? 'border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40'
                            : 'border-white/10'
                        }`}
                      />
                      <button
                        type="button"
                        data-modal-focus="true"
                        onClick={() => {
                          exitInputEdit(true);
                          setPinPadTarget((cur) => (cur === 'unlock' ? null : 'unlock'));
                        }}
                        title="Mở bàn phím số trên TV"
                        className="tv-focus h-9 px-2.5 rounded-xl bg-white/[0.07] hover:bg-white/15 border border-white/12 text-amber-300 cursor-pointer"
                      >
                        <Keyboard className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        data-modal-focus="true"
                        onClick={() => handleUnlock()}
                        className="tv-focus h-9 px-3.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 text-amber-200 text-xs font-semibold cursor-pointer"
                      >
                        Mở khóa
                      </button>
                    </div>
                    {pinPadTarget === 'unlock' && renderInlinePinPad('unlock')}
                  </div>
                ) : (
                  <div className="pt-1">
                    {!showChangePin ? (
                      <button
                        type="button"
                        data-modal-focus="true"
                        onClick={() => setShowChangePin(true)}
                        className="tv-focus px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/12 text-xs text-slate-200 cursor-pointer"
                      >
                        Đổi mã PIN
                      </button>
                    ) : (
                      <div>
                        <div className="flex items-center gap-2">
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={4}
                            data-modal-focus="true"
                            data-input-id="pin-change"
                            value={newPinInput}
                            onFocus={(e) => {
                              if (!isTvDevice) enterInputEdit(e.currentTarget, false);
                            }}
                            onClick={() => {
                              if (isTvDevice) {
                                exitInputEdit(true);
                                setPinPadTarget('change');
                              }
                            }}
                            onBlur={() => {
                              if (editingInputId === 'pin-change') {
                                setEditingInputId(null);
                                window.VNTVNative?.setTextInputActive?.(false);
                              }
                            }}
                            onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, ''))}
                            placeholder="Nhập mã PIN mới (4 số)"
                            className={`tv-focus flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border text-sm text-white placeholder:text-slate-500 ${
                              editingInputId === 'pin-change'
                                ? 'border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40'
                                : 'border-white/10'
                            }`}
                          />
                          <button
                            type="button"
                            data-modal-focus="true"
                            onClick={() => {
                              exitInputEdit(true);
                              setPinPadTarget((cur) => (cur === 'change' ? null : 'change'));
                            }}
                            title="Mở bàn phím số trên TV"
                            className="tv-focus h-9 px-2.5 rounded-xl bg-white/[0.07] hover:bg-white/15 border border-white/12 text-amber-300 cursor-pointer"
                          >
                            <Keyboard className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            data-modal-focus="true"
                            onClick={() => handleSaveNewPin()}
                            className="tv-focus h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            Lưu PIN
                          </button>
                        </div>
                        {pinPadTarget === 'change' && renderInlinePinPad('change')}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {playlists.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Nguồn M3U đã thêm ({playlists.length})
                  </h3>
                  {playlists.map((pl) => (
                    <div
                      key={pl.id}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {pl.isPrivate && <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                          <p className="text-sm font-semibold text-white truncate">{pl.name}</p>
                          <span className="text-[11px] text-slate-400 shrink-0">({pl.channels.length} kênh)</span>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">{pl.url}</p>
                      </div>
                      <button
                        type="button"
                        data-modal-focus="true"
                        onClick={() => onDeletePlaylist(pl.id)}
                        title="Xóa nguồn này"
                        className="tv-focus p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* TAB 2: Phone-to-TV QR M3U Sync */}
          {tab === 'qr' && (
            <div className="flex flex-col items-center text-center space-y-4 py-2">
              <p className="text-xs text-slate-300 max-w-md">{qrStatus}</p>
              {qrDataUrl ? (
                <div className="p-3 rounded-2xl bg-white shadow-2xl">
                  <img src={qrDataUrl} alt="QR Gửi M3U từ điện thoại" className="w-52 h-52" />
                </div>
              ) : (
                <div className="w-52 h-52 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center">
                  <Loader2 className="w-8 h-8 text-rose-400 animate-spin" />
                </div>
              )}
              {qrTargetUrl && (
                <code className="px-3 py-1.5 rounded-xl bg-white/[0.06] border border-white/10 text-xs text-sky-300 select-all">
                  {qrTargetUrl}
                </code>
              )}
              <div className="w-full pt-3 border-t border-white/10 flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  data-modal-focus="true"
                  onClick={onExportBackup}
                  className="tv-focus inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/15 border border-white/10 text-xs font-semibold text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" /> Xuất sao lưu JSON
                </button>
                <button
                  type="button"
                  data-modal-focus="true"
                  onClick={() => fileInputRef.current?.click()}
                  className="tv-focus inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/15 border border-white/10 text-xs font-semibold text-white cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-amber-400" /> Nhập sao lưu JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json"
                  onChange={handleImportFile}
                  className="hidden"
                />
              </div>
            </div>
          )}

          {/* TAB 3: Startup Auto-Update, Cloud Catalog, ExoPlayer & App Updates */}
          {tab === 'system' && (
            <div className="space-y-4">
              {/* Auto-sync channel list on startup */}
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-white">Tự động cập nhật kênh khi khởi động</p>
                  <p className="text-xs text-slate-400">
                    Tự động tải và bổ sung các nguồn phát truyền hình mới nhất từ internet mỗi khi mở ứng dụng.
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-modal-focus="true"
                    onClick={() => onToggleAutoSync(!autoSyncOnStartup)}
                    className={`tv-focus px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                      autoSyncOnStartup
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                        : 'bg-white/10 border-white/15 text-slate-300'
                    }`}
                  >
                    {autoSyncOnStartup ? 'Đang bật' : 'Đang tắt'}
                  </button>
                  <button
                    type="button"
                    data-modal-focus="true"
                    disabled={syncState === 'syncing'}
                    onClick={handleManualRemoteSync}
                    className="tv-focus inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/35 text-amber-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {syncState === 'syncing' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudDownload className="w-3.5 h-3.5" />
                    )}
                    <span>Cập nhật</span>
                  </button>
                </div>
              </div>

              {/* Native ExoPlayer (Android / Google TV only) */}
              {isNativeExoPlayerSupported() && (
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">Bộ giải mã Native ExoPlayer (Media3)</p>
                    <p className="text-xs text-slate-400">
                      Tăng tốc phần cứng 4K/50fps/HEVC trên Android TV &amp; Máy tính bảng (tự chuyển WebView khi xem 2 kênh).
                    </p>
                  </div>
                  <button
                    type="button"
                    data-modal-focus="true"
                    onClick={() => onToggleExoPlayer(!useExoPlayer)}
                    className={`tv-focus shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                      useExoPlayer
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                        : 'bg-white/10 border-white/15 text-slate-300'
                    }`}
                  >
                    {useExoPlayer ? 'Đang bật' : 'Đang tắt'}
                  </button>
                </div>
              )}

              {/* Cloud Catalog Auto-Update URL */}
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <CloudDownload className="w-4 h-4 text-sky-400" />
                  <span>Cloud Catalog (Tự động cập nhật channels.json không cần cài lại APK)</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="url"
                    data-modal-focus="true"
                    data-input-id="cloud-url"
                    value={cloudUrl}
                    onFocus={(e) => {
                      if (!isTvDevice) enterInputEdit(e.currentTarget, false);
                    }}
                    onClick={() => {
                      if (isTvDevice) openVirtualKeyboard('cloud-url');
                    }}
                    onBlur={() => {
                      if (editingInputId === 'cloud-url') {
                        setEditingInputId(null);
                        window.VNTVNative?.setTextInputActive?.(false);
                      }
                    }}
                    onChange={(e) => setCloudUrl(e.target.value)}
                    placeholder="https://raw.githubusercontent.com/.../channels.json"
                    className={`tv-focus flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border text-xs text-white placeholder:text-slate-500 ${
                      editingInputId === 'cloud-url' || vkTarget === 'cloud-url'
                        ? 'border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40'
                        : 'border-white/10'
                    }`}
                  />
                  <button
                    type="button"
                    data-modal-focus="true"
                    onClick={() => openVirtualKeyboard('cloud-url')}
                    title="Mở bàn phím ảo nhập liệu"
                    className="tv-focus h-9 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/12 text-amber-300 cursor-pointer shrink-0"
                  >
                    <Keyboard className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    data-modal-focus="true"
                    onClick={handleCloudSync}
                    disabled={loading}
                    className="tv-focus h-9 px-3.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    Đồng bộ
                  </button>
                </div>
              </div>

              {/* In-App OTA Update Checker & Auto-Installer */}
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <RefreshCw className="w-4 h-4 text-amber-400" />
                    <span>Cập nhật ứng dụng tự động (Hiện tại: v{installedVersion})</span>
                  </div>
                  {isNativeAndroidUpdaterSupported() && (
                    <button
                      type="button"
                      data-modal-focus="true"
                      onClick={() => onToggleAutoAppUpdate(!autoAppUpdate)}
                      className={`tv-focus px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                        autoAppUpdate ? 'bg-emerald-600 text-white' : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {autoAppUpdate ? 'Tự tải: BẬT' : 'Tự tải: TẮT'}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="url"
                    data-modal-focus="true"
                    data-input-id="update-url"
                    value={updateUrl}
                    onFocus={(e) => {
                      if (!isTvDevice) enterInputEdit(e.currentTarget, false);
                    }}
                    onClick={() => {
                      if (isTvDevice) openVirtualKeyboard('update-url');
                    }}
                    onBlur={() => {
                      if (editingInputId === 'update-url') {
                        setEditingInputId(null);
                        window.VNTVNative?.setTextInputActive?.(false);
                      }
                    }}
                    onChange={(e) => setUpdateUrl(e.target.value)}
                    placeholder="URL version.json (tùy chọn)"
                    className={`tv-focus flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border text-xs text-white placeholder:text-slate-500 ${
                      editingInputId === 'update-url' || vkTarget === 'update-url'
                        ? 'border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40'
                        : 'border-white/10'
                    }`}
                  />
                  <button
                    type="button"
                    data-modal-focus="true"
                    onClick={() => openVirtualKeyboard('update-url')}
                    title="Mở bàn phím ảo nhập liệu"
                    className="tv-focus h-9 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/12 text-amber-300 cursor-pointer shrink-0"
                  >
                    <Keyboard className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    data-modal-focus="true"
                    onClick={handleCheckUpdate}
                    disabled={checkingUpdate || updateProgress?.status === 'downloading'}
                    className="tv-focus h-9 px-3.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {checkingUpdate ? 'Đang kiểm tra...' : 'Kiểm tra'}
                  </button>
                </div>

                {updateInfo?.hasUpdate && (
                  <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-400/35 space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-emerald-200 flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 shrink-0" /> Có bản mới v{updateInfo.latestVersion}
                        </p>
                        {updateInfo.changelog && (
                          <p className="text-[11px] text-slate-300 mt-0.5">{updateInfo.changelog}</p>
                        )}
                      </div>
                      {updateInfo.apkUrl && (
                        <button
                          type="button"
                          data-modal-focus="true"
                          disabled={updateProgress?.status === 'downloading'}
                          onClick={() => void handleInstallUpdate(updateInfo)}
                          className="tv-focus px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shrink-0 cursor-pointer disabled:opacity-60"
                        >
                          {updateProgress?.status === 'downloading'
                            ? `Đang tải ${updateProgress.progress || 0}%`
                            : updateProgress?.status === 'installing'
                              ? 'Đang cài đặt...'
                              : isNativeAndroidUpdaterSupported()
                                ? 'Tải & Cài đặt'
                                : 'Tải APK'}
                        </button>
                      )}
                    </div>

                    {(updateProgress?.status === 'downloading' || updateProgress?.status === 'installing') && (
                      <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300 transition-all duration-200"
                          style={{ width: `${Math.max(8, updateProgress.progress || 0)}%` }}
                        />
                      </div>
                    )}

                    {updateProgress?.status === 'permission_required' && (
                      <p className="text-[11px] text-amber-200">
                        {updateProgress.message ||
                          'Hãy cấp quyền "Cài đặt ứng dụng không xác định" rồi quay lại để tự cài đặt.'}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Built-in Google TV On-Screen Virtual Keyboard (QWERTY + URL shortcuts + System IME switch) */}
        {vkTarget && (
          <div
            ref={vkPanelRef}
            className="shrink-0 px-3.5 py-3 border-t border-amber-400/30 bg-[#0b0f19] space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  Bàn phím ảo · {VK_LABELS[vkTarget]}
                </p>
                <div className="mt-1 px-2.5 py-1.5 rounded-lg bg-white/[0.07] border border-white/15 text-xs font-mono text-white truncate">
                  {getVkValue(vkTarget) || <span className="text-slate-500">Chưa có nội dung...</span>}
                  <span className="inline-block w-1.5 h-3.5 bg-amber-400 ml-0.5 align-middle animate-pulse" />
                </div>
              </div>
              <button
                type="button"
                data-modal-focus="true"
                onClick={() => handleVkKey('SYS_IME')}
                className="tv-focus px-2.5 py-1.5 rounded-lg bg-sky-600/80 hover:bg-sky-500 text-white text-[11px] font-semibold cursor-pointer shrink-0"
              >
                Bàn phím TV
              </button>
              <button
                type="button"
                data-modal-focus="true"
                onClick={() => handleVkKey('DONE')}
                className="tv-focus px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer shrink-0"
              >
                Xong
              </button>
            </div>

            <div className="space-y-1">
              {VK_CHAR_ROWS.map((row, rowIdx) => (
                <div key={rowIdx} className="grid grid-cols-10 gap-1">
                  {row.map((ch, colIdx) => {
                    const display = ch.length === 1 && /[a-z]/i.test(ch) ? (vkUpper ? ch.toUpperCase() : ch) : ch;
                    return (
                      <button
                        key={ch}
                        type="button"
                        data-modal-focus="true"
                        data-vk-default={rowIdx === 1 && colIdx === 0 ? 'true' : undefined}
                        onClick={() => handleVkKey(ch)}
                        className="tv-focus h-8 rounded-lg bg-white/[0.08] hover:bg-white/[0.2] border border-white/12 text-xs font-bold text-white cursor-pointer flex items-center justify-center"
                      >
                        {display}
                      </button>
                    );
                  })}
                </div>
              ))}

              <div className="grid grid-cols-8 gap-1">
                {VK_SHORTCUT_ROW.map((token) => (
                  <button
                    key={token}
                    type="button"
                    data-modal-focus="true"
                    onClick={() => handleVkKey(token)}
                    className="tv-focus h-7 rounded-lg bg-sky-500/15 hover:bg-sky-500/30 border border-sky-400/25 text-[11px] font-semibold text-sky-200 cursor-pointer flex items-center justify-center truncate px-1"
                  >
                    {token}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-4 gap-1">
                <button
                  type="button"
                  data-modal-focus="true"
                  onClick={() => handleVkKey('SHIFT')}
                  className={`tv-focus h-8 rounded-lg border text-xs font-bold cursor-pointer ${
                    vkUpper
                      ? 'bg-amber-500/30 border-amber-400/50 text-amber-200'
                      : 'bg-white/[0.08] border-white/12 text-slate-200 hover:bg-white/[0.18]'
                  }`}
                >
                  {vkUpper ? 'CHỮ HOA' : 'chữ thường'}
                </button>
                <button
                  type="button"
                  data-modal-focus="true"
                  onClick={() => handleVkKey('SPACE')}
                  className="tv-focus h-8 rounded-lg bg-white/[0.08] hover:bg-white/[0.18] border border-white/12 text-xs font-semibold text-white cursor-pointer"
                >
                  Dấu cách
                </button>
                <button
                  type="button"
                  data-modal-focus="true"
                  onClick={() => handleVkKey('DEL')}
                  className="tv-focus h-8 rounded-lg bg-rose-600/25 hover:bg-rose-600/45 border border-rose-400/35 text-xs font-bold text-rose-200 cursor-pointer flex items-center justify-center gap-1"
                >
                  <Delete className="w-3.5 h-3.5" /> Xóa
                </button>
                <button
                  type="button"
                  data-modal-focus="true"
                  onClick={() => handleVkKey('CLEAR')}
                  className="tv-focus h-8 rounded-lg bg-white/[0.08] hover:bg-rose-600/35 border border-white/12 text-xs font-semibold text-slate-200 cursor-pointer"
                >
                  Xóa hết
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TV Remote Navigation Guide Footer */}
        <div className="shrink-0 px-5 py-2.5 border-t border-white/[0.08] bg-black/30 flex items-center justify-between text-[11px] text-slate-400">
          {vkTarget ? (
            <span className="text-amber-300 font-medium">
              Bàn phím ảo · ↑↓←→ Chọn phím · OK Nhập · Back Đóng bàn phím
            </span>
          ) : editingInputId ? (
            <span className="text-emerald-300 font-medium">
              Đang nhập liệu · Bấm OK xác nhận · ↑↓ chuyển ô · Back thoát nhập
            </span>
          ) : (
            <span>↑↓←→ Di chuyển · OK Chọn / Bật bàn phím ảo · Back Đóng</span>
          )}
        </div>
      </div>
    </div>
  );
}
