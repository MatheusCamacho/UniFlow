import { useEffect, useRef, useState } from "react";
import { CalendarDays, Check, ChevronDown, Download, History, RotateCcw, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { API_URL, apiFetch, formatDateTime } from "../../lib/api";
import { instant, matches, subjectLabel, wallTime } from "../../lib/planning";
import { ActivityEntry, CalendarEvent, Subject, Task, User } from "../../types";

const actions: Record<string, string> = {
  created: "Criação", updated: "Edição", rescheduled: "Prazo adiado ou antecipado",
  completed: "Conclusão", cancelled: "Cancelamento", deadline_closed: "Prazo encerrado",
  deleted: "Movido para a lixeira", restored: "Restauração", archived: "Arquivamento",
};
const kinds = { task: "Tarefa", event: "Evento", subject: "Disciplina" };

export function HistoryPage({ user }: { user: User }) {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "trash" ? "trash" : "activity";
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [trash, setTrash] = useState<{ tasks: Task[]; events: CalendarEvent[] }>({ tasks: [], events: [] });
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [institution, setInstitution] = useState("");
  const [kind, setKind] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadMoreRequest = useRef<AbortController>();

  async function loadTrash(signal?: AbortSignal) {
    const [tasks, events] = await Promise.all([apiFetch<Task[]>("/tasks?deleted=true", { signal }), apiFetch<CalendarEvent[]>("/events?deleted=true", { signal })]);
    if (signal?.aborted) return;
    setTrash({ tasks, events: events.filter((event) => !event.is_read_only && !event.linked_task_id) });
  }

  function loadActivity(signal?: AbortSignal, before?: ActivityEntry) {
    const filters = new URLSearchParams();
    if (start) filters.set("start", start);
    if (end) filters.set("end", end);
    if (before) {
      filters.set("before", before.created_at);
      filters.set("before_id", before.id);
    }
    if (search) filters.set("q", search);
    if (kind) filters.set("kind", kind);
    if (institution) filters.set("institution", institution);
    return apiFetch<ActivityEntry[]>(`/history?${filters}`, { signal });
  }

  useEffect(() => {
    apiFetch<Subject[]>("/subjects?include_archived=true").then(setSubjects).catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    const timeout = window.setTimeout(() => setSearch(query.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [query]);

  useEffect(() => {
    setLoading(true);
    setError("");
    const controller = new AbortController();
    const request = view === "trash" ? loadTrash(controller.signal) : loadActivity(controller.signal).then((items) => {
      if (!controller.signal.aborted) {
        setActivity(items);
        setMore(items.length === 200);
      }
    });
    request.catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => {
      controller.abort();
      loadMoreRequest.current?.abort();
    };
  }, [view, start, end, search, kind, institution]);

  async function next() {
    if (loading) return;
    const request = new AbortController();
    loadMoreRequest.current = request;
    setLoading(true);
    try {
      const items = await loadActivity(request.signal, activity[activity.length - 1]);
      if (!request.signal.aborted) {
        setActivity((current) => [...current, ...items]);
        setMore(items.length === 200);
      }
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : "Não foi possível carregar mais registros.");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  async function restore(type: "tasks" | "events", id: string, series = false) {
    setRestoring(id);
    setError("");
    setNotice("");
    try {
      await apiFetch(`/${type}/${id}/restore${series ? "?scope=all" : ""}`, { method: "POST" });
      setNotice(series ? "Ocorrências da mesma exclusão restauradas." : "Item restaurado.");
      await loadTrash();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível restaurar este item.");
    } finally {
      setRestoring("");
    }
  }

  const rows = [
    ...trash.tasks.map((item) => ({ item, kind: "task" as const, type: "tasks" as const })),
    ...trash.events.map((item) => ({ item, kind: "event" as const, type: "events" as const })),
  ].filter(({ item, kind: type }) => {
    const day = item.deleted_at ? wallTime(instant(item.deleted_at), user.timezone).slice(0, 10) : "";
    return (!kind || type === kind) && (!start || day >= start) && (!end || day <= end)
      && (!institution || item.subject?.institution === institution)
      && matches(query, item.title, item.description, item.subject && subjectLabel(item.subject));
  }).sort((a, b) => (b.item.deleted_at || "").localeCompare(a.item.deleted_at || ""));


  const filterCount = [kind, institution, start, end].filter(Boolean).length;

  return <div className="space-y-5">
    <header className="page-header">
      <h1 className="page-heading">Histórico</h1>
      <details className="group relative ml-auto">
        <summary className="filter-trigger w-fit"><Download size={16} aria-hidden="true" /> Exportar dados
          <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="panel absolute right-0 z-10 mt-2 w-64 max-w-[calc(100vw-2rem)] space-y-3 p-4 shadow-lg">
          <p className="text-sm text-muted">JSON e CSV incluem itens arquivados e excluídos. O arquivo ICS inclui a agenda e as tarefas atuais.</p>
          <div className="flex flex-wrap gap-2">
            {["json", "csv", "ics"].map((format) => <a key={format} className="button" href={`${API_URL}/history/export/${format}`} download>
              <Download size={15} aria-hidden="true" />{format.toUpperCase()}
            </a>)}
          </div>
        </div>
      </details>
    </header>
    <div className="panel space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="segmented" role="group" aria-label="Exibição do histórico">
          <button type="button" className="choice inline-flex items-center gap-2" aria-pressed={view === "activity"} onClick={() => setParams({})}><History size={16} aria-hidden="true" /> Atividade</button>
          <button type="button" className="choice inline-flex items-center gap-2" aria-pressed={view === "trash"} onClick={() => { setKind(""); setParams({ view: "trash" }); }}><Trash2 size={16} aria-hidden="true" /> Lixeira</button>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <Link to="/calendar?view=week" className="quiet-link"><CalendarDays size={16} aria-hidden="true" /> Agenda semanal</Link>
          <Link to="/tasks?status=completed" className="quiet-link"><Check size={16} aria-hidden="true" /> Tarefas concluídas</Link>
        </div>
      </div>
      <label className="relative block min-w-0">
        <Search size={17} className="pointer-events-none absolute left-3 top-3.5 text-muted" aria-hidden="true" />
        <input type="search" className="field !pl-10" aria-label="Buscar no histórico" placeholder="Buscar no histórico" maxLength={200}
          value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <details className="group">
        <summary className="filter-trigger w-fit"><SlidersHorizontal size={16} aria-hidden="true" /> Filtros
          {filterCount > 0 && `(${filterCount})`}
          <ChevronDown size={16} className="group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="form-label">Tipo<select className="field" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Todos</option><option value="task">Tarefas</option><option value="event">Eventos</option>
            {view !== "trash" && <option value="subject">Disciplinas</option>}
          </select></label>
          <label className="form-label">Instituição<select className="field" value={institution} onChange={(e) => setInstitution(e.target.value)}>
            <option value="">Todas</option>
            {[...new Set(subjects.flatMap((subject) => subject.institution ? [subject.institution] : []))].map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <label className="form-label">A partir de<input type="date" className="field" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="form-label">Até<input type="date" className="field" min={start || undefined} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
      </details>
    </div>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    <section className="panel divide-y divide-line" aria-label={view === "trash" ? "Itens excluídos" : "Registros de atividade"}>
      {view === "activity" ? activity.map((item) => <article key={item.id} className="p-4">
        <h2 className="break-words text-sm font-bold">{item.title}</h2>
        <p className="text-xs text-muted">{[kinds[item.kind], item.institution, actions[item.action] ?? item.action, formatDateTime(item.created_at, user.timezone)].filter(Boolean).join(" · ")}</p>
        {item.detail && <p className="mt-1 text-sm">{item.detail}</p>}
        {item.note && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{item.note}</p>}
        {item.action !== "deleted" && item.kind !== "subject" && <Link className="quiet-link -ml-2 mt-1"
          to={item.kind === "task" ? `/tasks?task=${item.item_id}` : `/calendar?event=${item.item_id}`}>Abrir {kinds[item.kind].toLowerCase()}</Link>}
      </article>) : rows.map(({ item, kind: type, type: endpoint }) => <article key={item.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0 flex-1 basis-48">
          <h2 className="break-words text-sm font-bold">{item.title}</h2>
          <p className="text-xs text-muted">{[kinds[type], item.subject && subjectLabel(item.subject), formatDateTime(item.deleted_at, user.timezone)].filter(Boolean).join(" · ")}</p>
          {item.description && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{item.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="button" disabled={!!restoring} onClick={() => restore(endpoint, item.id)}><RotateCcw size={15} />Restaurar</button>
          {"series_id" in item && item.series_id && <button type="button" className="button" disabled={!!restoring}
            onClick={() => restore(endpoint, item.id, true)}>Restaurar exclusão da série</button>}
        </div>
      </article>)}
      {loading && <p className="p-4 text-sm text-muted">Carregando histórico…</p>}
      {!loading && !(view === "trash" ? rows.length : activity.length) && <p className="p-4 text-sm text-muted">Nenhum registro encontrado.</p>}
      {view === "activity" && more && <button type="button" className="button m-4" disabled={loading} onClick={next}>Ver registros anteriores</button>}
    </section>
  </div>;
}
