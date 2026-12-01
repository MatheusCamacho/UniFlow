import { FormEvent, useEffect, useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { apiFetch, formatDateTime } from "../../lib/api";
import { Subject, Task } from "../../types";

const priorities: Record<Task["priority"], string> = { low: "Baixa", normal: "Normal", high: "Alta", urgent: "Urgente" };

export function TasksPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [title, setTitle] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [priority, setPriority] = useState<Task["priority"]>("normal");
  const [dueAt, setDueAt] = useState("");
  const [syncGoogle, setSyncGoogle] = useState(true);
  const [filterStatus, setFilterStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function load() {
    const query = filterStatus ? `?status_filter=${filterStatus}` : "";
    const [t, s] = await Promise.all([
      apiFetch<Task[]>(`/tasks${query}`),
      apiFetch<Subject[]>("/subjects"),
    ]);
    setTasks(t);
    setSubjects(s);
  }

  useEffect(() => {
    load().catch((err: Error) => setError(err.message));
  }, [filterStatus]);

  async function update(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível atualizar as tarefas.");
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (title.trim().length < 2) { setError("Digite um título com pelo menos dois caracteres."); return; }
    setSaving(true);
    await update(async () => {
      await apiFetch("/tasks", {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          subject_id: subjectId || null,
          priority,
          due_at: dueAt ? new Date(dueAt).toISOString() : null,
          sync_due_to_google: syncGoogle,
        }),
      });
      setTitle("");
      setDueAt("");
    });
    setSaving(false);
  }

  async function toggleDone(task: Task) {
    const nextStatus = task.status === "completed" ? "pending" : "completed";
    await update(() => apiFetch(`/tasks/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: nextStatus }),
    }));
  }

  async function handleDelete(id: string) {
    await update(() => apiFetch(`/tasks/${id}`, { method: "DELETE" }));
  }

  return (
    <div className="space-y-8">
      <header className="pb-5 border-b border-line flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="page-heading">Tarefas</h1>
        </div>
        <select
          aria-label="Filtrar tarefas por estado"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
          className="px-3 py-2 bg-surface border border-line text-sm"
        >
          <option value="">Todos os estados</option>
          <option value="pending">Pendentes</option>
          <option value="in_progress">Em andamento</option>
          <option value="completed">Concluídas</option>
        </select>
      </header>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <form onSubmit={handleCreate} className="panel p-5 space-y-4">
        <h2 className="section-heading">Nova tarefa</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-[1.4fr_1fr_115px_1.1fr] gap-3">
          <input
            type="text"
            required
            maxLength={200}
            aria-label="Título da tarefa"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Ex.: Entregar documentação da API REST"
            className="field"
          />
          <select
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            className="field"
            aria-label="Disciplina da tarefa"
          >
            <option value="">Disciplina (opcional)</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as Task["priority"])}
            className="field"
            aria-label="Prioridade da tarefa"
          >
            <option value="low">Baixa</option>
            <option value="normal">Normal</option>
            <option value="high">Alta</option>
            <option value="urgent">Urgente</option>
          </select>
          <input
            type="datetime-local"
            value={dueAt}
            onChange={(e) => setDueAt(e.target.value)}
            className="field"
            aria-label="Prazo da tarefa"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-muted cursor-pointer">
            <input
              type="checkbox"
              checked={syncGoogle}
              onChange={(e) => setSyncGoogle(e.target.checked)}
              className="accent-accent"
            />
            Enviar prazo ao Google Calendar
          </label>
          <button
            type="submit"
            disabled={saving}
            className="button button-primary"
          >
            <Plus className="w-4 h-4" />
            {saving ? "Salvando…" : "Adicionar tarefa"}
          </button>
        </div>
      </form>

      <div className="panel divide-y divide-line">
        {tasks.length === 0 ? (
          <p className="p-6 text-sm text-muted">Nenhuma tarefa encontrada.</p>
        ) : (
          tasks.map((task) => (
            <div key={task.id} className="p-4 flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3">
                <button
                  onClick={() => toggleDone(task)}
                  aria-label="Alternar conclusão"
                  aria-pressed={task.status === "completed"}
                  className={`mt-0.5 w-5 h-5 border flex items-center justify-center shrink-0 ${
                    task.status === "completed"
                      ? "bg-success border-success text-surface"
                      : "border-muted/50 hover:border-accent"
                  }`}
                >
                  {task.status === "completed" && <Check className="w-3.5 h-3.5" />}
                </button>
                <div className="min-w-0">
                  <p
                    className={`break-words text-sm font-medium ${
                      task.status === "completed" ? "line-through text-muted" : "text-ink"
                    }`}
                  >
                    {task.title}
                  </p>
                  <p className="text-xs text-muted mt-0.5">
                    {task.subject?.name || "Geral"} · {priorities[task.priority]} · {formatDateTime(task.due_at)}
                    {task.sync_due_to_google && task.due_at ? " · Google Calendar" : ""}
                  </p>
                </div>
              </div>
              <button
                onClick={() => handleDelete(task.id)}
                className="icon-button hover:text-danger"
                title="Excluir tarefa"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
