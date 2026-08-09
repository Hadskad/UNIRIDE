import 'package:flutter/material.dart';

import '../app/uniride_theme.dart';

class SharedScheduledRideOnboardingDialog extends StatefulWidget {
  const SharedScheduledRideOnboardingDialog({super.key});

  static Future<bool> show(BuildContext context) async {
    final result = await showDialog<bool>(
      context: context,
      barrierDismissible: true,
      builder: (_) => const SharedScheduledRideOnboardingDialog(),
    );
    return result ?? false;
  }

  @override
  State<SharedScheduledRideOnboardingDialog> createState() =>
      _SharedScheduledRideOnboardingDialogState();
}

class _SharedScheduledRideOnboardingDialogState
    extends State<SharedScheduledRideOnboardingDialog> {
  static const _pages = <_OnboardingPageData>[
    _OnboardingPageData(
      title: 'First come,\nFirst serve',
      body:
          "When you click the 'Schedule' button, if you get a Batch Full error, it means students have filled the demand for the specific time you chose. e.g So if you selected 6:40 AM, you can try to 6:20 AM, or any time available before your lecture time. To avoid this in the future, schedule your ride earlier.",
    ),
    _OnboardingPageData(
      title: 'Be in the know',
      body:
          "The latest you can schedule a ride for a time is 1 hour before that time. i.e if you want to schedule a ride for 6:40 AM, you need to schedule On or Before 5:40AM. So prioritize scheduling hours or a night before your lecture.",
    ),
    _OnboardingPageData(
      title: 'Shared ride,\nCheaper pay',
      body:
          "DigiCamp groups students going the same route and time, so you don't need to pay for the whole tricycle.",
    ),
    _OnboardingPageData(
      title:
          'Be ON TIME',
      body:
          'Once you have scheduled your ride, you need to be at your pickup point On or Before your selected time, to avoid being charged a penalty fee.',
    ),
    
    _OnboardingPageData(
      title: 'Identify your driver',
      body:
          '',
    ),
    _OnboardingPageData(
      title: 'Keep up with time\nto avoid missing\nyour ride',
      body:
          'Try to be at your selected pickup on or before your scheduled time, as late coming will make you miss the ride, and may incur penalty charges.',
    ),
  ];

  final _controller = PageController();
  int _index = 0;
  bool _dontShowAgain = false;

  bool get _isLast => _index == _pages.length - 1;

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final maxWidth = size.width >= 520 ? 430.0 : size.width - 42;
    final maxHeight = (size.height - 48).clamp(420.0, 540.0).toDouble();

    return Dialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 21, vertical: 24),
      backgroundColor: Colors.transparent,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: maxWidth, maxHeight: maxHeight),
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(14),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.18),
                blurRadius: 28,
                offset: const Offset(0, 18),
              ),
            ],
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(28, 22, 28, 28),
            child: Column(
              children: [
                SizedBox(
                  height: 28,
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      Text(
                        '${_index + 1} of ${_pages.length}',
                        style: const TextStyle(
                          color: UnirideTheme.splashBlueTop,
                          fontSize: 16,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      Align(
                        alignment: Alignment.centerRight,
                        child: IconButton(
                          visualDensity: VisualDensity.compact,
                          tooltip: 'Close',
                          onPressed: () => Navigator.of(context).pop(false),
                          icon: const Icon(
                            Icons.close_rounded,
                            color: Color(0xFF686B73),
                            size: 28,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                Expanded(
                  child: PageView.builder(
                    controller: _controller,
                    physics: const NeverScrollableScrollPhysics(),
                    onPageChanged: (value) => setState(() => _index = value),
                    itemCount: _pages.length,
                    itemBuilder: (context, index) => _OnboardingPage(
                      data: _pages[index],
                      isLast: index == _pages.length - 1,
                      dontShowAgain: _dontShowAgain,
                      onDontShowAgainChanged: (value) =>
                          setState(() => _dontShowAgain = value ?? false),
                    ),
                  ),
                ),
                SizedBox(
                  width: double.infinity,
                  height: 52,
                  child: FilledButton(
                    onPressed: _isLast ? _finish : _next,
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFF2F348B),
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(5),
                      ),
                      textStyle: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    child: Text(_isLast ? 'Start Scheduling' : 'Next'),
                  ),
                ),
                const SizedBox(height: 18),
                _PageDots(count: _pages.length, selectedIndex: _index),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _next() async {
    await _controller.nextPage(
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOutCubic,
    );
  }

  void _finish() {
    Navigator.of(context).pop(true);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }
}

class _OnboardingPage extends StatelessWidget {
  const _OnboardingPage({
    required this.data,
    required this.isLast,
    required this.dontShowAgain,
    required this.onDontShowAgainChanged,
  });

  final _OnboardingPageData data;
  final bool isLast;
  final bool dontShowAgain;
  final ValueChanged<bool?> onDontShowAgainChanged;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxHeight < 340;
        final topPadding = compact
            ? 14.0
            : isLast
            ? 24.0
            : 36.0;
        final titleSize = compact ? 23.0 : 26.0;
        final bodySize = compact ? 16.5 : 19.0;

        return SingleChildScrollView(
          physics: const ClampingScrollPhysics(),
          child: ConstrainedBox(
            constraints: BoxConstraints(
              minHeight: (constraints.maxHeight - topPadding - 16).clamp(
                0,
                double.infinity,
              ),
            ),
            child: Padding(
              padding: EdgeInsets.only(top: topPadding, bottom: 16),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    data.title,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      color: const Color(0xFF070A1B),
                      fontSize: titleSize,
                      height: 1.18,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                  SizedBox(height: compact ? 18 : 24),
                  Text(
                    data.body,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      color: const Color(0xFF202431),
                      fontSize: bodySize,
                      height: 1.35,
                      fontWeight: FontWeight.w400,
                    ),
                  ),
                  if (isLast) ...[
                    SizedBox(height: compact ? 22 : 34),
                    CheckboxListTile(
                      value: dontShowAgain,
                      onChanged: onDontShowAgainChanged,
                      dense: true,
                      controlAffinity: ListTileControlAffinity.leading,
                      contentPadding: EdgeInsets.zero,
                      visualDensity: VisualDensity.compact,
                      title: const Text(
                        'Don\'t show this again',
                        style: TextStyle(
                          color: Color(0xFF202431),
                          fontSize: 16,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

class _PageDots extends StatelessWidget {
  const _PageDots({required this.count, required this.selectedIndex});

  final int count;
  final int selectedIndex;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: List.generate(
        count,
        (index) => AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          margin: const EdgeInsets.symmetric(horizontal: 6),
          width: 10,
          height: 10,
          decoration: BoxDecoration(
            color: index == selectedIndex
                ? const Color(0xFF2F348B)
                : const Color(0xFFD0D0D0),
            shape: BoxShape.circle,
          ),
        ),
      ),
    );
  }
}

class _OnboardingPageData {
  const _OnboardingPageData({required this.title, required this.body});

  final String title;
  final String body;
}
