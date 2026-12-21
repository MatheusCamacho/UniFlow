import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { androidLaunch } from "../lib/androidLaunch";
import { AndroidNativePushControls, type NativePushStatus } from "./AndroidNativePushControls";

function applicationKey(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

export function AndroidPushControls({ userId, onTestSent }: { userId: string; onTestSent: () => void }) {
  const { android, fromApk, nativeLaunch, intent } = androidLaunch();
  const device = navigator as Navigator & { standalone?: boolean };
  const ios = /iPhone|iPad|iPod/i.test(device.userAgent) || (device.platform === "MacIntel" && device.maxTouchPoints > 1);
  const installed = device.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  const supported = (android || fromApk || (ios && installed)) &&
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const [preferNative, setPreferNative] = useState(false);
  const [nativePush, setNativePush] = useState<NativePushStatus | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [setupError, setSetupError] = useState("");

  useEffect(() => {
    if (!supported && !android && !fromApk) return;
    const request = new AbortController();

    async function load() {
      const status = ios ? null : await apiFetch<NativePushStatus>("/notifications/push/native/status", { signal: request.signal });
      if (request.signal.aborted) return;
      setNativePush(status);
      if (!supported || (status?.available && (status.enabled || fromApk))) return;
      const config = await apiFetch<{ public_key: string | null }>("/notifications/push/config", { signal: request.signal });
      if (request.signal.aborted) return;
      if (!config.public_key) {
        setSetupError("O envio de notificações está indisponível agora.");
        return;
      }
      setPublicKey(config.public_key);
      const worker = await navigator.serviceWorker.ready;
      if (request.signal.aborted) return;
      const subscription = await worker.pushManager.getSubscription();
      if (request.signal.aborted) return;
      setRegistration(worker);
      if (!subscription || request.signal.aborted) return;
      const webStatus = await apiFetch<{ enabled: boolean }>("/notifications/push/status", {
        method: "POST", signal: request.signal, body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (!request.signal.aborted) setEnabled(webStatus.enabled);
    }

    void load().catch(() => {
      if (!request.signal.aborted) setSetupError("Não foi possível carregar os lembretes. Reabra o UniFlow para tentar novamente.");
    });
    return () => request.abort();
  }, [android, fromApk, ios, supported, userId]);

  async function configure(action: "enable" | "disable" | "reconnect") {
    if (!supported || !registration || !publicKey || busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const key = applicationKey(publicKey);
      if (ios && action === "enable") {
        const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        await apiFetch("/notifications/push", { method: "PUT", body: JSON.stringify(subscription.toJSON()) });
        setEnabled(true);
        return;
      }
      // Ask from the user's click, before operations that can consume browser activation.
      const permission = action !== "disable" && Notification.permission === "default"
        ? await Notification.requestPermission() : Notification.permission;
      if (action !== "disable" && permission !== "granted") {
        setFeedback("Permita as notificações do UniFlow nas ajustes do aparelho para receber os lembretes.");
        return;
      }
      if (!registration.active) throw new Error("Feche e abra o UniFlow para terminar de preparar os lembretes.");
      let subscription = await registration.pushManager.getSubscription();
      const previousKey = subscription?.options?.applicationServerKey;
      const changedKey = previousKey && (previousKey.byteLength !== key.byteLength ||
        new Uint8Array(previousKey).some((byte, index) => byte !== key[index]));
      if (subscription && (action !== "enable" || changedKey)) {
        await apiFetch("/notifications/push", { method: "DELETE", body: JSON.stringify({ endpoint: subscription.endpoint }) });
        await subscription.unsubscribe();
        subscription = null;
        setEnabled(false);
      }
      if (action === "disable") {
        setEnabled(false);
        return;
      }
      subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await apiFetch("/notifications/push", { method: "PUT", body: JSON.stringify(subscription.toJSON()) });
      setEnabled(true);
      if (action === "reconnect") setFeedback("Inscrição refeita. Envie um teste para conferir o aviso no Android.");
    } catch (err) {
      setFeedback(Notification.permission === "denied"
        ? "Permita as notificações do UniFlow nos ajustes do aparelho."
        : err instanceof Error && err.name === "Error" ? err.message : "Não foi possível alterar os lembretes neste aparelho.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setFeedback("");
    try {
      if (Notification.permission !== "granted") {
        throw new Error("As notificações estão bloqueadas neste aparelho. Confira a permissão do UniFlow nas ajustes do aparelho.");
      }
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update().catch(() => {});
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription) {
        setEnabled(false);
        throw new Error("Ative os lembretes neste aparelho antes de enviar um teste.");
      }
      const result = await apiFetch<{ accepted: boolean; reason?: string }>("/notifications/push/test", {
        method: "POST", body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (result.reason === "expired") {
        await subscription.unsubscribe();
        setEnabled(false);
        setFeedback("A inscrição expirou. Ative os lembretes neste aparelho novamente.");
      } else if (result.accepted) {
        onTestSent();
        setFeedback("O serviço de envio aceitou o teste. Confira a central de notificações do aparelho.");
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Não foi possível enviar o teste.");
    } finally {
      setBusy(false);
    }
  }

  if (!android && !fromApk && !ios) return null;
  if (ios && !installed) return <section className="panel space-y-2 p-4">
    <h2 className="section-heading">Lembretes no iPhone e iPad</h2>
    <p className="text-sm text-muted">No Safari, toque em Compartilhar e escolha Adicionar à Tela de Início. Abra o UniFlow pelo ícone e volte a Avisos para ativar os lembretes.</p>
  </section>;
  if (nativePush?.available && (nativePush.enabled || fromApk || preferNative || !supported)) return <AndroidNativePushControls key={userId} initialEnabled={nativePush.enabled} onTestSent={onTestSent} />;
  return <section className="panel space-y-3 p-4">
    <h2 className="section-heading">{ios ? "Lembretes no iPhone e iPad" : "Lembretes no Android"}</h2>
    {!supported ? <p className="text-sm text-muted">Este navegador não oferece suporte ao envio de notificações do UniFlow.</p>
      : setupError ? <p className="text-sm text-muted" role="status">{setupError}</p>
      : !publicKey || !registration ? <p className="text-sm text-muted" role="status">Carregando lembretes…</p>
      : <p className="text-sm text-muted">Receba lembretes de tarefas e de compromissos com horário mesmo com o UniFlow fechado.</p>}
    {!ios && !nativeLaunch && <div className="space-y-2 text-sm text-muted">
      <p>O Android pode mostrar estes avisos com o nome do navegador. Para testar pelo APK, abra pelo ícone instalado.</p>
      {!fromApk && <a className="button" href={intent}>Abrir o UniFlow instalado</a>}
    </div>}
    {nativePush?.available && <button type="button" className="button" onClick={() => setPreferNative(true)}>Configurar notificações do aplicativo</button>}
    {supported && publicKey && registration && <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" disabled={busy} onClick={() => configure(enabled ? "disable" : "enable")}>
          {enabled ? "Desativar neste aparelho" : "Ativar neste aparelho"}
        </button>
        {enabled && <>
          <button type="button" className="button" disabled={busy} onClick={sendTest}>Enviar teste agora</button>
          {!ios && <button type="button" className="button" disabled={busy} onClick={() => configure("reconnect")}>Refazer inscrição</button>}
        </>}
      </div>
      {feedback && <p role="status" className="text-sm text-muted">{feedback}</p>}
    </>}
  </section>;
}
