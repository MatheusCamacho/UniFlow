import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, CalendarDays, CheckCircle2, CircleAlert, ListTodo, RefreshCw } from "lucide-react";
import { AndroidDownload } from "../../components/AndroidDownload";
import { apiFetch, formatDateTime } from "../../lib/api";
import { DashboardData, SyncRun, Task, User } from "../../types";

const priorities: Record<Task["priority"], string> = { low: "Baixa", normal: "Normal", high: "Alta", urgent: "Urgente" };
const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function DashboardPage({ user }: { user: User }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);

  async function load() {
    setData(await apiFetch<DashboardData>("/dashboard"));
  }

  useEffect(() => {
    load().catch((err: Error) => setNotice({ message: err.message, error: true }));
  }, []);

  async function refresh() {
    setSyncing(true);
    setNotice(null);
    try {
      const [deadlines, calendar] = await Promise.all([
        apiFetch<SyncRun>("/integrations/deadlines/check", { method: "POST" }),
        data?.google_status.connection_status === "connected"
          ? apiFetch<SyncRun>("/integrations/google/sync", { method: "POST" })
          : Promise.resolve(null),
      ]);
      await load();
      const error = calendar?.error_summary || deadlines.error_summary;
      setNotice({ message: error || (calendar ? "Agenda e prazos atualizados." : "Prazos atualizados."), error: !!error });
    } catch (err) {
      setNotice({ message: err instanceof Error ? err.message : "Erro ao atualizar o resumo.", error: true });
    } finally {
      setSyncing(false);
    }
  }

  const today = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long", day: "numeric", month: "long", timeZone: user.timezone,
  }).format(new Date());
  const firstName = user.display_name.trim().split(/\s+/)[0];
  const tasks = data ? [...data.overdue_tasks, ...data.upcoming_tasks].slice(0, 8) : [];
  const connected = data?.google_status.connection_status === "connected";

  return (
    <div className="space-y-5">
      <header className="dashboard-hero flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="text-sm font-medium text-[#e5dbff] first-letter:uppercase">{today}</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Olá, {firstName}</h1>
          {data && <p className="mt-2 text-sm text-[#e5dbff]">
            {data.today_events.length === 1 ? "1 compromisso hoje" : `${data.today_events.length} compromissos hoje`}
            {" · "}
            {data.weekly_pending === 1 ? "1 tarefa pendente" : `${data.weekly_pending} tarefas pendentes`}
          </p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AndroidDownload className="inline-flex items-center gap-1.5 rounded-lg px-2 py-2 text-sm font-semibold text-white hover:bg-white/10" />
          <button className="button !border-white/30 !bg-white/10 !text-white hover:!bg-white/20" onClick={refresh} disabled={syncing}>
            <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />{syncing ? "Atualizando…" : "Atualizar"}
          </button>
        </div>
      </header>

      {notice && <p role="status" className={`notice ${notice.error ? "notice-error" : ""}`}>{notice.message}</p>}
      {!data ? (!notice && <p className="text-sm text-muted">Carregando resumo…</p>) : (
        <>
          <section aria-label="Resumo de tarefas" className="grid grid-cols-3 gap-2.5 sm:gap-4">
            {[
              { label: "Pendentes", value: data.weekly_pending, icon: ListTodo, colors: "" },
              { label: "Atrasadas", value: data.overdue_count, icon: CircleAlert, colors: "bg-rose-50 text-danger" },
              { label: "Concluídas (7 dias)", value: data.weekly_completed, icon: CheckCircle2, colors: "bg-emerald-50 text-success" },
            ].map(({ label, value, icon: Icon, colors }) => (
              <Link key={label} to="/tasks" className="panel flex min-w-0 flex-col items-start gap-2 p-3 hover:border-accent sm:flex-row sm:items-center sm:gap-3 sm:p-4">
                <span className={`stat-icon ${colors}`}><Icon size={19} /></span>
                <div className="min-w-0">
                  <p className="text-xl font-bold tabular-nums">{value}</p>
                  <p className="break-words text-xs text-muted sm:text-sm">{label}</p>
                </div>
              </Link>
            ))}
          </section>

          <div className="grid items-start gap-5 xl:grid-cols-[1.15fr_1fr]">
            <section className="panel min-w-0 p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="section-heading">Próximos prazos</h2>
                <Link to="/tasks" className="inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">Ver tarefas <ArrowUpRight size={15} /></Link>
              </div>
              {tasks.length === 0 ? <p className="rounded-xl bg-paper p-4 text-sm text-muted">Nenhuma tarefa pendente.</p> : (
                <ul className="divide-y divide-line">
                  {tasks.map((task) => {
                    const overdue = data.overdue_tasks.some((item) => item.id === task.id);
                    return <li key={task.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-3 text-sm">
                      <div className="min-w-0">
                        <p className="break-words font-semibold">{task.title}</p>
                        <p className="mt-1 text-xs text-muted">{task.subject?.name || "Sem disciplina"} · {priorities[task.priority]}</p>
                      </div>
                      <span className={`text-xs ${overdue ? "font-semibold text-danger" : "text-muted"}`}>{overdue ? "Atrasada · " : ""}{formatDateTime(task.due_at)}</span>
                    </li>;
                  })}
                </ul>
              )}
            </section>

            <section className="panel min-w-0 p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="section-heading">Agenda de hoje</h2>
                <Link to="/calendar" className="inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">Abrir agenda <ArrowUpRight size={15} /></Link>
              </div>
              {data.today_events.length === 0 ? (
                <p className="flex items-center gap-2 rounded-xl bg-paper p-4 text-sm text-muted"><CalendarDays size={17} /> Nenhum compromisso para hoje.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {data.today_events.map((event) => <li key={event.id} className="flex items-start gap-3 py-3">
                    <span className="w-[72px] shrink-0 rounded-lg bg-accent-soft px-1.5 py-1 text-center text-xs font-semibold text-accent">
                      {event.all_day ? "Dia inteiro" : event.start_at ? time.format(new Date(event.start_at)) : "Sem hora"}
                    </span>
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold">{event.title}</p>
                      {event.location && <p className="mt-1 break-words text-xs text-muted">{event.location}</p>}
                    </div>
                  </li>)}
                </ul>
              )}
              <Link to="/integrations" className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-muted hover:text-accent">
                <span className={`h-2 w-2 rounded-full ${connected ? "bg-success" : "bg-muted"}`} /> Google Calendar {connected ? "conectado" : "desconectado"}
              </Link>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
