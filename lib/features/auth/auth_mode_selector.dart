import 'package:flutter/material.dart';

class AuthModeSelector extends StatelessWidget {
  const AuthModeSelector({
    super.key,
    required this.signUp,
    required this.enabled,
    required this.onChanged,
  });

  final bool signUp;
  final bool enabled;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    return SegmentedButton<bool>(
      segments: const [
        ButtonSegment(
          value: true,
          icon: Icon(Icons.person_add_alt_1_rounded),
          label: Text('Create account'),
        ),
        ButtonSegment(
          value: false,
          icon: Icon(Icons.login_rounded),
          label: Text('Sign in'),
        ),
      ],
      selected: {signUp},
      onSelectionChanged: enabled
          ? (selection) => onChanged(selection.first)
          : null,
      showSelectedIcon: false,
      style: ButtonStyle(
        minimumSize: const WidgetStatePropertyAll(Size(0, 52)),
        textStyle: const WidgetStatePropertyAll(
          TextStyle(fontWeight: FontWeight.w800),
        ),
        side: const WidgetStatePropertyAll(
          BorderSide(color: Color(0xFFBDD3EE)),
        ),
      ),
    );
  }
}
