import 'package:flutter/material.dart';

class DriverAuthFlowScaffold extends StatelessWidget {
  const DriverAuthFlowScaffold({
    super.key,
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.child,
    this.stepLabel,
    this.onClose,
    this.closeTooltip = 'Close',
    this.footer,
  });

  final String title;
  final String subtitle;
  final IconData icon;
  final Widget child;
  final String? stepLabel;
  final VoidCallback? onClose;
  final String closeTooltip;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final panelTheme = base.copyWith(
      inputDecorationTheme: base.inputDecorationTheme.copyWith(
        filled: true,
        fillColor: Colors.white.withValues(alpha: 0.9),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: Color(0xFFB7CAE9)),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: Color(0xFFB7CAE9)),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(color: Color(0xFF0878E8), width: 1.8),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: const Color(0xFF0878E8),
          foregroundColor: Colors.white,
          minimumSize: const Size.fromHeight(56),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(17),
          ),
          textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: const Color(0xFF0B4F9B),
          textStyle: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
    );

    return Scaffold(
      backgroundColor: const Color(0xFFF7FBFF),
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [Color(0xFFFFFFFF), Color(0xFFEAF6FF)],
              ),
            ),
          ),
          const Positioned(
            width: 330,
            height: 330,
            top: -190,
            right: -170,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Color(0x181AA8FF),
                shape: BoxShape.circle,
              ),
            ),
          ),
          const Positioned(
            width: 360,
            height: 250,
            left: -190,
            bottom: -155,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Color(0x121AA8FF),
                shape: BoxShape.circle,
              ),
            ),
          ),
          SafeArea(
            child: LayoutBuilder(
              builder: (context, constraints) {
                final compact = constraints.maxWidth < 390;
                return Center(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.symmetric(
                      horizontal: compact ? 12 : 20,
                      vertical: 20,
                    ),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 480),
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: const LinearGradient(
                            begin: Alignment.topCenter,
                            end: Alignment.bottomCenter,
                            colors: [Color(0xFFFFFFFF), Color(0xFFF3F8FF)],
                          ),
                          borderRadius: BorderRadius.circular(24),
                          border: Border.all(color: const Color(0xFFD7E5F7)),
                          boxShadow: const [
                            BoxShadow(
                              color: Color(0x24071B45),
                              blurRadius: 34,
                              offset: Offset(0, 16),
                            ),
                          ],
                        ),
                        child: Theme(
                          data: panelTheme,
                          child: Padding(
                            padding: EdgeInsets.fromLTRB(
                              compact ? 16 : 22,
                              18,
                              compact ? 16 : 22,
                              22,
                            ),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Row(
                                  children: [
                                    Container(
                                      width: 50,
                                      height: 50,
                                      decoration: BoxDecoration(
                                        color: const Color(0xFFE5F2FF),
                                        borderRadius: BorderRadius.circular(15),
                                      ),
                                      child: Icon(
                                        icon,
                                        color: const Color(0xFF0878E8),
                                        size: 27,
                                      ),
                                    ),
                                    if (stepLabel != null) ...[
                                      const SizedBox(width: 12),
                                      Expanded(
                                        child: Align(
                                          alignment: Alignment.centerLeft,
                                          child: Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 11,
                                              vertical: 7,
                                            ),
                                            decoration: BoxDecoration(
                                              color: const Color(0xFFEAF4FF),
                                              borderRadius:
                                                  BorderRadius.circular(20),
                                            ),
                                            child: Text(
                                              stepLabel!,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: const TextStyle(
                                                color: Color(0xFF0B4F9B),
                                                fontSize: 12,
                                                fontWeight: FontWeight.w800,
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ] else
                                      const Spacer(),
                                    if (onClose != null)
                                      IconButton(
                                        tooltip: closeTooltip,
                                        onPressed: onClose,
                                        color: const Color(0xFF071B45),
                                        icon: const Icon(Icons.close_rounded),
                                      ),
                                  ],
                                ),
                                const SizedBox(height: 18),
                                Text(
                                  title,
                                  style: base.textTheme.headlineSmall?.copyWith(
                                    color: const Color(0xFF071B45),
                                    fontWeight: FontWeight.w900,
                                    letterSpacing: -0.4,
                                  ),
                                ),
                                const SizedBox(height: 8),
                                Text(
                                  subtitle,
                                  style: base.textTheme.bodyMedium?.copyWith(
                                    color: const Color(0xFF6D7D9F),
                                    height: 1.42,
                                  ),
                                ),
                                const SizedBox(height: 22),
                                child,
                                if (footer != null) ...[
                                  const SizedBox(height: 18),
                                  const Divider(color: Color(0xFFD7E5F7)),
                                  const SizedBox(height: 10),
                                  DefaultTextStyle(
                                    style: base.textTheme.bodySmall!.copyWith(
                                      color: const Color(0xFF6D7D9F),
                                      height: 1.35,
                                    ),
                                    textAlign: TextAlign.center,
                                    child: footer!,
                                  ),
                                ],
                              ],
                            ),
                          ),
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
    );
  }
}
