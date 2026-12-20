import { useEffect, useState } from "react";

const androidPackage = "com.matheuscamacho.uniflow";
const versionPattern = /^\d{1,8}(?:\.\d{1,8}){0,3}$/;

type RelatedApp = { platform: string; id?: string; version?: string };
type InstallableNavigator = Navigator & {
  standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<RelatedApp[]>;
};

export type AndroidRelease = { version: string; filename: string; url: string };

function isNewer(available: string, installed?: string) {
  if (!installed || !versionPattern.test(installed)) return false;
  const next = available.split(".").map(Number);
  const current = installed.split(".").map(Number);
  for (let i = 0; i < Math.max(next.length, current.length); i++) {
    const difference = (next[i] ?? 0) - (current[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

async function readRelease(signal: AbortSignal): Promise<AndroidRelease | null> {
  const response = await fetch("/downloads/android-release.json", { cache: "no-store", signal });
  if (!response.ok) return null;
  const release: { version?: unknown } | null = await response.json();
  const version = release?.version;
  if (typeof version !== "string" || !versionPattern.test(version)) return null;
  const filename = `UniFlow-${version}.apk`;
  return { version, filename, url: `/downloads/${filename}` };
}

export function useAndroidRelease() {
  const [release, setRelease] = useState<AndroidRelease | null>(null);
  const [installed, setInstalled] = useState<boolean | null>(null);
  const [installedVersion, setInstalledVersion] = useState<string>();

  useEffect(() => {
    const browser = navigator as InstallableNavigator;
    const androidOrigin = `android-app://${androidPackage}`;
    const appWindow = window.matchMedia("(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)");
    let controller: AbortController | undefined;
    let installedInThisPage = false;

    function markInstalled() {
      installedInThisPage = true;
      setInstalled(true);
    }

    async function readInstalledApps() {
      try {
        return await browser.getInstalledRelatedApps?.() ?? [];
      } catch {
        return null;
      }
    }

    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const [apps, currentRelease] = await Promise.all([
        readInstalledApps(),
        readRelease(signal).catch(() => null),
      ]);
      if (signal.aborted) return;

      const apk = apps?.find((app) => app.platform === "play" && app.id === androidPackage);
      const inApp = appWindow.matches || browser.standalone || document.referrer === androidOrigin ||
        document.referrer.startsWith(`${androidOrigin}/`);
      setInstalled((previous) => !!(inApp || installedInThisPage || apk ||
        apps?.some((app) => app.platform === "webapp") || (apps === null && previous)));
      if (apps !== null) setInstalledVersion(apk?.version);
      if (currentRelease) setRelease(currentRelease);
    }

    function checkWhenVisible() {
      if (document.visibilityState === "visible") void refresh();
    }

    void refresh();
    window.addEventListener("appinstalled", markInstalled);
    document.addEventListener("visibilitychange", checkWhenVisible);
    return () => {
      controller?.abort();
      window.removeEventListener("appinstalled", markInstalled);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, []);

  return {
    latestAndroidRelease: release,
    androidDownload: installed === false ? release : null,
    androidUpdate: release && isNewer(release.version, installedVersion) ? release : null,
  };
}
