import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../services/driver_location_service.dart';
import '../services/driver_offers_realtime_service.dart';
import '../services/ride_recovery_service.dart';
import '../state/app_controller.dart';
import 'driver_requests_list.dart';

Future<void> showDriverRequestsBottomSheet(BuildContext context) async {
  await showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    backgroundColor: Theme.of(context).colorScheme.surface,
    builder: (context) {
      final height = MediaQuery.of(context).size.height;
      return SafeArea(
        child: SizedBox(
          height: (height * 0.85).clamp(420, height),
          child: const DriverRequestsList(),
        ),
      );
    },
  );
}

class DriverHomeScreen extends StatefulWidget {
  const DriverHomeScreen({super.key});

  @override
  State<DriverHomeScreen> createState() => _DriverHomeScreenState();
}

class _DriverHomeScreenState extends State<DriverHomeScreen> {
  DriverOffersRealtimeService? _offersRealtime;
  bool _openingAcceptedRide = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final offersRealtime = context.read<DriverOffersRealtimeService>();
      _offersRealtime = offersRealtime;
      offersRealtime.attachHomeView();
    });
  }

  @override
  void dispose() {
    _offersRealtime?.detachHomeView();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth;
          final height = constraints.maxHeight;
          final horizontalPadding = width < 360 ? 18.0 : 24.0;
          final topPadding = height < 700 ? 20.0 : 28.0;
          final bottomPadding = height < 700 ? 20.0 : 32.0;
          final headerGap = height < 700 ? 40.0 : 54.0;
          final cardGap = height < 700 ? 18.0 : 28.0;
          final titleStyle = Theme.of(context).textTheme.displaySmall?.copyWith(
            color: UnirideTheme.splashBlueTop,
            fontWeight: FontWeight.w900,
            letterSpacing: width < 360 ? -0.6 : -1,
            fontSize: width < 360 ? 34 : null,
          );
          final roleStyle = Theme.of(context).textTheme.titleLarge?.copyWith(
            color: const Color(0xFF4B5563),
            fontWeight: FontWeight.w500,
            fontSize: width < 360 ? 18 : null,
          );

          return Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 540),
              child: Padding(
                padding: EdgeInsets.fromLTRB(
                  horizontalPadding,
                  topPadding,
                  horizontalPadding,
                  bottomPadding,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      'UniRide',
                      textAlign: TextAlign.center,
                      style: titleStyle,
                    ),
                    const SizedBox(height: 10),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.drive_eta_rounded,
                          color: const Color(0xFF4B5563),
                          size: width < 360 ? 20 : 22,
                        ),
                        const SizedBox(width: 8),
                        Text('Driver', style: roleStyle),
                      ],
                    ),
                    SizedBox(height: headerGap),
                    Expanded(
                      child: Column(
                        children: [
                          Expanded(
                            child: _DriverHomeActionCard(
                              title: 'Accept Rides',
                              subtitle: 'Find and accept new ride requests',
                              icon: Icons.directions_car_filled_rounded,
                              primary: true,
                              onTap: _handleAcceptRidesPressed,
                            ),
                          ),
                          SizedBox(height: cardGap),
                          Expanded(
                            child: _DriverHomeActionCard(
                              title: 'Accepted Rides',
                              subtitle: 'View and manage your accepted rides',
                              icon: Icons.assignment_turned_in_rounded,
                              primary: false,
                              onTap: _openingAcceptedRide
                                  ? null
                                  : _handleAcceptedRidesPressed,
                              trailing: _openingAcceptedRide
                                  ? const SizedBox(
                                      width: 28,
                                      height: 28,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2.4,
                                      ),
                                    )
                                  : null,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _handleAcceptRidesPressed() async {
    final controller = context.read<AppController>();
    if (!controller.driverAvailable) {
      await _handleAvailabilityToggle(true);
      if (!mounted || !context.read<AppController>().driverAvailable) return;
    }

    if (!mounted) return;
    await showDriverRequestsBottomSheet(context);
  }

  Future<void> _handleAcceptedRidesPressed() async {
    if (_openingAcceptedRide) return;

    FocusScope.of(context).unfocus();
    setState(() => _openingAcceptedRide = true);

    try {
      final recovered = await context
          .read<RideRecoveryService>()
          .recoverCurrentUser(context, force: true, replaceCurrentRoute: false);
      if (!mounted || recovered) return;

      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('No accepted ride found.')));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not load your accepted ride right now.'),
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _openingAcceptedRide = false);
      } else {
        _openingAcceptedRide = false;
      }
    }
  }

  Future<void> _handleAvailabilityToggle(bool next) async {
    if (next) {
      final locationService = context.read<DriverLocationService>();
      final approved =
          locationService.permissionState ==
              DriverLocationPermissionState.always
          ? true
          : await _confirmBackgroundLocationRationale();
      if (!approved) return;
      if (!mounted) return;
    }
    await context.read<AppController>().setDriverAvailable(next);
  }

  Future<bool> _confirmBackgroundLocationRationale() async {
    return await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('Keep driver mode live in background?'),
            content: const Text(
              'When you go ONLINE, Uniride keeps sharing your location while the app is minimized or the screen is locked. Android will show an ongoing notification while driver tracking is active.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: const Text('Continue'),
              ),
            ],
          ),
        ) ??
        false;
  }
}

class _DriverHomeActionCard extends StatelessWidget {
  const _DriverHomeActionCard({
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.primary,
    required this.onTap,
    this.trailing,
  });

  final String title;
  final String subtitle;
  final IconData icon;
  final bool primary;
  final VoidCallback? onTap;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final shadowColor = primary
        ? const Color(0x330C5BEF)
        : const Color(0x140F172A);
    final cardDecoration = BoxDecoration(
      gradient: primary
          ? const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFF0C5BEF), Color(0xFF145DDE)],
            )
          : null,
      color: primary ? null : Colors.white,
      borderRadius: BorderRadius.circular(32),
      border: primary
          ? null
          : Border.all(color: const Color(0xFFE8ECF4), width: 1.1),
      boxShadow: [
        BoxShadow(
          color: shadowColor,
          blurRadius: 28,
          offset: const Offset(0, 16),
        ),
      ],
    );

    return Semantics(
      button: true,
      enabled: onTap != null,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(32),
          child: Ink(
            decoration: cardDecoration,
            child: LayoutBuilder(
              builder: (context, constraints) {
                final maxWidth = constraints.maxWidth;
                final maxHeight = constraints.maxHeight;
                final compact = maxWidth < 340 || maxHeight < 185;
                final shortestSide = math.min(maxWidth, maxHeight);
                final horizontalPadding = compact ? 18.0 : 22.0;
                final verticalPadding = compact ? 18.0 : 24.0;
                final iconAreaWidth = (maxWidth * (compact ? 0.4 : 0.43)).clamp(
                  96.0,
                  180.0,
                );
                final outerHaloSize = (shortestSide * (compact ? 0.54 : 0.62))
                    .clamp(80.0, 170.0);
                final middleHaloSize = outerHaloSize * 0.78;
                final iconCircleSize = outerHaloSize * 0.6;
                final iconSize = iconCircleSize * 0.48;
                final titleColor = primary
                    ? Colors.white
                    : const Color(0xFF0F172A);
                final subtitleColor = primary
                    ? Colors.white.withValues(alpha: 0.9)
                    : const Color(0xFF475569);
                final haloColor = primary
                    ? Colors.white.withValues(alpha: 0.08)
                    : const Color(0xFFEAF1FF);
                final iconCircleColor = primary
                    ? Colors.white
                    : const Color(0xFFF4F8FF);
                final iconColor = const Color(0xFF1559D6);
                final titleFontSize = compact ? 18.0 : 22.0;
                final subtitleFontSize = compact ? 12.5 : 16.0;

                return Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: horizontalPadding,
                    vertical: verticalPadding,
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              title,
                              maxLines: 2,
                              overflow: TextOverflow.visible,
                              style: Theme.of(context).textTheme.headlineSmall
                                  ?.copyWith(
                                    color: titleColor,
                                    fontWeight: FontWeight.w900,
                                    letterSpacing: -0.5,
                                    fontSize: titleFontSize,
                                    height: 1.08,
                                  ),
                            ),
                            SizedBox(height: compact ? 10 : 14),
                            Text(
                              subtitle,
                              maxLines: compact ? 4 : 3,
                              overflow: TextOverflow.fade,
                              style: Theme.of(context).textTheme.titleMedium
                                  ?.copyWith(
                                    color: subtitleColor,
                                    height: 1.35,
                                    fontWeight: FontWeight.w500,
                                    fontSize: subtitleFontSize,
                                  ),
                            ),
                          ],
                        ),
                      ),
                      SizedBox(width: compact ? 12 : 18),
                      SizedBox(
                        width: iconAreaWidth,
                        child: Center(
                          child: Stack(
                            alignment: Alignment.center,
                            children: [
                              Container(
                                width: outerHaloSize,
                                height: outerHaloSize,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: haloColor,
                                ),
                              ),
                              Container(
                                width: middleHaloSize,
                                height: middleHaloSize,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: haloColor,
                                ),
                              ),
                              Container(
                                width: iconCircleSize,
                                height: iconCircleSize,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: iconCircleColor,
                                ),
                                child: Center(
                                  child:
                                      trailing ??
                                      Icon(
                                        icon,
                                        color: iconColor,
                                        size: iconSize,
                                      ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}
