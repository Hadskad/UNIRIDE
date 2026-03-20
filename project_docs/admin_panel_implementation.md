Best structure

Use one Admin Home screen with 4 cards.

1. Admin Home

This is the entry screen.

Sections on it

Pending Rider Approvals

Active Rides

Pickup Points Review

Users / Riders Management

Top bar

Title: Admin Panel

Small stats row:

Pending riders

Active rides

Reported users

Pending pickup points

This should feel clean, not overloaded.

Screen-by-screen design
2. Rider Approval Screen

This is probably the most important admin screen.

What it shows

A list of rider applications.

Each rider card should contain:

Full name

Phone number

Keke identifier / plate number

Date applied

Status badge: Pending

Actions

Approve

Reject

View details

Rider details modal/screen

When admin taps a rider:

Full name

Phone

Plate number

Vehicle color

Optional photo

Date joined

Approval notes

Decision buttons

Approve Rider

Reject Rider

Suspend Rider

3. Users / Riders Management Screen

This is where you control accounts after approval.

Tabs

Students

Riders

Each user row shows

Name

Phone

Role

Status: Active, Suspended, Pending

Date joined

Actions

View profile

Suspend

Reactivate

Delete account later if needed

For riders, add:

Total rides completed

Current online/offline status

This screen should help you quickly deal with abuse or fake riders.

4. Pickup Points Review Screen

This handles custom user-added locations.

What it shows

A list of submitted pickup points.

Each row/card:

Pickup name

Coordinates

Submitted by

Date submitted

Small map preview or location icon

Actions

Approve

Reject

Rename before approval

Good workflow

When approved:

it becomes part of the shared pickup hubs

When rejected:

it stays hidden from everyone else

This prevents map clutter and silly location names.

5. Active Rides Monitor Screen

This gives you operational visibility.

What it shows

A list of rides currently happening or waiting.

Each ride card:

Ride ID

Student name

Rider name if assigned

Pickup

Destination

Status

Time created

Status colors

Waiting → yellow

Accepted → blue

In progress → green

Cancelled → red

Completed → grey

Actions

View details

Cancel ride manually

Flag ride

Contact rider/student later if needed

For MVP, list view is enough.
You do not need a live admin map yet.

Recommended admin flow
Rider approval flow

Rider signs up

Rider status becomes pending

Admin opens Rider Approval Screen

Admin reviews rider

Approves or rejects

Only approved riders can go online

This is a must for safety.

Pickup point moderation flow

User adds custom pickup point

It is saved with status pending

Admin reviews it

Approve → visible to all

Reject → not shared

Abuse control flow

User or rider is reported

Admin opens Users Management

Suspends account

Suspended rider cannot accept rides

Suspended student cannot request rides if needed

Data model changes needed

You’ll need a few admin-related fields.

Riders / users

Add fields like:

{
  "role": "rider",
  "approvalStatus": "pending",
  "isSuspended": false
}

Possible values:

pending

approved

rejected

Pickup points
{
  "name": "Block C Front",
  "lat": 11.85,
  "lng": 13.15,
  "createdBy": "user123",
  "reviewStatus": "pending"
}

Possible values:

pending

approved

rejected

Rides

You already have ride status, so admin mostly reads those.

How it should look visually
Design style

Since UniRide is simple, the admin should also be simple.

Use:

clean cards

white/light background

blue for actions

yellow for pending

red for danger actions

large touch targets

Avoid:

too many charts

complex tables on mobile

trying to build a desktop-style dashboard in the app

Best place for admin panel

You have 2 good options:

Option A — Inside the app

Hidden role or hidden route for admin.

Example:

only accounts with role = admin can open Admin Panel

This is fastest.

Option B — Separate web admin panel

Better long term, but slower right now.

For your speed goal, use Option A first.

Minimum production-ready admin version

If you want the absolute smallest useful admin panel, build only:

Pending Riders

Pending Pickup Points

Active Rides

Suspend User

That alone is enough to control the system.

Recommended screen order to design first

Start with these in order:

Admin Home

Rider Approval Screen

Pickup Points Review Screen

Active Rides Screen

Users Management Screen

That order matches importance.

My recommendation

Do mobile admin first, not web admin.

Why:

faster to ship

same Flutter codebase

enough for MVP

you can manage UniRide from your own phone