import 'package:flutter/material.dart';

class UnirideTheme {
  static const splashBlueTop = Color(0xFF0B4F9B);
  static const splashBlueBottom = Color(0xFF0A3F7D);
  static const splashGold = Color(0xFFF2C14E);

  static ThemeData light() {
    final scheme = ColorScheme.fromSeed(
      seedColor: splashBlueTop,
      brightness: Brightness.light,
    ).copyWith(
      secondary: splashGold,
    );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      appBarTheme: AppBarTheme(
        backgroundColor: scheme.primary,
        foregroundColor: scheme.onPrimary,
        centerTitle: false,
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: scheme.surfaceContainerHighest,
        contentTextStyle: TextStyle(color: scheme.onSurface),
      ),
    );
  }
}

