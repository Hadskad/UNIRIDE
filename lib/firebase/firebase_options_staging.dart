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

  static const FirebaseOptions ios = FirebaseOptions(
    apiKey: String.fromEnvironment('UNIRIDE_IOS_FIREBASE_API_KEY'),
    appId: String.fromEnvironment('UNIRIDE_IOS_FIREBASE_APP_ID'),
    messagingSenderId: String.fromEnvironment(
      'UNIRIDE_IOS_FIREBASE_MESSAGING_SENDER_ID',
    ),
    projectId: String.fromEnvironment('UNIRIDE_IOS_FIREBASE_PROJECT_ID'),
    storageBucket: String.fromEnvironment(
      'UNIRIDE_IOS_FIREBASE_STORAGE_BUCKET',
    ),
    iosBundleId: String.fromEnvironment('UNIRIDE_IOS_FIREBASE_BUNDLE_ID'),
  );

  static bool get hasConfiguredIosValues =>
      ios.apiKey.isNotEmpty &&
      ios.appId.isNotEmpty &&
      ios.messagingSenderId.isNotEmpty &&
      ios.projectId.isNotEmpty &&
      (ios.iosBundleId?.isNotEmpty ?? false);
}
