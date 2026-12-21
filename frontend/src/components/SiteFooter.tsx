import { Github, Globe2, Instagram, Linkedin } from "lucide-react";

const profiles = [
  { label: "Portfólio", href: "https://matheus-boanova-portfolio.vercel.app/", Icon: Globe2 },
  { label: "Instagram", href: "https://www.instagram.com/matheusbcamacho/", Icon: Instagram },
  { label: "LinkedIn", href: "https://www.linkedin.com/in/matheus-boanova-camacho-34193b357/", Icon: Linkedin },
  { label: "GitHub", href: "https://github.com/MatheusCamacho", Icon: Github },
];

export function SiteFooter() {
  return <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line pt-4 text-xs text-muted">
    <div className="space-y-1">
      <p>UniFlow é um projeto de <strong className="font-semibold text-ink">Matheus Boanova Camacho</strong>.</p>
      <p>IA usada como apoio durante o desenvolvimento.</p>
    </div>
    <nav className="flex flex-wrap gap-x-3 gap-y-2" aria-label="Perfis do criador">
      {profiles.map(({ label, href, Icon }) => (
        <a key={label} href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 py-1 font-medium hover:text-accent hover:underline">
          <Icon size={14} aria-hidden="true" />{label}
        </a>
      ))}
    </nav>
  </footer>;
}
