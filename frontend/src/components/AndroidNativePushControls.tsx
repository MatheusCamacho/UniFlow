import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { useAndroidRelease } from "../lib/androidRelease";
import { AndroidDownload } from "./AndroidDownload";

const nativePushPath = "/notifications/push/native";

export type NativePushStatus = { available: boolean; enabled: boolean };

export function AndroidNativePushControls({ initialEnabled, onTestSent }: {
  initialEnabled: boolean;
  onTestSent: () => void;
}) {
  const { latestAndroidRelease } = useAndroidRelease();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const request = new AbortController();
    function refresh() {
      void apiFetch<NativePushStatus>(nativePushPath + "/status", { signal: request.signal })
        .then((status) => {
          if (request.signal.aborted) return;
          setEnabled(status.enabled);
          if (status.enabled) setPairingCode(null);
        })
        .catch(() => {});
    }
    window.addEventListener("focus", refresh);
    return () => {
      request.abort();
      window.removeEventListener("focus", refresh);
    };
  }, []);

  async function configure(action: "pair" | "disable" | "test") {
    setBusy(true);
    setFeedback("");
    try {
      if (action === "disable") {
        await apiFetch(nativePushPath, { method: "DELETE" });
        setEnabled(false);
        setPairingCode(null);
        return;
      }
      if (action === "test") {
        const result = await apiFetch<{ accepted: boolean; reason?: string }>(nativePushPath + "/test", { method: "POST" });
        if (result.accepted) {
          onTestSent();
          setFeedback("Teste enviado. Confira se a notificação aparece como UniFlow no Android.");
        } else if (result.reason === "expired") {
          setEnabled(false);
          setFeedback("O vínculo expirou. Ative os lembretes novamente.");
        }
        return;
      }
      const subscription = await navigator.serviceWorker?.getRegistration()
        .then((registration) => registration?.pushManager?.getSubscription())
        .catch(() => null);
      const result = await apiFetch<{ pairing_code: string }>(nativePushPath + "/pair", {
        method: "POST",
        body: JSON.stringify({ browser_subscription: subscription ? { endpoint: subscription.endpoint } : null }),
      });
      setPairingCode(result.pairing_code);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Não foi possível alterar os lembretes.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel space-y-3 p-4">
    <h2 className="section-heading">Lembretes no Android</h2>
    <p className="text-sm text-muted">
      {enabled ? "Este aparelho está vinculado para receber notificações do UniFlow."
        : "Com a versão mais recente do APK instalada, vincule este aparelho para receber notificações do UniFlow."}
    </p>
    {!enabled && <AndroidDownload release={latestAndroidRelease} />}
    <div className="flex flex-wrap gap-2">
      {enabled ? <>
        <button type="button" className="button" disabled={busy} onClick={() => configure("test")}>Enviar teste agora</button>
        <button type="button" className="button" disabled={busy} onClick={() => configure("disable")}>Desativar neste aparelho</button>
      </> : <>
        <button type="button" className="button" disabled={busy} onClick={() => configure("pair")}>
          {pairingCode ? "Gerar novo vínculo" : "Ativar neste aparelho"}
        </button>
        {pairingCode && <a className="button"
          href={`intent://push/${pairingCode}#Intent;scheme=uniflow;package=com.matheuscamacho.uniflow;end`}>
          Confirmar no aplicativo
        </a>}
      </>}
    </div>
    {feedback && <p role="status" className="text-sm text-muted">{feedback}</p>}
  </section>;
}
