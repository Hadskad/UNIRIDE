import 'package:flutter/material.dart';

class SpamFolderGuidePage extends StatelessWidget {
  const SpamFolderGuidePage({super.key});

  static const _steps = [
    ('Open Gmail and tap the menu icon.', '1.jpeg'),
    ('Scroll to Spam and tap it.', '2.jpeg'),
    ('Open the UniRide verification email.', '3.jpeg'),
    ('Tap the verification link in the email.', '4.jpeg'),
  ];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      backgroundColor: const Color(0xFFF7FBFF),
      appBar: AppBar(
        title: const Text('Find your verification email'),
        leading: IconButton(
          tooltip: 'Close guide',
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(Icons.close_rounded),
        ),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 620),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      'Follow these steps in Gmail. The screenshots are examples; open the link in your own email. Then return to UniRide and tap “I verified my email”.',
                      style: theme.textTheme.bodyLarge,
                    ),
                    const SizedBox(height: 20),
                    for (var index = 0; index < _steps.length; index++) ...[
                      Semantics(
                        label:
                            'Step ${index + 1} of ${_steps.length}: ${_steps[index].$1}',
                        child: ExcludeSemantics(
                          child: Text(
                            '${index + 1}. ${_steps[index].$1}',
                            style: theme.textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: Image.asset(
                          'assets/email-verification-steps/${_steps[index].$2}',
                          fit: BoxFit.contain,
                          semanticLabel:
                              'Gmail screenshot for step ${index + 1}',
                        ),
                      ),
                      if (index < _steps.length - 1) ...[
                        const SizedBox(height: 12),
                        const Center(
                          child: Icon(
                            Icons.arrow_downward_rounded,
                            size: 32,
                            color: Color(0xFF0B4F9B),
                            semanticLabel: 'Next step',
                          ),
                        ),
                        const SizedBox(height: 12),
                      ] else
                        const SizedBox(height: 20),
                    ],
                    FilledButton(
                      onPressed: () => Navigator.of(context).pop(),
                      child: const Text('Back to verification'),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
