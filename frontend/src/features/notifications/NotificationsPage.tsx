import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Bell, Check, ChevronDown, RefreshCw, Settings2 } from "lucide-react";
import { AndroidPushControls } from "../../components/AndroidPushControls";
import { apiFetch, formatDateTime } from "../../lib/api";
import { NotificationItem, SyncRun, User } from "../../types";

export function NotificationsPage({ user, onNoticesChanged }: { user: User; onNoticesChanged: () => void }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const noticeId = params.get("notice");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);

  async function load() {
    setItems(await apiFetch<NotificationItem[]>("/notifications"));
  }

  useEffect(() => {
    load().catch((err: Error) => setFeedback({ message: err.message, error: true })).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!noticeId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(noticeId)) return;
    const request = new AbortController();
    apiFetch<NotificationItem>(`/notifications/${noticeId}/read`, { method: "PATCH", signal: request.signal })
      .then(async (item) => {
        if (request.signal.aborted) return;
        onNoticesChanged();
        if (item.related_event_id) {
          navigate(`/calendar?${new URLSearchParams({ event: item.related_event_id })}`, { replace: true });
        } else if (item.related_task_id) {
          navigate(`/tasks?${new URLSearchParams({ task: item.related_task_id })}`, { replace: true });
        } else {
          await load();
          if (!request.signal.aborted) navigate("/notifications", { replace: true });
        }
      })
      .catch(() => {
        if (!request.signal.aborted) setFeedback({ message: "Não foi possível abrir este aviso.", error: true });
      });
    return () => request.abort();
  }, [noticeId, navigate, onNoticesChanged]);

  async function handleCheckNow() {
    setChecking(true);
    setFeedback(null);
    try {
      const run = await apiFetch<SyncRun>("/integrations/deadlines/check", { method: "POST" });
      onNoticesChanged();
      await load();
      setFeedback({ message: run.error_summary || "Prazos verificados.", error: !!run.error_summary });
    } catch (err) {
      setFeedback({ message: err instanceof Error ? err.message : "Não foi possível verificar os prazos.", error: true });
    } finally {
      setChecking(false);
    }
  }

  async function markRead(id: string) {
    try {
      await apiFetch(`/notifications/${id}/read`, { method: "PATCH" });
      onNoticesChanged();
      await load();
    } catch (err) {
      setFeedback({ message: err instanceof Error ? err.message : "Não foi possível marcar o aviso como lido.", error: true });
    }
  }

  return (
    <div className="space-y-5">
      <header className="page-header">
        <h1 className="page-heading">Avisos</h1>
        <button type="button" onClick={handleCheckNow} disabled={checking} className="button">
          <RefreshCw size={16} className={checking ? "animate-spin" : ""} aria-hidden="true" />
          {checking ? "Verificando…" : "Verificar prazos"}
        </button>
      </header>
      {feedback && <p role={feedback.error ? "alert" : "status"} className={`notice ${feedback.error ? "notice-error" : ""}`}>{feedback.message}</p>}
      <section className="panel overflow-hidden" aria-label="Lista de avisos" aria-busy={loading}>
        {loading ? <p className="p-5 text-sm text-muted" role="status">Carregando avisos…</p> : items.length ? (
          <ul className="divide-y divide-line">
            {items.map((item) => (
              <li key={item.id} className={`flex min-w-0 items-start gap-3 p-3.5 sm:p-4 ${item.read_at ? "" : "bg-[#f8f5ff]"}`}>
                <span className={`section-icon ${item.read_at ? "!bg-paper !text-muted" : ""}`}><Bell size={17} aria-hidden="true" /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h2 className="min-w-0 break-words text-sm font-bold tracking-normal">{item.title}</h2>
                    {!item.read_at && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">Novo</span>}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{item.body}</p>
                  <p className="mt-1.5 text-xs text-muted">
                    {formatDateTime(item.created_at, user.timezone)}
                    {item.webhook_sent ? " · Enviado ao Webhook" : ""}
                  </p>
                  {(!item.read_at || item.related_task_id || item.related_event_id) && <div className="-ml-2 mt-1 flex flex-wrap gap-x-1">
                    {item.related_task_id && <Link className="quiet-link" to={`/tasks?task=${item.related_task_id}`}
                      onClick={() => { if (!item.read_at) void markRead(item.id); }}>Abrir tarefa</Link>}
                    {item.related_event_id && <Link className="quiet-link" to={`/calendar?event=${item.related_event_id}`}
                      onClick={() => { if (!item.read_at) void markRead(item.id); }}>Abrir na agenda</Link>}
                    {!item.read_at && <button type="button" className="quiet-link" onClick={() => markRead(item.id)}><Check size={16} aria-hidden="true" />Marcar como lido</button>}
                  </div>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex items-center gap-3 p-5 text-sm text-muted">
            <span className="section-icon"><Bell size={18} aria-hidden="true" /></span>
            {feedback?.error ? "Nenhum aviso disponível." : "Nenhum aviso por enquanto."}
          </div>
        )}
      </section>
      <details className="group">
        <summary className="filter-trigger w-fit"><Settings2 size={17} aria-hidden="true" /> Configurar lembretes
          <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="mt-3">
          <AndroidPushControls userId={user.id} onTestSent={() => {
            onNoticesChanged();
            void load().catch(() => {});
          }} />
        </div>
      </details>
    </div>
  );
}
