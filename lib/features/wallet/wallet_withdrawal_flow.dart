import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/wallet_withdrawal_service.dart';

const int kMinWalletWithdrawalNaira = 500;
const int kMaxWalletWithdrawalNaira = 20000;
const Color _withdrawalNavy = Color(0xFF061A50);
const Color _withdrawalBlue = Color(0xFF075DBB);
const Color _withdrawalGold = Color(0xFFFFCB24);
const Color _withdrawalMuted = Color(0xFF5B6480);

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
      backgroundColor: Colors.transparent,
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
    backgroundColor: Colors.transparent,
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
  bool _pinVisible = false;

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
    return _WithdrawalSheetFrame(
      key: const ValueKey('withdrawal-request-sheet'),
      keyboardInset: inset,
      child: Form(
        key: _formKey,
        autovalidateMode: _autovalidateMode,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _WithdrawalSheetHeader(
              title: widget.retryAttempt == null
                  ? 'Withdraw'
                  : 'Retry withdrawal',
              icon: Icons.account_balance_rounded,
            ),
            const SizedBox(height: 24),
            const _WithdrawalFieldLabel('Bank account'),
            const SizedBox(height: 8),
            DropdownButtonFormField<DriverBankAccount>(
              key: const ValueKey('withdrawal-bank-account-field'),
              initialValue: _selected,
              isExpanded: true,
              items: [
                for (final account in widget.accounts)
                  DropdownMenuItem(
                    value: account,
                    child: Text(
                      account.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: widget.retryAttempt == null
                  ? (value) => setState(() => _selected = value)
                  : null,
              icon: const Icon(Icons.keyboard_arrow_down_rounded),
              decoration: _withdrawalFieldDecoration(
                prefixIcon: const _WithdrawalFieldIcon(
                  icon: Icons.account_balance_rounded,
                ),
              ),
            ),
            const SizedBox(height: 20),
            const _WithdrawalFieldLabel('Amount'),
            const SizedBox(height: 8),
            TextFormField(
              key: const ValueKey('withdrawal-amount-field'),
              controller: _amountController,
              readOnly: widget.retryAttempt != null,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                hintText: 'Enter amount',
                prefixIcon: const _WithdrawalCurrencyBadge(),
                prefixIconConstraints: const BoxConstraints(
                  minWidth: 92,
                  maxWidth: 92,
                  minHeight: 60,
                ),
                helperText:
                    'Minimum NGN $kMinWalletWithdrawalNaira. Maximum NGN $kMaxWalletWithdrawalNaira.',
                helperMaxLines: 2,
                filled: true,
                fillColor: Colors.white.withValues(alpha: 0.92),
                enabledBorder: _withdrawalInputBorder(),
                focusedBorder: _withdrawalInputBorder(
                  color: const Color(0xFF0875E1),
                  width: 2,
                ),
                errorBorder: _withdrawalInputBorder(
                  color: Theme.of(context).colorScheme.error,
                ),
                focusedErrorBorder: _withdrawalInputBorder(
                  color: Theme.of(context).colorScheme.error,
                  width: 2,
                ),
              ),
              validator: _validateAmount,
            ),
            const SizedBox(height: 20),
            const _WithdrawalFieldLabel('Wallet PIN'),
            const SizedBox(height: 8),
            TextFormField(
              key: const ValueKey('withdrawal-pin-field'),
              controller: _pinController,
              keyboardType: TextInputType.number,
              obscureText: !_pinVisible,
              maxLength: 4,
              decoration: _withdrawalFieldDecoration(
                hintText: 'Enter wallet PIN',
                prefixIcon: const _WithdrawalFieldIcon(
                  icon: Icons.lock_rounded,
                ),
                suffixIcon: IconButton(
                  tooltip: _pinVisible ? 'Hide wallet PIN' : 'Show wallet PIN',
                  onPressed: () => setState(() => _pinVisible = !_pinVisible),
                  icon: Icon(
                    _pinVisible
                        ? Icons.visibility_off_outlined
                        : Icons.visibility_outlined,
                    color: _withdrawalMuted,
                  ),
                ),
                counterText: '',
              ),
              validator: _validatePin,
            ),
            const SizedBox(height: 28),
            _WithdrawalPrimaryButton(
              key: const ValueKey('withdrawal-submit-button'),
              onPressed: _submit,
              icon: Icons.account_balance_rounded,
              label: widget.retryAttempt == null
                  ? 'Request withdrawal'
                  : 'Retry withdrawal',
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
    return _WithdrawalSheetFrame(
      key: const ValueKey('withdrawal-bank-setup-sheet'),
      keyboardInset: inset,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const _WithdrawalSheetHeader(
            title: 'Add bank account',
            icon: Icons.account_balance_rounded,
          ),
          const SizedBox(height: 10),
          const Text(
            'Add the account that should receive your withdrawals.',
            style: TextStyle(
              color: _withdrawalMuted,
              fontSize: 14,
              fontWeight: FontWeight.w500,
              height: 1.4,
            ),
          ),
          const SizedBox(height: 24),
          if (_loading)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 38),
              child: Center(
                child: CircularProgressIndicator(color: _withdrawalBlue),
              ),
            )
          else ...[
            const _WithdrawalFieldLabel('Bank'),
            const SizedBox(height: 8),
            Semantics(
              button: true,
              label: _selectedBank == null
                  ? 'Select bank'
                  : 'Selected bank: ${_selectedBank!.name}',
              child: InkWell(
                onTap: _selectBank,
                borderRadius: BorderRadius.circular(16),
                child: InputDecorator(
                  decoration: _withdrawalFieldDecoration(
                    prefixIcon: const _WithdrawalFieldIcon(
                      icon: Icons.account_balance_rounded,
                    ),
                    suffixIcon: const Icon(
                      Icons.keyboard_arrow_down_rounded,
                      color: _withdrawalMuted,
                    ),
                  ),
                  child: Text(
                    _selectedBank?.name ?? 'Select a bank',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: _withdrawalNavy,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 20),
            const _WithdrawalFieldLabel('Account number'),
            const SizedBox(height: 8),
            TextField(
              key: const ValueKey('withdrawal-account-number-field'),
              controller: _accountController,
              keyboardType: TextInputType.number,
              maxLength: 10,
              decoration: _withdrawalFieldDecoration(
                hintText: 'Enter account number',
                counterText: '',
                prefixIcon: const _WithdrawalFieldIcon(
                  icon: Icons.numbers_rounded,
                ),
              ),
              onChanged: (_) => setState(() => _resolution = null),
            ),
            if (_resolution != null) ...[
              const SizedBox(height: 14),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 12,
                ),
                decoration: BoxDecoration(
                  color: const Color(0xFFEAF8F0),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: const Color(0xFFB7E2C7)),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.verified_rounded,
                      color: Color(0xFF168447),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        _resolution!.accountName,
                        style: const TextStyle(
                          color: _withdrawalNavy,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 28),
            _WithdrawalPrimaryButton(
              onPressed: _saving ? null : _resolveOrSave,
              busy: _saving,
              icon: _resolution == null
                  ? Icons.search_rounded
                  : Icons.check_rounded,
              label: _resolution == null ? 'Verify account' : 'Save account',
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
      backgroundColor: Colors.transparent,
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
    return FractionallySizedBox(
      heightFactor: 0.82,
      child: _WithdrawalSheetFrame(
        key: const ValueKey('withdrawal-bank-picker-sheet'),
        keyboardInset: keyboardInset,
        scrollable: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const _WithdrawalSheetHeader(
              title: 'Select bank',
              icon: Icons.account_balance_rounded,
            ),
            const SizedBox(height: 20),
            TextField(
              controller: _searchController,
              autofocus: true,
              textInputAction: TextInputAction.search,
              decoration: _withdrawalFieldDecoration(
                hintText: 'Enter a bank name',
                prefixIcon: const _WithdrawalFieldIcon(
                  icon: Icons.search_rounded,
                ),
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
            const SizedBox(height: 16),
            Expanded(
              child: banks.isEmpty
                  ? const Center(
                      child: Text(
                        'No banks match your search.',
                        style: TextStyle(color: _withdrawalMuted),
                      ),
                    )
                  : ListView.separated(
                      itemCount: banks.length,
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      separatorBuilder: (_, _) => const SizedBox(height: 8),
                      itemBuilder: (context, index) {
                        final bank = banks[index];
                        final isSelected =
                            bank.code == widget.selectedBank?.code;
                        return Material(
                          key: ValueKey(bank.code),
                          color: isSelected
                              ? const Color(0xFFEAF3FF)
                              : Colors.white.withValues(alpha: 0.9),
                          borderRadius: BorderRadius.circular(16),
                          child: InkWell(
                            onTap: () => Navigator.of(context).pop(bank),
                            borderRadius: BorderRadius.circular(16),
                            child: Container(
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(16),
                                border: Border.all(
                                  color: isSelected
                                      ? const Color(0xFF7AAAE4)
                                      : const Color(0xFFDCE5F2),
                                ),
                              ),
                              child: ListTile(
                                leading: const _WithdrawalFieldIcon(
                                  icon: Icons.account_balance_rounded,
                                ),
                                title: Text(
                                  bank.name,
                                  style: const TextStyle(
                                    color: _withdrawalNavy,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                subtitle: Text('Bank code: ${bank.code}'),
                                trailing: isSelected
                                    ? const Icon(
                                        Icons.check_circle_rounded,
                                        color: _withdrawalBlue,
                                      )
                                    : const Icon(
                                        Icons.chevron_right_rounded,
                                        color: _withdrawalMuted,
                                      ),
                              ),
                            ),
                          ),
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

class _WithdrawalSheetFrame extends StatelessWidget {
  const _WithdrawalSheetFrame({
    super.key,
    required this.keyboardInset,
    required this.child,
    this.scrollable = true,
  });

  final double keyboardInset;
  final Widget child;
  final bool scrollable;

  @override
  Widget build(BuildContext context) {
    final framedChild = Padding(
      padding: EdgeInsets.fromLTRB(20, 12, 20, 24 + keyboardInset),
      child: scrollable
          ? Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const _WithdrawalDragHandle(),
                const SizedBox(height: 22),
                child,
              ],
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const _WithdrawalDragHandle(),
                const SizedBox(height: 22),
                Expanded(child: child),
              ],
            ),
    );

    final content = scrollable
        ? Stack(
            children: [
              const Positioned.fill(child: _WithdrawalSheetAccent()),
              SingleChildScrollView(
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                child: framedChild,
              ),
            ],
          )
        : Stack(
            fit: StackFit.expand,
            children: [
              const Positioned.fill(child: _WithdrawalSheetAccent()),
              framedChild,
            ],
          );

    return Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFFDFEFF), Color(0xFFF2F6FF)],
        ),
        borderRadius: BorderRadius.only(
          topLeft: Radius.circular(30),
          topRight: Radius.circular(30),
        ),
        boxShadow: [
          BoxShadow(
            color: Color(0x33000F36),
            blurRadius: 30,
            offset: Offset(0, -8),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: const BorderRadius.only(
          topLeft: Radius.circular(30),
          topRight: Radius.circular(30),
        ),
        child: content,
      ),
    );
  }
}

class _WithdrawalSheetAccent extends StatelessWidget {
  const _WithdrawalSheetAccent();

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: Stack(
        children: [
          Positioned(
            width: 210,
            height: 130,
            right: -75,
            top: -74,
            child: Transform.rotate(
              angle: 0.32,
              child: const DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    colors: [Color(0xFF08A7F0), Color(0xFF064DEB)],
                  ),
                  borderRadius: BorderRadius.all(Radius.circular(60)),
                ),
              ),
            ),
          ),
          Positioned(
            width: 150,
            height: 26,
            right: -32,
            top: 74,
            child: Transform.rotate(
              angle: 0.32,
              child: const DecoratedBox(
                decoration: BoxDecoration(
                  color: _withdrawalGold,
                  borderRadius: BorderRadius.all(Radius.circular(20)),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _WithdrawalDragHandle extends StatelessWidget {
  const _WithdrawalDragHandle();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Container(
        width: 52,
        height: 6,
        decoration: BoxDecoration(
          color: const Color(0xFF9AA8C6),
          borderRadius: BorderRadius.circular(999),
        ),
      ),
    );
  }
}

class _WithdrawalSheetHeader extends StatelessWidget {
  const _WithdrawalSheetHeader({required this.title, required this.icon});

  final String title;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Container(
          width: 56,
          height: 56,
          decoration: BoxDecoration(
            color: const Color(0xFFDCEBFF),
            borderRadius: BorderRadius.circular(17),
          ),
          child: Icon(icon, color: _withdrawalBlue, size: 30),
        ),
        const SizedBox(width: 16),
        Expanded(
          child: FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              title,
              maxLines: 1,
              style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                color: _withdrawalNavy,
                fontWeight: FontWeight.w900,
                letterSpacing: -0.6,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _WithdrawalFieldLabel extends StatelessWidget {
  const _WithdrawalFieldLabel(this.label);

  final String label;

  @override
  Widget build(BuildContext context) {
    return Text(
      label,
      style: Theme.of(context).textTheme.titleMedium?.copyWith(
        color: _withdrawalNavy,
        fontWeight: FontWeight.w800,
      ),
    );
  }
}

class _WithdrawalFieldIcon extends StatelessWidget {
  const _WithdrawalFieldIcon({required this.icon});

  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(9),
      child: Container(
        width: 38,
        height: 38,
        decoration: BoxDecoration(
          color: const Color(0xFFE4EFFF),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Icon(icon, color: _withdrawalBlue, size: 22),
      ),
    );
  }
}

class _WithdrawalCurrencyBadge extends StatelessWidget {
  const _WithdrawalCurrencyBadge();

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      key: const ValueKey('withdrawal-currency-badge'),
      width: 92,
      child: Row(
        children: [
          const SizedBox(width: 10),
          Expanded(
            child: Container(
              height: 42,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: const Color(0xFFFFE58A),
                borderRadius: BorderRadius.circular(12),
              ),
              child: const Text(
                'NGN',
                style: TextStyle(
                  color: _withdrawalNavy,
                  fontSize: 16,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ),
          ),
          const SizedBox(width: 10),
          Container(width: 1, height: 36, color: const Color(0xFFA9BCE2)),
        ],
      ),
    );
  }
}

class _WithdrawalPrimaryButton extends StatelessWidget {
  const _WithdrawalPrimaryButton({
    super.key,
    required this.onPressed,
    required this.icon,
    required this.label,
    this.busy = false,
  });

  final VoidCallback? onPressed;
  final IconData icon;
  final String label;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 62,
      child: FilledButton(
        onPressed: onPressed,
        style: FilledButton.styleFrom(
          backgroundColor: _withdrawalGold,
          disabledBackgroundColor: const Color(0xFFFFE18A),
          foregroundColor: _withdrawalNavy,
          disabledForegroundColor: _withdrawalNavy.withValues(alpha: 0.7),
          elevation: 5,
          shadowColor: const Color(0x66D79D00),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(22),
          ),
        ),
        child: busy
            ? const SizedBox.square(
                dimension: 24,
                child: CircularProgressIndicator(
                  strokeWidth: 2.5,
                  color: _withdrawalNavy,
                ),
              )
            : Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(icon, size: 27),
                  const SizedBox(width: 16),
                  Container(width: 1, height: 30, color: _withdrawalNavy),
                  const SizedBox(width: 16),
                  Flexible(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(
                        label,
                        maxLines: 1,
                        style: const TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}

OutlineInputBorder _withdrawalInputBorder({
  Color color = const Color(0xFF8998B8),
  double width = 1.4,
}) {
  return OutlineInputBorder(
    borderRadius: BorderRadius.circular(16),
    borderSide: BorderSide(color: color, width: width),
  );
}

InputDecoration _withdrawalFieldDecoration({
  String? hintText,
  String? counterText,
  Widget? prefixIcon,
  Widget? suffixIcon,
}) {
  return InputDecoration(
    hintText: hintText,
    counterText: counterText,
    prefixIcon: prefixIcon,
    suffixIcon: suffixIcon,
    filled: true,
    fillColor: Colors.white.withValues(alpha: 0.92),
    contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 18),
    enabledBorder: _withdrawalInputBorder(),
    disabledBorder: _withdrawalInputBorder(color: const Color(0xFFB9C4D9)),
    focusedBorder: _withdrawalInputBorder(
      color: const Color(0xFF0875E1),
      width: 2,
    ),
    errorBorder: _withdrawalInputBorder(color: const Color(0xFFBA1A1A)),
    focusedErrorBorder: _withdrawalInputBorder(
      color: const Color(0xFFBA1A1A),
      width: 2,
    ),
  );
}
