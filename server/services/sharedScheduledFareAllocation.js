function asNonNegativeInteger(value) {
  const normalized = Number(value);
  if (!Number.isFinite(normalized) || normalized < 0) return 0;
  return Math.trunc(normalized);
}

function comparePassengers(left, right) {
  const leftCreatedAt = asNonNegativeInteger(left?.createdAt);
  const rightCreatedAt = asNonNegativeInteger(right?.createdAt);
  if (leftCreatedAt !== rightCreatedAt) {
    return leftCreatedAt - rightCreatedAt;
  }

  const leftId = (left?.id ?? "").toString();
  const rightId = (right?.id ?? "").toString();
  return leftId.localeCompare(rightId);
}

function allocateLockedPassengerFareShares({ fareNaira, seatCapacity, passengers }) {
  if (fareNaira == null) {
    const orderedPassengers = Array.isArray(passengers)
      ? [...passengers].sort(comparePassengers)
      : [];
    return orderedPassengers.map((passenger) => ({
      passengerId: passenger?.id ?? null,
      payableAmountNaira: null,
    }));
  }

  const totalFareNaira = asNonNegativeInteger(fareNaira);
  const totalSeatCapacity = asNonNegativeInteger(seatCapacity);
  const orderedPassengers = Array.isArray(passengers)
    ? [...passengers].sort(comparePassengers)
    : [];

  if (totalSeatCapacity < 1 || orderedPassengers.length < 1) {
    return orderedPassengers.map((passenger) => ({
      passengerId: passenger?.id ?? null,
      payableAmountNaira: null,
    }));
  }

  const baseFarePerSeatNaira = Math.floor(totalFareNaira / totalSeatCapacity);
  let remainingRemainderNaira =
    totalFareNaira - baseFarePerSeatNaira * totalSeatCapacity;
  let remainingBillableSeats = totalSeatCapacity;

  return orderedPassengers.map((passenger) => {
    const requestedSeats = asNonNegativeInteger(passenger?.seatCount);
    const billableSeats = Math.min(requestedSeats, remainingBillableSeats);
    remainingBillableSeats -= billableSeats;

    const remainderShare = Math.min(remainingRemainderNaira, billableSeats);
    remainingRemainderNaira -= remainderShare;

    return {
      passengerId: passenger?.id ?? null,
      payableAmountNaira:
        billableSeats < 1
          ? 0
          : billableSeats * baseFarePerSeatNaira + remainderShare,
    };
  });
}

module.exports = {
  allocateLockedPassengerFareShares,
};
