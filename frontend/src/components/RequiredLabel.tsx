import { ReactNode } from "react";
import { Asterisk } from "lucide-react";

export function RequiredLabel({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-baseline gap-0.5">
    {children}<span title="Obrigatório" className="inline-flex self-center text-danger" aria-hidden="true"><Asterisk size={13} /></span>
  </span>;
}
