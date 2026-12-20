import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, Check, RefreshCw } from "lucide-react";
import { AndroidPushControls } from "../../components/AndroidPushControls";
import { apiFetch, formatDateTime } from "../../lib/api";
import { NotificationItem, SyncRun, User } from "../../types";

export function NotificationsPage({ user, onNoticesChanged }: { user: User; onNoticesChanged: () => void }) {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);

  async function load() {
    setItems(await apiFetch<NotificationItem[]>("/notifications"));
  }

  useEffect(() => {
    load().catch((err: Error) => setFeedback({ message: err.message, error: true }));
  }, []);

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
    <div className="space-y-8">
      <header className="pb-5 border-b border-line flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="page-heading">Avisos</h1>
        </div>
        <button
          onClick={handleCheckNow}
          disabled={checking}
          className="button"
        >
          <RefreshCw className={`w-4 h-4 ${checking ? "animate-spin" : ""}`} />
          Verificar prazos
        </button>
      </header>

      <AndroidPushControls userId={user.id} onTestSent={() => {
        onNoticesChanged();
        void load().catch(() => {});
      }} />
      {feedback && <p role="status" className={`notice ${feedback.error ? "notice-error" : ""}`}>{feedback.message}</p>}
      <div className="panel divide-y divide-line">
        {items.length === 0 ? (
          <div className="p-6 text-sm text-muted flex items-center gap-2">
            <Bell className="w-4 h-4" />
            Nenhuma notificação gerada até o momento.
          </div>
        ) : (
          items.map((n) => (
            <div
              key={n.id}
              className={`p-4 flex items-start justify-between gap-4 ${
                n.read_at ? "opacity-65" : ""
              }`}
            >
              <div>
                <p className="text-sm font-medium text-ink">{n.title}</p>
                <p className="text-xs text-muted mt-1">{n.body}</p>
                {n.related_task_id && <Link className="mt-2 inline-block text-xs font-semibold text-accent hover:underline"
                  to={`/tasks?task=${n.related_task_id}`} onClick={() => { if (!n.read_at) void markRead(n.id); }}>Abrir tarefa</Link>}
                {n.related_event_id && <Link className="mt-2 inline-block text-xs font-semibold text-accent hover:underline"
                  to={`/calendar?event=${n.related_event_id}`} onClick={() => { if (!n.read_at) void markRead(n.id); }}>Abrir na agenda</Link>}
                <p className="text-[11px] text-muted mt-1.5">
                  {formatDateTime(n.created_at, user.timezone)}
                  {n.webhook_sent ? " · Enviado ao Webhook" : ""}
                </p>
              </div>
              {!n.read_at && (
                <button
                  onClick={() => markRead(n.id)}
                  className="inline-flex items-center gap-1 text-xs text-accent hover:underline shrink-0"
                >
                  <Check className="w-3.5 h-3.5" /> Marcar lida
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
