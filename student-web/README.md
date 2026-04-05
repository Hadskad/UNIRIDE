# Student Web

Student-only web application for Uniride. This app lives beside the Flutter mobile app and reuses:

- Firebase Auth for identity
- Firestore for the shared `users/{uid}` profile document
- Render backend for protected API routes
- Supabase-backed backend storage through the existing API

## Implemented so far

Phases 1 through 9 are in place:

- student-only route boundaries
- standalone `student-web/` app structure
- App Router shell with protected route groups
- Google and Email/Password authentication
- authenticated backend API layer
- Firestore onboarding flow with forced `student` role
- ride request flow with optional scheduling and ride tracking
- browser-native billing and paywall flow for Flutterwave checkout

PMTiles map integration and deployment hardening are still scheduled for later phases.

## Shared Campus Locations

Fixed campus pickup and destination hubs now use a single canonical source:

- edit [pickup_hubs.json](c:/Users/HP/flutter_projects/uniride/data/pickup_hubs.json) only
- mobile reads that file directly
- web syncs it into [campus-hubs.generated.json](c:/Users/HP/flutter_projects/uniride/student-web/lib/data/campus-hubs.generated.json) through `npm run prepare:campus-hubs`

Do not edit the generated web file manually. The web app runs the sync automatically before `dev`, `lint`, `typecheck`, and `build`.

## Environment

Create `.env.local` from `.env.example`.

Required variables:

```bash
NEXT_PUBLIC_API_BASE_URL=
NEXT_PUBLIC_FIREBASE_API_KEY=
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=
NEXT_PUBLIC_FIREBASE_PROJECT_ID=
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=
NEXT_PUBLIC_FIREBASE_APP_ID=
NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=
ADMIN_PANEL_PASSCODE=
ADMIN_SESSION_SECRET=
UNIRIDE_ADMIN_API_SECRET=
```

Admin variables are server-only. `ADMIN_PANEL_PASSCODE` gates the `/admin` login page, `ADMIN_SESSION_SECRET` signs the `HttpOnly` admin cookie, and `UNIRIDE_ADMIN_API_SECRET` is the shared secret used by the web app's admin proxy when it calls the backend admin endpoints.

## Billing Return

For the best Flutterwave return experience, set this backend environment variable on Render:

```bash
UNIRIDE_STUDENT_WEB_BASE_URL=https://your-student-web-origin
```

If it is not set, the backend falls back to its existing `/billing/flutterwave-return` HTML page. When the web app calls billing directly from the browser, the backend can also fall back to the request `Origin` header to build the return URL.

## Run

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Routes

- `/login`
- `/onboarding`
- `/request`
- `/subscription`
- `/settings`
- `/ride/[rideId]`
- `/admin`

## Backend Admin Configuration

To power the `/admin` dashboard, the Render backend also needs:

```bash
UNIRIDE_ADMIN_API_SECRET=your-shared-admin-secret
```

The value on Render must match `UNIRIDE_ADMIN_API_SECRET` in `student-web`.

## Verification

```bash
npm run lint
npm run typecheck
npm run build
```
