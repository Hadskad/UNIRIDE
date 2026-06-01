Private on-demand ride

This is the simplest and fastest ride type.

Best positioning (in onboarding screen)

Fastest option when you want to leave immediately.

UX states
Label the Private option as Private(charter/drop)

Show:

Finding a nearby driver
We’re checking drivers close to your pickup point first.


After 30 seconds, show:

Taking longer than usual
Drivers close to you may be busy. You can wait while we search further.

After 60 seconds, show:
Still searching, you would receive a notification once a driver accepts your request.

---------------
No driver found (after search radius completes)

Show:

No driver found nearby
We couldn’t find an available driver around your pickup point.

Additional Actions:

Schedule for later


This is important: never leave the user at a dead end.

----------------------------------------------------------------------------.

Private scheduled ride

This is one of UniRide’s strongest features.

Best positioning

Plan your movement before lecture time.

UX states
1. User schedules ride
If the user selects the Schedule ride option, the Request Ride button should be labelled Schedule Ride instead.
After clicking the button, show the below popup message 
“Be ready on or before your pickup time to avoid penalty charges.”

For private scheduled rides, the user isn't taking to the waiting for driver screen(the request isnt also sent to drivers immediately) immediately.

The user should be taken to the below screen first.

Show:

Ride scheduled successfully
Your ride is booked for [time booked]. A driver will be assigned to you 10 minutes before your pickup time so your driver arrives at the right moment.


Actions:
View ride details
Edit schedule
Cancel ride
Add reminder (this button sets local alarm for 20 minutes before selected pickup time)

Also show a countdown:

Pickup in x hours x minutes

Before dispatch.


Driver search begins:

20 minutes before pickup, user ride state changes to searching for rider, and user is navigated to searching for rider screen.



Driver assigned: User ride state changes to ride matched, and is navigated to ride matched screen. the reason why ride state changes firs is so even if the user is out of the app, and opens it, the user lands on the right screen because the backend ride state is accurate.


Driver arrived: This will be triggered by the driver manually, from the active ride screen. An I'm Here(the buttonn should be labelled in hausa, i.e Na Iso) button will be displayed on the driver active ride screen. On first press, the ride state is updated to driver-waiting, and a high urgency FCM notification is sent to the rider saying "Rider is at your pickup point, click this notification to view more details". The notification navigates to the user side ride matched screen.

After the driver clicks the I'm Here button, the button label now changes to Notify User, which can be clicked multiple times with rate limit. onpressed, an FCM is sent to the user with the below message

Your driver has arrived
Please proceed to the pickup point. You have a 5-minute grace window, until penalty charge.


Show a calm countdown if possible

Grace time left: 4:32

---------------------------------------------------------------------------.
Shared on-demand ride


First scren navigated to is the Waiting for match screen.
Waiting for match

Show:

Looking for students going your way
We’re checking for other students with a similar route.

Show useful details:

Route
Seats requested
Waiting time
Match progress

Example:

2 more seats needed

or:

Looking for 1 more passenger

Actions:

Switch to private ride
Edit destination/pickup
Cancel


After 60–90 seconds:
No shared match yet
Students going your way may not be available right now.

Suggestions:

“Switch to private ride to leave now”
“Wait a little longer”




Match found

Show:
already implemented searching for driver screen


Show:

Number of passengers
Pickup point
Fare
Driver search status



Driver assigned

Show:
Already implemented screen for driver accepted shared ride request

Add:

Driver info
Passenger count, not necessarily names for privacy
ETA
----------------------------------------------------------------------------.
4. Shared scheduled ride

This is probably the most powerful but most complex ride type.

Best positioning

Cheaper planned movement before lectures.

This is perfect for students going from hostels/gates to lecture areas.

UX states
User selects shared scheduled


Waiting for match after scheduling

This is important. Matching may not happen immediately.

Show: already implemented waiting for match screen optionally add the below if necessary

Looking for shared ride partners
Your request is saved. We’ll match you with students choosing a similar route and time.

Show:

Pickup
Destination
Scheduled time
Seats needed


Action Buttons:

Switch to a Private scheduled ride
Edit time
Cancel
----------------------------
No match yet, but time is still far
Show:

Still watching for matches
Your ride is scheduled, and we’re still checking for students going your way. Don't fret, there's still time.

This is calming because it tells the user the app is active.

Close to pickup time and no match

This is where smart suggestions matter a lot.

Maybe 20–30 minutes before pickup:

No shared match yet
We haven’t found enough students for this shared ride.

Suggestions:

“Switch to private scheduled ride”
“Change scheduled time slightly to [suggest a time(query backend to check which time has requests waiting for match, close to selected time)]” 

-----------------
Match confirmed

Show:

Shared ride confirmed
You’ve been matched with students going your way. Driver assignment will begin closer to pickup time.

Again, explain why driver is not assigned immediately:

“Drivers are assigned closer to pickup time so they arrive when needed.”

Driver assignment starts

Show:

Finding driver for your scheduled shared ride
Your group is ready. We’re now looking for a driver.

Driver assigned

Show:

Driver assigned
Your shared scheduled ride is ready.

Show:

Pickup time
ETA
Passenger count
Fare
Driver details
Grace window reminder
Passenger misses scheduled time

Smart suggestions you should implement
1. Switch ride type suggestion

When shared is taking too long:

“Need to leave now? Switch to private ride.”

When on-demand has low driver availability:

“Schedule a ride ahead for better reliability.”

When scheduled shared has no match:

“Switch to private scheduled to keep your pickup time.”

3. Time adjustment suggestion


For shared scheduled:

“A nearby time has more students. Change from 8:00 AM to 8:10 AM?”

This can be implemented by querying the backend for closeby time with traffic.



Other UX optimizations beyond suggestions
1. Use progress stages

Instead of one loading screen, show steps:

For on-demand:

Request created → Finding driver → Driver assigned → Driver arriving → Ride started

For shared:

Request created → Matching passengers → Finding driver → Driver assigned → Ride started

For scheduled:

Scheduled → Matching/Waiting → Preparing driver → Driver assigned → Pickup time

This makes the user feel progress.

2. Use calm microcopy

Bad:

“No driver found.”

Better:

“Drivers nearby are currently busy. We’re expanding the search.”

Bad:

“Match failed.”

Better:

“We couldn’t find students going your way at this time.”

Bad:

“You will be penalized.”

Better:

“Late arrival after the grace window may incur penalty charges.”

3. Show time expectations
 Suggest how we implement this

Users hate uncertainty.

Show:

Pickup countdown
Matching time remaining
Grace window countdown
Scheduled ride countdown

Even if the estimate is not perfect, it is better than silence.

4. Give fallback options before failure

Do not wait until the ride fails before helping.

Example for shared on-demand ride:

After 2 minutes:

“Still looking for shared passengers.”

After 10 minutes:

“Want to switch to private and leave now?”

After 15 minutes:

“No shared match yet. You can keep waiting or schedule for later.”


6. Show clear cancellation policy

Before user confirms scheduled ride:

“You can cancel freely before driver assignment. Late cancellation after assignment is not allowed.”

This prevents anger later.



10. Add reminders for scheduled rides

For scheduled rides:

30 minutes before
10 minutes before
Driver assigned
Driver nearby
Driver arrived

Message:

“Your UniRide pickup is in 10 minutes. Please start moving to your pickup point.”




               RECOMMENDED RIDE STATES

               Private on-demand
draft
searching_driver
driver_assigned
driver_arriving
driver_arrived
in_progress
completed
cancelled
no_driver_found

              Private scheduled  
scheduled
preparing_dispatch
searching_driver
driver_assigned
driver_arriving
driver_arrived
in_progress
completed
cancelled
schedule_expired
no_driver_found

              Shared on-demand
waiting_for_match
match_found
searching_driver
driver_assigned
driver_arriving
driver_arrived
in_progress
completed
cancelled
match_failed
no_driver_found

              Shared scheduled
scheduled_waiting_for_match
match_confirmed
preparing_dispatch
searching_driver
driver_assigned
driver_arriving
driver_arrived
in_progress
completed
cancelled
match_failed
fallback_required
no_driver_found


---------------------------------------------------------------------------------.

                                DRIVER SIDE UI/UX OPTIMIZATION
Clear ride request card

When a request comes in, the driver should instantly see:

Pickup location
Destination
Ride type: Private / Shared / Scheduled
Number of passengers
Time: now or scheduled time, boldly visible


2. Accept button

3. Call User button

Very important.

Once the driver accepts, show:

Call User
Notify User


For shared rides, show passenger list:

Passenger 1 — Call 
Passenger 2 — Call
Passenger 3 — Call
Passenger 4 — Call
Passenger 5 — Call

But avoid exposing too much personal info if not necessary. Phone number can be hidden behind the call button.

4. Notify User button

This is good. But do not make it just one generic button. Give the driver quick notification options.

Example:

I’m on my way/ Ina hanya
I’m nearby/ Na kusa
I have arrived/ Na iso
Please come to pickup/ Kazo, ina jira
I’m waiting/ Ina jiran ka -- this button triggers grace time, and activated Mark no show button after grace time

This is faster than typing and keeps communication controlled.

5. Arrived button

Very important for the 5-minute grace window.

Driver taps:

I Have Arrived

Then the user receives:

“Your driver has arrived. Please proceed to pickup. Grace time: 5 minutes.”

This also starts your waiting timer in the backend.


7. Mark passenger as No-show

For scheduled rides especially, after the grace window ends, the driver needs a button:

Mark No-show

This should only become active after the 5-minute grace period.

For shared rides:

Mark Passenger No-show

Then the ride can continue with the available passengers.

8. Complete Ride button

At destination:

Complete Ride

Then payment/earning is finalized.

The driver should see:

Ride completed
Earning: ₦___
Added to wallet

10. Driver earnings clarity

Drivers care about money. After each ride, show:

Ride fare
Pickup allowance, if any
UniRide/service deduction, if applicable
Final earning
Wallet balance

Do not hide earnings from drivers. Hidden earnings cause distrust.

11. Scheduled ride reminder

For scheduled rides accepted ahead of time, drivers need reminders:

10 minutes before
You have a passenger to pick at [pickup] by [time]/ Akwai passenger da zaka dauka a [pickup] zuwa [time]


Final important features only

If you want the core essentials, build these first:

Accept/Decline ride
Distance to pickup + estimated earning
Call User
Quick Notify buttons
I Have Arrived button
No-show button after grace window
Complete Ride button
Earnings summary after ride







EXTRAS: Make the withdrawal flow data interface production ready. 