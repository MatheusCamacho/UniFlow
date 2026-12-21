import { FormEvent, useEffect, useState } from "react";
import { LockKeyhole, Mail } from "lucide-react";
import { apiFetch } from "../../lib/api";
import type { User } from "../../types";

type EmailStatus = {
  delivery_available: boolean;
  password_account: boolean;
  email_verified: boolean;
  unlock_expires_at: string | null;
  pending_email: string | null;
};

export function AccountEmail({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const [status, setStatus] = useState<EmailStatus>();
  const [email, setEmail] = useState(user.email);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const canSend = status?.delivery_available === true;
  const unlockExpiresAt = status?.unlock_expires_at;
  const verified = !!user.email_verified_at || status?.email_verified === true;

  useEffect(() => {
    const request = new AbortController();
    apiFetch<EmailStatus>("/auth/me/email", { signal: request.signal })
      .then(setStatus)
      .catch(() => {
        if (!request.signal.aborted) setNotice({ text: "Não foi possível carregar a verificação de e-mail.", error: true });
      });
    return () => request.abort();
  }, []);

  useEffect(() => {
    if (!unlockExpiresAt) return;
    const timer = window.setTimeout(
      () => setStatus((current) => current && { ...current, unlock_expires_at: null }),
      Math.max(0, Date.parse(unlockExpiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [unlockExpiresAt]);

  async function perform(action: () => Promise<void>, text: string) {
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
      setNotice({ text, error: false });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Não foi possível concluir a ação.", error: true });
    } finally {
      setBusy(false);
    }
  }

  function saveEmail(event: FormEvent) {
    event.preventDefault();
    if (!status || busy) return;
    if (unlockExpiresAt) {
      if (!canSend) return;
      void perform(async () => {
        const target = email.trim();
        try {
          await apiFetch("/auth/me/email/change", { method: "POST", body: JSON.stringify({ email: target }) });
        } catch (error) {
          setStatus(await apiFetch<EmailStatus>("/auth/me/email").catch(() => status));
          throw error;
        }
        setCode("");
        setEmail(user.email);
        setStatus({ ...status, unlock_expires_at: null, pending_email: target });
      }, "Enviamos um código para o novo endereço.");
    } else {
      void perform(async () => {
        try {
          const grant = await apiFetch<{ unlock_expires_at: string }>("/auth/me/email/unlock", { method: "POST", body: JSON.stringify({ password }) });
          setEmail(user.email);
          setStatus({ ...status, ...grant });
        } finally {
          setPassword("");
        }
      }, "Troca de e-mail liberada por 10 minutos.");
    }
  }

  function sendCode() {
    if (!status || !canSend || busy) return;
    void perform(async () => {
      await apiFetch("/auth/me/email/verify", { method: "POST" });
      setCode("");
      setStatus({ ...status, pending_email: user.email });
    }, "Enviamos um código para o seu e-mail.");
  }

  function confirmCode(event: FormEvent) {
    event.preventDefault();
    if (!status || busy) return;
    void perform(async () => {
      const updated = await apiFetch<User>("/auth/me/email/confirm", { method: "POST", body: JSON.stringify({ code }) });
      onSaved(updated);
      setEmail(updated.email);
      setCode("");
      setStatus({ ...status, email_verified: true, pending_email: null, unlock_expires_at: null });
    }, "E-mail confirmado.");
  }

  return <section className="panel space-y-4 p-5 sm:p-6" aria-labelledby="account-email-title">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="account-email-title" className="section-heading flex items-center gap-2"><Mail size={18} aria-hidden="true" /> E-mail</h2>
      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${verified ? "bg-emerald-50 text-success" : "bg-accent-soft text-accent"}`}>
        {verified ? "Confirmado" : status ? "A confirmar" : "Verificando…"}
      </span>
    </header>
    <form className="space-y-3" onSubmit={saveEmail}>
      <label className="form-label">Endereço de e-mail
        <input className="field read-only:bg-paper" type="email" value={unlockExpiresAt ? email : user.email}
          readOnly={!unlockExpiresAt} required maxLength={255} autoComplete="email"
          onChange={(event) => setEmail(event.target.value)} />
      </label>
      {status?.password_account === true && (
        unlockExpiresAt
          ? <button type="submit" className="button button-primary" disabled={busy || !canSend || email.trim() === user.email}>
              Enviar código ao novo e-mail
            </button>
          : <div className="space-y-2">
              <label className="form-label">Senha atual
                <input className="field" type="password" autoComplete="current-password" value={password}
                  required maxLength={128} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
              </label>
              <button type="submit" className="button" disabled={busy || !password}>
                <LockKeyhole size={15} aria-hidden="true" /> Liberar troca de e-mail
              </button>
            </div>
      )}
    </form>
    {status?.password_account === false && <p className="text-sm text-muted">
      E-mail confirmado pelo Google. Esta conta usa o Google para entrar e não tem uma senha do UniFlow.
    </p>}
    {status?.password_account && !canSend && (!verified || unlockExpiresAt) &&
      <p className="text-sm text-muted">O envio de códigos está indisponível no momento.</p>}
    {status?.pending_email && <form className="space-y-2 border-t border-line pt-4" onSubmit={confirmCode}>
      <p className="break-words text-sm text-muted">Código enviado para <strong>{status.pending_email}</strong>.</p>
      <label className="form-label">Código de confirmação
        <input className="field" value={code} inputMode="numeric" autoComplete="one-time-code" required
          pattern="[0-9]{8}" maxLength={8} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} />
      </label>
      <button type="submit" className="button button-primary" disabled={busy || code.length !== 8}>Confirmar código</button>
    </form>}
    {status?.password_account && !verified && !unlockExpiresAt && (!status.pending_email || status.pending_email === user.email) &&
      <button type="button" className="button" disabled={busy || !canSend} onClick={sendCode}>
        {status?.pending_email ? "Reenviar código" : "Verificar meu e-mail"}
      </button>}
    {notice && <p role={notice.error ? "alert" : "status"} className={`notice ${notice.error ? "notice-error" : ""}`}>{notice.text}</p>}
  </section>;
}
