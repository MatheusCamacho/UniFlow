import { Download } from "lucide-react";
import type { AndroidRelease } from "../lib/androidRelease";

export function AndroidDownload({ release }: { release: AndroidRelease | null }) {
  if (!release) return null;

  return (
    <a href={release.url} download={release.filename}
      className="inline-flex w-fit items-center gap-1.5 text-xs text-muted underline-offset-2 hover:text-accent hover:underline">
      <Download size={13} aria-hidden="true" /> APK para Android
    </a>
  );
}

export function AndroidUpdateNotice({ release }: { release: AndroidRelease | null }) {
  if (!release) return null;

  return (
    <p role="status" className="mb-4 text-sm">
      <a href={release.url} download={release.filename}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-paper p-3 hover:border-accent">
        <span className="font-medium">Atualização disponível</span>
        <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
          <Download size={14} aria-hidden="true" /> Baixar versão {release.version}
        </span>
      </a>
    </p>
  );
}
