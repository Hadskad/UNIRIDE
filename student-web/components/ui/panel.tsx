export function Panel({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="glass-panel mesh-glow rounded-[1.8rem] p-6 md:p-7">
      <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-[var(--accent)]">
        {eyebrow}
      </p>
      <h2 className="mt-3 text-3xl font-semibold tracking-[-0.04em] text-white">{title}</h2>
      <p className="mt-3 max-w-2xl text-sm leading-7 text-white/70">{description}</p>
      <div className="mt-6">{children}</div>
    </section>
  );
}
