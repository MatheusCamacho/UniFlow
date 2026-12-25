export interface User {
  id: string;
  email: string;
  email_verified_at?: string | null;
  display_name: string;
  timezone: string;
}

export interface Subject {
  id: string;
  name: string;
  institution: string | null;
  code: string | null;
  professor: string | null;
  term: string | null;
  color: string;
  description: string | null;
  is_archived: boolean;
}

export interface Task {
  id: string;
  subject_id: string | null;
  title: string;
  description: string | null;
  status: "pending" | "in_progress" | "completed" | "cancelled" | "deadline_closed";
  priority: "low" | "normal" | "high" | "urgent";
  due_at: string | null;
  estimated_minutes: number | null;
  reminder_minutes: number | null;
  sync_due_to_google: boolean;
  repeat_daily: boolean;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  subject?: Subject | null;
}

export interface CalendarEvent {
  id: string;
  subject_id: string | null;
  linked_task_id: string | null;
  title: string;
  description: string | null;
  location: string | null;
  event_type: "class" | "exam" | "assignment" | "academic" | "personal" | "travel" | "other";
  all_day: boolean;
  start_at: string | null;
  end_at: string | null;
  start_date: string | null;
  end_date: string | null;
  timezone: string;
  origin: "uniflow" | "google" | "ics" | "task";
  sync_to_google: boolean;
  is_read_only: boolean;
  google_sync: EventGoogleSync | null;
  source_name: string | null;
  task_estimated_minutes: number | null;
  reminder_minutes: number;
  series_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  subject?: Subject | null;
}

export interface EventGoogleSync {
  status: "synced" | "pending" | "paused";
  calendar_id: string;
  connection_status: string;
  last_synced_at: string | null;
  is_linked: boolean;
}

export interface GoogleStatus {
  configured: boolean;
  connection_status: string;
  account_email: string | null;
  calendar_id: string | null;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface GoogleSetup {
  redirect_uri: string;
  setup_error: string | null;
  managed: boolean;
}

export interface GoogleCalendar {
  id: string;
  calendar_id: string;
  last_error: string | null;
}

export interface CalendarSource {
  id: string;
  name: string;
  source_type: "url" | "upload";
  last_fetched_at: string | null;
  is_enabled: boolean;
  last_error: string | null;
}

export interface SyncRun {
  id: string;
  provider: string;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  items_created: number;
  items_updated: number;
  items_deleted: number;
  items_unchanged: number;
  error_summary: string | null;
}

export interface NotificationItem {
  id: string;
  notification_type: string;
  title: string;
  body: string;
  webhook_sent: boolean;
  related_task_id: string | null;
  related_event_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface DashboardData {
  today_events: CalendarEvent[];
  next_event: CalendarEvent | null;
  today_tasks: Task[];
  weekly_rescheduled: number;
  overdue_tasks: Task[];
  upcoming_tasks: Task[];
  weekly_completed: number;
  weekly_pending: number;
  overdue_count: number;
  google_status: GoogleStatus;
  unread_notifications: number;
}

export interface ActivityEntry {
  id: string;
  kind: "task" | "event" | "subject";
  item_id: string;
  title: string;
  action: string;
  detail: string | null;
  institution: string | null;
  note: string | null;
  created_at: string;
}
