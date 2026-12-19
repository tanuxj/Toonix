import type { ReactNode } from "react";

/** A titled block of the inspector. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="inspector-section">
      <h3 className="inspector-section-title">{title}</h3>
      <div className="inspector-section-body">{children}</div>
    </section>
  );
}
