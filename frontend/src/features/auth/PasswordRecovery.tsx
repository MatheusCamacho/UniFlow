import { FormEvent, useState } from "react";
import { SiteFooter } from "../../components/SiteFooter";
import { apiFetch } from "../../lib/api";

export function PasswordRecovery({ token, initialEmail = "", onClose }: {
  token?: string;
  initialEmail?: string;
  onClose: () => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (token && (Array.from(password).length < 12 || password !== confirm)) {
      setError("Digite a mesma senha nos dois campos, com pelo menos 12 caracteres.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (token) {
        await apiFetch("/auth/password/reset", { method: "POST", body: JSON.stringify({ token, password }) });
        setPassword("");
        setConfirm("");
        setMessage("Senha redefinida. Entre novamente com a nova senha.");
      } else {
        const response = await apiFetch<{ message: string }>("/auth/password/forgot", {
          method: "POST", body: JSON.stringify({ email }),
        });
        setMessage(response.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível concluir a recuperação.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="grid min-h-screen place-items-center bg-paper px-4 py-8">
    <section className="panel w-full max-w-md space-y-5 p-6 sm:p-8">
      <h1 className="page-heading">{token ? "Escolher nova senha" : "Recuperar senha"}</h1>
      {message ? <p className="notice" role="status">{message}</p> : (
        <form onSubmit={submit} className="space-y-4">
          {token ? <>
            <label className="form-label">Nova senha
              <input className="field" type="password" autoComplete="new-password" required minLength={12}
                maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            <label className="form-label">Confirme a nova senha
              <input className="field" type="password" autoComplete="new-password" required minLength={12}
                maxLength={128} value={confirm} onChange={(event) => setConfirm(event.target.value)} />
            </label>
          </> : <>
            <p className="text-sm text-muted">Informe o e-mail que você confirmou em Minha conta. Se você usa o Google para entrar, use a opção Continuar com Google.</p>
            <label className="form-label">E-mail
              <input className="field" type="email" autoComplete="username" required maxLength={255}
                value={email} onChange={(event) => setEmail(event.target.value)} />
            </label>
          </>}
          {error && <p className="notice notice-error" role="alert">{error}</p>}
          <button type="submit" className="button button-primary w-full" disabled={busy}>
            {busy ? "Aguarde…" : token ? "Redefinir senha" : "Enviar link"}
          </button>
        </form>
      )}
      <button type="button" className="text-sm font-semibold text-accent hover:underline" onClick={onClose} disabled={busy}>Voltar para entrar</button>
      <SiteFooter />
    </section>
  </main>;
}
