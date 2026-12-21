import { FormEvent, useEffect, useRef, useState } from "react";
import { Archive, BookOpen, Pencil, Plus, RotateCcw, Search } from "lucide-react";
import { apiFetch } from "../../lib/api";
import { matches, subjectLabel } from "../../lib/planning";
import { Subject } from "../../types";

const empty = { name: "", institution: "", professor: "", term: "", code: "", description: "", color: "#365D73" };
const fields = [
  ["name", "Nome da disciplina", 160], ["institution", "Instituição ou curso", 120], ["term", "Semestre", 80],
  ["professor", "Docente", 120], ["code", "Código ou turma", 40],
] as const;

export function SubjectsPage() {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const editor = useRef<HTMLFormElement>(null);

  async function load() {
    setSubjects(await apiFetch<Subject[]>("/subjects?include_archived=true"));
  }

  useEffect(() => { load().catch((err: Error) => setError(err.message)); }, []);

  async function perform(action: () => Promise<unknown>, message: string, onSaved?: () => void) {
    setError("");
    setNotice("");
    setSaving(true);
    try {
      await action();
      setNotice(message);
      onSaved?.();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar a disciplina.");
    } finally {
      setSaving(false);
    }
  }

  function reset() {
    setEditing(null);
    setForm(empty);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const payload = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim() || null]));
    await perform(() => apiFetch(editing ? `/subjects/${editing}` : "/subjects", {
      method: editing ? "PATCH" : "POST", body: JSON.stringify(payload),
    }), editing ? "Disciplina atualizada." : "Disciplina criada.", reset);
  }

  function open(subject: Subject) {
    setForm({
      name: subject.name, institution: subject.institution ?? "", term: subject.term ?? "", professor: subject.professor ?? "",
      code: subject.code ?? "", description: subject.description ?? "", color: subject.color,
    });
    setEditing(subject.id);
    editor.current?.scrollIntoView({ block: "start" });
    editor.current?.querySelector("input")?.focus({ preventScroll: true });
  }

  const visible = subjects.filter((subject) => subject.is_archived === archived &&
    matches(query, subjectLabel(subject), subject.professor, subject.description));

  return (
    <div className="space-y-5">
      <header className="page-header"><h1 className="page-heading">Disciplinas</h1></header>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      <form ref={editor} onSubmit={save} className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title"><span className="section-icon"><BookOpen size={18} aria-hidden="true" /></span>{editing ? "Editar disciplina" : "Nova disciplina"}</h2>
          {editing && <button type="button" className="button" onClick={reset}>Cancelar edição</button>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {fields.map(([key, label, max]) => <label key={key} className="form-label">{label}
            <input className="field" required={key === "name"} minLength={key === "name" ? 2 : undefined} maxLength={max}
              list={key === "institution" ? "institutions" : undefined} value={form[key]}
              onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
          </label>)}
          <datalist id="institutions">{[...new Set(subjects.flatMap((subject) => subject.institution ? [subject.institution] : []))].map((name) =>
            <option key={name} value={name} />)}</datalist>
          <label className="form-label">Cor
            <input type="color" className="field min-h-11" value={form.color} onChange={(event) => setForm({ ...form, color: event.target.value })} />
          </label>
        </div>
        <label className="form-label">Observações
          <textarea className="field" rows={2} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
        </label>
        <button className="button button-primary" disabled={saving}>{editing ? <Pencil size={16} /> : <Plus size={16} />}
          {editing ? "Salvar alterações" : "Criar disciplina"}</button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-52">
          <Search size={17} className="pointer-events-none absolute left-3 top-3.5 text-muted" aria-hidden="true" />
          <input className="field !pl-10" type="search" aria-label="Buscar disciplinas" placeholder="Buscar disciplinas" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="segmented" role="group" aria-label="Estado das disciplinas">
          <button type="button" className="choice" aria-pressed={!archived} onClick={() => setArchived(false)}>Ativas</button>
          <button type="button" className="choice" aria-pressed={archived} onClick={() => setArchived(true)}>Arquivadas</button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {!visible.length && !error && <p className="panel p-5 text-sm text-muted">Nenhuma disciplina encontrada.</p>}
        {visible.map((subject) => <article key={subject.id} className="panel flex items-start justify-between gap-3 p-4">
          <div className="min-w-0 border-s-[3px] ps-3" style={{ borderColor: subject.color }}>
            <h2 className="break-words font-semibold">{subject.name}</h2>
            <p className="text-xs text-muted">{[subject.institution, subject.term, subject.code, subject.professor].filter(Boolean).join(" · ")}</p>
            {subject.description && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted">{subject.description}</p>}
          </div>
          <div className="flex shrink-0 gap-1">
            <button type="button" className="icon-button" onClick={() => open(subject)} aria-label={`Editar ${subject.name}`}><Pencil size={16} /></button>
            <button type="button" className="icon-button" disabled={saving} aria-label={`${archived ? "Restaurar" : "Arquivar"} ${subject.name}`}
              onClick={() => perform(() => apiFetch(`/subjects/${subject.id}`, {
                method: "PATCH", body: JSON.stringify({ is_archived: !archived }),
              }), archived ? "Disciplina restaurada." : "Disciplina arquivada.")}>
              {archived ? <RotateCcw size={16} /> : <Archive size={16} />}
            </button>
          </div>
        </article>)}
      </div>
    </div>
  );
}
