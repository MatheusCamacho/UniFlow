import { FormEvent, useEffect, useState } from "react";
import { Archive, Plus } from "lucide-react";
import { apiFetch } from "../../lib/api";
import { Subject } from "../../types";

const PALETTE = ["#365D73", "#52745D", "#8A6B42", "#7C4D59", "#4F5D6B", "#6A5B7B"];

export function SubjectsPage() {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [name, setName] = useState("");
  const [professor, setProfessor] = useState("");
  const [term, setTerm] = useState("");
  const [color, setColor] = useState(PALETTE[0]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function load() {
    setSubjects(await apiFetch<Subject[]>("/subjects"));
  }

  useEffect(() => {
    load().catch((err: Error) => setError(err.message));
  }, []);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) { setError("Digite um nome com pelo menos dois caracteres."); return; }
    setError("");
    setSaving(true);
    try {
      await apiFetch("/subjects", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), professor: professor.trim() || null, term: term.trim() || null, color }),
      });
      setName("");
      setProfessor("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível criar a disciplina.");
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(id: string) {
    setError("");
    try {
      await apiFetch(`/subjects/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível arquivar a disciplina.");
    }
  }

  return (
    <div className="space-y-8">
      <header className="pb-5 border-b border-line">
        <h1 className="page-heading">Disciplinas</h1>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <form onSubmit={handleCreate} className="panel p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <input
            type="text"
            required
            aria-label="Nome da disciplina"
            maxLength={160}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nome da disciplina"
            className="md:col-span-5 px-3 py-2 bg-paper border border-line text-sm"
          />
          <input
            type="text"
            value={professor}
            aria-label="Professor"
            maxLength={120}
            onChange={(e) => setProfessor(e.target.value)}
            placeholder="Professor(a)"
            className="md:col-span-4 px-3 py-2 bg-paper border border-line text-sm"
          />
          <input
            type="text"
            value={term}
            aria-label="Semestre"
            maxLength={80}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Semestre (ex: 2026/2)"
            className="md:col-span-3 px-3 py-2 bg-paper border border-line text-sm"
          />
        </div>
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted">Cor:</span>
            {PALETTE.map((hex, index) => (
              <button
                key={hex}
                type="button"
                aria-label={["Azul", "Verde", "Ocre", "Vinho", "Cinza", "Lilás"][index]}
                aria-pressed={color === hex}
                onClick={() => setColor(hex)}
                style={{ backgroundColor: hex }}
                className={`w-5 h-5 rounded-full ${
                  color === hex ? "ring-2 ring-offset-2 ring-ink" : ""
                }`}
              />
            ))}
          </div>
          <button
            type="submit"
            disabled={saving}
            className="button button-primary"
          >
            <Plus className="w-4 h-4" />
            {saving ? "Salvando…" : "Criar disciplina"}
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {subjects.length === 0 && !error && <p className="panel p-5 text-sm text-muted">Nenhuma disciplina cadastrada.</p>}
        {subjects.map((s) => (
          <div key={s.id} className="bg-surface border border-line p-5 flex justify-between items-start gap-4">
            <div className="flex gap-3">
              <span
                className="w-2.5 h-2.5 rounded-full mt-1.5 shrink-0"
                style={{ backgroundColor: s.color }}
              />
              <div>
                <h2 className="font-editorial text-lg font-semibold leading-snug">{s.name}</h2>
                <p className="text-xs text-muted mt-1">
                  {s.professor || "Docente não informado"} {s.term ? `· ${s.term}` : ""}
                </p>
              </div>
            </div>
            <button
              onClick={() => handleArchive(s.id)}
              title="Arquivar disciplina"
              className="text-muted hover:text-danger p-1"
            >
              <Archive className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
