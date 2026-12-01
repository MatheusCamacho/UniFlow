import { FormEvent, useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Clock3, Lock, MapPin, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { apiFetch, formatDateTime } from "../../lib/api";
import { CalendarEvent, GoogleStatus, SyncRun } from "../../types";

const eventTypes = {
  class: "Aula", exam: "Prova", assignment: "Trabalho",
  academic: "Acadêmico", personal: "Pessoal", other: "Outro",
};
const weekdays = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const durations = [[30, "30 min"], [60, "1 h"], [90, "1 h 30"], [120, "2 h"]] as const;
const fullDate = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const shortDate = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" });
const historyDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" });
const monthLabel = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });
const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const syncLabels = { synced: "Sincronizado", pending: "Pendente", paused: "Pausado" };
const eventSources = { uniflow: "UniFlow", google: "Google Calendar", ics: "Calendário .ics", task: "Tarefas" };

const twoDigits = (value: number) => String(value).padStart(2, "0");
const dayKey = (date: Date) => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
const dateFromKey = (key: string) => new Date(`${key}T12:00:00`);

function searchable(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
}

function eventDay(event: CalendarEvent) {
  return event.all_day ? event.start_date : event.start_at && dayKey(new Date(event.start_at));
}

function occursOn(event: CalendarEvent, day: string) {
  const first = eventDay(event);
  if (!first || first > day) return false;
  if (first === day) return true;
  if (event.all_day) return !!event.end_date && day < event.end_date;
  return !!event.end_at && new Date(event.end_at) > new Date(`${day}T00:00:00`);
}

function eventTime(event: CalendarEvent) {
  if (event.all_day) return "Dia inteiro";
  if (!event.start_at) return "Horário a definir";
  const start = new Date(event.start_at);
  if (!event.end_at) return clock.format(start);
  const end = new Date(event.end_at);
  const endLabel = dayKey(start) === dayKey(end) ? clock.format(end) : `${shortDate.format(end)}, ${clock.format(end)}`;
  return `${clock.format(start)} – ${endLabel}`;
}

function GoogleEventStatus({ event }: { event: CalendarEvent }) {
  const sync = event.google_sync;
  if (!sync) return <p className="mt-1 text-xs text-muted">{event.origin === "ics" ? "Calendário importado (.ics)" : "Só no UniFlow"}</p>;
  const calendar = sync.calendar_id === "primary" ? "Calendário principal" : sync.calendar_id;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span className={`rounded-full px-2 py-0.5 font-semibold ${sync.status === "synced" ? "bg-emerald-50 text-success" : "bg-accent-soft text-accent"}`}>
        {syncLabels[sync.status]}
      </span>
      <span className="min-w-0 break-all">Google · {calendar}</span>
      {sync.last_synced_at && <span>Última alteração sincronizada em {formatDateTime(sync.last_synced_at)}</span>}
      {sync.connection_status !== "connected" && (
        <Link to="/integrations" className="font-semibold text-accent hover:underline">
          {sync.connection_status === "needs_reauth" ? "Reconectar Google" : "Conexão indisponível"}
        </Link>
      )}
    </div>
  );
}

function TimeFields({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [hour, minute] = value.split(":");
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-sm font-semibold">{label}</legend>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <select className="field" aria-label={`${label}, hora`} value={hour} onChange={(e) => onChange(`${e.target.value}:${minute}`)}>
          {Array.from({ length: 24 }, (_, i) => <option key={i}>{twoDigits(i)}</option>)}
        </select>
        <span aria-hidden="true" className="text-muted">:</span>
        <select className="field" aria-label={`${label}, minutos`} value={minute} onChange={(e) => onChange(`${hour}:${e.target.value}`)}>
          {Array.from({ length: 60 }, (_, i) => <option key={i}>{twoDigits(i)}</option>)}
        </select>
      </div>
    </fieldset>
  );
}

export function CalendarPage() {
  const today = dayKey(new Date());
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(() => new Date());
  const [view, setView] = useState<"day" | "upcoming" | "all">("day");
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<CalendarEvent["origin"] | "">("");
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  const [editDay, setEditDay] = useState("");
  const [title, setTitle] = useState("");
  const [eventType, setEventType] = useState<CalendarEvent["event_type"]>("academic");
  const [start, setStart] = useState("09:00");
  const [duration, setDuration] = useState<number>(60);
  const [allDay, setAllDay] = useState(false);
  const [lastDay, setLastDay] = useState("");
  const [customEnd, setCustomEnd] = useState(false);
  const [endDay, setEndDay] = useState("");
  const [end, setEnd] = useState("10:00");
  const [location, setLocation] = useState("");
  const [syncGoogle, setSyncGoogle] = useState(true);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState({ text: "", error: false });
  const titleInput = useRef<HTMLInputElement>(null);
  const loadVersion = useRef(0);

  async function load() {
    const version = ++loadVersion.current;
    const [calendarEvents, googleStatus] = await Promise.all([
      apiFetch<CalendarEvent[]>("/events"),
      apiFetch<GoogleStatus>("/integrations/google/status"),
    ]);
    if (version === loadVersion.current) {
      setEvents(calendarEvents);
      setGoogle(googleStatus);
    }
    return calendarEvents;
  }

  useEffect(() => {
    load().catch((err: Error) => setFeedback({ text: err.message, error: true })).finally(() => setLoading(false));
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load().catch(() => {});
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function selectDay(value: string) {
    if (!value) return;
    setDay(value);
    setMonth(dateFromKey(value));
    setView("day");
  }

  function changeMonth(delta: number) {
    const next = new Date(month.getFullYear(), month.getMonth() + delta, 1);
    const maxDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(dateFromKey(day).getDate(), maxDay));
    selectDay(dayKey(next));
  }

  const formDay = editing ? editDay : day;
  const startDate = new Date(`${formDay}T${start}`);
  const automaticEnd = new Date(startDate.getTime() + duration * 60_000);
  const endDate = customEnd ? new Date(`${endDay || formDay}T${end}`) : automaticEnd;
  const editedStatus = editing && (events.find((event) => event.id === editing.id) || editing);

  function resetEditor() {
    setEditing(null);
    setTitle("");
    setEventType("academic");
    setStart("09:00");
    setDuration(60);
    setAllDay(false);
    setLastDay("");
    setCustomEnd(false);
    setEndDay("");
    setEnd("10:00");
    setLocation("");
    setSyncGoogle(true);
  }

  function openEditor(event: CalendarEvent) {
    const date = eventDay(event) || day;
    const startTime = event.start_at ? new Date(event.start_at) : new Date(`${date}T09:00`);
    const endTime = event.end_at ? new Date(event.end_at) : new Date(startTime.getTime() + 60 * 60_000);
    const minutes = (endTime.getTime() - startTime.getTime()) / 60_000;
    const preset = durations.find(([value]) => value === minutes);
    setEditing(event);
    setEditDay(date);
    setTitle(event.title);
    setEventType(event.event_type);
    setStart(clock.format(startTime));
    setDuration(preset?.[0] ?? 60);
    setAllDay(event.all_day);
    setLastDay(event.all_day && event.end_date ? dayKey(addDays(dateFromKey(event.end_date), -1)) : "");
    setCustomEnd(!event.all_day && !preset);
    setEndDay(dayKey(endTime));
    setEnd(clock.format(endTime));
    setLocation(event.location || "");
    setSyncGoogle(event.sync_to_google);
    setFeedback({ text: "", error: false });
    titleInput.current?.focus();
  }

  async function syncNow() {
    setSyncing(true);
    setFeedback({ text: "", error: false });
    try {
      const run = await apiFetch<SyncRun>("/integrations/google/sync", { method: "POST" });
      await load();
      setFeedback({
        text: run.error_summary || (run.items_created
          ? `Novos eventos sincronizados: ${run.items_created}.`
          : "Sincronização concluída. Nenhum evento novo."),
        error: !!run.error_summary,
      });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Erro ao sincronizar com o Google.", error: true });
    } finally {
      setSyncing(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (title.trim().length < 2) {
      setFeedback({ text: "Digite um título com pelo menos dois caracteres.", error: true });
      return;
    }
    if (!allDay && !(endDate > startDate)) {
      setFeedback({ text: "O término precisa ser depois do início.", error: true });
      return;
    }
    if (allDay && lastDay && lastDay < formDay) {
      setFeedback({ text: "O último dia precisa ser a partir da data do evento.", error: true });
      return;
    }
    const exclusiveEnd = allDay ? dayKey(addDays(dateFromKey(lastDay || formDay), 1)) : null;
    const matchesTime = (previous: string | null, current: Date) => {
      if (!previous) return false;
      const date = new Date(previous);
      return dayKey(date) === dayKey(current) && clock.format(date) === clock.format(current);
    };
    const scheduleUnchanged = editing && editing.all_day === allDay && (allDay
      ? editing.start_date === formDay && (editing.end_date || dayKey(addDays(dateFromKey(formDay), 1))) === exclusiveEnd
      : matchesTime(editing.start_at, startDate) && matchesTime(editing.end_at, endDate));
    const schedule = scheduleUnchanged ? {} : allDay
      ? { all_day: true, start_date: formDay, end_date: exclusiveEnd }
      : { all_day: false, start_at: startDate.toISOString(), end_at: endDate.toISOString() };
    setSaving(true);
    setFeedback({ text: "", error: false });
    let saved = false;
    try {
      const event = await apiFetch<CalendarEvent>(editing ? `/events/${editing.id}` : "/events", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({
          title: title.trim(), event_type: eventType, ...schedule,
          location: location.trim() || null, sync_to_google: syncGoogle,
        }),
      });
      saved = true;
      loadVersion.current++;
      setEvents((current) => current.some((item) => item.id === event.id)
        ? current.map((item) => item.id === event.id ? event : item)
        : [...current, event]);
      if (editing) {
        setDay(formDay);
        setMonth(dateFromKey(formDay));
        resetEditor();
      } else {
        setTitle("");
        setLocation("");
        setView((current) => current === "all" ? current : "day");
      }
      if (event.google_sync?.status === "pending" && event.google_sync.connection_status === "connected") {
        const run = await apiFetch<SyncRun>("/integrations/google/sync", { method: "POST" });
        const refreshed = (await load()).find((item) => item.id === event.id);
        const synced = refreshed?.google_sync?.status === "synced";
        setFeedback({
          text: synced ? "Evento salvo e sincronizado com o Google."
            : `Evento salvo no UniFlow. Sincronização pendente.${run.error_summary ? ` ${run.error_summary}` : ""}`,
          error: !synced && !!run.error_summary,
        });
      } else {
        setFeedback({
          text: event.google_sync?.status === "pending"
            ? "Evento salvo no UniFlow. Conecte o Google para sincronizar."
            : editing ? "Alterações salvas." : "Evento agendado.",
          error: false,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Ocorreu um erro.";
      setFeedback({ text: saved ? `Evento salvo no UniFlow. ${message}` : `Não foi possível salvar. ${message}`, error: true });
    } finally {
      setSaving(false);
    }
  }

  function changeFormDate(value: string) {
    if (!value) return;
    const shift = (Date.parse(value) - Date.parse(formDay)) / 86_400_000;
    if (lastDay) setLastDay(dayKey(addDays(dateFromKey(lastDay), shift)));
    if (customEnd && endDay) setEndDay(dayKey(addDays(dateFromKey(endDay), shift)));
    if (editing) setEditDay(value);
    else selectDay(value);
  }

  async function handleDelete(event: CalendarEvent) {
    const confirmation = event.sync_to_google
      ? `Excluir “${event.title}”? A exclusão também será sincronizada com o Google.`
      : `Excluir “${event.title}”?`;
    if (!window.confirm(confirmation)) return;
    try {
      await apiFetch(`/events/${event.id}`, { method: "DELETE" });
      loadVersion.current++;
      setEvents((current) => current.filter((item) => item.id !== event.id));
      if (editing?.id === event.id) resetEditor();
      setFeedback({ text: "Evento excluído.", error: false });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Não foi possível excluir o evento.", error: true });
    }
  }

  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  const offset = (first.getDay() + 6) % 7;
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i - offset));
  const sorted = [...events].sort((a, b) => (eventDay(a) || "").localeCompare(eventDay(b) || "") ||
    (a.start_at || "").localeCompare(b.start_at || ""));
  const terms = searchable(query).trim().split(/\s+/).filter(Boolean);
  const filtering = terms.length > 0 || source !== "";
  const agenda = {
    day: {
      title: fullDate.format(dateFromKey(day)),
      empty: "Nenhum evento neste dia.",
      events: () => sorted.filter((event) => occursOn(event, day)),
    },
    upcoming: {
      title: "Próximos eventos",
      empty: "Nenhum evento próximo.",
      events: () => sorted.filter((event) => (eventDay(event) || "") > today || occursOn(event, today)).slice(0, 20),
    },
    all: {
      title: "Todos os eventos",
      empty: filtering ? "Nenhum evento encontrado. Tente outro termo ou origem." : "Nenhum evento na agenda.",
      events: () => sorted.filter((event) => {
        if (source && event.origin !== source) return false;
        if (!terms.length) return true;
        const text = searchable([event.title, event.description, event.location, event.subject?.name].filter(Boolean).join(" "));
        return terms.every((term) => text.includes(term));
      }).reverse(),
    },
  }[view];
  const visible = agenda.events();

  return (
    <div className="space-y-5">
      <header className="page-header">
        <div>
          <h1 className="page-heading">Agenda</h1>
          {google?.connection_status === "connected" && <p className="mt-1 text-sm text-muted">Google Calendar conectado</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {google?.connection_status === "connected" ? (
            <button type="button" className="button" onClick={syncNow} disabled={syncing || saving}>
              <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />
              {syncing ? "Sincronizando…" : "Sincronizar"}
            </button>
          ) : google && <Link to="/integrations" className="button">
            {google.connection_status === "needs_reauth" ? "Reconectar Google" : "Conectar Google"}
          </Link>}
          <button type="button" className="button button-primary" disabled={saving} onClick={() => {
            if (editing) resetEditor();
            titleInput.current?.focus();
          }}>
            <Plus size={18} /> Novo evento
          </button>
        </div>
      </header>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,370px)]">
        <div className="grid min-w-0 gap-5">
          <section className="panel p-3 sm:p-5" aria-labelledby="calendar-month">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 id="calendar-month" className="section-heading first-letter:uppercase">{monthLabel.format(month)}</h2>
              <div className="flex items-center gap-1.5">
                <button type="button" className="icon-button" aria-label="Mês anterior" onClick={() => changeMonth(-1)}><ChevronLeft size={18} /></button>
                <button type="button" className="button min-h-10 px-2.5" onClick={() => selectDay(today)}>Hoje</button>
                <button type="button" className="icon-button" aria-label="Próximo mês" onClick={() => changeMonth(1)}><ChevronRight size={18} /></button>
              </div>
            </div>
            <div className="calendar-grid mb-1.5" aria-hidden="true">
              {weekdays.map((weekday) => <span key={weekday} className="py-1 text-center text-xs font-semibold text-muted">{weekday}</span>)}
            </div>
            <div className="calendar-grid" role="group" aria-label="Dias do mês">
              {days.map((date) => {
                const key = dayKey(date);
                const count = events.filter((event) => occursOn(event, key)).length;
                return (
                  <button type="button" key={key} className="calendar-day" data-other-month={date.getMonth() !== month.getMonth()}
                    aria-pressed={day === key} aria-current={today === key ? "date" : undefined}
                    aria-label={`${fullDate.format(date)}${count ? `, ${count} ${count === 1 ? "evento" : "eventos"}` : ""}`}
                    onClick={() => selectDay(key)}>
                    <span className="day-number">{date.getDate()}</span>
                    <span className="flex h-1.5 gap-0.5" aria-hidden="true">
                      {Array.from({ length: Math.min(count, 3) }, (_, i) => <span key={i} className="day-dot" />)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="panel p-4 sm:p-5" aria-labelledby="agenda-heading">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 id="agenda-heading" className="section-heading first-letter:uppercase">{agenda.title}</h2>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Exibição de eventos">
                <button type="button" className="choice" aria-pressed={view === "day"} onClick={() => setView("day")}>No dia</button>
                <button type="button" className="choice" aria-pressed={view === "upcoming"} onClick={() => setView("upcoming")}>Próximos</button>
                <button type="button" className="choice" aria-pressed={view === "all"} onClick={() => setView("all")}>Todos</button>
              </div>
            </div>
            {view === "all" && (
              <div className="mb-4 grid gap-2">
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(150px,auto)]">
                  <label className="relative min-w-0">
                    <span className="sr-only">Buscar eventos</span>
                    <Search size={17} className="pointer-events-none absolute left-3 top-3.5 text-muted" aria-hidden="true" />
                    <input type="search" className="field !pl-10" placeholder="Buscar eventos"
                      value={query} onChange={(e) => setQuery(e.target.value)} />
                  </label>
                  <select className="field" aria-label="Origem dos eventos" value={source}
                    onChange={(e) => setSource(e.target.value as typeof source)}>
                    <option value="">Todas as origens</option>
                    {Object.entries(eventSources).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                {filtering && (
                  <div className="flex items-center justify-between gap-3 text-xs text-muted">
                    <span aria-live="polite">{visible.length} {visible.length === 1 ? "resultado" : "resultados"}</span>
                    <button type="button" className="py-2 font-semibold text-accent hover:underline"
                      onClick={() => { setQuery(""); setSource(""); }}>Limpar filtros</button>
                  </div>
                )}
              </div>
            )}
            {loading ? <p className="text-sm text-muted">Carregando agenda…</p> : visible.length === 0 ? (
              <p className="flex items-center gap-2 rounded-xl bg-paper px-3 py-4 text-sm text-muted">
                <CalendarDays size={17} aria-hidden="true" />{agenda.empty}
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {visible.map((event) => {
                  const date = eventDay(event);
                  return (
                    <li key={event.id} className="flex items-start justify-between gap-3 py-3">
                      <div className="min-w-0">
                        {event.is_read_only || event.linked_task_id ? <p className="break-words text-sm font-bold">{event.title}</p> : (
                          <button type="button" className="inline-flex max-w-full items-center gap-2 text-left text-sm font-bold hover:text-accent"
                            onClick={() => openEditor(event)} aria-label={`Editar ${event.title}`} disabled={saving}>
                            <span className="min-w-0 break-words">{event.title}</span><Pencil size={14} className="shrink-0 text-accent" aria-hidden="true" />
                          </button>
                        )}
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          {view !== "day" && date && <span>{(view === "all" ? historyDate : shortDate).format(dateFromKey(date))}</span>}
                          <span>{eventTime(event)}</span>
                          <span>{eventTypes[event.event_type]}</span>
                          {event.location && <span className="inline-flex items-center gap-1"><MapPin size={12} />{event.location}</span>}
                        </p>
                        <GoogleEventStatus event={event} />
                        {event.linked_task_id && <Link to="/tasks" className="mt-1.5 inline-block text-xs font-semibold text-accent hover:underline">Editar prazo em Tarefas</Link>}
                      </div>
                      {event.is_read_only ? <span className="p-2 text-muted" title="Somente leitura" aria-label="Somente leitura"><Lock size={16} /></span>
                        : <button type="button" className="icon-button hover:text-danger" aria-label={`Excluir ${event.title}`} onClick={() => handleDelete(event)}><Trash2 size={16} /></button>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <form onSubmit={handleSave} className="panel grid min-w-0 gap-4 p-4 sm:p-5" aria-labelledby="event-editor" aria-busy={saving}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="event-editor" className="section-heading">{editing ? "Editar evento" : "Novo evento"}</h2>
            {editing && <button type="button" className="button" disabled={saving} onClick={() => { resetEditor(); setFeedback({ text: "", error: false }); }}>Cancelar edição</button>}
          </div>
          <label className="form-label">Título
            <input ref={titleInput} className="field" type="text" required minLength={2} maxLength={200}
              value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Prova de Redes" />
          </label>
          <div className="grid grid-cols-[1.25fr_1fr] gap-3">
            <label className="form-label">Data
              <input className="field" type="date" required value={formDay} onChange={(e) => changeFormDate(e.target.value)} />
            </label>
            <label className="form-label">Tipo
              <select className="field" value={eventType} onChange={(e) => setEventType(e.target.value as CalendarEvent["event_type"])}>
                {Object.entries(eventTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="h-4 w-4 accent-accent" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> Dia inteiro
          </label>
          {allDay && <label className="form-label">Último dia
            <input className="field" type="date" min={formDay} value={lastDay || formDay} onChange={(e) => setLastDay(e.target.value)} />
          </label>}
          {!allDay && (
            <div className="grid gap-3.5">
              <TimeFields label="Início" value={start} onChange={setStart} />
              <fieldset>
                <legend className="mb-1.5 text-sm font-semibold">Duração</legend>
                <div className="grid grid-cols-4 gap-1.5">
                  {durations.map(([value, label]) => (
                    <button type="button" key={value} className="choice" aria-pressed={!customEnd && duration === value}
                      onClick={() => { setCustomEnd(false); setDuration(value); }}>{label}</button>
                  ))}
                </div>
              </fieldset>
              <button type="button" className="w-fit text-left text-sm font-semibold text-accent hover:underline"
                aria-expanded={customEnd}
                onClick={() => {
                  if (!customEnd) { setEndDay(dayKey(automaticEnd)); setEnd(clock.format(automaticEnd)); }
                  setCustomEnd(!customEnd);
                }}>{customEnd ? "Voltar à duração" : "Definir outro término"}</button>
              {customEnd && (
                <>
                  <label className="form-label">Data do término
                    <input className="field" required type="date" min={formDay} value={endDay || formDay} onChange={(e) => setEndDay(e.target.value)} />
                  </label>
                  <TimeFields label="Término" value={end} onChange={setEnd} />
                </>
              )}
              <p className="flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-sm font-semibold text-accent">
                <Clock3 size={15} aria-hidden="true" />{endDate > startDate
                  ? `${clock.format(startDate)} – ${dayKey(endDate) === formDay ? "" : `${shortDate.format(endDate)}, `}${clock.format(endDate)}`
                  : "O término precisa ser depois do início."}
              </p>
            </div>
          )}
          <label className="form-label">Local <span className="sr-only">(opcional)</span>
            <input className="field" type="text" maxLength={240} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Opcional" />
          </label>
          {editedStatus?.google_sync?.is_linked && <GoogleEventStatus event={editedStatus} />}
          {(!editedStatus?.google_sync?.is_linked || editedStatus.google_sync.status === "paused") && (
            <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="h-4 w-4 accent-accent" checked={syncGoogle} onChange={(e) => setSyncGoogle(e.target.checked)} />
              {editedStatus?.google_sync?.status === "paused" ? "Retomar sincronização com Google Calendar" : "Enviar ao Google Calendar"}
            </label>
          )}
          <button type="submit" className="button button-primary w-full" disabled={saving || syncing}>
            {editing ? <Pencil size={16} /> : <Plus size={18} />}
            {saving ? "Salvando…" : editing ? "Salvar alterações" : "Agendar evento"}
          </button>
          {(feedback.text || google?.last_error) && <p role="status" className={`notice ${feedback.error || !feedback.text ? "notice-error" : ""}`}>
            {feedback.text || google?.last_error}
          </p>}
        </form>
      </div>
    </div>
  );
}
