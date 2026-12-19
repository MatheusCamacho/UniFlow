import { FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { AndroidDownload } from "../../components/AndroidDownload";
import { apiFetch } from "../../lib/api";
import type { AndroidRelease } from "../../lib/androidRelease";
import { User } from "../../types";

export function AccountPage({ user, onSaved, onDeleted, androidDownload }: {
  user: User; onSaved: (user: User) => void; onDeleted: () => void; androidDownload: AndroidRelease | null;
}) {
  const [displayName, setDisplayName] = useState(user.display_name);
  const [timezone, setTimezone] = useState(user.timezone);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const updated = await apiFetch<User>("/auth/me", {
        method: "PATCH",
        body: JSON.stringify({ display_name: displayName, timezone }),
      });
      onSaved(updated);
      setDisplayName(updated.display_name);
      setNotice({ message: "Configurações salvas.", error: false });
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : "Falha ao salvar as configurações.", error: true });
    } finally {
      setSaving(false);
    }
  }

  async function removeAccount(e: FormEvent) {
    e.preventDefault();
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch("/auth/me", { method: "DELETE", body: JSON.stringify({ confirmation }) });
      onDeleted();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Falha ao excluir a conta.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="max-w-xl space-y-5">
      <h1 className="page-heading">Minha conta</h1>
      <form className="panel space-y-4 p-5 sm:p-6" onSubmit={save}>
        <label className="block text-sm font-semibold">Nome
          <input className="field mt-1.5" value={displayName} onChange={(e) => setDisplayName(e.target.value)}
            required minLength={2} maxLength={120} autoComplete="name" />
        </label>
        <label className="block text-sm font-semibold">E-mail
          <input className="field mt-1.5" value={user.email} type="email" readOnly />
        </label>
        <label className="block text-sm font-semibold">Fuso horário
          <input className="field mt-1.5" value={timezone} onChange={(e) => setTimezone(e.target.value)}
            required maxLength={64} list="timezones" />
        </label>
        <datalist id="timezones">
          {Array.from(new Set([user.timezone, "America/Sao_Paulo", "America/Manaus", "America/Recife", "America/Rio_Branco", "Europe/Lisbon", "UTC"]))
            .map((value) => <option key={value} value={value} />)}
        </datalist>
        {notice && <p role={notice.error ? "alert" : "status"} className={`notice ${notice.error ? "notice-error" : ""}`}>{notice.message}</p>}
        <button type="submit" disabled={saving} className="button button-primary">{saving ? "Salvando…" : "Salvar configurações"}</button>
      </form>
      <Link to="/integrations" className="button">Gerenciar Google Calendar e outras integrações</Link>
      <details className="panel p-5">
        <summary className="cursor-pointer font-semibold text-danger">Excluir conta</summary>
        <form className="mt-3 space-y-3" onSubmit={removeAccount}>
          <p className="text-sm text-muted">Esta ação apaga seus dados do UniFlow. Os eventos já enviados ao Google permanecem no Google Calendar.</p>
          <label className="block text-sm font-semibold">Digite EXCLUIR para confirmar
            <input className="field mt-1.5" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="off" />
          </label>
          {deleteError && <p role="alert" className="notice notice-error">{deleteError}</p>}
          <button type="submit" className="button text-danger" disabled={confirmation !== "EXCLUIR" || deleting}>
            {deleting ? "Excluindo…" : "Excluir minha conta"}
          </button>
        </form>
      </details>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a href="/privacidade" className="text-xs text-muted hover:underline">Privacidade</a>
        <AndroidDownload release={androidDownload} />
      </div>
    </section>
  );
}
