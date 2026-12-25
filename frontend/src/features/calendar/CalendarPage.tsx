import { FormEvent, Fragment, useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, Lock, MapPin, Pencil, Plus, RefreshCw, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { ReminderTiming } from "../../components/ReminderTiming";
import { RequiredLabel } from "../../components/RequiredLabel";
import { apiFetch, formatDateTime } from "../../lib/api";
import { atWallTime, effortLabel, instant, matches, subjectLabel, useStoredDraft, wallTime } from "../../lib/planning";
import { busyMinutes, dayIntervals, eventConflicts, WeekAgenda } from "./WeekAgenda";
import { CalendarEvent, GoogleStatus, Subject, SyncRun, User } from "../../types";

const eventTypes = {
  class: "Aula", exam: "Prova", assignment: "Trabalho",
  academic: "Acadêmico", personal: "Pessoal", travel: "Deslocamento", other: "Outro",
};
const weekdays = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const durations = [[30, "30 min"], [60, "1 h"], [90, "1 h 30"], [120, "2 h"]] as const;
const fullDate = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long" });
const shortDate = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" });
const monthLabel = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });
const syncLabels = { synced: "Sincronizado", pending: "Pendente", paused: "Pausado" };
const eventSources = { uniflow: "UniFlow", google: "Google Calendar", ics: "Calendário .ics", task: "Tarefas" };

const twoDigits = (value: number) => String(value).padStart(2, "0");
const dayKey = (date: Date) => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
const dateFromKey = (key: string) => new Date(`${key}T12:00:00`);

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
}

function eventDay(event: CalendarEvent, zone: string) {
  return event.all_day ? event.start_date : event.start_at && wallTime(instant(event.start_at), zone).slice(0, 10);
}

function occursOn(event: CalendarEvent, day: string, zone: string) {
  const first = eventDay(event, zone);
  if (!first || first > day) return false;
  if (first === day) return true;
  if (event.all_day) return !!event.end_date && day < event.end_date;
  return !!event.end_at && wallTime(instant(event.end_at), zone) > `${day}T00:00`;
}

function eventTime(event: CalendarEvent, zone: string) {
  if (event.all_day) return "Dia inteiro";
  if (!event.start_at) return "Horário a definir";
  const start = wallTime(instant(event.start_at), zone);
  if (!event.end_at) return start.slice(11);
  const end = wallTime(instant(event.end_at), zone);
  const endLabel = start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) :
    `${shortDate.format(dateFromKey(end.slice(0, 10)))}, ${end.slice(11)}`;
  return `${start.slice(11)} – ${endLabel}`;
}

const scopeLabels = { one: "Esta ocorrência", following: "Esta e as seguintes", all: "Todas as ocorrências" };
type Scope = keyof typeof scopeLabels;

const emptyNotes = { title: "", description: "", location: "" };

function GoogleEventStatus({ event, zone }: { event: CalendarEvent; zone: string }) {
  const sync = event.google_sync;
  if (!sync) return <p className="mt-1 text-xs text-muted">{event.origin === "ics" ? event.source_name || "Calendário importado (.ics)" : "Só no UniFlow"}</p>;
  const calendar = sync.calendar_id === "primary" ? "Calendário principal" : sync.calendar_id;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span className={`rounded-full px-2 py-0.5 font-semibold ${sync.status === "synced" ? "bg-emerald-50 text-success" : "bg-accent-soft text-accent"}`}>
        {syncLabels[sync.status]}
      </span>
      <span className="min-w-0 break-all">Google · {calendar}</span>
      {sync.last_synced_at && <span>Última alteração sincronizada em {formatDateTime(sync.last_synced_at, zone)}</span>}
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
      <legend className="mb-1.5 text-sm font-semibold"><RequiredLabel>{label}</RequiredLabel></legend>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <select className="field" required aria-label={`${label}, hora`} value={hour} onChange={(e) => onChange(`${e.target.value}:${minute}`)}>
          {Array.from({ length: 24 }, (_, i) => <option key={i}>{twoDigits(i)}</option>)}
        </select>
        <span aria-hidden="true" className="text-muted">:</span>
        <select className="field" required aria-label={`${label}, minutos`} value={minute} onChange={(e) => onChange(`${hour}:${e.target.value}`)}>
          {Array.from({ length: 60 }, (_, i) => <option key={i}>{twoDigits(i)}</option>)}
        </select>
      </div>
    </fieldset>
  );
}

export function CalendarPage({ user }: { user: User }) {
  const zone = user.timezone;
  const instantDay = (value: Date) => wallTime(value, zone).slice(0, 10);
  const clock = { format: (date: Date) => wallTime(date, zone).slice(11) };
  const today = instantDay(new Date());
  const [params] = useSearchParams();
  const initialDay = /^\d{4}-\d{2}-\d{2}$/.test(params.get("day") || "") && Number.isFinite(Date.parse(params.get("day")!)) ? params.get("day")! : today;
  const [day, setDay] = useState(initialDay);
  const [month, setMonth] = useState(() => dateFromKey(initialDay));
  const [view, setView] = useState<"day" | "week" | "upcoming" | "past" | "all">(params.get("view") === "week" ? "week" : "day");
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  const [editDay, setEditDay] = useState("");
  const [draft, setDraft] = useStoredDraft(`uniflow:event-draft:${user.id}`, emptyNotes);
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [subjectId, setSubjectId] = useState("");
  const [subjectFilter, setSubjectFilter] = useState("");
  const [institutionFilter, setInstitutionFilter] = useState("");
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [frequency, setFrequency] = useState("");
  const [repeats, setRepeats] = useState(4);
  const [scope, setScope] = useState<Scope>("one");
  const [removing, setRemoving] = useState<CalendarEvent | null>(null);
  const [undo, setUndo] = useState<{ id: string; scope: Scope } | null>(null);
  const [eventType, setEventType] = useState<CalendarEvent["event_type"]>("academic");
  const [start, setStart] = useState("09:00");
  const [duration, setDuration] = useState<number>(60);
  const [reminder, setReminder] = useState(30);
  const [allDay, setAllDay] = useState(false);
  const [lastDay, setLastDay] = useState("");
  const [customEnd, setCustomEnd] = useState(false);
  const [endDay, setEndDay] = useState("");
  const [end, setEnd] = useState("10:00");
  const [location, setLocation] = useState(draft.location);
  const [syncGoogle, setSyncGoogle] = useState(false);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState({ text: "", error: false });
  const titleInput = useRef<HTMLInputElement>(null);
  const focusedEventRow = useRef<HTMLLIElement>(null);
  const loadVersion = useRef(0);

  async function load() {
    const version = ++loadVersion.current;
    void apiFetch<GoogleStatus>("/integrations/google/status")
      .then((status) => { if (version === loadVersion.current) setGoogle(status); })
      .catch(() => {});
    const calendarEvents = await apiFetch<CalendarEvent[]>("/events");
    if (version === loadVersion.current) setEvents(calendarEvents);
    return calendarEvents;
  }

  useEffect(() => {
    apiFetch<Subject[]>("/subjects?include_archived=true").then(setSubjects).catch((err: Error) => setFeedback({ text: err.message, error: true }));
    load().catch((err: Error) => setFeedback({ text: err.message, error: true })).finally(() => setLoading(false));
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load().catch(() => {});
    }, 30_000);
    return () => {
      ++loadVersion.current;
      window.clearInterval(timer);
    };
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
  const startDate = atWallTime(`${formDay}T${start}`, zone);
  const automaticEnd = new Date(startDate.getTime() + duration * 60_000);
  const endDate = customEnd ? atWallTime(`${endDay || formDay}T${end}`, zone) : automaticEnd;
  const conflicts = !allDay && endDate > startDate ? eventConflicts(events, startDate, endDate, editing?.id) : [];
  const editedStatus = editing && (events.find((event) => event.id === editing.id) || editing);

  function resetEditor() {
    setEditing(null);
    setTitle(draft.title);
    setDescription(draft.description);
    setSubjectId("");
    setFrequency("");
    setScope("one");
    setEventType("academic");
    setStart("09:00");
    setDuration(60);
    setReminder(30);
    setAllDay(false);
    setLastDay("");
    setCustomEnd(false);
    setEndDay("");
    setEnd("10:00");
    setLocation(draft.location);
    setSyncGoogle(false);
  }

  function openEditor(event: CalendarEvent) {
    const date = eventDay(event, zone) || day;
    const startTime = event.start_at ? instant(event.start_at) : atWallTime(`${date}T12:00`, zone);
    const endTime = event.end_at ? instant(event.end_at) : new Date(startTime.getTime() + 60 * 60_000);
    const minutes = (endTime.getTime() - startTime.getTime()) / 60_000;
    const preset = durations.find(([value]) => value === minutes);
    setEditing(event);
    setEditDay(date);
    setTitle(event.title);
    setDescription(event.description || "");
    setSubjectId(event.subject_id || "");
    setScope("one");
    setEventType(event.event_type);
    setStart(clock.format(startTime));
    setDuration(preset?.[0] ?? 60);
    setReminder(event.reminder_minutes ?? 30);
    setAllDay(event.all_day);
    setLastDay(event.all_day && event.end_date ? dayKey(addDays(dateFromKey(event.end_date), -1)) : "");
    setCustomEnd(!event.all_day && !preset);
    setEndDay(instantDay(endTime));
    setEnd(clock.format(endTime));
    setLocation(event.location || "");
    setSyncGoogle(event.sync_to_google);
    setFeedback({ text: "", error: false });
    titleInput.current?.scrollIntoView({ block: "center" });
    titleInput.current?.focus({ preventScroll: true });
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
    if (!allDay && (!Number.isFinite(+startDate) || !Number.isFinite(+endDate))) {
      setFeedback({ text: "Escolha um horário válido no fuso da sua conta.", error: true });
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
      return wallTime(instant(previous), zone) === wallTime(current, zone);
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
      const event = await apiFetch<CalendarEvent>(editing ? `/events/${editing.id}?scope=${scope}` : "/events", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({
          title: title.trim(), event_type: eventType, ...schedule,
          location: location.trim() || null, description: description.trim() || null,
          subject_id: subjectId || null, sync_to_google: syncGoogle, timezone: zone,
          ...(!allDay ? { reminder_minutes: reminder } : {}),
          ...(!editing && frequency ? { repeat_every: frequency, repeat_count: repeats } : {}),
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
        setDraft(emptyNotes);
        setTitle("");
        setDescription("");
        setLocation("");
        setFrequency("");
        setSyncGoogle(false);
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
        await load();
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

  async function handleDelete(event: CalendarEvent, deleteScope: Scope) {
    setSaving(true);
    try {
      await apiFetch(`/events/${event.id}?scope=${deleteScope}`, { method: "DELETE" });
      if (editing?.id === event.id || (event.series_id && editing?.series_id === event.series_id)) resetEditor();
      setRemoving(null);
      setUndo({ id: event.id, scope: deleteScope });
      setFeedback({ text: "", error: false });
      await load();
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Não foi possível excluir o evento.", error: true });
    } finally {
      setSaving(false);
    }
  }

  async function assignSubject(event: CalendarEvent, id: string) {
    setSaving(true);
    try {
      await apiFetch(`/events/${event.id}/subject`, { method: "PATCH", body: JSON.stringify({ subject_id: id || null }) });
      await load();
      setFeedback({ text: "Disciplina do evento atualizada.", error: false });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Não foi possível vincular a disciplina.", error: true });
    } finally {
      setSaving(false);
    }
  }

  async function restore() {
    if (!undo) return;
    setSaving(true);
    try {
      await apiFetch(`/events/${undo.id}/restore?scope=${undo.scope}`, { method: "POST" });
      setUndo(null);
      await load();
      setFeedback({ text: "Evento restaurado.", error: false });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Não foi possível restaurar o evento.", error: true });
    } finally {
      setSaving(false);
    }
  }

  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  const offset = (first.getDay() + 6) % 7;
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i - offset));
  const sorted = [...events].sort((a, b) => (eventDay(a, zone) || "").localeCompare(eventDay(b, zone) || "") ||
    (a.start_at || "").localeCompare(b.start_at || ""));
  const filtering = !!(query.trim() || source || subjectFilter || institutionFilter || from || until);
  const filtered = sorted.filter((event) => {
    const date = eventDay(event, zone);
    return (!source || (source.startsWith("ics:") ? event.source_name === source.slice(4) : event.origin === source)) && (!subjectFilter || event.subject_id === subjectFilter)
      && (!institutionFilter || event.subject?.institution === institutionFilter)
      && (!from || (!!date && (date >= from || occursOn(event, from, zone))))
      && (!until || (!!date && date <= until))
      && matches(query, event.title, event.description, event.location, event.source_name, event.subject && subjectLabel(event.subject));
  });
  const forthcoming = (event: CalendarEvent) => event.all_day
    ? !!event.start_date && (event.end_date ? event.end_date > today : event.start_date >= today)
    : !!event.start_at && +instant(event.end_at || event.start_at) >= Date.now();
  const titles = { day: fullDate.format(dateFromKey(day)), week: "Semana", upcoming: "Próximos eventos", past: "Eventos passados", all: "Todos os eventos" };
  const visible = view === "day" ? filtered.filter((event) => occursOn(event, day, zone))
    : view === "upcoming" ? filtered.filter(forthcoming)
    : view === "past" ? filtered.filter((event) => !forthcoming(event)).reverse()
    : [...filtered].reverse();
  const occupied = busyMinutes(dayIntervals(visible, day, zone));
  const focusedEvent = params.get("event");
  const focusedEventVisible = visible.some((event) => event.id === focusedEvent);

  useEffect(() => {
    if (!focusedEvent) return;
    const event = events.find((item) => item.id === focusedEvent);
    const date = event && eventDay(event, zone);
    if (date) selectDay(date);
  }, [focusedEvent, loading]);

  useEffect(() => {
    if (focusedEventVisible) focusedEventRow.current?.scrollIntoView({ block: "center" });
  }, [focusedEvent, focusedEventVisible]);

  function inspectEvent(event: CalendarEvent) {
    const date = eventDay(event, zone);
    if (date) selectDay(date);
    if (!event.is_read_only && !event.linked_task_id) openEditor(event);
  }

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
            titleInput.current?.scrollIntoView({ block: "center" });
            titleInput.current?.focus({ preventScroll: true });
          }}>
            <Plus size={18} /> Novo evento
          </button>
        </div>
      </header>
      <div className="segmented w-fit max-w-full" role="group" aria-label="Exibição de eventos">
        <button type="button" className="choice" aria-pressed={view === "day"} onClick={() => setView("day")}>No dia</button>
        <button type="button" className="choice" aria-pressed={view === "week"} onClick={() => setView("week")}>Semana</button>
        <button type="button" className="choice" aria-pressed={view === "past"} onClick={() => setView("past")}>Passados</button>
        <button type="button" className="choice" aria-pressed={view === "upcoming"} onClick={() => setView("upcoming")}>Próximos</button>
        <button type="button" className="choice" aria-pressed={view === "all"} onClick={() => setView("all")}>Todos</button>
      </div>

      <div className={`grid items-start gap-5 ${view === "week" ? "" : "xl:grid-cols-[minmax(0,1fr)_minmax(320px,370px)]"}`}>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
          {view !== "week" && <section className="panel p-3 sm:p-5" aria-labelledby="calendar-month">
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
                const count = events.filter((event) => occursOn(event, key, zone)).length;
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
          </section>}

          <section className="panel min-w-0 p-4 sm:p-5" aria-labelledby="agenda-heading">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 id="agenda-heading" className="section-heading first-letter:uppercase">{titles[view]}</h2>
            </div>
            <details className="mb-4" open={filtering || undefined}>
              <summary className="filter-trigger w-fit"><SlidersHorizontal size={16} aria-hidden="true" /> Buscar e filtrar
                {filtering && <><span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" /><span className="sr-only">Filtros ativos</span></>}
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <div className="mt-3 grid gap-2">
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
                    {[...new Set(events.flatMap((event) => event.source_name ? [event.source_name] : []))].map((name) =>
                      <option key={name} value={`ics:${name}`}>{name} (.ics)</option>)}
                  </select>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select className="field" aria-label="Disciplina dos eventos" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)}>
                    <option value="">Todas as disciplinas</option>
                    {subjects.map((item) => <option key={item.id} value={item.id}>{subjectLabel(item)}</option>)}
                  </select>
                  <select className="field" aria-label="Instituição dos eventos" value={institutionFilter} onChange={(e) => setInstitutionFilter(e.target.value)}>
                    <option value="">Todas as instituições</option>
                    {[...new Set(subjects.flatMap((item) => item.institution ? [item.institution] : []))].map((name) => <option key={name}>{name}</option>)}
                  </select>
                  <label className="form-label">A partir de<input type="date" className="field" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
                  <label className="form-label">Até<input type="date" className="field" min={from || undefined} value={until} onChange={(e) => setUntil(e.target.value)} /></label>
                </div>
                {filtering && (
                  <div className="flex items-center justify-between gap-3 text-xs text-muted">
                    <span aria-live="polite">{visible.length} {visible.length === 1 ? "resultado" : "resultados"}</span>
                    <button type="button" className="py-2 font-semibold text-accent hover:underline"
                      onClick={() => { setQuery(""); setSource(""); setSubjectFilter(""); setInstitutionFilter(""); setFrom(""); setUntil(""); }}>Limpar filtros</button>
                  </div>
                )}
              </div>
            </details>
            {undo && <p className="notice mb-3 flex flex-wrap items-center gap-3" role="status">
              Evento movido para a lixeira.
              <button type="button" className="font-semibold underline" disabled={saving} onClick={restore}>Desfazer exclusão</button>
            </p>}
            {view === "day" && occupied > 0 && <p className="mb-3 text-xs text-muted">{effortLabel(occupied)} em compromissos com horário</p>}
            {loading ? <p className="text-sm text-muted">Carregando agenda…</p> : view === "week" ? (
              <WeekAgenda day={day} zone={zone} events={filtered} occupancy={events} open={inspectEvent} select={selectDay}
                move={(date) => { setDay(date); setMonth(dateFromKey(date)); }} />
            ) : visible.length === 0 ? (
              <p className="flex items-center gap-2 rounded-xl bg-paper px-3 py-4 text-sm text-muted">
                <CalendarDays size={17} aria-hidden="true" />Nenhum evento nesta exibição.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {visible.map((event, index) => {
                  const date = eventDay(event, zone);
                  const beginsDay = view !== "day" && date && (index === 0 || eventDay(visible[index - 1], zone) !== date);
                  return (
                    <Fragment key={event.id}>
                      {beginsDay && <li className="rounded-lg bg-paper px-3 py-2.5">
                        <h3 className="text-sm font-semibold first-letter:uppercase">{fullDate.format(dateFromKey(date))}</h3>
                      </li>}
                      <li ref={focusedEvent === event.id ? focusedEventRow : undefined}
                      className={`flex items-start justify-between gap-3 py-3 ${focusedEvent === event.id ? "bg-accent-soft" : ""}`}
                      style={event.subject ? { borderInlineStart: `3px solid ${event.subject.color}`, paddingInlineStart: 8 } : undefined}>
                      <div className="min-w-0">
                        {event.is_read_only || event.linked_task_id ? <p className="break-words text-sm font-bold">{event.title}</p> : (
                          <button type="button" className="inline-flex max-w-full items-center gap-2 text-left text-sm font-bold hover:text-accent"
                            onClick={() => openEditor(event)} aria-label={`Editar ${event.title}`} disabled={saving}>
                            <span className="min-w-0 break-words">{event.title}</span><Pencil size={14} className="shrink-0 text-accent" aria-hidden="true" />
                          </button>
                        )}
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          <span className="rounded-md bg-accent-soft px-1.5 py-1 font-semibold text-accent">{eventTime(event, zone)}</span>
                          <span>{event.linked_task_id ? "Prazo de tarefa" : eventTypes[event.event_type]}</span>
                          {event.subject && <span>{subjectLabel(event.subject)}</span>}
                          {event.series_id && <span>Série</span>}
                          {event.location && <span className="inline-flex items-center gap-1"><MapPin size={12} />{event.location}</span>}
                        </p>
                        {event.description && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{event.description}</p>}
                        <GoogleEventStatus event={event} zone={zone} />
                        {event.is_read_only && <details className="mt-2">
                          <summary className="cursor-pointer text-xs font-semibold text-accent">Vincular disciplina</summary>
                          <select className="field mt-1" aria-label={`Disciplina de ${event.title}`} disabled={saving}
                            value={event.subject_id || ""} onChange={(e) => assignSubject(event, e.target.value)}>
                            <option value="">Sem disciplina</option>
                            {subjects.filter((item) => !item.is_archived || item.id === event.subject_id).map((item) =>
                              <option key={item.id} value={item.id}>{subjectLabel(item)}</option>)}
                          </select>
                        </details>}
                        {event.linked_task_id && <Link to={`/tasks?task=${event.linked_task_id}`} className="mt-1.5 inline-block text-xs font-semibold text-accent hover:underline">Editar prazo em Tarefas</Link>}
                      </div>
                      {event.is_read_only ? <span className="p-2 text-muted" title="Somente leitura" aria-label="Somente leitura"><Lock size={16} /></span>
                        : !event.linked_task_id && <button type="button" className="icon-button hover:text-danger" aria-label={`Excluir ${event.title}`}
                            onClick={() => { setRemoving(event); setUndo(null); }}><Trash2 size={16} /></button>}
                    </li>
                    {removing?.id === event.id && <li className="space-y-3 bg-paper p-4" aria-label="Mover evento para a lixeira">
                      <p className="font-semibold">{removing.title}</p>
                      <p className="text-sm text-muted">{removing.sync_to_google ? "A exclusão também será enviada ao Google na próxima sincronização." : "Você pode restaurar o evento no Histórico."}</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="button" onClick={() => setRemoving(null)}>Cancelar</button>
                        {(removing.series_id ? Object.entries(scopeLabels) : [["one", "Mover para a lixeira"]]).map(([key, label]) =>
                          <button type="button" className="button" key={key} disabled={saving} onClick={() => handleDelete(removing, key as Scope)}>{label}</button>)}
                      </div>
                    </li>}
                    </Fragment>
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
          <label className="form-label"><RequiredLabel>Título</RequiredLabel>
            <input ref={titleInput} className="field" type="text" required minLength={2} maxLength={200}
              value={title} onChange={(e) => { setTitle(e.target.value); if (!editing) setDraft({ ...draft, title: e.target.value }); }} placeholder="Ex.: Prova de Redes" />
          </label>
          <div className="grid grid-cols-[1.25fr_1fr] gap-3">
            <label className="form-label"><RequiredLabel>Data</RequiredLabel>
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
              <label className="form-label">Lembrete
                <select className="field" value={reminder} aria-describedby={Number.isFinite(+startDate) ? "event-reminder-timing" : undefined}
                  onChange={(e) => setReminder(Number(e.target.value))}>
                  <option value={0}>No horário do evento</option>
                  <option value={5}>5 min antes</option>
                  <option value={15}>15 min antes</option>
                  <option value={30}>30 min antes</option>
                  <option value={60}>1 h antes</option>
                  <option value={120}>2 h antes</option>
                  <option value={1440}>1 dia antes</option>
                </select>
                <ReminderTiming id="event-reminder-timing" target={startDate} minutes={reminder} zone={zone} />
              </label>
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
                  if (!customEnd) { if (Number.isFinite(+automaticEnd)) { setEndDay(instantDay(automaticEnd)); setEnd(clock.format(automaticEnd)); } }
                  setCustomEnd(!customEnd);
                }}>{customEnd ? "Voltar à duração" : "Definir outro término"}</button>
              {customEnd && (
                <>
                  <label className="form-label"><RequiredLabel>Data do término</RequiredLabel>
                    <input className="field" required type="date" min={formDay} value={endDay || formDay} onChange={(e) => setEndDay(e.target.value)} />
                  </label>
                  <TimeFields label="Término" value={end} onChange={setEnd} />
                </>
              )}
              <p className="flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-sm font-semibold text-accent">
                <Clock3 size={15} aria-hidden="true" />{endDate > startDate
                  ? `${clock.format(startDate)} – ${instantDay(endDate) === formDay ? "" : `${shortDate.format(dateFromKey(instantDay(endDate)))}, `}${clock.format(endDate)}`
                  : "O término precisa ser depois do início."}
              </p>
            </div>
          )}
          <label className="form-label">Local <span className="sr-only">(opcional)</span>
            <input className="field" type="text" maxLength={240} value={location} onChange={(e) => { setLocation(e.target.value); if (!editing) setDraft({ ...draft, location: e.target.value }); }} placeholder="Opcional" />
          </label>
          <label className="form-label">Disciplina
            <select className="field" value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              <option value="">Sem disciplina</option>
              {subjects.filter((item) => !item.is_archived || item.id === subjectId).map((item) => <option key={item.id} value={item.id}>{subjectLabel(item)}</option>)}
            </select>
          </label>
          <label className="form-label">Observações
            <textarea className="field" rows={3} value={description} onChange={(e) => {
              setDescription(e.target.value); if (!editing) setDraft({ ...draft, description: e.target.value });
            }} />
          </label>
          {!editing && <div className="grid gap-2 sm:grid-cols-2">
            <label className="form-label">Repetição
              <select className="field" value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="">Sem repetição</option><option value="daily">Diária</option><option value="weekly">Semanal</option><option value="biweekly">Quinzenal</option>
              </select>
            </label>
            {frequency && <label className="form-label"><RequiredLabel>Ocorrências</RequiredLabel>
              <input type="number" required className="field" min={2} max={104} value={repeats || ""} onChange={(e) => setRepeats(Number(e.target.value))} />
            </label>}
          </div>}
          {editing?.series_id && <label className="form-label">Aplicar a
            <select className="field" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
              {Object.entries(scopeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
          {!!conflicts.length && <p role="status" className="notice">Conflito de horário com {conflicts.slice(0, 3).map((event) => event.title).join(", ")}{conflicts.length > 3 ? ` e mais ${conflicts.length - 3}` : ""}.</p>}
          {editedStatus?.google_sync?.is_linked && <GoogleEventStatus event={editedStatus} zone={zone} />}
          <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="h-4 w-4 accent-accent" checked={syncGoogle} onChange={(e) => setSyncGoogle(e.target.checked)} />
            {editedStatus?.google_sync?.is_linked ? "Sincronizar mudanças com Google Calendar" : "Enviar ao Google Calendar"}
          </label>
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
