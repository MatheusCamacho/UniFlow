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
  const supported = (android || fromApk) && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const [preferNative, setPreferNative] = useState(false);
  const [nativePush, setNativePush] = useState<NativePushStatus | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [setupError, setSetupError] = useState("");

  useEffect(() => {
    if (!android && !fromApk) return;
    const request = new AbortController();

    async function load() {
      const status = await apiFetch<NativePushStatus>("/notifications/push/native/status", { signal: request.signal });
      if (request.signal.aborted) return;
      setNativePush(status);
      if (!supported || (status.available && (status.enabled || fromApk))) return;
      const config = await apiFetch<{ public_key: string | null }>("/notifications/push/config", { signal: request.signal });
      if (request.signal.aborted) return;
      if (!config.public_key) {
        setSetupError("O envio de notificações está indisponível agora.");
        return;
      }
      setPublicKey(config.public_key);
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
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
  }, [android, fromApk, supported, userId]);

  async function configure(action: "enable" | "disable" | "reconnect") {
    if (!supported || !publicKey || busy) return;
    setBusy(true);
    setFeedback("");
    try {
      // Ask from the user's click, before operations that can consume browser activation.
      const permission = action !== "disable" && Notification.permission === "default"
        ? await Notification.requestPermission() : Notification.permission;
      if (action !== "disable" && permission !== "granted") {
        setFeedback("Permita as notificações do UniFlow nas configurações do Android para receber os lembretes.");
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration?.active) throw new Error("Feche e abra o UniFlow para terminar de preparar os lembretes.");
      let subscription = await registration.pushManager.getSubscription();
      const key = applicationKey(publicKey);
      const previousKey = subscription?.options.applicationServerKey;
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
      setFeedback(err instanceof Error && err.name === "Error" ? err.message : "Não foi possível alterar os lembretes neste aparelho.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setFeedback("");
    try {
      if (Notification.permission !== "granted") {
        throw new Error("As notificações estão bloqueadas neste aparelho. Confira a permissão do UniFlow nas configurações do Android.");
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
        setFeedback("O serviço de envio aceitou o teste. Confira a central de notificações do Android.");
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Não foi possível enviar o teste.");
    } finally {
      setBusy(false);
    }
  }

  if (!android && !fromApk) return null;
  if (nativePush?.available && (nativePush.enabled || fromApk || preferNative || !supported)) return <AndroidNativePushControls key={userId} initialEnabled={nativePush.enabled} onTestSent={onTestSent} />;
  return <section className="panel space-y-3 p-4">
    <h2 className="section-heading">Lembretes no Android</h2>
    {!supported ? <p className="text-sm text-muted">Este navegador não oferece suporte ao envio de notificações do UniFlow.</p>
      : setupError ? <p className="text-sm text-muted" role="status">{setupError}</p>
      : !publicKey ? <p className="text-sm text-muted" role="status">Carregando lembretes…</p>
      : <p className="text-sm text-muted">Receba lembretes de tarefas e de compromissos com horário mesmo com o UniFlow fechado.</p>}
    {!nativeLaunch && <div className="space-y-2 text-sm text-muted">
      <p>O Android pode mostrar estes avisos com o nome do navegador. Para testar pelo APK, abra pelo ícone instalado.</p>
      {!fromApk && <a className="button" href={intent}>Abrir o UniFlow instalado</a>}
    </div>}
    {nativePush?.available && <button type="button" className="button" onClick={() => setPreferNative(true)}>Configurar notificações do aplicativo</button>}
    {supported && publicKey && <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" disabled={busy} onClick={() => configure(enabled ? "disable" : "enable")}>
          {enabled ? "Desativar neste aparelho" : "Ativar neste aparelho"}
        </button>
        {enabled && <>
          <button type="button" className="button" disabled={busy} onClick={sendTest}>Enviar teste agora</button>
          <button type="button" className="button" disabled={busy} onClick={() => configure("reconnect")}>Refazer inscrição</button>
        </>}
      </div>
      {feedback && <p role="status" className="text-sm text-muted">{feedback}</p>}
    </>}
  </section>;
}
