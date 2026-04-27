# Supabase Workspace

This directory is the source-controlled home for UniRide's Supabase CLI work.

Stage 1 adds the workspace skeleton only:

- `config.toml`
- `migrations/`
- `tests/database/`

Stage 2 will populate it with the captured remote schema baseline and forward
migrations.

Recommended Stage 2 sequence:

1. `supabase link --project-ref <staging-project-ref>`
2. `supabase db pull`
3. Review the generated baseline migration
4. `supabase db reset`
5. Add forward migrations only after the baseline is committed
