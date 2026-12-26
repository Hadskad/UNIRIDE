Place the staging Firebase Android config here as:

`android/app/src/staging/google-services.json`

Requirements:
- it must be generated from the staging Firebase project
- it must register the existing Android package name `com.neurax.uniride`
- it must correspond to the values you place in
  `lib/firebase/firebase_options_staging.dart`

Until that file exists and the Dart staging options are filled in, staging
builds should be treated as intentionally incomplete.
