import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../features/paywall/paywall_placeholder_screen.dart';
import '../models/ride_request.dart';
import '../services/ride_entitlement_service.dart';
import '../services/ride_session_service.dart';
import '../services/sync_service.dart';
import '../state/app_controller.dart';
import 'ride_matched_screen.dart';

class WaitingForDriverScreen extends StatefulWidget {
  const WaitingForDriverScreen({
    super.key,
    required this.requestId,
  });

  final String requestId;

  @override
  State<WaitingForDriverScreen> createState() => _WaitingForDriverScreenState();
}

class _WaitingForDriverScreenState extends State<WaitingForDriverScreen> {
  Timer? _timer;
  bool _pushedMatched = false;
  bool _handledCompletion = false;
  bool _clearedCancelledSession = false;
  DateTime? _lastCheckedAt;

  @override
  void initState() {
    super.initState();
    final sync = context.read<SyncService>();
    unawaited(sync.load(widget.requestId));
    unawaited(sync.syncPending());

    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_refreshNow());
    });

    _timer = Timer.periodic(const Duration(seconds: 10), (_) async {
      await _refreshNow();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final sync = context.watch<SyncService>();
    final request = sync.cached(widget.requestId);
    final isOnline = context.select((AppController c) => c.isOnline);

    if (request == null) {
      return const _RideRequestScaffold(
        title: 'Ride Request',
        child: Center(
          child: SizedBox(
            width: 32,
            height: 32,
            child: CircularProgressIndicator(),
          ),
        ),
      );
    }

    final header = switch (request.status) {
      RideRequest.statusWaiting => 'Searching for Keke…',
      RideRequest.statusAccepted => 'Driver accepted',
      RideRequest.statusArriving => 'Driver arriving',
      RideRequest.statusPickedUp => 'Picked up',
      RideRequest.statusInProgress => 'Ride in progress',
      RideRequest.statusCompleted => 'Ride completed',
      RideRequest.statusCancelled => 'Request cancelled',
      _ => 'Ride status',
    };

    final canCancel =
        request.status != RideRequest.statusCompleted && request.status != RideRequest.statusCancelled;

    final elapsed = DateTime.now().difference(request.createdAt);
    final showSearchHint = request.status == RideRequest.statusWaiting && request.synced && elapsed.inSeconds >= 90;

    final showSyncMessage = sync.lastSyncMessage != null &&
        sync.lastSyncMessageAt != null &&
        DateTime.now().difference(sync.lastSyncMessageAt!).inMinutes <= 3;

    final hasDriverInfo = (request.driverName?.trim().isNotEmpty ?? false) &&
        (request.driverPhone?.trim().isNotEmpty ?? false);

    if (!_handledCompletion && request.status == RideRequest.statusCompleted) {
      _handledCompletion = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        final navigator = Navigator.of(context);
        final entitlement = context.read<RideEntitlementService>();
        await sessions.clear();
        if (!mounted) return;
        final latest = await entitlement.refresh();
        if (!mounted) return;
        if (latest?.blocked ?? entitlement.isBlocked) {
          await navigator.pushReplacement(
            MaterialPageRoute(builder: (_) => const PaywallPlaceholderScreen()),
          );
        }
      });
    }

    if (!_clearedCancelledSession && request.status == RideRequest.statusCancelled) {
      _clearedCancelledSession = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        await sessions.clear();
      });
    }

    if (!_pushedMatched && request.status == RideRequest.statusAccepted && hasDriverInfo) {
      _pushedMatched = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        final navigator = Navigator.of(context);
        await sessions.saveStudentMatched(request.id);
        if (!mounted) return;
        await navigator.pushReplacement(
          MaterialPageRoute(
            builder: (_) => RideMatchedScreen(requestId: request.id),
          ),
        );
      });
    }

    return _RideRequestScaffold(
      title: 'Ride Request',
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 18),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 520),
          child: Card(
            elevation: 12,
            shadowColor: Colors.black.withValues(alpha: 0.22),
            color: Colors.white.withValues(alpha: 0.1),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(22),
              side: BorderSide(color: Colors.white.withValues(alpha: 0.14)),
            ),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    header,
                    style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                  const SizedBox(height: 12),
                  _MetaChips(
                    online: isOnline,
                    queued: !request.synced,
                    pendingStatusSync: !request.statusSynced,
                    checkedAt: _lastCheckedAt,
                  ),
                  const SizedBox(height: 12),
                  if (showSyncMessage) ...[
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.10),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
                      ),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(Icons.info_outline, color: Colors.white.withValues(alpha: 0.9), size: 18),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              sync.lastSyncMessage!,
                              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                                color: Colors.white.withValues(alpha: 0.9),
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                  ],
                  _StatusRow(
                    status: request.status,
                    message: request.status == RideRequest.statusWaiting
                        ? (!request.synced
                            ? (isOnline
                                ? 'Sending your request to the server…'
                                : 'Offline. Your request will send when you’re back online.')
                            : (isOnline
                                ? (showSearchHint
                                    ? 'No riders nearby yet. Keep waiting…'
                                    : 'Waiting for a driver to accept your request…')
                                : 'Offline. Your request will send when you’re back online.'))
                        : 'Status: ${request.status}',
                  ),
                  const SizedBox(height: 16),
                  _InfoTile(
                    label: 'Request ID',
                    value: _shortId(request.id),
                  ),
                  const SizedBox(height: 10),
                  _InfoTile(
                    label: 'Created',
                    value: _formatCreatedAt(context, request.createdAt),
                  ),
                  const SizedBox(height: 10),
                  _InfoTile(
                    label: 'Driver',
                    value: hasDriverInfo ? '${request.driverName} • ${request.driverPhone}' : 'Not assigned yet',
                  ),
                  if (request.vehicleInfo?.trim().isNotEmpty ?? false) ...[
                    const SizedBox(height: 10),
                    _InfoTile(label: 'Plate number', value: request.vehicleInfo!.trim()),
                  ],
                  const SizedBox(height: 14),
                  _InfoTile(label: 'Pickup', value: request.pickupName),
                  const SizedBox(height: 10),
                  _InfoTile(label: 'Destination', value: request.destinationName),
                  if (canCancel) ...[
                    const SizedBox(height: 18),
                    SizedBox(
                      height: 50,
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white,
                          side: BorderSide(color: Colors.white.withValues(alpha: 0.35)),
                          backgroundColor: Colors.white.withValues(alpha: 0.06),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                          textStyle: const TextStyle(fontWeight: FontWeight.w800),
                        ),
                        onPressed: () => _confirmCancel(sync, request.id),
                        child: const Text('Cancel Request'),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _refreshNow() async {
    final sync = context.read<SyncService>();
    await sync.syncPending();
    final request = sync.cached(widget.requestId) ?? await sync.load(widget.requestId);
    if (request == null || !request.synced) return;
    await sync.pollStatus(widget.requestId);
    if (!mounted) return;
    setState(() => _lastCheckedAt = DateTime.now());
  }

  Future<void> _confirmCancel(SyncService sync, String requestId) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Cancel request?'),
          content: const Text('This will cancel the ride request. You can request again anytime.'),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Keep'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Cancel'),
            ),
          ],
        );
      },
    );

    if (confirmed != true) return;
    if (!mounted) return;

    final sessions = context.read<RideSessionService>();
    await sync.setStatus(
      requestId: requestId,
      status: RideRequest.statusCancelled,
    );
    await sessions.clear();
  }

  static String _shortId(String id) {
    final trimmed = id.trim();
    if (trimmed.length <= 8) return trimmed;
    return '${trimmed.substring(0, 4)}…${trimmed.substring(trimmed.length - 3)}';
  }

  static String _formatCreatedAt(BuildContext context, DateTime createdAt) {
    final time = TimeOfDay.fromDateTime(createdAt).format(context);
    final date = '${createdAt.year.toString().padLeft(4, '0')}-'
        '${createdAt.month.toString().padLeft(2, '0')}-'
        '${createdAt.day.toString().padLeft(2, '0')}';
    return '$date • $time';
  }
}

class _RideRequestScaffold extends StatelessWidget {
  const _RideRequestScaffold({
    required this.title,
    required this.child,
  });

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        foregroundColor: Colors.white,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        title: Text(
          title,
          style: const TextStyle(fontWeight: FontWeight.w900),
        ),
      ),
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  UnirideTheme.splashBlueTop,
                  UnirideTheme.splashBlueBottom,
                ],
              ),
            ),
          ),
          SafeArea(
            top: false,
            child: Center(child: child),
          ),
        ],
      ),
    );
  }
}

class _StatusRow extends StatelessWidget {
  const _StatusRow({
    required this.status,
    required this.message,
  });

  final String status;
  final String message;

  @override
  Widget build(BuildContext context) {
    final indicatorColor = switch (status) {
      RideRequest.statusWaiting => UnirideTheme.splashGold,
      RideRequest.statusAccepted => const Color(0xFF41B349),
      RideRequest.statusArriving => const Color(0xFF41B349),
      RideRequest.statusPickedUp => const Color(0xFF41B349),
      RideRequest.statusInProgress => const Color(0xFF41B349),
      RideRequest.statusCompleted => Colors.white,
      RideRequest.statusCancelled => Colors.white,
      _ => UnirideTheme.splashGold,
    };

    final indicator = switch (status) {
      RideRequest.statusWaiting ||
      RideRequest.statusArriving ||
      RideRequest.statusPickedUp ||
      RideRequest.statusInProgress =>
        CircularProgressIndicator(strokeWidth: 2.2, color: indicatorColor),
      RideRequest.statusAccepted => Icon(Icons.check_circle, color: indicatorColor, size: 20),
      RideRequest.statusCompleted => const Icon(Icons.verified, color: Colors.white, size: 20),
      RideRequest.statusCancelled => const Icon(Icons.cancel, color: Colors.white, size: 20),
      _ => CircularProgressIndicator(strokeWidth: 2.2, color: indicatorColor),
    };

    return Row(
      children: [
        SizedBox(
          width: 18,
          height: 18,
          child: Center(child: indicator),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            message,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: Colors.white.withValues(alpha: 0.92),
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      ],
    );
  }
}

class _InfoTile extends StatelessWidget {
  const _InfoTile({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            label,
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: Colors.white.withValues(alpha: 0.78),
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            value,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }
}

class _MetaChips extends StatelessWidget {
  const _MetaChips({
    required this.online,
    required this.queued,
    required this.pendingStatusSync,
    required this.checkedAt,
  });

  final bool online;
  final bool queued;
  final bool pendingStatusSync;
  final DateTime? checkedAt;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final chipStyle = base.textTheme.labelMedium?.copyWith(
      color: Colors.white,
      fontWeight: FontWeight.w800,
    );

    final checkedText = checkedAt == null ? null : 'Checked ${TimeOfDay.fromDateTime(checkedAt!).format(context)}';

    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        _Chip(
          text: online ? 'Online' : 'Offline',
          icon: online ? Icons.wifi : Icons.wifi_off,
          style: chipStyle,
        ),
        _Chip(
          text: queued ? 'Queued' : 'Sent',
          icon: queued ? Icons.schedule : Icons.check,
          style: chipStyle,
        ),
        if (pendingStatusSync)
          _Chip(
            text: 'Pending update',
            icon: Icons.sync,
            style: chipStyle,
          ),
        if (checkedText != null)
          _Chip(
            text: checkedText,
            icon: Icons.access_time,
            style: chipStyle,
          ),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({
    required this.text,
    required this.icon,
    required this.style,
  });

  final String text;
  final IconData icon;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: Colors.white.withValues(alpha: 0.92), size: 16),
          const SizedBox(width: 6),
          Text(text, style: style),
        ],
      ),
    );
  }
}
