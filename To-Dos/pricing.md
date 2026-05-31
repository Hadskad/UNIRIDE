Limit which drivers can receive the request first

Example dispatch logic:

First 20 seconds: drivers within 1Km
Next 20 seconds: drivers within 2km
Next 20 seconds: drivers within 3km
expand to 4km or more only if necessary

This way, most rides are accepted by nearby drivers, so the pickup cost stays low naturally.



Final recommendation

Do not fully remove the driver-to-pickup logic.

Instead:

Remove it from the user-facing breakdown, keep it in the backend, and use dispatch radius + pickup compensation to protect drivers.

That is the best practice.


NOTE, CALCULATE STRAIGHT LINE DISTANCE CONVERSION BY MULTIPLYING BY 1.5. I.E 300M STRAIGHT LINE IS 450M REAL ROUTE.
the simple rule is 100 naira for every 1km farther a driver is from pickup.

keep routes pricing hardcoded in backend.