import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { addCalendarDays, effortLabel, instant, subjectLabel, wallTime } from "../../lib/planning";
import { CalendarEvent } from "../../types";

const hourHeight = 48;
const minuteOfDay = (wall: string) => Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16));
const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "numeric", month: "numeric", timeZone: "UTC" });

export function dayIntervals(events: CalendarEvent[], day: string, zone: string) {
  return events.flatMap((event) => {
    if (event.all_day || event.linked_task_id || !event.start_at || !event.end_at) return [];
    const first = wallTime(instant(event.start_at), zone);
    const last = wallTime(instant(event.end_at), zone);
    const start = first.slice(0, 10) < day ? 0 : minuteOfDay(first);
    const end = last.slice(0, 10) > day ? 1440 : minuteOfDay(last);
    if (first.slice(0, 10) > day || last.slice(0, 10) < day || end <= start) return [];
    return [{ event, start, end }];
  }).sort((a, b) => a.start - b.start || b.end - a.end);
}

export function eventConflicts(events: CalendarEvent[], start: Date, end: Date, excluded?: string) {
  return events.filter((event) => event.id !== excluded && !event.linked_task_id && !event.all_day &&
    event.start_at && event.end_at && +instant(event.start_at) < +end && +instant(event.end_at) > +start);
}

export function busyMinutes(intervals: ReturnType<typeof dayIntervals>) {
  let elapsed = 0;
  let last = 0;
  for (const span of intervals) {
    elapsed += Math.max(0, span.end - Math.max(span.start, last));
    last = Math.max(last, span.end);
  }
  return elapsed;
}

function dayDeadlines(events: CalendarEvent[], date: string, zone: string) {
  return events.filter((event) => event.linked_task_id && event.start_at && wallTime(instant(event.start_at), zone).slice(0, 10) === date);
}

function nextOpenInterval(intervals: ReturnType<typeof dayIntervals>, minimum: number, maximum: number) {
  let marker = minimum;
  for (const interval of intervals) {
    if (interval.end <= marker) continue;
    if (Math.min(interval.start, maximum) - marker >= 45) return [marker, Math.min(interval.start, maximum)];
    marker = Math.max(marker, interval.end);
  }
  return maximum - marker >= 45 ? [marker, maximum] : null;
}

const minuteLabel = (time: number) => [Math.floor(time / 60), time % 60].map((part) => String(part).padStart(2, "0")).join(":");

export function WeekAgenda({ day, zone, events, occupancy, select, open, move }: {
  day: string; zone: string; events: CalendarEvent[]; occupancy: CalendarEvent[]; select: (day: string) => void;
  open: (event: CalendarEvent) => void; move: (day: string) => void;
}) {
  const week = addCalendarDays(day, -((new Date(day + "T00:00Z").getUTCDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, index) => addCalendarDays(week, index));
  const format = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
  const interval = `${format.format(new Date(week + "T00:00Z"))} – ${format.format(new Date(days[6] + "T00:00Z"))}`;
  const columns = days.map((date) => dayIntervals(events, date, zone));
  const spans = columns.flat();
  const startHour = Math.min(7, ...spans.map((span) => Math.floor(span.start / 60)));
  const endHour = Math.max(22, ...spans.map((span) => Math.ceil(span.end / 60)));
  const hours = Array.from({ length: endHour - startHour }, (_, index) => startHour + index);
  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <button type="button" className="icon-button" aria-label="Semana anterior" onClick={() => move(addCalendarDays(day, -7))}><ChevronLeft size={18} /></button>
      <p className="text-center text-sm font-semibold text-ink" aria-live="polite">{interval}</p>
      <button type="button" className="icon-button" aria-label="Próxima semana" onClick={() => move(addCalendarDays(day, 7))}><ChevronRight size={18} /></button>
    </div>
    <div className="overflow-x-auto rounded-lg border border-line" tabIndex={0} aria-label="Grade de horários da semana. Role para ver os outros dias.">
      <div className="grid min-w-[900px] grid-cols-[56px_repeat(7,minmax(0,1fr))]">
        <div aria-hidden="true" className="sticky left-0 z-10 border-b border-line bg-paper" />
        {days.map((date) => {
          const deadlines = dayDeadlines(events, date, zone);
          const occupied = dayIntervals(occupancy, date, zone);
          const free = nextOpenInterval(occupied, 8 * 60, 22 * 60);
          const total = deadlines.reduce((sum, event) => sum + (event.task_estimated_minutes ?? 0), 0);
          return <div key={date} className="border-b border-s border-line bg-paper px-2 py-2">
            <button className="font-semibold text-accent hover:underline" onClick={() => select(date)}>{weekday.format(new Date(date + "T00:00Z"))}</button>
            <p className="text-xs text-muted">{effortLabel(busyMinutes(occupied))} ocupados</p>
            {total > 0 && <p className="text-xs text-muted">{effortLabel(total)} de tarefas com prazo</p>}
            {free && <p className="text-xs text-muted" title="Primeira janela de pelo menos 45 min entre 08:00 e 22:00">Livre {minuteLabel(free[0])}–{minuteLabel(free[1])}</p>}
            {[...deadlines, ...events.filter((event) => event.all_day &&
              !!event.start_date && event.start_date <= date && (event.end_date ? date < event.end_date : date === event.start_date),
            )].map((event) => event.linked_task_id
              ? <Link key={event.id} className="mt-1 block rounded bg-accent-soft p-1 text-xs text-accent" to={`/tasks?task=${event.linked_task_id}`}>
                  {wallTime(instant(event.start_at!), zone).slice(11)} · {event.title}
                </Link>
              : <button key={event.id} type="button" className="mt-1 block w-full rounded bg-accent-soft p-1 text-start text-xs" onClick={() => open(event)}>{event.title}</button>)}
          </div>;
        })}
        <div aria-hidden="true" className="sticky left-0 z-10 bg-surface">{hours.map((hour) => <div key={hour} className="px-2 text-xs text-muted" style={{ height: hourHeight }}>{String(hour).padStart(2, "0")}:00</div>)}</div>
        {columns.map((column, dayIndex) => {
          const laneEnds: number[] = [];
          const positioned = column.map((block) => {
            const free = laneEnds.findIndex((end) => end <= block.start);
            const lane = free < 0 ? laneEnds.length : free;
            laneEnds[lane] = block.end;
            return { ...block, lane, conflicts: column.some((other) => other !== block && other.start < block.end && other.end > block.start) };
          });
          return <div key={days[dayIndex]} className="relative border-s border-line">
            {hours.map((hour) => <div key={hour} className="border-t border-line" style={{ height: hourHeight }} />)}
            {positioned.map(({ event, start, end, lane, conflicts }) => <button key={event.id} type="button"
              className={`absolute overflow-hidden rounded border-s-4 px-1 text-start text-[11px] font-semibold leading-tight ${conflicts ? "bg-rose-50 text-danger" : "bg-accent-soft text-ink"}`}
              style={{
                borderColor: conflicts ? undefined : event.subject?.color ?? "var(--color-accent)",
                top: (start / 60 - startHour) * hourHeight, height: Math.max(20, (end - start) / 60 * hourHeight),
                inlineSize: `calc(${100 / laneEnds.length}% - 3px)`, insetInlineStart: `calc(${100 * lane / laneEnds.length}% + 1px)`,
              }} onClick={() => open(event)}
              title={[event.title, event.subject && subjectLabel(event.subject), event.location, conflicts && "Conflito de horário"].filter(Boolean).join(" · ")}>
              {conflicts && <span aria-label="Conflito de horário">⚠ </span>}{event.title}
            </button>)}
          </div>;
        })}
      </div>
    </div>
  </div>;
}
