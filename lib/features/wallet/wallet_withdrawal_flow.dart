import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/wallet_withdrawal_service.dart';

const int kMinWalletWithdrawalNaira = 500;
const int kMaxWalletWithdrawalNaira = 20000;

enum WalletWithdrawalFlowOutcome { none, submitted, checkingStatus }

Future<WalletWithdrawalFlowOutcome> startWalletWithdrawalFlow(
  BuildContext context,
) async {
  final service = context.read<WalletWithdrawalService>();
  final messenger = ScaffoldMessenger.of(context);
  try {
    final recovery = await service.recoverPendingWithdrawal();
    if (!context.mounted) return WalletWithdrawalFlowOutcome.none;
    if (recovery != null && recovery.isTerminal) {
      messenger.showSnackBar(
        SnackBar(content: Text(recovery.withdrawal!.message)),
      );
      return WalletWithdrawalFlowOutcome.submitted;
    }
    if (recovery != null && !recovery.canRetryOriginal) {
      final message =
          recovery.withdrawal?.message ??
          'Checking withdrawal status. Do not submit another withdrawal yet.';
      messenger.showSnackBar(SnackBar(content: Text(message)));
      return WalletWithdrawalFlowOutcome.checkingStatus;
    }

    late final List<DriverBankAccount> accounts;
    if (recovery == null) {
      if (!context.mounted) return WalletWithdrawalFlowOutcome.none;
      accounts = await _ensureBankAccount(context, service);
    } else {
      accounts = await service.fetchBankAccounts();
    }
    if (!context.mounted || accounts.isEmpty) {
      return WalletWithdrawalFlowOutcome.none;
    }
    DriverBankAccount? retryAccount;
    if (recovery != null) {
      for (final account in accounts) {
        if (account.bankAccountId == recovery.attempt.bankAccountId) {
          retryAccount = account;
          break;
        }
      }
      if (retryAccount == null) {
        messenger.showSnackBar(
          const SnackBar(
            content: Text(
              'The bank account for this withdrawal is unavailable.',
            ),
          ),
        );
        return WalletWithdrawalFlowOutcome.checkingStatus;
      }
    }
    final request = await showModalBottomSheet<_WithdrawalRequest>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) =>
          _WithdrawalSheet(accounts: accounts, retryAttempt: recovery?.attempt),
    );
    if (request == null || !context.mounted) {
      return WalletWithdrawalFlowOutcome.none;
    }

    final result = await service.requestWithdrawal(
      amountNaira: request.amountNaira,
      bankAccountId: request.bankAccount.bankAccountId,
      pin: request.pin,
      quote: request.quote,
    );
    if (!context.mounted) return WalletWithdrawalFlowOutcome.submitted;
    messenger.showSnackBar(SnackBar(content: Text(result.message)));
    return WalletWithdrawalFlowOutcome.submitted;
  } on WalletWithdrawalStatusUnknownException catch (error) {
    messenger.showSnackBar(SnackBar(content: Text(error.message)));
    return WalletWithdrawalFlowOutcome.checkingStatus;
  } on WalletWithdrawalException catch (error) {
    messenger.showSnackBar(SnackBar(content: Text(error.message)));
    return WalletWithdrawalFlowOutcome.none;
  } catch (_) {
    messenger.showSnackBar(
      const SnackBar(content: Text('Unable to request withdrawal.')),
    );
    return WalletWithdrawalFlowOutcome.none;
  }
}

Future<List<DriverBankAccount>> _ensureBankAccount(
  BuildContext context,
  WalletWithdrawalService service,
) async {
  final accounts = await service.fetchBankAccounts();
  if (accounts.isNotEmpty) return accounts;
  if (!context.mounted) return const [];

  final created = await showModalBottomSheet<DriverBankAccount>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => _BankSetupSheet(service: service),
  );
  if (created == null) return const [];
  return [created];
}

class _WithdrawalRequest {
  const _WithdrawalRequest({
    required this.amountNaira,
    required this.bankAccount,
    required this.pin,
    required this.quote,
  });

  final int amountNaira;
  final DriverBankAccount bankAccount;
  final String pin;
  final WalletWithdrawalQuote quote;
}

class _WithdrawalSheet extends StatefulWidget {
  const _WithdrawalSheet({required this.accounts, this.retryAttempt});

  final List<DriverBankAccount> accounts;
  final PendingWithdrawalAttempt? retryAttempt;

  @override
  State<_WithdrawalSheet> createState() => _WithdrawalSheetState();
}

class _WithdrawalSheetState extends State<_WithdrawalSheet> {
  final _formKey = GlobalKey<FormState>();
  final _amountController = TextEditingController();
  final _pinController = TextEditingController();
  DriverBankAccount? _selected;
  AutovalidateMode _autovalidateMode = AutovalidateMode.disabled;
  Timer? _quoteDebounce;
  WalletWithdrawalQuote? _quote;
  String? _quoteError;
  bool _quoteLoading = false;
  bool _submitting = false;
  int _quoteRequestVersion = 0;

  @override
  void initState() {
    super.initState();
    final retryAttempt = widget.retryAttempt;
    _selected = retryAttempt == null
        ? widget.accounts.firstWhere(
            (account) => account.isDefault,
            orElse: () => widget.accounts.first,
          )
        : widget.accounts.firstWhere(
            (account) => account.bankAccountId == retryAttempt.bankAccountId,
          );
    if (retryAttempt != null) {
      _amountController.text = retryAttempt.amountNaira.toString();
    }
    _scheduleQuoteRefresh();
  }

  @override
  void dispose() {
    _quoteDebounce?.cancel();
    _amountController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.viewInsetsOf(context).bottom;
    final quote = _breakdownQuote;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 18, 20, 20 + inset),
      child: Form(
        key: _formKey,
        autovalidateMode: _autovalidateMode,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.retryAttempt == null ? 'Withdraw' : 'Retry withdrawal',
              style: Theme.of(
                context,
              ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 18),
            DropdownButtonFormField<DriverBankAccount>(
              initialValue: _selected,
              items: [
                for (final account in widget.accounts)
                  DropdownMenuItem(value: account, child: Text(account.label)),
              ],
              onChanged: widget.retryAttempt == null
                  ? (value) => setState(() => _selected = value)
                  : null,
              decoration: const InputDecoration(labelText: 'Bank account'),
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _amountController,
              readOnly: widget.retryAttempt != null,
              keyboardType: TextInputType.number,
              onChanged: (_) => _handleAmountChanged(),
              decoration: InputDecoration(
                labelText: 'Amount',
                prefixText: 'NGN ',
                helperText:
                    'Minimum NGN $kMinWalletWithdrawalNaira. Maximum NGN $kMaxWalletWithdrawalNaira.',
              ),
              validator: _validateAmount,
            ),
            const SizedBox(height: 12),
            if (_quoteLoading && quote == null) const _WithdrawalQuoteLoading(),
            if (_quoteError != null && quote == null)
              _WithdrawalQuoteMessage(
                message: _quoteError!,
                color: Theme.of(context).colorScheme.error,
              ),
            if (quote != null) ...[
              _WithdrawalFeeBreakdown(quote: quote),
              const SizedBox(height: 8),
              _WithdrawalQuoteMessage(
                message: _quoteMessage(quote),
                color: quote.isFreeWithdrawalWindow
                    ? Colors.green.shade700
                    : Theme.of(context).textTheme.bodySmall?.color ??
                          Colors.black54,
              ),
            ],
            if (_quoteLoading || _quoteError != null || quote != null)
              const SizedBox(height: 12),
            TextFormField(
              controller: _pinController,
              keyboardType: TextInputType.number,
              obscureText: true,
              maxLength: 4,
              decoration: const InputDecoration(
                labelText: 'Wallet PIN',
                counterText: '',
              ),
              validator: _validatePin,
            ),
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _submitting ? null : _submit,
              icon: const Icon(Icons.account_balance_rounded),
              label: Text(
                widget.retryAttempt == null
                    ? 'Request withdrawal'
                    : 'Retry withdrawal',
              ),
            ),
          ],
        ),
      ),
    );
  }

  int? get _enteredAmount => int.tryParse(_amountController.text.trim());

  WalletWithdrawalQuote? get _breakdownQuote {
    final amount = _enteredAmount;
    if (amount == null) return null;
    final quote = _quote;
    if (quote != null && quote.amountNaira == amount) return quote;
    final retryAttempt = widget.retryAttempt;
    final feeAmount = retryAttempt?.feeAmountNaira;
    final netAmount = retryAttempt?.netAmountNaira;
    final feePolicyVersion = retryAttempt?.feePolicyVersion;
    if (feeAmount == null || netAmount == null || feePolicyVersion == null) {
      return null;
    }
    return WalletWithdrawalQuote(
      amountNaira: amount,
      currency: 'NGN',
      feeAmountNaira: feeAmount,
      netAmountNaira: netAmount,
      feePolicyVersion: feePolicyVersion,
      isFreeWithdrawalWindow: feeAmount == 0,
      timeZone: 'Africa/Lagos',
      localDate: '',
      localTime: '',
    );
  }

  void _handleAmountChanged() {
    setState(() => _quoteError = null);
    _scheduleQuoteRefresh();
  }

  void _scheduleQuoteRefresh() {
    _quoteDebounce?.cancel();
    final amount = _enteredAmount;
    if (amount == null ||
        amount < kMinWalletWithdrawalNaira ||
        amount > kMaxWalletWithdrawalNaira) {
      if (!mounted) return;
      setState(() {
        _quote = null;
        _quoteError = null;
        _quoteLoading = false;
      });
      return;
    }
    _quoteDebounce = Timer(const Duration(milliseconds: 300), () {
      _loadQuote(amount);
    });
  }

  Future<void> _loadQuote(int amount) async {
    final requestVersion = ++_quoteRequestVersion;
    setState(() {
      _quoteLoading = true;
      _quoteError = null;
    });
    try {
      final quote = await context
          .read<WalletWithdrawalService>()
          .fetchWithdrawalQuote(amountNaira: amount);
      if (!mounted ||
          requestVersion != _quoteRequestVersion ||
          _enteredAmount != amount) {
        return;
      }
      setState(() {
        _quote = quote;
        _quoteLoading = false;
        _quoteError = null;
      });
    } on WalletWithdrawalException catch (error) {
      if (!mounted ||
          requestVersion != _quoteRequestVersion ||
          _enteredAmount != amount) {
        return;
      }
      setState(() {
        _quote = null;
        _quoteLoading = false;
        _quoteError = error.message;
      });
    } catch (_) {
      if (!mounted ||
          requestVersion != _quoteRequestVersion ||
          _enteredAmount != amount) {
        return;
      }
      setState(() {
        _quote = null;
        _quoteLoading = false;
        _quoteError = 'Unable to load withdrawal pricing.';
      });
    }
  }

  Future<void> _submit() async {
    final account = _selected;
    if (account == null) return;
    final formState = _formKey.currentState;
    if (formState == null || !formState.validate()) {
      setState(() => _autovalidateMode = AutovalidateMode.onUserInteraction);
      return;
    }
    final amount = int.parse(_amountController.text.trim());
    final pin = _pinController.text.trim();
    var quote = _breakdownQuote;
    if (quote == null || quote.amountNaira != amount) {
      setState(() => _submitting = true);
      try {
        quote = await context
            .read<WalletWithdrawalService>()
            .fetchWithdrawalQuote(amountNaira: amount);
      } on WalletWithdrawalException catch (error) {
        if (!mounted) return;
        setState(() => _submitting = false);
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(error.message)));
        return;
      } catch (_) {
        if (!mounted) return;
        setState(() => _submitting = false);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Unable to load withdrawal pricing.')),
        );
        return;
      }
      if (!mounted) return;
      setState(() {
        _quote = quote;
        _quoteLoading = false;
        _quoteError = null;
        _submitting = false;
      });
    }
    if (quote == null) return;
    Navigator.of(context).pop(
      _WithdrawalRequest(
        amountNaira: amount,
        bankAccount: account,
        pin: pin,
        quote: quote,
      ),
    );
  }

  String? _validateAmount(String? value) {
    final raw = value?.trim() ?? '';
    if (raw.isEmpty) {
      return 'Enter a withdrawal amount.';
    }
    final amount = int.tryParse(raw);
    if (amount == null) {
      return 'Enter a valid whole number.';
    }
    if (amount < kMinWalletWithdrawalNaira) {
      return 'Minimum withdrawal is NGN $kMinWalletWithdrawalNaira.';
    }
    if (amount > kMaxWalletWithdrawalNaira) {
      return 'Maximum withdrawal is NGN $kMaxWalletWithdrawalNaira.';
    }
    return null;
  }

  String? _validatePin(String? value) {
    final pin = value?.trim() ?? '';
    if (!RegExp(r'^[0-9]{4}$').hasMatch(pin)) {
      return 'Wallet PIN must be exactly 4 digits.';
    }
    return null;
  }
}

class _WithdrawalFeeBreakdown extends StatelessWidget {
  const _WithdrawalFeeBreakdown({required this.quote});

  final WalletWithdrawalQuote quote;

  @override
  Widget build(BuildContext context) {
    final textStyle = Theme.of(context).textTheme.bodyMedium;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _WithdrawalFeeRow(
          label: 'Wallet debit',
          value: '₦${quote.amountNaira}',
          textStyle: textStyle,
        ),
        const SizedBox(height: 4),
        _WithdrawalFeeRow(
          label: 'Service charge',
          value: '₦${quote.feeAmountNaira}',
          textStyle: textStyle,
        ),
        const SizedBox(height: 4),
        _WithdrawalFeeRow(
          label: 'Bank receives',
          value: '₦${quote.netAmountNaira}',
          textStyle: textStyle?.copyWith(fontWeight: FontWeight.w700),
        ),
      ],
    );
  }
}

class _WithdrawalQuoteLoading extends StatelessWidget {
  const _WithdrawalQuoteLoading();

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        const SizedBox(
          width: 16,
          height: 16,
          child: CircularProgressIndicator(strokeWidth: 2),
        ),
        const SizedBox(width: 10),
        Text(
          'Checking withdrawal pricing...',
          style: Theme.of(context).textTheme.bodySmall,
        ),
      ],
    );
  }
}

class _WithdrawalQuoteMessage extends StatelessWidget {
  const _WithdrawalQuoteMessage({required this.message, required this.color});

  final String message;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Text(
      message,
      style: Theme.of(context).textTheme.bodySmall?.copyWith(
        color: color,
        fontWeight: FontWeight.w600,
      ),
    );
  }
}

class _WithdrawalFeeRow extends StatelessWidget {
  const _WithdrawalFeeRow({
    required this.label,
    required this.value,
    required this.textStyle,
  });

  final String label;
  final String value;
  final TextStyle? textStyle;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(label, style: textStyle),
        Text(value, style: textStyle),
      ],
    );
  }
}

class _BankSetupSheet extends StatefulWidget {
  const _BankSetupSheet({required this.service});

  final WalletWithdrawalService service;

  @override
  State<_BankSetupSheet> createState() => _BankSetupSheetState();
}

class _BankSetupSheetState extends State<_BankSetupSheet> {
  final _accountController = TextEditingController();
  List<WithdrawalBank> _banks = const [];
  WithdrawalBank? _selectedBank;
  BankAccountResolution? _resolution;
  bool _loading = true;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _loadBanks();
  }

  @override
  void dispose() {
    _accountController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 18, 20, 20 + inset),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Bank account',
            style: Theme.of(
              context,
            ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 18),
          if (_loading)
            const Center(child: CircularProgressIndicator())
          else ...[
            Semantics(
              button: true,
              label: _selectedBank == null
                  ? 'Select bank'
                  : 'Selected bank: ${_selectedBank!.name}',
              child: InkWell(
                onTap: _selectBank,
                borderRadius: BorderRadius.circular(4),
                child: InputDecorator(
                  decoration: const InputDecoration(
                    labelText: 'Bank',
                    suffixIcon: Icon(Icons.search_rounded),
                  ),
                  child: Text(_selectedBank?.name ?? 'Select a bank'),
                ),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _accountController,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(labelText: 'Account number'),
              onChanged: (_) => setState(() => _resolution = null),
            ),
            if (_resolution != null) ...[
              const SizedBox(height: 12),
              Text(
                _resolution!.accountName,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ],
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _saving ? null : _resolveOrSave,
              icon: Icon(
                _resolution == null
                    ? Icons.search_rounded
                    : Icons.check_rounded,
              ),
              label: Text(
                _resolution == null ? 'Verify account' : 'Save account',
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _loadBanks() async {
    try {
      final banks = await widget.service.fetchBanks();
      if (!mounted) return;
      setState(() {
        _banks = banks;
        _selectedBank = banks.isEmpty ? null : banks.first;
        _loading = false;
      });
    } on WalletWithdrawalException catch (error) {
      if (!mounted) return;
      setState(() => _loading = false);
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message)));
    }
  }

  Future<void> _selectBank() async {
    final bank = await showModalBottomSheet<WithdrawalBank>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) =>
          _BankPickerSheet(banks: _banks, selectedBank: _selectedBank),
    );
    if (!mounted || bank == null || bank.code == _selectedBank?.code) return;
    setState(() {
      _selectedBank = bank;
      _resolution = null;
    });
  }

  Future<void> _resolveOrSave() async {
    final bank = _selectedBank;
    final accountNumber = _accountController.text.trim();
    if (bank == null || accountNumber.length < 10) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Enter valid bank details.')),
      );
      return;
    }
    setState(() => _saving = true);
    try {
      final resolution = _resolution;
      if (resolution == null) {
        final next = await widget.service.resolveBankAccount(
          bankCode: bank.code,
          accountNumber: accountNumber,
        );
        if (!mounted) return;
        setState(() {
          _resolution = next;
          _saving = false;
        });
        return;
      }
      final account = await widget.service.saveBankAccount(
        bankName: bank.name,
        bankCode: bank.code,
        accountNumber: accountNumber,
        accountName: resolution.accountName,
      );
      if (!mounted) return;
      Navigator.of(context).pop(account);
    } on WalletWithdrawalException catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message)));
    }
  }
}

class _BankPickerSheet extends StatefulWidget {
  const _BankPickerSheet({required this.banks, required this.selectedBank});

  final List<WithdrawalBank> banks;
  final WithdrawalBank? selectedBank;

  @override
  State<_BankPickerSheet> createState() => _BankPickerSheetState();
}

class _BankPickerSheetState extends State<_BankPickerSheet> {
  final _searchController = TextEditingController();

  List<WithdrawalBank> get _filteredBanks {
    final query = _searchController.text.trim().toLowerCase();
    if (query.isEmpty) return widget.banks;
    return widget.banks
        .where(
          (bank) =>
              bank.name.toLowerCase().contains(query) ||
              bank.code.toLowerCase().contains(query),
        )
        .toList(growable: false);
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final banks = _filteredBanks;
    final keyboardInset = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 18, 20, 20 + keyboardInset),
      child: FractionallySizedBox(
        heightFactor: 0.8,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Select bank',
              style: Theme.of(
                context,
              ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _searchController,
              autofocus: true,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                labelText: 'Search banks',
                hintText: 'Enter a bank name',
                prefixIcon: const Icon(Icons.search_rounded),
                suffixIcon: _searchController.text.isEmpty
                    ? null
                    : IconButton(
                        tooltip: 'Clear search',
                        icon: const Icon(Icons.clear_rounded),
                        onPressed: () {
                          _searchController.clear();
                          setState(() {});
                        },
                      ),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 12),
            Expanded(
              child: banks.isEmpty
                  ? const Center(child: Text('No banks match your search.'))
                  : ListView.separated(
                      itemCount: banks.length,
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (context, index) {
                        final bank = banks[index];
                        final isSelected =
                            bank.code == widget.selectedBank?.code;
                        return ListTile(
                          key: ValueKey(bank.code),
                          title: Text(bank.name),
                          subtitle: Text('Bank code: ${bank.code}'),
                          selected: isSelected,
                          trailing: isSelected
                              ? const Icon(Icons.check_rounded)
                              : null,
                          onTap: () => Navigator.of(context).pop(bank),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

String _quoteMessage(WalletWithdrawalQuote quote) {
  if (quote.isFreeWithdrawalWindow) {
    return 'Free withdrawal window active. Your bank will receive the full amount.';
  }
  final freeWindowSummary = quote.freeWithdrawalWindows
      .map((window) => window.label)
      .join(' and ');
  if (freeWindowSummary.isEmpty) {
    return 'Withdrawal pricing is set by the server.';
  }
  return 'Free withdrawals run $freeWindowSummary.';
}
