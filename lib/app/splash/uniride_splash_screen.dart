import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

class UnirideSplashScreen extends StatelessWidget {
  const UnirideSplashScreen({
    super.key,
    required this.progressListenable,
    required this.versionText,
  });

  final ValueListenable<double> progressListenable;
  final String versionText;

  static const _splashAssetPath = 'assets/splash/uniride_splash.png';

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Stack(
        fit: StackFit.expand,
        children: [
          Image.asset(
            _splashAssetPath,
            fit: BoxFit.cover,
            alignment: Alignment.center,
            errorBuilder: (context, error, stackTrace) {
              return const _FallbackBackground();
            },
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 28),
              child: Column(
                children: [
                  const Spacer(flex: 7),
                  ValueListenableBuilder<double>(
                    valueListenable: progressListenable,
                    builder: (context, progress, _) {
                      final clamped = progress.clamp(0.0, 1.0);
                      return _SplashProgressBar(value: clamped);
                    },
                  ),
                  const Spacer(flex: 8),
                  if (versionText.trim().isNotEmpty) ...[
                    Text(
                      versionText,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: Colors.white.withValues(alpha: 0.85),
                        letterSpacing: 0.3,
                      ),
                    ),
                    const SizedBox(height: 12),
                  ] else
                    const SizedBox(height: 12),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SplashProgressBar extends StatelessWidget {
  const _SplashProgressBar({required this.value});

  final double value;

  @override
  Widget build(BuildContext context) {
    const height = 8.0;
    final trackColor = const Color(0xFF0A2E57).withValues(alpha: 0.55);
    const fillColor = Color(0xFFF2C14E);

    return ConstrainedBox(
      constraints: const BoxConstraints.tightFor(height: height),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(height),
        child: TweenAnimationBuilder<double>(
          tween: Tween<double>(begin: 0, end: value),
          duration: const Duration(milliseconds: 350),
          curve: Curves.easeOutCubic,
          builder: (context, animatedValue, _) {
            return LinearProgressIndicator(
              value: animatedValue,
              backgroundColor: trackColor,
              valueColor: const AlwaysStoppedAnimation<Color>(fillColor),
              minHeight: height,
            );
          },
        ),
      ),
    );
  }
}

class _FallbackBackground extends StatelessWidget {
  const _FallbackBackground();

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFF0B4F9B), Color(0xFF0A3F7D)],
        ),
      ),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
           
            Text(
              'DigiCamp',
              style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                color: Colors.white,
                fontWeight: FontWeight.w700,
                letterSpacing: 1.2,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
