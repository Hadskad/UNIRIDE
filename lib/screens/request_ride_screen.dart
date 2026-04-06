import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../map/offline_map_view.dart';
import '../models/map_location.dart';
import '../services/pickup_service.dart';
import '../services/ride_entitlement_service.dart';
import '../services/ride_service.dart';
import '../services/ride_session_service.dart';
import '../services/sync_service.dart';
import '../state/app_controller.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../features/paywall/paywall_placeholder_screen.dart';
import '../widgets/ride_request_panel.dart';
import 'ride_matched_screen.dart';
import 'waiting_for_driver_screen.dart';

class RequestRideScreen extends StatefulWidget {
  const RequestRideScreen({super.key});

  @override
  State<RequestRideScreen> createState() => _RequestRideScreenState();
}

class _RequestRideScreenState extends State<RequestRideScreen> {
  static final List<String> _scheduleOptions = buildScheduleTimeOptions();

  MapLocation? _selectedPickup;
  MapLocation? _selectedDestination;
  LatLng? _draftPickupPoint;
  bool _scheduleEnabled = false;
  String? _selectedScheduleTime;
  bool _requesting = false;

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final pickupService = context.watch<PickupService>();
    final sync = context.watch<SyncService>();
    final destinationLocations = pickupService.hubDestinationLocations;

    final base = Theme.of(context);
    final scheme = base.colorScheme;

    final themed = base.copyWith(
      inputDecorationTheme: base.inputDecorationTheme.copyWith(
        filled: true,
        fillColor: Colors.white.withValues(alpha: 0.92),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: scheme.outlineVariant),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: scheme.outlineVariant),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: UnirideTheme.splashGold, width: 1.8),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: UnirideTheme.splashGold,
          foregroundColor: Colors.black,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          textStyle: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: Colors.white.withValues(alpha: 0.95),
          textStyle: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
    );

        return Theme(
      data: themed,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 12, 12, 10),
            child: _StatusBanner(
              isOnline: controller.isOnline,
              pendingNewRequests: sync.pendingNewRequests,
              pendingStatusUpdates: sync.pendingStatusUpdates,
              lastSyncMessage: sync.lastSyncMessage,
              lastSyncMessageAt: sync.lastSyncMessageAt,
            ),
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 0),
              child: Container(
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
                  color: Colors.white.withValues(alpha: 0.06),
                ),
                clipBehavior: Clip.antiAlias,
                child: OfflineMapView(
                  hubLocations: pickupService.hubLocations,
                  customLocations: pickupService.customLocations,
                  selectedLocation: _selectedPickup,
                  onSelectPickup: (value) => setState(() => _selectedPickup = value),
                  draftPickupPoint: _draftPickupPoint,
                  onLongPressMap: (point) => _createCustomPickup(context, point),
                ),
              ),
            ),
          ),
          RideRequestPanel(
            selectedPickup: _selectedPickup,
            selectedDestination: _selectedDestination,
            destinationOptions: destinationLocations,
            scheduleEnabled: _scheduleEnabled,
            scheduleOptions: _scheduleOptions,
            selectedScheduleTime: _selectedScheduleTime,
            onChangePickup: () => _openPickupSearch(context, pickupService.hubPickupLocations),
            onScheduleEnabledChanged: (enabled) {
              setState(() {
                _scheduleEnabled = enabled;
                if (!enabled) {
                  _selectedScheduleTime = null;
                } else {
                  _selectedScheduleTime ??= _scheduleOptions.first;
                }
              });
            },
            onScheduleTimeChanged: (value) => setState(() => _selectedScheduleTime = value),
            onSelectedDestination: (d) => setState(() => _selectedDestination = d),
            onRequestRide: _requesting ? null : () => _requestRide(context),
          ),
          const SizedBox(height: 12),
        ],
      ),
    );
  }

  Future<void> _requestRide(BuildContext context) async {
    if (_requesting) return;
    final pickup = _selectedPickup;
    final destination = _selectedDestination;
    if (pickup == null || destination == null) return;
    final scheduledTimeLabel = _scheduleEnabled ? _selectedScheduleTime : null;
    if (_scheduleEnabled && (scheduledTimeLabel == null || scheduledTimeLabel.trim().isEmpty)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Select a schedule time before requesting the ride.')),
      );
      return;
    }

    final sync = context.read<SyncService>();
    final entitlement = context.read<RideEntitlementService>();
    final rideService = context.read<RideService>();
    final rideSession = context.read<RideSessionService>();
    final app = context.read<AppController>();
    final profile = app.profile;
    final navigator = Navigator.of(context);
    setState(() => _requesting = true);
    try {
      final latestEntitlement = await entitlement.refresh();
      if ((latestEntitlement?.blocked ?? entitlement.isBlocked) && context.mounted) {
        await navigator.pushReplacement(
          MaterialPageRoute(builder: (_) => const PaywallPlaceholderScreen()),
        );
        return;
      }
      final request = await sync.createRideRequest(
        pickup: pickup,
        destination: destination,
        studentName: profile?.name,
        studentPhone: profile?.phone,
        scheduledTimeLabel: scheduledTimeLabel,
      );
      await rideSession.saveStudentWaiting(request.id);

      var requestIdToOpen = request.id;
      if (app.isOnline) {
        try {
          await sync.syncPending();
          await sync.load(request.id);
        } catch (_) {
          // SyncService tracks a user-facing message; avoid blocking navigation.
        }

        var refreshed = sync.cached(request.id);
        if (refreshed == null) {
          try {
            final currentRide = await rideService.fetchCurrentRide();
            if (currentRide != null) {
              final resolved = await sync.upsertRemoteRide(currentRide);
              if (resolved != null) {
                requestIdToOpen = resolved.id;
                refreshed = resolved;
              }
            }
          } catch (_) {}
        }

        if (refreshed == null && context.mounted) {
          final latestAfterSync = await entitlement.refresh();
          if ((latestAfterSync?.blocked ?? entitlement.isBlocked) && context.mounted) {
            await navigator.pushReplacement(
              MaterialPageRoute(builder: (_) => const PaywallPlaceholderScreen()),
            );
            return;
          }
        }
        if (refreshed == null && context.mounted) {
          return;
        }
      } else {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text(UserFacingMessages.rideRequestQueued)),
          );
        }
      }

      final openedRequest = sync.cached(requestIdToOpen);
      if (openedRequest?.status == 'accepted') {
        await rideSession.saveStudentMatched(requestIdToOpen);
      } else {
        await rideSession.saveStudentWaiting(requestIdToOpen);
      }

      if (!context.mounted) return;
      await navigator.push(
        MaterialPageRoute(
          builder: (_) => openedRequest?.status == 'accepted'
              ? RideMatchedScreen(requestId: requestIdToOpen)
              : WaitingForDriverScreen(requestId: requestIdToOpen),
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _requesting = false);
      } else {
        _requesting = false;
      }
    }
  }

  Future<void> _openPickupSearch(BuildContext context, List<MapLocation> locations) async {
    final selected = await showModalBottomSheet<MapLocation>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => _PickupSearchSheet(
        locations: locations,
        selectedId: _selectedPickup?.id,
      ),
    );
    if (!context.mounted || selected == null) return;
    setState(() => _selectedPickup = selected);
  }

  Future<void> _createCustomPickup(BuildContext context, LatLng point) async {
    setState(() => _draftPickupPoint = point);

    final pickupService = context.read<PickupService>();
    final controller = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Name this location'),
          content: TextField(
            controller: controller,
            decoration: const InputDecoration(hintText: 'e.g. Hostel Front'),
            autofocus: true,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => Navigator.of(context).pop(controller.text),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(controller.text),
              child: const Text('Save Pickup'),
            ),
          ],
        );
      },
    );

    if (!mounted) return;
    setState(() => _draftPickupPoint = null);

    final trimmed = name?.trim();
    if (trimmed == null || trimmed.isEmpty) return;

    final created = await pickupService.addCustomPickup(name: trimmed, point: point);
    if (!mounted) return;
    setState(() => _selectedPickup = created);
  }
}

class _PickupSearchSheet extends StatefulWidget {
  const _PickupSearchSheet({
    required this.locations,
    required this.selectedId,
  });

  final List<MapLocation> locations;
  final String? selectedId;

  @override
  State<_PickupSearchSheet> createState() => _PickupSearchSheetState();
}

class _PickupSearchSheetState extends State<_PickupSearchSheet> {
  final _controller = TextEditingController();

  @override
  Widget build(BuildContext context) {
    final query = _controller.text.trim().toLowerCase();
    final filtered = query.isEmpty
        ? widget.locations
        : widget.locations.where((l) => l.name.toLowerCase().contains(query)).toList();

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          left: 16,
          right: 16,
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 6),
            TextField(
              controller: _controller,
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search landmarks…',
              ),
              autofocus: true,
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 12),
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                itemCount: filtered.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, index) {
                  final l = filtered[index];
                  final selected = l.id == widget.selectedId;
                  return ListTile(
                    leading: Icon(selected ? Icons.check_circle : Icons.place),
                    title: Text(l.name),
                    onTap: () => Navigator.of(context).pop(l),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }
}

class _StatusBanner extends StatelessWidget {
  const _StatusBanner({
    required this.isOnline,
    required this.pendingNewRequests,
    required this.pendingStatusUpdates,
    required this.lastSyncMessage,
    required this.lastSyncMessageAt,
  });

  final bool isOnline;
  final int pendingNewRequests;
  final int pendingStatusUpdates;
  final String? lastSyncMessage;
  final DateTime? lastSyncMessageAt;

  @override
  Widget build(BuildContext context) {
    final text = isOnline ? 'Online' : 'Offline: your request will be queued';
    final icon = isOnline ? Icons.wifi : Icons.wifi_off;

    final pendingTotal = pendingNewRequests + pendingStatusUpdates;
    final showPending = pendingTotal > 0;
    final showLastMessage = lastSyncMessage != null &&
        lastSyncMessageAt != null &&
        DateTime.now().difference(lastSyncMessageAt!).inMinutes <= 3;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.white.withValues(alpha: 0.18)),
      ),
      child: Row(
        children: [
          Icon(icon, color: Colors.white),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  text,
                  style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800),
                  overflow: TextOverflow.ellipsis,
                ),
                if (showPending) ...[
                  const SizedBox(height: 4),
                  Text(
                    'Sync pending: $pendingTotal',
                    style: TextStyle(
                      color: Colors.white.withValues(alpha: 0.85),
                      fontWeight: FontWeight.w700,
                      fontSize: 12,
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
                if (showLastMessage) ...[
                  const SizedBox(height: 4),
                  Text(
                    lastSyncMessage!,
                    style: TextStyle(
                      color: Colors.white.withValues(alpha: 0.8),
                      fontWeight: FontWeight.w600,
                      fontSize: 12,
                    ),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}
