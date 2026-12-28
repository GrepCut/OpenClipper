import { Lock } from "lucide-react";

/** Marks a button whose action needs a plan. Sized with a style, because buttons enlarge their icons. */
export function PlanLockIcon() {
  return (
    <Lock
      aria-label="Plan required"
      style={{ width: 14, height: 14, flexShrink: 0, opacity: 0.55 }}
    />
  );
}
