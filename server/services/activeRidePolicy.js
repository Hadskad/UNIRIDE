const ACTIVE_RIDE_STATUSES = Object.freeze([
  "waiting_for_match",
  "scheduled_confirmed",
  "scheduled_dispatching",
  "waiting",
  "accepted",
  "picked_up",
  "in_progress",
]);

module.exports = {
  ACTIVE_RIDE_STATUSES,
};
