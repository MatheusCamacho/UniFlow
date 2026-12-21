import { FormEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, SlidersHorizontal, Trash2, UserRound } from "lucide-react";
import { Link } from "react-router-dom";
import { AndroidDownload } from "../../components/AndroidDownload";
import { apiFetch } from "../../lib/api";
import type { AndroidRelease } from "../../lib/androidRelease";
import { User } from "../../types";
import { AccountEmail } from "./AccountEmail";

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
  const deleteDialog = useRef<HTMLDialogElement>(null);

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
    if (confirmation !== "EXCLUIR" || deleting) return;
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
        <h2 className="section-title"><span className="section-icon"><UserRound size={17} aria-hidden="true" /></span>Perfil</h2>
        <label className="block text-sm font-semibold">Nome
          <input className="field mt-1.5" value={displayName} onChange={(e) => setDisplayName(e.target.value)}
            required minLength={2} maxLength={120} autoComplete="name" />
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
      <AccountEmail key={user.id} user={user} onSaved={onSaved} />
      <Link to="/integrations" className="panel flex min-h-14 items-center gap-3 px-4 py-2 text-sm font-semibold hover:text-accent">
        <span className="section-icon"><SlidersHorizontal size={18} aria-hidden="true" /></span>
        <span className="min-w-0 flex-1">Google Calendar e integrações</span><ArrowUpRight size={17} className="shrink-0 text-accent" aria-hidden="true" />
      </Link>
      <section className="panel border-rose-200 p-5">
        <button type="button" className="button !border-rose-200 !text-danger hover:!bg-rose-50" onClick={() => {
          setConfirmation("");
          setDeleteError("");
          deleteDialog.current?.showModal();
        }}><Trash2 size={17} aria-hidden="true" />Excluir conta</button>
      </section>
      {createPortal(<dialog ref={deleteDialog} aria-labelledby="delete-account-title" aria-describedby="delete-account-copy"
        className="fixed-dialog text-ink"
        onCancel={(event) => { if (deleting) event.preventDefault(); }}>
        <h2 id="delete-account-title" className="section-heading">Tem certeza de que quer excluir a conta?</h2>
        <p id="delete-account-copy" className="mt-2 text-sm text-muted">
          Esta ação é irreversível e apaga seus dados do UniFlow. Os eventos já enviados ao Google permanecem no Google Calendar.
        </p>
        <form className="mt-4 space-y-3" onSubmit={removeAccount}>
          <label className="form-label">Digite EXCLUIR para confirmar
            <input className="field" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="off" />
          </label>
          {deleteError && <p role="alert" className="notice notice-error">{deleteError}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="button" autoFocus disabled={deleting} onClick={() => deleteDialog.current?.close()}>Cancelar</button>
            <button type="submit" className="button !border-rose-200 !text-danger hover:!bg-rose-50" disabled={confirmation !== "EXCLUIR" || deleting}>
              {deleting ? "Excluindo…" : "Excluir minha conta"}
            </button>
          </div>
        </form>
      </dialog>, document.body)}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a href="/privacidade" className="text-xs text-muted hover:underline">Privacidade</a>
        <AndroidDownload release={androidDownload} />
      </div>
    </section>
  );
}
