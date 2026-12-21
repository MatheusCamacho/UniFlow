import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { ArrowUpRight, Ban, Bell, CalendarDays, CalendarOff, Check, ChevronRight, CircleAlert, CircleCheck, Clock3, History, Plus, RefreshCw, X } from "lucide-react";
import { ApiError, apiFetch, formatDateTime } from "../../lib/api";
import { effortLabel, instant, subjectLabel, wallTime } from "../../lib/planning";
import { DashboardData, SyncRun, Task, User } from "../../types";

const priorities: Record<Task["priority"], string> = { low: "Baixa", normal: "Normal", high: "Alta", urgent: "Urgente" };
const overdueActions = [
  { status: "completed", label: "Feita com atraso", icon: Check, color: "bg-accent text-white", notice: "Tarefa registrada como feita com atraso." },
  { status: "cancelled", label: "Cancelar tarefa", icon: Ban, color: "bg-rose-50 text-danger", notice: "Tarefa cancelada." },
  { status: "deadline_closed", label: "Prazo encerrado", description: "A entrega já foi fechada.", icon: CalendarOff, color: "bg-accent-soft text-accent", notice: "Tarefa registrada com prazo encerrado." },
] as const;

function TaskList({ tasks, zone, empty, onSelect, disabled }: {
  tasks: Task[]; zone: string; empty: string; onSelect?: (task: Task) => void; disabled?: boolean;
}) {
  if (!tasks.length) return <p className="empty-state">{empty}</p>;
  const rowClass = "flex min-h-12 items-center justify-between gap-3 rounded-lg px-1 py-2.5 text-sm hover:bg-paper hover:text-accent";
  return <ul className="divide-y divide-line">
    {tasks.map((task) => {
      const content = <>
        <span className="min-w-0" style={task.subject ? { borderInlineStart: `3px solid ${task.subject.color}`, paddingInlineStart: 8 } : undefined}>
          <span className="block break-words font-semibold">{task.title}</span>
          <span className="block text-xs text-muted">{[task.subject && subjectLabel(task.subject), priorities[task.priority],
            task.estimated_minutes && effortLabel(task.estimated_minutes)].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-right text-xs font-medium text-muted">
          {formatDateTime(task.due_at, zone)}{onSelect && <ChevronRight size={15} aria-hidden="true" />}
        </span>
      </>;
      return <li key={task.id}>
        {onSelect ? <button type="button" className={`${rowClass} w-full text-left`} aria-haspopup="dialog" disabled={disabled} onClick={() => onSelect(task)}>{content}</button>
          : <Link className={rowClass} to={`/tasks?task=${task.id}`}>{content}</Link>}
      </li>;
    })}
  </ul>;
}

export function DashboardPage({ user, onNoticesChanged }: { user: User; onNoticesChanged: () => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState("");
  const overdueDialog = useRef<HTMLDialogElement>(null);
  const overdueHeading = useRef<HTMLHeadingElement>(null);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState("");

  async function load() {
    setData(await apiFetch<DashboardData>("/dashboard"));
  }

  useEffect(() => { load().catch((err: Error) => setNotice(err.message)); }, []);

  function openOverdueTask(task: Task) {
    setResolutionError("");
    setSelectedTask(task);
    overdueDialog.current?.showModal();
  }

  async function resolveOverdueTask(action: typeof overdueActions[number]) {
    if (!selectedTask?.due_at || resolving) return;
    setResolving(true);
    setResolutionError("");
    try {
      await apiFetch<Task>(`/tasks/${selectedTask.id}/resolve-overdue`, {
        method: "POST",
        body: JSON.stringify({ status: action.status, expected_due_at: selectedTask.due_at }),
      });
      setData((current) => current && {
        ...current,
        overdue_tasks: current.overdue_tasks.filter((task) => task.id !== selectedTask.id),
        overdue_count: Math.max(0, current.overdue_count - 1),
        weekly_completed: current.weekly_completed + Number(action.status === "completed"),
      });
      overdueDialog.current?.close();
      overdueHeading.current?.focus({ preventScroll: true });
      setNotice(action.notice);
      await load().catch(() => {});
    } catch (err) {
      const message = err instanceof Error ? err.message : "Não foi possível salvar a alteração.";
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        overdueDialog.current?.close();
        overdueHeading.current?.focus({ preventScroll: true });
        setNotice(message);
        await load().catch(() => {});
      } else {
        setResolutionError(message);
      }
    } finally {
      setResolving(false);
    }
  }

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
        <Link className="button !border-white !bg-white !text-accent hover:!bg-accent-soft" to="/tasks?new=1"><Plus size={17} />Anotar tarefa</Link>
        <button className="button !border-white/30 !bg-white/10 !text-white hover:!bg-white/20" onClick={refresh} disabled={syncing || resolving}>
          <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />{syncing ? "Atualizando…" : "Atualizar"}
        </button>
      </div>
    </header>
    {notice && <p role="status" className="notice">{notice}</p>}
    {!data ? (!notice && <p className="text-sm text-muted">Carregando resumo…</p>) : <>
      <section className={`panel px-4 py-3 sm:px-5 ${data.overdue_count ? "border-rose-200" : ""}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 ref={overdueHeading} tabIndex={-1} className="section-title">
            <span className={`section-icon ${data.overdue_count ? "!bg-rose-50 !text-danger" : ""}`}>
              {data.overdue_count ? <CircleAlert size={18} aria-hidden="true" /> : <CircleCheck size={18} aria-hidden="true" />}
            </span>
            Atrasadas ({data.overdue_count})
          </h2>
          {data.overdue_count > 3 && <Link className="quiet-link" to="/tasks?status=overdue">Ver todas <ArrowUpRight size={15} aria-hidden="true" /></Link>}
        </div>
        <TaskList tasks={data.overdue_tasks.slice(0, 3)} zone={user.timezone}
          empty="Nenhuma tarefa atrasada." onSelect={openOverdueTask} disabled={syncing || resolving} />
      </section>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-4">
          <section className="panel px-4 py-3 sm:px-5 sm:py-4">
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <h2 className="section-title"><span className="section-icon"><CalendarDays size={18} aria-hidden="true" /></span>Agenda de hoje</h2>
              <Link to={`/calendar?day=${day}`} className="quiet-link">Abrir agenda <ArrowUpRight size={15} aria-hidden="true" /></Link>
            </div>
            {data.today_events.length ? <ul className="mt-2 divide-y divide-line">
              {data.today_events.map((event) => <li key={event.id}>
                <Link className="flex min-h-12 items-center gap-3 rounded-lg px-1 py-2.5 hover:bg-paper hover:text-accent" to={`/calendar?event=${event.id}`}>
                  <span className="w-[4.5rem] shrink-0 rounded-lg bg-accent-soft py-1.5 text-center text-xs font-semibold tabular-nums text-accent">{event.all_day ? "Dia inteiro" : event.start_at ? wallTime(instant(event.start_at), user.timezone).slice(11) : "Sem hora"}</span>
                  <span className="min-w-0 flex-1 break-words text-sm font-semibold">{event.title}
                    {(event.subject || event.location) && <span className="mt-1 block text-xs font-normal text-muted">{[event.subject && subjectLabel(event.subject), event.location].filter(Boolean).join(" · ")}</span>}
                  </span>
                  <ChevronRight size={15} className="shrink-0 text-muted" aria-hidden="true" />
                </Link>
              </li>)}
            </ul> : <p className="empty-state">Nenhum compromisso hoje.</p>}
          </section>
          <section className="panel px-4 py-3 sm:px-5 sm:py-4">
            <h2 className="section-title"><span className="section-icon"><CircleCheck size={18} aria-hidden="true" /></span>Entregas de hoje</h2>
            {taskEffort > 0 && <p className="mt-2 text-xs text-muted">{effortLabel(taskEffort)} de esforço estimado{unestimated ? ` · ${unestimated} sem estimativa` : ""}</p>}
            <TaskList tasks={data.today_tasks} zone={user.timezone} empty="Nenhum prazo restante hoje." />
          </section>
        </div>
        <div className="grid min-w-0 gap-4">
          <section className="panel px-4 py-3 sm:px-5 sm:py-4">
            <h2 className="section-title"><span className="section-icon"><Clock3 size={18} aria-hidden="true" /></span>Próximo compromisso</h2>
            {next ? <Link to={`/calendar?event=${next.id}`} className="mt-3 block rounded-xl bg-accent-soft p-3 hover:text-accent">
              <p className="break-words font-bold">{next.title}</p>
              <p className="mt-1 break-words text-sm text-muted">{[next.all_day && nextDay ? new Intl.DateTimeFormat("pt-BR", {
                dateStyle: "short", timeZone: "UTC",
              }).format(new Date(nextDay + "T00:00Z")) + " · Dia inteiro" : formatDateTime(next.start_at, user.timezone),
              next.subject && subjectLabel(next.subject), next.location].filter(Boolean).join(" · ")}</p>
            </Link> : <p className="empty-state">Nenhum compromisso futuro com data marcada.</p>}
            <Link to="/calendar?view=week" className="quiet-link mt-1">Planejar a semana <ArrowUpRight size={15} aria-hidden="true" /></Link>
          </section>
          <section className="panel px-4 py-3 sm:px-5 sm:py-4">
            <h2 className="section-title"><span className="section-icon"><CalendarDays size={18} aria-hidden="true" /></span>Próximas entregas</h2>
            <TaskList tasks={data.upcoming_tasks} zone={user.timezone} empty="Nenhum prazo após hoje." />
          </section>
        </div>
      </div>
      <section className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <div>
          <h2 className="section-title"><span className="section-icon"><History size={18} aria-hidden="true" /></span>Últimos 7 dias</h2>
          <p className="mt-2 text-sm text-muted">{data.weekly_completed} {data.weekly_completed === 1 ? "tarefa concluída" : "tarefas concluídas"} · {data.weekly_rescheduled} {data.weekly_rescheduled === 1 ? "prazo remarcado" : "prazos remarcados"}</p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Link to="/history" className="quiet-link">Abrir histórico</Link>
          <Link to="/notifications" className="quiet-link"><Bell size={16} aria-hidden="true" />{data.unread_notifications ? `${data.unread_notifications} avisos novos` : "Avisos"}</Link>
        </div>
      </section>
    </>}
    {createPortal(<dialog ref={overdueDialog} aria-labelledby="overdue-task-title" aria-describedby="overdue-task-due"
      className="fixed-dialog text-ink"
      onCancel={(event) => { if (resolving) event.preventDefault(); }}>
      <header className="flex items-start justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0">
          <h2 id="overdue-task-title" className="break-words text-xl font-bold">{selectedTask?.title}</h2>
          <p id="overdue-task-due" className="mt-1 text-sm text-muted">Prazo original · {formatDateTime(selectedTask?.due_at ?? null, user.timezone)}</p>
        </div>
        <button type="button" aria-label="Fechar" autoFocus disabled={resolving}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-paper text-muted hover:bg-accent-soft hover:text-accent disabled:opacity-50"
          onClick={() => overdueDialog.current?.close()}><X size={19} aria-hidden="true" /></button>
      </header>
      <div className="mt-4 grid gap-2" aria-busy={resolving}>
        {overdueActions.map((action) => <button key={action.status} type="button"
          className={`flex min-h-14 items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm font-semibold transition-colors hover:border-accent hover:bg-accent-soft disabled:opacity-50 ${action.status === "completed" ? "border-transparent bg-accent-soft text-accent" : "border-line bg-surface"}`}
          disabled={resolving}
          onClick={() => resolveOverdueTask(action)}>
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${action.color}`}>
            <action.icon size={18} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">{action.label}{"description" in action && <span className="block text-xs font-normal text-muted">{action.description}</span>}</span>
          <ChevronRight size={16} className="shrink-0 text-muted" aria-hidden="true" />
        </button>)}
      </div>
      {resolutionError && <p role="alert" className="notice notice-error mt-3">{resolutionError}</p>}
    </dialog>, document.body)}
  </div>;
}
