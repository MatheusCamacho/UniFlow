import { useEffect, useState } from "react";
import { Download } from "lucide-react";

const apkFilename = "UniFlow-1.0.0.apk";
const androidPackage = "com.matheuscamacho.uniflow";

type InstallableNavigator = Navigator & {
  standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<{ platform: string; id?: string }[]>;
};

export function AndroidDownload() {
  const [installed, setInstalled] = useState<boolean | null>(null);

  useEffect(() => {
    const browser = navigator as InstallableNavigator;
    const androidOrigin = `android-app://${androidPackage}`;
    const appWindow = window.matchMedia("(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)");
    if (appWindow.matches || browser.standalone || document.referrer === androidOrigin ||
        document.referrer.startsWith(`${androidOrigin}/`)) {
      setInstalled(true);
      return;
    }

    let active = true;
    const markInstalled = () => setInstalled(true);
    window.addEventListener("appinstalled", markInstalled);

    async function checkInstallation() {
      let found = false;
      try {
        const apps = await browser.getInstalledRelatedApps?.();
        found = apps?.some((app) => app.id === androidPackage || app.platform === "webapp") ?? false;
      } catch {
        // Browsers without access to the installed-app list still offer the discreet download link.
      }
      if (active) setInstalled((previous) => previous === true || found);
    }

    void checkInstallation();
    return () => {
      active = false;
      window.removeEventListener("appinstalled", markInstalled);
    };
  }, []);

  if (installed !== false) return null;

  return (
    <a href={`/downloads/${apkFilename}`} download={apkFilename}
      className="inline-flex w-fit items-center gap-1.5 text-xs text-muted underline-offset-2 hover:text-accent hover:underline">
      <Download size={13} aria-hidden="true" /> APK para Android
    </a>
  );
}
