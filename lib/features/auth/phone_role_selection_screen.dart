import 'package:flutter/material.dart';

import 'auth_service.dart';
import 'driver_phone_auth_screen.dart';
import 'user_phone_auth_screen.dart';

enum PhoneAccountType { user, driver }

class PhoneRoleSelectionScreen extends StatefulWidget {
  const PhoneRoleSelectionScreen({
    super.key,
    required this.authService,
    this.initialRole = PhoneAccountType.user,
  });

  final AuthService authService;
  final PhoneAccountType initialRole;

  @override
  State<PhoneRoleSelectionScreen> createState() =>
      _PhoneRoleSelectionScreenState();
}

class _PhoneRoleSelectionScreenState extends State<PhoneRoleSelectionScreen> {
  late PhoneAccountType _selected = widget.initialRole;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFF8FBFF),
      body: Stack(
        fit: StackFit.expand,
        children: [
          const AccountSelectionBackground(),
          SafeArea(
            child: LayoutBuilder(
              builder: (context, viewport) {
                final compact =
                    viewport.maxWidth < 400 || viewport.maxHeight < 720;
                final horizontalPadding = compact ? 16.0 : 24.0;
                final contentWidth =
                    (viewport.maxWidth - (horizontalPadding * 2)).clamp(
                      0.0,
                      680.0,
                    );
                return Padding(
                  padding: EdgeInsets.fromLTRB(
                    horizontalPadding,
                    compact ? 12 : 20,
                    horizontalPadding,
                    compact ? 16 : 28,
                  ),
                  child: Center(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: SizedBox(
                        width: contentWidth,
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            const DigiCampAuthBrand(),
                            SizedBox(height: compact ? 18 : 42),
                            Text(
                              'Choose account type',
                              textAlign: TextAlign.center,
                              style: Theme.of(context).textTheme.headlineMedium
                                  ?.copyWith(
                                    color: const Color(0xFF061A50),
                                    fontWeight: FontWeight.w900,
                                    letterSpacing: -0.7,
                                  ),
                            ),
                            const SizedBox(height: 8),
                            Text(
                              'Select how you want to use DigiCamp.',
                              textAlign: TextAlign.center,
                              style: Theme.of(context).textTheme.titleMedium
                                  ?.copyWith(
                                    color: const Color(0xFF526B98),
                                    fontWeight: FontWeight.w500,
                                  ),
                            ),
                            SizedBox(height: compact ? 16 : 34),
                            PhoneRoleSelectionContent(
                              selected: _selected,
                              onSelected: (value) =>
                                  setState(() => _selected = value),
                            ),
                            SizedBox(height: compact ? 18 : 42),
                            _ContinueControl(
                              selected: _selected,
                              onPressed: _continue,
                            ),
                            SizedBox(height: compact ? 14 : 28),
                            const Text(
                              ''
                              '',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                color: Color(0xFF6B7F9F),
                                fontSize: 12.5,
                                height: 1.4,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
          if (Navigator.of(context).canPop())
            SafeArea(
              child: Align(
                alignment: Alignment.topLeft,
                child: IconButton(
                  tooltip: 'Back to sign in',
                  onPressed: () => Navigator.of(context).pop(),
                  icon: const Icon(Icons.arrow_back_rounded),
                ),
              ),
            ),
        ],
      ),
    );
  }

  void _continue() {
    final screen = switch (_selected) {
      PhoneAccountType.user => UserPhoneAuthScreen(
        authService: widget.authService,
      ),
      PhoneAccountType.driver => DriverPhoneAuthScreen(
        authService: widget.authService,
      ),
    };
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => screen));
  }
}

class PhoneRoleSelectionContent extends StatelessWidget {
  const PhoneRoleSelectionContent({
    super.key,
    required this.selected,
    required this.onSelected,
    this.compactCards = false,
  });

  final PhoneAccountType selected;
  final ValueChanged<PhoneAccountType> onSelected;
  final bool compactCards;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        AccountTypeToggle(selected: selected, onSelected: onSelected),
        SizedBox(height: compactCards ? 16 : 26),
        LayoutBuilder(
          builder: (context, constraints) {
            final sideBySide = constraints.maxWidth >= 260;
            final user = _AccountCard(
              type: PhoneAccountType.user,
              title: 'User',
              description: 'Pay transport fare easily and move faster.',
              icon: Icons.person_outline_rounded,
              compact: compactCards,
              selected: selected == PhoneAccountType.user,
              onTap: () => onSelected(PhoneAccountType.user),
            );
            final driver = _AccountCard(
              type: PhoneAccountType.driver,
              title: 'Driver',
              description: 'Accept payments and manage your transport.',
              icon: Icons.electric_rickshaw_rounded,
              compact: compactCards,
              selected: selected == PhoneAccountType.driver,
              onTap: () => onSelected(PhoneAccountType.driver),
            );

            if (!sideBySide) {
              return Column(
                children: [user, const SizedBox(height: 14), driver],
              );
            }
            return IntrinsicHeight(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(child: user),
                  const SizedBox(width: 14),
                  Expanded(child: driver),
                ],
              ),
            );
          },
        ),
      ],
    );
  }
}

class DigiCampAuthBrand extends StatelessWidget {
  const DigiCampAuthBrand({super.key});

  @override
  Widget build(BuildContext context) {
    return Semantics(
      image: true,
      label: 'DigiCamp',
      child: ExcludeSemantics(
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: Image.asset(
                'assets/images/digicamp_logo.jpeg',
                width: 58,
                height: 58,
                fit: BoxFit.cover,
                filterQuality: FilterQuality.high,
              ),
            ),
            const SizedBox(width: 10),
            Flexible(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Text(
                  'DigiCamp',
                  maxLines: 1,
                  style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                    color: const Color(0xFF061A50),
                    fontWeight: FontWeight.w900,
                    fontStyle: FontStyle.italic,
                    letterSpacing: -0.8,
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

class AccountTypeToggle extends StatelessWidget {
  const AccountTypeToggle({
    super.key,
    required this.selected,
    required this.onSelected,
    this.enabled = true,
  });

  final PhoneAccountType selected;
  final ValueChanged<PhoneAccountType> onSelected;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(5),
      decoration: BoxDecoration(
        color: const Color(0xFFE9F3FF),
        borderRadius: BorderRadius.circular(30),
        border: Border.all(color: const Color(0xFFD4E6FA)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x18005ECB),
            blurRadius: 18,
            offset: Offset(0, 8),
          ),
        ],
      ),
      child: Row(
        children: PhoneAccountType.values.map((type) {
          final active = selected == type;
          final label = type == PhoneAccountType.user ? 'User' : 'Driver';
          final icon = type == PhoneAccountType.user
              ? Icons.person_outline_rounded
              : Icons.electric_rickshaw_rounded;
          return Expanded(
            child: Semantics(
              button: true,
              enabled: enabled,
              selected: active,
              label: '$label account',
              child: Material(
                color: Colors.transparent,
                child: InkWell(
                  key: ValueKey('account-toggle-${type.name}'),
                  onTap: enabled ? () => onSelected(type) : null,
                  borderRadius: BorderRadius.circular(25),
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 180),
                    curve: Curves.easeOut,
                    constraints: const BoxConstraints(minHeight: 54),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 12,
                    ),
                    decoration: BoxDecoration(
                      gradient: active
                          ? const LinearGradient(
                              colors: [Color(0xFF09B7F2), Color(0xFF075CFF)],
                            )
                          : null,
                      borderRadius: BorderRadius.circular(25),
                      boxShadow: active
                          ? const [
                              BoxShadow(
                                color: Color(0x44005CE6),
                                blurRadius: 14,
                                offset: Offset(0, 7),
                              ),
                            ]
                          : null,
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(
                          icon,
                          color: active
                              ? Colors.white
                              : const Color(0xFF61769B),
                        ),
                        const SizedBox(width: 8),
                        Flexible(
                          child: Text(
                            label,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: active
                                  ? Colors.white
                                  : const Color(0xFF61769B),
                              fontWeight: FontWeight.w800,
                              fontSize: 16,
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
        }).toList(),
      ),
    );
  }
}

class _AccountCard extends StatelessWidget {
  const _AccountCard({
    required this.type,
    required this.title,
    required this.description,
    required this.icon,
    required this.compact,
    required this.selected,
    required this.onTap,
  });

  final PhoneAccountType type;
  final String title;
  final String description;
  final IconData icon;
  final bool compact;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      label: '$title account. $description',
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          key: ValueKey('account-card-${type.name}'),
          onTap: onTap,
          borderRadius: BorderRadius.circular(26),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOut,
            padding: compact
                ? const EdgeInsets.fromLTRB(12, 16, 12, 14)
                : const EdgeInsets.fromLTRB(16, 22, 16, 20),
            decoration: BoxDecoration(
              gradient: selected
                  ? const LinearGradient(
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                      colors: [Color(0xFFE8F7FF), Color(0xFFF5FAFF)],
                    )
                  : const LinearGradient(
                      colors: [Color(0xFFFFFFFF), Color(0xFFF8FAFD)],
                    ),
              borderRadius: BorderRadius.circular(26),
              border: Border.all(
                color: selected
                    ? const Color(0xFF0878E8)
                    : const Color(0xFFDCE6F2),
                width: selected ? 2.2 : 1.2,
              ),
              boxShadow: [
                BoxShadow(
                  color: selected
                      ? const Color(0x330078E8)
                      : const Color(0x16071B45),
                  blurRadius: selected ? 25 : 18,
                  offset: const Offset(0, 10),
                ),
              ],
            ),
            child: Stack(
              children: [
                Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Container(
                      width: compact ? 52 : 70,
                      height: compact ? 52 : 70,
                      decoration: BoxDecoration(
                        color: selected
                            ? const Color(0xFFD9F1FF)
                            : const Color(0xFFF0F4F9),
                        borderRadius: BorderRadius.circular(22),
                      ),
                      child: Icon(
                        icon,
                        size: compact ? 32 : 42,
                        color: selected
                            ? const Color(0xFF0878E8)
                            : const Color(0xFF60759A),
                      ),
                    ),
                    SizedBox(height: compact ? 10 : 18),
                    Text(
                      title,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.headlineSmall
                          ?.copyWith(
                            color: const Color(0xFF061A50),
                            fontWeight: FontWeight.w900,
                          ),
                    ),
                    SizedBox(height: compact ? 6 : 8),
                    Text(
                      description,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: Color(0xFF526B98),
                        height: 1.35,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ],
                ),
                if (selected)
                  const Positioned(
                    right: 0,
                    top: 0,
                    child: Icon(
                      Icons.check_circle_rounded,
                      color: Color(0xFF0878E8),
                      size: 28,
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ContinueControl extends StatelessWidget {
  const _ContinueControl({required this.selected, required this.onPressed});

  final PhoneAccountType selected;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final label = selected == PhoneAccountType.user ? 'User' : 'Driver';
    return Column(
      children: [
        Semantics(
          button: true,
          label: 'Continue with $label account',
          child: DecoratedBox(
            decoration: const BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [Color(0xFF28D7E9), Color(0xFF075CFF)],
              ),
              boxShadow: [
                BoxShadow(
                  color: Color(0x550064E8),
                  blurRadius: 24,
                  offset: Offset(0, 12),
                ),
              ],
            ),
            child: Material(
              color: Colors.transparent,
              shape: const CircleBorder(),
              child: InkWell(
                key: const ValueKey('continue-account-selection'),
                onTap: onPressed,
                customBorder: const CircleBorder(),
                child: const SizedBox(
                  width: 86,
                  height: 86,
                  child: Icon(
                    Icons.arrow_forward_rounded,
                    size: 44,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
          ),
        ),
        const SizedBox(height: 14),
        Text(
          'Continue',
          style: Theme.of(context).textTheme.titleLarge?.copyWith(
            color: const Color(0xFF061A50),
            fontWeight: FontWeight.w900,
          ),
        ),
      ],
    );
  }
}

class AccountSelectionBackground extends StatelessWidget {
  const AccountSelectionBackground({super.key});

  @override
  Widget build(BuildContext context) {
    return const DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFFFFFFF), Color(0xFFF5FAFF)],
        ),
      ),
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned(
            width: 360,
            height: 360,
            right: -190,
            top: -175,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Color(0x1A1AA8FF),
                shape: BoxShape.circle,
              ),
            ),
          ),
          Positioned(
            width: 420,
            height: 260,
            left: -180,
            bottom: -155,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Color(0x141AA8FF),
                shape: BoxShape.circle,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
