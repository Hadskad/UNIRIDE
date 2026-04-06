Recovery Architecture

The right model is: persist the current ride session locally, then rehydrate from backend on app launch before showing the normal home screen.

1. Add a local ride-session store
Create a small persisted session object in local storage, separate from the existing ride request cache.

Suggested fields:

rideId
role → student or rider
phase → waiting, matched, active
updatedAt
Purpose:

this is the app’s “resume pointer”
it tells startup which ride to re-open
2. Student recovery flow
When a student creates a ride:

persist session immediately as:
role=student
phase=waiting
rideId=<requestId>
When backend status changes:

waiting → keep phase=waiting
accepted → update to phase=matched
completed or cancelled → clear session
On app launch:

if a student session exists:
load local ride from SQLite
sync pending if needed
fetch latest backend ride status
route accordingly:
waiting → WaitingForDriverScreen
accepted / assigned → RideMatchedScreen
completed / cancelled → clear session and continue to StudentHome
3. Rider recovery flow
When a rider accepts a ride:

persist session immediately as:
role=rider
phase=active
rideId=<rideId>
When rider completes/cancels:

clear session
On app launch:

if a rider session exists:
fetch latest backend ride status for that ride
if still assigned/active for that rider → reopen ActiveRideScreen
if released, cancelled, or completed → clear session and continue to rider home
This is critical because rider state is currently only in memory.

4. Startup bootstrap routing
Add a launch-time recovery coordinator before normal shell rendering.

Flow:

auth/profile loads
app checks for persisted ride session
if no session → normal home
if session exists → validate against backend/local cache
route to recovered screen
if validation fails safely → clear stale session and continue normally
This should happen once during app startup, not after the user already lands on home.

5. Notification coordination
Notification routing should reuse the same recovery mechanism, not bypass it.

Meaning:

notification tap can write/update the same ride session
startup and notification deep-link both go through one centralized “resolve ride route” path
That avoids split logic.

6. Backend truth rules
Recovery must trust backend state over local state.

Examples:

local says rider has active ride, backend says completed → clear local session
local says student waiting, backend says accepted → route to matched
local says waiting unsynced, backend has no ride yet → stay on waiting and continue sync
7. Session clear rules
Clear persisted ride session when:

ride becomes completed
ride becomes cancelled
rider releases ride back to waiting
backend says ride no longer belongs to current user
account logs out / deletes account
8. Minimal implementation pieces
Concretely, this would require:

a new local service, e.g. RideSessionService
bootstrap integration in app startup/root
student flow updates to write/advance/clear session
rider flow updates to write/clear session
recovery router to map backend status → correct screen
9. Recommended screen mapping
Student

waiting → WaitingForDriverScreen
accepted / matched → RideMatchedScreen
completed / cancelled → clear and go home
Rider

assigned/accepted/in progress → ActiveRideScreen
waiting/cancelled/completed → clear and go home
10. Important limitation to solve
For rider recovery, ActiveRideScreen currently depends on a full RideOffer object passed from the list screen. That is not good for restore.
So recovery likely needs:

either a backend “ride details by id” path for riders
or reuse ride-status with enough fields to rebuild the active ride screen safely
That is the main architectural gap.

Recommendation
This is the correct production-safe shape:

persist current ride session
recover from backend truth at startup
centralize routing
clear stale sessions aggressively