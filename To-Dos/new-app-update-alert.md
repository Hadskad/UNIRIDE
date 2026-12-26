Production Use
The app now reads these Firebase Remote Config keys:
update_notice_enabled
android_latest_build_number
ios_latest_build_number
android_store_url
ios_store_url
update_notice_message
Current behavior:
If update_notice_enabled is false, nothing shows.
If the installed app build number is lower than the configured platform build number, the dialog appears.
Update opens the configured store URL.
Android default store URL already points to com.neurax.uniride.
iOS will only prompt once you supply the real App Store URL in Remote Config.
How To Release With It
Bump the app version in [pubspec.yaml (line 19)](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/pubspec.yaml:19).
Example:
version: 1.0.1+103
1.0.1 is the display version.
103 is the build number the update checker compares against.

Build and publish that release to Play Store / App Store.

After the store listing is live, open Firebase Remote Config and publish:
update_notice_enabled = true
android_latest_build_number = 103
ios_latest_build_number = 103 if iOS release exists
android_store_url = https://play.google.com/store/apps/details?id=com.neurax.uniride
ios_store_url = https://apps.apple.com/app/idYOUR_APP_ID
update_notice_message = Please update DigiCamp, to get access to any new feature and latest improvement.

Publish the Remote Config changes.

At that point:
users on build 102 will get the alert
users already on 103 will not
Operational Notes
The fetch interval is 12 hours, by design. That reduces network chatter and avoids startup cost, but it means some existing users may not see a newly published alert instantly.
Fresh installs and users without a recent cached fetch will pick it up sooner.
If you want stricter enforcement later, this can be extended into a forced update path, but this implementation is intentionally a safe heads-up only.