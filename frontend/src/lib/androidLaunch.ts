const androidPackage = "com.matheuscamacho.uniflow";
const appReferrer = `android-app://${androidPackage}`;
const appSessionKey = "uniflow:android-notification-launch";

export function rememberAndroidLaunch() {
  const { referrer } = document;
  if (referrer !== appReferrer && !referrer.startsWith(`${appReferrer}/`)) return;
  try {
    sessionStorage.setItem(appSessionKey, "1");
  } catch {
    // The current document still provides the referrer.
  }
}

export function androidLaunch() {
  const { referrer } = document;
  let fromApk = referrer === appReferrer || referrer.startsWith(`${appReferrer}/`);
  try {
    fromApk ||= sessionStorage.getItem(appSessionKey) === "1";
  } catch {
    // Use the referrer when session storage is unavailable.
  }
  const android = /Android/i.test(navigator.userAgent);
  const standalone = window.matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches;
  const browserWithoutDelegation = /SamsungBrowser|EdgA\/|Firefox\/|OPR\/|; wv\)/i.test(navigator.userAgent);
  return {
    android, fromApk, nativeLaunch: fromApk && standalone && !browserWithoutDelegation,
    intent: `intent://${window.location.host}/notifications#Intent;scheme=https;package=${androidPackage};end`,
  };
}
