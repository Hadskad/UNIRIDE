Target
Build a separate student-facing web app in student-web/, using the existing backend and infra as much as possible:

frontend: Next.js 15 + React 19 + TypeScript + Tailwind + shadcn/ui
auth: Firebase Auth
API: existing Render backend in server/server.js
data: existing Supabase-backed backend flow in server/storage/index.js
payments: existing Flutterwave flow
map: hosted web map tiles, separate from the mobile MBTiles flow in lib/map/map_controller.dart
Phase 1: Product Scope

Student-only access only
No rider dashboard on web
No phone OTP on web
No offline-first queue for v1
No push notifications for v1
Core features:
sign in
complete profile
request ride
track ride status
billing/paywall
account/settings
PWA install support for iPhone “Add to Home Screen”
Phase 2: Repo Structure

Add student-web/ as a new app in this repo
Keep server/ unchanged as the shared backend
Add shared environment documentation in project_docs/
Decide whether to use:
standalone app inside monorepo without workspaces, or
npm workspaces for cleaner scripts
Recommendation: start without monorepo tooling overhead unless needed
Phase 3: Frontend Architecture

App Router in Next.js
Route groups:
/login
/onboarding
/request
/ride/[rideId]
/subscription
/settings
Use server rendering only where it clearly helps
Keep most app behavior client-side
Use local React state first
Add Zustand only if state becomes messy across auth, ride, and billing flows
Phase 4: Auth

Reuse Firebase Auth, because the current app already depends on it in lib/features/auth/auth_service.dart
Web auth methods:
Google sign-in
email/password
Remove phone OTP from web v1
Reuse the same user document model already used by the app
Enforce role = student in the web app
If a rider logs in, block access or redirect with a clear message
Phase 5: Backend/API Integration

Reuse existing endpoints:
/ride-requests
/ride-status/:rideId
/ride-entitlement
/billing/status
/billing/subscribe-session
/billing/cancel
/billing/refresh
/account/delete
/pickup-points
Confirm CORS and auth headers already work for browser clients
Replace any client assumptions that currently depend on Flutter-only code paths
Add any missing web-specific validation on the backend if needed
Phase 6: Student Profile and Onboarding

Reuse current remote user profile shape from lib/app/uniride_shell.dart
Web onboarding flow:
auth
choose/confirm student role
name
phone
Persist profile in Firestore exactly as mobile expects
Keep this schema aligned so mobile and web users are interchangeable



Phase 7: Ride Request Flow

Build the student request experience around the same backend contract used by lib/screens/request_ride_screen.dart
Features:
choose pickup
choose destination
optional schedule time
submit ride request
transition into ride status page
For v1, remove local offline queue logic from lib/services/sync_service.dart
Replace with simpler online-first request handling and polling



Phase 8: Ride Tracking

Rebuild the waiting/status screen as a web page
Poll /ride-status/:rideId
Show:
waiting
accepted
driver info
fare details
completed/cancelled states
Add manual refresh and polling intervals
Do not depend on FCM for v1



Phase 9: Billing and Paywall

Reuse the backend billing flow already wired in server/server.js and reflected in lib/features/paywall/paywall_placeholder_screen.dart
Web flow:
fetch entitlement
if blocked, show paywall
create Flutterwave checkout session
redirect to Flutterwave
return to app
refresh billing state
Add clearer browser-native handling for checkout return states


Phase 10: Map Strategy

Do not use direct mobile MBTiles logic from lib/map/offline_map_view.dart
Build a web map with MapLibre
Convert the campus tileset to either:
hosted raster tiles, or
PMTiles
Host map data in Supabase Storage or GCS
Add student location support with browser geolocation
Keep long-press custom pickup support only if it is still valuable for v1
Phase 11: Hosting and Environments

Environments:
local
staging
production
Required env vars:
Firebase web config
public API base URL
any public map tile URL / PMTiles URL
Hosting recommendation:
Firebase Hosting if mostly static/client-rendered
Firebase App Hosting only if you later lean hard into SSR
Keep backend on Render
Keep Supabase as the backend data store behind the API


Phase 12: QA and Acceptance

Test matrix:
iPhone Safari
Android Chrome
desktop Chrome
Test flows:
new student sign-up
returning student login
blocked user paywall
successful billing
ride request creation
ride acceptance visibility
cancellation/completion states
account deletion
Add smoke tests for critical routes and API integration
Add manual staging checklist


Phase 13: Deployment and Rollout

Deploy staging first
Connect staging to staging backend/data if possible
Internal test with real student accounts
Fix browser and mobile Safari issues
Deploy production
Publish install instructions: “Open in Safari -> Share -> Add to Home Screen”
Build Order

Scaffold student-web/
Configure Firebase web auth
Create protected app shell
Implement onboarding/profile
Implement ride request page
Implement ride status polling
Implement paywall/billing
Implement map hosting and map UI
Add QA, analytics, and error monitoring
Deploy staging, then production


Open Decisions 

Firebase Hosting vs Firebase App Hosting
PMTiles vs raster tiles
Whether custom pickup creation ships in v1: No need for this
Whether billing launches in v1 or shortly after: Definitely in v1
Whether to support email/password from day one or Google-only first: Support email/password from day one

Implementation progress

Completed on April 1, 2026:

- Phase 1: product scope boundaries enforced in the new app shell
- Phase 2: standalone `student-web/` app created without monorepo workspaces
- Phase 3: App Router structure with public, authenticated, and student-ready route groups
- Phase 4: Firebase web auth added with Google and Email/Password
- Phase 5: authenticated backend API client added for ride, pickup, billing, and account routes
- Phase 6: Firestore onboarding flow writes the shared `users/{uid}` student profile document
- Phase 7: request flow now supports pickup selection, destination selection, optional scheduling, backend submission, and route transition to ride status
- Phase 8: ride tracking now polls `/ride-status/:rideId`, supports manual refresh, surfaces driver and fare details, and allows student cancellation while still eligible

Completed on April 4, 2026:

- Phase 9: billing and paywall flow now supports blocked-user redirect to `/subscription`, billing email capture, Flutterwave checkout redirect, browser return handling, billing refresh/cancel actions, and request unlock after successful verification

Completed on April 5, 2026:

- Fixed campus pickup/destination locations now use one canonical source in `data/pickup_hubs.json`, with Flutter reading it directly and `student-web` syncing from it before dev/build/lint/typecheck
- Active ride resume now uses a new authenticated `/rides/current` backend lookup plus a browser cache hint, so reopening the web app routes students back into any non-terminal ride instead of always landing on `/request`
- A separate `/admin` panel now supports passcode login, signed cookie session auth, read-only live ride monitoring, and 5-second polling for waiting, active, and completed rides

Still pending:

- Phase 10 onward, including PMTiles map integration, deployment hardening, and QA.
