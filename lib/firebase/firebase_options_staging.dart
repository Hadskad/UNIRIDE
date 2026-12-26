import 'package:firebase_core/firebase_core.dart';

class StagingFirebaseOptions {
  const StagingFirebaseOptions._();

  static const FirebaseOptions android = FirebaseOptions(
    apiKey: 'AIzaSyCtXM9T0iR96Ul11zpCqmthJOKnzyv2T-I',
    appId: '1:906194516602:android:29931a866d83688abd59c3',
    messagingSenderId: '906194516602',
    projectId: 'uniride-staging',
    storageBucket: 'uniride-staging.firebasestorage.app',
  );

  static bool get hasConfiguredAndroidValues => true;

  static const FirebaseOptions ios = FirebaseOptions(
    apiKey: 'AIzaSyCXUBBMkdUXb8w5NAN_ahVew8joSOuFyTQ',
    appId: '1:906194516602:ios:679ef0a67897c1d0bd59c3',
    messagingSenderId: '906194516602',
    projectId: 'uniride-staging',
    storageBucket: 'uniride-staging.firebasestorage.app',
    iosBundleId: 'com.neurax.uniride',
  );

  static bool get hasConfiguredIosValues =>
      ios.apiKey.isNotEmpty &&
      ios.appId.isNotEmpty &&
      ios.messagingSenderId.isNotEmpty &&
      ios.projectId.isNotEmpty &&
      (ios.iosBundleId?.isNotEmpty ?? false);
}
