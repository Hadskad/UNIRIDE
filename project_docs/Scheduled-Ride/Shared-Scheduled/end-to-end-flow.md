one main “Scheduled Ride Status” screen
Don’t use multiple screens after booking. Use one screen that updates based on the ride state.
Multiple screens will make the flow feel complicated. A single status screen gives the user one place to check everything.
The Schedule Confirmed screen can update from:
Scheduled confirmed
↓
Driver assignment pending
↓
Driver assigned
↓
Pickup time approaching
↓
   Grace window-> missed ride if driver marks user as no-show(the button is            

   yet to be implemented on the driver side).
↓
Ride active
↓
Ride completed
But the user stays on the same screen.
________________________________________
User Flow
1. User selects ride details
The user selects:
Pickup
Destination
Shared Scheduled Ride
Date
Batch time: 6:00am / 6:20am / 6:40am
Seat count
Then taps:
Schedule Ride
________________________________________
2. Backend checks capacity immediately
When user taps Schedule Ride, the backend checks:
Is this time batch still available?
Case A: Batch has space
The user sees:
Schedule Confirmed
This should be instant and reassuring.
Case B: Batch is full
The user should not enter the status screen yet.
Show a simple alternative screen/sheet:
6:20am is full

You can switch to 6:00am or 6:40am.
Buttons:
Switch to 6:00am
Switch to 6:40am
Cancel
Once they choose an available time, then show the confirmation screen.
________________________________________
Main Scheduled Ride Status Screen
This is the most important screen.
Initial state: Schedule Confirmed
Screen title:
Schedule Confirmed
Main card:
Your seat has been reserved
Ride details:
Pickup: Hostel Area
Destination: Faculty of Science
Departure: 6:20am
Ride type: Shared Scheduled Ride
Seats: 1
Then show your reassurance messages:
We’ll notify you if anything changes about your ride.
Your driver will be assigned 30 minutes before your pickup time. Check back 30 minutes before your pickup time to see your driver details
Please be at your pickup point on or before your pickup time to avoid missing the ride, which may incur penalty charges.
Note: This initial screen seems to have been implemented.
________________________________________
What the user should not see
Do not show:
Waiting for match
Waiting for students
Waiting for pool to fill
Dispatch not started
Searching later
Those are backend states.
The user should only see calm, useful statuses.
Instead of:
Waiting for match
Show:
Seat reserved
Instead of:
Waiting for dispatch
Show:
Driver assignment pending
Instead of:
Driver search started
Show:
Assigning your driver
________________________________________
Status Screen States
State 1: Scheduled Confirmed
Schedule Confirmed

Your seat has been reserved for the 6:20am shared ride.
We’ll notify you if anything changes.
CTA:
Cancel Ride
Optional:
Change Time
Only allow change/cancel before lock time.
Note: This initial state seems to have been implemented.
________________________________________
State 2: Before Driver Assignment 
This is the same screen, but with a status timeline.
This status timeline triggers when scheduled_confirmed, i.e when grouping completes.
Status: Driver assignment pending
Message:
Your driver will be assigned 30 minutes before your pickup time. You’ll be notified once a driver accepts.
Do not make the user anxious.
________________________________________
State 3: Driver Assignment Starts
When backend dispatch starts: 

Assigning your driver
Message:
We’re assigning a driver for your scheduled ride. Please keep getting ready for pickup.
This should only appear when dispatch has actually started.
________________________________________
State 4: Driver Assigned
Triggered when a driver accepts: 

Backend sends FCM notification saying: Your driver has been assigned, click to see details. 
Screen updates:
Driver Assigned
Driver card:
Driver: Abubakar
Phone: 080...
Vehicle: Tricycle
Plate Number: ABC 123
Ride details:
Pickup: Hostel Area
Departure: 6:20am
Buttons:
Call Driver

Message:
Please be at your pickup point on or before before [scheduled_time] to avoid missing the ride, which may incur penalty charges to cover for the empty seat.
________________________________________
State 5: Pickup Time Approaching
20 minutes to pickup:
1. Backend sends reminder notification saying: Please be sure to be at your pickup point promptly.
2. Screen updates: Pickup is almost time
Message:
Please head to your pickup point now.

Same thing, 10 minutes to pickup.
________________________________________
________________________________________
State 6: Grace Window
At pickup time, if the driver clicks User Not Here button(this button only works when time now>= scheduled time ):
1.	Backend sends notification to the user saying pickup time reached, driver is waiting for 5 more minutes before finally leaving.
Departure time reached
Message:
Your driver will wait for an additional 5 minutes. Please get to the pickup point immediately to avoid missing the ride, and incurring penalty charges to cover for the empty seat.
Countdown:
Grace time left: 04:59
Buttons:
Call Driver
________________________________________
________________________________________
State 9: Ride Completed
Ride Completed
Details:
Fare to be paid: ₦___
Driver: Abubakar
CTA:
Pay(this button navigates to the Pay ride screen)
________________________________________
What happens if matching/driver assignment fails?
This should be handled carefully.
Matching failed:
If ride state doesn’t change to schedule_confirmed(user has been grouped with users going same route and time) 30 minutes before scheduled time
1.	Backend sends notification: We couldn’t find other people going your route, schedule a private ride, or keep waiting
Screen updates:
Then explain simply:
We couldn’t assign enough capacity for this ride. You can switch to another time or request a private ride.
Available times: Backend checks nearest available time with unfilled group just enough for the user to fill, and time is displayed. 
Options:
Switch Time
Request Private Ride
Cancel 

No driver accepts:
If ride state doesn’t change to driver assigned (driver accepted the request) 30 minutes before scheduled time
1.	Backend sends notification: We couldn’t find a driver for your request, schedule a private ride or keep waiting.
Screen updates:
Then explain simply:
We couldn’t find a driver for your request. You could wait 10 more minutes to see if we find any, before deciding to cancel, or request a private ride.
Options:
Request Private Ride
Cancel 

________________________________________
Payment?
Once driver accepts ride, show a pay button below the fare amount displayed


Final MVP UX Decision
Use one main screen after successful scheduling:
Scheduled Ride Status Screen
This screen handles everything:
confirmation
driver assignment
payment status
grace window
ride active
completion
issues
That is better than multiple screens.
The flow becomes:
User schedules ride
↓
Backend checks batch capacity
↓
If available: show Schedule Confirmed
↓
User lands on Scheduled Ride Status screen
↓
Screen updates over time
↓
Driver details appear when assigned
↓
Ride starts
↓
Ride completes
The strongest UX wording is:
“Your seat is reserved. We’ll notify you if anything changes. Your driver details will appear here before pickup time.”
That removes anxiety and keeps the experience simple.

