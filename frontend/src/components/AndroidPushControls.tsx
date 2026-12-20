import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { androidLaunch } from "../lib/androidLaunch";

function applicationKey(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

export function AndroidPushControls({ userId, onTestSent }: { userId: string; onTestSent: () => void }) {
  const { android, fromApk, nativeLaunch, intent } = androidLaunch();
  const supported = nativeLaunch && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!supported) return;
    const request = new AbortController();

    async function load() {
      const config = await apiFetch<{ public_key: string | null }>("/notifications/push/config", { signal: request.signal });
      if (!config.public_key || request.signal.aborted) return;
      setPublicKey(config.public_key);
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription || request.signal.aborted) return;
      const status = await apiFetch<{ enabled: boolean }>("/notifications/push/status", {
        method: "POST", signal: request.signal, body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (!request.signal.aborted) setEnabled(status.enabled);
    }

    void load().catch(() => {});
    return () => request.abort();
  }, [supported, userId]);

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

  if (!supported) {
    if (!android && !fromApk) return null;
    return <section className="panel space-y-3 p-4">
      <h2 className="section-heading">Lembretes no Android</h2>
      <p className="text-sm text-muted">{fromApk
        ? "O Android abriu o UniFlow no modo navegador. Para os avisos ficarem no app, permita que o UniFlow abra links compatíveis nas configurações do Android. Use um navegador com suporte a notificações do app, como o Chrome atualizado."
        : "Abra o UniFlow pelo ícone do APK para ativar os lembretes do app."}</p>
      {!fromApk && <a className="button" href={intent}>Abrir o UniFlow instalado</a>}
    </section>;
  }
  if (!publicKey) return null;
  return <section className="panel space-y-3 p-4">
    <h2 className="section-heading">Lembretes no Android</h2>
    <p className="text-sm text-muted">Receba lembretes de tarefas e de compromissos com horário mesmo com o UniFlow fechado.</p>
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
  </section>;
}
