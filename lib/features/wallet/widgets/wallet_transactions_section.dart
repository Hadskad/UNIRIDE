import 'package:flutter/material.dart';

import 'package:provider/provider.dart';

import '../../../services/wallet_read_model_service.dart';
import '../funding_intent_detail_sheet.dart';

class WalletTransactionsSection extends StatelessWidget {
  const WalletTransactionsSection({
    super.key,
    required this.transactions,
    required this.onViewMore,
    this.emptyMessage = 'No wallet transactions yet.',
    this.cardBorderRadius = 25,
    this.horizontalPadding,
    this.isLoading = false,
    this.statusMessage,
    this.onRetry,
  });

  final List<WalletTransactionReadModel> transactions;
  final VoidCallback onViewMore;
  final String emptyMessage;
  final double cardBorderRadius;
  final double? horizontalPadding;
  final bool isLoading;
  final String? statusMessage;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 420;
        final sidePadding = horizontalPadding ?? (compact ? 18.0 : 22.0);
        return Container(
          padding: EdgeInsets.fromLTRB(sidePadding, 21, sidePadding, 22),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(cardBorderRadius),
            border: Border.all(color: const Color(0xFFDADADA)),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.03),
                blurRadius: 12,
                offset: const Offset(0, 4),
              ),
            ],
          ),
          child: Column(
            children: [
              _TransactionsHeader(compact: compact, onViewMore: onViewMore),
              if (statusMessage != null) ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        statusMessage!,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: const Color(0xFF666B72),
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                    if (onRetry != null)
                      TextButton(
                        onPressed: onRetry,
                        child: const Text('Retry'),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 22),
              if (isLoading)
                const _WalletTransactionsPlaceholder()
              else if (transactions.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 18),
                  child: Text(
                    emptyMessage,
                    style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                      color: const Color(0xFF555A60),
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                )
              else
                for (
                  var index = 0;
                  index < transactions.length;
                  index += 1
                ) ...[
                  WalletTransactionTile(
                    transaction: transactions[index],
                    compact: compact,
                  ),
                  if (index < transactions.length - 1)
                    Padding(
                      padding: EdgeInsets.only(left: compact ? 58 : 78),
                      child: const Divider(height: 1, color: Color(0xFFDADADA)),
                    ),
                ],
            ],
          ),
        );
      },
    );
  }
}

class _WalletTransactionsPlaceholder extends StatelessWidget {
  const _WalletTransactionsPlaceholder();

  @override
  Widget build(BuildContext context) {
    return const Column(
      key: ValueKey('wallet-transactions-placeholder'),
      children: [
        _WalletTransactionPlaceholderRow(),
        Divider(height: 1, color: Color(0xFFDADADA)),
        _WalletTransactionPlaceholderRow(),
        Divider(height: 1, color: Color(0xFFDADADA)),
        _WalletTransactionPlaceholderRow(),
      ],
    );
  }
}

class _WalletTransactionPlaceholderRow extends StatelessWidget {
  const _WalletTransactionPlaceholderRow();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 16),
      child: Row(
        children: [
          Container(
            width: 42,
            height: 42,
            decoration: const BoxDecoration(
              color: Color(0xFFE9EDF2),
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 150,
                  height: 13,
                  decoration: BoxDecoration(
                    color: const Color(0xFFE9EDF2),
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
                const SizedBox(height: 9),
                Container(
                  width: 94,
                  height: 11,
                  decoration: BoxDecoration(
                    color: const Color(0xFFF0F2F5),
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class WalletTransactionHistoryScreen extends StatefulWidget {
  const WalletTransactionHistoryScreen({super.key, required this.audience});

  final WalletTransactionAudience audience;

  @override
  State<WalletTransactionHistoryScreen> createState() =>
      _WalletTransactionHistoryScreenState();
}

class _WalletTransactionHistoryScreenState
    extends State<WalletTransactionHistoryScreen> {
  final ScrollController _scrollController = ScrollController();
  final List<WalletTransactionReadModel> _transactions = [];
  Object? _nextPageToken;
  bool _loadingInitial = true;
  bool _loadingMore = false;
  bool _hasMore = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_handleScroll);
    _loadInitial();
  }

  @override
  void dispose() {
    _scrollController
      ..removeListener(_handleScroll)
      ..dispose();
    super.dispose();
  }

  Future<void> _loadInitial() async {
    setState(() {
      _loadingInitial = true;
      _errorMessage = null;
      _transactions.clear();
      _nextPageToken = null;
      _hasMore = false;
    });
    try {
      final page = await context
          .read<WalletReadModelService>()
          .fetchWalletTransactionsPage(audience: widget.audience);
      if (!mounted) return;
      setState(() {
        _transactions.addAll(page.items);
        _nextPageToken = page.nextPageToken;
        _hasMore = page.hasMore;
        _loadingInitial = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Unable to load wallet transactions.';
        _loadingInitial = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore || !_hasMore) return;
    setState(() {
      _loadingMore = true;
      _errorMessage = null;
    });
    try {
      final page = await context
          .read<WalletReadModelService>()
          .fetchWalletTransactionsPage(
            audience: widget.audience,
            pageToken: _nextPageToken,
          );
      if (!mounted) return;
      final seen = _transactions
          .map((transaction) => transaction.transactionId)
          .toSet();
      setState(() {
        _transactions.addAll(
          page.items.where(
            (transaction) => seen.add(transaction.transactionId),
          ),
        );
        _nextPageToken = page.nextPageToken;
        _hasMore = page.hasMore && page.items.isNotEmpty;
        _loadingMore = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Unable to load more transactions.';
        _loadingMore = false;
      });
    }
  }

  void _handleScroll() {
    if (!_scrollController.hasClients || !_hasMore) return;
    final position = _scrollController.position;
    if (position.pixels >= position.maxScrollExtent - 280) {
      _loadMore();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        backgroundColor: Colors.white,
        foregroundColor: Colors.black,
        elevation: 0,
        title: const Text('Wallet Transactions'),
      ),
      body: RefreshIndicator(
        onRefresh: _loadInitial,
        child: _buildBody(context),
      ),
    );
  }

  Widget _buildBody(BuildContext context) {
    if (_loadingInitial) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_transactions.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(24, 42, 24, 24),
        children: [
          Center(
            child: Text(
              _errorMessage ?? 'No wallet transactions yet.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                color: const Color(0xFF555A60),
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
          if (_errorMessage != null) ...[
            const SizedBox(height: 16),
            Center(
              child: TextButton(
                onPressed: _loadInitial,
                child: const Text('Retry'),
              ),
            ),
          ],
        ],
      );
    }

    return ListView.separated(
      controller: _scrollController,
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(24, 12, 24, 32),
      itemBuilder: (context, index) {
        if (index == _transactions.length) {
          return Padding(
            padding: const EdgeInsets.symmetric(vertical: 18),
            child: Center(
              child: _loadingMore
                  ? const CircularProgressIndicator()
                  : TextButton(
                      onPressed: _loadMore,
                      child: Text(
                        _errorMessage == null ? 'Load more' : 'Retry',
                      ),
                    ),
            ),
          );
        }
        return WalletTransactionTile(
          transaction: _transactions[index],
          compact: MediaQuery.sizeOf(context).width < 420,
        );
      },
      separatorBuilder: (context, index) {
        if (index >= _transactions.length - 1) return const SizedBox.shrink();
        return const Divider(height: 1, color: Color(0xFFDADADA));
      },
      itemCount:
          _transactions.length + (_hasMore || _errorMessage != null ? 1 : 0),
    );
  }
}

class WalletTransactionTile extends StatelessWidget {
  const WalletTransactionTile({
    super.key,
    required this.transaction,
    required this.compact,
  });

  final WalletTransactionReadModel transaction;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final amountColor = switch (transaction.kind) {
      WalletTransactionKind.deposit
          when transaction.status.toLowerCase() == 'review_required' =>
        const Color(0xFFB35C00),
      WalletTransactionKind.deposit when _isNonCreditedDeposit(transaction) =>
        const Color(0xFFC51616),
      _ => switch (transaction.direction) {
        WalletTransactionDirection.credit => const Color(0xFF128A24),
        WalletTransactionDirection.debit => const Color(0xFFC51616),
      },
    };

    final content = Padding(
      padding: EdgeInsets.symmetric(
        horizontal: transaction.fundingIntentId == null ? 0 : 4,
        vertical: compact ? 16 : 18,
      ),
      child: Row(
        crossAxisAlignment: compact
            ? CrossAxisAlignment.start
            : CrossAxisAlignment.center,
        children: [
          _TransactionIcon(kind: transaction.kind, compact: compact),
          SizedBox(width: compact ? 12 : 20),
          Expanded(
            child: _TransactionDetails(
              transaction: transaction,
              compact: compact,
              amountColor: amountColor,
            ),
          ),
          if (!compact) ...[
            const SizedBox(width: 12),
            _TransactionAmount(
              transaction: transaction,
              color: amountColor,
              compact: compact,
            ),
          ],
        ],
      ),
    );
    final fundingIntentId = transaction.fundingIntentId;
    if (fundingIntentId == null) return content;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => showFundingIntentDetailSheet(
        context,
        intentId: fundingIntentId,
        transaction: transaction,
      ),
      child: content,
    );
  }
}

class _TransactionsHeader extends StatelessWidget {
  const _TransactionsHeader({required this.compact, required this.onViewMore});

  final bool compact;
  final VoidCallback onViewMore;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Text(
            'Wallet Transactions',
            maxLines: compact ? 2 : 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              color: Colors.black,
              fontSize: compact ? 18 : 22,
              fontWeight: FontWeight.w500,
              height: 1.1,
            ),
          ),
        ),
        TextButton(
          onPressed: onViewMore,
          style: TextButton.styleFrom(
            foregroundColor: const Color(0xFF0A315D),
            minimumSize: const Size(0, 40),
            padding: const EdgeInsets.symmetric(horizontal: 6),
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            textStyle: TextStyle(
              fontSize: compact ? 17 : 22,
              fontWeight: FontWeight.w500,
            ),
          ),
          child: const Text('View More'),
        ),
      ],
    );
  }
}

class _TransactionDetails extends StatelessWidget {
  const _TransactionDetails({
    required this.transaction,
    required this.compact,
    required this.amountColor,
  });

  final WalletTransactionReadModel transaction;
  final bool compact;
  final Color amountColor;

  @override
  Widget build(BuildContext context) {
    final title = Text(
      _titleForTransaction(transaction),
      maxLines: compact ? 4 : 2,
      overflow: TextOverflow.ellipsis,
      style: Theme.of(context).textTheme.headlineSmall?.copyWith(
        color: Colors.black,
        fontSize: compact ? 19 : 21,
        fontWeight: FontWeight.w600,
        height: 1.1,
      ),
    );
    final subtitle = Text(
      _subtitleForTransaction(context, transaction),
      maxLines: compact ? 3 : 2,
      overflow: TextOverflow.ellipsis,
      style: Theme.of(context).textTheme.titleLarge?.copyWith(
        color: const Color(0xFF555A60),
        fontSize: compact ? 16 : 17,
        fontWeight: FontWeight.w400,
        height: 1.2,
      ),
    );

    if (!compact) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [title, const SizedBox(height: 8), subtitle],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        title,
        const SizedBox(height: 8),
        subtitle,
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerRight,
          child: _TransactionAmount(
            transaction: transaction,
            color: amountColor,
            compact: compact,
          ),
        ),
      ],
    );
  }
}

class _TransactionAmount extends StatelessWidget {
  const _TransactionAmount({
    required this.transaction,
    required this.color,
    required this.compact,
  });

  final WalletTransactionReadModel transaction;
  final Color color;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final prefix = _amountPrefix(transaction);
    return Text(
      '$prefix\u20A6${_formatPlainAmount(transaction.amountNaira)}',
      maxLines: 1,
      overflow: TextOverflow.visible,
      textAlign: TextAlign.right,
      style: Theme.of(context).textTheme.headlineSmall?.copyWith(
        color: color,
        fontSize: compact ? 20 : 24,
        fontWeight: FontWeight.w500,
      ),
    );
  }
}

class _TransactionIcon extends StatelessWidget {
  const _TransactionIcon({required this.kind, required this.compact});

  final WalletTransactionKind kind;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: compact ? 46 : 58,
      height: compact ? 46 : 58,
      decoration: const BoxDecoration(
        color: Color(0xFFFEFEFE),
        shape: BoxShape.circle,
      ),
      child: Center(
        child: switch (kind) {
          WalletTransactionKind.deposit => Icon(
            Icons.file_download_outlined,
            color: const Color(0xFF0A315D),
            size: compact ? 28 : 32,
          ),
          WalletTransactionKind.withdrawal => Icon(
            Icons.file_upload_outlined,
            color: const Color(0xFF0A315D),
            size: compact ? 28 : 32,
          ),
          WalletTransactionKind.qrPaymentSent ||
          WalletTransactionKind.qrPaymentReceived => _QrPaymentIcon(
            compact: compact,
          ),
        },
      ),
    );
  }
}

class _QrPaymentIcon extends StatelessWidget {
  const _QrPaymentIcon({required this.compact});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    return Stack(
      alignment: Alignment.center,
      children: [
        Icon(
          Icons.directions_car_outlined,
          color: const Color(0xFF0A315D),
          size: compact ? 32 : 38,
        ),
        Positioned(
          right: compact ? 6 : 9,
          bottom: compact ? 7 : 10,
          child: Container(
            width: compact ? 17 : 20,
            height: compact ? 17 : 20,
            decoration: BoxDecoration(
              color: Colors.white,
              shape: BoxShape.circle,
              border: Border.all(color: const Color(0xFF0A315D), width: 2),
            ),
            child: Icon(
              Icons.check_rounded,
              color: const Color(0xFF0A315D),
              size: compact ? 12 : 14,
            ),
          ),
        ),
      ],
    );
  }
}

String _titleForTransaction(WalletTransactionReadModel transaction) {
  return switch (transaction.kind) {
    WalletTransactionKind.deposit => _depositTitle(transaction.status),
    WalletTransactionKind.qrPaymentSent =>
      transaction.counterpartyName == null ||
              transaction.counterpartyName!.isEmpty
          ? 'Payment to driver'
          : 'Payment to ${transaction.counterpartyName}',
    WalletTransactionKind.qrPaymentReceived =>
      transaction.counterpartyName == null ||
              transaction.counterpartyName!.isEmpty
          ? 'Payment received'
          : 'Payment from ${transaction.counterpartyName}',
    WalletTransactionKind.withdrawal => 'Withdrawal ${transaction.status}',
  };
}

String _amountPrefix(WalletTransactionReadModel transaction) {
  if (_isNonCreditedDeposit(transaction)) return '';
  return transaction.direction == WalletTransactionDirection.credit ? '+' : '-';
}

bool _isNonCreditedDeposit(WalletTransactionReadModel transaction) {
  if (transaction.kind != WalletTransactionKind.deposit) return false;
  return transaction.status.toLowerCase() != 'successful';
}

String _subtitleForTransaction(
  BuildContext context,
  WalletTransactionReadModel transaction,
) {
  final timeLabel = _formatTransactionTime(context, transaction.createdAt);
  return switch (transaction.kind) {
    WalletTransactionKind.deposit => _joinTransactionDetails([
      _depositSubtitle(transaction),
      if (timeLabel != null) timeLabel,
    ]),
    WalletTransactionKind.qrPaymentSent => _joinTransactionDetails([
      'Paid from wallet',
      if ((transaction.commissionAmountNaira ?? 0) > 0)
        'Fee \u20A6${_formatPlainAmount(transaction.commissionAmountNaira!)}',
      if (timeLabel != null) timeLabel,
    ]),
    WalletTransactionKind.qrPaymentReceived => _joinTransactionDetails([
      transaction.grossAmountNaira == null || transaction.grossAmountNaira! <= 0
          ? 'From wallet'
          : 'Paid \u20A6${_formatPlainAmount(transaction.grossAmountNaira!)}',
      if (timeLabel != null) timeLabel,
    ]),
    WalletTransactionKind.withdrawal => _joinTransactionDetails([
      if (transaction.bankName != null && transaction.bankName!.isNotEmpty)
        '${transaction.bankName} - ****${transaction.accountNumberLast4 ?? ''}'
      else
        'Driver withdrawal',
      if ((transaction.netAmountNaira ?? 0) > 0)
        'Bank receives ₦${_formatPlainAmount(transaction.netAmountNaira!)}',
      if ((transaction.commissionAmountNaira ?? 0) > 0)
        'Fee ₦${_formatPlainAmount(transaction.commissionAmountNaira!)}',
      if (timeLabel != null) timeLabel,
    ]),
  };
}

String _depositTitle(String status) {
  return switch (status.toLowerCase()) {
    'successful' => 'Top up successful',
    'failed' || 'abandoned' => 'Top up failed',
    'review_required' => 'Top up under review',
    _ => 'Top up pending',
  };
}

String _depositSubtitle(WalletTransactionReadModel transaction) {
  final receivedKobo = transaction.receivedAmountKobo;
  if (receivedKobo != null) {
    final whole = receivedKobo ~/ 100;
    final fraction = (receivedKobo % 100).toString().padLeft(2, '0');
    final carried = transaction.remainderAfterKobo;
    return 'Received ₦${_formatPlainAmount(whole)}.$fraction'
        '${carried != null && carried > 0 ? ' | $carried kobo carried forward' : ''}';
  }
  final grossAmount = transaction.grossAmountNaira;
  final feeAmount = transaction.commissionAmountNaira ?? 0;
  if (grossAmount != null && grossAmount > transaction.amountNaira) {
    return 'Requested \u20A6${_formatPlainAmount(grossAmount)}'
        '${feeAmount > 0 ? ' | Fee \u20A6${_formatPlainAmount(feeAmount)}' : ''}';
  }
  return 'Wallet top up';
}

String? _formatTransactionTime(BuildContext context, DateTime? dateTime) {
  if (dateTime == null) return null;
  final localDateTime = dateTime.toLocal();
  final time = TimeOfDay.fromDateTime(localDateTime).format(context);
  final month = _monthAbbreviation(localDateTime.month);
  final day = localDateTime.day.toString().padLeft(2, '0');
  return '$month $day, $time';
}

String _joinTransactionDetails(List<String> values) {
  final normalized = values.where((value) => value.trim().isNotEmpty).toList();
  return normalized.join(' | ');
}

String _formatPlainAmount(int amount) {
  final negative = amount < 0;
  final digits = amount.abs().toString();
  final buffer = StringBuffer();

  for (var i = 0; i < digits.length; i += 1) {
    final indexFromRight = digits.length - i;
    buffer.write(digits[i]);
    if (indexFromRight > 1 && indexFromRight % 3 == 1) {
      buffer.write(',');
    }
  }

  final value = buffer.toString();
  return negative ? '-$value' : value;
}

String _monthAbbreviation(int month) {
  return switch (month) {
    1 => 'Jan',
    2 => 'Feb',
    3 => 'Mar',
    4 => 'Apr',
    5 => 'May',
    6 => 'Jun',
    7 => 'Jul',
    8 => 'Aug',
    9 => 'Sep',
    10 => 'Oct',
    11 => 'Nov',
    12 => 'Dec',
    _ => '---',
  };
}
