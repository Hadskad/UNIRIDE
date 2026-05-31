
A scheduled shared ride should have these stages:

Student schedules ride.
UniRide matches students going the same route around the same time.
Driver accepts the grouped ride.
Before pickup time, students receive reminders.
At scheduled pickup time, driver arrives.
If a student is not there, driver taps “Student not here.”
Student gets a 5-minute grace alert, within this grace window, driver side Mark as no-show button is disabled.
If student arrives within 5 minutes, driver marks “Picked up.”
If student does not arrive after 5 minutes, driver taps “Mark as no-show.”
Student is charged a penalty.
Ride continues with the available passengers.


Note: For shared scheduled rides, matching occurs when route, and time is the same. Matching occurs immediately, but the grouped request should only start to be dispatched 20 minutes before the scheduled time.

Penalty is 50% of the fare

-----------------------------------------------------------------------------.
Best simple driver-side UI

On the driver’s active scheduled ride screen, show the passenger list.

Example:

Scheduled Shared Ride
Faculty Gate → Senate Building
Pickup Time: 8:00 AM

Passengers:
1. Hadid Musbau
   Status: Waiting
   [Call] [Student not here]

2. Aisha Bello
   Status: Waiting
   [Call] [Student not here]




   When driver taps Student not here, the status changes:

Hadid Musbau
Status: Grace period started
Time left: 04:59
[Call] [Picked up] [Mark no-show]   //Through the grace window, the Mark no-show button is disabled


After 5 minutes, the Mark no-show button is enabled. All this should be frontend work


----------------------------------------------------------------------------.


Best student-side flow

At pickup time, if driver taps Student not here, the student receives high urgency FCM:

Your driver is at the pickup point. You have 5 minutes to arrive, or a no-show penalty charge may apply, to cover for your absence.

Inside the app, show a countdown:

Driver is waiting for you

You have 04:32 left to arrive at the pickup point.

Pickup: Hostel Gate
Driver: Musa
Vehicle: Electric Tricycle

[Call Driver]


---------------------------------------------------------------------------.

Best backend logic(before implementing, study what's currently in place, then determine what needs to be added)

Each scheduled passenger should have their own ride status.

Example statuses:

scheduled
driver_arrived
grace_started
picked_up
no_show
cancelled
completed

For each passenger in the grouped ride, store:

passengerRide {
  userId
  scheduledRideId
  pickupLocation
  destination
  scheduledTime
  fare
  penaltyAmount
  status
  graceStartedAt
  graceEndsAt
  pickedUpAt
  noShowMarkedAt
}

When driver taps Student not here, backend does this:

status = grace_started
graceStartedAt = now
graceEndsAt = now + 5 minutes
send notification to student



-----------------------------------------------------------------------.
                                  FLOW
Driver taps Student not here.
Backend starts 5-minute grace.
Student is notified.
After 5 minutes, Mark no-show button enabled
Driver taps Mark no-show.
Backend charges penalty

-------------------------------------------------------------------.
For student cancellation:

Cancellation time	Charge
More than 10 minutes before pickup	Free
Less than 10 minutes before pickup	Small penalty
After driver arrives	No-show penalty










NOTE: IMPLEMENT THE NO-SHOW PENALTY LOGIC IN ALL RIDE REQUEST TYPES, AND DON'T LET PEOPLE REQUEST RIDES WITHOUT HAVING A MINIMUM AMOUNT IN WALLET.