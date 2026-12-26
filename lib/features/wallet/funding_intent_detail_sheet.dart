import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../services/support_contacts.dart';
import '../../services/wallet_funding_service.dart';
import '../../services/wallet_read_model_service.dart';

Future<void> showFundingIntentDetailSheet(
  BuildContext context, {
  required String intentId,
  WalletTransactionReadModel? transaction,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) =>
        _FundingIntentDetailSheet(intentId: intentId, transaction: transaction),
  );
}

class _FundingIntentDetailSheet extends StatefulWidget {
  const _FundingIntentDetailSheet({required this.intentId, this.transaction});

  final String intentId;
  final WalletTransactionReadModel? transaction;

  @override
  State<_FundingIntentDetailSheet> createState() =>
      _FundingIntentDetailSheetState();
}

class _FundingIntentDetailSheetState extends State<_FundingIntentDetailSheet> {
  FundingIntent? _intent;
  Object? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final intent = await context
          .read<WalletFundingService>()
          .fetchIntentDetails(widget.intentId);
      if (!mounted) return;
      setState(() => _intent = intent);
    } catch (error) {
      if (mounted) setState(() => _error = error);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final intent = _intent;
    final transaction = widget.transaction;
    final amount =
        intent?.creditedAmountNaira ??
        intent?.requestedAmountNaira ??
        transaction?.amountNaira;
    final status = intent == null
        ? transaction?.status ?? 'pending'
        : _statusLabel(intent.status);
    final reviewCode = intent?.reviewCode ?? transaction?.reviewCode;
    final normalizedStatus = status.toLowerCase();
    final message = switch (normalizedStatus) {
      'successful' => _statusMessage(status),
      'failed' => intent?.failureReason ?? _statusMessage(status),
      'review_required' || 'under review' =>
        intent?.reviewMessage ??
            transaction?.reviewMessage ??
            _statusMessage(status),
      _ => _statusMessage(status),
    };
    final reference = intent?.supportReference ?? widget.intentId;
    final createdAt = intent?.createdAt ?? transaction?.createdAt;
    final updatedAt =
        intent?.reviewResolvedAt ?? intent?.updatedAt ?? transaction?.updatedAt;

    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        14,
        20,
        24 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 42,
                height: 4,
                decoration: BoxDecoration(
                  color: Colors.black26,
                  borderRadius: BorderRadius.circular(99),
                ),
              ),
            ),
            const SizedBox(height: 20),
            Text(
              'Top-up details',
              style: Theme.of(
                context,
              ).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w900),
            ),
            const SizedBox(height: 18),
            if (amount != null)
              _DetailRow(label: 'Amount', value: '₦${_formatNaira(amount)}'),
            _DetailRow(label: 'Status', value: _titleCase(status)),
            if (reviewCode != null)
              _DetailRow(label: 'Review code', value: reviewCode),
            if (createdAt != null)
              _DetailRow(label: 'Created', value: _formatDate(createdAt)),
            if (updatedAt != null)
              _DetailRow(label: 'Last updated', value: _formatDate(updatedAt)),
            if (message.isNotEmpty) ...[
              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: const Color(0xFFEAF4FF),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Text(message),
              ),
            ],
            const SizedBox(height: 12),
            _DetailRow(label: 'Support reference', value: reference),
            OutlinedButton.icon(
              onPressed: () => _copyReference(reference),
              icon: const Icon(Icons.copy_rounded),
              label: const Text('Copy support reference'),
            ),
            if (_loading) ...[
              const SizedBox(height: 14),
              const LinearProgressIndicator(),
            ],
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(
                'Live details could not be loaded. Showing the latest saved wallet activity.',
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
              TextButton(onPressed: _load, child: const Text('Try again')),
            ],
            const SizedBox(height: 18),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => _contactSupport(email: true),
                    icon: const Icon(Icons.email_outlined),
                    label: const Text('Email'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.icon(
                    onPressed: () => _contactSupport(email: false),
                    icon: const Icon(Icons.chat_outlined),
                    label: const Text('WhatsApp'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _copyReference(String reference) async {
    await Clipboard.setData(ClipboardData(text: reference));
    if (!mounted) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Support reference copied')));
  }

  Future<void> _contactSupport({required bool email}) async {
    final reference = _intent?.supportReference ?? widget.intentId;
    final message =
        'Hello DigiCamp support, please help me with top-up $reference.';
    final uri = email
        ? digiCampSupportEmailUri(
            subject: 'Top-up support: $reference',
            body: message,
          )
        : digiCampSupportWhatsAppUri(message: message);
    final opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!opened && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open the support app.')),
      );
    }
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 116,
            child: Text(label, style: const TextStyle(color: Colors.black54)),
          ),
          Expanded(
            child: SelectableText(
              value,
              textAlign: TextAlign.right,
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }
}

String _statusLabel(FundingStatus status) => switch (status) {
  FundingStatus.initiating => 'preparing',
  FundingStatus.awaitingPayment => 'awaiting payment',
  FundingStatus.verifying => 'verifying',
  FundingStatus.credited => 'successful',
  FundingStatus.failed => 'failed',
  FundingStatus.expiredInstructions => 'expired',
  FundingStatus.reviewRequired => 'under review',
};

String _statusMessage(String status) => switch (status.toLowerCase()) {
  'successful' => 'This top-up was credited to your wallet.',
  'failed' => 'This top-up was not completed.',
  'review_required' ||
  'under review' => 'DigiCamp support can review this top-up safely.',
  _ => 'This top-up is still being processed.',
};

String _formatNaira(int value) => value.toString().replaceAllMapped(
  RegExp(r'\B(?=(\d{3})+(?!\d))'),
  (_) => ',',
);

String _formatDate(DateTime value) =>
    value.toLocal().toString().split('.').first;

String _titleCase(String value) => value
    .split(RegExp(r'[ _]+'))
    .where((part) => part.isNotEmpty)
    .map((part) => '${part[0].toUpperCase()}${part.substring(1).toLowerCase()}')
    .join(' ');
