import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';

import 'firebase_options_production.dart';
import 'firebase_options_staging.dart';

enum AppEnvironment { production, staging }

AppEnvironment get currentAppEnvironment {
  const raw = String.fromEnvironment('APP_ENV');
  final normalized = raw.trim().toLowerCase();

  if (normalized.isEmpty) {
    if (kReleaseMode) {
      return AppEnvironment.production;
    }
    throw StateError(
      'APP_ENV is required for non-release builds. Pass --dart-define=APP_ENV=staging '
      'or --dart-define=APP_ENV=production.',
    );
  }

  switch (normalized) {
    case 'staging':
      return AppEnvironment.staging;
    case 'production':
      return AppEnvironment.production;
    default:
      throw StateError(
        'Unsupported APP_ENV value "$raw". Expected "staging" or "production".',
      );
  }
}

Future<void> initializeFirebaseForCurrentEnvironment() async {
  if (Firebase.apps.isNotEmpty) {
    Firebase.app();
    return;
  }

  final options = _firebaseOptionsForCurrentPlatform();
  try {
    if (options == null) {
      await Firebase.initializeApp();
      return;
    }

    await Firebase.initializeApp(options: options);
  } on FirebaseException catch (e) {
    if (e.code == 'duplicate-app') {
      Firebase.app();
      return;
    }
    rethrow;
  }
}

FirebaseOptions? _firebaseOptionsForCurrentPlatform() {
  if (kIsWeb) {
    return null;
  }

  switch (defaultTargetPlatform) {
    case TargetPlatform.android:
      return _androidOptionsForEnvironment();
    case TargetPlatform.iOS:
      return _iosOptionsForEnvironment();
    case TargetPlatform.macOS:
    case TargetPlatform.windows:
    case TargetPlatform.linux:
    case TargetPlatform.fuchsia:
      return null;
  }
}

FirebaseOptions? _iosOptionsForEnvironment() {
  switch (currentAppEnvironment) {
    case AppEnvironment.production:
      return null;
    case AppEnvironment.staging:
      if (!StagingFirebaseOptions.hasConfiguredIosValues) {
        throw StateError(
          'iOS staging Firebase is selected, but the required '
          'UNIRIDE_IOS_FIREBASE_* dart-defines are not configured.',
        );
      }
      return StagingFirebaseOptions.ios;
  }
}

FirebaseOptions _androidOptionsForEnvironment() {
  switch (currentAppEnvironment) {
    case AppEnvironment.production:
      return ProductionFirebaseOptions.android;
    case AppEnvironment.staging:
      if (!StagingFirebaseOptions.hasConfiguredAndroidValues) {
        throw StateError(
          'Android staging Firebase is selected, but '
          'lib/firebase/firebase_options_staging.dart still contains '
          'placeholder values.',
        );
      }
      return StagingFirebaseOptions.android;
  }
}
