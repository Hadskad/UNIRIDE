import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../app/app_startup_coordinator.dart';
import '../../services/driver_wallet_activity_acknowledgements.dart';
import '../../services/driver_wallet_startup_coordinator.dart';
import '../../services/local_storage.dart';
import '../../services/wallet_read_model_service.dart';
import '../pay-receive/receive_payment/rider_receive_payment_screen.dart';
import '../settings/settings_screen.dart';
import '../wallet/rider_wallet_screen.dart';
import 'rider_bottom_nav_bar.dart';

class RiderHome extends StatefulWidget {
  const RiderHome({super.key});

  @override
  State<RiderHome> createState() => _RiderHomeState();
}

class _RiderHomeState extends State<RiderHome> with WidgetsBindingObserver {
  static const _maximumPopupItems = 50;

  RiderNavDestination _currentDestination = RiderNavDestination.home;
  DriverWalletStartupCoordinator? _walletStartup;
  DriverWalletActivityAcknowledgements? _acknowledgements;
  final ValueNotifier<List<WalletTransactionReadModel>> _popupItems =
      ValueNotifier(const []);
  final List<WalletTransactionReadModel> _popupOverflow = [];
  bool _popupOpen = false;
  bool _evaluationScheduled = false;
  final Set<RiderNavDestination> _mountedDestinations = {
    RiderNavDestination.home,
  };

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final nextStartup = context.read<DriverWalletStartupCoordinator?>();
    if (!identical(_walletStartup, nextStartup)) {
      _walletStartup?.removeListener(_onWalletChanged);
      _walletStartup = nextStartup;
      _walletStartup?.addListener(_onWalletChanged);
    }
    _acknowledgements ??= DriverWalletActivityAcknowledgements(
      storage: context.read<LocalStorage>(),
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _reportHomeVisibility();
    });
  }

  void _reportHomeVisibility() {
    final walletVisible = _currentDestination == RiderNavDestination.home;
    context.read<AppStartupCoordinator?>()?.setHomeVisible(walletVisible);
    _walletStartup?.setWalletVisible(walletVisible);
    if (walletVisible) _schedulePopupEvaluation();
  }

  void _onWalletChanged() {
    if (_currentDestination == RiderNavDestination.home) {
      _schedulePopupEvaluation();
      return;
    }
    // Establish the first server-confirmed baseline even if the driver moved
    // away from Home before Firestore replied. Later arrivals remain unread
    // and are presented when Home becomes visible again.
    _evaluateActivity(allowPopup: false);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        _currentDestination == RiderNavDestination.home) {
      _reportHomeVisibility();
    }
  }

  void _schedulePopupEvaluation() {
    if (!mounted ||
        _currentDestination != RiderNavDestination.home ||
        _evaluationScheduled) {
      return;
    }
    _evaluationScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _evaluationScheduled = false;
      if (mounted) _evaluateActivity(allowPopup: true);
    });
  }

  void _evaluateActivity({required bool allowPopup}) {
    final startup = _walletStartup?.state;
    final activity = startup?.activity;
    final userId = startup?.userId;
    final acknowledgements = _acknowledgements;
    if (startup == null ||
        activity == null ||
        userId == null ||
        acknowledgements == null) {
      return;
    }
    final evaluation = acknowledgements.evaluate(
      userId: userId,
      transactions: activity.value.transactions,
      isServerConfirmed: activity.isServerConfirmed,
    );
    if (evaluation.transactions.isEmpty ||
        !allowPopup ||
        _currentDestination != RiderNavDestination.home) {
      return;
    }
    if (_popupOpen) {
      _appendPopupItems(evaluation.transactions);
      return;
    }
    _appendPopupItems(evaluation.transactions);
    _showTransactionPopup(
      userId: userId,
      isServerConfirmed: activity.isServerConfirmed,
    );
  }

  void _appendPopupItems(Iterable<WalletTransactionReadModel> additions) {
    final visible = [..._popupItems.value];
    for (final item in additions) {
      final visibleIndex = visible.indexWhere(
        (current) => current.transactionId == item.transactionId,
      );
      if (visibleIndex >= 0) {
        visible[visibleIndex] = item;
        continue;
      }
      final overflowIndex = _popupOverflow.indexWhere(
        (current) => current.transactionId == item.transactionId,
      );
      if (overflowIndex >= 0) {
        _popupOverflow[overflowIndex] = item;
        continue;
      }
      if (visible.length < _maximumPopupItems) {
        visible.add(item);
      } else {
        _popupOverflow.add(item);
      }
    }
    _popupItems.value = List.unmodifiable(visible);
  }

  Future<void> _showTransactionPopup({
    required String userId,
    required bool isServerConfirmed,
  }) async {
    if (_popupOpen || !mounted || _popupItems.value.isEmpty) return;
    _popupOpen = true;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => PopScope(
        canPop: false,
        child: AlertDialog(
          title: const Text('Latest transactions'),
          content: SizedBox(
            width: double.maxFinite,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (!isServerConfirmed)
                  const Padding(
                    padding: EdgeInsets.only(bottom: 8),
                    child: Text(
                      'Previously loaded transactions. We will refresh them when connected.',
                      style: TextStyle(fontSize: 12, color: Colors.black54),
                    ),
                  ),
                Flexible(
                  child:
                      ValueListenableBuilder<List<WalletTransactionReadModel>>(
                        valueListenable: _popupItems,
                        builder: (context, items, _) => ListView.separated(
                          shrinkWrap: true,
                          itemCount: items.length,
                          separatorBuilder: (_, __) => const Divider(height: 1),
                          itemBuilder: (_, index) {
                            final item = items[index];
                            final credit =
                                item.direction ==
                                WalletTransactionDirection.credit;
                            return ListTile(
                              dense: true,
                              contentPadding: EdgeInsets.zero,
                              title: Text(_transactionTitle(item)),
                              subtitle: Text(item.status),
                              trailing: Text(
                                '${credit ? '+' : '-'}₦${item.amountNaira}',
                                style: TextStyle(
                                  fontWeight: FontWeight.w700,
                                  color: credit
                                      ? Colors.green.shade700
                                      : Colors.black87,
                                ),
                              ),
                            );
                          },
                        ),
                      ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () {
                final displayed = List<WalletTransactionReadModel>.of(
                  _popupItems.value,
                );
                _acknowledgements?.acknowledge(userId, displayed);
                Navigator.of(dialogContext).pop();
              },
              child: const Text('OK'),
            ),
          ],
        ),
      ),
    );
    _popupOpen = false;
    _popupItems.value = const [];
    if (_popupOverflow.isNotEmpty) {
      final overflow = List<WalletTransactionReadModel>.of(_popupOverflow);
      _popupOverflow.clear();
      _appendPopupItems(overflow);
      if (mounted && _currentDestination == RiderNavDestination.home) {
        await _showTransactionPopup(
          userId: userId,
          isServerConfirmed:
              _walletStartup?.state.activityServerConfirmed == true,
        );
      }
    } else if (mounted && _currentDestination == RiderNavDestination.home) {
      // A transaction can arrive after OK captured its exact acknowledgement
      // set but before the dialog's dismissal animation completes. Re-evaluate
      // the current shared snapshot so that arrival is not stranded unread.
      _schedulePopupEvaluation();
    }
  }

  String _transactionTitle(WalletTransactionReadModel item) =>
      switch (item.kind) {
        WalletTransactionKind.deposit => 'Wallet deposit',
        WalletTransactionKind.qrPaymentReceived =>
          item.counterpartyName == null
              ? 'Payment received'
              : 'From ${item.counterpartyName}',
        WalletTransactionKind.withdrawal => 'Withdrawal',
        WalletTransactionKind.qrPaymentSent => 'Payment sent',
      };

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBody: true,
      appBar: null,
      body: IndexedStack(
        index: _currentIndex,
        children: [
          _buildDestination(RiderNavDestination.home),
          _buildDestination(RiderNavDestination.receive),
          _buildDestination(RiderNavDestination.settings),
        ],
      ),
      bottomNavigationBar: RiderBottomNavBar(
        current: _currentDestination,
        onDestinationSelected: _selectDestination,
      ),
    );
  }

  int get _currentIndex {
    return switch (_currentDestination) {
      RiderNavDestination.home => 0,
      RiderNavDestination.receive => 1,
      RiderNavDestination.settings => 2,
    };
  }

  void _selectDestination(RiderNavDestination destination) {
    if (destination == _currentDestination) return;

    if (destination != RiderNavDestination.home) {
      _walletStartup?.releaseForUserIntent();
    }
    if (destination == RiderNavDestination.receive) {
      _walletStartup?.refreshQrForUserIntent();
    }
    setState(() {
      _mountedDestinations.add(destination);
      _currentDestination = destination;
    });
    _reportHomeVisibility();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _walletStartup?.removeListener(_onWalletChanged);
    _walletStartup?.setWalletVisible(false);
    _acknowledgements?.dispose();
    _popupItems.dispose();
    super.dispose();
  }

  Widget _buildDestination(RiderNavDestination destination) {
    if (!_mountedDestinations.contains(destination)) {
      return const SizedBox.shrink();
    }

    return switch (destination) {
      RiderNavDestination.home => const RiderWalletContent(),
      RiderNavDestination.receive => const Padding(
        padding: EdgeInsets.only(bottom: RiderBottomNavBar.reservedBodyHeight),
        child: RiderReceivePaymentContent(),
      ),
      RiderNavDestination.settings => const ColoredBox(
        color: Colors.white,
        child: Padding(
          padding: EdgeInsets.only(
            bottom: RiderBottomNavBar.reservedBodyHeight,
          ),
          child: SettingsScreen(),
        ),
      ),
    };
  }
}
