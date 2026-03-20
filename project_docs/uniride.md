App Name (working title: Uniride)

Purpose:
A lightweight, offline-first mobile app that helps students at Unimaid quickly find available keke (tricycle) rides during critical hours. It connects students needing rides with nearby keke drivers, even on low-end phones with limited internet access.

Target Users:

Students – who need a keke to move around campus

Keke Riders – who want to find passengers efficiently

Core Features (MVP):

Offline Campus Map – shows Unimaid campus with preloaded key locations like hostels, lecture halls, and gates. Students can tap to select a pickup point.

Ride Request System – students send ride requests; requests are queued offline if no internet is available and automatically synced when online.

Rider Dashboard – shows nearby pending requests; riders can accept and notify the student.

Simple Match & Communication – once a rider accepts, the student sees the rider’s info and can call them to coordinate pickup.

Shared Locations – students and riders can add new points on the map, which sync to other users once online.

Technical Highlights:

Flutter – cross-platform, works on Android/iOS

Firebase (Auth + Firestore + Messaging) – handles login, ride requests, syncing, and notifications

OpenStreetMap – offline map tiles for campus and preloaded landmarks

Offline-first – core functionality works even with limited internet

MVP Goal:
Ship a functional, usable app within a few hours that allows students to find available keke rides on campus, with offline map access and basic ride request notifications.