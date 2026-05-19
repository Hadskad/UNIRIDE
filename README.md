# UniRide

**UniRide** is a digital campus transportation system built for the University of Maiduguri.  
It helps students request campus rides, connect with available drivers, and move around school more easily, especially in areas and times where finding a napep/keke is difficult.

UniRide is designed around a real transportation problem on campus: students often struggle to find rides at specific locations such as hostels, gates, quarters, and other busy campus points. The goal of UniRide is to make campus mobility faster, more organized, and more reliable.

---

## Overview

UniRide allows students to request rides from their mobile phones while available drivers receive and accept ride requests.

The system is being built as a real-world production application, not just a demo project. It has already gone through beta testing with real users and is currently being hardened for production deployment on the Google Play Store.

---

## Current Status

- Mobile app is ready for production preparation
- Beta testing has been carried out with real users
- Core ride request flow has been implemented
- Driver-side request acceptance flow has been implemented
- Architecture is currently being improved for reliability and scalability
- Wallet and in-app payment system is planned, In Sha Allah

---

## Key Features

### Student Side

- Select pickup location
- Select destination
- Request a ride
- Track ride request status
- View active ride information after a driver accepts
- Access ride-related actions from the active ride screen

### Driver Side

- Receive ride requests
- View pickup and destination details
- Accept ride requests
- View active ride details
- Contact passengers when needed
- Complete rides

### Backend Logic

- Ride requests are saved to the backend
- Requests are marked as waiting for driver match
- Nearby/available drivers can be notified
- Driver acceptance updates the ride status
- Student and driver screens update based on ride state

---

## Planned Features

- In-app wallet system
- Student wallet funding
- Driver wallet balance
- Driver withdrawals
- QR code ride payments
- Commission deduction for UniRide
- Improved driver matching logic
- Push notification improvements
- Stronger production monitoring and error handling
- Admin dashboard for transport management
- Offline-first improvements for unstable network conditions

---

## Tech Stack

### Mobile App

- Flutter
- Dart

### Backend / Cloud

- Firebase Authentication
- Cloud Firestore
- Firebase Storage
- REST API integration
- Node.js / Express.js backend components

### Tools

- Git & GitHub
- VS Code
- Android Studio
- Google Play Console
- Render
- Postman

---

## Why UniRide Exists

Transportation inside campus is not always predictable.  
Students may have to walk around, wait for a long time, or struggle to find available napep/keke drivers, especially during busy periods or at certain locations.

UniRide solves this by creating a structured digital system where:

- Students can request rides easily
- Drivers can receive organized ride requests
- Campus transport can become more reliable
- Transport activity can be tracked and improved
- Future digital payments can reduce cash-related stress

---

## Real-World Use Case

UniRide is specifically designed for real campus transportation problems at the University of Maiduguri.

Example situations:

- A student in Quarters needs a ride to class
- A student at Gate 4 or Gate 5 is struggling to find napep
- Students in hostels need reliable movement within campus
- Drivers need a better way to know where passengers are waiting
- The school needs a more organized digital transport system

---

## Project Goals

The main goals of UniRide are to:

- Improve campus transportation access
- Reduce waiting time for students
- Help drivers find passengers more efficiently
- Build a scalable campus mobility system
- Support future digital payments and revenue tracking
- Create a real-world software solution from within the university community

---

## Architecture Direction

UniRide is being improved with production-readiness in mind.

Current architectural focus includes:
- Realtime implementation
- Cleaner ride request state management
- More reliable backend request handling
- Better error handling
- Scalable driver matching
- Safer data structure
- Payment-ready wallet design
- Better support for real user traffic

---

## Development Philosophy

UniRide is built with a fast execution mindset.

The focus is on:

- Shipping useful features quickly
- Testing with real users
- Improving based on real feedback
- Building practical systems, not just theoretical demos
- Moving from MVP to production steadily

---


```md
