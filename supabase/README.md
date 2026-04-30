# Supabase Workspace

This directory is the source-controlled home for UniRide's Supabase CLI work.

Current status:

- `migrations/` contains the public baseline plus the Stage 3 hybrid foundation
- `tests/database/` contains database validation for the local reset/test flow
- `config.toml` is the repo-owned CLI config entrypoint

Recommended local workflow:

1. Ensure Docker Desktop is running
2. Run `.\node_modules\.bin\supabase.cmd db reset --local`
3. Run `.\node_modules\.bin\supabase.cmd test db --local`
4. Add forward migrations only; do not edit applied history casually

If you need to re-capture a remote schema baseline later:

1. `supabase link --project-ref <staging-project-ref>`
2. `supabase db pull`
3. Review the generated migration before committing it
