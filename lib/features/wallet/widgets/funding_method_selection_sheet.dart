import 'package:flutter/material.dart';

const Color _navy = Color(0xFF07172F);
const Color _blue = Color(0xFF0868C9);
const Color _muted = Color(0xFF536078);
const Color _outline = Color(0xFFD5DDE8);

enum FundingMethodSelection { oneTimeBankTransfer, permanentFundingAccount }

Future<FundingMethodSelection?> showFundingMethodSelectionSheet(
  BuildContext context,
) {
  return showModalBottomSheet<FundingMethodSelection>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: const Color(0x9907172F),
    builder: (_) => const FundingMethodSelectionSheet(),
  );
}

class FundingMethodSelectionSheet extends StatelessWidget {
  const FundingMethodSelectionSheet({super.key});

  @override
  Widget build(BuildContext context) {
    final mediaQuery = MediaQuery.of(context);

    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: mediaQuery.size.height * 0.9),
        child: Material(
          key: const ValueKey('funding-method-selection-sheet'),
          color: Colors.white,
          clipBehavior: Clip.antiAlias,
          shape: const RoundedRectangleBorder(
            borderRadius: BorderRadius.vertical(top: Radius.circular(30)),
          ),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 560),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Align(
                      alignment: Alignment.topCenter,
                      child: _SheetHandle(),
                    ),
                    const SizedBox(height: 20),
                    const FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: Alignment.centerLeft,
                      child: Text(
                        'Choose funding method',
                        key: ValueKey('funding-method-title'),
                        maxLines: 1,
                        style: TextStyle(
                          color: _navy,
                          fontSize: 25,
                          height: 1.12,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.45,
                        ),
                      ),
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      'Select how you want to fund your DigiCamp wallet.',
                      style: TextStyle(
                        color: _muted,
                        fontSize: 16,
                        height: 1.35,
                        fontWeight: FontWeight.w400,
                      ),
                    ),
                    const SizedBox(height: 24),
                    _FundingMethodCard(
                      key: const ValueKey('one-time-bank-transfer-option'),
                      icon: Icons.sync_alt_rounded,
                      title: 'One Time Bank Transfer',
                      description:
                          'Get a one time use account to transfer to\n'
                          '(No NIN required. Slower long term)',
                      onTap: () => Navigator.of(
                        context,
                      ).pop(FundingMethodSelection.oneTimeBankTransfer),
                    ),
                    const SizedBox(height: 16),
                    _FundingMethodCard(
                      key: const ValueKey('permanent-funding-account-option'),
                      icon: Icons.account_balance_rounded,
                      title: 'Permanent Funding Account',
                      description:
                          'Permanent account details that can be reused '
                          'anytime. (NIN required. Fastest option after setup).',
                      badge: 'Fastest after setup',
                      highlighted: true,
                      onTap: () => Navigator.of(
                        context,
                      ).pop(FundingMethodSelection.permanentFundingAccount),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SheetHandle extends StatelessWidget {
  const _SheetHandle();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 52,
      height: 6,
      decoration: BoxDecoration(
        color: const Color(0xFFABB6C7),
        borderRadius: BorderRadius.circular(99),
      ),
    );
  }
}

class _FundingMethodCard extends StatelessWidget {
  const _FundingMethodCard({
    super.key,
    required this.icon,
    required this.title,
    required this.description,
    required this.onTap,
    this.badge,
    this.highlighted = false,
  });

  final IconData icon;
  final String title;
  final String description;
  final VoidCallback onTap;
  final String? badge;
  final bool highlighted;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 360;
        final iconSize = compact ? 54.0 : 62.0;
        final gap = compact ? 11.0 : 15.0;

        return DecoratedBox(
          decoration: BoxDecoration(
            color: highlighted ? const Color(0xFFF7FBFF) : Colors.white,
            borderRadius: BorderRadius.circular(15),
            border: Border.all(
              color: highlighted ? _blue : _outline,
              width: highlighted ? 1.5 : 1,
            ),
            boxShadow: const [
              BoxShadow(
                color: Color(0x1407192F),
                blurRadius: 12,
                offset: Offset(0, 5),
              ),
            ],
          ),
          child: Material(
            color: Colors.transparent,
            clipBehavior: Clip.antiAlias,
            borderRadius: BorderRadius.circular(14),
            child: InkWell(
              onTap: onTap,
              child: Padding(
                padding: EdgeInsets.symmetric(
                  horizontal: compact ? 12 : 16,
                  vertical: 16,
                ),
                child: Row(
                  children: [
                    Container(
                      width: iconSize,
                      height: iconSize,
                      decoration: BoxDecoration(
                        color: const Color(0xFFDDEEFF),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      alignment: Alignment.center,
                      child: Icon(icon, color: _blue, size: compact ? 29 : 34),
                    ),
                    SizedBox(width: gap),
                    Container(width: 1.5, height: 62, color: _outline),
                    SizedBox(width: gap),
                    Expanded(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (badge != null) ...[
                            _FundingBadge(label: badge!),
                            const SizedBox(height: 7),
                          ],
                          Text(
                            title,
                            style: TextStyle(
                              color: _navy,
                              fontSize: compact ? 16.5 : 18,
                              height: 1.12,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.2,
                            ),
                          ),
                          const SizedBox(height: 5),
                          Text(
                            description,
                            style: TextStyle(
                              color: _muted,
                              fontSize: compact ? 13 : 14,
                              height: 1.24,
                              fontWeight: FontWeight.w400,
                            ),
                          ),
                        ],
                      ),
                    ),
                    SizedBox(width: compact ? 7 : 10),
                    const Icon(
                      Icons.arrow_forward_ios_rounded,
                      color: _blue,
                      size: 24,
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

class _FundingBadge extends StatelessWidget {
  const _FundingBadge({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(9, 4, 11, 4),
      decoration: BoxDecoration(
        color: _blue,
        borderRadius: BorderRadius.circular(99),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.bolt_rounded, color: Colors.white, size: 17),
          const SizedBox(width: 4),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                color: Colors.white,
                fontSize: 12.5,
                height: 1.1,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
