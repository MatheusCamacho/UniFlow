import { Github, Globe2, Instagram, Linkedin } from "lucide-react";

const profiles = [
  { label: "Portfólio", href: "https://matheus-boanova-portfolio.vercel.app/", Icon: Globe2 },
  { label: "Instagram", href: "https://www.instagram.com/matheusbcamacho/", Icon: Instagram },
  { label: "LinkedIn", href: "https://www.linkedin.com/in/matheus-boanova-camacho-34193b357/", Icon: Linkedin },
  { label: "GitHub", href: "https://github.com/MatheusCamacho", Icon: Github },
];

export function SiteFooter() {
  return <footer className="site-footer border-t border-line pt-4 text-xs text-muted">
    <div className="site-footer-content">
      <div className="space-y-1 leading-relaxed">
        <p>UniFlow é um projeto de <strong className="font-semibold text-ink">Matheus Boanova Camacho</strong>.</p>
        <p>IA usada como apoio durante o desenvolvimento.</p>
      </div>
      <nav className="site-footer-links" aria-label="Perfis do criador">
        {profiles.map(({ label, href, Icon }) => (
          <a key={label} href={href} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-2 font-medium hover:bg-accent-soft hover:text-accent">
            <Icon size={14} className="shrink-0" aria-hidden="true" />{label}
          </a>
        ))}
      </nav>
    </div>
  </footer>;
}
