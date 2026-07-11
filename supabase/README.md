# Supabase Workspace

This directory is the source-controlled home for UniRide's Supabase CLI work.

Current status:

- `migrations/` contains the public baseline plus the Stage 3 hybrid foundation
- `tests/database/` contains database validation for the local reset/test flow
- `config.toml` is the repo-owned CLI config entrypoint
- Stage 6 adds Firebase third-party auth config plus Realtime authorization SQL for
  private Broadcast channels

Hosted-project settings that must stay aligned with the repo:

- Authentication -> Third-Party Auth -> Firebase must be enabled for Firebase project
  `uniride-142c3`
- Realtime Settings -> Channel Restrictions must disable public access so only
  private-channel authorization is allowed
- API Settings -> exposed schemas should stay limited to the backend RPC surface
  (`api`) plus Supabase core defaults required by the platform

Recommended local workflow:

1. Ensure Docker Desktop is running
2. Run `.\node_modules\.bin\supabase.cmd db reset --local`
3. Run `.\node_modules\.bin\supabase.cmd test db --local`
4. Add forward migrations only; do not edit applied history casually

If you need to re-capture a remote schema baseline later:

1. `supabase link --project-ref <staging-project-ref>`
2. `supabase db pull`
3. Review the generated migration before committing it
