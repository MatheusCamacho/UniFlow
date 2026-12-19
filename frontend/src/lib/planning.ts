import { useState } from "react";
import { Subject } from "../types";

export function instant(value: string) {
  return new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + "Z");
}

export function wallTime(value: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function atWallTime(value: string, zone: string) {
  const target = Date.parse(value + ":00Z");
  if (!Number.isFinite(target)) return new Date(NaN);
  const candidates = [-36, 0, 36].map((hours) => {
    const sample = target + hours * 3_600_000;
    const offset = Date.parse(wallTime(new Date(sample), zone) + ":00Z") - sample;
    return new Date(target - offset);
  });
  return candidates.filter((candidate) => wallTime(candidate, zone) === value)
    .sort((a, b) => +a - +b)[0] ?? new Date(NaN);
}

export function addCalendarDays(day: string, amount: number) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function matches(query: string, ...fields: (string | null | undefined)[]) {
  const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
  const text = normalize(fields.filter(Boolean).join(" "));
  return normalize(query).trim().split(/\s+/).every((term) => text.includes(term));
}

export function subjectLabel(subject: Subject) {
  return [subject.name, subject.institution, subject.term, subject.code].filter(Boolean).join(" · ");
}

export function effortLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : "", rest || !hours ? `${rest} min` : ""].filter(Boolean).join(" ");
}

export function useStoredDraft<T>(key: string, initial: T): [T, (value: T) => void] {
  const [draft, setDraft] = useState<T>(() => {
    try {
      const saved = sessionStorage.getItem(key);
      return saved ? { ...initial, ...JSON.parse(saved) } : initial;
    } catch {
      return initial;
    }
  });
  function save(value: T) {
    setDraft(value);
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // The current form still works when storage is unavailable.
    }
  }
  return [draft, save];
}
