import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';

enum StudentNavDestination { home, scanToPay, settings }

class StudentBottomNavBar extends StatelessWidget {
  const StudentBottomNavBar({
    super.key,
    required this.current,
    required this.onDestinationSelected,
  });

  final StudentNavDestination current;
  final ValueChanged<StudentNavDestination> onDestinationSelected;

  static const double height = 92;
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
            borderRadius: const BorderRadius.vertical(top: Radius.circular(32)),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.10),
                blurRadius: 24,
                offset: const Offset(0, -8),
              ),
            ],
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 8, 14, 8),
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
                  destination: StudentNavDestination.scanToPay,
                  current: current,
                  icon: Icons.qr_code_scanner_outlined,
                  selectedIcon: Icons.qr_code_scanner_rounded,
                  label: 'Scan to Pay',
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
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  AnimatedContainer(
                    duration: const Duration(milliseconds: 180),
                    curve: Curves.easeOutCubic,
                    width: 72,
                    height: 38,
                    decoration: BoxDecoration(
                      color: selected
                          ? const Color(0xFFE9F3FF)
                          : Colors.transparent,
                      borderRadius: BorderRadius.circular(18),
                    ),
                    child: Icon(
                      selected ? selectedIcon : icon,
                      color: contentColor,
                      size: 27,
                    ),
                  ),
                  const SizedBox(height: 5),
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
