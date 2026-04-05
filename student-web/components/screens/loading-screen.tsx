export function LoadingScreen({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="page-shell max-w-xl">
        <section className="glass-panel mesh-glow rounded-[2rem] p-8 text-center md:p-10">
          <div className="mx-auto h-12 w-12 animate-spin rounded-full border-2 border-white/15 border-t-[var(--accent)]" />
          <h1 className="mt-6 text-3xl font-semibold tracking-[-0.04em] text-white">{title}</h1>
          <p className="mt-3 text-base leading-7 text-white/70">{message}</p>
        </section>
      </div>
    </main>
  );
}
