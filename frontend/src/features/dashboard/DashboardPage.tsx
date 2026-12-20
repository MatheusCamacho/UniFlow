import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Bell, CalendarDays, Plus, RefreshCw } from "lucide-react";
import { apiFetch, formatDateTime } from "../../lib/api";
import { effortLabel, instant, subjectLabel, wallTime } from "../../lib/planning";
import { DashboardData, SyncRun, Task, User } from "../../types";

const priorities: Record<Task["priority"], string> = { low: "Baixa", normal: "Normal", high: "Alta", urgent: "Urgente" };

function TaskList({ tasks, zone, empty }: { tasks: Task[]; zone: string; empty: string }) {
  if (!tasks.length) return <p className="rounded-lg bg-paper p-3 text-sm text-muted">{empty}</p>;
  return <ul className="divide-y divide-line">
    {tasks.map((task) => <li key={task.id}>
      <Link className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-3 text-sm hover:text-accent" to={`/tasks?task=${task.id}`}>
        <div className="min-w-0" style={task.subject ? { borderInlineStart: `3px solid ${task.subject.color}`, paddingInlineStart: 8 } : undefined}>
          <p className="break-words font-semibold">{task.title}</p>
          <p className="text-xs text-muted">{[task.subject && subjectLabel(task.subject), priorities[task.priority],
            task.estimated_minutes && effortLabel(task.estimated_minutes)].filter(Boolean).join(" · ")}</p>
        </div>
        <span className="text-xs text-muted">{formatDateTime(task.due_at, zone)}</span>
      </Link>
    </li>)}
  </ul>;
}

export function DashboardPage({ user, onNoticesChanged }: { user: User; onNoticesChanged: () => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState("");

  async function load() {
    setData(await apiFetch<DashboardData>("/dashboard"));
  }

  useEffect(() => { load().catch((err: Error) => setNotice(err.message)); }, []);

  async function refresh() {
    setSyncing(true);
    setNotice("");
    try {
      const [deadlines, calendar] = await Promise.all([
        apiFetch<SyncRun>("/integrations/deadlines/check", { method: "POST" }).then((run) => {
          onNoticesChanged();
          return run;
        }),
        data?.google_status.connection_status === "connected"
          ? apiFetch<SyncRun>("/integrations/google/sync", { method: "POST" })
          : Promise.resolve(null),
      ]);
      await load();
      setNotice(calendar?.error_summary || deadlines.error_summary || "Resumo atualizado.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Erro ao atualizar o resumo.");
    } finally {
      setSyncing(false);
    }
  }

  const today = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long", day: "numeric", month: "long", timeZone: user.timezone,
  }).format(new Date());
  const day = wallTime(new Date(), user.timezone).slice(0, 10);
  const firstName = user.display_name.trim().split(/\s+/)[0];
  const taskEffort = data?.today_tasks.reduce((total, task) => total + (task.estimated_minutes ?? 0), 0) ?? 0;
  const unestimated = data?.today_tasks.filter((task) => task.estimated_minutes === null).length ?? 0;
  const next = data?.next_event;
  const nextDay = next?.all_day ? next.start_date : next?.start_at ? wallTime(instant(next.start_at), user.timezone).slice(0, 10) : null;

  return <div className="space-y-5">
    <header className="dashboard-hero flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="text-sm font-medium text-[#e5dbff] first-letter:uppercase">{today}</p>
        <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Olá, {firstName}</h1>
        {data && <p className="mt-2 text-sm text-[#e5dbff]">
          {data.today_events.length} {data.today_events.length === 1 ? "compromisso" : "compromissos"} e {data.today_tasks.length} {data.today_tasks.length === 1 ? "entrega" : "entregas"} pela frente hoje
        </p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Link className="button !border-white/30 !bg-white/10 !text-white hover:!bg-white/20" to="/tasks?new=1"><Plus size={17} />Anotar tarefa</Link>
        <button className="button !border-white/30 !bg-white/10 !text-white hover:!bg-white/20" onClick={refresh} disabled={syncing}>
          <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />{syncing ? "Atualizando…" : "Atualizar"}
        </button>
      </div>
    </header>
    {notice && <p role="status" className="notice">{notice}</p>}
    {!data ? (!notice && <p className="text-sm text-muted">Carregando resumo…</p>) : <>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <section className="panel p-4 sm:p-5">
          <h2 className="section-heading">Entregas de hoje</h2>
          {taskEffort > 0 && <p className="my-2 text-xs text-muted">{effortLabel(taskEffort)} de esforço estimado{unestimated ? ` · ${unestimated} sem estimativa` : ""}</p>}
          <div className="mt-3"><TaskList tasks={data.today_tasks} zone={user.timezone} empty="Nenhum prazo restante hoje." /></div>
        </section>
        <section className="panel p-4 sm:p-5">
          <h2 className="section-heading">Próximo compromisso</h2>
          {next ? <Link to={`/calendar?event=${next.id}`} className="mt-3 block rounded-lg bg-accent-soft p-3 hover:text-accent">
            <p className="break-words font-bold">{next.title}</p>
            <p className="mt-1 text-sm">{[next.all_day && nextDay ? new Intl.DateTimeFormat("pt-BR", {
              dateStyle: "short", timeZone: "UTC",
            }).format(new Date(nextDay + "T00:00Z")) + " · Dia inteiro" : formatDateTime(next.start_at, user.timezone),
            next.subject && subjectLabel(next.subject), next.location].filter(Boolean).join(" · ")}</p>
          </Link> : <p className="mt-3 rounded-lg bg-paper p-3 text-sm text-muted">Nenhum compromisso futuro com data marcada.</p>}
          <Link to="/calendar?view=week" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">Planejar a semana <ArrowUpRight size={15} /></Link>
        </section>
        <section className="panel p-4 sm:p-5">
          <h2 className="section-heading">Próximas entregas</h2>
          <div className="mt-3"><TaskList tasks={data.upcoming_tasks} zone={user.timezone} empty="Nenhum prazo após hoje." /></div>
        </section>
        <section className="panel p-4 sm:p-5">
          <h2 className="section-heading">Agenda de hoje</h2>
          {data.today_events.length ? <ul className="mt-2 divide-y divide-line">
            {data.today_events.map((event) => <li key={event.id}>
              <Link className="flex gap-3 py-3 hover:text-accent" to={`/calendar?event=${event.id}`}>
                <span className="w-20 shrink-0 text-xs font-semibold text-accent">{event.all_day ? "Dia inteiro" : event.start_at ? wallTime(instant(event.start_at), user.timezone).slice(11) : "Sem hora"}</span>
                <span className="min-w-0 break-words text-sm font-semibold">{event.title}
                  <span className="mt-1 block text-xs font-normal text-muted">{[event.subject && subjectLabel(event.subject), event.location].filter(Boolean).join(" · ")}</span>
                </span>
              </Link>
            </li>)}
          </ul> : <p className="mt-3 flex items-center gap-2 rounded-lg bg-paper p-3 text-sm text-muted"><CalendarDays size={17} />Nenhum compromisso hoje.</p>}
          <Link to={`/calendar?day=${day}`} className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">Abrir agenda <ArrowUpRight size={15} /></Link>
        </section>
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <section className="panel p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="section-heading">Atrasadas ({data.overdue_count})</h2>
            {data.overdue_count > 3 && <Link className="text-sm font-semibold text-accent hover:underline" to="/tasks?status=overdue">Ver todas</Link>}
          </div>
          <div className="mt-3"><TaskList tasks={data.overdue_tasks.slice(0, 3)} zone={user.timezone} empty="Nenhuma tarefa atrasada." /></div>
        </section>
        <section className="panel space-y-3 p-4 sm:p-5">
          <h2 className="section-heading">Últimos 7 dias</h2>
          <p className="text-sm">{data.weekly_completed} {data.weekly_completed === 1 ? "tarefa concluída" : "tarefas concluídas"} · {data.weekly_rescheduled} {data.weekly_rescheduled === 1 ? "prazo remarcado" : "prazos remarcados"}</p>
          <div className="flex flex-wrap gap-2">
            <Link to="/history" className="button">Abrir histórico</Link>
            <Link to="/notifications" className="button"><Bell size={16} />{data.unread_notifications ? `${data.unread_notifications} avisos novos` : "Avisos"}</Link>
          </div>
        </section>
      </div>
    </>}
  </div>;
}
