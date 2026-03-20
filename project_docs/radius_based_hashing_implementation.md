MPLEMENTATION PLAN

Uber-like Keke App (Radius-Based Matching, No Geohashing)

PHASE 0 — Clear MVP Scope (lock this first)

We are building:

Student requests a keke from a pickup point

Riders see requests

Rider accepts → student gets rider info

No payments, no live tracking, no routing

Matching logic:

Simple distance calculation (radius-based)

OR ultra-MVP: show all requests to all riders

PHASE 1 — Data Models (Very Important)
1️⃣ Users
users/{uid} {
  name: string
  phone: string
  role: "student" | "rider"
  lat: number
  lng: number
  isAvailable: boolean   // riders only
  updatedAt: timestamp
}
2️⃣ Ride Requests
rideRequests/{requestId} {
  studentId: string
  pickupLat: number
  pickupLng: number
  status: "pending" | "accepted" | "completed"
  createdAt: timestamp
  riderId: string?   // null until accepted
}

That’s it.
No geohash. No complex indexing.

PHASE 2 — Location Handling
Student side

Get GPS location (for reference only)

Student selects pickup point:

Tap on map OR choose predefined point

Save pickup coordinates

Rider side

Rider app updates:

lat, lng, isAvailable = true

Update every:

App launch

App resume

Manual “I’m available” toggle

PHASE 3 — Sending a Ride Request (Student)
Step-by-step

Student selects pickup point

App creates a rideRequests document:

status = "pending"

Upload to Firestore

Student UI switches to:

“Searching for nearby keke…”

That’s all.

PHASE 4 — Finding Nearby Riders (Core Logic)
OPTION A — Recommended MVP (Fastest)

No filtering at all

Riders listen to:

rideRequests where status == "pending"

First rider to accept wins

✅ Pros:

Ships in hours

Zero math

Zero performance issues

❌ Cons:

Riders may see requests far away (acceptable for campus MVP)

OPTION B — Radius-Based Filtering (Still Simple)

This is what you asked for 👇

Step 1: Fetch available riders

Query:

users where role == "rider" and isAvailable == true
Step 2: Calculate distance in app

Use Haversine distance (library or helper function):

Inputs:

Student pickup (lat1, lng1)

Rider location (lat2, lng2)

Output:

Distance in meters

Step 3: Filter

Keep only riders within radius:

radius = 1000 meters
Step 4: Notify or show request

Only those riders:

See the request

Or receive notification

PHASE 5 — Accepting a Request (Rider)

Rider taps Accept

App updates request:

status = "accepted"
riderId = rider.uid

Rider sets:

isAvailable = false

Firestore updates instantly

PHASE 6 — Student Receives Match

Student listens to their request document.

When:

status == "accepted"

Show:

Rider name

Rider phone number

Call button

No map tracking yet.

PHASE 7 — Completing Ride (Optional MVP+)

After ride:

Rider taps Complete

Update:

status = "completed"

Rider sets:

isAvailable = true
PHASE 8 — Offline Handling (Simple Version)
What works offline:

Map viewing

Pickup selection

UI navigation

If student sends request offline:

Save request locally

Upload when internet returns

Firestore already helps with this.

PHASE 9 — Order of Implementation (Very Important)

Build in this exact order:

Firebase setup

User roles (student / rider)

Location capture

Send ride request

Rider sees requests

Accept request

Student sees rider

Stop. Ship.

PHASE 10 — When to Upgrade Later

Only add geohashing when:

Many riders

Performance slows

Too many notifications

Until then, radius filtering is perfect.