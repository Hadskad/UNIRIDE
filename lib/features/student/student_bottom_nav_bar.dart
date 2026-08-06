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

  static const double height = 86;
  static const double reservedBodyHeight = height + 10;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: SizedBox(
        height: height,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.10),
                blurRadius: 24,
                offset: const Offset(0, -8),
              ),
            ],
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(18, 0, 18, 8),
            child: Row(
              children: [ _StudentNavItem(
                  destination: StudentNavDestination.home,
                  current: current,
                  icon: Icons.electric_rickshaw_outlined,
                  selectedIcon: Icons.electric_rickshaw_rounded,
                  label: 'Ride',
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
        ? UnirideTheme.splashBlueTop
        : const Color(0xFF7B808A);

    return Expanded(
      child: Semantics(
        selected: selected,
        button: true,
        label: label,
        child: Material(
          color: Colors.transparent,
          borderRadius: BorderRadius.circular(16),
          child: InkWell(
            borderRadius: BorderRadius.circular(16),
            onTap: () => onSelected(destination),
            child: SizedBox(
              height: StudentBottomNavBar.height,
              child: Column(
                mainAxisAlignment: MainAxisAlignment.start,
                children: [
                  AnimatedContainer(
                    duration: const Duration(milliseconds: 180),
                    curve: Curves.easeOutCubic,
                    width: selected ? 48 : 0,
                    height: 4,
                    margin: const EdgeInsets.only(bottom: 14),
                    decoration: BoxDecoration(
                      color: selected
                          ? UnirideTheme.splashBlueTop
                          : Colors.transparent,
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                  Icon(
                    selected ? selectedIcon : icon,
                    color: contentColor,
                    size: 26,
                  ),
                  const SizedBox(height: 6),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: contentColor,
                        fontSize: 12,
                        fontWeight: selected
                            ? FontWeight.w800
                            : FontWeight.w500,
                        height: 1,
                      ),
                    ),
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
