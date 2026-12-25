import { ChangeEvent, FormEvent, useEffect, useState } from "react";
import { AlertTriangle, CalendarDays, Copy, ExternalLink, CalendarRange, Link2, RefreshCw, Trash2, Upload } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { RequiredLabel } from "../../components/RequiredLabel";
import { apiFetch, formatDateTime } from "../../lib/api";
import { CalendarSource, GoogleCalendar, GoogleSetup, GoogleStatus, SyncRun } from "../../types";

export function IntegrationsPage() {
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [setup, setSetup] = useState<GoogleSetup | null>(null);
  const [copyMessage, setCopyMessage] = useState("");
  const [googleCalendars, setGoogleCalendars] = useState<GoogleCalendar[]>([]);
  const [calendarId, setCalendarId] = useState("");
  const [sources, setSources] = useState<CalendarSource[]>([]);
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [icsName, setIcsName] = useState("");
  const [icsUrl, setIcsUrl] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();

  async function load() {
    const [g, configuration, calendars, s, r] = await Promise.all([
      apiFetch<GoogleStatus>("/integrations/google/status"),
      apiFetch<GoogleSetup>("/integrations/google/setup"),
      apiFetch<GoogleCalendar[]>("/integrations/google/calendars"),
      apiFetch<CalendarSource[]>("/integrations/ics"),
      apiFetch<SyncRun[]>("/integrations/sync-runs"),
    ]);
    setGoogle(g);
    setSetup(configuration);
    setGoogleCalendars(calendars);
    setSources(s);
    setRuns(r);
  }

  useEffect(() => {
    load().catch((err: Error) => setFeedback(err.message));
  }, []);

  useEffect(() => {
    const result = params.get("google");
    if (!result) return;
    const messages: Record<string, string> = {
      connected: "Google Calendar conectado e sincronizado.",
      sync_error: "Google autorizou a conexão, mas a sincronização inicial falhou.",
      error: "Não foi possível conectar ao Google. Confira a autorização e tente novamente.",
      expired: "A tentativa de conexão expirou. Clique em Conectar Google para começar de novo.",
      denied: "O Google não concedeu acesso. Confira se a conta tem permissão no projeto.",
      no_refresh_token: "O Google não autorizou a sincronização em segundo plano. Tente conectar novamente e confirme o acesso.",
    };
    setFeedback(messages[result] || null);
    const nextParams = new URLSearchParams(params);
    nextParams.delete("google");
    setParams(nextParams, { replace: true });
  }, [params, setParams]);

  async function connectGoogle() {
    try {
      const res = await apiFetch<{ auth_url: string }>("/integrations/google/connect", { method: "POST" });
      window.location.href = res.auth_url;
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Erro ao iniciar OAuth.");
    }
  }

  async function copyRedirectUri() {
    if (!setup) return;
    try {
      await navigator.clipboard.writeText(setup.redirect_uri);
      setCopyMessage("Endereço copiado.");
    } catch {
      setCopyMessage("Selecione o endereço para copiar manualmente.");
    }
  }

  async function disconnectGoogle() {
    try {
      await apiFetch("/integrations/google/disconnect", { method: "POST" });
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Não foi possível desconectar o Google.");
    }
  }

  async function runGoogleSync(simulateFailure = false) {
    setBusy(true);
    setFeedback(null);
    try {
      const run = await apiFetch<SyncRun>(
        `/integrations/google/sync?simulate_failure=${simulateFailure}`,
        { method: "POST" }
      );
      setFeedback(run.error_summary || `Google sincronizado (+${run.items_created} / ~${run.items_updated} / -${run.items_deleted}).`);
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Erro ao sincronizar com o Google.");
    } finally {
      setBusy(false);
    }
  }

  async function addGoogleCalendar(e: FormEvent) {
    e.preventDefault();
    if (!calendarId.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiFetch("/integrations/google/calendars", {
        method: "POST",
        body: JSON.stringify({ calendar_id: calendarId.trim() }),
      });
      setCalendarId("");
      await runGoogleSync();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Erro ao adicionar calendário.");
    } finally {
      setBusy(false);
    }
  }

  async function removeGoogleCalendar(id: string) {
    try {
      await apiFetch(`/integrations/google/calendars/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Erro ao remover calendário.");
    }
  }

  async function handleAddIcsUrl(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      const run = await apiFetch<SyncRun>("/integrations/ics/url", {
        method: "POST",
        body: JSON.stringify({ name: icsName, url: icsUrl }),
      });
      setIcsName("");
      setIcsUrl("");
      setFeedback(run.error_summary || `Calendário importado. Novos eventos: ${run.items_created}.`);
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Erro ao cadastrar ICS.");
    }
  }

  async function handleUploadIcs(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append("name", file.name);
    form.append("file", file);
    setFeedback(null);
    try {
      const run = await apiFetch<SyncRun>("/integrations/ics/upload", {
        method: "POST",
        body: form,
      });
      setFeedback(run.error_summary || `Arquivo importado. Novos eventos: ${run.items_created}.`);
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Falha no upload .ics.");
    } finally {
      e.target.value = "";
    }
  }

  async function deleteSource(id: string) {
    try {
      await apiFetch(`/integrations/ics/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Não foi possível remover o calendário.");
    }
  }

  return (
    <div className="space-y-5">
      <header className="page-header">
        <h1 className="page-heading">Integrações</h1>
      </header>

      {feedback && (
        <div className="notice" role="status">
          {feedback}
        </div>
      )}

      {/* Bloco Google Calendar */}
      <section className="panel p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="section-title"><span className="section-icon"><CalendarDays size={18} aria-hidden="true" /></span>Google Calendar</h2>
            <p className="text-xs text-muted mt-1">
              <strong className="text-ink">{!google ? "Carregando…" : !google.configured ? "Configuração pendente" : google.connection_status === "connected"
                ? "Conectado" : google.connection_status === "needs_reauth" ? "Reconexão necessária" : "Desconectado"}</strong>
              {google?.last_synced_at ? ` · Última sincronização: ${formatDateTime(google.last_synced_at)}` : ""}
            </p>
            {google?.last_error && (
              <p className="text-xs text-danger mt-1">{google.last_error}</p>
            )}
            {setup?.managed && google?.configured === false && (
              <p className="text-sm text-muted mt-1">A conexão com o Google Calendar aguarda a configuração do aplicativo no Google.</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {google?.connection_status === "connected" ? (
              <button
                onClick={disconnectGoogle}
                className="px-3 py-2 border border-line text-xs text-danger hover:bg-danger/5"
              >
                Desconectar
              </button>
            ) : google?.configured && (
              <button
                onClick={connectGoogle}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-accent text-surface text-xs font-medium"
              >
                <Link2 className="w-3.5 h-3.5" />
                {google?.connection_status === "needs_reauth" ? "Reconectar Google" : "Conectar Google"}
              </button>
            )}
            <button
              onClick={() => runGoogleSync(false)}
              disabled={busy || !google?.configured || google.connection_status !== "connected"}
              className="button"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
              Sincronizar agora
            </button>
          </div>
        </div>
        {setup && !setup.managed && (
          <details className="rounded-xl border border-line p-4" open={google?.configured === false || undefined}>
            <summary className="cursor-pointer text-sm font-semibold">Configurar o Google Calendar</summary>
            <div className="mt-3 space-y-3 text-sm text-muted">
              {setup.setup_error && <p role="alert" className="notice notice-error">{setup.setup_error}</p>}
              <p>Crie um cliente OAuth do tipo <strong>Aplicativo da Web</strong> e habilite a Google Calendar API no mesmo projeto.</p>
              <div>
                <label htmlFor="google-redirect-uri" className="mb-1.5 block font-semibold text-ink">Endereço de redirecionamento autorizado</label>
                <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                  <input id="google-redirect-uri" className="field font-mono" value={setup.redirect_uri}
                    readOnly onFocus={(event) => event.target.select()} />
                  <button type="button" className="button shrink-0" onClick={copyRedirectUri}><Copy size={16} aria-hidden="true" /> Copiar</button>
                </div>
                {copyMessage && <p aria-live="polite" className="mt-1.5 text-xs">{copyMessage}</p>}
              </div>
              <p>Baixe o JSON do cliente e salve como <code className="break-words text-ink">backend/google-oauth-client.json</code>. Deixe o ID e o segredo vazios no <code>backend/.env</code>, reinicie o UniFlow e clique em <strong>Conectar Google</strong>. Se você trocou o cliente OAuth de uma conexão existente, desconecte e conecte novamente a mesma conta Google.</p>
              <p><strong>Modo pessoal</strong> é para a conta que criou o projeto. Para compartilhar uma instalação em modo de teste, adicione os e-mails Google dos convidados como usuários de teste no projeto externo. Essas autorizações para o Calendar expiram em sete dias.</p>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                <a className="inline-flex items-center gap-1 font-semibold text-accent hover:underline" href="https://console.cloud.google.com/auth/overview/personal" target="_blank" rel="noreferrer">Configuração pessoal <ExternalLink size={14} aria-hidden="true" /></a>
                <a className="inline-flex items-center gap-1 font-semibold text-accent hover:underline" href="https://support.google.com/cloud/answer/15549945" target="_blank" rel="noreferrer">Regras de acesso do Google <ExternalLink size={14} aria-hidden="true" /></a>
              </div>
            </div>
          </details>
        )}
        {google?.connection_status === "connected" && (
          <div className="space-y-3 border-t border-line pt-4">
            <p className="text-sm text-muted">
              O calendário principal recebe os eventos do UniFlow. Adicione outros calendários para importar os eventos deles.
            </p>
            <form onSubmit={addGoogleCalendar} className="flex flex-wrap gap-2 items-end">
              <label className="flex-1 min-w-56 text-xs text-muted">
                <RequiredLabel>ID de outro calendário</RequiredLabel>
                <input
                  type="text"
                  required
                  maxLength={255}
                  value={calendarId}
                  onChange={(e) => setCalendarId(e.target.value)}
                  className="block w-full mt-1 px-3 py-2 bg-paper border border-line text-sm"
                />
              </label>
              <button type="submit" disabled={busy} className="px-3 py-2 border border-line text-xs hover:border-accent">
                Adicionar calendário
              </button>
            </form>
            <p className="text-xs text-muted">
              No Google Calendar, abra as configurações do calendário e copie o ID em “Integrar agenda”.
            </p>
            {googleCalendars.map((calendar) => (
              <div key={calendar.id} className="flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0 break-all">
                  {calendar.calendar_id}
                  {calendar.last_error && <p className="text-danger mt-1">{calendar.last_error}</p>}
                </div>
                <button
                  onClick={() => removeGoogleCalendar(calendar.id)}
                  className="text-muted hover:text-danger p-1"
                  aria-label={`Remover calendário ${calendar.calendar_id}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Bloco ICS */}
      <section className="panel space-y-5 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="section-title">
              <span className="section-icon"><CalendarRange size={18} aria-hidden="true" /></span>Calendários acadêmicos
            </h2>
            <p className="text-xs text-muted mt-1">
              Importe por link HTTPS ou arquivo .ics. Os eventos importados ficam disponíveis para consulta.
            </p>
          </div>
          <label className="button cursor-pointer self-start focus-within:outline focus-within:outline-2 focus-within:outline-accent">
            <Upload className="w-3.5 h-3.5" />
            Importar arquivo .ics
            <input type="file" accept=".ics,text/calendar" onChange={handleUploadIcs} className="sr-only" />
          </label>
        </div>

        <form onSubmit={handleAddIcsUrl} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <label className="form-label md:col-span-4">
            <RequiredLabel>Nome da fonte</RequiredLabel>
            <input className="field" type="text" required value={icsName} onChange={(e) => setIcsName(e.target.value)}
              placeholder="Ex.: Calendário UniSenac" />
          </label>
          <label className="form-label md:col-span-6">
            <RequiredLabel>Link do calendário</RequiredLabel>
            <input className="field" type="url" required value={icsUrl} onChange={(e) => setIcsUrl(e.target.value)}
              placeholder="https://instituicao.edu.br/calendario.ics" />
          </label>
          <button
            type="submit"
            className="md:col-span-2 px-4 py-2 bg-accent text-surface text-xs font-medium"
          >
            Adicionar URL
          </button>
        </form>

        {sources.length > 0 && (
          <div className="divide-y divide-line border-t border-line">
            {sources.map((src) => (
              <div key={src.id} className="py-3 flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium">{src.name}</p>
                  <p className="text-xs text-muted">
                    Tipo: {src.source_type} · Última leitura: {formatDateTime(src.last_fetched_at)}
                    {src.last_error ? ` · Erro: ${src.last_error}` : ""}
                  </p>
                </div>
                <button
                  onClick={() => deleteSource(src.id)}
                  className="text-muted hover:text-danger p-1"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Histórico Sync Runs */}
      <details className="panel p-4 sm:p-6">
        <summary className="cursor-pointer font-semibold">Histórico e diagnóstico</summary>
        <button type="button" onClick={() => runGoogleSync(true)} disabled={busy} className="button my-3">
          <AlertTriangle size={15} /> Simular falha
        </button>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line text-muted uppercase tracking-wider">
              <tr>
                <th className="py-3 px-4">Provedor</th>
                <th className="py-3 px-4">Gatilho</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Alterações</th>
                <th className="py-3 px-4">Início</th>
                <th className="py-3 px-4">Detalhe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 px-4 text-muted">
                    Nenhuma execução registrada ainda.
                  </td>
                </tr>
              ) : (
                runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4 font-medium uppercase">{r.provider}</td>
                    <td className="py-3 px-4 text-muted">{r.trigger}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`font-medium ${
                          r.status === "completed"
                            ? "text-success"
                            : r.status === "failed"
                            ? "text-danger"
                            : "text-accent"
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-muted">
                      +{r.items_created} / ~{r.items_updated} / -{r.items_deleted}
                    </td>
                    <td className="py-3 px-4 text-muted">{formatDateTime(r.started_at)}</td>
                    <td className="py-3 px-4 text-muted max-w-xs truncate">
                      {r.error_summary || "OK"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
