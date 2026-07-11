import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/wallet_withdrawal_service.dart';

const int kMinWalletWithdrawalNaira = 200;
const int kMaxWalletWithdrawalNaira = 20000;

enum WalletWithdrawalFlowOutcome { none, submitted, checkingStatus }

Future<WalletWithdrawalFlowOutcome> startWalletWithdrawalFlow(
  BuildContext context,
) async {
  final service = context.read<WalletWithdrawalService>();
  final messenger = ScaffoldMessenger.of(context);
  try {
    final accounts = await _ensureBankAccount(context, service);
    if (!context.mounted || accounts.isEmpty) {
      return WalletWithdrawalFlowOutcome.none;
    }
    final request = await showModalBottomSheet<_WithdrawalRequest>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _WithdrawalSheet(accounts: accounts),
    );
    if (request == null || !context.mounted) {
      return WalletWithdrawalFlowOutcome.none;
    }

    final result = await service.requestWithdrawal(
      amountNaira: request.amountNaira,
      bankAccountId: request.bankAccount.bankAccountId,
      pin: request.pin,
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
  });

  final int amountNaira;
  final DriverBankAccount bankAccount;
  final String pin;
}

class _WithdrawalSheet extends StatefulWidget {
  const _WithdrawalSheet({required this.accounts});

  final List<DriverBankAccount> accounts;

  @override
  State<_WithdrawalSheet> createState() => _WithdrawalSheetState();
}

class _WithdrawalSheetState extends State<_WithdrawalSheet> {
  final _formKey = GlobalKey<FormState>();
  final _amountController = TextEditingController();
  final _pinController = TextEditingController();
  DriverBankAccount? _selected;
  AutovalidateMode _autovalidateMode = AutovalidateMode.disabled;

  @override
  void initState() {
    super.initState();
    _selected = widget.accounts.firstWhere(
      (account) => account.isDefault,
      orElse: () => widget.accounts.first,
    );
  }

  @override
  void dispose() {
    _amountController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.viewInsetsOf(context).bottom;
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
              'Withdraw',
              style: Theme.of(
                context,
              ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 18),
            DropdownButtonFormField<DriverBankAccount>(
              value: _selected,
              items: [
                for (final account in widget.accounts)
                  DropdownMenuItem(value: account, child: Text(account.label)),
              ],
              onChanged: (value) => setState(() => _selected = value),
              decoration: const InputDecoration(labelText: 'Bank account'),
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _amountController,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: 'Amount',
                prefixText: 'NGN ',
                helperText:
                    'Minimum NGN $kMinWalletWithdrawalNaira. Maximum NGN $kMaxWalletWithdrawalNaira.',
              ),
              validator: _validateAmount,
            ),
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
              onPressed: _submit,
              icon: const Icon(Icons.account_balance_rounded),
              label: const Text('Request withdrawal'),
            ),
          ],
        ),
      ),
    );
  }

  void _submit() {
    final account = _selected;
    if (account == null) return;
    final formState = _formKey.currentState;
    if (formState == null || !formState.validate()) {
      setState(() => _autovalidateMode = AutovalidateMode.onUserInteraction);
      return;
    }
    final amount = int.parse(_amountController.text.trim());
    final pin = _pinController.text.trim();
    Navigator.of(context).pop(
      _WithdrawalRequest(amountNaira: amount, bankAccount: account, pin: pin),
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
            DropdownButtonFormField<WithdrawalBank>(
              value: _selectedBank,
              items: [
                for (final bank in _banks)
                  DropdownMenuItem(value: bank, child: Text(bank.name)),
              ],
              onChanged: (value) => setState(() {
                _selectedBank = value;
                _resolution = null;
              }),
              decoration: const InputDecoration(labelText: 'Bank'),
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
