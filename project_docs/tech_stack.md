1. Frontend (App)

Flutter ✅

Single codebase → works on Android + iOS

Offline map support via packages like flutter_map or mapbox_gl

Easy UI for low-end devices

2. Backend / Database

Firebase (Firestore + Auth + Cloud Messaging) ✅

Firestore → stores requests, riders, and synced locations

Firebase Auth → simple phone-number login

Cloud Messaging → push notifications for riders

Offline support → Firestore caches requests locally until online

3. Map

OpenStreetMap tiles + Flutter Map ✅

Free, open source

Works offline

Lets you preload campus map + key points

Later, can upgrade to Mapbox if you want fancy styling

4. Optional Extras

Dart packages for offline queue: hive or sqflite to store unsent requests

Phone call / SMS integration: for rider ↔ student contact