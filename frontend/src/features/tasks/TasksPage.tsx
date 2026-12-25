import { FormEvent, useEffect, useRef, useState } from "react";
import { Ban, CalendarDays, CalendarOff, Check, ChevronDown, Clock3, MoreHorizontal, Pencil, Plus, Repeat2, RotateCcw, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { ReminderTiming } from "../../components/ReminderTiming";
import { RequiredLabel } from "../../components/RequiredLabel";
import { apiFetch, formatDateTime } from "../../lib/api";
import { addCalendarDays, atWallTime, effortLabel, instant, matches, subjectLabel, useStoredDraft, wallTime } from "../../lib/planning";
import { Subject, Task, User } from "../../types";

const priorities: Record<Task["priority"], string> = { low: "Baixa", normal: "Normal", high: "Alta", urgent: "Urgente" };
const statuses: Record<Task["status"], string> = {
  pending: "Pendente", in_progress: "Em andamento", completed: "Entregue",
  cancelled: "Cancelada", deadline_closed: "Prazo encerrado",
};
const empty = {
  title: "", subject_id: "", description: "", priority: "normal" as Task["priority"], status: "pending" as Task["status"],
  due_at: "", estimated_minutes: "", reminder_minutes: "", sync_due_to_google: false, repeat_daily: false,
};

function isOpen(task: Task) {
  return task.status === "pending" || task.status === "in_progress";
}

function isOverdue(task: Task) {
  return isOpen(task) && !!task.due_at && +instant(task.due_at) < Date.now();
}

function taskStatusLabel(task: Task) {
  if (task.status === "completed" && task.completed_at && task.due_at && instant(task.completed_at) > instant(task.due_at)) {
    return "Entregue com atraso";
  }
  return statuses[task.status];
}

export function TasksPage({ user }: { user: User }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [draft, setDraft] = useStoredDraft(`uniflow:task-draft:${user.id}`, empty);
  const [editing, setEditing] = useState<{ id: string; values: typeof empty } | null>(null);
  const [details, setDetails] = useState(draft.repeat_daily);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [institution, setInstitution] = useState("");
  const [discipline, setDiscipline] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [period, setPeriod] = useState("");
  const [priority, setPriority] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [undo, setUndo] = useState<{ path: string; init: RequestInit } | null>(null);
  const [actionTask, setActionTask] = useState<Task | null>(null);
  const actionDialog = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const form = editing?.values ?? draft;
  const reminderTarget = form.due_at ? atWallTime(form.due_at, user.timezone) : null;
  const filter = params.get("status") ?? "open";
  const focusId = params.get("task");
  const today = wallTime(new Date(), user.timezone).slice(0, 10);

  async function load() {
    const [items, disciplines] = await Promise.all([apiFetch<Task[]>("/tasks"), apiFetch<Subject[]>("/subjects?include_archived=true")]);
    setTasks(items);
    setSubjects(disciplines);
  }

  useEffect(() => {
    load().catch((err: Error) => setError(err.message)).finally(() => setLoading(false));
  }, []);

  function edit(task: Task) {
    setEditing({ id: task.id, values: {
      title: task.title, subject_id: task.subject_id ?? "", description: task.description ?? "", priority: task.priority, status: task.status,
      due_at: task.due_at ? wallTime(instant(task.due_at), user.timezone) : "",
      estimated_minutes: task.estimated_minutes?.toString() ?? "", reminder_minutes: task.reminder_minutes?.toString() ?? "",
      sync_due_to_google: task.sync_due_to_google, repeat_daily: false,
    } });
    setDetails(true);
    formRef.current?.scrollIntoView({ block: "start" });
    titleRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (loading) return;
    const found = tasks.find((task) => task.id === focusId);
    if (found) edit(found);
    else if (focusId) {
      setEditing(null);
      setError("Tarefa indisponível. Se foi excluída, procure na lixeira do Histórico.");
    }
    if (params.get("new")) {
      setEditing(null);
      titleRef.current?.focus();
    }
  }, [focusId, loading, params.get("new")]);

  function patch(values: Partial<typeof empty>) {
    if (editing) setEditing({ ...editing, values: { ...form, ...values } });
    else setDraft({ ...form, ...values });
  }

  async function mutate(action: () => Promise<unknown>, message: string, nextUndo: typeof undo = null, onSaved?: () => void) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await action();
      onSaved?.();
      setUndo(nextUndo);
      setNotice(message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível atualizar as tarefas.");
    } finally {
      setSaving(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const { repeat_daily, ...values } = form;
    if (repeat_daily && !form.due_at) {
      setDetails(true);
      setError("Informe a data e o horário para repetir a tarefa todo dia.");
      return;
    }
    const due = form.due_at ? atWallTime(form.due_at, user.timezone) : null;
    if (due && !Number.isFinite(+due)) {
      setError("Esse horário não existe no fuso da sua conta. Escolha outro horário.");
      return;
    }
    const previous = editing ? tasks.find((task) => task.id === editing.id) : null;
    // Preserve the exact instant when only another field was edited.
    const unchangedDue = previous?.due_at && wallTime(instant(previous.due_at), user.timezone) === form.due_at;
    const payload = {
      ...values, ...(!editing && { repeat_daily }),
      title: form.title.trim(), subject_id: form.subject_id || null, description: form.description.trim() || null,
      due_at: unchangedDue ? previous.due_at : due?.toISOString() ?? null,
      estimated_minutes: form.estimated_minutes ? Number(form.estimated_minutes) : null,
      reminder_minutes: form.reminder_minutes ? Number(form.reminder_minutes) : null,
    };
    await mutate(() => apiFetch(editing ? `/tasks/${editing.id}` : "/tasks", {
      method: editing ? "PATCH" : "POST", body: JSON.stringify(payload),
    }), editing ? "Alterações salvas." : repeat_daily ? "Repetição diária criada." : "Tarefa adicionada.", null, () => {
      if (!editing) setDraft(empty);
      setEditing(null);
      if (focusId || params.get("new")) setParams(filter === "open" ? {} : { status: filter }, { replace: true });
    });
  }

  function changeStatus(task: Task, status: Task["status"], message: string) {
    const path = `/tasks/${task.id}`;
    const resolveOverdue = isOverdue(task) && (status === "completed" || status === "cancelled" || status === "deadline_closed");
    mutate(() => resolveOverdue
      ? apiFetch(`${path}/resolve-overdue`, { method: "POST", body: JSON.stringify({ status, expected_due_at: task.due_at }) })
      : apiFetch(path, { method: "PATCH", body: JSON.stringify({ status }) }), message,
      { path, init: { method: "PATCH", body: JSON.stringify({ status: task.status }) } });
  }

  function complete(task: Task) {
    changeStatus(task, "completed", isOverdue(task) ? "Tarefa registrada como entregue com atraso." : "Tarefa registrada como entregue.");
  }

  function remove(task: Task) {
    mutate(() => apiFetch(`/tasks/${task.id}`, { method: "DELETE" }), "Tarefa movida para a lixeira.",
      { path: `/tasks/${task.id}/restore`, init: { method: "POST" } }, () => {
        if (editing?.id === task.id) setEditing(null);
      });
  }

  function openActions(task: Task) {
    setActionTask(task);
    actionDialog.current?.showModal();
  }

  function runAction(action: () => void) {
    actionDialog.current?.close();
    action();
  }

  function postpone(task: Task) {
    if (!task.due_at) return;
    const local = wallTime(instant(task.due_at), user.timezone);
    const date = addCalendarDays(local.slice(0, 10) < today ? today : local.slice(0, 10), 1);
    const due = atWallTime(date + local.slice(10), user.timezone);
    if (!Number.isFinite(+due)) {
      setError("O mesmo horário não está disponível amanhã no fuso da conta. Edite o prazo para escolher outro.");
      return;
    }
    const path = `/tasks/${task.id}`;
    mutate(() => apiFetch(path, { method: "PATCH", body: JSON.stringify({ due_at: due.toISOString() }) }),
      `Prazo movido para ${formatDateTime(due.toISOString(), user.timezone)}.`,
      { path, init: { method: "PATCH", body: JSON.stringify({ due_at: task.due_at }) } });
  }

  function matchesStatus(task: Task) {
    switch (filter) {
      case "all": return true;
      case "open": return isOpen(task);
      case "overdue": return isOverdue(task);
      case "closed": return task.status === "cancelled" || task.status === "deadline_closed";
      default: return task.status === filter;
    }
  }
  const visible = tasks.filter((task) => {
    const date = task.due_at ? wallTime(instant(task.due_at), user.timezone).slice(0, 10) : "";
    return matchesStatus(task)
      && (!institution || task.subject?.institution === institution)
      && (!discipline || task.subject_id === discipline)
      && (!start || (!!date && date >= start)) && (!end || (!!date && date <= end))
      && (!priority || task.priority === priority)
      && (!period || (period === "today" && date === today) || (period === "week" && date >= today && date <= addCalendarDays(today, 6)) || (period === "none" && !date))
      && matches(query, task.title, task.description, task.subject && subjectLabel(task.subject));
  });

  const advancedCount = [institution, discipline, start, end, period, priority].filter(Boolean).length;

  return (
    <div className="space-y-5">
      <header className="page-header"><h1 className="page-heading">Tarefas</h1><Link className="button" to="/history?view=trash"><Trash2 size={16} aria-hidden="true" />Lixeira</Link></header>
      {error && <p role="alert" className="notice notice-error">{error}</p>}
      {notice && <div role="status" className="notice flex flex-wrap items-center gap-3">{notice}
        {undo && <button type="button" disabled={saving} className="font-bold underline" onClick={() =>
          mutate(() => apiFetch(undo.path, undo.init), "Alteração desfeita.")}>Desfazer</button>}
      </div>}
      <form ref={formRef} onSubmit={save} className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-heading">{editing ? "Editar tarefa" : "Anotar tarefa"}</h2>
          {editing && <button type="button" className="button" onClick={() => {
            setEditing(null);
            if (focusId) setParams(filter === "open" ? {} : { status: filter }, { replace: true });
          }}>Cancelar edição</button>}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="form-label w-full sm:min-w-0 sm:flex-1"><RequiredLabel>Título</RequiredLabel>
            <input ref={titleRef} className="field" required minLength={2} maxLength={200} value={form.title}
              placeholder="Ex.: revisar os exercícios de Redes" onChange={(e) => patch({ title: e.target.value })} />
          </label>
          {!details && !editing && <button className="button button-primary" disabled={saving}><Plus size={17} />Adicionar tarefa</button>}
          <button type="button" className="button" aria-expanded={details || !!editing} hidden={!!editing}
            onClick={() => setDetails(!details)}>{details ? "Recolher detalhes" : "Prazo e repetição"}</button>
        </div>
        {(details || editing) && <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="form-label">{form.repeat_daily ? <RequiredLabel>Primeira data e horário</RequiredLabel> : "Prazo"}
              <input className="field" type="datetime-local" required={form.repeat_daily} value={form.due_at} onChange={(e) => patch({ due_at: e.target.value })} />
            </label>
            {!editing && <label className="form-label">Repetição
              <select className="field" value={form.repeat_daily ? "daily" : "none"} onChange={(e) => patch({ repeat_daily: e.target.value === "daily" })}>
                <option value="none">Sem repetição</option>
                <option value="daily">Todo dia no mesmo horário</option>
              </select>
            </label>}
            <label className="form-label">Disciplina
              <select className="field" value={form.subject_id} onChange={(e) => patch({ subject_id: e.target.value })}>
                <option value="">Sem disciplina</option>
                {subjects.filter((subject) => !subject.is_archived || subject.id === form.subject_id).map((subject) =>
                  <option key={subject.id} value={subject.id}>{subjectLabel(subject)}{subject.is_archived ? " (arquivada)" : ""}</option>)}
              </select>
            </label>
            <label className="form-label">Prioridade
              <select className="field" value={form.priority} onChange={(e) => patch({ priority: e.target.value as Task["priority"] })}>
                {Object.entries(priorities).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
              </select>
            </label>
            <label className="form-label">Esforço estimado (minutos)
              <input type="number" className="field" min={1} max={1440} value={form.estimated_minutes} onChange={(e) => patch({ estimated_minutes: e.target.value })} />
            </label>
            <label className="form-label">Lembrete
              <select className="field" value={form.reminder_minutes}
                aria-describedby={reminderTarget && Number.isFinite(+reminderTarget) ? "task-reminder-timing" : undefined}
                onChange={(e) => patch({ reminder_minutes: e.target.value })}>
                <option value="">Padrão (24 h e 2 h)</option>
                <option value="0">No horário do prazo</option>
                {[[15, "15 min"], [30, "30 min"], [60, "1 h"], [120, "2 h"], [1440, "1 dia"], [2880, "2 dias"], [10080, "1 semana"]].map(([key, label]) =>
                  <option key={key} value={key}>{label}</option>)}
              </select>
              {reminderTarget && <ReminderTiming id="task-reminder-timing" target={reminderTarget} zone={user.timezone}
                minutes={form.reminder_minutes === "" ? null : Number(form.reminder_minutes)} />}
            </label>
            {editing && <label className="form-label">Estado
              <select className="field" value={form.status} onChange={(e) => patch({ status: e.target.value as Task["status"] })}>
                {Object.entries(statuses).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
              </select>
            </label>}
          </div>
          <label className="form-label">Observações
            <textarea className="field" rows={3} value={form.description} onChange={(e) => patch({ description: e.target.value })} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.sync_due_to_google} onChange={(e) => patch({ sync_due_to_google: e.target.checked })} />
              Sincronizar prazo com o Google Calendar
            </label>
            <button className="button button-primary" disabled={saving}>{editing ? "Salvar alterações" : "Adicionar tarefa"}</button>
          </div>
        </>}
      </form>
      <div className="panel space-y-3 p-3 sm:p-4">
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,auto)]">
          <label className="relative min-w-0">
            <Search size={17} className="pointer-events-none absolute left-3 top-3.5 text-muted" aria-hidden="true" />
            <input className="field !pl-10" type="search" aria-label="Buscar tarefas" placeholder="Buscar tarefas" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <select className="field" aria-label="Estado das tarefas" value={filter} onChange={(e) => {
            const next = new URLSearchParams(params);
            next.set("status", e.target.value);
            setParams(next, { replace: true });
          }}>
            <option value="open">Em aberto</option><option value="overdue">Atrasadas</option><option value="completed">Entregues</option>
            <option value="closed">Encerradas</option><option value="all">Todos os estados</option>
          </select>
        </div>
        <details className="group">
          <summary className="filter-trigger w-fit">
            <SlidersHorizontal size={16} aria-hidden="true" /> Filtros{advancedCount > 0 && ` (${advancedCount})`}
            <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="form-label">Instituição
              <select className="field" aria-label="Instituição das tarefas" value={institution} onChange={(e) => setInstitution(e.target.value)}>
                <option value="">Todas as instituições</option>
                {[...new Set(subjects.flatMap((subject) => subject.institution ? [subject.institution] : []))].map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="form-label">Disciplina
              <select className="field" value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
                <option value="">Todas</option>
                {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subjectLabel(subject)}</option>)}
              </select>
            </label>
            <label className="form-label">Prioridade
              <select className="field" aria-label="Prioridade das tarefas" value={priority} onChange={(e) => setPriority(e.target.value)}>
                <option value="">Todas as prioridades</option>
                {Object.entries(priorities).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="form-label">Período
              <select className="field" aria-label="Período das tarefas" value={period} onChange={(e) => setPeriod(e.target.value)}>
                <option value="">Qualquer prazo</option><option value="today">Hoje</option><option value="week">Próximos 7 dias</option><option value="none">Sem prazo</option>
              </select>
            </label>
            <label className="form-label">A partir de<input className="field" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
            <label className="form-label">Até<input className="field" type="date" min={start || undefined} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          {!!advancedCount && <button type="button" className="quiet-link mt-2" onClick={() => {
            setInstitution(""); setDiscipline(""); setPriority(""); setPeriod(""); setStart(""); setEnd("");
          }}>Limpar filtros</button>}
        </details>
      </div>
      <section className="panel divide-y divide-line" aria-label="Lista de tarefas">
        {loading ? <p className="p-5 text-sm text-muted">Carregando tarefas…</p> : !visible.length ? <p className="p-5 text-sm text-muted">Nenhuma tarefa com esses filtros.</p> :
          visible.map((task) => <article key={task.id} className="flex min-w-0 items-start gap-3 p-3 sm:p-4">
            <button type="button" disabled={saving} className="icon-button" aria-label={isOpen(task) ? `Concluir ${task.title}` : `Reabrir ${task.title}`}
              onClick={() => isOpen(task) ? complete(task) : changeStatus(task, "pending", "Tarefa reaberta.")}>
              {isOpen(task) || task.status === "completed" ? <Check size={18} className={task.status === "completed" ? "text-success" : "text-muted"} /> : <RotateCcw size={17} />}
            </button>
            <div className="min-w-0 flex-1">
              <button type="button" onClick={() => edit(task)} aria-label={`Editar ${task.title}`}
                className="min-h-8 max-w-full break-words text-left font-bold hover:text-accent">{task.title}</button>
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs">
                <span className={`rounded-full px-2 py-1 font-semibold ${isOverdue(task) ? "bg-rose-50 text-danger" : task.status === "completed" ? "bg-emerald-50 text-success" : "bg-paper text-muted"}`}>
                  {isOverdue(task) ? "Atrasada" : taskStatusLabel(task)}
                </span>
                {task.due_at && <span className="inline-flex items-center gap-1 font-semibold text-ink"><CalendarDays size={14} aria-hidden="true" />{formatDateTime(task.due_at, user.timezone)}</span>}
                {task.repeat_daily && <span className="inline-flex items-center gap-1 font-semibold text-accent"><Repeat2 size={14} aria-hidden="true" />Todo dia</span>}
              </div>
              <p className="mt-2 break-words text-xs text-muted" style={task.subject ? { borderInlineStart: `3px solid ${task.subject.color}`, paddingInlineStart: 7 } : undefined}>
                {[task.subject ? subjectLabel(task.subject) : "Sem disciplina", priorities[task.priority],
                  task.estimated_minutes && effortLabel(task.estimated_minutes), task.due_at && task.sync_due_to_google && "Google Calendar"].filter(Boolean).join(" · ")}
              </p>
              {task.description && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted">{task.description}</p>}
            </div>
            <button type="button" className="icon-button" disabled={saving} aria-haspopup="dialog"
              aria-label={`Mais ações para ${task.title}`} onClick={() => openActions(task)}><MoreHorizontal size={21} aria-hidden="true" /></button>
          </article>)}
      </section>
      {createPortal(<dialog ref={actionDialog} aria-labelledby="task-actions-title" className="fixed-dialog text-ink"
        onClose={() => setActionTask(null)}>
        <header className="flex items-start justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0">
            <h2 id="task-actions-title" className="break-words text-xl font-bold">{actionTask?.title}</h2>
            {actionTask && <p className="mt-1 text-sm text-muted">
              {isOverdue(actionTask) ? "Atrasada" : taskStatusLabel(actionTask)}
              {actionTask.due_at && ` · ${formatDateTime(actionTask.due_at, user.timezone)}`}
            </p>}
          </div>
          <button type="button" className="icon-button" autoFocus aria-label="Fechar" onClick={() => actionDialog.current?.close()}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        {actionTask && <div className="mt-4 grid gap-2">
          {isOpen(actionTask) ? <>
            <button type="button" className="button justify-start bg-accent-soft text-accent" onClick={() => runAction(() => complete(actionTask))}>
              <Check size={17} aria-hidden="true" /> {isOverdue(actionTask) ? "Marcar como entregue com atraso" : "Marcar como entregue"}
            </button>
            {actionTask.status === "pending" && <button type="button" className="button justify-start" onClick={() => runAction(() =>
              changeStatus(actionTask, "in_progress", "Tarefa em andamento."))}><Clock3 size={17} aria-hidden="true" /> Marcar em andamento</button>}
            {isOverdue(actionTask) && <button type="button" className="button justify-start" onClick={() => runAction(() =>
              changeStatus(actionTask, "deadline_closed", "Prazo encerrado."))}><CalendarOff size={17} aria-hidden="true" /> Encerrar prazo</button>}
            <button type="button" className="button justify-start" onClick={() => runAction(() =>
              changeStatus(actionTask, "cancelled", "Tarefa cancelada."))}><Ban size={17} aria-hidden="true" /> Cancelar tarefa</button>
            {actionTask.due_at && <button type="button" className="button justify-start" onClick={() => runAction(() => postpone(actionTask))}>
              <CalendarDays size={17} aria-hidden="true" /> Adiar 1 dia
            </button>}
          </> : <button type="button" className="button justify-start" onClick={() => runAction(() =>
            changeStatus(actionTask, "pending", "Tarefa reaberta."))}><RotateCcw size={17} aria-hidden="true" /> Reabrir tarefa</button>}
          <button type="button" className="button justify-start" onClick={() => runAction(() => edit(actionTask))}>
            <Pencil size={17} aria-hidden="true" /> Editar tarefa
          </button>
          {actionTask.repeat_daily && <button type="button" className="button justify-start" onClick={() => runAction(() =>
            mutate(() => apiFetch(`/tasks/${actionTask.id}/stop-repeating`, { method: "POST" }), "Repetição diária encerrada."))}>
            <Repeat2 size={17} aria-hidden="true" /> Parar repetição diária
          </button>}
          <button type="button" className="button justify-start text-danger" onClick={() => runAction(() => remove(actionTask))}>
            <Trash2 size={17} aria-hidden="true" /> Mover para a lixeira
          </button>
        </div>}
      </dialog>, document.body)}
    </div>
  );
}
