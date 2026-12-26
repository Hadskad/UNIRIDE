import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/app/app_startup_coordinator.dart';
import 'package:uniride/app/app_update_prompt_host.dart';
import 'package:uniride/services/app_update_service.dart';

void main() {
  testWidgets('optional update waits for idle home and never covers payment', (
    tester,
  ) async {
    final startup = AppStartupCoordinator(now: tester.binding.clock.now);
    addTearDown(startup.dispose);
    startup.setSession('student');
    startup.markHomeInteractive();
    final release = startup.acquirePaymentActivity();
    final service = AppUpdateService(
      platform: TargetPlatform.android,
      configProvider: const _FakeConfigProvider(
        AppUpdateConfig(
          enabled: true,
          androidLatestBuildNumber: 103,
          iosLatestBuildNumber: 0,
          androidStoreUrl:
              'https://play.google.com/store/apps/details?id=com.neurax.uniride',
          iosStoreUrl: '',
          message: 'Please update DigiCamp.',
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );
    await tester.pumpWidget(
      ChangeNotifierProvider<AppStartupCoordinator>.value(
        value: startup,
        child: MaterialApp(
          home: AppUpdatePromptHost(
            service: service,
            child: const Scaffold(body: Text('Home loaded')),
          ),
        ),
      ),
    );
    await tester.pump(const Duration(seconds: 3));
    expect(find.text('Update DigiCamp'), findsNothing);
    startup.setHomeVisible(false);
    release();
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(find.text('Update DigiCamp'), findsNothing);
    startup.setHomeVisible(true);
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(find.text('Update DigiCamp'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('renders child immediately and shows update prompt after check', (
    tester,
  ) async {
    final service = AppUpdateService(
      platform: TargetPlatform.android,
      configProvider: _FakeConfigProvider(
        const AppUpdateConfig(
          enabled: true,
          androidLatestBuildNumber: 103,
          iosLatestBuildNumber: 0,
          androidStoreUrl:
              'https://play.google.com/store/apps/details?id=com.neurax.uniride',
          iosStoreUrl: '',
          message: 'Please update DigiCamp.',
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: AppUpdatePromptHost(
          service: service,
          initialDelay: Duration.zero,
          child: const Scaffold(body: Text('Home loaded')),
        ),
      ),
    );

    expect(find.text('Home loaded'), findsOneWidget);
    expect(find.text('Update DigiCamp'), findsNothing);

    await tester.pump();
    await tester.pump();

    expect(find.text('Update DigiCamp'), findsOneWidget);
    expect(find.text('Please update DigiCamp.'), findsOneWidget);
    expect(find.text('Update'), findsOneWidget);
  });
}

class _FakeConfigProvider implements AppUpdateConfigProvider {
  const _FakeConfigProvider(this.config);

  final AppUpdateConfig config;

  @override
  Future<AppUpdateConfig> fetchConfig() async => config;
}

class _FakePackageInfoProvider implements AppPackageInfoProvider {
  const _FakePackageInfoProvider(this.buildNumber);

  final String buildNumber;

  @override
  Future<String> installedBuildNumber() async => buildNumber;
}
