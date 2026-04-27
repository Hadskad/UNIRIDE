# Target Architecture

I recommend this target state:

## Render API remains the command plane

Keep all writes through your existing backend:

- create ride
- accept ride
- update ride status
- post driver location

Keep snapshot/fallback reads through the backend:

- GET /rides/current
- GET /rides/current-driver
- GET /ride-status/:rideId
- new GET /driver-offers/snapshot

## Supabase becomes the realtime delivery plane

Use Supabase Realtime Broadcast, not Postgres Changes, as the primary realtime transport.

Supabase explicitly recommends Broadcast for scalability and security-sensitive use cases, while Postgres Changes is the simpler option.
Source: Supabase Realtime Architecture

## Hybrid event flow

- API writes source-of-truth rows in Postgres.
- API also writes an outbox/event row.
- A worker consumes events and updates:
  - driver_offers
  - ride search/expiry state
  - notifications
- The worker or DB function publishes sanitized Broadcast messages to private channels.
- Mobile clients subscribe to those channels.
- Polling remains only as fallback/recovery.

## Realtime channels

- Driver offers: driver:{uid}:offers
- Ride state: ride:{rideId}:state

## No direct client writes to realtime

- Clients subscribe only.
- Server/database publishes all realtime messages.
- No client-originated broadcast messages.
- No Presence initially.

## Why this architecture

- It matches Supabaseâ€™s guidance to prefer Broadcast over Postgres Changes for scalable, secure realtime.
- It keeps your existing Render backend as the trusted write path.
- It reduces polling without forcing a big-bang removal of polling.

# Security Model

## Identity

- Keep Firebase Auth as the user identity provider.
- Integrate Firebase as third-party auth for Supabase.
- Supabase docs require a role claim, typically authenticated, in the third-party JWT.

Source: Supabase Third-Party Auth with Firebase

## Client credentials

Flutter app gets only:

- Supabase URL
- Supabase publishable/anon key
- Firebase user JWT

Flutter app must never hold:

- Supabase service-role key
- Firebase Admin credentials

## Realtime authorization

- Use private channels only.
- Supabase Realtime Authorization uses RLS on realtime.messages.
- Supabase docs recommend private channels plus authorization policies for Broadcast.

Sources:

- Broadcast Guide
- Realtime Authorization

## Channel access rules

- A user may subscribe to driver:{uid}:offers only if uid == auth.uid().
- A user may subscribe to ride:{rideId}:state only if they are the student or assigned driver for that ride.
- Implement this with helper SQL functions and a single auditable policy on realtime.messages.

## Table exposure

- Best-practice target: clients do not query internal business tables directly.
- Realtime is direct from Supabase.
- Normal reads/writes stay through Render.

Internal tables such as:

- outbox_events
- worker_jobs
- ride_search_state
- delivery/audit tables

should live in a non-exposed private schema.

## Payload minimization

- Do not broadcast full row images to clients.
- Use realtime.send() with curated JSON payloads, not raw table-change payloads.

This is my architectural recommendation based on Supabaseâ€™s Broadcast model and the principle of least privilege. Supabase docs note realtime.send() is the flexible Broadcast path.
Source: Broadcast Guide

## PII handling

- Driver offer events must not include student phone or unnecessary personal data.

Offer payload should include only what the driver needs before acceptance:

- rideId
- pickup/destination display info
- timing
- fare preview if needed

Student/driver contact details should only be delivered after authorization via accepted-ride state.

## JWT lifecycle

- Supabase notes realtime clients are disconnected when JWTs expire if a fresh token is not provided.
- The app must refresh Firebase tokens and refresh/reconnect Supabase realtime auth on token change.

Source: Realtime Authorization

# Target Data/Service Layout

## Render API

- trusted command handlers
- fallback snapshot endpoints

## Render Worker

- consumes outbox
- creates/updates driver_offers
- expires offers
- sends FCM
- publishes realtime events

## Supabase Postgres

- source of truth
- rides
- driver_locations
- driver_offers
- ride_search_state
- outbox_events

## Supabase Realtime

- private Broadcast channels

## Firebase

- Auth
- FCM wake-up/background delivery only

# What We Will Not Do

- No public realtime channels
- No service-role key in mobile
- No direct client writes to Broadcast channels
- No Postgres Changes subscriptions on broad/shared tables as the primary model
- No full-row broadcast payloads
- No trust in notification payloads as authoritative state

# Finalized Decisions

- Primary realtime transport: Supabase Broadcast
- Auth model: Firebase Auth integrated into Supabase third-party auth
- Write path: Render only
- Realtime publish path: worker/database only
- Fallback: existing polling/snapshot endpoints remain
- Client DB access: realtime only, not general table querying
- Channel model: per-driver and per-ride private channels
- Security basis: RLS on realtime.messages + least-privilege payloads

# One Important Note

Supabaseâ€™s hosted third-party auth integration already rejects unrelated Firebase project JWTs before they reach the database. For defense in depth, you can still add issuer/audience helper checks in your SQL policies, but that is optional on hosted Supabase.

Source: Supabase Third-Party Auth with Firebase
