import { formatDateTime } from "../lib/api";

export function ReminderTiming({ target, zone, minutes, id }: {
  target: Date;
  zone: string;
  minutes: number | null;
  id: string;
}) {
  if (!Number.isFinite(target.getTime())) return null;

  const now = Date.now();
  const times = (minutes === null ? [1440, 120] : [minutes])
    .map((offset) => new Date(target.getTime() - offset * 60_000));
  const upcoming = times.filter((time) => time.getTime() >= now);
  const message = target.getTime() < now
    ? "O horário informado já passou."
    : upcoming.length
      ? `Horário${upcoming.length > 1 ? "s" : ""} previsto${upcoming.length > 1 ? "s" : ""}: ${upcoming.map((time) => formatDateTime(time.toISOString(), zone)).join(" e ")}.`
      : "O horário previsto já passou. O lembrete pode aparecer na próxima verificação.";

  return <span id={id} className="text-xs font-normal text-muted" aria-live="polite">{message}</span>;
}
