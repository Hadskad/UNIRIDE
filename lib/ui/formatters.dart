String formatNaira(int amount) {
  final negative = amount < 0;
  final raw = (negative ? -amount : amount).toString();

  final buf = StringBuffer();
  for (var i = 0; i < raw.length; i++) {
    final indexFromRight = raw.length - i;
    buf.write(raw[i]);
    if (indexFromRight > 1 && indexFromRight % 3 == 1) {
      buf.write(',');
    }
  }

  final value = negative ? '-$buf' : buf.toString();
  return '₦$value';
}

String formatKmFromMeters(double meters, {int decimals = 1}) {
  if (!meters.isFinite || meters < 0) return 'N/A';
  final km = meters / 1000.0;
  return '${km.toStringAsFixed(decimals)} km';
}
