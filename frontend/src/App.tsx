import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AndroidUpdateNotice } from "./components/AndroidDownload";
import { HistoryPage } from "./features/history/HistoryPage";
import { LoginPage } from "./features/auth/LoginPage";
import { PasswordRecovery } from "./features/auth/PasswordRecovery";
import { CalendarPage } from "./features/calendar/CalendarPage";
import { DashboardPage } from "./features/dashboard/DashboardPage";
import { NotificationsPage } from "./features/notifications/NotificationsPage";
import { IntegrationsPage } from "./features/settings/IntegrationsPage";
import { AccountPage } from "./features/settings/AccountPage";
import { PrivacyPage } from "./features/settings/PrivacyPage";
import { SubjectsPage } from "./features/subjects/SubjectsPage";
import { TasksPage } from "./features/tasks/TasksPage";
import { ApiError, apiFetch, setCsrfToken } from "./lib/api";
import { useUnreadNotifications } from "./lib/useUnreadNotifications";
import { useAndroidRelease } from "./lib/androidRelease";
import { User } from "./types";

function AndroidNotificationLaunch() {
  const navigate = useNavigate();

  useEffect(() => {
    const launchQueue = (window as Window & {
      launchQueue?: { setConsumer: (consumer: (launch: { targetURL?: string }) => void) => void };
    }).launchQueue;
    if (!launchQueue) return;

    launchQueue.setConsumer(({ targetURL }) => {
      if (!targetURL || !URL.canParse(targetURL, window.location.origin)) return;
      const url = new URL(targetURL, window.location.origin);
      if (url.origin !== window.location.origin || url.pathname !== "/notifications" || !url.searchParams.has("notice")) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      navigate(url.pathname + url.search);
    });
    return () => launchQueue.setConsumer(() => {});
  }, [navigate]);

  return null;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [resetToken] = useState(() => window.location.hash.match(/^#recuperar-senha=([A-Za-z0-9_-]{43})$/)?.[1]);
  const [logoutError, setLogoutError] = useState("");
  const { hasUnread, refreshUnread } = useUnreadNotifications(user?.id);
  const { androidDownload, androidUpdate } = useAndroidRelease();

  useEffect(() => {
    if (resetToken) window.history.replaceState(null, "", window.location.pathname);
  }, [resetToken]);

  useEffect(() => {
    apiFetch<{ user: User; csrf_token: string }>("/auth/me")
      .then((res) => {
        setCsrfToken(res.csrf_token);
        setUser(res.user);
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  async function handleLogout() {
    try {
      await apiFetch("/auth/logout", { method: "POST" });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        setLogoutError("Não foi possível sair da conta. Tente novamente.");
        return;
      }
    }
    setLogoutError("");
    setCsrfToken("");
    setUser(null);
  }

  if (resetToken) return <PasswordRecovery token={resetToken} onClose={() => window.location.replace("/")} />;

  if (window.location.pathname === "/privacidade") return <PrivacyPage />;

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-paper text-sm text-muted">
        Carregando UniFlow...
      </div>
    );
  }

  if (!user) {
    return <LoginPage onSuccess={setUser} androidDownload={androidDownload} androidUpdate={androidUpdate} />;
  }

  return (
    <BrowserRouter>
      <AndroidNotificationLaunch />
      <Layout user={user} onLogout={handleLogout} hasUnread={hasUnread}>
        <AndroidUpdateNotice release={androidUpdate} />
        {logoutError && <p className="notice notice-error mb-4" role="alert">{logoutError}</p>}
        <Routes>
          <Route path="/" element={<DashboardPage user={user} onNoticesChanged={refreshUnread} />} />
          <Route path="/tasks" element={<TasksPage key={user.id} user={user} />} />
          <Route path="/calendar" element={<CalendarPage key={user.id} user={user} />} />
          <Route path="/history" element={<HistoryPage user={user} />} />
          <Route path="/subjects" element={<SubjectsPage />} />
          <Route path="/notifications" element={<NotificationsPage user={user} onNoticesChanged={refreshUnread} />} />
          <Route path="/integrations" element={<IntegrationsPage />} />
          <Route path="/account" element={<AccountPage user={user} androidDownload={androidDownload} onSaved={setUser} onDeleted={() => {
            setCsrfToken("");
            window.history.replaceState(null, "", "/");
            setUser(null);
          }} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
