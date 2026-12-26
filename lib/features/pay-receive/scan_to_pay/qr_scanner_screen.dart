import 'dart:async';

import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../../app/uniride_theme.dart';

class QrScannerScreen extends StatefulWidget {
  const QrScannerScreen({super.key});

  @override
  State<QrScannerScreen> createState() => _QrScannerScreenState();
}

class _QrScannerScreenState extends State<QrScannerScreen> {
  late final MobileScannerController _controller = MobileScannerController(
    detectionSpeed: DetectionSpeed.noDuplicates,
    formats: const [BarcodeFormat.qrCode],
  );

  bool _completed = false;

  @override
  void dispose() {
    unawaited(_controller.dispose());
    super.dispose();
  }

  Future<void> _handleDetect(BarcodeCapture capture) async {
    if (_completed) return;

    for (final barcode in capture.barcodes) {
      final value = barcode.rawValue?.trim();
      if (value == null || value.isEmpty) continue;

      _completed = true;
      await _controller.stop();
      if (!mounted) return;
      Navigator.of(context).pop(value);
      return;
    }
  }

  Future<void> _toggleTorch() async {
    try {
      await _controller.toggleTorch();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Torch is not available on this device.')),
      );
    }
  }

  Future<void> _openManualEntry() async {
    final code = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (context) => const _ManualPaymentCodeSheet(),
    );
    final normalized = code?.trim();
    if (normalized == null || normalized.isEmpty || !mounted) return;

    _completed = true;
    await _controller.stop();
    if (!mounted) return;
    Navigator.of(context).pop(normalized);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: LayoutBuilder(
        builder: (context, constraints) {
          final scanSize = _scanSizeFor(constraints);
          final scanWindow = Rect.fromCenter(
            center: Offset(
              constraints.maxWidth / 2,
              constraints.maxHeight * 0.47,
            ),
            width: scanSize,
            height: scanSize,
          );

          return Stack(
            fit: StackFit.expand,
            children: [
              MobileScanner(
                controller: _controller,
                fit: BoxFit.cover,
                scanWindow: scanWindow,
                onDetect: (capture) => unawaited(_handleDetect(capture)),
                errorBuilder: (context, error) =>
                    _ScannerErrorView(message: error.errorDetails?.message),
              ),
              _ScannerOverlay(scanWindow: scanWindow),
              SafeArea(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(18, 14, 18, 0),
                  child: _ScannerHeader(
                    onClose: () => Navigator.of(context).maybePop(),
                    onToggleTorch: () => unawaited(_toggleTorch()),
                  ),
                ),
              ),
              SafeArea(
                child: Align(
                  alignment: Alignment.bottomCenter,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(18, 0, 18, 24),
                    child: SizedBox(
                      width: double.infinity,
                      child: FilledButton.icon(
                        onPressed: _openManualEntry,
                        icon: const Icon(Icons.keyboard_rounded),
                        label: const Text('Enter Payment Code'),
                        style: FilledButton.styleFrom(
                          backgroundColor: Colors.white,
                          foregroundColor: const Color(0xFF0F172A),
                          minimumSize: const Size.fromHeight(56),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(18),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  static double _scanSizeFor(BoxConstraints constraints) {
    final shortestSide = constraints.biggest.shortestSide;
    return (shortestSide - 56).clamp(240.0, 320.0);
  }
}

class _ManualPaymentCodeSheet extends StatefulWidget {
  const _ManualPaymentCodeSheet();

  @override
  State<_ManualPaymentCodeSheet> createState() =>
      _ManualPaymentCodeSheetState();
}

class _ManualPaymentCodeSheetState extends State<_ManualPaymentCodeSheet> {
  late final TextEditingController _controller = TextEditingController();
  String? _errorText;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final normalized = _controller.text.trim().toLowerCase();
    if (!RegExp(r'^[a-z0-9]{5}$').hasMatch(normalized)) {
      setState(() {
        _errorText = 'Enter a valid 5-character payment code.';
      });
      return;
    }
    Navigator.of(context).pop(normalized);
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + bottomInset),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Enter payment code',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: Colors.black,
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Type the 5-character code shown below the driver QR.',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: const Color(0xFF475569),
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 18),
          TextField(
            controller: _controller,
            autofocus: true,
            textCapitalization: TextCapitalization.none,
            autocorrect: false,
            enableSuggestions: false,
            maxLength: 5,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _submit(),
            decoration: InputDecoration(
              labelText: 'Payment code',
              hintText: 'a1b2c',
              errorText: _errorText,
              counterText: '',
            ),
          ),
          const SizedBox(height: 14),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _submit,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                ),
              ),
              child: const Text('Continue'),
            ),
          ),
        ],
      ),
    );
  }
}

class _ScannerHeader extends StatelessWidget {
  const _ScannerHeader({required this.onClose, required this.onToggleTorch});

  final VoidCallback onClose;
  final VoidCallback onToggleTorch;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        _ScannerIconButton(
          tooltip: 'Close scanner',
          icon: Icons.close_rounded,
          onPressed: onClose,
        ),
        const Spacer(),
        Text(
          'Scan QR Code',
          style: Theme.of(context).textTheme.titleLarge?.copyWith(
            color: Colors.white,
            fontWeight: FontWeight.w900,
          ),
        ),
        const Spacer(),
        _ScannerIconButton(
          tooltip: 'Toggle torch',
          icon: Icons.flashlight_on_outlined,
          onPressed: onToggleTorch,
        ),
      ],
    );
  }
}

class _ScannerIconButton extends StatelessWidget {
  const _ScannerIconButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white.withValues(alpha: 0.14),
      shape: const CircleBorder(),
      child: IconButton(
        tooltip: tooltip,
        onPressed: onPressed,
        icon: Icon(icon),
        color: Colors.white,
        iconSize: 26,
        constraints: const BoxConstraints.tightFor(width: 52, height: 52),
      ),
    );
  }
}

class _ScannerOverlay extends StatelessWidget {
  const _ScannerOverlay({required this.scanWindow});

  final Rect scanWindow;

  @override
  Widget build(BuildContext context) {
    return CustomPaint(
      painter: _ScannerOverlayPainter(scanWindow: scanWindow),
      child: Stack(
        children: [
          Positioned.fromRect(
            rect: scanWindow,
            child: DecoratedBox(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(28),
                border: Border.all(
                  color: Colors.white.withValues(alpha: 0.42),
                  width: 1.4,
                ),
              ),
              child: CustomPaint(painter: const _ScannerCornerPainter()),
            ),
          ),
        ],
      ),
    );
  }
}

class _ScannerOverlayPainter extends CustomPainter {
  const _ScannerOverlayPainter({required this.scanWindow});

  final Rect scanWindow;

  @override
  void paint(Canvas canvas, Size size) {
    final overlayPath = Path()..addRect(Offset.zero & size);
    final cutoutPath = Path()
      ..addRRect(
        RRect.fromRectAndRadius(scanWindow, const Radius.circular(28)),
      );

    final paint = Paint()
      ..color = const Color(0xFF00172F).withValues(alpha: 0.64)
      ..style = PaintingStyle.fill;

    canvas.drawPath(
      Path.combine(PathOperation.difference, overlayPath, cutoutPath),
      paint,
    );
  }

  @override
  bool shouldRepaint(covariant _ScannerOverlayPainter oldDelegate) {
    return oldDelegate.scanWindow != scanWindow;
  }
}

class _ScannerCornerPainter extends CustomPainter {
  const _ScannerCornerPainter();

  static const _cornerLength = 42.0;
  static const _strokeWidth = 5.0;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = UnirideTheme.splashGold
      ..strokeWidth = _strokeWidth
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;

    final maxX = size.width;
    final maxY = size.height;

    canvas
      ..drawLine(Offset.zero, const Offset(_cornerLength, 0), paint)
      ..drawLine(Offset.zero, const Offset(0, _cornerLength), paint)
      ..drawLine(Offset(maxX, 0), Offset(maxX - _cornerLength, 0), paint)
      ..drawLine(Offset(maxX, 0), Offset(maxX, _cornerLength), paint)
      ..drawLine(Offset(0, maxY), Offset(_cornerLength, maxY), paint)
      ..drawLine(Offset(0, maxY), Offset(0, maxY - _cornerLength), paint)
      ..drawLine(Offset(maxX, maxY), Offset(maxX - _cornerLength, maxY), paint)
      ..drawLine(Offset(maxX, maxY), Offset(maxX, maxY - _cornerLength), paint);
  }

  @override
  bool shouldRepaint(covariant _ScannerCornerPainter oldDelegate) => false;
}

class _ScannerErrorView extends StatelessWidget {
  const _ScannerErrorView({required this.message});

  final String? message;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(color: Color(0xFF061C35)),
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.no_photography_outlined,
                color: UnirideTheme.splashGold,
                size: 44,
              ),
              const SizedBox(height: 14),
              Text(
                message?.trim().isNotEmpty == true
                    ? message!.trim()
                    : 'Camera unavailable.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
