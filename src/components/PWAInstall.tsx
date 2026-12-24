import React, { useEffect, useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#a3e670]/60 bg-[#a3e670]/15 text-[#a3e670] hover:bg-[#a3e670]/25 transition-colors cursor-pointer whitespace-nowrap"
      >
        <Download className="w-3.5 h-3.5" />
        Telefona Kur (Uygulama)
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#314740] bg-[#111b18] text-[#e8f0ec] hover:border-[#a3e670] transition-colors cursor-pointer whitespace-nowrap"
      >
        <Smartphone className="w-3.5 h-3.5 text-[#a3e670]" />
        {isIOS ? 'iPhone’a Kur' : 'Uygulama Kur'}
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-[1200] bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#111b18] border border-[#314740] rounded-xl p-5 max-w-sm w-full space-y-3 text-xs text-[#e8f0ec]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#e8f0ec]">
                {isIOS ? 'iPhone / iPad’e Kurulum' : 'Android’e Uygulama Olarak Kurulum'}
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="text-[#8ea39a] hover:text-[#e8f0ec] cursor-pointer"
                aria-label="Kapat"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {isIOS ? (
              <p className="text-[#8ea39a] leading-relaxed">
                1. Safari alt çubuğundaki <strong className="text-[#e8f0ec]">Paylaş</strong> düğmesine dokunun.
                <br />
                2. <strong className="text-[#e8f0ec]">Ana Ekrana Ekle</strong> seçeneğini seçin.
                <br />
                3. Uygulama tam ekran, çevrimdışı önbellekli olarak açılır.
              </p>
            ) : (
              <p className="text-[#8ea39a] leading-relaxed">
                1. Uygulamayı doğrudan kendi tarayıcı sekmesinde açın (önizleme çerçevesi dışında).
                <br />
                2. Chrome sağ üst menü (<strong className="text-[#e8f0ec]">⋮</strong>) →{' '}
                <strong className="text-[#e8f0ec]">Uygulamayı yükle / Ana ekrana ekle</strong> deyin.
                <br />
                3. Kurulduktan sonra ziyaret ettiğiniz harita karoları ve son su kaynağı taraması çevrimdışı da açılır.
              </p>
            )}
            <p className="text-[11px] text-[#8ea39a] border-t border-[#23332e] pt-2.5">
              İsterseniz aynı PWA adresini PWABuilder / Bubblewrap aracıyla mağazasız APK dosyasına da paketleyebilirsiniz.
            </p>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2 rounded-lg bg-[#a3e670] text-[#0c1a0e] font-semibold cursor-pointer"
            >
              Tamam
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-[1050] inline-flex items-center gap-2 rounded-lg border border-[#f59e0b]/60 bg-[#1a1509]/95 px-3 py-2 text-xs font-medium text-[#fde68a]"
    >
      <WifiOff className="w-3.5 h-3.5 text-[#f59e0b]" />
      Çevrimdışı mod — önbellekteki harita ve kayıtlar kullanılıyor.
    </div>
  );
};
