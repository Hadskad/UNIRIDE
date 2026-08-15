Deploy it in this order:
Freeze the canonical app IDs first.
Your repo currently has a mismatch between [firebase.json (line 1)](/C:/Users/HP/flutter_projects/uniride/firebase.json:1), [android/app/src/production/google-services.json (line 1)](/C:/Users/HP/flutter_projects/uniride/android/app/src/production/google-services.json:1), and [ios/Runner/GoogleService-Info.plist (line 1)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/GoogleService-Info.plist:1).
Before anything else, decide the final production Android package name and iOS bundle ID. The codebase currently uses com.neurax.uniride in [ios/Runner.xcodeproj/project.pbxproj (line 378)](/C:/Users/HP/flutter_projects/uniride/ios/Runner.xcodeproj/project.pbxproj:378) and [android/app/build.gradle.kts (line 56)](/C:/Users/HP/flutter_projects/uniride/android/app/build.gradle.kts:56).

In Firebase Console, create or verify the production apps.
Add the Android app for the final package name.
Add the iOS app for the final bundle ID.
Add the web app used by student-web.
Re-download the config files after the final app registrations are correct.
Replace the checked-in platform config files with the fresh production ones.

Configure Firebase Authentication.
Enable Email/Password.
Enable Google sign-in.
Enable Phone sign-in if Android OTP remains part of the flow.
For Google sign-in on Android, add the SHA-1 fingerprint in Firebase project settings. Firebase’s Android Google sign-in doc explicitly requires that step.
For web Google sign-in, add the production domain to Firebase Auth authorized domains.
For iOS Google sign-in, keep the REVERSED_CLIENT_ID URL scheme in sync with the downloaded plist.

Set up Firestore.
Create/verify the production Firestore database in the project.
Deploy the rules from [`firestore.rules` (line 1)](/C:/Users/HP/flutter_projects/uniride/firestore.rules:1).
Deploy the indexes from [firestore.indexes.json (line 1)](/C:/Users/HP/flutter_projects/uniride/firestore.indexes.json:1).
Firebase CLI supports deploying Firestore rules and indexes with firebase deploy --only firestore.

Deploy Cloud Functions.
Build and deploy the functions in [functions/package.json (line 9)](/C:/Users/HP/flutter_projects/uniride/functions/package.json:9).
The repo exposes completeUserProfile, syncUserClaims, and the Driver account request submit/list/approve callables, so deploy the complete Functions surface.
From the repo root, firebase deploy --project production --only functions is the simplest path.
The official CLI docs say --only functions deploys Cloud Functions, and --only firestore deploys Firestore rules and indexes.

Configure FCM for iOS.
In Apple Developer, create an APNs authentication key.
In Firebase Console, upload that APNs key to the iOS app.
In Xcode, enable the Push Notifications capability on the Runner target.
Make sure the app has a provisioning profile that supports push.
Your app already has remote-notification in [ios/Runner/Info.plist (line 52)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/Info.plist:52), but that alone is not enough.

Fix the iOS production entitlement.
[ios/Runner/Runner.entitlements (line 5)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/Runner.entitlements:5) currently says aps-environment = development.
For release/TestFlight/App Store builds, that needs to be the production push entitlement path.
Verify the archived release build signs with production entitlements.

Wire the backend to the production Firebase project.
Set the Render server/worker to use the production service account JSON from the same Firebase project.
The repo’s backend loader accepts inline service account JSON through env vars in [server/firebaseAdminCredential.js (line 1)](/C:/Users/HP/flutter_projects/uniride/server/firebaseAdminCredential.js:1).
This matters because the API, worker, and notification fanout all use Firebase Admin, not the public client SDK.

Update the web deployment env vars.
student-web needs the public Firebase web config vars from the production Firebase web app.
Set NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN, NEXT_PUBLIC_FIREBASE_PROJECT_ID, NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET, NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID, NEXT_PUBLIC_FIREBASE_APP_ID, and optionally NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID in Render.
Also ensure the production web domain is in Firebase Auth authorized domains.

Re-run smoke tests end to end.
Sign in with Google.
Sign in with email/password.
On Android, test phone OTP if you keep it enabled.
Create a profile and confirm completeUserProfile writes the Firestore doc and sets claims.
Confirm FCM token storage in users/{uid} and test a push to iOS and Android.
Confirm the backend can read/write Firestore and send FCM using the production service account.
