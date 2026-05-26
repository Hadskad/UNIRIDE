import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';

enum StudentNavDestination { home, payRide, wallet, settings }

class StudentBottomNavBar extends StatelessWidget {
  const StudentBottomNavBar({
    super.key,
    required this.current,
    required this.onDestinationSelected,
  });

  final StudentNavDestination current;
  final ValueChanged<StudentNavDestination> onDestinationSelected;

  static const double height = 74;
  static const double reservedBodyHeight = height + 12;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      minimum: const EdgeInsets.fromLTRB(18, 8, 18, 6),
      child: Padding(
        padding: EdgeInsets.zero,
        child: SizedBox(
          height: height,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: UnirideTheme.splashBlueTop,
              borderRadius: BorderRadius.circular(999),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.24),
                  blurRadius: 22,
                  offset: const Offset(0, 10),
                ),
              ],
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
              child: Row(
                children: [
                  _StudentNavItem(
                    destination: StudentNavDestination.home,
                    current: current,
                    icon: Icons.home_outlined,
                    selectedIcon: Icons.home,
                    label: 'Home',
                    onSelected: onDestinationSelected,
                  ),
                  _StudentNavItem(
                    destination: StudentNavDestination.payRide,
                    current: current,
                    icon: Icons.add_card_outlined,
                    selectedIcon: Icons.add_card,
                    label: 'Pay Ride',
                    onSelected: onDestinationSelected,
                  ),
                  _StudentNavItem(
                    destination: StudentNavDestination.wallet,
                    current: current,
                    icon: Icons.account_balance_wallet_outlined,
                    selectedIcon: Icons.account_balance_wallet,
                    label: 'Wallet',
                    onSelected: onDestinationSelected,
                  ),
                  _StudentNavItem(
                    destination: StudentNavDestination.settings,
                    current: current,
                    icon: Icons.settings_outlined,
                    selectedIcon: Icons.settings,
                    label: 'Settings',
                    onSelected: onDestinationSelected,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _StudentNavItem extends StatelessWidget {
  const _StudentNavItem({
    required this.destination,
    required this.current,
    required this.icon,
    required this.selectedIcon,
    required this.label,
    required this.onSelected,
  });

  final StudentNavDestination destination;
  final StudentNavDestination current;
  final IconData icon;
  final IconData selectedIcon;
  final String label;
  final ValueChanged<StudentNavDestination> onSelected;

  @override
  Widget build(BuildContext context) {
    final selected = destination == current;
    final contentColor = selected
        ? UnirideTheme.splashBlueBottom
        : Colors.white.withValues(alpha: 0.68);

    return Expanded(
      flex: selected ? 2 : 1,
      child: Semantics(
        selected: selected,
        button: true,
        label: label,
        child: Material(
          color: selected ? Colors.white : Colors.transparent,
          borderRadius: BorderRadius.circular(999),
          child: InkWell(
            borderRadius: BorderRadius.circular(999),
            onTap: () => onSelected(destination),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              curve: Curves.easeOutCubic,
              padding: EdgeInsets.symmetric(
                horizontal: selected ? 14 : 8,
                vertical: 10,
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    selected ? selectedIcon : icon,
                    color: contentColor,
                    size: 24,
                  ),
                  if (selected) ...[
                    const SizedBox(width: 10),
                    Flexible(
                      child: Text(
                        label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: UnirideTheme.splashBlueBottom,
                          fontSize: 16,
                          fontWeight: FontWeight.w900,
                        ),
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
}
