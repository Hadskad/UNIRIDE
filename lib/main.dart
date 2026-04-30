import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

import 'app/uniride_bootstrap.dart';
import 'firebase/firebase_environment.dart';

@pragma('vm:entry-point')
Future<void> _firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  WidgetsFlutterBinding.ensureInitialized();

  try {
    if (Firebase.apps.isEmpty) {
      await initializeFirebaseForCurrentEnvironment();
    } else {
      Firebase.app();
    }
  } catch (_) {
    // If Firebase isn't configured for this build, ignore background messages.
  }
}

void main() {

  WidgetsFlutterBinding.ensureInitialized();
  FirebaseMessaging.onBackgroundMessage(_firebaseMessagingBackgroundHandler);
  runApp(const UnirideBootstrap());
}
