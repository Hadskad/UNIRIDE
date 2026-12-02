import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('iOS runner declares the required Flutter scene lifecycle', () {
    final plist = File('ios/Runner/Info.plist').readAsStringSync();
    expect(plist, contains('<key>UIApplicationSceneManifest</key>'));
    expect(plist, contains('<key>UIApplicationSupportsMultipleScenes</key>'));
    expect(plist, contains('<false/>'));
    expect(plist, contains('<string>UIWindowScene</string>'));
    expect(
      plist,
      contains('<string>\$(PRODUCT_MODULE_NAME).SceneDelegate</string>'),
    );
    expect(plist, contains('<string>Main</string>'));
  });

  test('custom AppDelegate uses Flutter implicit-engine initialization', () {
    final source = File('ios/Runner/AppDelegate.swift').readAsStringSync();
    expect(source, contains('FlutterImplicitEngineDelegate'));
    expect(source, contains('didInitializeImplicitFlutterEngine'));
    expect(source, contains('engineBridge.pluginRegistry'));
    expect(source, contains('engineBridge.applicationRegistrar.messenger()'));
    expect(source, isNot(contains('window?.rootViewController')));
  });

  test('custom SceneDelegate preserves Flutter URL forwarding', () {
    final source = File('ios/Runner/SceneDelegate.swift').readAsStringSync();
    expect(source, contains('class SceneDelegate: FlutterSceneDelegate'));
    expect(source, contains('willConnectTo session: UISceneSession'));
    expect(source, contains('openURLContexts URLContexts'));
    expect(
      source,
      contains('super.scene(scene, openURLContexts: URLContexts)'),
    );
    expect(source, contains('captureInitialDepositDeepLink'));
    expect(source, contains('handleDepositDeepLink'));
    expect(
      source.indexOf('captureInitialDepositDeepLink'),
      lessThan(
        source.indexOf(
          'super.scene(scene, willConnectTo: session, options: connectionOptions)',
        ),
      ),
    );
  });

  test('SceneDelegate is compiled into the Runner target', () {
    final project = File(
      'ios/Runner.xcodeproj/project.pbxproj',
    ).readAsStringSync();
    expect(project, contains('SceneDelegate.swift'));
    expect(project, contains('SceneDelegate.swift in Sources'));
  });
}
