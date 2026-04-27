# Phase 5: Security And Auth

This document finalizes phase 5 of [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md): the end-to-end security and auth plan required before UniRide can safely expose Supabase Realtime to clients.

It is intentionally aligned to the current repo implementation:

- [server/authMiddleware.js](/C:/Users/HP/flutter_projects/uniride/server/authMiddleware.js) currently verifies Firebase ID tokens and attaches `req.user`, but it only establishes identity. It does not normalize business-role claims or enforce student-vs-rider authorization.
- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js) currently exempts `admin/*` routes from Firebase auth entirely and protects them only with the shared admin secret inside [server/adminController.js](/C:/Users/HP/flutter_projects/uniride/server/adminController.js).
- [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js) and [server/driverController.js](/C:/Users/HP/flutter_projects/uniride/server/driverController.js) already do some ownership checks, but they do not enforce role-based access consistently. Today, authenticated identity is stronger than authenticated authorization.
- [lib/features/auth/auth_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/auth_service.dart) and [lib/features/auth/role_selection_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/role_selection_screen.dart) currently store the user role in Firestore after signup.
- [lib/app/uniride_shell.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_shell.dart) and [student-web/components/auth/auth-provider.tsx](/C:/Users/HP/flutter_projects/uniride/student-web/components/auth/auth-provider.tsx) currently treat the Firestore user document as the client-side role source of truth.
- [firestore.rules](/C:/Users/HP/flutter_projects/uniride/firestore.rules) already restrict direct reads to the owner and keep `role` immutable after creation, which is a useful starting point, but the role is still not part of the verified token that the backend and Supabase can trust.

## Goal

Phase 5 establishes one security model across:

- mobile app
- student web
- Render API
- Render worker
- Supabase Realtime
- Firebase Auth

At the end of phase 5:

- Firebase remains the identity provider
- verified token claims become the authoritative source for access control
- Firestore user docs remain profile data, not the authoritative authz layer
- the backend enforces role and ownership consistently
- Supabase Realtime private channels are protected by least-privilege policies
- clients never receive service-role credentials or broad table access

## Official Guardrails

This phase follows these official constraints:

- Firebase custom claims are intended for access control and should stay small. They are not a place for large profile payloads.
- Firebase `verifyIdToken()` validates identity, but by default it does not check token revocation.
- Supabase third-party Firebase auth requires the JWT to carry a top-level `role` claim so the Postgres role can be assigned correctly.
- Supabase Realtime authorization for private channels is enforced via RLS policies on `realtime.messages`.
- Supabase recommends hardening the Data API and using custom schemas so only the minimal API surface is exposed.

Official references:

- Firebase custom claims: https://firebase.google.com/docs/auth/admin/custom-claims
- Firebase verify ID tokens: https://firebase.google.com/docs/auth/admin/verify-id-tokens
- Supabase Firebase third-party auth: https://supabase.com/docs/guides/auth/third-party/firebase-auth
- Supabase Realtime authorization: https://supabase.com/docs/guides/realtime/authorization
- Supabase Broadcast: https://supabase.com/docs/guides/realtime/broadcast
- Supabase hardening the Data API: https://supabase.com/docs/guides/database/hardening-data-api
- Supabase custom schemas: https://supabase.com/docs/guides/api/using-custom-schemas

## Current Security Baseline

### What is already good

- Firebase Auth is already the shared identity provider across mobile, web, and backend.
- The backend already verifies Firebase bearer tokens through [server/authMiddleware.js](/C:/Users/HP/flutter_projects/uniride/server/authMiddleware.js).
- Firestore user docs are owner-readable only in [firestore.rules](/C:/Users/HP/flutter_projects/uniride/firestore.rules).
- Firestore user-doc role is immutable after creation in the current rules, which reduces casual client-side role switching.
- Critical ownership checks already exist in some routes, for example:
  - `driverId` must match `req.user.uid` in [server/driverController.js](/C:/Users/HP/flutter_projects/uniride/server/driverController.js)
  - ride participant checks exist in [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js)

### What is not good enough

These are the main gaps phase 5 must close:

- Business role is not part of the verified token today.
- The backend currently does not have a reusable `requireStudent` or `requireRider` authorization layer.
- `student` and `rider` routing permissions are implicit in the UI, not consistently enforced by the backend.
- `/available-rides`, `/driver-location`, and `/accept-ride` are effectively rider flows, but rider authorization is not currently enforced by claim-based middleware.
- `/ride-requests` and `/ride-entitlement` are student flows, but student authorization is not currently enforced by claim-based middleware.
- `admin/*` is exempt from Firebase auth in [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js), which is not the long-term security posture we want.
- Clients currently write authorization-bearing role data directly into Firestore during onboarding.
- Supabase has not yet been integrated into the auth model, so there is no Realtime policy layer yet.

## Locked Phase 5 Decisions

These decisions are locked for phase 5:

- Firebase Auth remains the identity provider.
- Firestore user docs remain the canonical profile store for user-facing profile fields such as name, phone, and plate number.
- Firestore user docs stop being the authoritative access-control source.
- Firebase custom claims become the authoritative business-role source for backend and Realtime authorization.
- The top-level Firebase claim `role` is reserved for Supabase Postgres role assignment and must be set to `authenticated` for end users.
- UniRide business role is stored in a separate custom claim named `app_role`.
- `app_role` supports only `student` and `rider` in phase 5.
- Optional privileged access should use a separate claim such as `is_admin`, not `app_role`.
- Clients never receive the Supabase service-role key.
- Clients never get direct broad table access to Supabase business tables.
- Supabase Realtime uses private Broadcast channels only.

## Final Claim Contract

Phase 5 should standardize this Firebase custom-claim shape:

- `role: "authenticated"`
- `app_role: "student" | "rider"`
- `is_admin: true` only for explicitly provisioned admin users

Rules:

- `role` is for Supabase Postgres role mapping, not for UniRide business role.
- `app_role` is for UniRide authorization decisions.
- No PII goes into claims.
- No profile data goes into claims.
- No large arrays or nested payloads go into claims.

This matters because the same Firebase JWT has to satisfy both:

- Supabase role assignment
- UniRide business authorization

## Target Security Model

### Identity

- Firebase signs the user identity token.
- The Render API verifies the token and extracts normalized auth context.
- Supabase trusts the same Firebase JWT through third-party auth integration.

### Authorization

- Backend authorization uses:
  - verified `uid`
  - verified `app_role`
  - resource ownership checks
- Supabase Realtime authorization uses:
  - `auth.uid()`
  - `auth.jwt() ->> 'app_role'`
  - helper SQL functions and `realtime.messages` policies

### Data exposure

- Render remains the command plane and fallback snapshot plane.
- Supabase is used for Realtime delivery, not for unrestricted client data access.
- `internal` schema remains private.
- `api` schema remains the only exposed schema needed for backend RPC through the Supabase API.

## Phase Breakdown

The implementation must be done in phases, in order.

## Phase 1: Introduce The Claim Model

### Goal

Define and adopt the token claims the whole system will trust.

### Deliverables

- lock the custom claim contract:
  - `role = authenticated`
  - `app_role = student | rider`
  - `is_admin = true` for privileged users only
- document the separation between:
  - Firestore profile data
  - token authorization claims
- add a normalized auth-context shape for the backend:
  - `uid`
  - `appRole`
  - `isAdmin`
  - token metadata needed for auditing

### Repo-specific impact

Expected files:

- [server/authMiddleware.js](/C:/Users/HP/flutter_projects/uniride/server/authMiddleware.js)
- new `server/authz.js` or `server/authzMiddleware.js`
- new phase 5 tests under `server/test/`

### Test before moving on

- a verified token with no `app_role` is treated as authenticated but not authorized for protected student or rider flows
- a verified token with `app_role = student` is recognized correctly
- a verified token with `app_role = rider` is recognized correctly
- `is_admin` is parsed independently from `app_role`

## Phase 2: Move Role Assignment Behind A Trusted Server-Side Path

### Goal

Stop treating client-written Firestore role fields as the final authz source.

### Why this is required in this repo

Today:

- onboarding in [lib/features/auth/role_selection_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/role_selection_screen.dart) calls `AuthService.upsertUserDoc(...)`
- that writes the user role directly from the client to Firestore
- the role is then consumed by:
  - [lib/app/uniride_shell.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_shell.dart)
  - [student-web/components/auth/auth-provider.tsx](/C:/Users/HP/flutter_projects/uniride/student-web/components/auth/auth-provider.tsx)

That is workable for profile completion, but not sufficient for security once Supabase Realtime is introduced.

### Deliverables

- add a privileged profile-completion path that:
  - validates the authenticated caller
  - writes the Firestore `/users/{uid}` profile doc
  - sets or updates Firebase custom claims
  - returns a success response that lets the client force token refresh immediately
- stop relying on eventual background claim repair for the main onboarding path
- add a one-time backfill script for existing users

### Implementation decision

For this repo, the best fit is a new Firebase-admin-powered trusted profile-completion path rather than client direct-write plus async trigger as the primary path.

Why:

- user role is chosen after signup, not at account creation
- clients already depend on Firebase auth
- claims can only be set by privileged server code
- doing profile write and claim write in one trusted flow reduces consistency gaps

### Acceptable implementation shapes

Primary recommended shape:

- a new `functions/` Firebase Functions workspace with a callable or HTTP-authenticated function for profile completion and claim assignment

Alternative if you want fewer deployment surfaces:

- a new authenticated Render API endpoint that uses the existing Firebase Admin SDK to upsert the Firestore user doc and set claims

Phase 5 assumes you choose one trusted path and use it consistently across mobile and web.

### Repo-specific impact

Expected files if using Firebase Functions:

- `functions/package.json`
- `functions/index.js` or `functions/src/index.js`
- `functions/src/completeUserProfile.js`
- `functions/src/backfillClaims.js`
- [firebase.json](/C:/Users/HP/flutter_projects/uniride/firebase.json)

Expected client updates:

- [lib/features/auth/auth_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/auth_service.dart)
- [lib/features/auth/role_selection_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/role_selection_screen.dart)
- [student-web/components/auth/auth-provider.tsx](/C:/Users/HP/flutter_projects/uniride/student-web/components/auth/auth-provider.tsx)

### Firestore-rules posture in this phase

Do not tighten Firestore write rules until:

- the trusted profile-completion path exists
- both mobile and web are cut over to it

### Test before moving on

- a newly onboarded student receives `app_role = student`
- a newly onboarded rider receives `app_role = rider`
- the Firebase token can be force-refreshed immediately after onboarding and includes the expected claims
- existing users can be backfilled safely without changing their UID or profile data

## Phase 3: Tighten Client Profile Writes And Firestore Rules

### Goal

Reduce client ability to write authorization-bearing fields directly.

### Deliverables

- cut mobile and student web onboarding to the trusted profile-completion path
- remove direct client ownership of role-setting writes
- keep owner-read access to `/users/{uid}`
- tighten Firestore rules so direct client writes can no longer be the authoritative role-assignment path

### Recommended Firestore posture after cutover

- owner read stays allowed
- direct write of `role` from clients is no longer part of the normal flow
- direct profile edits, if still needed, should be limited to fields that do not alter authorization

### Repo-specific impact

Expected files:

- [firestore.rules](/C:/Users/HP/flutter_projects/uniride/firestore.rules)
- [lib/features/auth/auth_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/auth_service.dart)
- [student-web/components/auth/auth-provider.tsx](/C:/Users/HP/flutter_projects/uniride/student-web/components/auth/auth-provider.tsx)

### Test before moving on

- normal onboarding still works on mobile
- normal onboarding still works on student web
- direct client attempts to mutate authorization-bearing role fields outside the trusted path are rejected

## Phase 4: Harden Backend Authorization

### Goal

Make the Render API enforce role and ownership consistently.

### Deliverables

- upgrade [server/authMiddleware.js](/C:/Users/HP/flutter_projects/uniride/server/authMiddleware.js) into a middleware that:
  - verifies Firebase ID tokens
  - normalizes auth context
  - records `uid`, `appRole`, and `isAdmin`
- add reusable authorization middleware:
  - `requireAuthenticated`
  - `requireStudent`
  - `requireRider`
  - `requireAdmin`
- add route-by-route authorization

### Route matrix to enforce

Student-only:

- `POST /ride-requests`
- `GET /ride-entitlement`
- `GET /rides/current`

Rider-only:

- `POST /driver-location`
- `GET /available-rides`
- `POST /accept-ride`
- `GET /rides/current-driver`

Authenticated, but ownership-bound:

- `GET /ride-status/:rideId`
- `POST /ride-status-update`
- `POST /fcm-tokens`
- `POST /account/delete`
- billing endpoints tied to the authenticated user

Admin-only:

- `GET /admin/rides`
- `GET /admin/drivers`
- `POST /admin/rides/:rideId/status`

### Important current-route fixes

Phase 4 must explicitly close these current gaps:

- a non-rider authenticated user must not be able to call `/available-rides`
- a non-rider authenticated user must not be able to call `/driver-location`
- a non-student authenticated user must not be able to create ride requests
- `admin/*` must stop being exempt from Firebase auth once the admin auth path exists

### Sensitive-route note

Firebase verifies token identity by default, but not revocation. For sensitive actions, phase 4 should decide where revocation-aware checks are required.

Recommended minimum:

- account deletion
- admin actions
- any future privileged claim-management endpoints

### Repo-specific impact

Expected files:

- [server/authMiddleware.js](/C:/Users/HP/flutter_projects/uniride/server/authMiddleware.js)
- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
- [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js)
- [server/driverController.js](/C:/Users/HP/flutter_projects/uniride/server/driverController.js)
- [server/billingController.js](/C:/Users/HP/flutter_projects/uniride/server/billingController.js)
- [server/accountController.js](/C:/Users/HP/flutter_projects/uniride/server/accountController.js)
- [server/adminController.js](/C:/Users/HP/flutter_projects/uniride/server/adminController.js)

### Test before moving on

- rider-only routes reject `student` tokens
- student-only routes reject `rider` tokens
- ownership-bound routes reject unrelated authenticated users
- admin routes reject non-admin authenticated users
- admin routes are no longer reachable through the public-route bypass

## Phase 5: Integrate Supabase Third-Party Auth Safely

### Goal

Make Supabase trust the same Firebase identity model without widening the client data surface.

### Deliverables

- configure Supabase third-party auth for the Firebase project used by UniRide
- ensure end-user JWTs carry:
  - `role = authenticated`
  - `app_role = student | rider`
- keep `service_role` backend-only
- expose only the minimal schema surface needed for backend RPC

### Schema and exposure posture

Phase 5 should align with the phase 2 schema model:

- `internal` stays private and not exposed
- `api` is the only schema exposed for backend RPC through the Supabase API
- `public` is not exposed to mobile clients as a general-purpose query surface

### Grant posture

Recommended posture:

- `service_role` gets the grants it needs for backend RPC and data access
- `anon` and `authenticated` do not get broad privileges on business tables or internal RPC
- mobile clients do not use Supabase table queries as their primary data source

### Repo-specific impact

Expected files:

- [project_docs/hybrid_migration/data_model+backend_redesign.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/data_model+backend_redesign.md) is already the reference for schema layout
- new SQL migrations under the server migration path you adopt for Supabase
- [lib/app/uniride_bootstrap.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_bootstrap.dart)
- future `lib/services/supabase_auth_bridge.dart`

### Test before moving on

- the Supabase project accepts Firebase JWTs from the correct project
- mobile and web never require the service-role key
- anonymous or authenticated clients cannot use the Data API to query restricted business tables directly

## Phase 6: Author Realtime Authorization Policies

### Goal

Protect private Broadcast channels with least-privilege policies.

### Deliverables

- add helper SQL functions for channel authorization
- add a small, auditable `realtime.messages` policy surface
- restrict channel joins by both identity and business role

### Channel rules to enforce

Driver offers:

- `driver:{uid}:offers`
- allowed only when:
  - `auth.uid() = uid`
  - `auth.jwt() ->> 'app_role' = 'rider'`

Ride state:

- `ride:{rideId}:state`
- allowed only when:
  - the authenticated user is the student on that ride
  - or the authenticated user is the assigned driver on that ride

### Best-practice rules

- use private channels only
- use curated Broadcast payloads only
- do not let clients publish their own Broadcast messages
- do not rely on raw row-change payloads

### Repo-specific impact

Expected files:

- Supabase SQL migrations for:
  - helper functions
  - `realtime.messages` policies
  - any supporting grants
- future mobile auth bridge and realtime services from phase 4

### Test before moving on

- a rider can join only their own driver-offers channel
- a student cannot join a driver-offers channel
- a non-participant cannot join an unrelated ride channel
- a participant can join only the ride channels they belong to
- client-originated Broadcast publish attempts are rejected

## Phase 7: Cut Clients Over To Claim-Based Authorization

### Goal

Make mobile and student web treat claims as the trusted authz input.

### Deliverables

- mobile:
  - after onboarding, force token refresh and continue only when claims are present
  - future Supabase auth bridge uses the refreshed Firebase JWT
- student web:
  - use token claims for role authorization
  - keep Firestore user doc for onboarding/profile completeness, not as the final authz source

### Repo-specific impact

Expected files:

- [lib/features/auth/auth_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/auth_service.dart)
- [lib/features/auth/role_selection_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/features/auth/role_selection_screen.dart)
- [lib/app/uniride_shell.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_shell.dart)
- [student-web/components/auth/auth-provider.tsx](/C:/Users/HP/flutter_projects/uniride/student-web/components/auth/auth-provider.tsx)
- [student-web/components/auth/student-ready-gate.tsx](/C:/Users/HP/flutter_projects/uniride/student-web/components/auth/student-ready-gate.tsx)

### Test before moving on

- mobile student flow blocks protected student screens until `app_role = student` is present
- mobile rider flow blocks protected rider screens until `app_role = rider` is present
- student web blocks rider-role users from student-only routes based on verified auth state, not just Firestore doc shape

## Phase 8: Harden Admin And Operational Security

### Goal

Remove the current long-term security debt around admin access and operational secrets.

### Deliverables

- stop treating admin endpoints as public-route exceptions in [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
- introduce authenticated admin authorization using `is_admin`
- optionally keep the shared admin secret temporarily as a second factor during migration
- document secret rotation and emergency access procedures

### Best-practice posture

Recommended end state:

- admin routes require Firebase auth
- admin routes require `is_admin = true`
- the current shared secret can be removed once the admin client flow is stable

If you must keep the secret during transition:

- require both:
  - authenticated admin token
  - admin secret header

### Repo-specific impact

Expected files:

- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
- [server/adminController.js](/C:/Users/HP/flutter_projects/uniride/server/adminController.js)
- admin provisioning scripts or docs

### Test before moving on

- admin routes are not accessible with secret only
- admin routes are not accessible with token only if dual-factor transition mode is enabled
- non-admin authenticated users are rejected consistently

## Phase 9: Verification, Cutover, And Rollback

### Goal

Roll the new auth model out safely.

### Deliverables

- auth and claims test suite
- backend authorization regression tests
- Realtime policy tests
- onboarding cutover checklist
- claim backfill runbook
- rollback runbook

### Rollout order

1. Ship claim parsing on the backend first.
2. Ship the trusted profile-completion path.
3. Backfill claims for existing users.
4. Cut mobile and student web onboarding to the trusted path.
5. Tighten Firestore rules.
6. Enforce backend role middleware.
7. Enable Supabase third-party auth and Realtime policies.
8. Cut the mobile realtime auth bridge over.
9. Remove admin public-route bypass.

### Rollback posture

Rollback is safest before Firestore-rule tightening and before admin-route hard cutover.

Keep these rollback levers available during rollout:

- temporary allowance for legacy onboarding write path
- temporary dual-path role gating in clients
- temporary admin secret plus auth dual mode

## Test Strategy

Phase 5 should add tests at three layers.

### Backend tests

- auth middleware claim parsing
- role middleware enforcement
- ownership checks
- revocation-aware sensitive-route checks if implemented

### Firebase and claim tests

- onboarding claim issuance
- claim refresh after profile completion
- backfill correctness for existing users

### Supabase policy tests

- `realtime.messages` policy coverage
- exposed-schema access restrictions
- anon vs authenticated vs service-role access

## Non-Goals For Phase 5

These are out of scope here:

- replacing Firebase Auth
- moving profile data out of Firestore
- redesigning ride or billing business logic
- direct client table access to Supabase as a primary app architecture

## Implementation Summary

Phase 5 is complete when all of these are true:

- Firebase tokens carry both Supabase-compatible and UniRide-specific auth claims
- the backend enforces role and ownership consistently
- onboarding no longer depends on direct client role writes as the final authz source
- Supabase Realtime private channels are protected by least-privilege policies
- mobile and web both rely on verified claims for authorization
- admin endpoints are no longer effectively public behind only a shared secret

This is the implementation-ready phase 5 plan for UniRide security and auth.
