class CustomPickup {
  const CustomPickup({
    required this.id,
    required this.name,
    required this.latitude,
    required this.longitude,
    required this.createdAtMs,
    required this.uploaded,
  });

  final String id;
  final String name;
  final double latitude;
  final double longitude;
  final int createdAtMs;
  final bool uploaded;

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'lat': latitude,
        'lng': longitude,
        'createdAtMs': createdAtMs,
        'uploaded': uploaded,
      };

  factory CustomPickup.fromJson(Map<String, dynamic> json) {
    final lat = (json['lat'] as num?)?.toDouble() ?? 0;
    final lng = (json['lng'] as num?)?.toDouble() ?? 0;
    return CustomPickup(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      latitude: lat,
      longitude: lng,
      createdAtMs: (json['createdAtMs'] as num?)?.toInt() ?? 0,
      uploaded: (json['uploaded'] as bool?) ?? false,
    );
  }

  CustomPickup copyWith({
    String? id,
    String? name,
    double? latitude,
    double? longitude,
    int? createdAtMs,
    bool? uploaded,
  }) {
    return CustomPickup(
      id: id ?? this.id,
      name: name ?? this.name,
      latitude: latitude ?? this.latitude,
      longitude: longitude ?? this.longitude,
      createdAtMs: createdAtMs ?? this.createdAtMs,
      uploaded: uploaded ?? this.uploaded,
    );
  }
}

