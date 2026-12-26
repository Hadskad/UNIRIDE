class FundingResolutionNotification {
  const FundingResolutionNotification({
    required this.intentId,
    required this.depositId,
    required this.status,
  });

  final String intentId;
  final String depositId;
  final String status;

  String get deduplicationKey => '$intentId:$status';

  static FundingResolutionNotification? tryParse(Map<String, dynamic> data) {
    if (data['type'] != 'funding_review_resolution' ||
        data['schemaVersion']?.toString() != '1') {
      return null;
    }
    final intentId = data['intentId']?.toString().trim() ?? '';
    final depositId = data['depositId']?.toString().trim() ?? '';
    final status = data['status']?.toString().trim().toUpperCase() ?? '';
    if (intentId.isEmpty ||
        depositId.isEmpty ||
        (status != 'CREDITED' && status != 'FAILED')) {
      return null;
    }
    return FundingResolutionNotification(
      intentId: intentId,
      depositId: depositId,
      status: status,
    );
  }
}
