export function Panel({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const hasEyebrow = typeof eyebrow === "string" && eyebrow.trim().length > 0;
  const hasDescription =
    typeof description === "string" && description.trim().length > 0;

  return (
    <section className="glass-panel mesh-glow rounded-[1.8rem] p-6 md:p-7">
      {hasEyebrow ? (
        <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-[var(--accent)]">
          {eyebrow}
        </p>
      ) : null}
      <h2 className={`${hasEyebrow ? "mt-3 " : ""}text-3xl font-semibold tracking-[-0.04em] text-white`}>
        {title}
      </h2>
      {hasDescription ? (
        <p className="mt-3 max-w-2xl text-sm leading-7 text-white/70">{description}</p>
      ) : null}
      <div className={`${hasDescription ? "mt-6" : "mt-4"}`}>{children}</div>
    </section>
  );
}
