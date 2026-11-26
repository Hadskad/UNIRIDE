import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/firebase/firebase_environment.dart';

void main() {
  group('shouldForcePhoneAuthRecaptcha', () {
    test('enables reCAPTCHA only for Android staging debug builds', () {
      expect(
        shouldForcePhoneAuthRecaptcha(
          isWeb: false,
          platform: TargetPlatform.android,
          environment: AppEnvironment.staging,
          isDebugMode: true,
        ),
        isTrue,
      );
    });

    test('keeps production, release, profile, web, and iOS on defaults', () {
      final cases =
          <
            ({
              bool isWeb,
              TargetPlatform platform,
              AppEnvironment environment,
              bool isDebugMode,
            })
          >[
            (
              isWeb: false,
              platform: TargetPlatform.android,
              environment: AppEnvironment.production,
              isDebugMode: true,
            ),
            (
              isWeb: false,
              platform: TargetPlatform.android,
              environment: AppEnvironment.staging,
              isDebugMode: false,
            ),
            (
              isWeb: true,
              platform: TargetPlatform.android,
              environment: AppEnvironment.staging,
              isDebugMode: true,
            ),
            (
              isWeb: false,
              platform: TargetPlatform.iOS,
              environment: AppEnvironment.staging,
              isDebugMode: true,
            ),
          ];

      for (final testCase in cases) {
        expect(
          shouldForcePhoneAuthRecaptcha(
            isWeb: testCase.isWeb,
            platform: testCase.platform,
            environment: testCase.environment,
            isDebugMode: testCase.isDebugMode,
          ),
          isFalse,
        );
      }
    });
  });
}
