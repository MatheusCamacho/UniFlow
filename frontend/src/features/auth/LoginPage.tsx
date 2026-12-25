import { SiteFooter } from "../../components/SiteFooter";
import { FormEvent, useEffect, useState } from "react";
import { Layers2 } from "lucide-react";
import { AndroidDownload, AndroidUpdateNotice } from "../../components/AndroidDownload";
import { RequiredLabel } from "../../components/RequiredLabel";
import { API_URL, apiFetch, setCsrfToken } from "../../lib/api";
import type { AndroidRelease } from "../../lib/androidRelease";
import { User } from "../../types";
import { PasswordRecovery } from "./PasswordRecovery";

const minimumPasswordLength = 12;
const shortPasswordMessage = "Use pelo menos 12 caracteres na senha.";

const googleErrors = new Map([
  ["denied", "O acesso com Google foi cancelado ou recusado."],
  ["expired", "A tentativa de entrar com Google expirou. Tente novamente."],
  ["existing_account", "Já existe uma conta com esse e-mail. Entre com sua senha e conecte o calendário em Integrações."],
  ["error", "O Google não confirmou o acesso. Tente novamente ou entre com seu e-mail."],
]);

export function LoginPage({ onSuccess, androidDownload, androidUpdate }: {
  onSuccess: (user: User) => void; androidDownload: AndroidRelease | null; androidUpdate: AndroidRelease | null;
}) {
  const [registering, setRegistering] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [googleAvailable, setGoogleAvailable] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => googleErrors.get(new URLSearchParams(window.location.search).get("auth") || "") || "");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("auth")) {
      url.searchParams.delete("auth");
      window.history.replaceState(null, "", url);
    }
    apiFetch<{ google: boolean }>("/auth/providers")
      .then(({ google }) => setGoogleAvailable(google))
      .catch(() => setGoogleAvailable(false));
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (registering && Array.from(password).length < minimumPasswordLength) {
      setError(shortPasswordMessage);
      return;
    }
    setError("");
    setLoading(true);
    try {
      const payload = registering ? {
        display_name: name,
        email,
        password,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo",
      } : { email, password };
      const res = await apiFetch<{ user: User; csrf_token: string }>(registering ? "/auth/register" : "/auth/login", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setCsrfToken(res.csrf_token);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao acessar o UniFlow.");
    } finally {
      setLoading(false);
    }
  }

  if (recovering) return <PasswordRecovery initialEmail={email} onClose={() => setRecovering(false)} />;

  return (
    <main className="auth-shell">
      <div className="auth-card panel">
        <section className="mb-5 space-y-2 border-b border-line pb-4" aria-label="Sobre o UniFlow">
          <div className="flex items-center gap-3">
            <span className="brand-icon"><Layers2 size={21} aria-hidden="true" /></span>
            <span className="font-bold">UniFlow</span>
          </div>
          <p className="text-sm text-muted">Organize disciplinas, tarefas e compromissos em uma agenda e acompanhe os prazos com lembretes.</p>
          <p className="text-sm text-muted">Você pode conectar o Google Calendar em Integrações para importar compromissos e sincronizar os eventos que escolher.</p>
        </section>
        <h1 className="page-heading mb-5">{registering ? "Criar conta" : "Entrar"}</h1>

        <AndroidUpdateNotice release={androidUpdate} />
        {error && <div className="notice notice-error mb-4" role="alert">{error}</div>}

        <form onSubmit={handleSubmit} className="space-y-4">
          {registering && (
            <label className="block text-sm font-semibold">
              <RequiredLabel>Nome</RequiredLabel>
              <input type="text" autoComplete="name" required minLength={2} maxLength={120}
                value={name} onChange={(e) => setName(e.target.value)} className="field mt-1.5" />
            </label>
          )}
          <label className="block text-sm font-semibold">
            <RequiredLabel>E-mail</RequiredLabel>
            <input type="email" autoComplete="username" required maxLength={255}
              value={email} onChange={(e) => setEmail(e.target.value)} className="field mt-1.5" />
          </label>
          <label className="block text-sm font-semibold">
            <RequiredLabel>Senha</RequiredLabel>
            <input key={registering ? "new-password" : "current-password"} type="password" autoComplete={registering ? "new-password" : "current-password"} required
              minLength={registering ? minimumPasswordLength : undefined} maxLength={128} value={password}
              aria-describedby={registering ? "signup-password-hint" : undefined}
              onInvalid={(e) => e.currentTarget.setCustomValidity(e.currentTarget.validity.valueMissing ? "Informe sua senha." : shortPasswordMessage)}
              onChange={(e) => {
                e.currentTarget.setCustomValidity("");
                setPassword(e.target.value);
                if (error === shortPasswordMessage) setError("");
              }} className="field mt-1.5" />
            {registering && <span id="signup-password-hint" className="mt-1 block text-xs font-normal text-muted">{shortPasswordMessage}</span>}
          </label>
          <button type="submit" disabled={loading} className="button button-primary w-full">
            {loading ? "Aguarde…" : registering ? "Criar conta" : "Entrar"}
          </button>
        </form>
        {googleAvailable && <a className="button mt-3 w-full" href={`${API_URL}/auth/google/start`}>Continuar com Google</a>}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2">
          {!registering && <button type="button" className="quiet-link -ml-2"
            onClick={() => { setPassword(""); setError(""); setRecovering(true); }}>Esqueci minha senha</button>}
          <button type="button" disabled={loading} className="quiet-link -ml-2"
            onClick={() => { setRegistering(!registering); setPassword(""); setError(""); }}>
            {registering ? "Já tenho conta" : "Criar uma conta"}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4">
          <a href="/privacidade" className="text-xs text-muted hover:underline">Privacidade</a>
          <AndroidDownload release={androidDownload} />
        </div>
        <div className="mt-5"><SiteFooter /></div>
      </div>
    </main>
  );
}
