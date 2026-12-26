import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'wallet_deposit_service.dart';

class WalletDepositDeepLinkEvent {
  const WalletDepositDeepLinkEvent({
    required this.state,
    required this.message,
    this.txRef,
    this.transactionId,
  });

  final WalletDepositDeepLinkState state;
  final String message;
  final String? txRef;
  final String? transactionId;
}

enum WalletDepositDeepLinkState {
  confirming,
  pending,
  reviewRequired,
  failed,
  funded,
}

const String kWalletDepositPendingMessage =
    "Deposit pending. We'll update your wallet once confirmed.";
const String kWalletDepositFailedMessage =
    'Deposit failed. No money was added to your wallet.';
const String kWalletDepositReviewRequiredMessage =
    "Deposit is being reviewed. We'll update your wallet once confirmed.";

class WalletDepositDeepLinkService extends ChangeNotifier {
  WalletDepositDeepLinkService({
    required WalletDepositService walletDepositService,
    MethodChannel channel = const MethodChannel(
      'com.neurax.uniride/deep_links',
    ),
  }) : _walletDepositService = walletDepositService,
       _channel = channel;

  final WalletDepositService _walletDepositService;
  final MethodChannel _channel;

  bool _started = false;
  WalletDepositDeepLinkEvent? _latestEvent;

  WalletDepositDeepLinkEvent? get latestEvent => _latestEvent;

  Future<void> start() async {
    if (_started) return;
    _started = true;
    _channel.setMethodCallHandler(_handleNativeCall);

    try {
      final initialLink = await _channel.invokeMethod<String>('getInitialLink');
      if (initialLink != null && initialLink.trim().isNotEmpty) {
        unawaited(handleLink(initialLink));
      }
    } on MissingPluginException {
      // Platforms without the native bridge simply do not receive deposit links.
    } catch (_) {
      _setEvent(
        const WalletDepositDeepLinkEvent(
          state: WalletDepositDeepLinkState.failed,
          message: 'Unable to read payment return link.',
        ),
      );
    }
  }

  Future<dynamic> _handleNativeCall(MethodCall call) async {
    if (call.method != 'onDeepLink') return null;
    final link = call.arguments?.toString();
    if (link == null || link.trim().isEmpty) return null;
    await handleLink(link);
    return null;
  }

  Future<void> handleLink(String link) async {
    final uri = Uri.tryParse(link.trim());
    if (uri == null || !_isDepositResultUri(uri)) return;

    final txRef = uri.queryParameters['tx_ref']?.trim();
    final transactionId = uri.queryParameters['transaction_id']?.trim();
    if (txRef == null ||
        txRef.isEmpty ||
        transactionId == null ||
        transactionId.isEmpty) {
      _setEvent(
        WalletDepositDeepLinkEvent(
          state: WalletDepositDeepLinkState.failed,
          message: 'Payment returned without complete verification details.',
          txRef: txRef,
          transactionId: transactionId,
        ),
      );
      return;
    }

    _setEvent(
      WalletDepositDeepLinkEvent(
        state: WalletDepositDeepLinkState.confirming,
        message: 'Confirming deposit...',
        txRef: txRef,
        transactionId: transactionId,
      ),
    );

    try {
      final result = await _walletDepositService.verifyDeposit(
        txRef: txRef,
        transactionId: transactionId,
      );

      if (result.isSuccessful) {
        _setEvent(
          WalletDepositDeepLinkEvent(
            state: WalletDepositDeepLinkState.funded,
            message: 'Wallet funded successfully.',
            txRef: txRef,
            transactionId: transactionId,
          ),
        );
        return;
      }

      if (result.isFailed) {
        _setEvent(
          WalletDepositDeepLinkEvent(
            state: WalletDepositDeepLinkState.failed,
            message: kWalletDepositFailedMessage,
            txRef: txRef,
            transactionId: transactionId,
          ),
        );
        return;
      }

      if (result.isReviewRequired) {
        _setEvent(
          WalletDepositDeepLinkEvent(
            state: WalletDepositDeepLinkState.reviewRequired,
            message: kWalletDepositReviewRequiredMessage,
            txRef: txRef,
            transactionId: transactionId,
          ),
        );
        return;
      }

      _setEvent(
        WalletDepositDeepLinkEvent(
          state: WalletDepositDeepLinkState.pending,
          message: kWalletDepositPendingMessage,
          txRef: txRef,
          transactionId: transactionId,
        ),
      );
    } on WalletDepositServiceException {
      _setEvent(
        WalletDepositDeepLinkEvent(
          state: WalletDepositDeepLinkState.pending,
          message: kWalletDepositPendingMessage,
          txRef: txRef,
          transactionId: transactionId,
        ),
      );
    } catch (_) {
      _setEvent(
        WalletDepositDeepLinkEvent(
          state: WalletDepositDeepLinkState.pending,
          message: kWalletDepositPendingMessage,
          txRef: txRef,
          transactionId: transactionId,
        ),
      );
    }
  }

  bool _isDepositResultUri(Uri uri) {
    return uri.scheme == 'uniride' && uri.host == 'deposit-result';
  }

  void _setEvent(WalletDepositDeepLinkEvent event) {
    _latestEvent = event;
    notifyListeners();
  }
}
