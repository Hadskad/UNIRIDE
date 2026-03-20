1. Onboarding & User Type Selection

Goal: Identify user type and prepare app for offline map.

Flow:

Splash screen → small logo, app name.

User type selection:

Student

Keke Rider

Optional registration / login

MVP: simple phone number + name (no passwords yet)

Store locally for offline use

Download offline map tiles of Unimaid campus

Show progress bar if needed

2. Student Flow

Goal: Request a keke quickly.

Flow:

Offline map display (campus + preloaded points like hostels, gates, library)

Select pickup location:

Tap on map OR choose from preloaded points

Send request:

If offline → queue request locally

If online → send request to Firebase Firestore with:

User ID

Pickup location coordinates

Timestamp

Wait for rider assignment:

Student sees “Searching for nearby keke…”

Rider accepts:

Student sees rider info: name, phone, pickup ETA (optional)

Communication:

MVP: call button to contact rider

3. Keke Rider Flow

Goal: Accept student ride requests efficiently.

Flow:

Rider dashboard:

Shows map with last known location

Shows list of pending requests nearby (requires internet)

Accept request:

Update request status in Firestore → “assigned”

Student sees rider info

Optional:

Call student to coordinate pickup

4. Map & Locations

Goal: Offline-first with simple sharing.

Flow:

Preloaded map tiles (OpenStreetMap)

Preloaded key locations → students can select from them

Add new location:

Saved locally if offline

Syncs automatically when internet is available so everyone can see it

5. Offline Handling

Map always works offline

Preloaded points always visible

Requests queued if no internet → auto-send when online

6. Data Flow Summary

Student request → Firebase Firestore → Rider → Student gets assigned

Only location updates and ride requests need internet

Everything else (map, preloaded points) works offline







Test instructions (no builds)
Backend:
Set GOOGLE_APPLICATION_CREDENTIALS (ADC) and run node server.js.
Flutter:
Run with --dart-define=UNIRIDE_API_BASE_URL=http://<server>:3000
Sign in on two devices/emulators: one student, one rider.
Ensure rider sets ONLINE (so location posts) and grants notification permission.
Create ride request → rider receives push.
Accept ride on rider → student receives push; tapping opens WaitingForDriverScreen(requestId).
Complete ride (or cancel) → student receives push.