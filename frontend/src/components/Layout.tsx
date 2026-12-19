import { ReactNode, useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Bell, BookOpen, CalendarDays, CircleCheck, Ellipsis, History, House, Layers2, LogOut, SlidersHorizontal, UserRound, X } from "lucide-react";
import { User } from "../types";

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

function NavigationLinks({ items }: { items: typeof mainItems }) {
  return items.map(({ to, label, icon: Icon }) => (
    <NavLink key={to} to={to} end={to === "/"} className="nav-link">
      <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
      <span>{label}</span>
    </NavLink>
  ));
}

function Brand() {
  return <span className="brand"><span className="brand-icon"><Layers2 size={21} aria-hidden="true" /></span>UniFlow</span>;
}

export function Layout({ user, onLogout, children }: { user: User; onLogout: () => void; children: ReactNode }) {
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
          <NavigationLinks items={extraItems} />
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
          <span className="avatar" aria-label={user.display_name}>{initials}</span>
        </header>
        <main id="main" className={`workspace ${pathname === "/" || pathname === "/calendar" ? "" : "legacy-page"}`} tabIndex={-1}>{children}</main>
      </div>

      <div className="mobile-dock md:hidden">
        {expanded && (
          <div id="mobile-extra" className="mobile-extra">
            <nav aria-label="Mais opções" onClick={() => setExpandedPath(null)}><NavigationLinks items={extraItems} /></nav>
            <button type="button" className="nav-link w-full" onClick={onLogout}><LogOut size={19} /> Sair da conta</button>
          </div>
        )}
        <nav aria-label="Menu principal" className="mobile-nav">
          <NavigationLinks items={mainItems} />
          <button type="button" id="mobile-more" className={`nav-link ${extraActive || expanded ? "active" : ""}`}
            aria-expanded={expanded} aria-controls={expanded ? "mobile-extra" : undefined}
            onClick={() => setExpandedPath(expanded ? null : pathname)}>
            {expanded ? <X size={19} /> : <Ellipsis size={19} />}<span>Mais</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
