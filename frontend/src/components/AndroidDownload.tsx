import { Download } from "lucide-react";

const apkFilename = "UniFlow-1.0.0.apk";

export function AndroidDownload({ className = "button" }: { className?: string }) {
  return (
    <a href={`/downloads/${apkFilename}`} download={apkFilename} className={className}>
      <Download size={16} aria-hidden="true" /> Baixar APK para Android
    </a>
  );
}
