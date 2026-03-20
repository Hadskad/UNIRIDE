Recommended execution order

Phase 1 — Architecture cleanup first

Do these first:

confirm REST is canonical

remove Firestore ride-request path

simplify DI/bootstrap/app controller

Why first?
Because this prevents you from polishing the wrong system.

Phase 2 — Complete the ride contract

Then do:
4. add driverName + driverPhone
5. update backend /accept-ride
6. update /ride-status/:rideId
7. patch Flutter model + SQLite migration
8. patch waiting screen

Why now?
Because this directly improves the core user experience.

Phase 3 — Clean user-facing UX

Then:
9. remove fake placeholders
10. remove “Reset” dev actions
11. improve wording
12. align branding basics

Why here?
Because once architecture and contract are stable, UI cleanup becomes safer.

Phase 4 — Production Backend Hardening (Implementation Spec)
Current state (important context)

Your backend currently:

Express server

rides stored in memory

no authentication on endpoints

minimal validation

simple console logs

This works for testing but is not safe for production.

The goal of this phase is minimum viable production safety, not a full enterprise system.

13. Add persistence (required)
Problem

Right now rides exist only in memory:

const rides = {}

If the server restarts:

all rides disappear

That is unacceptable for production.

Solution

Add SQLite persistence (simplest reliable option).

Do NOT jump to complex infrastructure yet.

Install dependency
npm install better-sqlite3
Create database module

Create:

server/db.js

Example structure:

const Database = require("better-sqlite3")

const db = new Database("uniride.db")

db.exec(`
CREATE TABLE IF NOT EXISTS rides (
  id TEXT PRIMARY KEY,
  pickupName TEXT,
  pickupLat REAL,
  pickupLng REAL,
  destinationName TEXT,
  status TEXT,
  driverId TEXT,
  driverName TEXT,
  driverPhone TEXT,
  createdAt INTEGER
)
`)

module.exports = db
Update ride controller

Instead of storing rides in memory:

rides[ride.id] = ride

store them in SQLite:

db.prepare(`
INSERT INTO rides
(id, pickupName, pickupLat, pickupLng, destinationName, status, createdAt)
VALUES (?, ?, ?, ?, ?, ?, ?)
`).run(...)
Update endpoints to read from DB

Example:

/available-rides
SELECT * FROM rides
WHERE status = 'waiting'
/ride-status/:id
SELECT * FROM rides
WHERE id = ?
14. Verify Firebase ID tokens (auth protection)
Problem

Right now anyone can call your API.

Someone could run:

curl -X POST /accept-ride

and hijack rides.

Solution

Verify Firebase ID tokens on sensitive endpoints.

Install dependency
npm install firebase-admin
Initialize Firebase Admin

Create:

server/firebase.js

Example:

const admin = require("firebase-admin")
const serviceAccount = require("./serviceAccount.json")

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
})

module.exports = admin
Create auth middleware
server/authMiddleware.js

Example:

const admin = require("./firebase")

async function verifyToken(req, res, next) {
  const header = req.headers.authorization

  if (!header) {
    return res.status(401).send("Missing auth header")
  }

  const token = header.replace("Bearer ", "")

  try {
    const decoded = await admin.auth().verifyIdToken(token)
    req.user = decoded
    next()
  } catch {
    res.status(401).send("Invalid token")
  }
}

module.exports = verifyToken
Protect sensitive routes

Apply middleware to:

POST /driver-location
POST /accept-ride
POST /ride-status-update
POST /ride-requests

Example:

app.post("/accept-ride", verifyToken, acceptRideHandler)
15. Add rate limiting
Problem

Someone could spam your API.

Example:

1000 ride requests per second

This could crash the server.

Solution

Add request rate limiting.

Install:

npm install express-rate-limit
Configure limiter

Example:

const rateLimit = require("express-rate-limit")

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120
})

app.use(limiter)

This means:

max 120 requests per minute per IP
16. Add structured logging
Problem

Right now logs look like:

Ride accepted
Driver updated

That is not useful for debugging production issues.

Solution

Use a structured logger.

Install:

npm install pino
Create logger
server/logger.js

Example:

const pino = require("pino")

const logger = pino({
  level: "info"
})

module.exports = logger
Use logs in controllers

Example:

logger.info({
  event: "ride_accepted",
  rideId,
  driverId
})

This produces logs like:

{
 "event": "ride_accepted",
 "rideId": "123",
 "driverId": "driver_1"
}

Much easier to debug later.

Optional but very helpful

Add a health endpoint:

GET /health

Example response:

{
 "status": "ok"
}

Useful for uptime monitoring.

Final backend architecture after Phase 4
Flutter app
   ↓
REST API (Express)
   ↓
Auth verification (Firebase)
   ↓
Rate limiting
   ↓
Controllers
   ↓
SQLite database

With structured logs.

Phase 5 — Validation gates

Finally:
17. flutter analyze
18. flutter test
19. release build test
20. full offline → online → driver accept → status propagation test