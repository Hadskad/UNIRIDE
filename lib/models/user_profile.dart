class UserProfile {
  const UserProfile({
    required this.id,
    required this.name,
    required this.phone,
    this.plateNumber,
  });

  final String id;
  final String name;
  final String phone;
  final String? plateNumber;

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'phone': phone,
        'plateNumber': plateNumber,
      };

  factory UserProfile.fromJson(Map<String, dynamic> json) {
    final plate = (json['plateNumber'] as String?)?.trim();
    return UserProfile(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      phone: (json['phone'] ?? '').toString(),
      plateNumber: plate == null || plate.isEmpty ? null : plate,
    );
  }
}
