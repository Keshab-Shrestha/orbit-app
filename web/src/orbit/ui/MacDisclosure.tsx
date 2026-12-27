import type {ReactNode} from "react";
import {macDesktop} from "../../lib/macDefaults";

export function MacDisclosure({label,children}:{label:string;children:ReactNode}) {
  if(!macDesktop) return <>{children}</>;
  return <details className="min-w-0">
    <summary className="cursor-pointer py-1.5 text-sm font-medium">{label}</summary>
    {children}
  </details>;
}
