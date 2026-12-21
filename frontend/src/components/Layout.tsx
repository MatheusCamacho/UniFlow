import { ReactNode, useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Bell, BookOpen, CalendarDays, CircleCheck, Ellipsis, History, House, Layers2, LogOut, SlidersHorizontal, UserRound, X } from "lucide-react";
import { User } from "../types";
import { SiteFooter } from "./SiteFooter";

const mainItems = [
  { to: "/", label: "Hoje", icon: House },
  { to: "/calendar", label: "Agenda", icon: CalendarDays },
  { to: "/tasks", label: "Tarefas", icon: CircleCheck },
  { to: "/subjects", label: "Disciplinas", icon: BookOpen },
];

const extraItems = [
  { to: "/history", label: "Histórico", icon: History },
  { to: "/notifications", label: "Avisos", icon: Bell },
  { to: "/integrations", label: "Integrações", icon: SlidersHorizontal },
  { to: "/account", label: "Minha conta", icon: UserRound },
];

function UnreadDot() {
  return <span aria-hidden="true" className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-red-500" />;
}

function NavigationLinks({ items, hasUnread }: { items: typeof mainItems; hasUnread?: boolean }) {
  return items.map(({ to, label, icon: Icon }) => (
    <NavLink key={to} to={to} end={to === "/"} className="nav-link">
      <span className="nav-icon relative shrink-0">
        <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
        {to === "/notifications" && hasUnread && <UnreadDot />}
      </span>
      <span>{label}{to === "/notifications" && hasUnread && <span className="sr-only">, com avisos não lidos</span>}</span>
    </NavLink>
  ));
}

function Brand() {
  return <span className="brand"><span className="brand-icon"><Layers2 size={21} aria-hidden="true" /></span>UniFlow</span>;
}

export function Layout({ user, onLogout, hasUnread, children }: { user: User; onLogout: () => void; hasUnread: boolean; children: ReactNode }) {
  const { pathname } = useLocation();
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const expanded = expandedPath === pathname;
  const extraActive = extraItems.some((item) => item.to === pathname);
  const initials = user.display_name.trim().split(/\s+/).slice(0, 2).map((name) => name[0]).join("").toUpperCase();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    if (!expanded) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setExpandedPath(null);
        document.getElementById("mobile-more")?.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [expanded]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Ir para o conteúdo</a>
      <aside className="sidebar hidden md:flex">
        <NavLink to="/" className="sidebar-brand" aria-label="UniFlow, início"><Brand /></NavLink>
        <nav aria-label="Menu principal" className="sidebar-nav">
          <NavigationLinks items={mainItems} />
          <div className="nav-divider" />
          <NavigationLinks items={extraItems} hasUnread={hasUnread} />
        </nav>
        <div className="sidebar-account">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{user.display_name}</span>
          <button type="button" className="nav-logout" onClick={onLogout} aria-label="Sair da conta" title="Sair da conta">
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="mobile-header md:hidden">
          <NavLink to="/" aria-label="UniFlow, início"><Brand /></NavLink>
          <NavLink to="/account" className="avatar h-11 w-11 hover:bg-line" aria-label={`Minha conta, ${user.display_name}`}>{initials}</NavLink>
        </header>
        <main id="main" className={`workspace ${pathname === "/" || pathname === "/calendar" ? "" : "legacy-page"}`} tabIndex={-1}>{children}<div className="mt-10"><SiteFooter /></div></main>
      </div>

      <div className="mobile-dock md:hidden">
        {expanded && (
          <div id="mobile-extra" className="mobile-extra">
            <nav aria-label="Mais opções" onClick={() => setExpandedPath(null)}><NavigationLinks items={extraItems} hasUnread={hasUnread} /></nav>
            <button type="button" className="nav-link w-full" onClick={onLogout}><LogOut size={19} /> Sair da conta</button>
          </div>
        )}
        <nav aria-label="Menu principal" className="mobile-nav">
          <NavigationLinks items={mainItems} />
          <button type="button" id="mobile-more" className={`nav-link ${extraActive || expanded ? "active" : ""}`}
            aria-expanded={expanded} aria-controls={expanded ? "mobile-extra" : undefined}
            onClick={() => setExpandedPath(expanded ? null : pathname)}>
            <span className="nav-icon relative">
              {expanded ? <X size={19} aria-hidden="true" /> : <Ellipsis size={19} aria-hidden="true" />}
              {hasUnread && <UnreadDot />}
            </span>
            <span>Mais{hasUnread && <span className="sr-only">, com avisos não lidos</span>}</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
