import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import './index.css';
import App from './App';

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('VNTVOnline runtime error:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            height: '100vh',
            width: '100vw',
            backgroundColor: '#090b10',
            color: '#f1f5f9',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            textAlign: 'center',
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>VNTVOnline gặp sự cố khởi chạy</h2>
          <p style={{ fontSize: 13, color: '#94a3b8', maxWidth: 480, marginBottom: 16 }}>
            {this.state.error.message || 'Lỗi không xác định'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 20px',
              borderRadius: 12,
              border: 0,
              backgroundColor: '#e11d48',
              color: '#fff',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            Tải lại ứng dụng
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Fast persistent TV remote key dispatcher called from MainActivity.dispatchJsKey()
declare global {
  interface Window {
    __vntvKey?: (key: string) => void;
  }
}

window.__vntvKey = (key: string) => {
  const target =
    document.activeElement && document.activeElement !== document.body
      ? (document.activeElement as HTMLElement)
      : document.body;
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  const notPrevented = target.dispatchEvent(ev);
  if (
    key === 'Enter' &&
    notPrevented &&
    target &&
    target !== document.body &&
    target.tagName !== 'INPUT' &&
    target.tagName !== 'TEXTAREA' &&
    typeof target.click === 'function'
  ) {
    target.click();
  }
};

// Register PWA Service Worker on Web (skip inside native Capacitor WebView)
if (!Capacitor.isNativePlatform() && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
