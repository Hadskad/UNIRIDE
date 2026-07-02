Target shape
At dispatch open:
load all eligible drivers
sort nearest first
create offers for up to MAX_DRIVER_OFFERS_PER_RIDE
if nobody accepts after FALLBACK_DELAY_MS, do one second pass
stop there
No radius expansion. No repeated search steps. No driver-availability-triggered re-entry into the same flow.
Refactor order
Introduce the new dispatch policy configAdd envs:MAX_DRIVER_OFFERS_PER_RIDE
DRIVER_OFFER_FALLBACK_DELAY_MS
optional: ENABLE_ITERATIVE_RADIUS_DISPATCH=false

Wire them in:[server/services/matchingPlanner.js](/C:/Users/HP/flutter_projects/uniride/server/services/matchingPlanner.js)
[server/matchingService.js](/C:/Users/HP/flutter_projects/uniride/server/matchingService.js)


Add a single-pass eligible-driver queryCreate a path that returns:online drivers
fresh locations only
sorted nearest first
capped at MAX_DRIVER_OFFERS_PER_RIDE

Best place:add a new helper in [server/services/matchingPlanner.js](/C:/Users/HP/flutter_projects/uniride/server/services/matchingPlanner.js)

Storage side:either reuse listAvailableDriversWithinRadius with a very large radius temporarily
or better, add a new store method like listAvailableDriversForDispatch

Files involved:[server/services/matchingPlanner.js](/C:/Users/HP/flutter_projects/uniride/server/services/matchingPlanner.js)
[server/storage/supabaseStores.js](/C:/Users/HP/flutter_projects/uniride/server/storage/supabaseStores.js)
[server/storage/sqliteStores.js](/C:/Users/HP/flutter_projects/uniride/server/storage/sqliteStores.js)


Replace the initial dispatch handlerUpdate [server/worker/handlers/rideRequested.js](/C:/Users/HP/flutter_projects/uniride/server/worker/handlers/rideRequested.js)
Remove:buildNotificationSweepConfig
deriveRideSearchWindow
radius-based candidate lookup

Replace with:one-shot eligible driver lookup
one call to dispatchSearchOffers

Keep:offer creation
realtime publication
outbox flow
acceptance flow


Turn searchExpansionDue into a one-time fallback handlerUpdate [server/worker/handlers/searchExpansionDue.js](/C:/Users/HP/flutter_projects/uniride/server/worker/handlers/searchExpansionDue.js)
New behavior:only run once after FALLBACK_DELAY_MS
only if ride is still unaccepted
only notify drivers who have not already been offered

No step increment
No radius widening
After fallback pass, set no further expansion/fallback

Remove driver-availability re-entry into active ride searchUpdate [server/worker/handlers/driverAvailabilityRefreshed.js](/C:/Users/HP/flutter_projects/uniride/server/worker/handlers/driverAvailabilityRefreshed.js)
Lowest-risk option:make it stop dispatching offers for existing rides
keep the location freshness update behavior elsewhere

This is a major queue-noise reduction

Simplify search-state semantics, but keep the shapeKeep rideSearchState so you don’t break surrounding code
But repurpose it to:status
notified driver count
fallback scheduled at / done
last notified at

Stop meaningfully using:currentRadiusMeters
maxRadiusMeters
iterative currentStep/maxStep

Files:[server/worker/handlers/shared.js](/C:/Users/HP/flutter_projects/uniride/server/worker/handlers/shared.js)
[server/storage/sqliteStores.js](/C:/Users/HP/flutter_projects/uniride/server/storage/sqliteStores.js)
[server/storage/supabaseStores.js](/C:/Users/HP/flutter_projects/uniride/server/storage/supabaseStores.js)


Stop scheduling repeated expansion eventsIn the code path that writes next search events, stop enqueuing iterative search.expansion_due
Allow at most one fallback event
Check:[server/worker/handlers/shared.js](/C:/Users/HP/flutter_projects/uniride/server/worker/handlers/shared.js)
storage workflow dispatch methods in [server/storage/sqliteStores.js](/C:/Users/HP/flutter_projects/uniride/server/storage/sqliteStores.js)


Keep acceptance logic unchangedDo not touch:/accept-ride
claim-first-wins logic
terminal state flow

That reduces risk a lot

What not to refactor in this pass
student UI
ride recovery
payment
fare logic
notification payload contracts
driver acceptance API
Tests to update
Remove/replace tests that assert iterative expansion:[server/test/worker-handlers.test.js](/C:/Users/HP/flutter_projects/uniride/server/test/worker-handlers.test.js) search expansion cases
[server/test/notification-service.test.js](/C:/Users/HP/flutter_projects/uniride/server/test/notification-service.test.js) expansion sweep cases
[server/test/matching-planner.test.js](/C:/Users/HP/flutter_projects/uniride/server/test/matching-planner.test.js)

Add tests for:one-pass dispatch caps offers at MAX_DRIVER_OFFERS_PER_RIDE
fallback pass only runs once
fallback does not re-offer to already notified drivers
no offers created from driverAvailabilityRefreshed
acceptance still works normally after initial or fallback pass


--------------------------------------------------------------------
Currently implemented.
In simplified mode, it:loads all currently eligible drivers with fresh locations
sorts them nearest-first
caps them at MAX_DRIVER_OFFERS_PER_RIDE
creates offers in one shot
sets one fallback timer at now + DRIVER_OFFER_FALLBACK_DELAY_MS
see [rideRequested.js (line 73)](C:/Users/HP/flutter_projects/uniride/server/worker/handlers/rideRequested.js:73) and [server/services/matchingPlanner.js (line 162)](C:/Users/HP/flutter_projects/uniride/server/services/matchingPlanner.js:162)

The fallback pass is handled by search.expansion_due:
if no acceptance yet and fallback is still pending, it:gathers already-offered driver IDs
reloads eligible drivers
filters out previously offered drivers
sends one more capped batch
then sets nextExpansionAt = null, so it stops there

that is in [server/worker/handlers/searchExpansionDue.js (line 10)](C:/Users/HP/flutter_projects/uniride/server/worker/handlers/searchExpansionDue.js:10)
A few important details:
Eligible drivers come from driver_locations
only available=true and fresh enough by DRIVER_STALE_MS
nearest drivers are chosen first
Supabase and SQLite both have a dedicated listAvailableForDispatch path:[server/storage/supabaseStores.js (line 1120)](C:/Users/HP/flutter_projects/uniride/server/storage/supabaseStores.js:1120)
[server/storage/sqliteStores.js (line 3954)](C:/Users/HP/flutter_projects/uniride/server/storage/sqliteStores.js:3954)

Also important: I do not see a current worker path that re-dispatches existing rides whenever a driver merely comes online again. So in the simplified flow, dispatch is basically:
initial send
one fallback send
stop
If you want, I can next tell you the exact end-to-end dispatch flow for a shared scheduled ride, from booking -> pool full -> dispatch open -> driver assigned/failure.