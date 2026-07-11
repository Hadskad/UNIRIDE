import 'package:firebase_core/firebase_core.dart';

class StagingFirebaseOptions {
  const StagingFirebaseOptions._();

  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'AIzaSyCtXM9T0iR96Ul11zpCqmthJOKnzyv2T-I',
    appId: '1:906194516602:android:9730a30315c43380bd59c3',
    messagingSenderId: '906194516602',
    projectId: 'uniride-staging',
    storageBucket: 'uniride-staging.firebasestorage.app',
  );

  static bool get hasConfiguredAndroidValues => true;
}
