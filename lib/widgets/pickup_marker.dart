import 'package:flutter/material.dart';

enum PickupMarkerKind { hub, custom, draft }

class PickupMarker extends StatelessWidget {
  const PickupMarker({
    super.key,
    required this.kind,
    required this.label,
    required this.onTap,
    this.isSelected = false,
  });

  final PickupMarkerKind kind;
  final String label;
  final VoidCallback? onTap;
  final bool isSelected;

  @override
  Widget build(BuildContext context) {
    final (Color dotColor, Color ringColor) = switch (kind) {
      PickupMarkerKind.hub => (const Color(0xFFF2C14E), const Color(0xFF0B4F9B)),
      PickupMarkerKind.custom => (const Color(0xFF2196F3), Colors.white),
      PickupMarkerKind.draft => (Colors.blueGrey, Colors.white),
    };

    final borderColor =
        isSelected ? Theme.of(context).colorScheme.primary : Colors.black.withValues(alpha: 0.08);

    return Semantics(
      label: label,
      button: onTap != null,
      child: GestureDetector(
        onTap: onTap,
        child: SizedBox.expand(
          child: Column(
            mainAxisAlignment: MainAxisAlignment.end,
            mainAxisSize: MainAxisSize.max,
            children: [
              _MarkerLabel(text: label),
              const SizedBox(height: 4),
              _MarkerDot(
                dotColor: dotColor,
                ringColor: ringColor,
                borderColor: borderColor,
                selected: isSelected,
              ),
              _MarkerTip(color: ringColor),
            ],
          ),
        ),
      ),
    );
  }
}

class _MarkerLabel extends StatelessWidget {
  const _MarkerLabel({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 140),
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.96),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: Colors.black.withValues(alpha: 0.08)),
          boxShadow: const [
            BoxShadow(
              blurRadius: 10,
              offset: Offset(0, 6),
              color: Color(0x26000000),
            ),
          ],
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          child: Text(
            text,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
                  color: Colors.black.withValues(alpha: 0.88),
                  fontWeight: FontWeight.w800,
                  height: 1.0,
                ),
          ),
        ),
      ),
    );
  }
}

class _MarkerDot extends StatelessWidget {
  const _MarkerDot({
    required this.dotColor,
    required this.ringColor,
    required this.borderColor,
    required this.selected,
  });

  final Color dotColor;
  final Color ringColor;
  final Color borderColor;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final outerSize = selected ? 18.0 : 16.0;
    final innerSize = selected ? 9.0 : 8.0;

    return Container(
      width: outerSize,
      height: outerSize,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: ringColor,
        border: Border.all(color: borderColor, width: 2),
        boxShadow: const [
          BoxShadow(
            blurRadius: 8,
            offset: Offset(0, 4),
            color: Color(0x22000000),
          ),
        ],
      ),
      child: Center(
        child: Container(
          width: innerSize,
          height: innerSize,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: dotColor,
          ),
        ),
      ),
    );
  }
}

class _MarkerTip extends StatelessWidget {
  const _MarkerTip({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) {
    return CustomPaint(
      size: const Size(14, 7),
      painter: _TrianglePainter(color: color),
    );
  }
}

class _TrianglePainter extends CustomPainter {
  const _TrianglePainter({required this.color});

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..color = color;
    final path = Path()
      ..moveTo(size.width / 2, size.height)
      ..lineTo(0, 0)
      ..lineTo(size.width, 0)
      ..close();
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant _TrianglePainter oldDelegate) => oldDelegate.color != color;
}
