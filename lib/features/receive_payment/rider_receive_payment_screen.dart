import 'package:flutter/material.dart';

import '../../app/uniride_theme.dart';

class RiderReceivePaymentScreen extends StatelessWidget {
  const RiderReceivePaymentScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: Colors.white,
      body: RiderReceivePaymentContent(),
    );
  }
}

class RiderReceivePaymentContent extends StatelessWidget {
  const RiderReceivePaymentContent({super.key, this.onGenerateQrCode});

  final VoidCallback? onGenerateQrCode;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: Column(
        children: [
          const SizedBox(height: 22),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: const _ReceivePaymentHeader(),
          ),
          const Spacer(flex: 5),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 36),
            child: _GenerateQrCodeButton(onPressed: onGenerateQrCode ?? () {}),
          ),
          const Spacer(flex: 5),
        ],
      ),
    );
  }
}

class _ReceivePaymentHeader extends StatelessWidget {
  const _ReceivePaymentHeader();

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 64,
      child: Center(
        child: Text(
          'Receive Payment',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineSmall?.copyWith(
            color: Colors.black,
            fontSize: 28,
            fontWeight: FontWeight.w900,
            height: 1,
          ),
        ),
      ),
    );
  }
}

class _GenerateQrCodeButton extends StatelessWidget {
  const _GenerateQrCodeButton({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      height: 76,
      child: FilledButton(
        onPressed: onPressed,
        style: FilledButton.styleFrom(
          backgroundColor: UnirideTheme.splashBlueTop,
          foregroundColor: Colors.white,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(17),
          ),
          textStyle: const TextStyle(fontSize: 30, fontWeight: FontWeight.w900),
        ),
        child: const FittedBox(
          fit: BoxFit.scaleDown,
          child: Text('Generate QR Code', maxLines: 1),
        ),
      ),
    );
  }
}
