our iOS target is already using bundle ID com.neurax.uniride and automatic signing in [ios/Runner.xcodeproj/project.pbxproj (line 378)](/C:/Users/HP/flutter_projects/uniride/ios/Runner.xcodeproj/project.pbxproj:378). The Firebase plist also points at com.neurax.uniride in [ios/Runner/GoogleService-Info.plist (line 17)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/GoogleService-Info.plist:17). The main production blocker is that [ios/Runner/Runner.entitlements (line 5)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/Runner.entitlements:5) currently hardcodes aps-environment to development.
1. Verify the Firebase iOS app registration
Do this first, because every other iOS push step must target the exact same bundle ID.
Open Firebase Console for project uniride-142c3.
Go to Project settings -> General.
Under Your apps, find the Apple app.
Confirm the registered bundle ID is exactly com.neurax.uniride.
If it is not, add a new iOS app in Firebase with bundle ID com.neurax.uniride.
Download the new GoogleService-Info.plist.
Replace the existing file in [ios/Runner/GoogleService-Info.plist (line 1)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/GoogleService-Info.plist:1).
In Xcode, confirm the app target’s Bundle Identifier is still com.neurax.uniride.
Why this matters: Firebase’s Apple app registration is bundle-ID bound and case-sensitive. Firebase’s Apple setup docs explicitly require the app to be registered with the exact bundle ID the app ships with. Source: Firebase Apple setup docs, bundle ID section: https://firebase.google.com/docs/ios/setup
2. Create an APNs authentication key in Apple Developer
Use an APNs auth key, not APNs certificates. That is the modern Firebase path.
Sign in to Apple Developer.
Go to Certificates, Identifiers & Profiles.
Open Keys.
Click + to create a new key.
Give it a clear name, for example Uniride Firebase APNs.
Enable Apple Push Notification service (APNs).
When Apple shows APNs configuration, choose the appropriate APNs key type.
Finish creation and download the .p8 file immediately.
Record these three values safely:Key ID
Team ID
the downloaded .p8 file

Operational note: Apple only lets you download the .p8 once. If you lose it, you create a new key and rotate it.
Official Apple references:
Create a private key: https://developer.apple.com/help/account/keys/create-a-private-key/
APNs auth-token capability background: https://developer.apple.com/help/account/capabilities/communicate-with-apns-using-authentication-tokens/
Official Firebase reference for this step:
FCM Apple setup: https://firebase.google.com/docs/cloud-messaging/ios/get-started
3. Upload the APNs key to Firebase
Once you have the Apple key, connect it to the correct Firebase iOS app.
In Firebase Console, open Project settings.
Open the Cloud Messaging tab.
Find the Apple app for com.neurax.uniride.
Upload the APNs authentication key.
Enter:Key ID
Team ID
the .p8 file

Save.
If Firebase offers separate sandbox/production handling, prefer the APNs auth key flow, which covers both environments under the same key.
After saving, Firebase can talk to APNs for this iOS app.
Official Firebase docs:
FCM Apple get started: https://firebase.google.com/docs/cloud-messaging/ios/get-started
4. Enable Push Notifications in Apple and Xcode
There are two surfaces here: the App ID capability on Apple’s side, and the target capability in Xcode.
Apple Developer side:
In Apple Developer, open Identifiers.
Select the App ID for com.neurax.uniride.
Click Edit.
Enable Push Notifications.
Save.
Official Apple reference:
Enable app capabilities: https://developer.apple.com/help/account/identifiers/enable-app-capabilities/
Xcode side:
Open ios/Runner.xcworkspace in Xcode.
Select the Runner target.
Open Signing & Capabilities.
Confirm the selected Team is your production Apple Developer team.
Click + Capability.
Add Push Notifications.
Also confirm Background Modes includes Remote notifications.
Repo note: your Info.plist already has remote-notification in [ios/Runner/Info.plist (line 52)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/Info.plist:52), so this part is mostly about making sure Xcode target capabilities and signing are aligned.
5. Make sure signing and provisioning support push
Your project uses automatic signing, which is usually the correct choice here.
If you keep automatic signing:
In Xcode Signing & Capabilities, keep Automatically manage signing enabled for the Runner target.
Make sure the team is correct.
Build once for device and once for archive.
Let Xcode create/update the needed provisioning assets.
If you use manual signing instead:
In Apple Developer, create the right provisioning profile for the same App ID:development profile for local device debug installs
App Store Connect profile for production/TestFlight/App Store release

Download/install the profiles.
Select the profile and certificate in Xcode for the correct configuration.
Official Apple references:
Development profile: https://developer.apple.com/help/account/provisioning-profiles/create-a-development-provisioning-profile
App Store Connect profile: https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile
Production rule: if the build you ship goes through TestFlight or App Store, the release signing path must use an App Store Connect distribution profile or Xcode-managed equivalent for that App ID.
6. Fix the entitlements for production release
This is the repo-specific issue you need to correct.
Right now the project points all configs at [ios/Runner/Runner.entitlements (line 1)](/C:/Users/HP/flutter_projects/uniride/ios/Runner/Runner.entitlements:1), and that file contains aps-environment = development. That is not a safe production setup.
Use one of these approaches:
Preferred: let Xcode manage the push entitlement through target capabilities and signing, then verify the archived release app is signed with aps-environment = production.
If you need explicit files in repo, split entitlements by configuration:Runner.Debug.entitlements with development
Runner.Release.entitlements with production
point Debug and Release build settings to different entitlements files

Do not ship a release archive while the effective signed entitlement still says development.
What to verify in Xcode after archiving:
Create a Release archive.
Inspect the built app’s signed entitlements.
Confirm aps-environment resolves to production for the release archive.
7. Validate on a real iPhone
Do not stop at “build succeeded”.
Install a production-like signed build on a real iPhone.
Launch the app and allow notifications.
Open your in-app notification diagnostics.
Confirm:permission is granted
APNs token is available
FCM token is available

Send a test notification from Firebase Console.
Verify delivery in:foreground
background
app terminated

Verify tapping the notification opens the correct screen.
Your app-side FCM handling is already in place in [lib/services/fcm_service.dart (line 140)](/C:/Users/HP/flutter_projects/uniride/lib/services/fcm_service.dart:140), so if delivery fails after these steps, the problem is usually signing, APNs key upload, wrong bundle ID, or wrong effective entitlement.
Docs
Firebase Apple setup: https://firebase.google.com/docs/ios/setup
Firebase Cloud Messaging for Apple platforms: https://firebase.google.com/docs/cloud-messaging/ios/get-started
Firebase receive messages: https://firebase.google.com/docs/cloud-messaging/receive-messages
Apple enable capabilities: https://developer.apple.com/help/account/identifiers/enable-app-capabilities/
Apple create key: https://developer.apple.com/help/account/keys/create-a-private-key/
Apple development profile: https://developer.apple.com/help/account/provisioning-profiles/create-a-development-provisioning-profile
Apple App Store Connect profile: https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile